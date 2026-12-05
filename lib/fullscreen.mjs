import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Box, Text, render, useApp, useCursor, useInput, usePaste, useWindowSize} from 'ink';
import wrapAnsi from 'wrap-ansi';
import chatClient from './chat-client.js';
import clipboardTools from './clipboard.js';
import chatExport from './chat-export.js';
import chatFormat from './chat-format.js';
import chatHistory from './chat-history.js';
import chatImages from './chat-images.js';
import profile from './profile.js';
import streamPreview from './stream-preview.js';
import terminal from './terminal.js';
import {editDraft, layoutDraft, moveVertically} from './editor.mjs';

const h = React.createElement;
const EMPTY_DRAFT = {text: '', cursor: 0};
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const COMMANDS = [
  ['help', 'Keyboard shortcuts and commands'],
  ['profile', 'Meet Ömer Tekin'],
  ['website', 'Visit my personal website'],
  ['linkedin', 'Find me on LinkedIn'],
  ['cv', 'Open my résumé'],
  ['retry', 'Send your last message again'],
  ['save', 'Save the conversation as Markdown'],
  ['copy', 'Copy the latest reply and its sources'],
  ['sources', 'Show the full titles and links of cited sources'],
  ['clear', 'Start a fresh conversation'],
  ['exit', 'Return to your shell']
];
const {MAX_PROVISIONAL_CHARACTERS, safeProvisionalText} = streamPreview;
const RESTORED = 'Restored your last conversation · /clear to forget it';
const NO_SOURCES = 'No sources yet. Ask a question that needs research first.';
const NOTHING_TO_COPY = 'Nothing to copy yet. Wait for a reply to finish.';
const NAVIGATION = [
  ['chat', 'Chat'], ['profile', 'About Ömer'], ['website', 'Website ↗'],
  ['linkedin', 'LinkedIn ↗'], ['cv', 'Résumé ↗'], ['help', 'Help & shortcuts']
];

// A single word after "/" is a command; anything else is a chat message.
function commandName(prompt) {
  return /^\/[a-z]+$/i.test(prompt) ? prompt.slice(1).toLowerCase() : null;
}

function modelLabel(response) {
  const model = typeof response?.model === 'string' ? response.model.trim() : '';
  return /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,63}$/.test(model) ? model : 'OTEKIN';
}

// A transcript reply. Its answer is kept so saved history can restore its Markdown and styling,
// its sources so it can rebuild their links, and its answer time, when it has one, so a restart
// shows when it was answered.
function assistantEntry(model, reply, color, answeredAt) {
  return {
    role: 'assistant', model,
    ...(answeredAt ? {answeredAt} : {}),
    content: chatFormat.formatResolvedResponse(reply, {hyperlinks: true, color}),
    // Unstyled, so /save keeps the reply's own Markdown.
    markdown: chatFormat.formatResolvedResponse(reply, {hyperlinks: true}),
    answer: reply.answer,
    ...(reply.sources.length ? {sources: reply.sources} : {})
  };
}

// Saved history is read once per app, before the first render.
// `snapshot` remembers what the file looked like, so a later save can tell if another chat changed it.
function restoreHistory(file, store, color, snapshot) {
  const restored = file ? store.loadHistory(file, snapshot) : null;
  if (!restored) return null;
  return {...restored, messages: restored.messages.map(message => {
    if (message.role !== 'assistant') return message;
    // Replies saved with their Markdown get back their styling, and with their sources their
    // clickable labels; replies saved without it, by an older version, stay plain text.
    if (typeof message.answer === 'string') {
      return assistantEntry(modelLabel(message), {answer: message.answer, sources: message.sources ?? []}, color, message.answeredAt);
    }
    return {...message, model: modelLabel(message)};
  })};
}

function errorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? ` (${error.code})` : '';
}

function saveFailure(error) {
  return `Could not save chat history${errorCode(error)}. The chat still works.`;
}

// The draft that sends `prompt` again when submitted: the text as entered, or for a /retry, which
// has none, the prompt with a leading / escaped as //, so it is asked rather than run as a command.
function resendDraft(prompt, entered) {
  const text = entered ?? (prompt.startsWith('/') ? '/' + prompt : prompt);
  return {text, cursor: text.length};
}

// The last completed turn, when history ends with one: /retry replaces it.
function lastTurn(history) {
  const [user, assistant] = history.slice(-2);
  return user?.role === 'user' && assistant?.role === 'assistant' ? user.content : null;
}

// Drops the transcript's last user message through the reply that answered it.
function withoutLastTurn(messages) {
  const answer = messages.findLastIndex(message => message.role === 'assistant');
  const question = answer < 0 ? -1 : messages.findLastIndex((message, index) => index < answer && message.role === 'user');
  return question < 0 ? messages : messages.slice(0, question).concat(messages.slice(answer + 1));
}

// Ink styles text through chalk, which ignores NO_COLOR. Without color, drop every
// styling prop so the workspace emits no SGR codes, like the theme's own styles.
const STYLE_PROPS = ['color', 'dimColor', 'bold', 'inverse', 'borderColor'];

function styled(theme, props) {
  if (theme.color) return props;
  const plain = {...props};
  for (const name of STYLE_PROPS) delete plain[name];
  return plain;
}

