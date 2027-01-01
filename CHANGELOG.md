# Changelog

All notable changes to vonzio OSS core are recorded here. Releases are cut as
`v*` git tags (CI publishes the SDK packages on tag).

## [Unreleased]

### Removed

- **The embeddable chat widget.** `widget/vonzio.js`, the `/chat` page, the
  Embed settings tab, `EMBED_ENABLED` and `WIDGET_ALLOWED_ORIGINS` are gone. A
  site that still loads the script gets a 404: remove its `<script>` tag, and
  revoke the API token it used, since any visitor could read it. API tokens
  themselves stay, for the CLI and the API.

### Added

- **Chats are named after their topic.** A chat that starts with "hi" gets its
  name once there is something to name it after, instead of "Simple greeting
  exchange" for good. So does one whose first message failed or was stopped. The
  agent's small model writes the name when it has one. A name you give a chat
  yourself is never replaced.
- **Agents are only stopped when they are stuck.** A turn used to end after 30
  minutes, however busy it was. The 30 minutes now count time without any
  activity (`TASK_IDLE_TIMEOUT_SECONDS`), and a busy turn may take up to 4 hours
  (`TASK_TIMEOUT_SECONDS`, or per agent under Limits). A playbook run gets its
  own timeout for this instead of 30 minutes.
- **A stopped turn says so.** The chat shows why it ended, with a Continue
  button; Slack and Telegram say it as text; playbook runs fail with the reason.
  Before, the turn just ended as if it were done.
- **Agents know how to wait for long commands**: which ones they are woken for,
  and after how long their turn is stopped.
- **Setup offers Telegram.** Where vonzio has a shared bot, the last step of the
  first-run setup links it with one tap or a QR code. It can be skipped, and
  nobody already set up sees it.
- **Move the shared Telegram bot to another account.** Opening the link of a
  second vonzio account used to do nothing. The bot now asks, and on "Switch"
  leaves the first account and everything open in it.
- **Telegram: just write to start.** With no session open, a message, a photo or
  a file starts one; `/new` is only for starting over. "@agent" in front picks
  the agent, as it does after `/new`.
- **Telegram without a public address.** An install that Telegram can't reach,
  such as one at `http://localhost`, fetches its bots' messages itself. For an
  https address on a private network, set `TELEGRAM_UPDATES=polling`.
- **Run a shell block from the chat.** Shell blocks in an answer have a Run
  button: the command runs in the chat's workspace, and what it prints shows
  under it. A chat's blocks share one terminal, in the Console tab, so a folder
  or a variable set by one is there for the next. Commands that delete or
  publish ask first, and the agent sees an output only if you add it to your
  message.
- **One list of model connections, in setup and in Settings → Connections.** It
  replaces the two-step setup and the Keys table. Pick the one your default
  agent uses, and its model and small model, in its row; vonzio remembers the
  models of each connection when you switch. A new one is checked before it is
  saved.
- **More providers.** Google Gemini, OpenRouter, xAI, Mistral, DeepSeek, Groq,
  Meta, Together AI, Fireworks AI, Cerebras, Vercel AI Gateway, Cloudflare
  Workers AI and Cloudflare AI Gateway take only a key, each in the API it works
  best with.
- **Sign in with Ollama.** Connect an Ollama Cloud account in the browser,
  without copying a key.
- **Ollama on your own machine.** It needs only an address, and other servers
  without a key work too. Private addresses must be allowed by whoever runs
  vonzio, in `MODEL_SERVER_ALLOWLIST`; `docker-compose.yml` allows Ollama on the
  same machine. This also holds for connections made earlier: if one uses
  another private address, add it there before updating. See docs/SELF_HOST.md.
- **Formulas show as math in chats** and in the Markdown file preview. LaTeX
  between `$$`, `\[ \]`, `\( \)` or `$` is typeset; prices and code are left
  alone. Agents are told to write LaTeX when the chat is only open in the web
  page, and plain text when it is also read in Slack, Telegram or a terminal.
- **A page left open during an update says so.** "vonzio was updated · Reload"
  appears in the top bar. It never reloads by itself, and text typed for a new
  chat is still there afterwards.
- **`vz get <file>` in a chat's terminal** sends a file or folder to your
  computer, from the dashboard's terminal and from `vonzio shell` (CLI 0.2.7).
  It always asks first.
- **"Open terminal" in a chat's menu.** Opens a shell in the chat's container,
  which until now was only in the Deck, under Console.
- **Follow-up messages start in a fraction of a second.** A chat's agent
  process now stays open between messages instead of being started again for
  each one. It closes after 10 idle minutes (`LIVE_AGENT_IDLE_SECS`), and
  whenever something it was started with changes: model, tools, instructions,
  credentials, project settings. The next message then starts a new one and
  resumes the conversation, as before. Set it to `0` to turn this off.
