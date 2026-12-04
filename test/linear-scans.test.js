'use strict';

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { cleanText, stringifyJsonForOutput } = require('../lib/terminal');
const { trimTrailingBlankLines, parseSourceBlock } = require('../lib/chat-format');
const { assistantMessageFromResponse } = require('../lib/chat-client');
const { provisionalText } = require('../lib/stream-preview');
const { replaceGeneratedPngs } = require('../lib/chat-images');
const { hideCompleteImageData, hidePartialImageData } = require('../lib/image-data');

// The regular expressions the linear scans replace. They are only safe on short input.
const oldCleanText = (text) => text
  .replace(/(?:\u001B\]|\u009D)[^\u0007\u001B]*(?:\u0007|\u001B\\)/g, '')
  .replace(/(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g, '')
  .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
  .replace(/[\u200B\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '');
const oldCompactImages = (text) => hideCompleteImageData(
  text.replace(/!\[([^\]]*)\]\(\s*data:image\/[a-z0-9.+-]+;base64,[^)]+\)/gi,
    (_match, alt) => `[generated image${alt.trim() ? `: ${alt.trim()}` : ''}]`),
  '[generated image data]');
const oldProvisionalText = (text) => hidePartialImageData(
  cleanText(text).replace(/!\[[^\]\n]*\]\(\s*data:image\/[^)]*\)?/gi, '[generating image…]'),
  '[generating image…]').trim();
const oldGeneratedPngs = (text) =>
  text.replace(/!\[[^\]]*\]\(data:image\/png;base64,([A-Za-z0-9+/]+={0,2})\)/g, (_match, base64) => `<${base64}>`);
const oldTrailingBlankLines = (text) => text.replace(/(?:\r?\n[ \t]*)+$/, '');
const oldNumberedSource = /^\s*[-*]\s+\[(\d+)\]\s+\[((?:\\.|[^\]])+)\]\(\s*<?(https?:\/\/[^>\s]+)>?\s*\)\s*$/i;

function seededRandom() {
  let seed = 1;
  return (limit) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
}

function randomTexts(pieces, runs, maxPieces) {
  const random = seededRandom();
  const texts = [];
  for (let run = 0; run < runs; run += 1) {
    let text = '';
    for (let count = 1 + random(maxPieces); count > 0; count -= 1) text += pieces[random(pieces.length)];
    texts.push(text);
  }
  return texts;
}

test('cleanText removes OSC and other escapes exactly as its regular expressions did', () => {
  const pieces = [
    '\u001B', '\u001B]', '\u001B\\', '\u001B[', '\u009D', '\u009B', '\u0007', '\\', ']', '[', 'a', ' ', '\n', '\r',
    '0;', '8;;https://x.test', 'm', '1', '\u0085', '\u009C', 'é', '\u202E', '\u2066', '\u200B', '\uFEFF', '\u200D', '\u200F'
  ];
  for (const text of randomTexts(pieces, 20000, 20)) {
    assert.strictEqual(cleanText(text), oldCleanText(text), JSON.stringify(text));
  }
});

test('Markdown image scans match the regular expressions they replace', () => {
  const pieces = [
    '![', '!', '[', ']', '(', ')', '](', ' ', '\n', '\r', '\t', ' ', 'alt', 'data:image/', 'DATA:IMAGE/', 'data:image/png;base64,',
    'png', 'PNG', 'svg+xml', ';base64,', ';BASE64,', 'AAAA', 'Ab9+/', '=', '==', 'A'.repeat(200), 'ſ', 'K', '\u001B]0;t\u0007'
  ];
  for (const text of randomTexts(pieces, 30000, 16)) {
    const label = JSON.stringify(text);
    assert.strictEqual(assistantMessageFromResponse({ message: text }).content, oldCompactImages(text), label);
    assert.strictEqual(provisionalText(text), oldProvisionalText(text), label);
    assert.strictEqual(replaceGeneratedPngs(text, (base64) => `<${base64}>`), oldGeneratedPngs(text), label);
  }
});