function hasSources(message) {
  return message.role === 'assistant' && Array.isArray(message.sources) && message.sources.length > 0;
}

// The /sources inspector for one cited reply: its lines, wrapped to width, and the lines each source spans.
// Lines leave two columns for the selection marker.
function sourcesView(reply, position, count, width, today, theme) {
  const answered = chatExport.answerTimeLabel(reply.answeredAt, today);
  const header = `Sources · reply ${position} of ${count} · ${reply.model}${answered ? ` · ${answered}` : ''}`;
  const lines = [...wrapAnsi(header, width, {hard: true}).split('\n').map(line => theme.strong(line)), ''];
  const columns = Math.max(1, width - 2);
  const ranges = reply.sources.map(source => {
    const prefix = `[${source.number}] `;
    const title = terminal.cleanText(source.title).replace(/\s+/g, ' ').trim() || `Source ${source.number}`;
    const link = source.url ? terminal.cleanText(source.url) : '(no link)';
    // The title and link hang under the number, unless the number leaves too little room.
    const hanging = prefix.length <= columns - 10;
    const indent = ' '.repeat(hanging ? prefix.length : 2);
    const titleLines = wrapAnsi(title, columns - indent.length, {hard: true}).split('\n');
    const body = [
      ...(hanging ? [prefix + titleLines.shift()] : wrapAnsi(prefix.trim(), columns, {hard: true}).split('\n')),
      ...titleLines.map(line => indent + line),
      ...wrapAnsi(link, columns - indent.length, {hard: true}).split('\n').map(line => indent + line)
    ];
    if (lines.length > 2) lines.push('');
    const start = lines.length;
    lines.push(...body);
    return {start, end: lines.length};
  });
  return {lines, ranges};
}

function toolLines(activities, theme) {
  return activities.map(activity => {
    const mark = activity.status === 'error' ? '!' : activity.status === 'running' ? '·' : '✓';
    const text = `${mark} ${terminal.activityLabel(activity, activity.status === 'running')}`;
    return activity.status === 'error' ? theme.warning(text + ' (failed)') : theme.muted(text);
  }).join('\n');
}

function Welcome({compact, theme}) {
  return h(Box, {flexDirection: 'column', paddingX: compact ? 1 : 3, paddingTop: compact ? 0 : 2},
    h(Text, styled(theme, {color: 'cyan', bold: true}), '›_ otekin'),
    h(Text, styled(theme, {dimColor: true}), 'A little more personal. A lot more possible.'),
    h(Text, null, ''),
    h(Text, styled(theme, {bold: true}), profile.greeting),
    h(Text, styled(theme, {dimColor: true}), profile.tagline),
    h(Text, null, ''),
    h(Text, null, 'Ask anything. Follow the research as it happens.'),
    h(Text, styled(theme, {dimColor: true}), 'Or type / to explore my work and find your way around.'),
    !compact && h(Text, null, '\nTry a conversation'),
    !compact && h(Text, styled(theme, {dimColor: true}), '  Explain a tricky concept\n  What happened in the world today?\n  Help me think through an idea')
  );
}

function Info({view, links}) {
  const lines = view === 'profile' ? [
    profile.name, '', profile.tagline, '',
    'Find my work, connect, or take a look at my résumé.', '',
    `Website   ${links.website}`, `LinkedIn  ${links.linkedin}`, `Résumé    ${links.cv}`, '',
    'Use /website, /linkedin, or /cv to open a link.', 'Type a question to return to chat.'
  ] : [
    'Make yourself at home', '',
    'Enter              Send a message or run a command',
    'Ctrl+J / Alt+Enter Add a new line (Shift+Enter where supported)',
    '↑ / ↓              Move in your draft; recall previous prompts',
    '← / →  Home / End  Move the editing cursor',
    'Ctrl+W / U / K     Delete a word / draft / rest of line',
    'Page Up / Down     Scroll the conversation',
    'Ctrl+Home / End    Jump to oldest / newest messages',
    'Tab                Focus navigation; complete a slash command',
    'Esc                Cancel a request; return to the composer',
    'Ctrl+C             Cancel a request; exit when idle',
    'Ctrl+D             Exit with an empty draft',
    '//                 Start a message with a literal /', '',
    ...COMMANDS.map(([name, description]) => `/${name.padEnd(17)} ${description}`)
  ];
  return lines.join('\n');
}