- **"New task" gets the workspace ready while you type.** The container, setup
  commands and agent start when the screen opens, and the first message takes
  them over. One that gets no message is removed (`PREPARED_WORKSPACES_MAX`,
  `PREPARED_WORKSPACE_TTL_SECS`). With a self-hosted model, the agent's
  instructions are also read ahead of the message (`PROMPT_PREREAD`).
- **A small model per agent.** Edit agent → Model → Small model picks the model
  that summarizes the web pages the agent opens and runs its "haiku" subagents.
  It uses the agent's own key. Unset, nothing changes: the main model does it
  (Haiku on Anthropic keys). With OpenAI-type keys, the main model also takes
  over when the small one refuses a request, such as a page too long for it.

### Changed

- **Claude Agent SDK 0.3.358, and package updates throughout.** For agents that
  have ToolSearch, the SDK now loads rarely used tools on demand. That works
  with every model provider. The dashboard builds with Vite 8.
- **The tools screen of an agent shows what is really on.** It is a plain list of switches with readable names, such as "Run commands": the standard tools first and already on, the rest under "More tools". Turning on one more adds to the standard set instead of replacing it, and plan mode is a single switch.
- **Agents go by their own name.** Replies and the message box name the agent
  you are talking to. The agent made for you on first use is called vonzio.
- **Choosing an agent moved into the message box**, beside the model. With one
  agent there is nothing to choose, so it is not shown.
- **Environment tab on agents.** Container, network, git access and secrets are
  together, in place of "Advanced". Limits moved to Overview, platform
  capabilities to Tools & MCP, and memory to Knowledge.
- **A conversation is called a chat everywhere.** "New task" is now "New chat",
  and "workspace" means a chat's files. The API keeps its names.
- **A calmer chat screen.** The waiting chip counts the time since your message.
  Tool calls can be hidden with the wrench button or ⌘. (Ctrl+.); the chip then
  names the running step. Copy, export, restart and the chat's token total moved
  into a ⋮ menu, and restarting asks first. The quick navigator sits at
  mid-height, away from the message box, and lists your questions on hover.
  The list of chats starts closed, with "New task" in the bar, and stays as you
  leave it.
- **The Deck stays closed until there is something to see.** It opens by itself
  only when the answer gives the address of a running app, once per port, and
  never on a phone or after you closed it in that chat. Before, it opened on
  almost any chat, old ones included. Its width is now remembered.
- **Telegram answers grow more smoothly.** The chat shows "typing…" until the
  turn is over, and no "thinking" message before the answer. Answers update
  twice as often, and wait when Telegram limits the rate.
- **Attached pictures are part of the message.** The model sees them at once;
  before, it had to open each one with a tool call first. WebP, GIF, HEIC
  (iPhone), AVIF, BMP and TIFF are converted to PNG or JPEG, and very large
  pictures are made smaller. The original stays in `/workspace/uploads`.
- **The model picker opens on the models you use.** The current model and the
  ones your latest chats ran on come first, each with its key's name. Below,
  each key is one line that unfolds, with dated versions tucked away. Search
  also finds a key by its name, so "openai mini" works.
  The button names an OpenAI-compatible key by its own name.
- **Tool calls fold into one line.** A run of them shows as a single line, such
  as "Read 3 pages, searched files", with the time it took. It says what is
  running while the agent works, and unfolds into the calls. Failed calls stay
  visible, and are now marked as failed: they used to show no result at all.
  New files, images and tables keep their own place in the chat.
- **Agents read web pages with vonzio's own reader.** It takes the place of the
  SDK's WebFetch, with every provider. It keeps a page's readable text and drops
  scripts and menus, opens pages built by JavaScript in the container's browser,
  and reads online PDFs. Pages up to 20,000 characters go to the agent as they
  are, with no extra model call; that took most of a minute on self-hosted
  models. For longer ones the agent's small model answers the question, or the
  agent gets the start, and the whole text is saved to a file it can search.
  With egress enforcement on, pages are read without the browser.
- **New chats start faster.** A chat's container may use 2 CPU cores instead of
  half of one (`CONTAINER_CPU_LIMIT_SESSION`), so its agent starts in a fraction
  of the time. With providers behind the in-container gateway, the SDK's notes
  about the environment now come before the user's message, so a prompt cache
  covers them too. A first message sent while a self-hosted model is still
  reading the instructions carries on from there: that work used to be stopped
  and done again.
  The SDK's own request for a session title, which nothing used, is off.
- **A new chat reuses what the model read for the previous one.** The agent's
  instructions (`config/vonzio.md`) had the container name and session near the
  top, so models that cache prompts read almost all of it again for each chat.
  What differs per chat is now at the end. If you mount your own copy, move
  those lines down to get the same.
