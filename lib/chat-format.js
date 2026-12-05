'use strict';

const { cleanText, createTheme, removeInvisibleFormatting } = require('./terminal');

// The source row shortens titles to this; a source keeps its whole title, up to what saved history accepts.
const MAX_SOURCE_TITLE_CHARACTERS = 48;
const MAX_FULL_TITLE_CHARACTERS = 256;
// C0 and C1 controls and DEL, including line breaks: a source title never contains any of them.
const TITLE_CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/g;

// Whether a title is single-line text that could reach the terminal unchanged.
function isPlainTitle(value) {
  return typeof value === 'string' && value.search(TITLE_CONTROL_CHARACTERS) < 0;
}

function shortenTitle(title, limit) {
  if (title.length <= limit) return title;
  return title.slice(0, limit - 1).trimEnd() + '…';
}

function cleanTitle(value) {
  if (typeof value !== 'string') return '';
  // Before the whitespace is collapsed, which would turn a BOM into a space.
  const title = removeInvisibleFormatting(value.replace(TITLE_CONTROL_CHARACTERS, ''))
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return shortenTitle(title, MAX_FULL_TITLE_CHARACTERS);
}

function safeHttpUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u001F\u007F]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function hostnameFor(value) {
  const url = safeHttpUrl(value);
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function splitSourceBlock(message) {
  const text = typeof message === 'string' ? message : '';
  const heading = /(^|\r?\n[ \t]*\r?\n)(?:#{1,6}[ \t]*)?sources:[ \t]*\r?\n(?=[ \t]*(?:\d+[.)]|[-*])[ \t]+)/gim;
  let match;
  let lastMatch = null;

  while ((match = heading.exec(text)) !== null) lastMatch = match;
  if (!lastMatch) return { answer: text, sourceBlock: '' };

  return {
    answer: text.slice(0, lastMatch.index),
    sourceBlock: text.slice(lastMatch.index + lastMatch[0].length)
  };
}

function isSourceNumber(number) {
  return Number.isSafeInteger(number) && number > 0;
}

function sourceNumber(source, index) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const number = 'number' in source ? source.number : index + 1;
  return isSourceNumber(number) ? number : null;
}

// A gateway footer line, `- [n] [title](<url>)`, whose title escapes `\`, `[` and `]` with a backslash.
const NUMBERED_SOURCE_START = /^\s*[-*]\s+\[(\d+)\]\s+\[/;
const NUMBERED_SOURCE_END = /^\]\(\s*<?(https?:\/\/[^>\s]+)>?\s*\)\s*$/i;

// A scan rather than one regular expression: a title of backslashes made that backtrack
// exponentially, or overflow its stack. A backslash always escapes the character after it;
// the gateway escapes every backslash in a title, so none is ever on its own.
function parseNumberedSource(line) {
  const start = NUMBERED_SOURCE_START.exec(line);
  if (!start) return null;
  const titleStart = start[0].length;
  let index = titleStart;
  while (index < line.length && line[index] !== ']') {
    index += line[index] === '\\' ? 2 : 1;
  }
  if (index === titleStart) return null;
  const end = NUMBERED_SOURCE_END.exec(line.slice(index));
  if (!end) return null;
  return {
    number: Number(start[1]),
    title: line.slice(titleStart, index).replace(/\\(.)/g, '$1'),
    url: end[1].replace(/>$/, '')
  };
}

function parseSourceBlock(sourceBlock) {
  if (!sourceBlock) return [];

  const sources = [];
  for (const line of sourceBlock.split(/\r?\n/)) {
    const numbered = parseNumberedSource(line);
    if (numbered) {
      if (isSourceNumber(numbered.number)) sources.push(numbered);
      continue;
    }
    const markdown = line.match(
      /^\s*(?:\d+[.)]|[-*])\s+\[([^\]]+)\]\(\s*<?(https?:\/\/[^>\s)]+)>?\s*\)/i
    );
    if (markdown) {
      sources.push({ title: markdown[1], url: markdown[2] });
      continue;
    }

    const plain = line.match(/^\s*(?:\d+[.)]|[-*])\s+(https?:\/\/\S+)/i);
    if (plain) sources.push({ title: hostnameFor(plain[1]), url: plain[1] });
  }
  return sources;
}

