'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { Terminal } = require('@xterm/headless');
const pkg = require('../package.json');
const chatHistory = require('../lib/chat-history');
const { formatLinearReply } = require('../lib/linear-chat');
const { startDownGateway } = require('./down-gateway');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'otekin.js');
const GREETING = "Hi, I'm Ömer Tekin.";
const TAGLINE = 'Law & business student at Koç University.';
const TTY_STDOUT = ['-r', path.join(__dirname, 'tty-stdout.js')];
const TTY_STDIN = ['-r', path.join(__dirname, 'tty-stdin.js')];
const SGR = /\u001b\[[0-9;]*m/;
// Cursor movement, erase and alternate-screen sequences, plus any carriage return.
const REDRAW = /\u001b\[[0-9;?]*[A-HJK]|\u001b\[\?1049|\r/;

// `nodeArgs` such as `-r <preload>` go before the CLI; an `undefined` env value unsets it.
// `input` is written to the CLI's stdin before it is closed. `cwd` defaults to the repository.
// The run fails after `timeoutMs`.
function cliEnv(env) {
  const childEnv = Object.assign({}, process.env, {
    OTEKIN_CHAT_API_URL: 'http://127.0.0.1:1/v1/chat',
    OTEKIN_CHAT_HEALTH_URL: ''
  }, env || {});
  Object.keys(childEnv).forEach((key) => {
    if (childEnv[key] === undefined) delete childEnv[key];
  });
  return childEnv;
}

function runCli(args, env, nodeArgs, input, cwd = ROOT, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, (nodeArgs || []).concat(CLI, args), {
      cwd,
      env: cliEnv(env),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const stdout = [];
    const stderr = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI timed out: ${args.join(' ')}`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8')
      });
    });
    child.stdin.end(input || '');
  });
}

function listen(handler, healthHandler) {
  return new Promise((resolve, reject) => {
    let handlerError = null;
    const requests = [];
    const server = http.createServer((request, response) => {
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        contentLength: request.headers['content-length']
      });

      Promise.resolve().then(() => {
        if (request.method === 'GET' && request.url === '/healthz') {
          if (healthHandler) return healthHandler(request, response);
          request.resume();
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ ok: true, service: 'fixture' }));
          return;
        }
        return handler(request, response);
      }).catch((error) => {
        handlerError = error;
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        // A TCP server always reports an AddressInfo, never a pipe path.
        endpoint: `http://127.0.0.1:${/** @type {import('net').AddressInfo} */ (server.address()).port}/v1/chat`,
        getHandlerError: () => handlerError,
        getRequests: () => requests.slice()
      });
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function withServer(handler, run, healthHandler) {
  const fixture = await listen(handler, healthHandler);
  try {
    await run(fixture.endpoint, fixture);
    if (fixture.getHandlerError()) throw fixture.getHandlerError();
  } finally {
    await close(fixture.server);
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

test('CLI help and version include chat without changing version behavior', async () => {
  const help = await runCli(['--help']);
  assert.strictEqual(help.code, 0);
  assert.match(help.stdout, /otekin chat/);
  assert.match(help.stdout, /otekin pilcrow/);
  assert.match(help.stdout, /\/clear/);
  assert.match(help.stdout, /\/retry\s+Send your last message again/);
  assert.match(help.stdout, /\/save\s+Save the conversation as a Markdown file/);
  assert.match(help.stdout, /\/sources\s+Show the full titles and links of a reply's sources/);
  assert.match(help.stdout, /one-shot chat shows the reply as it streams in/);
  assert.match(help.stdout, /exits with code 130/);
  assert.doesNotMatch(help.stdout, /--research/);
  assert.match(help.stdout, /otekin chat -- "-5°C in °F\?"/);
  assert.match(help.stdout, /--no-history/);
  assert.match(help.stdout, /OTEKIN_NO_HISTORY=1/);
  assert.match(help.stdout, /OTEKIN_HISTORY_FILE/);
  assert.match(help.stdout, /--upgrade\s+With pilcrow: upgrade an existing installation/);
  assert.match(help.stdout, /Give at most one choice/);
  assert.doesNotMatch(help.stdout, /memory only|current session/i);
  assert.strictEqual(help.stderr, '');

  const version = await runCli(['--version']);
  assert.strictEqual(version.code, 0);
  assert.strictEqual(version.stdout, `${pkg.version}\n`);
  assert.strictEqual(version.stderr, '');
});

test('CLI help starts every description in a two-column section at one column', async () => {
  const help = await runCli(['--help']);
  assert.strictEqual(help.code, 0);
  const lines = help.stdout.split('\n');
  for (const heading of ['Options:', 'Interactive terminal (Node.js 22+):', 'Environment:']) {
    const start = lines.indexOf(heading);
    assert.notStrictEqual(start, -1, `missing section ${heading}`);
    const columns = new Map();
    for (const line of lines.slice(start + 1)) {
      if (line === '') break;
      // A row is "  <key>  <description>"; a deeper-indented line continues the description above.
      const row = /^ {2}\S(?:.*?\S)? {2,}(?=\S)/.exec(line);
      const continuation = /^ {3,}(?=\S)/.exec(line);
      const match = row || continuation;
      assert.ok(match, `${heading} has a line with no description column: ${JSON.stringify(line)}`);
      columns.set(line, match[0].length);
    }
    assert.ok(columns.size > 1, `${heading} has fewer than two rows`);
    const distinct = new Set(columns.values());
    assert.strictEqual(distinct.size, 1,
      `${heading} descriptions start at different columns:\n${[...columns].map(([line, column]) => `${column + 1}: ${line}`).join('\n')}`);
  }
});

test('Pilcrow CLI dispatches installation and upgrade without entering chat', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-pilcrow-cli-'));
  const preload = path.join(directory, 'installer.cjs');
  fs.writeFileSync(preload, `require(${JSON.stringify(path.join(ROOT, 'lib/install-pilcrow.js'))}).installPilcrow = async (opts) => {
    if (process.env.TEST_INSTALL_FAILURE) throw Object.assign(new Error('fixture failure'), { exitCode: 7 });
    process.stdout.write('INSTALL:' + JSON.stringify(opts) + '\\n');
  };`);
  const invoke = (args, env) => runCli(args, env, ['-r', preload]);
  try {
    const install = await invoke(['pilcrow']);
    assert.strictEqual(install.code, 0);
    assert.strictEqual(install.stdout, 'INSTALL:{"upgrade":false,"nonInteractive":false}\n');
    const upgrade = await invoke(['pilcrow', '--upgrade', '--non-interactive']);
    assert.strictEqual(upgrade.code, 0);
    assert.strictEqual(upgrade.stdout, 'INSTALL:{"upgrade":true,"nonInteractive":true}\n');
    // --upgrade may come before pilcrow, like every other option.
    const upgradeFirst = await invoke(['--upgrade', 'pilcrow']);
    assert.strictEqual(upgradeFirst.code, 0);
    assert.strictEqual(upgradeFirst.stdout, 'INSTALL:{"upgrade":true,"nonInteractive":false}\n');
    assert.strictEqual(upgradeFirst.stderr, '');
    const upgradeAlone = await invoke(['--upgrade']);
    assert.strictEqual(upgradeAlone.stdout, '');
    assert.strictEqual(upgradeAlone.stderr, '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n');
    const upgradeAfterDashes = await invoke(['pilcrow', '--', '--upgrade']);
    assert.match(upgradeAfterDashes.stderr, /^Pilcrow installation accepts only/);
    const help = await invoke(['pilcrow', '--help']);
    assert.strictEqual(help.code, 0);
    assert.match(help.stdout, /Usage: npx otekin pilcrow/);
    assert.doesNotMatch(help.stdout, /INSTALL:/);
    const version = await invoke(['pilcrow', '--version']);
    assert.strictEqual(version.stdout, pkg.version + '\n');
    for (const args of [['pilcrow', 'export'], ['pilcrow', '--json'], ['--json', 'pilcrow'],
      ['pilcrow', '--no-open'], ['pilcrow', '--no-history'], ['pilcrow', '--cv'], ['pilcrow', '--reduced-motion'],
      ['pilcrow', '--unknown'], ['pilcrow', '--', '--upgrade'], ['--upgrade']]) {
      const result = await invoke(args);
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.doesNotMatch(result.stdout, /INSTALL:/);
    }
    const rejected = await invoke(['pilcrow', '--reduced-motion']);
    assert.match(rejected.stderr, /^Pilcrow installation accepts only --upgrade, --help, --version, and --non-interactive\./);
    // The environment variable is a preference, not an option, so it never blocks installation.
    const preference = await invoke(['pilcrow'], { OTEKIN_REDUCED_MOTION: '1' });
    assert.strictEqual(preference.code, 0);
    assert.match(preference.stdout, /^INSTALL:/);
    const failure = await invoke(['pilcrow'], { TEST_INSTALL_FAILURE: '1' });
    assert.strictEqual(failure.code, 7);
    assert.match(failure.stderr, /Pilcrow installation failed: fixture failure/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI preserves bare profile JSON output', async () => {
  const result = await runCli(['--json']);
  assert.strictEqual(result.code, 0);
  assert.strictEqual(result.stdout, JSON.stringify(JSON.parse(result.stdout), null, 2) + '\n');
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    message: `${GREETING} ${TAGLINE}`,
    links: {
      website: 'https://omertekin2002.github.io',
      linkedin: 'https://www.linkedin.com/in/ömer-tekin/',
      cv: 'https://omertekin2002.github.io/resume'
    }
  });
  assert.strictEqual(result.stderr, '');
});

test('CLI preserves profile, CV, and LinkedIn commands', async () => {
  const profile = await runCli([]);
  assert.strictEqual(profile.code, 0);
  assert.strictEqual(profile.stdout, [
    GREETING,
    TAGLINE,
    '',
    'Links:',
    '- Website: https://omertekin2002.github.io',
    '- LinkedIn: https://www.linkedin.com/in/ömer-tekin/',
    '- CV: https://omertekin2002.github.io/resume',
    ''
  ].join('\n'));
  assert.strictEqual(profile.stderr, '');

  const nonInteractive = await runCli(['--non-interactive']);
  assert.strictEqual(nonInteractive.code, 0);
  assert.strictEqual(nonInteractive.stdout, profile.stdout);

  const cv = await runCli(['cv', '--no-open']);
  assert.strictEqual(cv.code, 0);
  assert.match(cv.stdout, /Link: https:\/\/omertekin2002\.github\.io\/resume/);

  const linkedin = await runCli(['linkedin', '--no-open']);
  assert.strictEqual(linkedin.code, 0);
  assert.match(linkedin.stdout, /Link: https:\/\/www\.linkedin\.com/);
});

test('CLI preserves readable unknown command behavior', async () => {
  const result = await runCli(['unknown-command']);
  assert.strictEqual(result.code, 1);
  // Only stderr: a script reading stdout must not get the profile or help for a typo.
  assert.strictEqual(result.stdout, '');
  assert.strictEqual(result.stderr, 'Unknown choice: unknown-command\n' +
    'Choose one of: website, linkedin, cv, chat, exit. Run "otekin --help" to see the options.\n');
});

const UNEXPECTED_HINT = 'Give one choice, such as "otekin cv". Run "otekin --help" to see the options.\n';
const CHOICES_HINT = 'Choose one of: website, linkedin, cv, chat, exit. Run "otekin --help" to see the options.\n';

test('CLI rejects extra words, unknown choices and conflicting selections without printing the profile', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Should not be reached.' }));
  }, async (endpoint, fixture) => {
    /** @type {Array<[string[], string]>} */
    const cases = [
      [['cv', 'extra', '--no-open'], `Unexpected argument: extra\n${UNEXPECTED_HINT}`],
      [['website', 'linkedin', '--no-open'], `Unexpected argument: linkedin\n${UNEXPECTED_HINT}`],
      [['--select', 'website', 'chat', 'q', '--no-open'], `Unexpected argument: chat\n${UNEXPECTED_HINT}`],
      [['--cv', 'extra'], `Unexpected argument: extra\n${UNEXPECTED_HINT}`],
      [['--no-open', '--', 'cv', 'extra'], `Unexpected argument: extra\n${UNEXPECTED_HINT}`],
      [['--upgrade'], '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n'],
      [['--upgrade', '--help'], '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n'],
      [['--upgrade', '--version'], '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n'],
      [['cv', '--upgrade', '--no-open'], '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n'],
      [['chat', 'hi', '--upgrade'], '--upgrade works only with pilcrow. Run "otekin pilcrow --upgrade".\n'],
      [['--select', 'bogus'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['bogus'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['bogus', '--cv', '--json'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['--select=bogus', '--select=website', '--no-open'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['--select=pilcrow'], `Unknown choice: pilcrow\n${CHOICES_HINT}`],
      [['--json', 'bogus'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['--json', '--select', 'bogus'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['bogus', 'extra'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['chat', '--select', 'bogus'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['--select', 'chat', '--json'],
        'Interactive chat does not support --json. Provide a prompt for one-shot JSON output.\n'],
      [['chat', '--select', 'website'],
        '--select does not combine with chat. Run "otekin chat" for chat, or "otekin --select website" without chat.\n'],
      [['chat', '--cv', '--select', 'chat', '--status', '--json'],
        '--cv does not combine with chat. Run "otekin chat" for chat, or "otekin --cv" without chat.\n'],
      [['chat', 'hi', '-s', 'cv'],
        '--select does not combine with chat. Run "otekin chat" for chat, or "otekin --select cv" without chat.\n'],
      [['--cv', 'chat', 'hi'], `Unexpected argument: chat\n${UNEXPECTED_HINT}`],
      [['chat', 'hi', '--resume'],
        '--resume does not combine with chat. Run "otekin chat" for chat, or "otekin --resume" without chat.\n'],
      [['chat', '--json', 'hi', '--cv'],
        '--cv does not combine with chat. Run "otekin chat" for chat, or "otekin --cv" without chat.\n'],
      // Two different choices are refused, naming both in the order given, instead of the last one winning.
      [['--cv', '--select', 'website', '--no-open'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['cv', '--select', 'website', '--no-open'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['website', '--cv', '--no-open'], `Conflicting choices: website and cv\n${UNEXPECTED_HINT}`],
      [['--select', 'linkedin', '--select', 'cv', '--no-open'], `Conflicting choices: linkedin and cv\n${UNEXPECTED_HINT}`],
      [['--select=cv', '-s', 'website', '--no-open'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--select', 'chat', '--cv', '--no-open'], `Conflicting choices: chat and cv\n${UNEXPECTED_HINT}`],
      [['--resume', '--select', '1'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--cv', '--select', 'website', '--json'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--json', 'cv', '-s', 'linkedin'], `Conflicting choices: cv and linkedin\n${UNEXPECTED_HINT}`],
      [['--cv', '--select', 'website', '--select', 'linkedin'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--cv', '--select', 'website', 'extra'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--cv', '--select', 'website', '--help'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      [['--cv', '--select', 'website', '--bogus'], `Conflicting choices: cv and website\n${UNEXPECTED_HINT}`],
      // An earlier unknown option or choice is still the one reported.
      [['--bogus', '--cv', '--select', 'website'],
        'Unknown option: --bogus\nRun "otekin --help" to see the options. To send text that starts with "-", put it after "--": otekin chat -- "--bogus"\n'],
      [['--select', 'bogus', '--cv', '--select', 'website'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      [['--cv', '--select', 'bogus', '--select', 'website'], `Unknown choice: bogus\n${CHOICES_HINT}`],
      // Under chat, a choice keeps its own message.
      [['chat', '--cv', '--select', 'website'],
        '--cv does not combine with chat. Run "otekin chat" for chat, or "otekin --cv" without chat.\n']
    ];
    for (const [args, stderr] of cases) {
      const result = await runCli(args.concat('--non-interactive'), { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.strictEqual(result.stdout, '', args.join(' '));
      assert.strictEqual(result.stderr, stderr, args.join(' '));
    }
    assert.deepStrictEqual(fixture.getRequests(), []);
  });
});

test('CLI never echoes control characters or =values from a rejected argument', async () => {
  for (const [args, first] of /** @type {Array<[string[], string]>} */ ([
    [['cv', 'ex\u001B[31mtra\u0007'], 'Unexpected argument: extra'],
    [['cv', 'token=secret'], 'Unexpected argument: token'],
    [['--select', 'bo\u001B]8;;https://x.test\u0007gus'], 'Unknown choice: bogus'],
    [['--select=bad=secret'], 'Unknown choice: bad'],
    [['bad\u0085name=secret'], 'Unknown choice: badname']
  ])) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 1, JSON.stringify(args));
    assert.strictEqual(result.stdout, '');
    assert.strictEqual(result.stderr.split('\n')[0], first, JSON.stringify(args));
    assert.doesNotMatch(result.stderr, /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]|secret/, JSON.stringify(args));
  }
});

test('CLI keeps a single choice, chat --select chat and profile JSON with a valid choice working', async () => {
  const profileJson = await runCli(['--json']);
  for (const args of [['--json', 'cv'], ['cv', '--json'], ['--json', '--select', 'linkedin']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.strictEqual(result.stdout, profileJson.stdout, args.join(' '));
    assert.strictEqual(result.stderr, '');
  }

  // Repeating the same choice, in any form, is not a conflict.
  const cvLink = `${GREETING}\n${TAGLINE}\n\nLink: https://omertekin2002.github.io/resume\n`;
  for (const args of [['cv', '--cv'], ['--resume', '--cv'], ['--select', 'cv', '--cv'], ['--select=resume', '-s', '3'],
    ['--cv', '--select', 'cv']]) {
    const result = await runCli(args.concat('--no-open', '--non-interactive'));
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.strictEqual(result.stdout, cvLink, args.join(' '));
    assert.strictEqual(result.stderr, '', args.join(' '));
  }
  const repeatedJson = await runCli(['cv', '--cv', '--json']);
  assert.strictEqual(repeatedJson.code, 0);
  assert.strictEqual(repeatedJson.stdout, profileJson.stdout);

  const website = await runCli(['--select', 'website', '--no-open']);
  assert.strictEqual(website.code, 0);
  assert.strictEqual(website.stdout, `${GREETING}\n${TAGLINE}\n\nLink: https://omertekin2002.github.io\n`);
  assert.strictEqual(website.stderr, '');

  // Without a terminal, --select chat still prints the profile and explains that chat needs one.
  const selectChat = await runCli(['--select', 'chat']);
  assert.strictEqual(selectChat.code, 1);
  assert.strictEqual(selectChat.stdout, `${GREETING}\n${TAGLINE}\n\n`);
  assert.match(selectChat.stderr, /^Interactive chat requires a terminal\./);
  const selectChatTwice = await runCli(['--select', 'chat', '--select', 'chat']);
  assert.deepStrictEqual(selectChatTwice, selectChat);

  const bodies = [];
  await withServer(async (request, response) => {
    bodies.push(JSON.parse(await readBody(request)));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Answer.' }));
  }, async (endpoint) => {
    const result = await runCli(['chat', '--select', 'chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stdout, 'Answer.\n');
    assert.strictEqual(result.stderr, '');
  });
  assert.deepStrictEqual(bodies.map((body) => body.messages[0].content), ['hi']);
});

test('CLI one-shot chat sends the joined prompt and prints only the answer', async () => {
  await withServer(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    assert.strictEqual(request.url, '/v1/chat');
    assert.deepStrictEqual(body, {
      messages: [{ role: 'user', content: 'explain this contract' }],
      stream: false
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'A concise answer.\n\n', provider: 'fixture' }));
  }, async (endpoint, fixture) => {
    const result = await runCli(['chat', 'explain', 'this', 'contract'], {
      OTEKIN_CHAT_API_URL: endpoint
    });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stdout, 'A concise answer.\n');
    assert.strictEqual(result.stderr, '');
    assert.doesNotMatch(result.stdout, /Hi, I'm Ömer|Koç University/);
    const requests = fixture.getRequests();
    assert.deepStrictEqual(
      requests.map((request) => `${request.method} ${request.url}`),
      ['GET /healthz', 'POST /v1/chat']
    );
    assert.strictEqual(requests[0].authorization, undefined);
    assert.strictEqual(requests[0].contentLength, undefined);
    assert.strictEqual(requests[1].authorization, undefined);
    assert(Number(requests[1].contentLength) > 0);
  });
});

test('CLI one-shot chat prints a reply with 80,000 internal blank lines in linear time', async () => {
  // writeLine once trimmed with /(?:\r?\n[ \t]*)+$/, which took about 18 s on this reply.
  for (const line of ['\n', '\n  ']) {
    const message = 'Answer.' + line.repeat(80000) + 'End.\n\n';
    await withServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ message }));
    }, async (endpoint) => {
      const result = await runCli(['chat', 'hi', '--non-interactive'], { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 0, result.stderr);
      assert.strictEqual(result.stdout, 'Answer.' + line.repeat(80000) + 'End.\n');
      assert.strictEqual(result.stderr, '');
    });
  }
});

test('CLI rejects unknown options without sending anything', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Should not be reached.' }));
  }, async (endpoint, fixture) => {
    for (const [args, name] of /** @type {Array<[string[], string]>} */ ([
      [['--reserch'], '--reserch'],
      [['chat', 'Find', 'sources', '--research', 'always'], '--research'],
      [['chat', 'Find', '--research=never'], '--research'],
      [['chat', '-x', 'hi'], '-x'],
      [['chat', 'hi', '--reserch'], '--reserch'],
      [['--research=secret', 'chat', 'hi'], '--research'],
      [['--help', '--unknown-flag'], '--unknown-flag'],
      [['--json', 'chat', 'hi', '--unknown-flag', '--select'], '--unknown-flag']
    ])) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.strictEqual(result.stdout, '', args.join(' '));
      assert.strictEqual(
        result.stderr,
        `Unknown option: ${name}\n` +
          `Run "otekin --help" to see the options. To send text that starts with "-", put it after "--": otekin chat -- "${name}"\n`,
        args.join(' ')
      );
      assert.doesNotMatch(result.stderr, /secret|never|Usage:/);
    }
    assert.deepStrictEqual(fixture.getRequests(), []);
  });

  const control = await runCli(['chat', 'hi', '--bad\u001B[31m']);
  assert.strictEqual(control.code, 1);
  assert.doesNotMatch(control.stderr, /\u001B/);
  assert.match(control.stderr, /^Unknown option: --bad\n/);
});

test('CLI sends option-like words after -- as the prompt', async () => {
  const bodies = [];
  await withServer(async (request, response) => {
    bodies.push(JSON.parse(await readBody(request)));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Answer.' }));
  }, async (endpoint) => {
    for (const args of [['chat', '--', '--research', 'always'], ['chat', '--', '--reserch', 'hi']]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 0, args.join(' '));
      assert.strictEqual(result.stdout, 'Answer.\n');
      assert.strictEqual(result.stderr, '');
    }
  });

  assert.deepStrictEqual(bodies.map((body) => body.messages[0].content), ['--research always', '--reserch hi']);
});

test('CLI accepts every known option', async () => {
  for (const args of [['-h'], ['--help']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /rejected as\s+unknown options unless they come after --/);
    assert.doesNotMatch(result.stdout, /ignored/);
    assert.strictEqual(result.stderr, '');
  }

  for (const args of [['-v'], ['--version']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.strictEqual(result.stdout, `${pkg.version}\n`);
  }

  for (const args of [['--non-interactive'], ['--no-interactive'], ['--no-history', '--non-interactive'],
    ['--reduced-motion', '--non-interactive']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.match(result.stdout, /Links:/);
    assert.strictEqual(result.stderr, '');
  }

  for (const args of [['--cv', '--no-open'], ['--resume', '--no-open'], ['cv', '--no-open', '--reduced-motion'], ['-s', 'cv', '--no-open'], ['--select', 'cv', '--no-open'], ['--select=cv', '--no-open']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 0, args.join(' '));
    assert.match(result.stdout, /Link: https:\/\/omertekin2002\.github\.io\/resume/);
    assert.strictEqual(result.stderr, '');
  }
});

test('CLI sends dash-leading prompts and treats arguments after -- as positional', async () => {
  const bodies = [];
  await withServer(async (request, response) => {
    bodies.push(JSON.parse(await readBody(request)));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Answer.' }));
  }, async (endpoint) => {
    for (const args of [
      ['chat', '-5°C in °F?'],
      ['chat', '-', 'bullet', '--- x', '--a b=c'],
      ['chat', '--', '--help', 'me'],
      ['chat', 'Explain', '--', '--select', '-h', '--'],
      ['chat', 'Explain this', '--no-open']
    ]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 0, args.join(' '));
      assert.strictEqual(result.stdout, 'Answer.\n');
      assert.strictEqual(result.stderr, '');
    }
  });

  assert.deepStrictEqual(bodies.map((body) => body.messages[0].content), [
    '-5°C in °F?',
    '- bullet --- x --a b=c',
    '--help me',
    'Explain --select -h --',
    'Explain this'
  ]);
  assert.deepStrictEqual(bodies[0], {
    messages: [{ role: 'user', content: '-5°C in °F?' }],
    stream: false
  });
});

test('CLI parses options before -- and keeps options after prompt words', async () => {
  const gatewayResponse = { message: 'JSON answer', provider: 'fixture' };
  const bodies = [];
  await withServer(async (request, response) => {
    bodies.push(JSON.parse(await readBody(request)));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(gatewayResponse));
  }, async (endpoint) => {
    for (const args of [['--json', 'chat', '--', '-v'], ['chat', 'Explain this', '--json']]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 0);
      assert.deepStrictEqual(JSON.parse(result.stdout), gatewayResponse);
      assert.strictEqual(result.stderr, '');
    }
  });
  assert.deepStrictEqual(bodies.map((body) => body.messages[0].content), ['-v', 'Explain this']);

  const cv = await runCli(['--no-open', '--', 'cv']);
  assert.strictEqual(cv.code, 0);
  assert.match(cv.stdout, /Link: https:\/\/omertekin2002\.github\.io\/resume/);
  assert.strictEqual(cv.stderr, '');
});

test('CLI rejects --select without a value', async () => {
  for (const args of [['--select'], ['--select', '--'], ['-s'], ['--select='], ['--select', '--', 'cv']]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 1, args.join(' '));
    assert.strictEqual(result.stdout, '');
    assert.match(result.stderr, /^Missing value for --select\n/);
    assert.match(result.stderr, /Usage:/);
  }

  // An option-shaped word after --select is a missing value, not an unknown choice,
  // even when a valid choice follows it.
  for (const args of [
    ['--select', '--help'],
    ['-s', '--no-open'],
    ['--select', '--cv'],
    ['--select', '-x'],
    ['chat', '--select', '--linear'],
    ['--select', '--no-open', 'cv']
  ]) {
    const result = await runCli(args);
    assert.strictEqual(result.code, 1, args.join(' '));
    assert.strictEqual(result.stdout, '', args.join(' '));
    assert.match(result.stderr, /^Missing value for --select\n/, args.join(' '));
    assert.match(result.stderr, /Usage:/, args.join(' '));
    assert.doesNotMatch(result.stderr, /Unknown choice/, args.join(' '));
  }

  // The explicit = form still treats the word as the value the user gave.
  const explicit = await runCli(['--select=--help']);
  assert.strictEqual(explicit.code, 1);
  assert.strictEqual(explicit.stdout, '');
  assert.match(explicit.stderr, /^Unknown choice: --help\n/);

  // An earlier error still wins over a later missing value.
  const unknownFirst = await runCli(['--bogus', '--select', '--help']);
  assert.strictEqual(unknownFirst.code, 1);
  assert.match(unknownFirst.stderr, /^Unknown option: --bogus\n/);

  for (const args of [['--select=linkedin', '--no-open'], ['--select', 'cv', '--no-open'], ['-s', 'website', '--no-open']]) {
    const valid = await runCli(args);
    assert.strictEqual(valid.code, 0, args.join(' '));
    assert.match(valid.stdout, /Link: https:\/\//, args.join(' '));
  }
});

test('CLI one-shot --json preserves the complete gateway response', async () => {
  const gatewayResponse = {
    message: 'JSON answer',
    provider: 'fixture',
    model: 'fixture-model',
    webSearchQuery: 'fixture query',
    webSources: [{ url: 'https://example.com' }],
    toolActivity: [{ id: 'search', tool: 'search_web', query: 'fixture query', status: 'complete' }]
  };

  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(gatewayResponse));
  }, async (endpoint) => {
    const result = await runCli(['--json', 'chat', 'Question'], {
      OTEKIN_CHAT_API_URL: endpoint
    });
    assert.strictEqual(result.code, 0);
    assert.deepStrictEqual(JSON.parse(result.stdout), gatewayResponse);
    assert.strictEqual(result.stderr, '');
  });
});

test('CLI one-shot --json escapes C1 and bidi controls in the reply, sources and URLs', async () => {
  const controls = '\u009B2J\u009D0;owned\u0007\u0085\u007F\u202E';
  const gatewayResponse = {
    message: `Answer ${controls} end`,
    provider: 'fixture',
    webSources: [{ title: `Title ${controls}`, url: `https://example.com/${controls}` }]
  };

  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(gatewayResponse));
  }, async (endpoint) => {
    const result = await runCli(['--json', 'chat', 'Question'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stderr, '');
    assert.doesNotMatch(result.stdout, /[\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/);
    for (const escape of ['\\u009b', '\\u009d', '\\u0085', '\\u007f', '\\u202e']) {
      assert.strictEqual(result.stdout.split(escape).length - 1, 3, escape);
    }
    assert.deepStrictEqual(JSON.parse(result.stdout), gatewayResponse);

    // Printed to a terminal, the output changes neither the title nor the screen.
    const emulator = new Terminal({ cols: 200, rows: 20, convertEol: true, allowProposedApi: true, scrollback: 0 });
    let title = null;
    emulator.onTitleChange((value) => { title = value; });
    await new Promise((resolve) => emulator.write('before\n', () => resolve(undefined)));
    await new Promise((resolve) => emulator.write(result.stdout, () => resolve(undefined)));
    const buffer = emulator.buffer.active;
    const screen = Array.from({ length: buffer.length }, (_, index) =>
      buffer.getLine(index).translateToString(true)).join('\n');
    emulator.dispose();
    assert.strictEqual(title, null);
    assert.match(screen, /^before\n\{/);
    assert.match(screen, /"message": "Answer \\u009b2J\\u009d0;owned\\u0007\\u0085\\u007f\\u202e end"/);
  });
});

test('CLI one-shot --json output is byte-identical to JSON.stringify without control characters', async () => {
  const gatewayResponse = { message: 'Ömer · Koç 界 \u{1F469}\u200D\u{1F4BB}', webSources: [{ title: 'T', url: 'https://e.test' }] };
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(gatewayResponse));
  }, async (endpoint) => {
    const result = await runCli(['--json', 'chat', 'Question'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stdout, JSON.stringify(gatewayResponse, null, 2) + '\n');
  });
});

test('CLI one-shot piped output lists each source with its full title and URL', async () => {
  const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/very-long-token';
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      message: `Answer with a citation [1].\n\nSources:\n1. [example.com](<${redirect}>)`,
      webSources: [{ title: 'example.com', url: redirect, snippet: 'Supporting evidence.' }]
    }));
  }, async (endpoint) => {
    const result = await runCli(['chat', 'Question'], {
      OTEKIN_CHAT_API_URL: endpoint
    });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stdout, `Answer with a citation [1].\n\nSources:\n1. example.com ${redirect}\n`);
    assert.strictEqual(result.stderr, '');
  });
});