- **Agents start with fewer tools, so the first reply comes sooner.** An
  agent's tool list now decides which tools the model is given; before, every
  built-in tool was sent whatever the list said. An empty list means the
  standard set: Read, Write, Edit, Bash, Glob, Grep, WebFetch, WebSearch,
  Skill and AskUserQuestion. The platform tools (playbooks, tasks, workspaces,
  skills, subagents, knowledge) are opt-in per agent: Advanced → Platform
  capabilities → Manage the platform. **Upgrading:** migration 39 resets
  lists that had every tool selected to the standard set, keeps other lists,
  and turns the platform tools on for agents that have playbooks. Turn them on
  yourself for other agents that need them. An API task's `allowed_tools` now
  limits the built-in tools too.

### Fixed

- **Pictures from a chat's workspace.** One shown as code stays code, and a
  picture that was a link leaves its description to click in Slack and Telegram.
  Two contrived ways to send a preview's access token to another site are
  closed, and one to keep the server busy for seconds.
- **Budget caps no longer stop flat-rate plans.** On a subscription, Ollama Cloud
  or OpenCode, goal mode and playbooks stopped on a list price nobody pays. The
  caps now count only what is billed by use.
- **A failed playbook run says why.** It showed an internal id for an error.
- **Chats remember everything after a restart of the server.** The agent goes on
  from its own record of the conversation, with its pictures and long outputs,
  instead of a shortened transcript.
- **Deleting a chat erases its text everywhere.** The database kept the messages
  and answers of deleted chats; only their usage figures stay now. Chats deleted
  before this update are not cleaned up. A delete that fails says so.
- **`GET /v1/tasks`.** `total` is a number, no longer a string. `status` takes
  the values tasks really have, so `done` works. The API description no longer
  offers a `stream` mode that was always refused.
- **A Telegram bot no longer tells its pairing code.** Until its owner had
  linked it, your own bot answered anyone who wrote to it with the code, which
  let them link it to themselves. Bots already linked were not affected. A call
  to Telegram that fails no longer puts the bot's token in the server's log.
- **A new Git connection is used by your agents.** Deleting one left it on the
  agents that used it, which then had no access and ignored the new one. They
  now let go of it, and those already in that state are repaired. An agent left
  with none uses all of your connections, as one without a selection does.
- **A Console opened in an existing chat uses your current Git connections,** not
  those of when the chat began.
- **A Git connection that no longer works** doesn't stop a chat from starting.
- **Letters in the Console are no longer spread out,** nor its lines cramped.
- **Links to your apps work whatever is around them.** In bold or written as
  code, a preview link broke, and took the text after it along. One written as
  code is now a link you can click.
- **Images agents put in a chat show up** when previews have their own domain.
- **The last answer no longer shows twice** when you open a chat again and it
  has a preview link in it.
- **New Claude connections start on Opus 5.6** instead of 5.5.
- **Answers no longer show up in another chat.** Switching chats while one was
  still loading added its answers, without their questions, to the chat you
  switched to. They were only displayed there, never saved.
- **A saved memory with `$$` in it reaches the agent as written.** It arrived
  as `$`.
- **Slack: tables, lists and headings show as such.** Tables were raw `| … |`
  text and list items plain dashes, in answers and in notifications. Links in
  them no longer add preview cards.
- **A question asked in Slack shows in the open web chat.** Only its answer
  appeared there until you reloaded the page.
- **Chats remember the conversation after a server restart or an update.** The
  chat still showed it, but the agent answered the next message as if it were
  the first. The same happened to a chat whose idle container had been removed.
- **Chats that stopped answering after the container runtime restarted.** When
  Sysbox restarts, for example in an automatic system update, it forgets the
  containers already running: pausing one then freezes it for good. vonzio now
  notices, removes that container and keeps the chat, whose next message gets a
  new one with its files and history. A pause that fails for another reason is
  tried again after 10 minutes instead of every 30 seconds.
- **A chat whose container was replaced remembers the conversation.** Without
  persistent sessions, the agent forgot it unless you had restarted the chat
  yourself.
- **Tokens in web addresses no longer reach the server's logs.** API tokens sent
  as `?token=`, signed preview links, preview codes, invite and password reset
  links, sign-in callbacks and playbook webhook addresses were logged in full.
  Logs written before this update still contain them.
- **`vonzio chat --local` works on self-hosted installs.** The server's address
  for it was missing from the Docker setup, so the agent was told to use your
  computer without the tools to do it. A server that can't do it now says so.
- **Slack: answering an agent's notification in its thread continues the chat
  that sent it**, instead of starting a new one. When a chat has several
  threads, its answers go to the one you wrote in last. Expired chats come
  back, as in Telegram. (In v0.6.2 it still started a new one.)
- **Disconnecting a sign-in account works again** (Settings → Account), and
  says so when it fails.
- **The server starts without downloading anything.** It fetched the sign-in
  library's command-line tool from npm at every start, which failed offline and
  could break a fresh developer setup. The tables are now created with the
  installed library.
