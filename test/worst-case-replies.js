'use strict';

// Run by linear-scans.test.js in its own process: sends worst-case replies through every scan of
// reply text and prints how long each took. The replies are 4 MiB, a sixth of MAX_RESPONSE_BYTES:
// a quadratic or backtracking scan still takes hours at that size, so a regression still times
// out, and the run takes about a second instead of nine.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { assistantMessageFromResponse } = require('../lib/chat-client');
const { formatChatResponse, resolveChatResponse, trimTrailingBlankLines } = require('../lib/chat-format');
const { provisionalText } = require('../lib/stream-preview');
const { cleanText } = require('../lib/terminal');
const { saveGeneratedImages } = require('../lib/chat-images');
const { replyMarkdown } = require('../lib/chat-export');

const REPLY_BYTES = 4 * 1024 * 1024;
const fill = (unit, tail) => unit.repeat(Math.floor(REPLY_BYTES / unit.length)) + (tail || '');
const inputs = {
  'blank lines': fill('\n\n', 'x'),
  'blank lines with spaces': fill('\n ', 'x'),
  'internal blank lines': 'Answer.' + fill('\n', 'End.'),
  'internal blank lines with spaces': 'Answer.' + fill('\n  ', 'End.'),
  'image markdown': fill('![x](data:image/png;base64,'),
  'image openers': fill('!['),
  'C1 OSC introducers': fill('\u009D'),
  'trailing spaces': fill(' ', 'x') + ' '.repeat(1024),
  'source title backslashes': 'Answer.\n\nSources:\n- [1] [' + fill('\\', '](https://example.com/a b)')
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otekin-worst-case-'));
const paths = {
  resolveChatResponse: (text) => resolveChatResponse({ message: text }),
  // What one-shot `otekin chat "question"` prints: the formatted reply, trimmed by writeLine.
  oneShotOutput: (text) => trimTrailingBlankLines(formatChatResponse({ message: text })),
  assistantMessageFromResponse: (text) => assistantMessageFromResponse({ message: text }),
  provisionalText,
  cleanText,
  saveGeneratedImages: (text) => saveGeneratedImages({ message: text }, { directory }),
  replyMarkdown: (text) => replyMarkdown({ role: 'assistant', content: text })
};
const timings = [];
try {
  for (const [name, text] of Object.entries(inputs)) {
    for (const [label, run] of Object.entries(paths)) {
      const started = process.hrtime.bigint();
      run(text);
      timings.push({ input: name, path: label, ms: Number(process.hrtime.bigint() - started) / 1e6 });
    }
  }
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
process.stdout.write(JSON.stringify(timings));
