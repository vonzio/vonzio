# llm-gateway

The daemon that lets the Claude Agent SDK, which only speaks the Anthropic
Messages API, run on whichever provider the user connected. It listens on
`127.0.0.1:11434` inside the agent container; the orchestrator points
`ANTHROPIC_BASE_URL` at it and starts it per turn with the env below.

Two kinds of mode:

- **byok modes** (`openai`, `codex`, `opencode`): each `/v1/messages` request is
  translated to a [`@amenophis1er/byok/core`](https://github.com/amenophis1er/byok)
  `chat()` turn and the turn's events are written back as Anthropic SSE as they
  arrive. byok owns the protocols (Chat Completions, Responses, Gemini);
  this package owns the Anthropic wire format on both ends. In `opencode`
  mode byok picks each model's protocol (Claude on Messages, GPT on
  Responses, Gemini on the Gemini API, the rest on Chat Completions).
- **passthrough modes** (`ollama`, `passthrough`): the request is forwarded
  as Anthropic Messages. Ollama Cloud serves that API natively; `passthrough`
  with `LLM_GATEWAY_PASSTHROUGH_RAW=1` is how a native-Anthropic agent reaches
  the egress proxy, since the SDK ignores proxy env.

**Web search.** Only Anthropic runs the SDK's `WebSearch` tool itself, so in
the other modes the gateway answers it: `ollama` through Ollama's
`/api/web_search`, `openai` through `/search?format=json` (the SearXNG JSON
API) next to the endpoint's `/v1`, when it exists. `codex` and `opencode` have
none. `GET /internal/web-search` says whether search is available; the agent
runner drops the tool when it isn't.

| Env | Meaning |
|---|---|
| `LLM_GATEWAY_MODE` | `openai` \| `codex` \| `opencode` \| `ollama` \| `passthrough` |
| `LLM_GATEWAY_TARGET_URL` | byok `openai` / `opencode`: the API root (`…/v1`); passthrough: the upstream origin |
| `LLM_GATEWAY_PASSTHROUGH_RAW` | `1` keeps the client's own auth headers (native Anthropic) |
| `LLM_GATEWAY_DEFAULT_MODEL` / `/tmp/llm-gateway.model` | substitute for any `claude-*` id that reaches a non-Anthropic upstream |
| `CODEX_ACCOUNT_ID` | fallback `chatgpt-account-id` when the token carries none |
| `OPENCODE_ORG_ID` | opencode: the organization sent as `x-opencode-org-id` |
| `HTTPS_PROXY` / `HTTP_PROXY` | egress proxy; honoured for every upstream call |

The credential arrives per request as `x-api-key` (what the SDK sends for
`ANTHROPIC_API_KEY`).

Built with esbuild into one file, `dist/llm-gateway.cjs`, by a stage in
`docker/Dockerfile.agent.base`. This package is deliberately not a workspace
member: the image build installs it on its own, from its own lockfile.

```
npm ci && npm test && npm run build
LLM_GATEWAY_MODE=openai LLM_GATEWAY_TARGET_URL=https://api.openai.com/v1 node dist/llm-gateway.cjs
```