- **Security updates**: sign-in library (better-auth 1.7), web server,
  WebSocket, archive and routing libraries. No known critical or high severity
  issue is left in the dependencies.
- **Deleting a chat now deletes its data.** Its files, conversation log and
  documents stayed on the server. Work in progress is stopped first. If the
  files can't be removed, the chat stays in the list so you can try again.
  Chats deleted before this update still have data on disk.
- **Building the images from a checkout with installed packages** no longer
  copies the host's `node_modules` into them.
- **Accents typed in a chat's terminal were dropped.**
- **`vonzio chat --local` waited only a minute for your machine.** An answer to
  "Run this?" can now take 5 minutes, and a command its full 2 minutes.
- **Agents can ask questions and show plans again.** The tools for it were on, but never reached the model. Several questions come as tabs you go through in one go. A question or plan now ends the turn and waits: answer with a button or in your own words, in the dashboard, Telegram, Slack or the terminal. In plan mode an agent cannot edit files or run commands that change things until you agree. Tasks and playbooks, where nobody can answer, don't get these tools.
- **The list of tools on an agent matches what agents can use.** Six tools that
  did nothing are gone and two MCP ones have their right names, in saved agents
  too. The page also said an empty list allows every tool; it means the
  standard set.
- **No more "Add an API key" flash.** Opening a chat no longer shows the key
  screen for a moment while your agents load.
- **Replying in Telegram continues the right chat.** A reply goes to the chat of
  the message it quotes, and the agent reads the quote. A plain message answers
  an agent's notification when your current Telegram chat has been quiet for an
  hour; before, it could land in a chat from months ago.
- **A chat more than a day old keeps its memory in Telegram.** The agent reads
  what was said before, and the chat keeps its name and model.
- **Provider keys no longer go to Anthropic for chat titles.** After a Telegram
  or Slack chat, the agent's key was sent to `api.anthropic.com` whatever its
  provider. If you use those integrations with a key from another provider,
  consider replacing it. Chats renamed by hand also keep their name now.
- Telegram answers are no longer posted twice or mixed with the next one when a
  turn ends, fails or is cancelled while a message is being sent. A stopped turn
  keeps what it wrote.
- **A chat only opens for its own user.** Someone signed in who knew the id of
  another user's chat could send it a message or follow its live output. The
  same check now covers chats resumed on a shared Telegram bot.
- **No more made-up descriptions of WebP pictures.** With providers behind the
  in-container gateway, formats other than PNG and JPEG were dropped with a
  short note, and the model guessed. Pictures the agent opens itself are
  converted too, and a dropped one now says that it can't be seen.
- **A picture no longer breaks a chat on a text-only model.** Where the provider
  refuses pictures, the gateway leaves them out and the model is told so.
- **Agents see the images attached in a `vonzio chat --local` chat.** The tool
  that opens them was off there.
- **A chat started with `vonzio chat --local` stays local when it is continued**,
  also after the server restarted. Its tools used to move to the workspace's
  container without notice.
- **Files can be attached in agents with Docker access again.** Sending an image
  in a chat, or uploading to its Files panel, failed with "no such container -
  Could not find the file".
- **Newer OpenAI models work with tools again.** OpenAI refuses tools on Chat
  Completions for them and had reworded the message vonzio recognized, so every
  chat failed with "function tools conflict with the default
  'reasoning_effort'". The gateway now moves such a model to the Responses API
  whenever a refusal names it.
- **The composer works on a phone.** The model picker sat on top of the send
  button on narrow screens, so tapping Send opened the picker. The model line
  now has its own row whenever the composer is narrow, buttons are larger to
  tap, focusing a field no longer zooms the page on iOS, and the start screen
  no longer runs under the composer.
- **Search results are shown as a list of links.** The card in the chat showed
  the raw data. It also said "No results" for long results that were cut off
  and for every page the agent fetched.
- **Web search works on Ollama Cloud and on gateways that offer one.** Only
  Anthropic runs the agent's `WebSearch` itself; elsewhere it returned nothing
  or text the model made up. The in-container gateway now runs it: through
  Ollama's web search API with the same key, or through the connected
  OpenAI-compatible endpoint when it serves a SearXNG-style
  `/search?format=json`. When the provider has no search, the agent isn't
  given the tool.

### Added

- **Sign in with OpenCode.** Settings → Keys and onboarding offer an OpenCode
  device sign-in next to ChatGPT's: approve the code on opencode.ai (the page
  names the client "vonzio") and the account becomes an `opencode` key — the
  access and refresh tokens encrypted, the expiry and organization stored
  (migration 38 adds `api_keys.account_id`), refreshed before use. Agents run
  through the in-container gateway's new `opencode` mode, which picks each
  model's protocol (Claude on Messages, GPT on Responses, Gemini on the Gemini
  API, the rest on Chat Completions); the model list is OpenCode's live one
  and `opencode.ai` joins the egress allowlist. Paid plans only: OpenCode's
  free tier answers 403 to third-party clients, and vonzio says so.
