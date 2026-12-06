# `npx otekin`

A full-screen terminal workspace with AI chat and Ömer Tekin's profile. Built with React and Ink.

Requires **Node.js 22 or newer**.

> **npm releases are paused.** `npx otekin` installs 0.1.21 from npm, the last published version. Features added after it, such as `otekin pilcrow` and `/copy`, are only in this repository until publishing resumes. To use them, run a local checkout; see [Releases](#releases).

## Run

```bash
npx otekin
npx otekin cv
npx otekin linkedin
```

In an interactive terminal, `npx otekin` opens a full-screen workspace. A persistent composer stays below the scrollable conversation, with live research activity and a navigation rail on wider terminals. The layout adapts when you resize the window. Exiting restores your previous terminal screen.

Type `/` to open the command picker. Use ↑/↓ to choose a command, Tab to complete it, and Enter to run it. Profile links are also available through the navigation rail; press Tab to focus it, then ↑/↓ and Enter.

| Key | Action |
| --- | --- |
| Enter | Send a message |
| Ctrl+J or Alt+Enter | Add a new line; Shift+Enter also works in supporting terminals |
| ←/→, Home/End | Move the editing cursor |
| ↑/↓ | Move between lines; recall prompts in a single-line draft |
| Ctrl+W, Ctrl+U, Ctrl+K | Delete a word, the draft, or the rest of the line |
| Page Up / Page Down | Scroll while keeping the composer visible |
| Ctrl+Home / Ctrl+End | Jump to the beginning or end of the conversation |
| Esc | Cancel a request or return to the composer |
| Ctrl+C | Cancel a request; exit when idle |
| Ctrl+D | Exit with an empty draft |

You can write your next draft while a reply is in progress. Pasted multiline text stays in the composer until you press Enter. The conversation and your previous prompts are saved, so the next full-screen or linear session picks up where you left off; ↑ recalls earlier prompts. Use `/clear` to forget them, or `--no-history` to keep a session off the record. See [Saved chat history](#saved-chat-history).

Pipes, `TERM=dumb`, and `--non-interactive` use plain profile output; on a `TERM=dumb` terminal, `npx otekin chat` and `npx otekin --select chat` open [linear chat](#linear-chat). Direct link commands, one-shot chat, and JSON output remain available without entering full-screen mode.

## Install Pilcrow

[Pilcrow](https://github.com/omertekin2002/Pilcrow) exports readable companion files
for Word documents so you can review their text changes in Git.

```bash
npx otekin pilcrow
pilcrow --help
```

This installs `pilcrow-docx` from PyPI in a persistent, isolated user environment,
outside npx's cache. It reuses `uv` from PATH or a previous otekin installation.
If uv is missing, it asks **Install uv? [y/N]** before downloading or running
Astral's official uv 0.13.7 installer. Type `y` to install it into otekin's user
data directory; Enter, `n`, or end-of-input cancels without installing anything.
A relative `XDG_DATA_HOME` or `LOCALAPPDATA` is ignored, as the XDG spec requires;
without any absolute home or data directory, uv must already be on PATH.
Without an interactive terminal, or with `--non-interactive`, uv must already be
installed; otherwise the command exits with manual installation instructions.
uv downloads Python
3.12 when unavailable. Linux, macOS, and Windows are supported; no administrator
permissions or preinstalled Python are needed. Internet access is required for
downloads. On Linux/macOS, the uv installer also needs `sh` and `curl` or `wget`;
on Windows it uses PowerShell.

The command verifies the installed executable and prints its location. If its
directory is not on PATH, add the printed directory to PATH and reopen your
terminal before running `pilcrow`. Shell profiles are not changed automatically.

Running the command again keeps the existing installation. To request an upgrade:

```bash
npx otekin pilcrow --upgrade
```

`npx otekin pilcrow --help` displays installer help without downloading anything.
`--version` prints otekin's version; use `pilcrow --version` for Pilcrow's version.
Pilcrow arguments such as `export` and `check` belong to the installed `pilcrow`
command, not to this installer. Existing uv storage settings such as
`UV_TOOL_DIR` and `UV_TOOL_BIN_DIR` are respected.

## AI chat

No API key is required. Ask a one-shot question or open the full-screen chat directly:

```bash
npx otekin chat "What happened today?"
npx otekin chat
npx otekin chat --linear
npx otekin chat --status
npx otekin chat "Explain this" --json
npx otekin --select chat
npx otekin chat -- "-5°C in °F?"
```

Prompt words that start with `-` but don't look like an option, such as `-5°C`, are sent as text. Words that look like an option, such as `-x` or `--name`, are rejected as unknown options unless they come after `--`: the CLI prints `Unknown option: --name` and exits with code 1 without sending anything. Everything after `--` is always sent as prompt text, so `npx otekin chat -- --help me` asks about `--help me`.

Use these commands in the composer:

- `/help` shows commands and keyboard shortcuts.
- `/profile` shows Ömer's profile.
- `/website`, `/linkedin`, and `/cv` open profile links. With `--no-open`, they display the URL in the conversation.
- `/retry` sends your last message again. After a failed or cancelled reply, it sends the same request. After a reply arrived, the new reply replaces it, in the conversation and in what is sent to the gateway on later turns.
- When a new question fails and the composer is empty, the question goes back into the composer with the cursor at the end, so you can edit it or press Enter to send it again (a question typed as `//text` comes back as `//text`). A draft you typed while the reply was on the way is never replaced; then `/retry` sends the question again. A cancelled question, or a failed `/retry` of an answered turn, is not put back.
- `/save` writes the conversation to a new Markdown file in the current directory, such as `otekin-chat-20261027-141500.md`, and shows its path. It contains your messages and the replies, each headed by the model that answered and, when the reply has one, its answer time in local time (`## gpt-5 · 2026-10-31 14:15`), with numbered sources as Markdown links. Notices, errors and tool activity are left out. Replies restored from saved history keep their source links. An existing file is never replaced: a second save in the same second adds a number such as `-2`.
- `/copy` copies the latest completed reply to the clipboard as Markdown: the answer followed by its numbered sources as Markdown links, as `/save` writes them, without the model heading, notices, errors or tool activity. While a reply is being written, it copies the previous completed one and says so. It uses `pbcopy` on macOS, `clip` on Windows, and `wl-copy`, `xclip` or `xsel` on Linux, whichever is available. When none works, it writes the reply to a new file in the current directory instead, such as `otekin-reply-20261027-141500.md`, readable only by you on macOS and Linux and never replacing an existing file, and shows its path. The copied text goes only to the clipboard (or that file); nothing else stores it. Your draft and scroll position stay as they were. Replies restored from saved history can be copied too.
- `/sources` opens the sources of the latest reply that cites any: each source's number, full title and full link, wrapped to fit the terminal. ↑ and ↓ select a source, ← and → step to the previous or next cited reply, and Enter opens the selected link in your browser (with `--no-open`, the status line shows it instead). Page Up and Page Down scroll a long list. Esc returns to the chat with your draft and scroll position as you left them. Replies restored from saved history can be inspected too.
- `/clear` clears the conversation. With saved history on, it also deletes the history file and forgets recalled prompts.
- `/exit` or `/quit` ends the session.

Only a single word after `/` runs a command. Other text that starts with a slash, such as `/r/law is debating this`, is sent as a message. To send a single slash word as a message, start it with `//`; for example, `//etc` sends `/etc`.

Each reply is labeled with the name of the model that answered, as reported by the gateway.

Blank input is ignored. In a terminal, chat shows live tool activity: search queries, pages being read, API requests, and image generation. A status line shows the current operation and elapsed time; completed steps remain above the answer, and failed tools are marked explicitly. In the full-screen chat, the reply text appears as it streams in, marked as provisional, with terminal escapes removed and inline image data hidden. When the gateway finishes, it is replaced by the canonical answer with citations and image output. A one-shot question in a terminal streams the same way: the reply appears as muted provisional text under the `AI` header, kept within one screen, and the canonical answer replaces it when the gateway finishes. While it streams, the status line moves into the preview so the two never overwrite each other. If the request fails or the stream ends early, the preview is erased and `Chat error: …` is shown. Press Ctrl+C to cancel a one-shot request: the preview is erased and the CLI exits with code 130. Piped or redirected stdout, `TERM=dumb` and `--json` still print only the final answer, with no provisional text. The CLI allows up to five minutes per chat request after the health check succeeds.

The terminal interface uses subtle color, clear speaker labels, and lightweight Markdown styling. Set `NO_COLOR=1` to disable color, including in the full-screen workspace. Piped output stays plain, and `--json` returns the complete response without progress output. One-shot activity goes to stderr so stdout remains usable in pipelines. JSON and fully redirected requests continue to use the non-streaming endpoint contract. Gateways that return JSON to a streaming request display their completed tool activity after the reply arrives.

Research is automatic: the CLI uses the gateway's default `auto` behavior, in which the answering model decides when to search, read pages or PDFs, or fetch public API data. Search results are leads; the model opens sources before citing them. Fresh retrieval does not guarantee that every claim is supported.

Before each chat request, the CLI calls the service's lightweight `GET /healthz` route to check that the service is ready before sending any conversation content. By default, this is `https://signloop-chat-api.vercel.app/healthz`. The health check does not invoke research or model providers. Interactive terminals show a brief wake-up notice if the check is slow.

In a terminal, research citations are shown as a compact source row instead of raw redirect URLs. Source labels preserve the gateway's stable citation numbers, so gaps can remain as older sources retire. In supported terminals, each numbered source label is clickable. When one-shot chat's output is piped, redirected or on a `TERM=dumb` terminal, it lists each source on its own line instead, as linear chat does: its number, full title and full `http`/`https` URL, as plain text with no colors or escape sequences, so a saved answer can still be checked. A source without a safe URL shows its title alone. The list is plain text, not Markdown, so a Markdown renderer may renumber a list with gaps; `/save` writes the Markdown version. Use `--json` when you also need snippets and gateway metadata.

Interactive history retains the gateway's bounded tool results and source catalog so follow-up questions can use the same evidence and source numbers, including after a restart. Older complete turns are trimmed to stay within the service's character and request-byte limits. The first time a follow-up leaves out older turns, full-screen and linear chat say so once in that conversation: those turns stay on screen and in `/save`, but the assistant no longer receives them. `/clear` starts the count again, and a restored conversation can show the notice again on its first follow-up.

### Linear chat

Linear chat is a quiet, line-based conversation for screen readers and simple terminals. It only ever adds lines: it never moves the cursor, redraws the screen, animates a spinner or shows provisional text. Start it with:

```bash
npx otekin chat --linear
npx otekin chat --linear "What happened today?"
printf 'First question\nA follow-up\n' | npx otekin chat --linear
```

Type a question after `You: ` and press Enter. A prompt given on the command line is sent as the first question, and the conversation continues after it. It is sent as written and never runs a command: `npx otekin chat --linear -- /exit` asks about `/exit`, and `//etc` is sent as `//etc`. With piped input, each line is one question, and the session ends at the end of the input. Piped linear chat exits with code 1 when any question failed (its line printed `Chat error: …`), even if a later question or `/retry` was answered, and 0 otherwise, so a script can tell whether every question got an answer; every reply that did arrive is still on stdout. At a terminal, linear chat exits 0 however it ends: you saw the error and could `/retry`. Follow-up questions keep the earlier turns as context, like the full-screen chat.

For each question, linear chat prints one `Researching…` line, at most one `Waking chat service…` line when the service is slow to wake, and one line per tool as it starts, such as `Searching: EU AI Act changes`. When the reply is complete it is printed once: the name of the model that answered, the answer, and its sources as a numbered list with their full URLs. Errors print `Chat error: …`, with the request ID when there is one, and the conversation carries on.

- Ctrl+C cancels a reply in progress and prints `Cancelled.`; a reply that arrives afterwards is never shown. Ctrl+C or Ctrl+D while waiting for a question ends the session.
- `/help` lists the commands, and `/exit` or `/quit` ends the session. Other single slash words print `Unknown command`; start a message with `//` to send it with one leading `/`. Blank lines are ignored.
- `/last` prints the latest completed reply again, as it was printed when it arrived: the model that answered, followed by its answer time when it has one (`gpt-5 · 14:15:`), the answer, and its sources as a numbered list with their full URLs. It works for a reply restored from saved history too, and never contacts the chat service. With no reply yet, it prints `No reply yet. Ask a question first.`
- `/retry` sends your last message again, like in the full-screen chat. At a terminal it first names the question in one line, `Sending again: <question>`, with its first line cut to 60 characters and `…` when it was cut or has more lines; piped input prints no such line. After a failed or cancelled reply, it sends the same question. After a reply arrived, the new reply replaces it, in `/save` and in what is sent on later turns; if the retry fails or is cancelled, the earlier reply stays. While a reply is on the way, it only says so: press Ctrl+C first.
- `/save` writes the conversation to a new Markdown file in the current directory, such as `otekin-chat-20261116-141500.md`, and prints its path. It holds your messages and the replies, each headed by the model that answered and its answer time, with numbered sources as Markdown links. Notices, errors, tool lines and `Cancelled.` are left out. Like the full-screen chat, it keeps the newest 100 messages and replies.
- `/copy` copies the latest completed reply to the clipboard as Markdown, the answer followed by its numbered source links, and says how many sources it holds. When no clipboard tool works, it writes the reply to a new `otekin-reply-*.md` file in the current directory and prints its path. Files from `/save` and `/copy` are readable only by you on macOS and Linux and never replace an existing file.
- At a terminal, linear chat shares [saved chat history](#saved-chat-history) with the full-screen chat: the same file, so either one continues a conversation the other started. When there is one, a single line says so, `Continuing your saved conversation (3 questions). /last shows the latest reply; /clear forgets it; --no-history skips it.`, without printing the old replies again; `/last` prints the latest one. Follow-ups use the earlier turns as context, `/retry` can replace the last saved reply, and `/save` and `/copy` include saved replies with their source links and answer times. The conversation is saved after each completed reply, never after a failed or cancelled one; if saving fails, one line says `Could not save chat history (CODE). The chat still works.` Piped input never reads or writes saved history, so scripts stay reproducible.
- `/clear` forgets the conversation, including a question still waiting for a reply, and deletes the saved history file; it prints `Conversation cleared`. While a reply is on the way, it cancels it first.
- At a terminal, `/help`, `/last`, `/retry`, `/save`, `/copy` and `/clear` answer at once even while a reply is on the way; `/last` then prints the previous completed reply and `/copy` copies it, and both say so. The reply is still printed whole when it arrives. Piped lines always run in order, each after the previous reply.
- On a terminal with `TERM=dumb`, `npx otekin chat` without a prompt opens linear chat automatically instead of the full-screen workspace, and so does `npx otekin --select chat`, after the profile.
- Color is used only for the header and model name, and only on a color terminal without `NO_COLOR`.
- `--json` is not supported with linear chat.

### Reduced motion

To keep the full-screen workspace without animation, start it with `--reduced-motion`, or set `OTEKIN_REDUCED_MOTION=1` to make it the default (`0` or an empty value leaves motion on):

```bash
npx otekin --reduced-motion
npx otekin chat "What happened today?" --reduced-motion
OTEKIN_REDUCED_MOTION=1 npx otekin
```

While a reply is in progress, the status line shows a static marker and what is happening, such as `… Thinking` or `… Searching  EU AI Act changes`, with no spinner and no seconds counter. It changes only when that text does: waking the service, research, each tool, writing, and the final ready, cancelled or failed notice. Provisional reply text still streams in, but it is redrawn at most once a second, and the canonical answer replaces it as usual. One-shot chat in a terminal does the same for its progress line and stream preview. Piped and `--json` output, and linear chat, which never animates, are unchanged. `--reduced-motion` is accepted with the profile commands and `--linear`, where it changes nothing, but not with `otekin pilcrow`.

When the service has optional image generation enabled, ask for an image in the same chat. Normal output saves generated images as PNG files in a temporary `otekin-images-*` directory and prints their paths. These files remain until you or the operating system removes them. `--json` preserves the inline image data without writing files. Image bytes are replaced with text placeholders in conversation history.

## Options

- `--non-interactive`: print the profile message and links without a prompt.
- `--no-open`: print a selected URL instead of opening it in a browser.
- `--no-history`: don't load or save the saved chat history (full-screen or linear) for this run. An existing history file is left untouched.
- `--linear`: with `chat`, hold a line-based conversation that never redraws or animates and prints each reply once. See [Linear chat](#linear-chat).
- `--status`: with `chat`, check once whether the chat service is up, without sending a question, and exit with code 0 when it is reachable or 1 otherwise. Add `--json` for a JSON object. It doesn't take a prompt or `--linear`. See [Checking the chat service](#checking-the-chat-service).
- `--reduced-motion`: replace spinners and ticking timers with a static status in the full-screen workspace and one-shot chat. `OTEKIN_REDUCED_MOTION=1` does the same for every run. See [Reduced motion](#reduced-motion).
- `--cv`, `--resume`: open the CV link directly.
- `--select <website|linkedin|cv|chat|exit>`: choose an option directly. Give one choice at most: `otekin cv extra` exits with code 1 and `Unexpected argument: extra`, two different choices, such as `otekin --cv --select website`, exit with code 1 and `Conflicting choices: cv and website`, and a choice that isn't in the list, such as `otekin bogus`, exits with code 1 and `Unknown choice: bogus`, without printing the profile. `--select` and `--cv` don't combine with `chat`, except `otekin chat --select chat`.
- `--json`: output profile JSON, or preserve the complete response object for a one-shot chat. With a valid choice, such as `otekin --json cv`, it still prints the profile JSON. `otekin --select chat --json` is rejected like `otekin chat --json`, because interactive chat has no JSON output.
- `--upgrade`: with `pilcrow`, before or after it, upgrade an existing Pilcrow installation. Without `pilcrow` it is an error.
- `--help`, `--version`: print CLI help or the package version.
- `--`: end options. Later arguments are prompt text after `chat`, or a choice such as `cv`.

Any other option, before or after `chat`, is an error: the CLI exits with code 1 and names the unknown option. Like the choice errors above, it prints only to stderr and opens no link.

## Examples

```bash
npx otekin --non-interactive
npx otekin cv
npx otekin linkedin
npx otekin --cv
npx otekin --select website --no-open
npx otekin --select cv --no-open
npx otekin chat "Explain quantum computing simply"
npx otekin chat "Find sources on recent EU AI Act changes"
npx otekin --json chat "What changed recently in EU AI regulation?"
```

## Chat service and privacy

Chat uses the public SLgateway endpoint at `https://signloop-chat-api.vercel.app/v1/chat`, hosted on Vercel, and requires no API key. The model chooses its research tools and can continue after a tool failure. Bounded conversation history, including tool replay and source catalogs, is sent again on subsequent turns. The full-screen chat, and linear chat at a terminal, also save it on your computer, as described below. `/save` writes a separate Markdown copy of the conversation to the current directory, even with saved history off. On macOS and Linux only you can read it, and `/clear` leaves it in place. `/copy` puts a single reply on your system clipboard, where other apps can read it, or, when no clipboard tool works, in a file like `/save`'s. Generated image files are saved separately as described above. The CLI accepts responses up to 24 MiB to accommodate optional images. Streaming transfers are capped at 48 MiB because image data can appear in both a provisional delta and the final reply; each individual event remains limited to 24 MiB.

Conversation content is transmitted to SLgateway and its configured model providers. Tool use can send search queries to search providers, URLs to hosted readers, requests to public API targets, and image prompts to the image provider. Calling the public endpoint can consume those providers' resources. Do not send sensitive content you would not want processed by those services.

When the gateway returns a safe structured failure, the CLI shows a specific category and its request ID. The request ID can be used to correlate server logs without exposing provider responses or credentials.

A failed question also says how far it got. When the `GET /healthz` readiness check fails, nothing of the conversation has been sent, so the error ends with `Your question was not sent.`, for example `Chat error: Chat service did not wake up in time. Your question was not sent.` The same goes for a chat request that never connected to the gateway: its URL isn't HTTP or HTTPS, the connection is refused, the name doesn't resolve, the TLS handshake fails, or the time runs out before it connects. A readiness check that can't connect at all, because the connection is refused or the name doesn't resolve (as on an offline laptop), is retried only briefly and says `Chat error: Unable to reach chat service. Your question was not sent.` within a few seconds. Once the chat request has connected, the gateway may already have started on it, so any later failure says `The chat service may have received your question.` after the category and request ID. The CLI never resends a chat request on its own. In linear chat at a terminal, both errors end with `Type /retry to send it again.`, and `/retry` sends the same question with the same earlier turns as context. In the full-screen chat, a failed question goes back into the composer when it is empty: the error then ends with `Your question is back in the composer. Press Enter to send it again.`, and the status line says `Not sent · press Enter to send it again` or `Press Enter to send it again`. When you typed a draft while the reply was on the way, the draft stays, the error ends with `Type /retry to send it again.`, and the status line says `/retry sends it again`. Either way, `/retry` sends the same question with the same earlier turns as context. One-shot `otekin chat "…"` and piped linear chat print the same message without the `/retry` hint, since there is nowhere to type it, and both exit with code 1: one-shot chat at once, piped linear chat when the session ends, after the remaining questions. Cancelling with Esc or Ctrl+C prints no error.

For local development or testing, override the non-secret endpoint:

```bash
OTEKIN_CHAT_API_URL=http://localhost:10000/v1/chat npx otekin chat "Hello"
```

The health URL defaults to `/healthz` on the configured chat endpoint's origin. Override it only when a compatible local service uses a different route:

```bash
OTEKIN_CHAT_API_URL=http://localhost:10000/v1/chat \
OTEKIN_CHAT_HEALTH_URL=http://localhost:10000/ready \
npx otekin chat "Hello"
```

CORS restrictions do not affect this Node.js CLI. The override must use an HTTP or HTTPS URL.

### Checking the chat service

`npx otekin chat --status` asks whether the chat service is up right now, without sending a question. It makes exactly one `GET` request to the same readiness route the chat uses before each question (`https://signloop-chat-api.vercel.app/healthz` by default, or the `OTEKIN_CHAT_API_URL` / `OTEKIN_CHAT_HEALTH_URL` overrides above). It sends no conversation content, does not invoke research or model providers, never retries, gives up after 10 seconds, and never reads or writes saved chat history or opens a chat. It prints one line and reports one of three states:

- **reachable**: the route answered with `{"ok": true}`. `Chat service: reachable (signloop-chat-api.vercel.app, 0.4 s)`. Exit code 0.
- **waking**: HTTP 502, 503 or 504. The service may be waking up, or it may be failing, so the check doesn't promise it will come up: `Chat service: waking (signloop-chat-api.vercel.app, 1.2 s). Chat service is not ready yet (HTTP 503); it may be waking up.` Exit code 1.
- **unavailable**: anything else: no connection, no answer within 10 seconds, a response that started but did not finish within 10 seconds (`Chat service answered (HTTP 200) but did not finish its response within 10 s.`), another HTTP status, a redirect, an invalid or oversized response, or an invalid URL override. The line ends with what went wrong, such as `Unable to reach chat service.` Exit code 1.

The line includes the gateway's request ID, when it sent a well-formed one, as `Request ID: …` inside the parentheses. With `--json`, it prints one object instead, with the same exit codes:

```json
{
  "status": "reachable",
  "endpoint": "https://signloop-chat-api.vercel.app/healthz",
  "httpStatus": 200,
  "requestId": null,
  "elapsedMs": 412,
  "message": "Chat service is reachable."
}
```

`endpoint` is the health URL's origin and path only, without credentials, query or fragment, and `null` when the URL override is invalid. `httpStatus` is `null` when there was no response, and `requestId` is `null` unless the gateway sent a well-formed one. Ctrl+C cancels the check and exits with code 130 without printing anything.

### Saved chat history

The full-screen chat and [linear chat](#linear-chat) at a terminal save the conversation after each completed reply, so it is still there the next time you open either of them. They share one file: a conversation started in one continues in the other. One-shot `chat "…"`, `--json` and piped runs, including piped linear chat, never read or write it.

- **What is stored:** the bounded history sent back to the gateway (your messages, its replies, tool replay and the source catalog), the last 100 transcript entries as plain text, and your last 50 prompts. Each cited reply is also stored with its answer text and numbered sources (title and `http`/`https` link), so restored replies keep their styling and clickable source labels, and `/save` writes their sources as Markdown links. A reply without sources is stored with its original Markdown (up to 100,000 characters), so after a restart it keeps its styling, and `/last`, `/save` and `/copy` keep its headings, emphasis and code; replies saved by older versions keep only their plain text. Each reply also stores when it was answered, as an ISO-8601 UTC time; the chat shows it in local time after the model label (`gpt-5 · 14:15` today, `gpt-5 · 30 Oct 14:15` on an earlier day, with the year when it differs), and a `/retry` replaces it with the new reply's time. Replies saved by older versions have no answer time and show none. Tool activity is restored as plain text. Generated images stay in their own files.
- **Where:** one JSON file, `history.json`, in:
  - Linux and others: `$XDG_STATE_HOME/otekin/`, or `~/.local/state/otekin/` when `XDG_STATE_HOME` isn't set
  - macOS: `~/Library/Application Support/otekin/`
  - Windows: `%LOCALAPPDATA%\otekin\`

  Set `OTEKIN_HISTORY_FILE=/path/to/history.json` to use another file.
- **Permissions:** on macOS and Linux the file is readable only by you (`0600`) and its directory is `0700`. It is written to a temporary file first and then renamed, so an interrupted save never leaves half a file. The file isn't encrypted.
- **Offline:** the chats contact the chat service only when you send a question. A saved conversation can be read, scrolled, saved with `/save` and copied with `/copy` without a network connection, in either chat; `/sources` (full-screen) and `/last` (linear) show its sources too.
- **Forgetting it:** `/clear`, in either chat, deletes the file. Deleting it yourself works too.
- **Two chats at once:** when two chats are open at the same time, the first to save after a reply keeps the file. The other checks the file before saving, stops saving, and says so once, so a later save won't overwrite that conversation or bring back one that `/clear` deleted (there is no lock file, so another save or `/clear` can still race if it changes the file between the check and the rename); `/save` still exports it, and a `/clear` in it starts saving again.
- **Turning it off:** `--no-history` skips loading and saving for one run and leaves any existing file untouched. Set `OTEKIN_NO_HISTORY=1` to turn it off for good. With history off, the conversation lasts only for the current session.

The CLI treats the file as untrusted. A file that is damaged, from another version, or over 2 MiB is ignored and the chat starts empty; terminal control sequences in it are never displayed. A reply whose stored sources are malformed, too many or too long is restored as plain text, without links. An answer time that can't be read, is too long, is before 2020 or is more than a day in the future is dropped, and the reply is restored without it. If a save fails, the status line (or, in linear chat, one printed line) says so with only the error code, and the chat keeps working.

## Develop locally

```bash
npm ci
npm start
npm run lint
npm run typecheck
npm test
```

`npm start` opens the local version in your terminal. `npm run lint` runs ESLint, which CI also runs on every pull request and on every push to `main`. `npm run typecheck` checks the JavaScript in `bin/` and `lib/` with TypeScript's `checkJs` against the Node 22 API, and CI runs it alongside the linter. The terminal tests use a headless xterm emulator to check the actual rendered screen, keyboard input, resizing, scrolling, and cleanup.

## Releases

Publishing to npm is paused until further notice, so `npx otekin` stays on 0.1.21. Merges to `main` still run the linter, type check, tests and a dry-run pack, but they don't bump the version or publish. To run the newest version, including commands such as `otekin pilcrow` and `/copy`, use a checkout:

```bash
git clone https://github.com/omertekin2002/otekin.git
cd otekin
npm ci
npm start              # same as `npx otekin`
npm start -- pilcrow   # same as `npx otekin pilcrow`
```

Publishing is controlled by the `NPM_PUBLISH_ENABLED` value at the top of `.github/workflows/publish.yml`. Setting it to `"true"` resumes publishing a patch release on every merge to `main`.
