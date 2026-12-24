import { z } from "zod";

const configSchema = z.object({
  // Server
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  // Encryption
  ENCRYPTION_KEY: z
    .string()
    .min(32, "ENCRYPTION_KEY must be at least 32 characters"),

  // Auth (Better Auth)
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z.string().default("http://localhost:3000"),
  // Default OFF so OSS self-hosters get a locked-down single-user instance
  // out of the box. SaaS deploys set this explicitly via compose/env.
  // Accept the common false-ish env strings so REGISTRATION_ENABLED=0 (or
  // no/off/empty) genuinely keeps registration off — the previous
  // `v !== "false"` test treated those as truthy and silently opened
  // multi-tenant signup for operators who used non-canonical values.
  REGISTRATION_ENABLED: z.string().transform((v) => {
    const lower = v.trim().toLowerCase();
    return !["false", "0", "no", "off", ""].includes(lower);
  }).default("false"),

  // Email (Resend)
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("vonzio <noreply@example.com>"),

  // Platform-hosted Telegram bot — optional. When set, users can pair
  // their account with a single shared bot (one tap) instead of running
  // their own via BotFather. Webhook secret protects the shared endpoint.
  PLATFORM_TELEGRAM_BOT_TOKEN: z.string().optional(),
  PLATFORM_TELEGRAM_WEBHOOK_SECRET: z.string().optional(),

  // Database
  DATABASE_URL: z.string().default("postgres://vonzio:vonzio_dev@localhost:5432/vonzio"),

  // Tools
  TOOLS_DIR: z.string().default("/app/tools"),
  SKILLS_DIR: z.string().default("/app/skills"),
  // Writable store for uploaded skill bundles (zip archives). Defaults under the
  // existing persistent data volume (vonzio-data:/app/data) so no extra mount is
  // needed. Distinct from the read-only built-in catalog (SKILLS_DIR).
  SKILLS_DATA_DIR: z.string().default("/app/data/skills"),

  // Event log (session replay)
  EVENT_LOG_DIR: z.string().default("./data/events"),

  // Embeddable chat widget. CSV of external origins allowed to embed the
  // `/chat` surface (sets CSP `frame-ancestors`). Empty (default) = same-origin
  // only ('self'): the widget works on the vonzio origin's own pages out of the
  // box; embedding on a DIFFERENT site requires listing that site's origin
  // here, e.g. WIDGET_ALLOWED_ORIGINS=https://acme.com,https://docs.acme.com.
  WIDGET_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((v) =>
      // Keep only well-formed origins, normalized to scheme://host[:port]. A
      // malformed entry (no scheme, a path, stray text) injected into the CSP
      // `frame-ancestors` directive would break the whole header (the browser
      // drops it), silently disabling the gate — so drop bad entries here.
      Array.from(
        new Set(
          v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => {
              try { return new URL(s).origin; } catch { return null; }
            })
            .filter((s): s is string => s !== null),
        ),
      ),
    ),

  // Preview proxy
  PREVIEW_MODE: z.enum(["path", "hostname"]).default("path"),
  PREVIEW_DOMAIN: z.string().default("vonzio.localhost"),
  PREVIEW_URL_TEMPLATE: z.string().default("http://localhost:3000/preview/{container_id}/{port}/"),

  // Docker
  DOCKER_ENABLED: z
    .string()
    .transform((v) => v === "true")
    .default("true"),
  // Preferred — Docker-CLI-compatible URL. Takes precedence over DOCKER_SOCKET
  // when set. Used in the default compose stack to point at docker-socket-proxy
  // (DOCKER_HOST=tcp://docker-proxy:2375) so core-server no longer holds the
  // raw daemon socket. Accepted forms:
  //   unix:///var/run/docker.sock
  //   tcp://host:2375
  DOCKER_HOST: z.string().optional(),
  // Legacy fallback. Unused when DOCKER_HOST is set.
  DOCKER_SOCKET: z.string().default("/var/run/docker.sock"),
  DOCKER_NETWORK: z.string().optional(),
  AGENT_IMAGE: z.string().default("vonzio-agent:latest"),
  // Port the agent container's built-in static file server binds, and the port
  // the {{file_server}} preview URL + dashboard target. Default is uncommon so a
  // docker_access workspace publishing a normal app port doesn't collide with it;
  // override only if it still clashes with a stack you run. Injected into the
  // agent container's env (read by docker/fileserver.py) and served to the
  // dashboard via /api/config.
  FILE_SERVER_PORT: z.coerce.number().int().positive().default(8765),
  // Docker-in-Docker access (feature 0001). Lets a workspace whose profile has
  // `docker_access` run a nested docker daemon — building images, `docker
  // compose` dev stacks. Default OFF everywhere; a self-host operator opts in
  // per host. Nested modes only (a bound host socket can't resolve a compose
  // file's host-path source binds):
  //   dind-privileged — nested dockerd via Privileged:true, zero host install;
  //                     the operator's OWN-box choice. Disables container
  //                     confinement, so NEVER on a shared/multi-tenant host.
  //   sysbox          — nested dockerd via the sysbox-runc runtime, unprivileged;
  //                     needs Sysbox installed on the host. The only mode
  //                     acceptable for multi-tenant/SaaS.
  // A nested daemon voids the egress/VPN guarantees, so docker_access workspaces
  // are forced to allow-all egress (no proxy, no VPN sidecar).
  DOCKER_ACCESS_MODE: z.enum(["off", "dind-privileged", "sysbox"]).default("off"),

  // Egress enforcement (feature 0005). When on, agent containers run on an
  // internal (no-direct-internet) docker network and reach the outside world
  // ONLY through a shared egress proxy that permits the model endpoint + the
  // profile/task egress allowlist; everything else is refused at the network
  // layer. Default ON (fail-closed: an agent won't start if the proxy service
  // isn't running). Opt out with EGRESS_ENFORCEMENT=0. install.sh pins 0 into
  // an upgraded install's .env that predates this default, so an upgrade never
  // silently cuts agents' internet; host-mode `make api` passes 0 too (no proxy).
  EGRESS_ENFORCEMENT: z.string().transform((v) => {
    const lower = v.trim().toLowerCase();
    return !["false", "0", "no", "off", ""].includes(lower);
  }).default("true"),
  // Extra hosts (comma-separated; each also allows its subdomains) every
  // enforced agent may reach, on top of the built-in allowlist and the agent's
  // own Network egress list. E.g. "docs.python.org,my-registry.internal.example".
  EGRESS_ALLOWED_HOSTS: z.string().default(""),
  // Built-in allowlist (model providers, package registries, git hosts — see
  // DEFAULT_EGRESS_ALLOWLIST in orchestrator/egress.ts). Set false for a strict
  // posture: model endpoint + EGRESS_ALLOWED_HOSTS + per-agent list only.
  EGRESS_BUILTIN_ALLOWLIST: z.string().transform((v) => {
    const lower = v.trim().toLowerCase();
    return !["false", "0", "no", "off"].includes(lower);
  }).default("true"),
  EGRESS_PROXY_IMAGE: z.string().default("vonzio-egress-proxy:latest"),
  // The internal docker network agents are placed on under enforcement.
  EGRESS_PROXY_NETWORK: z.string().default("vonzio-egress"),
  // HMAC secret the proxy uses to verify per-agent allowlist tokens. Falls back
  // to ENCRYPTION_KEY when unset so there's always a strong secret.
  EGRESS_PROXY_SECRET: z.string().optional(),

  // Plugins
  // Comma-separated list of plugin packages to load at boot, e.g.
  // "@vonzio/plugin-telegram,@vonzio/plugin-slack@^0.1". Loader strips
  // the @version-constraint suffix -- whatever the package resolver
  // installed at npm-install / image-build time is what runs. Empty /
  // unset = no plugins. See packages/core-server/src/plugins/loader.ts.
  VONZIO_PLUGINS: z.string().optional(),

  // Batch + pooled concurrency
  MAX_CONCURRENT_AGENTS: z.coerce.number().default(4),
  // Per-TURN watchdog (reset each goal-loop round), not a whole-loop cap. Only
  // meant to catch a genuinely hung turn (model never responds / tool deadlock)
  // so it can't hold a container + slot forever. 300s cut legitimate heavy
  // turns (deps + tests + build in one turn); 1800s only trips on a real hang.
  // 0 disables the watchdog entirely.
  TASK_TIMEOUT_SECONDS: z.coerce.number().default(1800),
  MAX_TURNS: z.coerce.number().default(200),

  // Per-agent knowledge documents (mounted at /knowledge). Stored base64 in
  // Postgres, so keep these sane for your DB. Per-file cap and per-profile
  // total cap, both in megabytes.
  MAX_DOCUMENT_MB: z.coerce.number().default(100),
  MAX_PROFILE_DOCUMENTS_MB: z.coerce.number().default(500),

  // Single shared cap (megabytes) for both workspace upload paths: the chat
  // composer's inline attachments (ride the WebSocket as base64) and the Files
  // panel's multipart upload. Published in /api/config so the client enforces
  // the same number and the WS maxPayload is sized from it. Raise via .env on a
  // host that needs to push large files into a workspace.
  MAX_UPLOAD_MB: z.coerce.number().default(100),

  // Pool (Mode B)
  POOL_MIN_SIZE: z.coerce.number().default(3),
  POOL_MAX_SIZE: z.coerce.number().default(10),
  POOL_IDLE_DRAIN_SECS: z.coerce.number().default(60),
  POOL_MAX_RECYCLES: z.coerce.number().default(50),
  POOL_HEALTH_CHECK_INTERVAL_SECS: z.coerce.number().default(30),

  // Session (Mode C)
  SESSION_IDLE_TTL_SECS: z.coerce.number().default(14400),
  // Pause (docker pause) a non-persistent chat session's container after this
  // much inactivity — well before the full teardown at SESSION_IDLE_TTL_SECS.
  // Frees CPU/scheduler for parked conversations while keeping resume instant
  // (unpause, no context replay). 0 disables pausing. Issue #333.
  SESSION_IDLE_PAUSE_SECS: z.coerce.number().default(900),
  // Keep a chat's agent process open this long after a message, so the next one
  // skips its start (seconds). Costs its memory meanwhile. 0 = off.
  LIVE_AGENT_IDLE_SECS: z.coerce.number().default(600),
  // Most agent processes kept open at once; the longest-idle one makes room.
  LIVE_AGENT_MAX: z.coerce.number().default(20),
  // Start a workspace when the user opens "New task", before the first message.
  // This many at once on the server (one per user). 0 = off.
  PREPARED_WORKSPACES_MAX: z.coerce.number().default(5),
  // Remove a prepared workspace that got no message after this long.
  PREPARED_WORKSPACE_TTL_SECS: z.coerce.number().default(300),
  // While preparing, let a self-hosted model (an OpenAI-type key with its own
  // URL) read the agent's instructions, so they are cached for the message.
  PROMPT_PREREAD: z.enum(["on", "off"]).default("on"),
  SESSION_MAX_LIFETIME_SECS: z.coerce.number().default(86400),
  MAX_SESSION_CONTAINERS: z.coerce.number().default(50),

  // Workstation persistent sessions
  WORKSTATION_IDLE_PAUSE_SECS: z.coerce.number().default(86400),
  WORKSTATION_MAX_PAUSED: z.coerce.number().default(10),
  WORKSTATION_VOLUME_TTL_DAYS: z.coerce.number().default(30),
  WORKSTATION_MAX_LIFETIME_SECS: z.coerce.number().default(604800),

  // Rate limiting
  RATE_LIMIT_CALLER_RPM: z.coerce.number().default(60),
  RATE_LIMIT_CALLER_BURST: z.coerce.number().default(10),
  RATE_LIMIT_PROFILE_CONCURRENCY: z.coerce.number().default(5),

  // Container resources
  CONTAINER_CPU_LIMIT_BATCH: z.coerce.number().default(1),
  CONTAINER_CPU_LIMIT_SESSION: z.coerce.number().positive().default(2),
  CONTAINER_MEMORY_LIMIT_BATCH: z
    .string()
    .regex(/^\d+[bkmg]$/i, "Must be a Docker memory value (e.g. 512m, 1g)")
    .default("1g"),
  CONTAINER_MEMORY_LIMIT_SESSION: z
    .string()
    .regex(/^\d+[bkmg]$/i, "Must be a Docker memory value (e.g. 512m, 1g)")
    // 4g default (feature 0041): a real project workspace routinely runs deps
    // install + a tsc build + tests + chromium, which blows past 2g together.
    // Docker --memory is a LIMIT not a reservation, so a light agent still only
    // uses what it needs. Per-profile override (memory_limit) + the per-user
    // total cap keep this from over-committing a busy host.
    .default("4g"),
  // Per-feature 0041: the ceiling a profile's `memory_limit` override may request,
  // and the total a single user's RUNNING workspaces may sum to. The override lets
  // a user raise their own workspace above the session default; the per-user total
  // stops one user pinning all host RAM. Both are Docker memory strings.
  CONTAINER_MEMORY_LIMIT_MAX: z
    .string()
    .regex(/^\d+[bkmg]$/i, "Must be a Docker memory value (e.g. 512m, 1g)")
    .default("16g"),
  CONTAINER_MEMORY_LIMIT_PER_USER_TOTAL: z
    .string()
    .regex(/^\d+[bkmg]$/i, "Must be a Docker memory value (e.g. 512m, 1g)")
    .default("32g"),
  // Memory ceiling for docker_access (nested DinD) session/batch containers
  // (feature 0001). A real compose dev stack (postgres + object store + web +
  // several services) plus the nested daemon's overhead dwarfs the 2g session
  // default, so it gets its own higher limit. Only applies when DOCKER_ACCESS_MODE
  // is on and the profile has docker_access.
  CONTAINER_MEMORY_LIMIT_DOCKER_ACCESS: z
    .string()
    .regex(/^\d+[bkmg]$/i, "Must be a Docker memory value (e.g. 512m, 1g)")
    .default("8g"),
  // Max processes/threads per container (fork-bomb / PID-exhaustion guard).
  // 0 disables the limit.
  CONTAINER_PIDS_LIMIT: z.coerce.number().int().min(0).default(512),
  // Higher PID ceiling for docker_access (nested DinD) containers (feature 0001):
  // a compose dev stack + inner dockerd + build steps run far more processes than
  // the 512 default allows. 0 disables the limit for those workspaces.
  CONTAINER_PIDS_LIMIT_DOCKER_ACCESS: z.coerce.number().int().min(0).default(4096),

  // WebSocket
  WS_MAX_CONNECTIONS_PER_CALLER: z.coerce.number().default(10),

  // Cross-subdomain cookie sharing for the Better Auth session cookie.
  // Set to `.example.com` to share between app.example.com and admin.example.com.
  // Unset = host-only cookie (default).
  COOKIE_DOMAIN: z.string().optional(),

  // Slack Integration (optional — enables "Connect Slack" button)
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),

  // Git OAuth (optional — enables "Connect with GitHub/GitLab/Bitbucket" buttons)
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITLAB_CLIENT_ID: z.string().optional(),
  GITLAB_CLIENT_SECRET: z.string().optional(),

  // GitHub App (optional — enables the "Install GitHub App" flow). Unlike the
  // OAuth App above, a GitHub App is installed per account/org with per-repo
  // selection and is approved by an org owner as part of the install — it
  // sidesteps "OAuth App access restrictions" entirely and mints short-lived,
  // least-privilege installation tokens. GITHUB_APP_SLUG is the app's URL slug
  // (github.com/apps/<slug>); GITHUB_APP_PRIVATE_KEY is the PEM (literal "\n"
  // escapes are normalized to newlines at load).
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  // The PEM private key. Prefer GITHUB_APP_PRIVATE_KEY_PATH for Docker: compose
  // `env_file` is line-based and mangles a multi-line PEM (and inlining one with
  // literal "\n" escapes is brittle), so mount the .pem as a file secret and
  // point this path at it — mirrors the Teller mTLS file-secret pattern.
  // GITHUB_APP_PRIVATE_KEY (inline) stays supported for host-mode / non-Docker.
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY_PATH: z.string().optional(),
  // The App's user-OAuth client id + secret. REQUIRED for the install flow:
  // they let the callback verify (via the user-OAuth `code` GitHub returns) that
  // the person actually owns the installation they sent us — otherwise an
  // enumerable installation_id could be bound to the wrong account. Enable
  // "Request user authorization (OAuth) during installation" on the App too.
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),

  // Auth OAuth providers (for login, separate from git integration)
  AUTH_GOOGLE_CLIENT_ID: z.string().optional(),
  AUTH_GOOGLE_CLIENT_SECRET: z.string().optional(),
  AUTH_GITHUB_CLIENT_ID: z.string().optional(),
  AUTH_GITHUB_CLIENT_SECRET: z.string().optional(),
  BITBUCKET_CLIENT_ID: z.string().optional(),
  BITBUCKET_CLIENT_SECRET: z.string().optional(),

  // Marketing site URL (for footer Privacy/Terms links from in-product pages)
  MARKETING_URL: z.string().optional(),

  // Cloudflare Turnstile (captcha)
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),

  // Internal server URL (for MCP callbacks from agent containers)
  INTERNAL_SERVER_URL: z.string().optional(),

  // CORS
  CORS_ORIGIN: z.string().default("*"),

  // Metrics
  PROMETHEUS_ENABLED: z
    .string()
    .transform((v) => v === "true")
    .default("false"),
  METRICS_FLUSH_INTERVAL_SECS: z.coerce.number().default(60),
  METRICS_RETENTION_DAYS: z.coerce.number().default(7),
  OLLAMA_ENABLED: z.string().transform((v) => v === "true").default("false"),
  // Shows the Settings › Embed tab (chat widget + direct chat link). The
  // widget routes stay mounted either way; this only gates the dashboard UI.
  EMBED_ENABLED: z.string().transform((v) => v === "true").default("false"),

  // Teller config moved to the external @vonzio/plugin-teller plugin (its own
  // TELLER_* env schema + mtls_secrets policy entry). Core no longer reads it.
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const errors = result.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid configuration:\n${errors}`);
  }
  return result.data;
}