// A reply citing gapped sources: a title over 48 characters, one with no URL, one with an unsafe URL
// and one with bidi and zero-width characters in its title.
const LONG_TITLE = 'A source title that is much longer than forty-eight characters, kept whole';
const GAPPED_REPLY = {
  message: 'Answer \u202ewith\u202c citations\u200b [1][65][70][80].',
  webSources: [
    { number: 1, title: LONG_TITLE, url: 'https://example.com/a?q=1' },
    { number: 65, title: 'Title without a safe URL' },
    { number: 70, title: 'Unsafe link', url: 'javascript:alert(1)' },
    { number: 80, title: '\u202eEvil\u202c title\u200b', url: 'https://example.com/d' }
  ]
};
const GAPPED_LIST = [
  'Answer with citations [1][65][70][80].',
  '',
  'Sources:',
  `1. ${LONG_TITLE} https://example.com/a?q=1`,
  '65. Title without a safe URL',
  '70. Unsafe link',
  '80. Evil title https://example.com/d'
].join('\n') + '\n';

test('CLI one-shot piped output keeps gapped numbers and long titles, never printing unsafe URLs', async () => {
  for (const [reply, expected] of [
    [GAPPED_REPLY, GAPPED_LIST],
    // A gateway footer line with a link that isn't http(s) is dropped; a safe footer link replaces an unsafe one.
    [{
      message: 'Answer [3][4].\n\nSources:\n- [3] [Data](<data:text/html,hi>)\n- [4] [Kept](<https://example.com/4>)',
      webSources: [{ number: 3, title: 'Data', url: 'data:text/html,hi' }, { number: 4, title: 'Kept', url: 'javascript:void(0)' }]
    }, 'Answer [3][4].\n\nSources:\n4. Kept https://example.com/4\n'],
    // A reply that cites nothing prints only its answer.
    [{ message: 'No sources here.\n\n', webSources: [] }, 'No sources here.\n']
  ]) {
    await withServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(reply));
    }, async (endpoint) => {
      const result = await runCli(['chat', 'Question'], { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 0);
      assert.strictEqual(result.stdout, expected);
      assert.doesNotMatch(result.stdout, /javascript:|data:text|\u001b|[\u200b\u202a-\u202e]/);
      assert.strictEqual(result.stderr, '');
      // One owner of the list format: piped one-shot output is linear chat's reply, byte for byte.
      assert.strictEqual(result.stdout, formatLinearReply(reply) + '\n');
    });
  }
});

