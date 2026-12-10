'use strict';

const assert = require('assert');
const { Writable } = require('stream');
const { Terminal } = require('@xterm/headless');
const { MAX_RESPONSE_BYTES } = require('../lib/chat-client');
const { PROGRESS_FRAMES, createTheme, createActivityDisplay } = require('../lib/terminal');
const {
  createStreamPreview, provisionalText, REDRAW_INTERVAL_MS, REDUCED_MOTION_TEXT_INTERVAL_MS
} = require('../lib/stream-preview');

const SGR = /\u001b\[[0-9;]*m/;
const PROMPT = '$ otekin chat "hi"';

const tick = (ms = REDRAW_INTERVAL_MS * 2) => new Promise((resolve) => setTimeout(resolve, ms));

// A fake terminal stdout that feeds a headless xterm, like a PTY with LF -> CRLF.
function fakeTerminal(options = {}) {
  const columns = options.columns || 40;
  const rows = options.rows || 12;
  const emulator = new Terminal({ cols: columns, rows, convertEol: true, allowProposedApi: true, scrollback: 0 });
  let raw = '';
  let pending = Promise.resolve();
  const stream = Object.assign(new Writable({
    write(chunk, _encoding, done) {
      raw += chunk.toString();
      pending = new Promise((resolve) => emulator.write(chunk.toString(), resolve));
      done();
    }
  }), { isTTY: true, columns, rows });
  // Start like a shell would: the command line, then the cursor on a fresh line.
  stream.write(PROMPT + '\n');
  const lines = async () => {
    await pending;
    const buffer = emulator.buffer.active;
    return Array.from({ length: emulator.rows }, (_, index) =>
      buffer.getLine(buffer.viewportY + index).translateToString(true));
  };
  return {
    stream,
    emulator,
    raw: () => raw,
    lines,
    screen: async () => (await lines()).join('\n').replace(/\s+$/, ''),
    wrapped: () => Array.from({ length: emulator.rows }, (_, index) =>
      emulator.buffer.active.getLine(index).isWrapped).some(Boolean),
    resize(width, height) {
      emulator.resize(width, height);
      stream.columns = width;
      stream.rows = height;
    },
    dispose: () => emulator.dispose()
  };
}

// What runOneShotChat prints once the canonical answer arrives.
function printAnswer(stream, theme, answer) {
  stream.write('\n' + theme.strong('  AI') + '\n\n' + answer + '\n\n');
}

async function previewRun(deltas, options = {}) {
  const term = fakeTerminal(options);
  const theme = createTheme(term.stream, options.env || {});
  const preview = await createStreamPreview(term.stream, { theme });
  for (const delta of deltas) preview.update(delta);
  await tick();
  return { term, theme, preview };
}

test('provisional text removes terminal escapes and hides inline image data', () => {
  assert.strictEqual(provisionalText('  a\u001b]52;c;ZXZpbA==\u0007b\u001b[2Jc  '), 'abc');
  assert.strictEqual(provisionalText('see ![x](data:image/png;base64,AAAA'), 'see [generating image…]');
  assert.strictEqual(provisionalText('x'.repeat(5000)).length, 4001);
});

// A full-size reply of raw image data: `data:image/png;base64,` then 76-character words.
function largeImageData(separator) {
  const size = MAX_RESPONSE_BYTES;
  return ('data:image/png;base64,AAAA' + (separator + 'A'.repeat(76)).repeat(Math.ceil(size / 77))).slice(0, size);
}

test('provisional text hides 24 MiB of raw image data without overflowing the stack', () => {
  for (const separator of [' ', '\n']) {
    const text = largeImageData(separator);
    const started = Date.now();
    const visible = provisionalText(text);
    const elapsed = Date.now() - started;
    assert.strictEqual(visible, '[generating image…]');
    // About 0.3 s here; a quadratic scan would take minutes.
    assert(elapsed < 3000, `took ${elapsed} ms`);
    assert.strictEqual(provisionalText('before ' + text.slice(0, 1000) + ' after'), 'before [generating image…] after');
  }
});

test('provisional text still hides short and Markdown image data and keeps ordinary data: text', () => {
  const words = ' ' + 'QUJD'.repeat(10);
  assert.strictEqual(provisionalText('a data:image/png;base64,AAAA' + words + words + ' b'), 'a [generating image…] b');
  // Words shorter than 40 base64 characters are ordinary text.
  assert.strictEqual(provisionalText('a data:image/png;base64,AA BBBB'), 'a [generating image…] BBBB');
  assert.strictEqual(provisionalText('see (data:image/png) here'), 'see ([generating image…]) here');
  assert.strictEqual(provisionalText('DATA:IMAGE/png;base64,AAAA' + words), '[generating image…]');
  assert.strictEqual(provisionalText('data:text/plain;base64,' + 'A'.repeat(60)), 'data:text/plain;base64,' + 'A'.repeat(60));
  assert.strictEqual(provisionalText('![x](data:image/png;base64,AAAA) and ![y](data:image/png;base64,BB'),
    '[generating image…] and [generating image…]');
});

test('a failure while building provisional text never escapes the redraw timer', async () => {
  const streamPreview = require('../lib/stream-preview');
  const original = streamPreview.provisionalText;
  const uncaught = [];
  const record = (error) => uncaught.push(error);
  process.on('uncaughtException', record);
  let calls = 0;
  streamPreview.provisionalText = () => {
    calls += 1;
    throw new RangeError('Maximum call stack size exceeded');
  };
  let run;
  try {
    assert.strictEqual(streamPreview.safeProvisionalText('anything'), streamPreview.UNAVAILABLE_PLACEHOLDER);
    run = await previewRun(['first '], { columns: 60 });
    // Later deltas are drawn from the redraw timer, not from update().
    const before = calls;
    run.preview.update('second');
    assert.strictEqual(calls, before);
    for (let waited = 0; calls === before && waited < 2000; waited += REDRAW_INTERVAL_MS) await tick(REDRAW_INTERVAL_MS);
    assert(calls > before, 'the timer redrew the preview');
    assert.deepStrictEqual(uncaught, []);
    assert.match(await run.term.screen(), /\[reply preview unavailable\]\n {2}. Writing/);
    run.preview.clear();
    assert.strictEqual(await run.term.screen(), PROMPT);
  } finally {
    streamPreview.provisionalText = original;
    process.removeListener('uncaughtException', record);
    if (run) run.term.dispose();
  }
});

test('stream preview draws under the AI header and is fully replaced by the canonical answer', async () => {
  const { term, theme, preview } = await previewRun(['Short ', 'provisional ', 'reply']);
  try {
    const screen = await term.screen();
    assert.match(screen, /^\$ otekin chat "hi"\n\n {2}AI\n\n {2}Short provisional reply\n {2}. Writing · 0s$/);
    assert.match(term.raw(), SGR);
    preview.clear();
    printAnswer(term.stream, theme, 'The canonical answer.');
    assert.strictEqual(await term.screen(), `${PROMPT}\n\n  AI\n\nThe canonical answer.`);
    assert.match(term.raw(), /\u001b\[\?25l[^]*\u001b\[\?25h/);
    // Later deltas are ignored once the answer is printed.
    preview.update('late delta');
    await tick();
    assert.doesNotMatch(await term.screen(), /late delta|provisional/);
  } finally {
    term.dispose();
  }
});

test('stream preview of a long reply shows only the tail and never scrolls the screen', async () => {
  const words = Array.from({ length: 400 }, (_, index) => `word${index}`);
  const { term, theme, preview } = await previewRun(words.map((word) => word + ' '), { columns: 30, rows: 10 });
  try {
    const lines = await term.lines();
    assert.strictEqual(lines[0], PROMPT, 'the command line is still on screen');
    assert.strictEqual(term.emulator.buffer.active.baseY, 0);
    const block = lines.slice(1);
    assert(block.filter((line) => line.trim()).length <= 10 - 2);
    assert.match(lines.slice(1, 9).join('\n'), /word399\n {2}. Writing/);
    assert.doesNotMatch(lines.join('\n'), /word0 /);
    assert.strictEqual(term.wrapped(), false);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
    printAnswer(term.stream, theme, 'Done.');
    assert.strictEqual(await term.screen(), `${PROMPT}\n\n  AI\n\nDone.`);
  } finally {
    term.dispose();
  }
});

test('stream preview keeps wide characters inside the screen and erases them completely', async () => {
  const text = '界'.repeat(50) + ' 👨‍👩‍👧‍👦 '.repeat(12) + 'é 🇹🇷 '.repeat(10);
  const { term, preview } = await previewRun(Array.from(text), { columns: 21, rows: 12 });
  try {
    const lines = await term.lines();
    assert.strictEqual(lines[0], PROMPT);
    assert.strictEqual(term.emulator.buffer.active.baseY, 0);
    assert.strictEqual(term.wrapped(), false);
    assert.match(lines.join('\n'), /🇹🇷/);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    term.dispose();
  }
});

test('stream preview never writes escape sequences or image data from deltas', async () => {
  const deltas = [
    'Clipboard \u001b]52;c;ZXZpbA==\u0007 and ', '\u001b[31mred\u001b[0m and \u009b2J ',
    '\u001b]8;;https://evil.example\u001b\\link\u001b]8;;\u001b\\ then ',
    '![chart](data:image/png;base64,', 'A'.repeat(200), ') done'
  ];
  const { term, preview } = await previewRun(deltas, { columns: 60 });
  try {
    const raw = term.raw();
    assert.doesNotMatch(raw, /\u001b\]|\u009b|\u001b\[31m|\u001b\[2J|evil\.example|AAAAAAAA/);
    assert.match(await term.screen(), /Clipboard {2}and red and {2}link then \[generating image…\]\s+done/);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    term.dispose();
  }
});

test('stream preview follows NO_COLOR and redraws at a throttled rate', async () => {
  const { term, preview } = await previewRun([], { env: { NO_COLOR: '' } });
  try {
    for (let index = 0; index < 200; index += 1) preview.update(`d${index} `);
    await tick(REDRAW_INTERVAL_MS * 3);
    const redraws = term.raw().split('\u001b[J').length - 1;
    assert(redraws >= 1 && redraws <= 5, `redraws: ${redraws}`);
    assert.match(await term.screen(), /d199/);
    preview.clear();
    assert.doesNotMatch(term.raw(), SGR);
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    term.dispose();
  }
});

test('stream preview erases cleanly after the terminal narrows mid-stream', async () => {
  const { term, preview } = await previewRun(['A reply that fills several rows of the preview ', 'before the window is resized.'],
    { columns: 40, rows: 12 });
  try {
    term.resize(24, 12);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    term.dispose();
  }
});

test('tool activity and the preview share one terminal without overwriting each other', async () => {
  const term = fakeTerminal({ columns: 50 });
  const theme = createTheme(term.stream, {});
  const activity = createActivityDisplay(term.stream);
  const preview = await createStreamPreview(term.stream, {
    theme,
    startedAt: activity.startedAt,
    statusLabel: () => activity.runningLabel(),
    onShow: () => activity.pause()
  });
  const onActivity = (event) => preview.around(() => activity.onActivity(event));
  try {
    onActivity({ id: 'a', tool: 'search_web', query: 'first', status: 'running' });
    await tick();
    if (process.env.TERM !== 'dumb') assert.match(await term.screen(), /Searching {2}first/);
    onActivity({ id: 'a', tool: 'search_web', query: 'first', status: 'complete' });
    preview.update('Partial answer');
    onActivity({ id: 'b', tool: 'read_url', query: 'example.com', status: 'running' });
    await tick();
    assert.match(await term.screen(), /^\$ otekin chat "hi"\n {2}✓ Search {2}first\n\n {2}AI\n\n {2}Partial answer\n {2}. Reading page {2}example\.com · 0s$/);
    onActivity({ id: 'b', tool: 'read_url', query: 'example.com', status: 'complete' });
    await tick();
    assert.match(await term.screen(), /✓ Search {2}first\n {2}✓ Read page {2}example\.com\n\n {2}AI\n\n {2}Partial answer\n {2}. Writing/);
    preview.clear();
    activity.finish({});
    printAnswer(term.stream, theme, 'Final.');
    assert.strictEqual(await term.screen(),
      `${PROMPT}\n  ✓ Search  first\n  ✓ Read page  example.com\n\n  AI\n\nFinal.`);
  } finally {
    preview.clear();
    activity.stop();
    term.dispose();
  }
});

test('stream preview keeps output above it when the terminal narrows under a long status row', async () => {
  const term = fakeTerminal({ columns: 80, rows: 12 });
  const theme = createTheme(term.stream, {});
  const label = 'Reading page  ' + 'example.com/'.repeat(4) + 'report';
  const preview = await createStreamPreview(term.stream, { theme, statusLabel: () => label });
  try {
    preview.update('Short preview');
    await tick();
    assert.match(await term.screen(), /Reading page {2}example\.com/);
    term.resize(25, 12);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    preview.clear();
    term.dispose();
  }
});

test('stream preview erases wide-character rows that wrap early after the terminal narrows', async () => {
  const term = fakeTerminal({ columns: 80, rows: 24 });
  const preview = await createStreamPreview(term.stream, { theme: createTheme(term.stream, {}) });
  try {
    // Each 78-cell row fits at 80 columns. At 39 it needs three rows, not two, because
    // a wide character that does not fit in a row's last cell wraps to the next row.
    preview.update(Array.from({ length: 4 }, () => '界'.repeat(38)).join('\n'));
    await tick();
    assert.match(await term.screen(), /界/);
    term.resize(39, 24);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    preview.clear();
    term.dispose();
  }
});

test('stream preview never erases output above it after an emoji reply reflows', async () => {
  const term = fakeTerminal({ columns: 80, rows: 24 });
  const preview = await createStreamPreview(term.stream, { theme: createTheme(term.stream, {}) });
  try {
    preview.update('👨‍👩‍👧‍👦'.repeat(8) + ' ' + '界'.repeat(30));
    await tick();
    term.resize(25, 24);
    // The periodic redraw erases at the new width too.
    await tick();
    assert.strictEqual((await term.lines())[0], PROMPT);
    preview.clear();
    assert.strictEqual((await term.lines())[0], PROMPT);
    assert.doesNotMatch(await term.screen(), /界/);
  } finally {
    preview.clear();
    term.dispose();
  }
});

const MOTION = new RegExp(`[${PROGRESS_FRAMES.join('')}]|\\d+s\\b`);

test('reduced-motion preview shows a static status row and stays still between changes', async () => {
  const term = fakeTerminal({ columns: 50 });
  let label = null;
  const preview = await createStreamPreview(term.stream, {
    theme: createTheme(term.stream, {}), reducedMotion: true, statusLabel: () => label
  });
  try {
    preview.update('First words');
    await tick();
    assert.strictEqual(await term.screen(), `${PROMPT}\n\n  AI\n\n  First words\n  … Writing`);
    // With no new text or label, several redraw intervals pass without a single write.
    const still = term.raw();
    await tick(REDRAW_INTERVAL_MS * 4);
    assert.strictEqual(term.raw(), still);
    // A new label rewrites only the status row, once.
    label = 'Reading page  example.com';
    await tick();
    assert.match(await term.screen(), /First words\n {2}… Reading page {2}example\.com$/);
    const relabelled = term.raw();
    assert.strictEqual(relabelled.slice(still.length).split('… Reading page').length - 1, 1);
    await tick(300);
    assert.strictEqual(term.raw(), relabelled);
    assert.doesNotMatch(term.raw(), MOTION);
    preview.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    preview.clear();
    term.dispose();
  }
});

test('reduced-motion preview redraws new text at most once a second and still shows all of it', async () => {
  const term = fakeTerminal();
  const reduced = await createStreamPreview(term.stream, { theme: createTheme(term.stream, {}), reducedMotion: true });
  try {
    const started = Date.now();
    reduced.update('d0 ');
    const deadline = started + REDUCED_MOTION_TEXT_INTERVAL_MS + 400;
    let index = 1;
    while (Date.now() < deadline) {
      reduced.update(`d${index++} `);
      await tick(REDRAW_INTERVAL_MS);
    }
    const last = index - 1;
    // The first delta draws at once; the rest arrive in at most one redraw a second.
    const erases = term.raw().split('\u001b[J').length - 1;
    assert(erases >= 1 && erases <= 2, `redraws: ${erases}`);
    await tick(REDUCED_MOTION_TEXT_INTERVAL_MS + REDRAW_INTERVAL_MS * 2);
    assert.match(await term.screen(), new RegExp(`d${last}\\n {2}… Writing$`));
    assert.doesNotMatch(term.raw(), MOTION);
    reduced.clear();
    assert.strictEqual(await term.screen(), PROMPT);
  } finally {
    reduced.clear();
    term.dispose();
  }
});