export function TerminalApp({links, version, options = /** @type {{noOpen?: boolean, reducedMotion?: boolean}} */ ({}), openInBrowser, services = chatClient, historyFile = null, historyStore = chatHistory, saveDirectory = process.cwd(), transcriptStore = chatExport, env = process.env, now = Date.now,
  clipboard = {copy: text => clipboardTools.copyToClipboard(text, {env})}}) {
  const {exit} = useApp();
  const {setCursorPosition} = useCursor();
  const {columns, rows} = useWindowSize();
  const theme = useMemo(() => terminal.createTheme({isTTY: true}, env), [env]);
  // Reduced motion: a static status row and provisional text drawn at most once a second.
  const reducedMotion = terminal.reducedMotionFor(options, env);
  const [draft, setDraftState] = useState(EMPTY_DRAFT);
  const draftRef = useRef(EMPTY_DRAFT);
  // What this app last saw of the history file, so it never overwrites another chat's save.
  const historySnapshot = useRef({});
  // False once another chat changed the file: this app stops saving until its own /clear.
  const saving = useRef(true);
  const [restored] = useState(() => restoreHistory(historyFile, historyStore, theme.color, historySnapshot.current));
  const history = useRef(restored?.history || []);
  const prompts = useRef(restored?.prompts || []);
  const saveRequested = useRef(false);
  // A prompt whose reply failed or was cancelled; nothing of it is in history.
  const unanswered = useRef(null);
  const recall = useRef({index: -1, saved: EMPTY_DRAFT});
  const active = useRef(null);
  // What the status line says once the cancelled request has wound down.
  const cancelNotice = useRef('');
  // Whether this conversation has said that follow-ups no longer send its oldest turns.
  const trimNoticeShown = useRef(false);
  const mounted = useRef(true);
  const [messages, setMessages] = useState(restored?.messages || []);
  const [activities, setActivities] = useState([]);
  const stream = useRef(null);
  const [provisional, setProvisional] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(restored ? RESTORED : 'Ready when you are');
  const [tick, setTick] = useState(0);
  const [view, setView] = useState('chat');
  const [focus, setFocus] = useState('composer');
  const [nav, setNav] = useState(0);
  const [commandIndex, setCommandIndex] = useState(0);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [scroll, setScroll] = useState(0);
  // The reply the /sources inspector shows and its selected source.
  const [inspector, setInspector] = useState({reply: null, selected: 0});
  // The chat's scroll offset and transcript length when the inspector opened, restored by Esc.
  const chatReturn = useRef({scroll: 0, length: 0});
  // Set when a failed question is put back in the composer: the next render leaves /sources, as Esc does.
  const [leaveSources, setLeaveSources] = useState(false);
  const startedAt = useRef(0);
  // The clock reading answer times are shown relative to: refreshed with each reply and at local midnight.
  const [today, setToday] = useState(() => now());
  const wide = columns >= 100;
  // The rail holds focus only while it is shown: narrowing the terminal hands focus back to the composer,
  // and widening it again leaves focus there.
  if (!wide && focus === 'navigation') setFocus('composer');
  const sidebarWidth = wide ? 27 : 0;
  const mainWidth = Math.max(8, columns - 2 - sidebarWidth);
  const inputWidth = Math.max(2, mainWidth - 6);
  const layout = useMemo(() => layoutDraft(draft.text, draft.cursor, inputWidth), [draft, inputWidth]);
  const draftRows = Math.min(layout.lines.length, Math.max(1, Math.min(5, Math.floor((rows - 7) / 3))));
  const draftStart = Math.max(0, layout.caret.row - draftRows + 1);
  const matches = !paletteDismissed && focus === 'composer' && view !== 'sources' && /^\/[^\s]*$/.test(draft.text)
    ? COMMANDS.filter(([name]) => name.startsWith(draft.text.slice(1).toLowerCase())) : [];
  const paletteRows = Math.min(matches.length, Math.max(0, Math.min(5, rows - draftRows - 10)));
  const selectedCommand = Math.min(commandIndex, Math.max(0, matches.length - 1));
  const commandStart = Math.max(0, selectedCommand - paletteRows + 1);
  const viewportHeight = Math.max(1, rows - 3 - (draftRows + 2) - 1 - paletteRows);
  const compact = rows < 26 || mainWidth < 65;

  const setDraft = value => {
    draftRef.current = value;
    setDraftState(value);
    setPaletteDismissed(false);
    setCommandIndex(0);
  };
  const append = (...entries) => setMessages(previous => previous.concat(entries).slice(-100));
  const cancel = (notice = 'Cancelled. Ready for your next message.') => {
    if (!active.current) return;
    cancelNotice.current = notice;
    active.current.abort();
    stream.current = null;
    setProvisional('');
  };
  // Deltas are collected as they arrive and drawn at most once per busy tick (once a second with reduced motion).
  const flushProvisional = () => {
    const current = stream.current;
    if (!current || !current.dirty || current.controller.signal.aborted) return;
    current.dirty = false;
    setProvisional(safeProvisionalText(current.text));
    setStatus('Writing');
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  // Save once the completed reply is in the transcript.
  useEffect(() => {
    if (!saveRequested.current || !historyFile) return;
    saveRequested.current = false;
    if (!saving.current) return;
    try {
      const state = {history: history.current, messages, prompts: prompts.current};
      if (historyStore.saveHistory(historyFile, state, historySnapshot.current) === false) {
        saving.current = false;
        setStatus(chatHistory.HISTORY_CHANGED_NOTICE);
      }
    } catch (error) {
      setStatus(saveFailure(error));
    }
  }, [messages, historyFile, historyStore]);
  useEffect(() => {
    const current = new Date(today);
    const midnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1).getTime();
    const timer = setTimeout(() => setToday(now()), midnight - today + 100);
    return () => clearTimeout(timer);
  }, [today, now]);
  useEffect(() => {
    if (!busy) return;
    // With reduced motion nothing animates, so the only work left is flushing new text.
    const timer = setInterval(() => {
      if (!reducedMotion) setTick(value => value + 1);
      flushProvisional();
    }, reducedMotion ? 1000 : 100);
    return () => clearInterval(timer);
  }, [busy, reducedMotion]);

  async function runCommand(command) {
    setFocus('composer');
    if (command === 'copy') {
      await copyReply();
      return;
    }
    setScroll(0);
    if (command === 'sources') {
      if (!cited.length) {
        setView('chat');
        append({role: 'notice', content: NO_SOURCES});
        return;
      }
      chatReturn.current = {scroll: view === 'chat' ? offset : 0, length: chatLines.length};
      setInspector({reply: cited[cited.length - 1], selected: 0});
      setView('sources');
      return;
    }
    if (command === 'exit' || command === 'quit') {
      cancel();
      exit();
    } else if (command === 'chat' || command === 'help' || command === 'profile') {
      setView(command);
    } else if (command === 'clear') {
      cancel('Conversation cleared');
      history.current = [];
      unanswered.current = null;
      trimNoticeShown.current = false;
      setMessages([]);
      setActivities([]);
      setView('chat');
      setStatus('Conversation cleared');
      if (historyFile) {
        // Forget everything that was saved, including prompt recall.
        saveRequested.current = false;
        prompts.current = [];
        recall.current.index = -1;
        try {
          historyStore.clearHistory(historyFile, historySnapshot.current);
          // The user started over here, so this app saves again, whatever another chat did.
          saving.current = true;
        } catch {
          setStatus('Conversation cleared, but the saved history could not be deleted');
        }
      }
    } else if (command === 'retry') {
      setView('chat');
      if (active.current) {
        setStatus('A reply is on the way. Esc cancels it, then /retry sends it again.');
      } else if (unanswered.current !== null) {
        await send(unanswered.current);
      } else if (lastTurn(history.current) !== null) {
        await send(lastTurn(history.current), {replace: true});
      } else {
        append({role: 'notice', content: 'Nothing to retry yet. Send a message first.'});
      }
    } else if (command === 'save') {
      setView('chat');
      try {
        const file = transcriptStore.saveTranscript(saveDirectory, messages);
        append({role: 'notice', content: file ? `Saved the conversation to ${terminal.cleanText(file)}`
          : 'Nothing to save yet. Send a message first.'});
      } catch (error) {
        append({role: 'notice', content: `Could not save the conversation${errorCode(error)}. The chat still works.`});
      }
    } else if (Object.hasOwn(links, command)) {
      const url = links[command];
      setView('chat');
      append({role: 'notice', content: `${command === 'cv' ? 'Résumé' : command}: ${url}`});
      if (!options.noOpen) {
        try {
          await openInBrowser(url);
        } catch {
          if (mounted.current) append({role: 'notice', content: 'Could not open a browser. Use the link above.'});
        }
      }
    } else {
      setView('chat');
      append({role: 'notice', content: `Unknown command: /${command}. Type /help to see the commands.`});
    }
  }

  // Copies the latest completed reply, never provisional text, and keeps the chat's reading position:
  // the result arrives as a notice below it, like a reply arriving while scrolled up.
  async function copyReply() {
    const scrolled = view === 'chat' && offset > 0;
    if (view !== 'chat') {
      setView('chat');
      setScroll(0);
    }
    const report = content => {
      if (!mounted.current) return;
      append({role: 'notice', content});
      // A notice below the reading position is out of sight, so the status line repeats it.
      if (scrolled) setStatus(content);
    };
    const reply = messages.findLast(message => transcriptStore.replyMarkdown(message) !== null);
    if (!reply) {
      report(NOTHING_TO_COPY);
      return;
    }
    const writing = Boolean(active.current);
    const count = Array.isArray(reply.sources) ? reply.sources.length : 0;
    const what = `the ${writing ? 'previous' : 'latest'} reply${count ? ` (with ${count} source${count === 1 ? '' : 's'})` : ''}`;
    const unfinished = writing ? '. The reply being written is not finished yet' : '';
    let copied = false;
    try {
      copied = Boolean(await clipboard.copy(transcriptStore.replyMarkdown(reply)));
    } catch {
      // A throwing clipboard counts as no clipboard: save the reply to a file instead.
    }
    if (copied) {
      report(`Copied ${what} to the clipboard${unfinished}`);
      return;
    }
    try {
      const file = transcriptStore.saveReply(saveDirectory, reply);
      report(`No clipboard available; saved ${what} to ${terminal.cleanText(file)}${unfinished}`);
    } catch (error) {
      report(`No clipboard available, and the reply could not be saved${errorCode(error)}. The chat still works.`);
    }
  }

  async function submit(text) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const command = commandName(trimmed);
    if (command) {
      setDraft(EMPTY_DRAFT);
      await runCommand(command);
      return;
    }
    const prompt = trimmed.startsWith('//') ? trimmed.slice(1) : trimmed;
    if (active.current) {
      setStatus('A reply is on the way. Esc cancels it; your draft is saved.');
      return;
    }
    await send(prompt, {entered: trimmed});
  }

  // Sends one prompt. A replacing retry leaves the answered turn in place until its new reply arrives.
  async function send(prompt, {entered = null, replace = false} = {}) {
    const base = replace ? history.current.slice(0, -2) : history.current;
    let candidate;
    try {
      candidate = services.prepareRequestMessages(base, prompt);
    } catch (error) {
      setStatus(terminal.chatErrorMessage(error));
      return;
    }
    if (entered !== null) {
      setDraft(EMPTY_DRAFT);
      recall.current.index = -1;
      // Sending a restored question again adds no second identical entry in a row to recall.
      if (prompts.current.at(-1) !== entered) prompts.current = prompts.current.concat(entered).slice(-50);
    }
    unanswered.current = replace ? null : prompt;
    setView('chat');
    setScroll(0);
    // The transcript, not request history, is what the user sees: after a restart it can hold more
    // turns than the saved request history. A replacing retry leaves out the turn it replaces.
    const trimmed = !trimNoticeShown.current &&
      chatClient.omittedTurns(replace ? withoutLastTurn(messages) : messages, candidate) > 0;
    if (trimmed) trimNoticeShown.current = true;
    const notice = trimmed ? [{role: 'notice', content: chatClient.TRIMMED_CONTEXT_NOTICE}] : [];
    if (!replace) append(...notice, {role: 'user', content: prompt});
    else if (notice.length) append(...notice);
    const controller = new AbortController();
    active.current = controller;
    startedAt.current = Date.now();
    setBusy(true);
    setActivities([]);
    setProvisional('');
    setStatus('Connecting to chat service');
    const reply = {controller, text: '', dirty: false};
    stream.current = reply;
    const onDelta = text => {
      if (!mounted.current || controller.signal.aborted || stream.current !== reply || typeof text !== 'string') return;
      if (reply.text.length >= MAX_PROVISIONAL_CHARACTERS) return;
      reply.text += text.slice(0, MAX_PROVISIONAL_CHARACTERS - reply.text.length);
      reply.dirty = true;
    };
    const tools = new Map();
    const onActivity = activity => {
      if (!mounted.current || controller.signal.aborted || !activity || typeof activity.id !== 'string') return;
      if (tools.get(activity.id)?.status !== 'running' && tools.has(activity.id)) return;
      if (!tools.has(activity.id) && tools.size >= 64) return;
      tools.set(activity.id, activity);
      setActivities([...tools.values()]);
      const running = [...tools.values()].filter(tool => tool.status === 'running');
      setStatus(running.length ? terminal.activityLabel(running[running.length - 1], true) : 'Thinking');
    };
    // Which stage a failure came from: the wake-up check sends nothing of the conversation.
    /** @type {'readiness' | 'request'} */
    let stage = 'readiness';
    try {
      await services.ensureChatServiceAwake({signal: controller.signal});
      if (controller.signal.aborted) return;
      stage = 'request';
      setStatus('Thinking');
      const response = await services.requestChat(candidate, {signal: controller.signal, onActivity, onDelta});
      if (!mounted.current || controller.signal.aborted) return;
      if (Array.isArray(response.toolActivity)) response.toolActivity.forEach(onActivity);
      const saved = chatImages.saveGeneratedImages(response);
      const answeredAt = now();
      const entries = [
        ...(tools.size ? [{role: 'tools', content: toolLines([...tools.values()], theme)}] : []),
        assistantEntry(modelLabel(response), chatFormat.resolveChatResponse(saved), theme.color, new Date(answeredAt).toISOString())
      ];
      if (replace) setMessages(previous => withoutLastTurn(previous).concat({role: 'user', content: prompt}, entries).slice(-100));
      else append(...entries);
      history.current = candidate.concat(services.assistantMessageFromResponse(response));
      unanswered.current = null;
      saveRequested.current = true;
      setToday(answeredAt);
      setStatus('Ready when you are');
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) {
        // A new question goes back into an empty composer, ready to edit or send. A draft typed
        // meanwhile is never overwritten, and a failed replacing /retry leaves its answered turn.
        const restore = !replace && !draftRef.current.text;
        if (restore) {
          setDraft(resendDraft(prompt, entered));
          setPaletteDismissed(true);
          recall.current.index = -1;
          // Enter has to reach the composer to keep the hint's promise, not the rail or the inspector.
          setFocus('composer');
          setLeaveSources(true);
        }
        // A chat request that never connected was not sent either.
        const failedAt = terminal.chatFailureStage(error, stage);
        append({role: 'error', content: terminal.chatErrorMessage(error, failedAt, {retryHint: restore ? 'composer' : true})});
        setStatus(restore
          ? (failedAt === 'readiness' ? 'Not sent · press Enter to send it again' : 'Press Enter to send it again')
          : (failedAt === 'readiness' ? 'Not sent · /retry sends it again' : '/retry sends it again'));
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (stream.current === reply) stream.current = null;
      if (mounted.current) {
        setBusy(false);
        setActivities([]);
        setProvisional('');
        if (controller.signal.aborted) setStatus(cancelNotice.current);
      }
    }
  }

  // The chat's lines are kept while another view is open, so returning from /sources can keep the reading position.
  const chatLines = useMemo(() => {
    let content = messages.map(message => {
      if (message.role === 'tools') return message.content + '\n';
      const answered = message.role === 'assistant' ? chatExport.answerTimeLabel(message.answeredAt, today) : '';
      const label = message.role === 'user' ? theme.accent(theme.strong('YOU'))
        : message.role === 'assistant' ? theme.strong(message.model) + (answered ? theme.muted(` · ${answered}`) : '')
          : message.role === 'error' ? theme.warning('! CHAT ERROR') : theme.muted('•');
      return `${label}\n${message.content}\n`;
    }).join('\n');
    if (activities.length) content += '\n' + toolLines(activities, theme);
    if (provisional) {
      content += `${activities.length ? '\n\n' : '\n'}${theme.muted('WRITING · provisional')}\n${provisional}\n`;
    }
    return wrapAnsi(content, Math.max(2, mainWidth - 4), {hard: true, trim: false}).split('\n');
  }, [messages, activities, provisional, theme, mainWidth, today]);
  const cited = useMemo(() => messages.filter(hasSources), [messages]);
  // A reply that left the transcript gives way to the latest cited one.
  const sourcesReply = cited.includes(inspector.reply) ? inspector.reply : cited[cited.length - 1];
  const sourcesPosition = cited.indexOf(sourcesReply);
  const sourcesPanel = useMemo(() => view === 'sources' && sourcesReply
    ? sourcesView(sourcesReply, sourcesPosition + 1, cited.length, Math.max(2, mainWidth - 4), today, theme) : null,
  [view, sourcesReply, sourcesPosition, cited.length, mainWidth, today, theme]);
  const selectedSource = sourcesReply ? Math.min(inspector.selected, sourcesReply.sources.length - 1) : 0;
  const transcript = useMemo(() => {
    if (view === 'chat') return chatLines;
    if (view === 'sources') return sourcesPanel ? sourcesPanel.lines : [NO_SOURCES];
    return wrapAnsi(Info({view, links}), Math.max(2, mainWidth - 4), {hard: true, trim: false}).split('\n');
  }, [view, chatLines, sourcesPanel, links, mainWidth]);
  const maxScroll = Math.max(0, transcript.length - viewportHeight);
  const offset = Math.min(scroll, maxScroll);
  const firstLine = view === 'chat' ? maxScroll - offset : offset;
  // Chat scrolls from the bottom. While scrolled up, grow the offset with the
  // transcript so the lines being read stay put as new content arrives.
  // Apply the change to the previous offset, then clamp it to the new bounds.
  const [scrollAnchor, setScrollAnchor] = useState({length: transcript.length, view, maxScroll});
  if (scrollAnchor.length !== transcript.length || scrollAnchor.view !== view || scrollAnchor.maxScroll !== maxScroll) {
    setScrollAnchor({length: transcript.length, view, maxScroll});
    const previous = Math.min(scroll, scrollAnchor.maxScroll);
    if (scrollAnchor.view === view && view === 'chat' && previous > 0 && scrollAnchor.length !== transcript.length) {
      setScroll(Math.max(0, Math.min(maxScroll, previous + transcript.length - scrollAnchor.length)));
    }
  }

  // Back to the chat with its reading position: lines that arrived meanwhile keep it in place, as when scrolled up.
  function closeSources() {
    const saved = chatReturn.current;
    const chatMax = Math.max(0, chatLines.length - viewportHeight);
    setView('chat');
    setScroll(saved.scroll > 0 ? Math.max(0, Math.min(chatMax, saved.scroll + chatLines.length - saved.length)) : 0);
  }
  // Handled while rendering, so the return uses the chat's lines with the new error in them.
  if (leaveSources) {
    setLeaveSources(false);
    if (view === 'sources') closeSources();
  }

  function inspectSources(key) {
    if (!sourcesReply || !sourcesPanel) return;
    if (key.leftArrow || key.rightArrow) {
      const next = cited[sourcesPosition + (key.leftArrow ? -1 : 1)];
      if (next) {
        setInspector({reply: next, selected: 0});
        setScroll(0);
      }
    } else if (key.upArrow || key.downArrow) {
      const selected = Math.max(0, Math.min(sourcesReply.sources.length - 1, selectedSource + (key.upArrow ? -1 : 1)));
      setInspector({reply: sourcesReply, selected});
      // Keep the selection in view; the first source also shows the header.
      const {start, end} = sourcesPanel.ranges[selected];
      if (selected === 0) setScroll(0);
      else if (start < offset) setScroll(start);
      else if (end > offset + viewportHeight) setScroll(Math.min(start, end - viewportHeight));
    } else if (key.return) {
      void openSource(sourcesReply.sources[selectedSource]);
    }
  }

  async function openSource(source) {
    const label = `[${source.number}]`;
    if (!source.url) {
      setStatus(`${label} has no link.`);
      return;
    }
    const url = terminal.cleanText(source.url);
    if (options.noOpen) {
      setStatus(`${label} ${url}`);
      return;
    }
    try {
      await openInBrowser(url);
      if (mounted.current) setStatus(`Opened ${label} in your browser`);
    } catch {
      if (mounted.current) setStatus('Could not open a browser. The link is shown above.');
    }
  }

  usePaste(text => {
    // The inspector leaves the draft as it was.
    if (view === 'sources') return;
    setFocus('composer');
    const edited = editDraft(draftRef.current, 'insert', text);
    if (edited.text.length > chatClient.MAX_MESSAGE_CHARACTERS) {
      setStatus(`Keep messages under ${chatClient.MAX_MESSAGE_CHARACTERS} characters. Paste was not inserted.`);
      return;
    }
    setDraft(edited);
    recall.current.index = -1;
  });

  useInput((input, key) => {
    if (key.eventType === 'release') return;
    if (key.ctrl && input === 'c') {
      if (active.current) cancel();
      else exit();
      return;
    }
    if (key.escape && view === 'sources') {
      closeSources();
      return;
    }
    if (key.escape) {
      if (active.current) cancel();
      setFocus('composer');
      setPaletteDismissed(true);
      return;
    }
    if (key.pageUp || key.pageDown || (key.ctrl && (key.home || key.end))) {
      if (key.ctrl && key.home) setScroll(view === 'chat' ? maxScroll : 0);
      else if (key.ctrl && key.end) setScroll(view === 'chat' ? 0 : maxScroll);
      else {
        const direction = (key.pageUp ? -1 : 1) * (view === 'chat' ? -1 : 1);
        setScroll(Math.max(0, Math.min(maxScroll, offset + direction * Math.max(1, viewportHeight - 2))));
      }
      return;
    }
    if (view === 'sources') {
      inspectSources(key);
      return;
    }
    if (key.tab) {
      if (matches.length) setDraft({text: '/' + matches[selectedCommand][0], cursor: matches[selectedCommand][0].length + 1});
      else if (wide) setFocus(focus === 'composer' ? 'navigation' : 'composer');
      else if (!draftRef.current.text) { setDraft({text: '/', cursor: 1}); setFocus('composer'); }
      return;
    }
    if (focus === 'navigation' && wide) {
      if (key.upArrow) setNav((nav + NAVIGATION.length - 1) % NAVIGATION.length);
      else if (key.downArrow) setNav((nav + 1) % NAVIGATION.length);
      else if (key.return) void runCommand(NAVIGATION[nav][0]);
      return;
    }
    if (matches.length && (key.upArrow || key.downArrow)) {
      setCommandIndex((selectedCommand + (key.upArrow ? -1 : 1) + matches.length) % matches.length);
      return;
    }
    if (key.return && !key.meta && !key.shift) {
      const text = matches.length ? '/' + matches[selectedCommand][0] : draftRef.current.text;
      void submit(text);
      return;
    }
    if (key.ctrl && input === 'd' && !draftRef.current.text) { cancel(); exit(); return; }
    if ((key.return && (key.meta || key.shift)) || (key.ctrl && input === 'j')) {
      const edited = editDraft(draftRef.current, 'insert', '\n');
      if (edited.text.length <= chatClient.MAX_MESSAGE_CHARACTERS) setDraft(edited);
      return;
    }
    if (key.upArrow || key.downArrow) {
      const currentLayout = layoutDraft(draftRef.current.text, draftRef.current.cursor, inputWidth);
      if (currentLayout.lines.length > 1 && recall.current.index < 0) {
        setDraft(moveVertically(draftRef.current, key.upArrow ? -1 : 1, inputWidth));
      } else if (prompts.current.length) {
        const saved = recall.current;
        if (saved.index < 0 && key.downArrow) return;
        if (saved.index < 0 && key.upArrow) saved.saved = draftRef.current;
        saved.index = Math.max(-1, Math.min(prompts.current.length - 1, saved.index + (key.upArrow ? 1 : -1)));
        const text = prompts.current[prompts.current.length - 1 - saved.index];
        setDraft(saved.index < 0 ? saved.saved : {text, cursor: text.length});
      }
      return;
    }
    let action = key.leftArrow ? 'left' : key.rightArrow ? 'right'
      : key.home ? 'home' : key.end ? 'end' : key.backspace ? 'backspace' : key.delete ? 'delete' : null;
    if (key.ctrl) action = ({a: 'home', e: 'end', b: 'left', f: 'right', u: 'clear', w: 'wordBackspace', k: 'killEnd', d: 'delete'})[input];
    if (action) setDraft(editDraft(draftRef.current, action));
    else if (input && !key.ctrl && !key.meta) {
      const edited = editDraft(draftRef.current, 'insert', input);
      if (edited.text.length <= chatClient.MAX_MESSAGE_CHARACTERS) setDraft(edited);
      else setStatus(`Keep messages under ${chatClient.MAX_MESSAGE_CHARACTERS} characters.`);
    }
    recall.current.index = -1;
  });

  if (columns < 30 || rows < 10) {
    setCursorPosition(undefined);
    return h(Box, {width: columns, height: rows, flexDirection: 'column'},
      h(Text, styled(theme, {color: 'cyan'}), '›_ otekin'),
      h(Text, null, 'Resize to at least 30 × 10.'),
      h(Text, styled(theme, {dimColor: true}), 'Ctrl+C to exit')
    );
  }

  // The inspector keeps the draft but takes the keyboard, so the composer shows as unfocused.
  const composerFocused = focus === 'composer' && view !== 'sources';
  setCursorPosition(composerFocused ? {
    x: 1 + sidebarWidth + 4 + layout.caret.column,
    y: rows - 1 - (draftRows + 2) + 1 + layout.caret.row - draftStart
  } : undefined);
  const elapsed = Math.floor((Date.now() - startedAt.current) / 1000);
  const currentStatus = !busy ? status
    : reducedMotion ? `${terminal.STATIC_MARKER} ${status}` : `${SPINNER[tick % SPINNER.length]} ${status} · ${elapsed}s`;
  const title = view === 'profile' ? 'About Ömer' : view === 'help' ? 'Help & shortcuts' : view === 'sources' ? 'Sources' : 'Chat';
  const visible = transcript.slice(firstLine, firstLine + viewportHeight);
  const selectedRange = sourcesPanel?.ranges[selectedSource];
  return h(Box, {width: columns, height: rows, flexDirection: 'column', paddingX: 1},
    h(Box, {height: 1, justifyContent: 'space-between', flexShrink: 0},
      h(Box, null, h(Text, styled(theme, {bold: true, color: 'cyan'}), '›_ otekin '), h(Text, styled(theme, {dimColor: true}), '/ ', title)),
      h(Text, styled(theme, {dimColor: true}), `${busy ? 'WORKING' : '● READY'}  ·  v${version}`)
    ),
    h(Text, styled(theme, {dimColor: true}), '─'.repeat(Math.max(0, columns - 2))),
    h(Box, {height: rows - 3, flexShrink: 0},
      wide && h(Box, {width: sidebarWidth, flexShrink: 0, flexDirection: 'column', paddingTop: 1, paddingRight: 2},
        h(Text, styled(theme, {bold: true}), profile.name.toUpperCase()),
        h(Text, styled(theme, {dimColor: true}), wrapAnsi(profile.tagline, sidebarWidth - 2, {hard: true})),
        h(Text, null, ''),
        h(Text, styled(theme, {dimColor: true}), 'WORKSPACE'),
        ...NAVIGATION.map(([name, label], index) => h(Text, styled(theme, {
          key: name,
          color: (focus === 'navigation' ? nav === index : view === name) ? 'cyan' : undefined,
          bold: focus === 'navigation' && nav === index,
          inverse: focus === 'navigation' && nav === index
        }), `${(focus === 'navigation' ? nav === index : view === name) ? '›' : ' '} ${label}`)),
        h(Box, {flexGrow: 1}),
        h(Text, styled(theme, {dimColor: true}), 'Tab to navigate\n/ for commands')
      ),
      h(Box, {width: mainWidth, flexDirection: 'column'},
        h(Box, {height: viewportHeight, overflow: 'hidden', flexDirection: 'column', paddingX: 2, flexShrink: 0},
          view === 'chat' && !messages.length
            ? h(Welcome, {compact, theme})
            : view === 'sources' && sourcesPanel
              // The selected source is marked with › as well as inverse, so NO_COLOR still shows it.
              ? visible.map((line, index) => {
                const row = firstLine + index;
                const selected = row >= selectedRange.start && row < selectedRange.end;
                const marker = row < sourcesPanel.ranges[0].start ? '' : row === selectedRange.start ? '› ' : '  ';
                return h(Text, styled(theme, {key: row, bold: selected, inverse: selected, wrap: 'truncate-end'}), marker + line || ' ');
              })
              : h(Text, null, visible.join('\n'))
        ),
        h(Box, {height: 1, paddingX: 1, justifyContent: 'space-between', flexShrink: 0},
          h(Text, styled(theme, {dimColor: !busy, color: busy ? 'cyan' : undefined, wrap: 'truncate-end'}), currentStatus),
          offset > 0 && h(Text, styled(theme, {color: 'yellow'}), ` ↑ ${offset} lines · PgDn ↓`)
        ),
        paletteRows > 0 && h(Box, {height: paletteRows, flexDirection: 'column', paddingX: 2, flexShrink: 0},
          ...matches.slice(commandStart, commandStart + paletteRows).map(([name, description], index) => h(Text, styled(theme, {
            key: name, color: index + commandStart === selectedCommand ? 'cyan' : undefined,
            dimColor: index + commandStart !== selectedCommand, wrap: 'truncate-end'
          }), `${index + commandStart === selectedCommand ? '›' : ' '} /${name.padEnd(11)} ${description}`))
        ),
        // Without color, a square border and a missing › show that the composer lost focus.
        h(Box, styled(theme, {height: draftRows + 2, borderStyle: theme.color || composerFocused ? 'round' : 'single',
          borderColor: composerFocused ? 'cyan' : 'gray', paddingX: 1, flexDirection: 'column', flexShrink: 0}),
          ...layout.lines.slice(draftStart, draftStart + draftRows).map((line, index) => h(Box, {key: index, height: 1, flexShrink: 0},
            h(Text, styled(theme, {color: 'cyan'}), index + draftStart === 0 && (theme.color || composerFocused) ? '› ' : '  '),
            h(Text, styled(theme, {dimColor: !draft.text, wrap: 'truncate-end'}), draft.text ? line : 'Ask anything, or type / for commands…')
          ))
        )
      )
    ),
    h(Text, styled(theme, {dimColor: true, wrap: 'truncate-end'}), view === 'sources'
      ? (columns < 65 ? '↑↓ select · Enter open · Esc back' : '↑/↓ select · ←/→ reply · Enter open · PgUp/PgDn scroll · Esc back to chat')
      : columns < 65
        ? 'Enter send · / commands · Ctrl+C exit'
        : `Enter send · Ctrl+J newline · PgUp/PgDn scroll · ${busy ? 'Esc cancel' : 'Ctrl+C exit'}${wide ? ' · Tab navigate' : ''}`)
  );
}

export async function runTerminalApp(props) {
  const app = render(h(TerminalApp, props), {
    alternateScreen: true,
    exitOnCtrlC: false,
    incrementalRendering: true,
    kittyKeyboard: {mode: 'auto'},
    maxFps: 30
  });
  const stop = () => app.unmount();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  try {
    await app.waitUntilExit();
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGHUP', stop);
    app.unmount();
  }
}