test('CLI one-shot chat prints the answer and sources without bidi overrides or zero-width characters', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      message: 'Answer \u202egnp.exe\u202c\u200b [1].\n\nSources:\n1. [Title \u2067evil\u2069\ufeff](https://example.com/a)',
      webSources: [{ title: 'Title \u2067evil\u2069\ufeff', url: 'https://example.com/a' }]
    }));
  }, async (endpoint) => {
    const result = await runCli(['chat', 'Question'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stdout, 'Answer gnp.exe [1].\n\nSources:\n1. Title evil https://example.com/a\n');
    assert.strictEqual(result.stderr, '');
  });
});

test('CLI chat failures show safe categories and request IDs while hiding response bodies', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(502, {
      'Content-Type': 'application/json',
      'X-Request-ID': 'gateway-request-123'
    });
    response.end(JSON.stringify({
      error: 'secret internal failure detail',
      code: 'generation_unavailable'
    }));
  }, async (endpoint, fixture) => {
    const posts = () => fixture.getRequests().filter((request) => request.method === 'POST').length;
    const result = await runCli(['chat', 'Question'], {
      OTEKIN_CHAT_API_URL: endpoint
    });
    assert.strictEqual(result.code, 1);
    assert.strictEqual(result.stdout, '');
    assert.match(result.stderr, /chat generation is temporarily unavailable/i);
    assert.match(result.stderr, /Request ID: gateway-request-123/);
    assert.doesNotMatch(result.stderr, /--research/);
    assert.doesNotMatch(result.stderr, /secret internal failure detail/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    // The question reached the gateway: never "not sent", and no /retry hint without a composer.
    assert.strictEqual(result.stderr, 'Chat error: Chat generation is temporarily unavailable. Try again later. ' +
      '(Request ID: gateway-request-123) The chat service may have received your question.\n');
    assert.strictEqual(posts(), 1);

    const json = await runCli(['--json', 'chat', 'Question'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(json.code, 1);
    assert.strictEqual(json.stdout, '');
    assert.strictEqual(json.stderr, result.stderr);
    assert.strictEqual(posts(), 2);
  });
});