test('numbered source lines parse as their ambiguous regular expression did, unless that read a backslash on its own', () => {
  const prefixes = ['- ', '* ', '  - ', '-', '1. '];
  const numbers = ['[1] ', '[22]  ', '[0] ', '[1]', ''];
  const suffixes = ['](https://x.test/)', '](<http://y.test/p>)', ']( <HTTPS://x.test/a> ) ', ']', '](https://x.test/ b)', '](ftp://x)', ''];
  const titlePieces = ['[', ']', '\\', '\\\\', '\\]', '\\[', '](', '(', ')', '<', '>', 'a', ' b', '*', '\t', '\r', '\u2028'];
  // mulberry32: seededRandom never draws some pairs of pieces in a row, such as '\\' then '\r'.
  let seed = 1;
  const random = (limit) => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
  const pick = (choices) => choices[random(choices.length)];
  let compared = 0;
  let lone = 0;
  for (let run = 0; run < 30000; run += 1) {
    let title = '';
    for (let count = 1 + random(8); count > 0; count -= 1) title += pick(titlePieces);
    const text = pick(prefixes) + pick(numbers) + '[' + title + pick(suffixes);
    const old = text.match(oldNumberedSource);
    const parsed = parseSourceBlock(text);
    // The old expression could also read a backslash on its own, which shifts how the ones after it
    // pair up or ends a title at `\\]`; only such titles may now be rejected.
    if (old && !/^(?:\\[\s\S]|[^\]\\])+$/.test(old[2])) {
      lone += 1;
      continue;
    }
    if (old) compared += 1;
    const expected = old && Number(old[1]) > 0
      ? [{ number: Number(old[1]), title: old[2].replace(/\\(.)/g, '$1'), url: old[3].replace(/>$/, '') }]
      : parsed.filter((source) => !('number' in source));
    assert.deepStrictEqual(parsed, expected, JSON.stringify(text));
  }
  assert.ok(compared > 1000 && lone > 100, `${compared} numbered source lines, ${lone} with a lone backslash`);
});

test('trailing blank lines and whitespace are trimmed exactly as their regular expressions did', () => {
  const pieces = ['\n', '\r', '\r\n', ' ', '\t', 'x', ' ', '\u000B', '\f'];
  for (const text of randomTexts(pieces, 20000, 12)) {
    assert.strictEqual(trimTrailingBlankLines(text), oldTrailingBlankLines(text), JSON.stringify(text));
  }
  // /save uses trimEnd, which trims exactly the characters of \s.
  for (let code = 0; code <= 0xffff; code += 1) {
    const text = 'x' + String.fromCharCode(code).repeat(2);
    assert.strictEqual(text.trimEnd(), text.replace(/\s+$/, ''), `U+${code.toString(16)}`);
  }
});

test('cleanText removes 4 MB of alternating invisible format and kept characters in linear time', () => {
  const pair = '\u202E\u200D\u2066\u200C\u200B\u200F\uFEFFx';
  const text = pair.repeat(512 * 1024);
  const started = Date.now();
  const output = cleanText(text);
  const elapsed = Date.now() - started;
  assert.strictEqual(output, '\u200D\u200C\u200Fx'.repeat(512 * 1024));
  assert.ok(elapsed < 1000, `took ${elapsed} ms`);
});

test('JSON output escapes a 4 MB run of CSI introducers in linear time', () => {
  const text = '\u009B'.repeat(4 * 1024 * 1024);
  const started = Date.now();
  const output = stringifyJsonForOutput({ message: text });
  const elapsed = Date.now() - started;
  assert.strictEqual(output.length, JSON.stringify({ message: text }, null, 2).length + 5 * text.length);
  assert.ok(elapsed < 5000, `took ${elapsed} ms`);
});

test('worst-case 24 MiB replies are cleaned, compacted, previewed and saved in seconds', () => {
  const started = Date.now();
  // A separate process, so a regression times out instead of hanging the test run.
  const result = spawnSync(process.execPath, [path.join(__dirname, 'worst-case-replies.js')], {
    encoding: 'utf8',
    timeout: 120000
  });
  assert.strictEqual(result.signal, null, `timed out after ${Date.now() - started} ms`);
  assert.strictEqual(result.status, 0, result.stderr);
  const timings = JSON.parse(result.stdout);
  assert.ok(timings.length >= 10, result.stdout);
});