- **Sign-in flows run on byok too.** The Claude subscription PKCE flow and
  the ChatGPT device flow now come from `@amenophis1er/byok/core/auth`; the
  two vonzio services keep only what a server owns (the encrypted, user-bound
  pending sign-in token, the stored expiry threshold, the curated Codex
  fallback list). The `ANTHROPIC_OAUTH_*` and `CODEX_OAUTH_*` endpoint and
  client-id overrides are gone with the hand-written flows.

- **The in-container gateway runs on byok.** `docker/llm-gateway.cjs` (1,368
  lines of hand-written Anthropic↔OpenAI/Codex translation) and
  `docker/ollama-proxy.cjs` are replaced by one daemon, `packages/llm-gateway`,
  bundled into the agent base image. Its `openai` and `codex` modes run each
  Agent SDK call as a `@amenophis1er/byok/core` `chat()` turn and relay the
  turn's events as Anthropic SSE as they arrive (byok 0.1.6's `onEvent`), so
  tokens still stream live; `ollama` and `passthrough` forward the Anthropic
  request as before (Bearer rewrite, tool-result image fix, egress tunnel).
  One daemon on :11434 also fixes the mid-session provider switch that used to
  leave the old mode running: the gateway is restarted whenever its mode or
  upstream changes, not only the upstream. Codex requests now carry byok's
  identity headers rather than the `CODEX_ORIGINATOR` env, which is gone.