test('CLI does not send conversation data when the health check fails', async () => {
  let chatRequests = 0;
  await withServer((request, response) => {
    chatRequests += 1;
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Should not be reached.' }));
  }, async (endpoint, fixture) => {
    const result = await runCli(['chat', 'Private question'], {
      OTEKIN_CHAT_API_URL: endpoint
    });
    assert.strictEqual(result.code, 1);
    assert.strictEqual(result.stdout, '');
    assert.match(result.stderr, /health check failed/i);
    // One-shot chat says the question never left, without a /retry hint it has no composer for.
    assert.strictEqual(result.stderr, 'Chat error: Chat service health check failed (HTTP 500). Your question was not sent.\n');
    assert.strictEqual(chatRequests, 0);
    assert.deepStrictEqual(
      fixture.getRequests().map((request) => `${request.method} ${request.url}`),
      ['GET /healthz']
    );

    const json = await runCli(['--json', 'chat', 'Private question'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(json.code, 1);
    assert.strictEqual(json.stdout, '');
    assert.strictEqual(json.stderr, result.stderr);
    assert.strictEqual(chatRequests, 0);
  }, (request, response) => {
    request.resume();
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'unavailable' }));
  });
});

// How long one refused connection to `port` takes to fail here: at once on Linux and macOS, but
// about 2 s on Windows, which retries a refused SYN. Timing bounds add it once per attempt.
function refusedConnectMs(port) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('error', () => resolve(Date.now() - startedAt));
    socket.once('connect', () => {
      socket.destroy();
      resolve(Date.now() - startedAt);
    });
  });
}

test('CLI says it cannot reach the chat service within seconds when the readiness check is refused', async () => {
  let refused = 0;
  await withTcpServer(() => {}, async (port) => { refused = port; });
  const connectMs = await refusedConnectMs(refused);
  const limitMs = 10000 + 3 * connectMs;
  for (const args of [['chat', 'hi'], ['--json', 'chat', 'hi']]) {
    const startedAt = Date.now();
    // Three refused readiness checks, 1 s then 2 s apart; the old wake-up budget was 2 minutes.
    const result = await runCli(args, { OTEKIN_CHAT_API_URL: `http://127.0.0.1:${refused}/chat` },
      [], '', ROOT, limitMs + 5000);
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < limitMs, `took ${elapsedMs} ms (one refused connect: ${connectMs} ms)`);
    assert.strictEqual(result.code, 1, args.join(' '));
    assert.strictEqual(result.stdout, '');
    assert.strictEqual(result.stderr, 'Chat error: Unable to reach chat service. Your question was not sent.\n');
  }
});

test('CLI rejects promptless non-TTY and promptless JSON chat locally', async () => {
  const nonTty = await runCli(['chat']);
  assert.strictEqual(nonTty.code, 1);
  assert.strictEqual(nonTty.stdout, '');
  assert.match(nonTty.stderr, /requires a prompt/i);

  const json = await runCli(['chat', '--json']);
  assert.strictEqual(json.code, 1);
  assert.strictEqual(json.stdout, '');
  assert.match(json.stderr, /does not support --json/i);
});

test('CLI one-shot, --json and piped runs never create the history file', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-cli-history-'));
  const file = path.join(directory, 'state', 'history.json');
  try {
    await withServer((request, response) => {
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ message: 'Answer.' }));
    }, async (endpoint) => {
      for (const args of [
        ['chat', 'Question'],
        ['--json', 'chat', 'Question'],
        ['chat', 'Question', '--no-history'],
        ['chat'],
        ['--select', 'chat'],
        []
      ]) {
        const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint, OTEKIN_HISTORY_FILE: file });
        assert.notStrictEqual(result.signal, 'SIGTERM', args.join(' '));
        assert.strictEqual(fs.existsSync(path.dirname(file)), false, args.join(' '));
      }
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// Runs a one-shot chat whose stdout claims to be a 60x15 terminal, and replays it in xterm.
async function runTtyChat(args, env) {
  const result = await runCli(args, Object.assign({ TERM: 'xterm-256color', NO_COLOR: undefined }, env), TTY_STDOUT);
  const emulator = new Terminal({ cols: 60, rows: 15, convertEol: true, allowProposedApi: true, scrollback: 0 });
  await new Promise((resolve) => emulator.write(result.stdout, () => resolve(undefined)));
  const buffer = emulator.buffer.active;
  result.screen = Array.from({ length: 15 }, (_, index) =>
    buffer.getLine(buffer.viewportY + index).translateToString(true)).join('\n').replace(/\s+$/, '');
  emulator.dispose();
  return result;
}

function streamReply(events) {
  return async (request, response) => {
    const body = JSON.parse(await readBody(request));
    assert.strictEqual(body.stream, true);
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    for (const event of events) {
      if (typeof event === 'number') await new Promise((resolve) => setTimeout(resolve, event));
      else response.write(JSON.stringify(event) + '\n');
    }
    response.end();
  };
}

test('CLI one-shot chat on a terminal streams a preview, then prints only the canonical answer', async () => {
  await withServer(streamReply([
    { type: 'delta', text: 'Provisional \u001b]52;c;ZXZpbA==\u0007text' },
    250,
    { type: 'delta', text: ' and \u001b[31mmore\u001b[0m' },
    250,
    { type: 'done', message: 'Canonical answer.' }
  ]), async (endpoint) => {
    const result = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(result.code, 0);
    assert.strictEqual(result.stderr, '');
    const provisional = result.stdout.indexOf('Provisional text and more');
    assert(provisional >= 0 && provisional < result.stdout.indexOf('Canonical answer.'));
    assert.doesNotMatch(result.stdout, /\u001b\]52|ZXZpbA|\u001b\[31m/);
    // After the erase, the bytes are exactly what a terminal got before streaming.
    assert(result.stdout.endsWith('\u001b[?25h\n\u001b[1m  AI\u001b[0m\n\nCanonical answer.\n\n'));
    assert.strictEqual(result.screen, '\n  AI\n\nCanonical answer.');
  });
});

test('CLI one-shot preview is erased when the stream fails or ends early', async () => {
  for (const ending of [[], [{ type: 'error', error: 'raw provider failure' }]]) {
    await withServer(streamReply([{ type: 'delta', text: 'Half an answer' }, 250, ...ending]), async (endpoint) => {
      const result = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(result.code, 1);
      assert.match(result.stdout, /Half an answer/);
      assert.match(result.stderr, /^Chat error: /);
      assert.doesNotMatch(result.stderr, /raw provider failure/);
      assert.strictEqual(result.screen, '');
      assert.match(result.stdout, /\u001b\[\?25h$/);
    });
  }
});

test('CLI one-shot preview follows NO_COLOR', async () => {
  await withServer(streamReply([{ type: 'delta', text: 'Plain preview' }, 250, { type: 'done', message: '**Plain** answer.' }]),
    async (endpoint) => {
      const result = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint, NO_COLOR: '1' });
      assert.strictEqual(result.code, 0);
      assert.match(result.stdout, /Plain preview/);
      assert.doesNotMatch(result.stdout, SGR);
      assert.strictEqual(result.screen, '\n  AI\n\n**Plain** answer.');
    });
});

const MOTION = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|\d+s\b/;

test('CLI one-shot --reduced-motion streams a still preview, with the flag or OTEKIN_REDUCED_MOTION', async () => {
  const events = [
    { type: 'tool', activity: { id: 's', tool: 'search_web', query: 'still', status: 'running' } },
    { type: 'delta', text: 'Still provisional' },
    1300,
    { type: 'tool', activity: { id: 's', tool: 'search_web', query: 'still', status: 'complete' } },
    { type: 'done', message: 'Still answer.' }
  ];
  for (const [args, env] of [[['chat', 'hi', '--reduced-motion'], {}], [['chat', 'hi'], { OTEKIN_REDUCED_MOTION: '1' }]]) {
    await withServer(streamReply(events), async (endpoint) => {
      const result = await runTtyChat(args, { OTEKIN_CHAT_API_URL: endpoint, ...env });
      assert.strictEqual(result.code, 0, result.stderr);
      assert.strictEqual(result.stderr, '');
      const provisional = result.stdout.indexOf('Still provisional');
      assert(provisional >= 0 && provisional < result.stdout.indexOf('Still answer.'));
      // Over a second with no new text or label: the status row is written once, never ticked.
      assert.strictEqual(result.stdout.split('… Writing').length - 1, 1);
      assert.doesNotMatch(result.stdout, MOTION);
      assert.strictEqual(result.screen, '\n  AI\n\nStill answer.');
    });
  }
  // Without it, the same reply ticks its spinner and seconds counter.
  await withServer(streamReply(events), async (endpoint) => {
    const result = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint, OTEKIN_REDUCED_MOTION: '0' });
    assert.strictEqual(result.code, 0);
    assert.match(result.stdout, /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Writing · 1s/);
  });
});