// The first catalog entry, `[number, source]`, for each normalized URL, so a footer line finds
// its source in one lookup instead of a scan that parses every catalog URL again.
function catalogEntriesByUrl(sourcesByNumber) {
  const entries = new Map();
  for (const entry of sourcesByNumber) {
    const url = safeHttpUrl(entry[1].url);
    if (url && !entries.has(url)) entries.set(url, entry);
  }
  return entries;
}

// The footer entries for each normalized URL, in footer order.
function footerEntriesByUrl(parsedSources) {
  const entries = new Map();
  for (const parsed of parsedSources) {
    const url = safeHttpUrl(parsed.url);
    if (!url) continue;
    const queue = entries.get(url);
    if (queue) queue.items.push(parsed);
    else entries.set(url, { items: [parsed], next: 0 });
  }
  return entries;
}

function collectSources(response, parsedSources) {
  const structuredSources = Array.isArray(response && response.webSources)
    ? response.webSources
    : [];
  const sourcesByNumber = new Map();
  structuredSources.forEach((source, index) => {
    const number = sourceNumber(source, index);
    if (number === null) return;
    const previous = sourcesByNumber.get(number);
    // Explicit IDs take precedence over colliding legacy positions in either order.
    if (!previous || (!('number' in previous) && 'number' in source)) {
      sourcesByNumber.set(number, source);
    }
  });
  // New gateway footers identify the displayed subset of a cumulative source catalog.
  if (parsedSources.some((source) => isSourceNumber(source.number))) {
    const sources = [];
    const usedNumbers = new Set();
    let catalogByUrl = null;
    for (let index = 0; index < parsedSources.length; index += 1) {
      const parsed = parsedSources[index];
      let number = sourceNumber(parsed, index);
      let structured = sourcesByNumber.get(number);
      if (!('number' in parsed)) {
        const parsedUrl = safeHttpUrl(parsed.url);
        if (parsedUrl && !catalogByUrl) catalogByUrl = catalogEntriesByUrl(sourcesByNumber);
        const match = parsedUrl ? catalogByUrl.get(parsedUrl) : undefined;
        if (match) [number, structured] = match;
        // A position that is another source's stable ID would mislabel this link.
        else if (structured && 'number' in structured) return [];
      }
      // Keep the canonical footer when two entries would share one citation number.
      if (usedNumbers.has(number)) return [];
      usedNumbers.add(number);
      structured = structured || {};
      const url = safeHttpUrl(structured.url) || safeHttpUrl(parsed.url);
      sources.push({
        number,
        title: cleanTitle(structured.title) || cleanTitle(parsed.title) || hostnameFor(url),
        url
      });
    }
    return sources;
  }
  // With new metadata, an absent footer means no sources were used on this turn.
  if (Array.isArray(response && response.readSources) && parsedSources.length === 0) {
    return [];
  }
  const sources = [];
  const matchedFooterSources = new Set();
  let footerByUrl = null;
  // The first footer entry with this URL that nothing has claimed yet. Claims are never undone,
  // so the claimed entries at the front of a queue are skipped for good.
  const unmatchedFooterSource = (url) => {
    if (!footerByUrl) footerByUrl = footerEntriesByUrl(parsedSources);
    const queue = footerByUrl.get(url);
    if (!queue) return undefined;
    while (queue.next < queue.items.length && matchedFooterSources.has(queue.items[queue.next])) {
      queue.next += 1;
    }
    return queue.items[queue.next];
  };
  const appendSource = (number, structured, parsed) => {
    const url = safeHttpUrl(structured.url) || safeHttpUrl(parsed.url);
    const title = cleanTitle(structured.title) ||
      cleanTitle(parsed.title) ||
      cleanTitle(hostnameFor(url)) ||
      `Source ${number}`;

    sources.push({ number, title, url });
  };

  for (let index = 0; index < structuredSources.length; index += 1) {
    const structured = structuredSources[index];
    const number = sourceNumber(structured, index);
    if (number === null || sourcesByNumber.get(number) !== structured) continue;
    let parsed;
    if ('number' in structured) {
      // A legacy footer has no IDs: only a matching URL can fill explicit metadata.
      const url = safeHttpUrl(structured.url);
      parsed = url ? unmatchedFooterSource(url) : undefined;
    } else if (!matchedFooterSources.has(parsedSources[index])) {
      parsed = parsedSources[index];
    }
    parsed = parsed || {};
    matchedFooterSources.add(parsed);
    appendSource(number, structured, parsed);
  }

  for (let index = 0; index < parsedSources.length; index += 1) {
    const parsed = parsedSources[index];
    if (matchedFooterSources.has(parsed)) continue;
    const number = index + 1;
    // Keep the canonical footer if its legacy position conflicts with another source's ID.
    if (sourcesByNumber.has(number)) return [];
    appendSource(number, {}, parsed);
  }

  return sources;
}