- **Provider connections run on byok.** Key validation, model listing, the
  goal-loop's server-side judge and auto-titles now go through
  [`@amenophis1er/byok/core`](https://github.com/amenophis1er/byok) instead of
  four hand-written provider clients. One adapter
  (`services/byok-connection.ts`) maps a stored key to a byok connection, so
  every surface routes the same way. Visible changes: ChatGPT keys list the
  live Codex catalog with display names (falling back to the baked list, or
  to `CODEX_MODELS` when set) instead of a static guess; OpenAI-compatible
  keys resolve `/v1` the way byok does (OpenRouter, Gemini's OpenAI root,
  Groq and friends work as pasted); a hung provider times out instead of
  stalling the picker. The in-container gateway is unchanged for now.

- **Sign in with Claude.** The Claude Pro/Max subscription no longer requires
  running `claude setup-token` locally: Settings → Keys and the onboarding
  wizard now offer a browser sign-in — approve on Anthropic's consent page,
  paste the short code it displays, done. Tokens are exchanged and refreshed
  SERVER-side (rotating refresh token + persisted expiry, migration 37), so
  the credential no longer silently expires the way pasted setup-tokens do.
  Pasted setup-tokens keep working unchanged. Same terms caveat as before:
  no guarantee Anthropic keeps honoring subscription tokens outside its own
  apps.

- **Lazy containers: idle chats now pause instead of burning CPU** (#333). A
  non-persistent chat session's container is `docker pause`d after
  `SESSION_IDLE_PAUSE_SECS` (default 900s) of inactivity — near-zero CPU while
  parked, instant resume on the next message (no rebuild, no context replay).
  Full teardown still happens at `SESSION_IDLE_TTL_SECS`. Playbook sessions,
  sessions with a dispatching task (incl. goal-loop rounds), pinned workspaces,
  and connected clients are never paused. Files panel, terminal, previews, and
  AskUserQuestion answers transparently resume a paused container. Resuming a
  non-persistent conversation no longer eagerly creates a container — it's
  created on the first message, so re-opening old chats to read them costs
  nothing. Logs report the CPU-idle time saved per container
  ("Paused-container savings"). Set `SESSION_IDLE_PAUSE_SECS=0` to disable.

- **Installer: `--force` flag for non-interactive purge.** `--yes` no longer
  auto-confirms the irreversible `--uninstall --purge` step — it keeps
  auto-confirming the benign prompts (deps, ports), but deleting the database
  now needs its own explicit consent: pass `--force`, or run without `--yes`
  to be prompted. `--purge --yes` without `--force` refuses with a clear
  message instead of deleting data.

### Fixed

- **Replies appear as they are written.** The runner now asks the SDK for
  partial messages, so text streams into the chat instead of arriving once the
  whole message is finished. If the provider's stream breaks, the retry carries
  on from what was already shown, and reopening a workspace mid-reply shows the
  text so far.
- **The agent image pins its Claude Agent SDK (0.3.303, as in v0.5.18).** It
  used to install whatever was newest on the day the image was built.
- **New workspaces start faster.** The per-user memory check took about 2s for
  each workspace already running, one after another. It now takes milliseconds.
- **Telegram replies are complete.** Text that arrives while the placeholder is
  being sent is kept, previews are edited at most every 3 seconds, and a
  rate-limited final edit is retried, then sent as a new message.
- **Faster follow-ups on non-Anthropic providers.** The SDK's attribution line
  at the start of the system prompt is turned off for them: whenever it changed,
  the provider's prompt cache was lost for everything after it.
- **OpenCode's free-tier models are no longer offered.** They answer 403 to
  any client but OpenCode's own apps, so the model list for an `opencode` key
  leaves them out and the default model is never one of them (OpenCode keys
  now prefer kimi-k3, then Claude Sonnet 5.5, GPT-6.1-Sol, GLM-5.3). OpenCode's
  model list carries no price or tier, so they are recognised by id: a `-free`
  suffix, plus `big-pickle`. A turn that still lands on one (an older pick)
  says "This OpenCode model is free-tier, which only works in OpenCode's own
  apps. Pick a paid model from the model picker." instead of "rejected the key
  (HTTP 403): HTTP 403: …" with a check-your-key hint, and a provider failure
  no longer repeats its HTTP status.

- **Keys are checked before they are saved.** Onboarding and Settings saved a
  pasted key without asking the provider, so a mistyped or autofilled key only
  failed on the first chat. The key is now checked first and a definite
  refusal ("Invalid API key") is shown inline; an unreachable provider still
  saves.

- **A rejected key fails the turn at once, in words.** A 401/403 from the
  provider used to be retried by the SDK for minutes behind "Working…", then
  shown twice: the SDK's raw "Failed to authenticate. API Error: 401
  Unauthorized" as assistant text and again as the error line, behind the
  SDK's internal error-result prefix. The agent runner now stops on the first
  auth retry, reports the failure once, and the server strips the SDK's
  prefix, rewords it with the "check your key" hint and skips the task-level
  retry.

- **Ollama Cloud "Test connection" checks the key.** ollama.com serves its
  model list without authentication, so validation passed any string and the
  first chat turn then failed with 401. The key is now checked against
  `GET /api/balance` (free, authenticated); a rejected key reads "Invalid API
  key". A root without that endpoint falls back to listing models.

- **The dashboard dev server starts after `npm ci`.** The lockfile listed
  `@vitejs/plugin-react` without its dependencies, so `react-refresh` was
  never installed and `vite` failed on the first import. They are locked
  again.

- **Home "Start" sends on a fresh page load.** The new chat briefly saw an
  empty agent list on mount, read it as "no key" and dropped the handed-off
  task, leaving it in the composer. It now waits until an agent resolves and
  only gives up when that agent really has no key.

- **Path-mode previews load their own assets.** An app served under
  `/preview/<slug>/<port>/` that links `/static/style.css` used to fetch it
  from the dashboard and render unstyled. The proxy now prefixes root-relative
  URLs in HTML attributes (`src`, `href`, `action`, `srcset`, …), inline and
  linked CSS (`url()`, `@import`) and redirect `Location` headers, decoding
  gzip/deflate/br bodies first. Root-relative GETs built in JS fall back to a
  307 back under the preview when their Referer is a preview page.
- **Preview links no longer print their access token in chat.** Signed
  preview URLs keep `_pvt` in the link target but show a clean URL as the
  link text in the dashboard.

- **Start on Home sends the task.** Typing a task on Home and clicking
  Start now opens the workspace and sends it once the chat is ready, instead
  of leaving it in the composer for a second click. The text travels as
  navigation state and is cleared once consumed, so a reload or
  back-navigation never sends it twice.
- **A model picked in the composer runs on the key it came from.** The
  picker now always stores the chosen model together with its key, even when
  that key is the agent's own, so rebinding the agent to another key (or a
  stale copy of the agent in the dashboard) can no longer pair, say, an Ollama
  Cloud model with a ChatGPT key and hang the turn. If the stored key is
  deleted or can't be loaded, the conversation drops that model and uses the
  agent's default instead of sending it to the wrong provider.
- **An agent with no model no longer sends a Claude id to other providers.**
  Skipping onboarding and adding a key in Settings → Keys left the default
  agent with no model, so the first message on an Ollama, OpenAI-compatible
  or ChatGPT key went out as the SDK's Claude default and was rejected
  ("The 'claude-opus-4-8' model is not supported…"). A turn without a model
  now uses the key's first listed model (the baked Codex list for a ChatGPT
  key whose catalog is unavailable), or fails with "Pick a model for this
  agent in Settings" when none can be found. Attaching a ChatGPT key to a
  model-less agent now picks its default too, as Ollama and OpenAI keys
  already did. The Claude fallback lives in one place
  (`lib/default-model.ts`).
- **Provider rejections read as words, with a hint.** A rejected model call
  used to show the SDK's raw `API Error: 400 {"type":"error",…}` blob in the
  chat. The server now rewords it (in the bubble, the failed-turn message and
  the replayed history): a rejected model reads e.g. "The 'gpt-x' model is
  not supported when using Codex with a ChatGPT account. Pick a different
  model for this agent in Settings → Agents, or switch models from the model
  picker in the chat.", other structured 4xx/5xx bodies become one line with
  the status. The gateway also returns a rejected model as a 400 rather than
  a 502, so the SDK no longer retries it several times first.