test('CLI --reduced-motion leaves piped and --json one-shot output unchanged', async () => {
  await withServer(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'A concise answer.', provider: 'fixture' }));
  }, async (endpoint) => {
    const piped = await runCli(['chat', 'hi', '--reduced-motion'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(piped.code, 0);
    assert.strictEqual(piped.stdout, 'A concise answer.\n');
    const json = await runTtyChat(['chat', 'hi', '--json', '--reduced-motion'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.deepStrictEqual(JSON.parse(json.stdout), { message: 'A concise answer.', provider: 'fixture' });
    assert.strictEqual(piped.stderr + json.stderr, '');
  });
});

test('CLI one-shot on a dumb terminal or with --json keeps the non-streaming output', async () => {
  const bodies = [];
  await withServer(async (request, response) => {
    bodies.push(JSON.parse(await readBody(request)));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'A concise answer.\n\n', provider: 'fixture' }));
  }, async (endpoint) => {
    const dumb = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint, TERM: 'dumb' });
    assert.strictEqual(dumb.code, 0);
    assert.strictEqual(dumb.stdout, 'A concise answer.\n');
    const json = await runTtyChat(['chat', 'hi', '--json'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(json.code, 0);
    assert.deepStrictEqual(JSON.parse(json.stdout), { message: 'A concise answer.\n\n', provider: 'fixture' });
    assert.strictEqual(dumb.stderr + json.stderr, '');
  });
  assert.deepStrictEqual(bodies.map((body) => body.stream), [false, false]);
});

test('CLI one-shot on a TERM=dumb terminal lists each source with its full title and URL', async () => {
  await withServer(async (request, response) => {
    assert.strictEqual(JSON.parse(await readBody(request)).stream, false);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(GAPPED_REPLY));
  }, async (endpoint) => {
    const dumb = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint, TERM: 'dumb' });
    assert.strictEqual(dumb.code, 0);
    assert.strictEqual(dumb.stdout, GAPPED_LIST);
    assert.strictEqual(dumb.stderr, '');
  });
});

test('CLI one-shot on a terminal keeps the compact clickable source row, with and without NO_COLOR', async () => {
  for (const env of [{}, { NO_COLOR: '1' }]) {
    await withServer(streamReply([{ type: 'done', ...GAPPED_REPLY }]), async (endpoint) => {
      const result = await runTtyChat(['chat', 'hi'], { OTEKIN_CHAT_API_URL: endpoint, ...env });
      assert.strictEqual(result.code, 0, result.stderr);
      assert.strictEqual(result.stderr, '');
      const link = (url, label) => `\u001b]8;;${url}\u0007${label}\u001b]8;;\u0007`;
      const row = 'Sources: ' + [
        link('https://example.com/a?q=1', '[1] A source title that is much longer than forty-e…'),
        '[65] Title without a safe URL',
        '[70] Unsafe link',
        link('https://example.com/d', '[80] Evil title')
      ].join(' · ');
      assert(result.stdout.includes(env.NO_COLOR ? row : `\u001b[2m${row}\u001b[0m`), JSON.stringify(result.stdout));
      if (env.NO_COLOR) assert.doesNotMatch(result.stdout, SGR);
      // The URLs are only link targets: the visible text is the compact row.
      // The 60-column screen wraps the row; joined again, it is the row's visible text, without URLs.
      assert.strictEqual(result.screen.split('\n').slice(5).join(''), 'Sources: [1] A source title that is ' +
        'much longer than forty-e… · [65] Title without a safe URL · [70] Unsafe link · [80] Evil title');
      assert.doesNotMatch(result.screen, /https?:|example\.com/);
    });
  }
});

function linearGateway(bodies, reply) {
  return async (request, response) => {
    const body = JSON.parse(await readBody(request));
    bodies.push(body);
    const result = reply(body, bodies.length);
    if (result.status) {
      response.writeHead(result.status, { 'Content-Type': 'application/json', 'X-Request-ID': 'linear-req-7' });
      response.end(JSON.stringify(result.body));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    for (const event of result.events) response.write(JSON.stringify(event) + '\n');
    response.end();
  };
}

function sourcedReply(number) {
  return {
    events: [
      { type: 'tool', activity: { id: `s${number}`, tool: 'search_web', query: `query ${number}`, status: 'running' } },
      { type: 'delta', text: `Provisional ${number}` },
      { type: 'tool', activity: { id: `s${number}`, tool: 'search_web', query: `query ${number}`, status: 'complete' } },
      {
        type: 'done',
        message: `Answer ${number} [1].\n\nSources:\n1. [Example ${number}](https://example.com/${number})`,
        model: 'fixture-model',
        webSources: [{ title: `Example ${number}`, url: `https://example.com/${number}` }]
      }
    ]
  };
}

test('CLI linear chat reads piped questions, keeps context and prints each final answer once', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
    for (const env of [{}, { NO_COLOR: '1' }]) {
      bodies.length = 0;
      const result = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint, ...env }, [], 'Q1\nQ2\n');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(result.stderr, '');
      assert.strictEqual(bodies.length, 2);
      assert.deepStrictEqual(bodies[1].messages.map((message) => [message.role, message.content.split('\n')[0]]), [
        ['user', 'Q1'], ['assistant', 'Answer 1 [1].'], ['user', 'Q2']
      ]);
      for (const number of [1, 2]) {
        assert.strictEqual(result.stdout.split(`Answer ${number} [1].`).length - 1, 1);
        assert.strictEqual(result.stdout.split(`Searching: query ${number}`).length - 1, 1);
        assert.match(result.stdout, new RegExp(`fixture-model:\\nAnswer ${number} \\[1\\]\\.\\n\\nSources:\\n1\\. Example ${number} https://example\\.com/${number}\\n`));
      }
      assert.doesNotMatch(result.stdout, /Provisional/);
      assert.doesNotMatch(result.stdout, REDRAW);
      assert.doesNotMatch(result.stdout, SGR);
    }
  });
});

test('CLI linear chat on a NO_COLOR or dumb terminal never redraws or colors', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
    for (const env of [{ TERM: 'xterm-256color', NO_COLOR: '1' }, { TERM: 'dumb', NO_COLOR: undefined }]) {
      const result = await runCli(['chat', '--linear', 'hello'], { OTEKIN_CHAT_API_URL: endpoint, ...env }, TTY_STDOUT, '');
      assert.strictEqual(result.code, 0);
      assert.match(result.stdout, /You: hello\nResearching…\nSearching: query \d\nfixture-model:\n/);
      assert.doesNotMatch(result.stdout, REDRAW);
      assert.doesNotMatch(result.stdout, SGR);
    }
  });
});

test('CLI linear chat sends a prompt argument as the first turn, then continues', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
    const result = await runCli(['chat', '--linear', 'first'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'second\n');
    assert.strictEqual(result.code, 0);
    assert.deepStrictEqual(bodies.map((body) => body.messages.at(-1).content), ['first', 'second']);
    assert.strictEqual(bodies[1].messages[0].content, 'first');
  });
});

test('CLI linear chat accepts --reduced-motion and prints exactly what it prints without it', async () => {
  const outputs = [];
  for (const args of [['chat', '--linear', 'first'], ['chat', '--linear', '--reduced-motion', 'first']]) {
    await withServer(linearGateway([], () => ({ events: [{ type: 'done', message: 'Still answer.', model: 'fixture-model' }] })),
      async (endpoint) => {
        const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], '');
        assert.strictEqual(result.code, 0, args.join(' '));
        outputs.push(result.stdout + result.stderr);
      });
  }
  assert.match(outputs[0], /Still answer\./);
  assert.strictEqual(outputs[1], outputs[0]);
});

test('CLI linear chat sends a prompt argument that looks like a command as a question', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
    for (const args of [['chat', '--linear', '--', '/exit'], ['chat', '--linear', '/exit']]) {
      bodies.length = 0;
      // The piped /exit still ends the session, so the line after it is never sent.
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], 'second\n/exit\nthird\n');
      assert.strictEqual(result.code, 0);
      assert.strictEqual(result.stderr, '');
      assert.deepStrictEqual(bodies.map((body) => body.messages.at(-1).content), ['/exit', 'second']);
      assert.strictEqual(bodies[1].messages[0].content, '/exit');
      assert.match(result.stdout, /You: \/exit\nResearching…\n/);
    }
  });
});

// A raw TCP listener for the chat URL: `onConnection` decides what happens to each accepted socket.
async function withTcpServer(onConnection, run) {
  const server = net.createServer(onConnection);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const { port } = /** @type {import('net').AddressInfo} */ (server.address());
  try {
    await run(port);
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
}

test('CLI chat says a chat request that never connected was not sent, in one-shot and linear chat', async () => {
  let refused = 0;
  await withTcpServer(() => {}, async (port) => { refused = port; });
  // The readiness route answers, but the chat URL is refused or isn't HTTP, so the question never left.
  await withServer(() => {
    throw new Error('the chat route must not be reached');
  }, async (endpoint, fixture) => {
    const health = new URL('/healthz', endpoint).href;
    for (const [chat, category] of [
      [`http://127.0.0.1:${refused}/v1/chat`, 'Unable to reach chat service.'],
      ['ftp://127.0.0.1/chat', 'Chat service URL must use HTTP or HTTPS.']
    ]) {
      const env = { OTEKIN_CHAT_HEALTH_URL: health, OTEKIN_CHAT_API_URL: chat };
      const oneShot = await runCli(['chat', 'hello'], env);
      assert.strictEqual(oneShot.code, 1);
      assert.strictEqual(oneShot.stdout, '');
      assert.strictEqual(oneShot.stderr, `Chat error: ${category} Your question was not sent.\n`);
      const json = await runCli(['--json', 'chat', 'hello'], env);
      assert.strictEqual(json.stderr, oneShot.stderr);
      // The same retry hints as a failed readiness check: none for piped lines, /retry at a terminal.
      const piped = await runCli(['chat', '--linear'], env, [], 'Q1\n');
      assert.strictEqual(piped.stderr, `Chat error: ${category} Your question was not sent.\n`);
      const typed = await runCli(['chat', '--linear'], env, TTY_STDIN, 'Q1\n');
      assert.strictEqual(typed.stderr, `Chat error: ${category} Your question was not sent. Type /retry to send it again.\n`);
    }
    assert(fixture.getRequests().every((request) => request.method === 'GET' && request.url === '/healthz'));
  });
});

test('CLI chat says a chat request that connected may have been received, even with no reply', async () => {
  const received = [];
  // The chat server reads the question, then drops the connection without answering.
  await withTcpServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (chunk) => {
      received.push(chunk.toString('utf8').split('\r\n')[0]);
      socket.destroy();
    });
  }, async (port) => {
    await withServer(() => {
      throw new Error('the chat route must not be reached');
    }, async (endpoint) => {
      const env = { OTEKIN_CHAT_HEALTH_URL: new URL('/healthz', endpoint).href, OTEKIN_CHAT_API_URL: `http://127.0.0.1:${port}/v1/chat` };
      const oneShot = await runCli(['chat', 'hello'], env);
      assert.strictEqual(oneShot.code, 1);
      assert.strictEqual(oneShot.stderr, 'Chat error: Unable to reach chat service. The chat service may have received your question.\n');
      const typed = await runCli(['chat', '--linear'], env, TTY_STDIN, 'Q1\n');
      assert.strictEqual(typed.stderr, 'Chat error: Unable to reach chat service. ' +
        'The chat service may have received your question. Type /retry to send it again.\n');
    });
  });
  assert.deepStrictEqual(received, ['POST /v1/chat HTTP/1.1', 'POST /v1/chat HTTP/1.1']);
});

test('CLI linear chat says a question was not sent when the health check fails, and sends nothing', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint, fixture) => {
    const result = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q1\nQ2\n');
    // Both questions failed, so a script sees exit code 1.
    assert.strictEqual(result.code, 1);
    // Piped questions run in order, so there is no /retry hint.
    assert.strictEqual(result.stderr,
      'Chat error: Chat service health check failed (HTTP 500). Your question was not sent.\n'.repeat(2));
    assert.strictEqual(bodies.length, 0);
    assert(fixture.getRequests().every((request) => request.method === 'GET'));
  }, (request, response) => {
    request.resume();
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'unavailable' }));
  });
});