function terminalLink(label, url) {
  return `\u001B]8;;${url}\u0007${label}\u001B]8;;\u0007`;
}

function formatSource(source, hyperlinks) {
  const label = `[${source.number}] ${shortenTitle(source.title, MAX_SOURCE_TITLE_CHARACTERS)}`;
  return hyperlinks && source.url ? terminalLink(label, source.url) : label;
}

function styleAnswer(text, theme) {
  if (!theme.color) return text;
  let codeBlock = false;
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      codeBlock = !codeBlock;
      return theme.muted(line);
    }
    if (codeBlock) return line;
    if (/^#{1,6}\s+/.test(line)) return theme.strong(line.replace(/^#{1,6}\s+/, ''));
    // Only decorate small inline spans; preserve lists, links, and code verbatim.
    return line.replace(/(`[^`]+`)|(\*\*[^*]+\*\*)/g, (span, code) =>
      code ? theme.accent(span.slice(1, -1)) : theme.strong(span.slice(2, -2)));
  }).join('\n');
}

// Removes trailing blank lines like replacing /(?:\r?\n[ \t]*)+$/, in linear time: that expression
// rescans the rest of the text from every line break of a long run of blank lines.
function trimTrailingBlankLines(text) {
  let cut = text.length;
  for (;;) {
    let index = cut;
    while (index > 0 && (text[index - 1] === ' ' || text[index - 1] === '\t')) index -= 1;
    if (index === 0 || text[index - 1] !== '\n') break;
    index -= 1;
    if (index > 0 && text[index - 1] === '\r') index -= 1;
    cut = index;
  }
  return cut === text.length ? text : text.slice(0, cut);
}

// The answer text and the sources it cites, as the app renders and saves them.
function resolveChatResponse(response) {
  const message = cleanText(response && typeof response.message === 'string' ? response.message : '');
  const parts = splitSourceBlock(message);
  const sources = collectSources(response, parseSourceBlock(parts.sourceBlock));
  const answer = sources.length ? parts.answer : message;
  return { answer: trimTrailingBlankLines(answer), sources };
}

function formatResolvedResponse(resolved, options) {
  const opts = options || {};
  const theme = createTheme({ isTTY: Boolean(opts.color) }, {});
  const answer = cleanText(resolved.answer);
  if (resolved.sources.length === 0) return styleAnswer(answer, theme);

  const sourceLine = resolved.sources
    .map((source) => formatSource(source, Boolean(opts.hyperlinks)))
    .join(' · ');

  return `${styleAnswer(answer, theme)}${answer ? '\n\n' : ''}${theme.muted(`Sources: ${sourceLine}`)}`;
}

// An answer and its sources as plain lines: the answer, then a numbered list of sources with full
// titles and URLs. Linear chat and quiet one-shot output both print replies this way.
function formatResolvedSourceList(resolved, options) {
  const answer = formatResolvedResponse({ answer: resolved.answer, sources: [] }, {
    hyperlinks: false,
    color: Boolean((options || {}).color)
  });
  if (resolved.sources.length === 0) return answer;
  const sources = resolved.sources.map((source) =>
    `${source.number}. ${source.title}${source.url ? ` ${source.url}` : ''}`);
  return `${answer}${answer ? '\n\n' : ''}Sources:\n${sources.join('\n')}`;
}

// With `sourceList`, the sources are listed one per line with their URLs instead of the compact row.
function formatChatResponse(response, options) {
  const resolved = resolveChatResponse(response);
  return options && options.sourceList
    ? formatResolvedSourceList(resolved, options)
    : formatResolvedResponse(resolved, options);
}

module.exports = {
  cleanTitle,
  formatChatResponse,
  resolveChatResponse,
  formatResolvedResponse,
  formatResolvedSourceList,
  isPlainTitle,
  safeHttpUrl,
  splitSourceBlock,
  parseSourceBlock,
  trimTrailingBlankLines
};