- **A failed turn's bubble is no longer overwritten by the next turn.** The
  chat kept the failed turn's streaming bubble as the target for new tokens,
  so the next reply (or failure) replaced it instead of appearing below it.
- **First run goes setup → onboarding.** Creating the admin account now
  signs it in and lands on `/onboarding` instead of bouncing through
  `/login` (falls back to `/login` only if the sign-in step fails).
- **Pull installs no longer show an `Exited` agent container.** The
  image-carrier `agent` service sits behind the `images` compose profile in
  the pull overlay: `make docker-pull-oss` still pulls the image, plain `up`
  never starts it.
- **`--uninstall --purge` sweeps per-session volumes.** Session volumes
  (`vonzio-ws-*`, `vonzio-sdk-*`, `vonzio-dind-*`) are named by session id,
  so the project-prefixed match never removed them. Purge now removes them
  once no vonzio server container remains on the host, and new volumes carry
  the `managed-by=vonzio` label.
- **Docs point pull installs at `:3000`.** README and SELF_HOST.md said
  `:5173`, which only applies to build-from-source / Vite mode.

- **Installer: purge now removes the pulled app images.** `--uninstall --purge`
  only matched the source-build image names (`vonzio-server:latest`,
  `vonzio-agent:latest`), silently leaving the ~8 GB of pulled
  `ghcr.io/vonzio/vonzio/server|agent:<tag>` images behind while reporting
  "Images removed". (`agent-base` is still kept unless `--remove-base`.)
- **Installer: port-bumped pull installs got a broken `BETTER_AUTH_URL`.** On a
  second instance the installer wrote `BETTER_AUTH_URL=http://localhost:<vite
  port>` — a port nothing listens on in pull mode (the server serves the
  dashboard itself). Auth URLs now follow the port that actually serves the
  dashboard per install mode. Pull-mode installs also stop checking/bumping the
  unused vite dashboard port entirely.