test('CLI linear chat reports a gateway error and keeps going with the previous history', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => number === 2
    ? { status: 502, body: { error: 'secret provider detail', code: 'generation_unavailable' } }
    : sourcedReply(number)), async (endpoint) => {
    const result = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q1\nQ2\nQ3\n');
    // Q2 failed, so the run exits 1 although Q3 was answered.
    assert.strictEqual(result.code, 1);
    // Piped questions run in order, so there is no /retry hint.
    assert.strictEqual(result.stderr,
      'Chat error: Chat generation is temporarily unavailable. Try again later. (Request ID: linear-req-7) ' +
      'The chat service may have received your question.\n');
    assert.doesNotMatch(result.stdout + result.stderr, /secret provider detail/);
    assert.deepStrictEqual(bodies[2].messages.map((message) => message.content.split('\n')[0]), ['Q1', 'Answer 1 [1].', 'Q3']);
    assert.match(result.stdout, /Answer 3 \[1\]\./);
  });
});

test('CLI piped linear chat exits 1 when any question failed and 0 when every question was answered', async () => {
  let refused = 0;
  await withTcpServer(() => {}, async (port) => { refused = port; });
  const down = { OTEKIN_CHAT_API_URL: `http://127.0.0.1:${refused}/chat` };
  const unreachable = 'Chat error: Unable to reach chat service. Your question was not sent.\n';
  // Nothing answers: every question fails, whether piped or given as the prompt with empty stdin.
  for (const { args, input, errors } of [
    { args: ['chat', '--linear'], input: 'q1\nq2\n', errors: 2 },
    { args: ['chat', '--linear', 'q1'], input: '', errors: 1 }
  ]) {
    const result = await runCli(args, down, [], input, ROOT, 30000);
    assert.strictEqual(result.code, 1, args.join(' '));
    assert.strictEqual(result.stderr, unreachable.repeat(errors), args.join(' '));
  }
  // A question that can't be prepared, because it is over the length limit, is never sent and also fails.
  const tooLong = await runCli(['chat', '--linear'], down, [], `${'x'.repeat(4001)}\n`);
  assert.strictEqual(tooLong.code, 1);
  assert.strictEqual(tooLong.stderr, 'Chat error: Chat prompt cannot exceed 4000 characters.\n');

  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => number === 1
    ? { status: 502, body: { error: 'provider detail', code: 'generation_unavailable' } }
    : sourcedReply(number)), async (endpoint) => {
    // The first question fails and the second is answered: its answer is on stdout, and the run exits 1.
    const mixed = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'q1\nq2\n');
    assert.strictEqual(mixed.code, 1);
    assert.match(mixed.stderr, /^Chat error: Chat generation is temporarily unavailable\./);
    assert.match(mixed.stdout, /Answer 2 \[1\]\./);
    // /retry answers the failed question, and the run still exits 1.
    bodies.length = 0;
    const retried = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'q1\n/retry\n');
    assert.strictEqual(retried.code, 1);
    assert.match(retried.stdout, /Answer 2 \[1\]\./);
  });

  await withServer(linearGateway([], (_body, number) => sourcedReply(number)), async (endpoint) => {
    for (const { args, input } of [{ args: ['chat', '--linear'], input: 'q1\nq2\n' }, { args: ['chat', '--linear', 'q1'], input: '' }]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], input);
      assert.strictEqual(result.code, 0, args.join(' '));
      assert.strictEqual(result.stderr, '', args.join(' '));
    }
  });
});

test('CLI linear chat at a terminal exits 0 after a failed question', async () => {
  let refused = 0;
  await withTcpServer(() => {}, async (port) => { refused = port; });
  const result = await runCli(['chat', '--linear', '--no-history'], { OTEKIN_CHAT_API_URL: `http://127.0.0.1:${refused}/chat` },
    TTY_STDIN, 'q1\n/exit\n', ROOT, 30000);
  assert.strictEqual(result.code, 0);
  assert.strictEqual(result.stderr, 'Chat error: Unable to reach chat service. Your question was not sent. Type /retry to send it again.\n');
});

test('CLI linear chat /save writes to the current directory and /retry replaces the saved answer', async () => {
  const bodies = [];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-cli-linear-'));
  try {
    await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
      const result = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q1\n/save\n/retry\n/save\n', directory);
      assert.strictEqual(result.code, 0);
      assert.strictEqual(result.stderr, '');
      assert.deepStrictEqual(bodies.map((body) => body.messages.map((message) => message.content)), [['Q1'], ['Q1']]);
      assert.strictEqual(fs.readdirSync(directory).length, 2);
      // In the order they were saved, which the printed paths give.
      const saved = [...result.stdout.matchAll(/^Saved the conversation to (.+)$/gm)].map((match) => match[1]);
      assert.strictEqual(saved.length, 2);
      saved.forEach((file) => {
        // Only the folder name: process.cwd() may spell the temp path differently, as macOS does.
        assert.strictEqual(path.basename(path.dirname(file)), path.basename(directory));
        assert.match(path.basename(file), /^otekin-chat-\d{8}-\d{6}(-2)?\.md$/);
      });
      const [first, second] = saved.map((file) => fs.readFileSync(file, 'utf8'));
      assert.match(first, /## You\n\nQ1\n\n## fixture-model · [^\n]+\n\nAnswer 1 \[1\]\./);
      // The retry's answer replaced the first one: the second save holds one answer, not two.
      assert.match(second, /Answer 2 \[1\]\./);
      assert.doesNotMatch(second, /Answer 1/);
      assert.strictEqual(second.split('## You').length - 1, 1);
      assert.doesNotMatch(first + second, /Searching|Provisional/);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI opens linear chat for a promptless chat on a TERM=dumb terminal', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
    const dumb = await runCli(['chat'], { OTEKIN_CHAT_API_URL: endpoint, TERM: 'dumb', OTEKIN_NO_HISTORY: '1' },
      TTY_STDIN.concat(TTY_STDOUT), 'Q1\n/exit\n');
    assert.strictEqual(dumb.code, 0);
    assert.match(dumb.stdout, /^otekin linear chat/);
    assert.match(dumb.stdout, /Answer 1 \[1\]\./);
    assert.doesNotMatch(dumb.stdout, REDRAW);
    assert.strictEqual(bodies.length, 1);

    // Piped stdin still needs a prompt, even on a dumb terminal, and so does --non-interactive.
    for (const [nodeArgs, args] of [[TTY_STDOUT, ['chat']], [TTY_STDIN.concat(TTY_STDOUT), ['chat', '--non-interactive']]]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint, TERM: 'dumb' }, nodeArgs, 'Q\n');
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.match(result.stderr, /requires a prompt/i);
    }
    assert.strictEqual(bodies.length, 1);
  });
});

test('CLI opens linear chat for --select chat on a TERM=dumb terminal, after the profile', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-select-linear-'));
  const file = path.join(directory, 'state', 'history.json');
  const bodies = [];
  const tty = TTY_STDIN.concat(TTY_STDOUT);
  try {
    await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
      const env = { OTEKIN_CHAT_API_URL: endpoint, TERM: 'dumb', OTEKIN_HISTORY_FILE: file };
      // --no-history and --reduced-motion apply as they do for `otekin chat`: nothing is saved.
      for (const args of [['--select', 'chat', '--no-history', '--reduced-motion'], ['-s', 'chat', '--no-history']]) {
        const result = await runCli(args, env, tty, 'Q1\n/exit\n');
        assert.strictEqual(result.code, 0, args.join(' '));
        assert(result.stdout.startsWith(`${GREETING}\n${TAGLINE}\n\notekin linear chat`), args.join(' '));
        assert.match(result.stdout, /Answer \d \[1\]\./, args.join(' '));
        assert.doesNotMatch(result.stdout, REDRAW, args.join(' '));
        assert.strictEqual(result.stderr, '', args.join(' '));
        assert.strictEqual(fs.existsSync(path.dirname(file)), false, args.join(' '));
      }
      assert.strictEqual(bodies.length, 2);

      // Ending the input ends the chat too, and without --no-history it is saved like `otekin chat`.
      const saved = await runCli(['--select', 'chat'], env, tty, 'Q3\n');
      assert.strictEqual(saved.code, 0);
      assert.match(saved.stdout, /Answer 3 \[1\]\./);
      assert.deepStrictEqual(chatHistory.loadHistory(file).prompts, ['Q3']);

      // --non-interactive keeps the "requires a terminal" error, as for `otekin chat --non-interactive`.
      const refused = await runCli(['--select', 'chat', '--non-interactive'], env, tty, 'Q\n');
      assert.strictEqual(refused.code, 1);
      assert.strictEqual(refused.stdout, `${GREETING}\n${TAGLINE}\n\n`);
      assert.match(refused.stderr, /^Interactive chat requires a terminal\./);
      assert.strictEqual(bodies.length, 3);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI rejects --linear with --json or without chat, sending nothing', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: 'Should not be reached.' }));
  }, async (endpoint, fixture) => {
    for (const args of [['chat', '--linear', '--json'], ['--json', 'chat', '--linear', 'hi']]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q\n');
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.strictEqual(result.stdout, '');
      assert.match(result.stderr, /Linear chat does not support --json/);
    }
    for (const args of [['--linear'], ['cv', '--linear', '--no-open'], ['pilcrow', '--linear']]) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q\n');
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.strictEqual(result.stdout, '');
    }
    assert.deepStrictEqual(fixture.getRequests(), []);
  });
});

function healthReply(statusCode, body, headers) {
  return (request, response) => {
    request.resume();
    response.writeHead(statusCode, Object.assign({ 'Content-Type': 'application/json' }, headers));
    response.end(JSON.stringify(body));
  };
}

function noChat() {
  throw new Error('chat --status must not send a chat request');
}

function hostOf(endpoint) {
  return new URL(endpoint).host;
}

test('CLI chat --status reports a reachable service with one GET and no chat request', async () => {
  await withServer(noChat, async (endpoint, fixture) => {
    const human = await runCli(['chat', '--status'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(human.code, 0);
    assert.strictEqual(human.stderr, '');
    assert.match(human.stdout,
      new RegExp(`^Chat service: reachable \\(${hostOf(endpoint).replace(/\./g, '\\.')}, \\d+\\.\\d s, Request ID: health-ok\\)\\n$`));
    assert.deepStrictEqual(fixture.getRequests().map((item) => `${item.method} ${item.url}`), ['GET /healthz']);

    const json = await runCli(['--json', 'chat', '--status'], { OTEKIN_CHAT_API_URL: endpoint });
    assert.strictEqual(json.code, 0);
    assert.strictEqual(json.stderr, '');
    const report = JSON.parse(json.stdout);
    assert.deepStrictEqual(Object.keys(report),
      ['status', 'endpoint', 'httpStatus', 'requestId', 'elapsedMs', 'message']);
    assert.strictEqual(report.status, 'reachable');
    assert.strictEqual(report.endpoint, endpoint.replace('/v1/chat', '/healthz'));
    assert.strictEqual(report.httpStatus, 200);
    assert.strictEqual(report.requestId, 'health-ok');
    assert.strictEqual(typeof report.elapsedMs, 'number');
    assert.strictEqual(report.message, 'Chat service is reachable.');
    assert.deepStrictEqual(fixture.getRequests().map((item) => `${item.method} ${item.url}`),
      ['GET /healthz', 'GET /healthz']);
  }, healthReply(200, { ok: true }, { 'X-Request-ID': 'health-ok' }));
});

test('CLI chat --status reports waking and unavailable services with exit code 1 and no retries', async () => {
  for (const [statusCode, state, message] of [
    [502, 'waking', 'Chat service is not ready yet (HTTP 502); it may be waking up.'],
    [503, 'waking', 'Chat service is not ready yet (HTTP 503); it may be waking up.'],
    [504, 'waking', 'Chat service is not ready yet (HTTP 504); it may be waking up.'],
    [500, 'unavailable', 'Chat service health check failed (HTTP 500).'],
    [404, 'unavailable', 'Chat service health check failed (HTTP 404).']
  ]) {
    await withServer(noChat, async (endpoint, fixture) => {
      const human = await runCli(['chat', '--status'], { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(human.code, 1, String(statusCode));
      assert.strictEqual(human.stderr, '');
      assert.match(human.stdout, new RegExp(`^Chat service: ${state} \\(${hostOf(endpoint).replace(/\./g, '\\.')}, \\d+\\.\\d s\\)\\. `));
      assert.ok(human.stdout.endsWith(` ${message}\n`), human.stdout);

      const json = await runCli(['chat', '--status', '--json'], { OTEKIN_CHAT_API_URL: endpoint });
      assert.strictEqual(json.code, 1, String(statusCode));
      const report = JSON.parse(json.stdout);
      assert.strictEqual(report.status, state);
      assert.strictEqual(report.httpStatus, statusCode);
      assert.strictEqual(report.requestId, null);
      assert.strictEqual(report.message, message);
      assert.deepStrictEqual(fixture.getRequests().map((item) => `${item.method} ${item.url}`),
        ['GET /healthz', 'GET /healthz'], String(statusCode));
    }, healthReply(statusCode, { error: 'down' }));
  }

  const refused = await runCli(['chat', '--status', '--json']);
  assert.strictEqual(refused.code, 1);
  assert.deepStrictEqual(Object.assign(JSON.parse(refused.stdout), { elapsedMs: 0 }), {
    status: 'unavailable',
    endpoint: 'http://127.0.0.1:1/healthz',
    httpStatus: null,
    requestId: null,
    elapsedMs: 0,
    message: 'Unable to reach chat service.'
  });
});

// A gateway written byte by byte, so a header can carry characters Node's server refuses to send.
async function withRawHealth(head, run) {
  const server = net.createServer((socket) => {
    socket.once('data', () => socket.end(Buffer.from(`${head}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`, 'latin1')));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  try {
    const { port } = /** @type {import('net').AddressInfo} */ (server.address());
    await run(`http://127.0.0.1:${port}/v1/chat`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('CLI chat --status never prints control characters from a hostile request ID', async () => {
  // Node's client accepts C1 bytes in a header value and refuses ESC and BEL outright.
  for (const head of [
    'HTTP/1.1 503 Service Unavailable\r\nX-Request-ID: evil\u009b31mred­',
    'HTTP/1.1 503 Service Unavailable\r\nX-Request-ID: evil\u001b]52;c;ZXZpbA==\u0007'
  ]) {
    await withRawHealth(head, async (endpoint) => {
      for (const args of [['chat', '--status'], ['chat', '--status', '--json']]) {
        const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint });
        assert.strictEqual(result.code, 1);
        assert.doesNotMatch(result.stdout, /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]|evil/);
        assert.doesNotMatch(result.stdout, /Request ID/);
        if (args.includes('--json')) assert.strictEqual(JSON.parse(result.stdout).requestId, null);
      }
    });
  }
});

test('CLI chat --status reports an invalid URL override as unavailable', async () => {
  const human = await runCli(['chat', '--status'], { OTEKIN_CHAT_API_URL: 'not a url' });
  assert.strictEqual(human.code, 1);
  assert.match(human.stdout, /^Chat service: unavailable \(\d+\.\d s\)\. Chat service URL is invalid\.\n$/);

  const json = await runCli(['chat', '--status', '--json'], {
    OTEKIN_CHAT_HEALTH_URL: 'file:///tmp/healthz'
  });
  assert.strictEqual(json.code, 1);
  const report = JSON.parse(json.stdout);
  assert.strictEqual(report.status, 'unavailable');
  assert.strictEqual(report.endpoint, null);
  assert.strictEqual(report.message, 'Chat service health URL must use HTTP or HTTPS.');
});

test('CLI chat --status honours OTEKIN_CHAT_HEALTH_URL and never shows its credentials or query', async () => {
  await withServer((request, response) => {
    if (request.method !== 'GET' || !request.url.startsWith('/ready')) noChat();
    healthReply(200, { ok: true })(request, response);
  }, async (endpoint, fixture) => {
    const url = new URL(endpoint.replace('/v1/chat', '/ready?token=secret#frag'));
    url.username = 'user';
    url.password = 'hunter2';
    for (const args of [['chat', '--status'], ['chat', '--status', '--json']]) {
      const result = await runCli(args, { OTEKIN_CHAT_HEALTH_URL: url.href });
      assert.strictEqual(result.code, 0);
      assert.doesNotMatch(result.stdout, /user|hunter2|secret|frag/);
    }
    const report = JSON.parse((await runCli(['chat', '--status', '--json'], { OTEKIN_CHAT_HEALTH_URL: url.href })).stdout);
    assert.strictEqual(report.endpoint, endpoint.replace('/v1/chat', '/ready'));
    assert.deepStrictEqual(fixture.getRequests().map((item) => `${item.method} ${item.url}`),
      ['GET /ready?token=secret', 'GET /ready?token=secret', 'GET /ready?token=secret']);
  });
});

test('CLI chat --status rejects a prompt, --linear or a missing chat command, sending nothing', async () => {
  await withServer(noChat, async (endpoint, fixture) => {
    /** @type {Array<[string[], RegExp]>} */
    const cases = [
      [['--status'], /^--status works only with chat\. Run "otekin chat --status"\.\n$/],
      [['cv', '--status', '--no-open'], /^--status works only with chat/],
      [['--json', '--status'], /^--status works only with chat/],
      [['chat', '--status', 'Is it up?'], /^--status does not take a prompt\. Run "otekin chat --status" on its own\.\n$/],
      [['chat', '--status', '--', '--help'], /^--status does not take a prompt/],
      [['chat', '--status', '--linear'], /^--status does not take --linear\. Run "otekin chat --status" on its own\.\n$/],
      [['pilcrow', '--status'], /^Pilcrow installation accepts only/],
      [['chat', '--statuses'], /^Unknown option: --statuses\n/]
    ];
    for (const [args, message] of cases) {
      const result = await runCli(args, { OTEKIN_CHAT_API_URL: endpoint }, [], 'Q\n');
      assert.strictEqual(result.code, 1, args.join(' '));
      assert.strictEqual(result.stdout, '', args.join(' '));
      assert.match(result.stderr, message, args.join(' '));
    }
    assert.deepStrictEqual(fixture.getRequests(), []);
  });
});

test('CLI chat --status on a terminal never opens a chat or touches the history file', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-cli-status-'));
  const missing = path.join(directory, 'state', 'history.json');
  const existing = path.join(directory, 'history.json');
  fs.writeFileSync(existing, '{"not":"a history"}');
  const before = fs.statSync(existing).mtimeMs;
  try {
    await withServer(noChat, async (endpoint, fixture) => {
      for (const file of [missing, existing]) {
        for (const extra of [[], ['--json'], ['--reduced-motion']]) {
          const result = await runCli(['chat', '--status'].concat(extra), {
            OTEKIN_CHAT_API_URL: endpoint,
            OTEKIN_HISTORY_FILE: file,
            TERM: 'xterm-256color'
          }, TTY_STDIN.concat(TTY_STDOUT));
          assert.strictEqual(result.code, 0, extra.join(' '));
          assert.doesNotMatch(result.stdout, REDRAW);
          assert.doesNotMatch(result.stdout, /You:|Continuing/);
        }
      }
      assert.strictEqual(fs.existsSync(path.dirname(missing)), false);
      assert.strictEqual(fs.readFileSync(existing, 'utf8'), '{"not":"a history"}');
      assert.strictEqual(fs.statSync(existing).mtimeMs, before);
      assert.ok(fixture.getRequests().every((item) => item.method === 'GET' && item.url === '/healthz'));
    }, healthReply(200, { ok: true }));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

if (process.platform !== 'win32') {
  test('CLI chat --status exits 130 without an error line when Ctrl+C cancels it', async () => {
    let arrived;
    const requested = new Promise((resolve) => {
      arrived = resolve;
    });
    await withServer(noChat, async (endpoint) => {
      const child = spawn(process.execPath, [CLI, 'chat', '--status'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, { OTEKIN_CHAT_API_URL: endpoint, OTEKIN_CHAT_HEALTH_URL: '' }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const output = [];
      child.stdout.on('data', (chunk) => output.push(chunk));
      child.stderr.on('data', (chunk) => output.push(chunk));
      const closed = new Promise((resolve) => child.once('close', (code) => resolve(code)));
      await requested;
      child.kill('SIGINT');
      assert.strictEqual(await closed, 130);
      assert.strictEqual(Buffer.concat(output).toString('utf8'), '');
    }, (request) => {
      request.resume();
      arrived();
    });
  });
}

test('CLI help documents chat --status, its states, JSON fields and exit codes', async () => {
  const help = await runCli(['--help']);
  assert.strictEqual(help.code, 0);
  assert.match(help.stdout, /npx otekin chat --status/);
  assert.match(help.stdout, /--status\s+With chat: check once whether the chat service is up/);
  for (const word of ['reachable', 'waking', 'unavailable', 'httpStatus', 'requestId', 'elapsedMs', 'Exit code 0', '130']) {
    assert.ok(help.stdout.includes(word), word);
  }
  assert.match(help.stdout, /no conversation content, and no research or model\s+providers/);
});

test('CLI piped linear chat never creates or changes the history file', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-linear-history-'));
  const file = path.join(directory, 'history.json');
  const absent = path.join(directory, 'state', 'history.json');
  fs.writeFileSync(file, '{"saved":true}');
  try {
    await withServer(linearGateway([], (_body, number) => sourcedReply(number)), async (endpoint) => {
      for (const target of [file, absent]) {
        const result = await runCli(['chat', '--linear'], { OTEKIN_CHAT_API_URL: endpoint, OTEKIN_HISTORY_FILE: target }, [], 'Q1\nQ2\n');
        assert.strictEqual(result.code, 0);
      }
    });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"saved":true}');
    assert.strictEqual(fs.existsSync(path.dirname(absent)), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI linear chat at a terminal saves history and continues it in the next run', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-linear-tty-history-'));
  const file = path.join(directory, 'state', 'history.json');
  const bodies = [];
  try {
    await withServer(linearGateway(bodies, (_body, number) => sourcedReply(number)), async (endpoint) => {
      const env = { OTEKIN_CHAT_API_URL: endpoint, OTEKIN_HISTORY_FILE: file };
      const first = await runCli(['chat', '--linear'], env, TTY_STDIN, 'Q1\n');
      assert.strictEqual(first.code, 0);
      assert.doesNotMatch(first.stdout, /Continuing/);
      const saved = chatHistory.loadHistory(file);
      assert(saved, 'the first run saved its conversation');
      assert.deepStrictEqual(saved.prompts, ['Q1']);
      assert.deepStrictEqual(saved.messages.map((message) => message.role), ['user', 'assistant']);
      assert.deepStrictEqual(saved.messages[1].sources, [{ number: 1, title: 'Example 1', url: 'https://example.com/1' }]);
      if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);

      const second = await runCli(['chat', '--linear'], env, TTY_STDIN, 'Q2\n');
      assert.strictEqual(second.code, 0);
      assert.strictEqual(second.stdout.split('Continuing your saved conversation (1 question). /last shows the latest reply; /clear forgets it; --no-history skips it.\n').length - 1, 1);
      assert.strictEqual(second.stdout.split('Answer 1 [1].').length - 1, 0);
      assert.deepStrictEqual(bodies[1].messages.map((message) => message.content.split('\n')[0]), ['Q1', 'Answer 1 [1].', 'Q2']);
      assert.deepStrictEqual(chatHistory.loadHistory(file).prompts, ['Q1', 'Q2']);

      // History off: the saved file is neither read nor changed.
      const before = fs.readFileSync(file);
      for (const [args, extra] of [[['chat', '--linear', '--no-history'], {}], [['chat', '--linear'], { OTEKIN_NO_HISTORY: '1' }]]) {
        const count = bodies.length;
        const result = await runCli(args, { ...env, ...extra }, TTY_STDIN, 'Q3\n');
        assert.strictEqual(result.code, 0);
        assert.doesNotMatch(result.stdout, /Continuing/);
        assert.deepStrictEqual(bodies[count].messages, [{ role: 'user', content: 'Q3' }]);
      }
      assert.deepStrictEqual(fs.readFileSync(file), before);

      const cleared = await runCli(['chat', '--linear'], env, TTY_STDIN, '/clear\n');
      assert.strictEqual(cleared.code, 0);
      assert.match(cleared.stdout, /Conversation cleared\n/);
      assert.strictEqual(fs.existsSync(file), false);
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI linear chat reads and saves a saved conversation with the gateway down', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-linear-offline-'));
  const file = path.join(directory, 'state', 'history.json');
  const gateway = await startDownGateway();
  try {
    chatHistory.saveHistory(file, {
      history: [],
      messages: [
        { role: 'user', content: 'Saved question' },
        { role: 'assistant', model: 'saved-model', answeredAt: '2026-11-15T09:30:00.000Z', content: 'Saved answer [1].',
          answer: 'Saved answer [1].', sources: [{ number: 1, title: 'Saved source', url: 'https://example.com/saved' }] }
      ],
      prompts: ['Saved question']
    });
    const before = fs.readFileSync(file);
    // Offline /copy is covered in-process with an injected clipboard so tests never touch the OS clipboard.
    const env = { ...gateway.env, OTEKIN_HISTORY_FILE: file };
    const offline = async () => {
      const result = await runCli(['chat', '--linear'], env, TTY_STDIN, '/last\n/save\n', directory);
      assert.strictEqual(result.code, 0);
      assert.strictEqual(result.stderr, '');
      assert.match(result.stdout, /\nContinuing your saved conversation \(1 question\)\. \/last shows the latest reply; \/clear forgets it; --no-history skips it\.\n/);
      // A terminal echoes typed lines itself, so the CLI repeats a line only when it arrived before its prompt.
      assert.match(result.stdout, /You: (?:\/last\n)?saved-model · [^\n]*\d{2}:\d{2}:\nSaved answer \[1\]\.\n\nSources:\n1\. Saved source https:\/\/example\.com\/saved\n\n/);
      const saved = result.stdout.match(/^Saved the conversation to (.+)$/m);
      assert(saved, result.stdout);
      assert.match(fs.readFileSync(saved[1], 'utf8'), /## You\n\nSaved question\n\n## saved-model · 2026-11-15 \d{2}:\d{2}\n\nSaved answer \[1\]\.\n\nSources: \[\\\[1\\\] Saved source\]\(https:\/\/example\.com\/saved\)\n$/);
      assert.doesNotMatch(result.stdout, SGR);
      assert.doesNotMatch(result.stdout, REDRAW);
    };
    await offline();
    assert.strictEqual(gateway.connections(), 0, 'nothing contacted the gateway');

    const asked = await runCli(['chat', '--linear'], env, TTY_STDIN, 'A new question\n', directory);
    assert.strictEqual(asked.code, 0);
    assert.strictEqual(asked.stderr, 'Chat error: Chat service health check failed (HTTP 500). ' +
      'Your question was not sent. Type /retry to send it again.\n');
    assert(gateway.connections() > 0);
    assert(gateway.requests().every((request) => request === 'GET /healthz'), gateway.requests().join(', '));
    assert.deepStrictEqual(fs.readFileSync(file), before, 'a failed question is never saved');

    const connections = gateway.connections();
    await offline();
    assert.strictEqual(gateway.connections(), connections);
  } finally {
    await gateway.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI help documents linear chat and its TERM=dumb behavior', async () => {
  const help = await runCli(['--help']);
  assert.match(help.stdout, /npx otekin chat --linear/);
  assert.match(help.stdout, /--linear\s+Chat line by line/);
  assert.match(help.stdout, /"otekin chat" or "otekin --select chat" on a TERM=dumb terminal opens it\s+automatically/);
  assert.match(help.stdout, /--no-history\s+Don't load or save chat history this run/);
  assert.match(help.stdout, /full-screen and linear chats save their conversation/);
  assert.match(help.stdout, /piped linear chat\) never read or\s+write it/);
  assert.match(help.stdout, /\/clear forgets the\s+conversation/);
  assert.match(help.stdout, /\/last prints the latest reply again,\s+without the network/);
  assert.doesNotMatch(help.stdout, /does not use saved history yet/);
});

test('CLI help documents --reduced-motion and OTEKIN_REDUCED_MOTION', async () => {
  const help = await runCli(['--help']);
  assert.match(help.stdout, /Options:[^]*--reduced-motion\s+Show a static status instead of spinners and timers[^]*Environment:/);
  assert.match(help.stdout, /Environment:[^]*OTEKIN_REDUCED_MOTION=1\s+Same as --reduced-motion \(0 or empty leaves motion on\)/);
  assert.match(help.stdout, /no spinner or seconds counter/);
});

// Runs the CLI with stdout as a pipe the test closes, like `otekin … | true` (closeAt 'start') or
// `otekin … | head -1` (closeAt 'first-chunk'). A null `input` leaves stdin open, so only the
// closed pipe can end a linear session. The 5 s timeout is how promptly the CLI must exit.
function runCliWithClosedStdout(args, env, { input = '', closeAt = 'start' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI].concat(args), {
      cwd: ROOT,
      env: cliEnv(env),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const stderr = [];
    let stdoutBytes = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI did not exit after its stdout closed: ${args.join(' ')}`));
    }, 5000);

    if (closeAt === 'start') child.stdout.destroy();
    else {
      child.stdout.once('data', (chunk) => {
        stdoutBytes = chunk.length;
        child.stdout.destroy();
      });
    }
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.stdin.on('error', () => {});
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', () => child.stdin.destroy());
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdoutBytes, stderr: Buffer.concat(stderr).toString('utf8') });
    });
    if (input !== null) child.stdin.end(input);
  });
}

// Far more than a pipe buffer holds (64 KiB on Linux), so the CLI is still writing when it closes.
const LARGE_REPLY = Array.from({ length: 4000 }, (_, index) => `Line ${index + 1}: ${'x'.repeat(60)}`).join('\n');

test('CLI exits 0 without a stack trace when the reader of its profile, help, JSON or version output closes', async () => {
  for (const args of [['--non-interactive'], ['--help'], ['--json'], ['--version']]) {
    for (let run = 0; run < 3; run += 1) {
      const result = await runCliWithClosedStdout(args);
      assert.strictEqual(result.stderr, '', args.join(' '));
      assert.strictEqual(result.code, 0, args.join(' '));
      assert.strictEqual(result.signal, null, args.join(' '));
    }
  }
});

test('CLI keeps the exit code a command already set when the reader of its output closes', async () => {
  // Nothing listens on port 1, so chat --status prints "unavailable" and exits 1.
  for (const args of [['chat', '--status'], ['chat', '--status', '--json']]) {
    const result = await runCliWithClosedStdout(args);
    assert.strictEqual(result.stderr, '', args.join(' '));
    assert.strictEqual(result.code, 1, args.join(' '));
  }
});

test('CLI one-shot chat exits 0 when the reader of a large reply closes after the first chunk', async () => {
  await withServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ message: LARGE_REPLY, provider: 'fixture' }));
  }, async (endpoint) => {
    for (const args of [['chat', 'q'], ['chat', 'q', '--json']]) {
      const result = await runCliWithClosedStdout(args, { OTEKIN_CHAT_API_URL: endpoint }, { closeAt: 'first-chunk' });
      assert(result.stdoutBytes > 0, args.join(' '));
      assert.strictEqual(result.stderr, '', args.join(' '));
      assert.strictEqual(result.code, 0, args.join(' '));
    }
  });
});

test('CLI linear chat with piped input exits 0 when the reader of its replies closes, even with stdin still open', async () => {
  const bodies = [];
  await withServer(linearGateway(bodies, () => ({
    events: [{ type: 'done', message: LARGE_REPLY, model: 'fixture-model' }]
  })), async (endpoint) => {
    // Questions piped in, then a prompt argument with stdin left open, waiting for the next line.
    for (const { args, input } of [
      { args: ['chat', '--linear'], input: 'Q1\nQ2\n' },
      { args: ['chat', '--linear', 'Q1'], input: null }
    ]) {
      const result = await runCliWithClosedStdout(args, { OTEKIN_CHAT_API_URL: endpoint }, { input, closeAt: 'first-chunk' });
      assert(result.stdoutBytes > 0, String(input));
      assert.strictEqual(result.stderr, '', String(input));
      assert.strictEqual(result.code, 0, String(input));
    }
  });
});

test('CLI linear chat with piped input keeps exit code 1 when stdout closes after a question failed', async () => {
  await withServer(linearGateway([], (_body, number) => number === 1
    ? { status: 502, body: { error: 'provider detail', code: 'generation_unavailable' } }
    : { events: [{ type: 'done', message: LARGE_REPLY, model: 'fixture-model' }] }
  ), async (endpoint) => {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, 'chat', '--linear'], {
        cwd: ROOT,
        env: cliEnv({ OTEKIN_CHAT_API_URL: endpoint }),
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const stderr = [];
      let triggered = false;
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('CLI did not exit after its stdout closed'));
      }, 5000);
      child.stdout.on('data', () => {});
      child.stderr.on('data', (chunk) => {
        stderr.push(chunk);
        if (!triggered && Buffer.concat(stderr).toString('utf8').includes('Chat error:')) {
          triggered = true;
          // Close stdout while stdin stays open so the session exits via onStdoutError, not EOF.
          child.stdout.destroy();
          child.stdin.write('Q2\n');
        }
      });
      child.stdin.on('error', () => {});
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => child.stdin.destroy());
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, stderr: Buffer.concat(stderr).toString('utf8') });
      });
      child.stdin.write('Q1\n');
    });
    assert.match(result.stderr, /^Chat error: Chat generation is temporarily unavailable\./);
    assert.doesNotMatch(result.stderr, /EPIPE|ENOTCONN|ECONNRESET|ERR_STREAM_DESTROYED/);
    assert.strictEqual(result.code, 1);
    assert.strictEqual(result.signal, null);
  });
});