- **Per-instance egress network.** Every instance previously shared the literal
  `vonzio-egress` network: additional instances warned ("exists but was not
  created for project …") and the network was orphaned after the last
  uninstall. `EGRESS_PROXY_NETWORK=<project>-egress` is now written per install
  and passed through to the server (new compose env passthrough), with a skew
  guard so a new installer against an older release's compose files keeps the
  old shared name. Uninstall now cleans up the egress network, including the
  legacy shared one once the last instance is gone.
- **Installer: in-clone `./install.sh --dir <elsewhere>` crashed.** It treated
  the (possibly empty) target as a checkout; it now falls back to the fetch-mode
  install into that directory.
- **Installer: false "Removed legacy standalone postgres" on every uninstall.**
  Docker ≥ 25 exits 0 on `rm -f <missing container>`, defeating the message
  guard; now gated on `container inspect`. Uninstall output no longer leaks raw
  `docker volume rm` output, and the `.env` var reads no longer abort the
  uninstall mid-cleanup under `pipefail` when a var is absent.

- **GitHub App support for git providers.** Alongside the existing OAuth App and
  PAT paths, you can now connect GitHub via a **GitHub App**: per-repository
  selection (including org repos), org-owner approval handled inline by the
  install flow, and short-lived installation tokens minted on demand instead of a
  stored long-lived token. This sidesteps **"OAuth App access restrictions"**,
  which otherwise `403` an OAuth token on org repos until an owner approves the
  app. Configure `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, and the private key (inline
  `GITHUB_APP_PRIVATE_KEY`, or — recommended for Docker, since compose `env_file`
  can't carry a multi-line PEM — a mounted file via `GITHUB_APP_PRIVATE_KEY_PATH`)
  to surface an "Install GitHub App" button in Settings → Integrations → Git
  providers. See [docs/SELF_HOST.md](docs/SELF_HOST.md#git-provider-access-oauth-app-vs-github-app).
  Purely additive — OAuth App and PAT connections are unchanged. (DB: adds
  `git_providers.installation_id`, migration 32.)

- **Embeddable chat is back in OSS.** The `@vonzio/widget` drop-in script, the
  `/chat` embed page, and a Settings → **Embed** snippet generator now ship in
  the open-source core (they had briefly moved to the SaaS build). Embedding a
  self-hosted, bring-your-own-model agent in any page with one `<script>` tag is
  a core capability, not a paywalled one. Auth reuses scoped, rate-limited,
  revocable API tokens; a new `WIDGET_ALLOWED_ORIGINS` env gates which origins
  may embed the chat (CSP `frame-ancestors`; default same-origin only).

### Changed

- **The composer's model chip names the provider.** It reads "OpenCode ·
  kimi-k3", "Ollama Cloud · kimi-k3", "Claude · Opus 5.5" — the same model id
  can exist on several keys — and reflects the key the turn runs on: the
  conversation's key override, else the agent's. Long names truncate; the
  tooltip has the key name, provider and full model. The picker's group
  headers and the workspace Info panel use the same provider names, and the
  Info panel shows the conversation's override instead of the agent's model.

- **No dollar figures for flat-rate providers.** Turns on a Claude or ChatGPT
  subscription or Ollama Cloud (and any provider kind without per-token
  billing) now show token counts only in the chat header, message footers,
  goal-loop summary and task views; the SDK's dollar estimate there was not
  money spent. Anthropic API keys and OpenAI / OpenAI-compatible keys keep the
  cost. Task results and `turn.done` usage carry a new `billing`
  (`"metered"` | `"flat"`) field; older turns without it are treated as
  metered.

- **Default models follow a per-provider preference list.** When an agent or
  turn has no model, vonzio now picks the first available model from a fixed
  preference order instead of the first entry of the provider's catalog (which
  was alphabetical, so Ollama Cloud defaulted to `beam`): Claude keys prefer
  `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-fable-5`, `claude-fable-5-1`;
  ChatGPT and OpenAI keys `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`,
  `gpt-6.1-sol`, `gpt-6-astra`; Ollama `kimi-k3`, `glm-5.3-flash`. A catalog
  that can't be listed falls back to the first preference, one that lists none
  of them to its first model. Model-less Claude turns now run on that default
  instead of the SDK's own pick. The model list endpoints return the chosen
  `default_model`, which onboarding pre-selects; the keyless Claude fallback
  list and the static ChatGPT list are updated to match.
- **Agent egress is enforced by default.** New installs run every agent on an
  internal network whose only way out is the `egress-proxy` service, now
  started by the base compose file and pulled as
  `ghcr.io/vonzio/vonzio/egress-proxy:<release>` on a pull install (before,
  the pull stack shipped enforcement off and had no proxy image to turn it on
  with). Agents reach their model endpoint, a built-in list of model
  providers, package registries (npm, PyPI, crates.io, Go, Maven, Gradle,
  RubyGems) and git hosts (GitHub, GitLab, Bitbucket), plus the new
  `EGRESS_ALLOWED_HOSTS` and each agent's own Network egress list; everything
  else gets a 403. A configured model endpoint is allowed on its exact
  host and port even on a private address, so LAN and self-hosted model
  servers keep working; loopback and cloud metadata stay blocked.
  `EGRESS_BUILTIN_ALLOWLIST=false` drops the built-in list, and
  `EGRESS_ENFORCEMENT=0` turns enforcement off. The warm container pool is
  no longer pre-filled under enforcement, since enforced tasks never use it.

- **Self-hosted copy no longer assumes Anthropic or the hosted service.** The
  Settings › Keys header and the agent template "Needs" lists are
  provider-neutral; the login and register pages show Terms, Privacy and
  "Back to home" only when `MARKETING_URL` is set; and `EMAIL_FROM` defaults to
  `vonzio <noreply@example.com>` instead of a vonz.io address. The Settings ›
  Embed tab is hidden unless the new `EMBED_ENABLED=true` is set; the widget
  and its routes are unchanged.

- **Teller is no longer a built-in integration.** Bank data via the
  [Teller](https://teller.io) API has been extracted from core into the external
  `@vonzio/plugin-teller` plugin (published on npm, AGPL-3.0-or-later). Core no
  longer ships the Teller mTLS client, MCP server, Connect routes, or `TELLER_*`
  config — they live in the plugin and load through the standard plugin loader.

### Upgrade notes

- **Egress enforcement stays off on upgraded installs.** Re-running the
  installer over an existing `.env` with no `EGRESS_ENFORCEMENT` line writes
  `EGRESS_ENFORCEMENT=0`, so agents keep the open internet they had. Set it to
  `1` to opt in. If you run the compose files yourself without the installer,
  the server now defaults to on: set `EGRESS_ENFORCEMENT=0` in `.env` to keep
  the old behavior. Host-mode dev (`make api`) runs with enforcement off.
- **Existing Teller enrollments are preserved but become unmanaged without the
  plugin.** Rows in `user_integrations` with `type = "teller"` are left untouched
  (no data migration). After upgrading, the dashboard no longer renders or lets
  you manage these enrollments **unless you install the plugin**:
  ```bash
  npm install @vonzio/plugin-teller
  # add @vonzio/plugin-teller to VONZIO_PLUGINS, provision the mTLS cert in
  # vonzio-plugins.json, then: vonzio plugin approve @vonzio/plugin-teller
  ```
  See the plugin's README for the operator policy + mTLS setup.
- To **drop** stale Teller enrollments without installing the plugin, delete the
  `user_integrations` rows where `type = 'teller'` directly.
- `TELLER_*` environment variables and the `/run/secrets/teller` cert mount are
  no longer read by core; move them to the plugin's configuration if you use it.
