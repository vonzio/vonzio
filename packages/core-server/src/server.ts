import { cpus } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { LOG_REDACT_PATHS, redactUrls } from "./auth/log-redaction.js";
import { join, dirname, resolve } from "node:path";
import { serveDashboardIndex, previewSources } from "./dashboard-csp.js";
import { assertDashboardParity } from "./plugins/parity-check.js";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { swaggerOptions, swaggerUiOptions, registerSchemas, registerOpenApiJsonRoute, ajvOptions } from "./openapi/index.js";
import { sql, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import pg from "pg";
import type { Config } from "./config.js";
import type { DrizzleDB } from "./db/index.js";
import { schema } from "./db/index.js";
import type { ContainerManager } from "@vonzio/shared";
import { createAuth, mountBetterAuth, type ExtraAuthHooks } from "./auth/better-auth.js";
import { fromNodeHeaders } from "better-auth/node";
import { userAuthHook, adminOnlyHook } from "./auth/user-auth.js";
import { buildDefaultCoreDeps } from "./lib/build-core-deps.js";
import { runWithOrgId } from "./lib/active-org.js";
import { InMemoryTaskQueue } from "./queue/in-memory.js";
import { SlidingWindowRateLimiter } from "./rate-limit/sliding-window.js";
import { ConcurrencyLimiter } from "./rate-limit/concurrency-limiter.js";
import { ContainerPool } from "./container/pool.js";
import { DeviceService, DrizzleDeviceCodeStore } from "./services/device-service.js";
import { createApiToken } from "./services/api-token-service.js";
import { devicePublicRoutes, deviceApproveRoutes } from "./routes/device.js";
import { CONTAINER_MODE_LABEL, ContainerMode } from "./container/docker-manager.js";
import { SessionRegistry } from "./container/session-registry.js";
import { WorkspaceProvisioner } from "./container/workspace.js";
import { Orchestrator } from "./orchestrator/orchestrator.js";
import { fallbackModel } from "./services/byok-connection.js";
import { ConnectionService } from "./services/connection-service.js";
import { connectionRoutes } from "./routes/connections.js";
import { egressBaseline, parseHostList, DEFAULT_EGRESS_ALLOWLIST } from "./orchestrator/egress.js";
import { MetricsCollector } from "./metrics/collector.js";
import { TaskService } from "./services/task-service.js";
import { WorkspaceService } from "./services/workspace-service.js";
import { ProfileService } from "./services/profile-service.js";
import { ApiKeyService } from "./services/api-key-service.js";
import { ModelListService } from "./services/model-list-service.js";
import { ToolFileService } from "./services/tool-file-service.js";
import { SkillService } from "./services/skill-service.js";
import { FsSkillStorage } from "./services/skill-storage.js";
import { DocumentService } from "./services/document-service.js";
import { SubagentService } from "./services/subagent-service.js";
import { GitProviderService } from "./services/git-provider-service.js";
import { GithubAppService } from "./services/github-app-service.js";
import { ConnectionManager } from "./ws/connection.js";
import { setupWsHandler } from "./ws/handler.js";
import { createPreviewAuthChecker } from "./auth/preview-auth.js";
import { ImageRewriterService } from "./services/image-rewriter-service.js";
import { taskRoutes } from "./routes/tasks.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { workspaceFilesRoutes } from "./routes/workspace-files.js";
import { workspaceTerminalRoutes } from "./routes/workspace-terminal.js";
import { profileRoutes } from "./routes/profiles.js";
import { userResourceRoutes } from "./routes/user-resources.js";
import { poolRoutes } from "./routes/pool.js";
import { adminRoutes } from "./routes/admin.js";
import { previewRoutes, setupHostnamePreviewProxy, setupPreviewWebSocketProxy } from "./routes/preview.js";
import { previewRefererRedirect } from "./routes/preview-rewrite.js";
import { gitOAuthRoutes, gitOAuthCallbackRoute } from "./routes/git-oauth.js";
// telegramSetupRoutes + resyncTelegramBotCommands now live in
// @vonzio/plugin-telegram. The plugin's init() registers the same
import { integrationRoutes } from "./routes/integrations.js";
import { IntegrationService } from "./services/integration-service.js";
import { MemoryService } from "./services/memory-service.js";
import { TelegramService } from "./services/telegram-service.js";
import { SecretVaultService } from "./services/secret-vault-service.js";
import { PlaybookService } from "./services/playbook-service.js";
import { PlaybookScheduler } from "./services/playbook-scheduler.js";
import { PreparedWorkspaces } from "./orchestrator/prepared-workspaces.js";
import { ChainRunner } from "./orchestrator/chain-runner.js";
import { playbookRoutes, playbookWebhookRoute } from "./routes/playbooks.js";
import { NotificationService } from "./services/notification-service.js";
import { createAskUserFallback } from "./orchestrator/ask-user-fallback.js";
import { createEventTracker, ROUTE_EVENTS, getUserIdFromRequest } from "./services/event-service.js";
import { eventTrackerPlugin } from "./lib/event-tracker/index.js";
import { eventRoutes, adminEventRoutes } from "./routes/events.js";
import { EventLog } from "./events/event-log.js";
import { memoryRoutes } from "./routes/memories.js";
import { memoryMcpPlugin } from "./mcp/memory-mcp.js";
import { notifyMcpPlugin } from "./mcp/notify-mcp.js";
import { mailMcpPlugin } from "./mcp/mail-mcp.js";
import { calendarMcpPlugin } from "./mcp/calendar-mcp.js";
import { platformMcpPlugin } from "./mcp/platform-mcp.js";
import { localFsMcpPlugin } from "./mcp/local-fs-mcp.js";
import { ErrorCodes, errorResponse } from "./errors.js";
import { NotificationBusImpl } from "./plugins/notification-bus.js";
import { McpRegistryImpl } from "./plugins/mcp-registry.js";
import { SchedulerImpl } from "./plugins/scheduler.js";
import { loadPluginsFromEnv, teardownPlugins, type LoadedPlugin } from "./plugins/loader.js";
import { SessionPresenceRegistry } from "./lib/session-presence.js";

export interface ServerDeps {
  config: Config;
  db: DrizzleDB;
  pool: pg.Pool;
  /**
   * DB handle (db + close + pool together). buildServer needs `handle`
   * to pass to the plugin loader's migration runner; everything else
   * uses `db` directly. Same db inside both -- handle is just the
   * wrapper.
   */
  handle: import("./db/index.js").DB;
  containerManager: ContainerManager;
}

export async function buildServer(deps: ServerDeps) {
  const { config, db, handle, pool: pgPool, containerManager } = deps;

  const server = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Backstop: never let cookies, auth headers or set-cookie values
      // reach the log stream even if a handler logs a request object.
      redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" },
      // Tokens also travel in URLs, which every request line contains.
      hooks: { streamWrite: redactUrls },
    },
    // Accept OpenAPI annotation keywords (example, examples, etc.)
    // in route schemas. See ajvOptions for rationale. Sharing the
    // constant keeps the boot smoke test in sync with reality.
    ajv: ajvOptions,
  });

  // CORS
  const origin = config.CORS_ORIGIN === "*"
    ? true
    : config.CORS_ORIGIN.split(",").map((o) => o.trim());
  await server.register(cors, { origin, credentials: true });

  // OpenAPI spec + Swagger UI. Registered before routes so each handler's
  // `schema:` block gets captured. Interactive UI at /v1/docs. Raw spec at
  // /v1/openapi.json (alias) and /v1/docs/json (auto-mounted by
  // swagger-ui). YAML variant at /v1/docs/yaml. No auth — the docs page
  // reveals the route shapes, not user data, and codegen tools need to
  // fetch the spec without a token.
  //
  // Component schemas are registered via `server.addSchema()` (not via
  // `swaggerOptions.openapi.components.schemas`) so route `$ref`s resolve
  // both for the generated spec AND for Fastify's runtime route
  // validator. Boot smoke test in `openapi/openapi.test.ts` guards this.
  await server.register(swagger, swaggerOptions);
  await server.register(swaggerUi, swaggerUiOptions);
  registerSchemas(server);
  registerOpenApiJsonRoute(server);

  // (The /v1/session/hint endpoint is registered later, after `auth` is
  // created, so we can fall back to a real Better Auth session check
  // when the cross-site mirror cookie isn't present.)

  // Core infrastructure
  const queue = new InMemoryTaskQueue();
  const callerRateLimiter = new SlidingWindowRateLimiter(60_000, config.RATE_LIMIT_CALLER_RPM);
  const concurrencyLimiter = new ConcurrencyLimiter(config.RATE_LIMIT_PROFILE_CONCURRENCY);
  const metrics = new MetricsCollector(db, { retentionDays: config.METRICS_RETENTION_DAYS });
  const workspace = new WorkspaceProvisioner();
  const connectionManager = new ConnectionManager({ maxPerCaller: config.WS_MAX_CONNECTIONS_PER_CALLER });
  const eventLog = new EventLog(config.EVENT_LOG_DIR);

  const egressAllowBaseline = egressBaseline({
    builtin: config.EGRESS_BUILTIN_ALLOWLIST,
    extra: parseHostList(config.EGRESS_ALLOWED_HOSTS),
  });

  const containerPool = new ContainerPool(
    containerManager,
    {
      // Pre-warmed pool containers are profile-agnostic, so under egress
      // enforcement the orchestrator never claims them (pooled tasks fall back
      // to a dedicated proxied container). Don't keep idle ones warm for nothing.
      minSize: config.EGRESS_ENFORCEMENT ? 0 : config.POOL_MIN_SIZE,
      maxSize: config.POOL_MAX_SIZE,
      idleDrainSecs: config.POOL_IDLE_DRAIN_SECS,
      maxRecycles: config.POOL_MAX_RECYCLES,
      healthCheckIntervalSecs: config.POOL_HEALTH_CHECK_INTERVAL_SECS,
      cleanupCmd: ["sh", "/app/cleanup.sh"],
    },
    () => ({
      // FILE_SERVER_PORT so pre-warmed containers bind the file server on the
      // configured port too (the profile env isn't applied to pooled containers).
      env: { ANTHROPIC_API_KEY: "__pool_placeholder__", FILE_SERVER_PORT: String(config.FILE_SERVER_PORT) },
      labels: { [CONTAINER_MODE_LABEL]: ContainerMode.Pooled },
      cpus: config.CONTAINER_CPU_LIMIT_BATCH,
      memory: config.CONTAINER_MEMORY_LIMIT_BATCH,
    }),
  );

  const sessionRegistry = new SessionRegistry(
    {
      idleTtlSecs: config.SESSION_IDLE_TTL_SECS,
      sessionIdlePauseSecs: config.SESSION_IDLE_PAUSE_SECS,
      maxLifetimeSecs: config.SESSION_MAX_LIFETIME_SECS,
      workstationIdlePauseSecs: config.WORKSTATION_IDLE_PAUSE_SECS,
      workstationMaxLifetimeSecs: config.WORKSTATION_MAX_LIFETIME_SECS,
      maxPaused: config.WORKSTATION_MAX_PAUSED,
      volumeTtlDays: config.WORKSTATION_VOLUME_TTL_DAYS,
    },
    {
      onIdleExpiry: async (sessionId, containerId) => {
        try {
          await containerManager.removeContainer(containerId, true);
        } catch { /* container may be gone */ }
        server.log.info({ sessionId, containerId }, "Session container destroyed on idle TTL");
      },
      onIdlePause: async (sessionId, containerId) => {
        // Rethrow on failure: pauseSession() only flips status to "paused"
        // when this callback succeeds. Swallowing the error here left the
        // session marked paused with a still-running container, and the next
        // turn's unpause then failed against a container that was never
        // paused.
        try {
          orchestrator.closeLiveAgent(containerId);
          await containerManager.pauseContainer(containerId);
        } catch (err) {
          server.log.error({ sessionId, containerId, err }, "Failed to pause container");
          throw err;
        }
      },
      onExpired: async (sessionId) => {
        server.log.info({ sessionId }, "Session expired (24h)");
      },
      isFrozen: async (containerId) => await containerManager.isContainerFrozen?.(containerId) ?? false,
    },
    db,
    server.log,
  );

  // Connected WS sessions should never go idle
  sessionRegistry.getConnectedSessionIds = () => connectionManager.connectedSessionIds;
  sessionRegistry.showsMath = (sessionId) => connectionManager.showsMath(sessionId);

  const apiKeyService = new ApiKeyService(db, config.ENCRYPTION_KEY);
  const profileService = new ProfileService(db, config.ENCRYPTION_KEY, apiKeyService, config.CONTAINER_MEMORY_LIMIT_MAX);
  // Shared model-list cache + provider fetcher used by the dashboard
  // ModelPicker route AND the Telegram /model + Slack `@vonzio model`
  // bot commands. One cache so the bot pickers don't repeatedly hit
  // upstream providers on each open.
  const modelListService = new ModelListService(profileService, apiKeyService);
  // Drop a key's cached model list when its credential or base_url changes,
  // so editing an OpenAI endpoint doesn't serve the old provider's models.
  apiKeyService.setKeyChangeListener((id) => modelListService.invalidate(id));
  // A provider-appropriate default model for a key (lib/default-model.ts).
  // ProfileService uses it to auto-pick a model when an agent is created or
  // attached without one, and the orchestrator to fill a missing model at
  // turn time (wired here to avoid a construction cycle: modelListService
  // depends on profileService).
  const defaultModelForKey = async (apiKeyId: string): Promise<string | null> => {
    const key = await apiKeyService.get(apiKeyId);
    if (!key) return null;
    const listed = await modelListService.listForApiKey(apiKeyId).catch(() => null);
    return listed?.ok ? listed.defaultModel : fallbackModel(key);
  };
  profileService.setDefaultModelResolver(defaultModelForKey);
  const toolFileService = new ToolFileService(db, config.TOOLS_DIR);
  const skillService = new SkillService(db, config.SKILLS_DIR, new FsSkillStorage(config.SKILLS_DATA_DIR));
  const subagentService = new SubagentService(db);
  const documentService = new DocumentService(
    db,
    config.MAX_DOCUMENT_MB * 1024 * 1024,
    config.MAX_PROFILE_DOCUMENTS_MB * 1024 * 1024,
  );
  // Resolve the GitHub App private key: a mounted file (preferred for Docker —
  // compose env_file can't carry a multi-line PEM) wins over the inline env var.
  let githubAppPrivateKey = config.GITHUB_APP_PRIVATE_KEY;
  if (config.GITHUB_APP_PRIVATE_KEY_PATH) {
    if (existsSync(config.GITHUB_APP_PRIVATE_KEY_PATH)) {
      githubAppPrivateKey = readFileSync(config.GITHUB_APP_PRIVATE_KEY_PATH, "utf8");
    } else {
      console.warn(
        `[github-app] GITHUB_APP_PRIVATE_KEY_PATH set but file not found: ${config.GITHUB_APP_PRIVATE_KEY_PATH} — GitHub App install disabled`,
      );
    }
  }
  const githubAppService = new GithubAppService({
    appId: config.GITHUB_APP_ID,
    privateKey: githubAppPrivateKey,
    slug: config.GITHUB_APP_SLUG,
    clientId: config.GITHUB_APP_CLIENT_ID,
    clientSecret: config.GITHUB_APP_CLIENT_SECRET,
  });
  // GitProviderService mints GitHub App installation tokens via githubAppService
  // in getWithSecret (github_app rows have no stored token).
  const gitProviderService = new GitProviderService(db, config.ENCRYPTION_KEY, githubAppService);
  const integrationService = new IntegrationService(db, config.ENCRYPTION_KEY);
  // Plugin runtime infrastructure. Created here so NotificationService
  // can take a reference (it dispatches outbound notifications via
  // `notificationBus.dispatch(...)` for any kind a plugin has claimed).
  // The actual plugin load happens further down, after the rest of the
  // server is wired -- plugin routes register AFTER core's so the
  // routing table reads core > plugins.
  const notificationBus = new NotificationBusImpl();
  const mcpRegistry = new McpRegistryImpl();
  const scheduler = new SchedulerImpl();
  // loadedPlugins is filled in inside the onReady hook below. The
  // onClose hook (way below) reads it; both hooks close over this
  // shared binding.
  let loadedPlugins: LoadedPlugin[] = [];
  const memoryService = new MemoryService(db);
  const secretVaultService = new SecretVaultService(db, config.ENCRYPTION_KEY);
  // Device-authorization flow (RFC 8628) for the CLI. Mints a normal api_token
  // on approval so the issued token works as a bearer on /v1 + the WS.
  const deviceService = new DeviceService(
    new DrizzleDeviceCodeStore(db),
    (userId, name) => createApiToken(db, { name, userId }),
    { baseUrl: config.BETTER_AUTH_URL },
  );
  // TelegramService kept in core only as a vestigial NotificationService
  // dep -- never called there. Will be removed when notification-service.ts
  // drops its now-unused telegramService field.
  const telegramService = new TelegramService();

  containerPool.setSessionRegistry(sessionRegistry, (containerId) => {
    server.log.info({ containerId }, "Orphan container removed");
  });

  // Eight-seam registry for cross-cutting deps (token validation, profile
  // resolution, integration credentials, secret vault, quotas, usage,
  // entitlements, vpn tunnels). OSS default impls; cp-server (when
  // mounted) swaps in plan-aware ones. Built here (before the orchestrator)
  // so the orchestrator's runtime reads see cp-server's mutations as soon
  // as cp-server mounts later in this function.
  const coreDeps = buildDefaultCoreDeps({
    db,
    profileService,
    secretVaultService,
    integrationService,
    registrationEnabled: config.REGISTRATION_ENABLED,
  });

  // Chat-surface presence registry: orchestrator + ask-user fallback +
  // workspace-service all walk this instead of reading chat-plugin
  // tables directly. Telegram + slack both register their providers
  // during their respective plugin loads (3D.1a, 3E.1).
  const sessionPresence = new SessionPresenceRegistry();

  const orchestrator = new Orchestrator({
    queue,
    defaultModelForKey,
    containerManager,
    pool: containerPool,
    sessionRegistry,
    workspace,
    concurrencyLimiter,
    profileService,
    toolFileService,
    skillService,
    subagentService,
    documentService,
    gitProviderService,
    memoryService,
    secretVaultService,
    integrationService,
    mcpRegistry,
    sessionPresence,
    eventLog,
    vpnTunnelProvider: () => coreDeps.vpnTunnelProvider,
    // Late-bind: cp-server's registerCpServer mutates
    // coreDeps.resolveOrgIdForTask AFTER the orchestrator is built.
    // Read at call time, mirror of vpnTunnelProvider's getter.
    resolveOrgIdForTask: (taskId) =>
      coreDeps.resolveOrgIdForTask
        ? coreDeps.resolveOrgIdForTask(taskId)
        : Promise.resolve(null),
    db,
    log: server.log,
    config: {
      taskTimeoutSeconds: config.TASK_TIMEOUT_SECONDS,
      liveAgents: { idleMs: config.LIVE_AGENT_IDLE_SECS * 1000, max: config.LIVE_AGENT_MAX },
      promptPreread: config.PROMPT_PREREAD === "on",
      maxTurns: config.MAX_TURNS,
      agentImage: config.AGENT_IMAGE,
      containerCpuBatch: config.CONTAINER_CPU_LIMIT_BATCH,
      // Docker refuses a limit above what the machine has.
      containerCpuSession: Math.min(config.CONTAINER_CPU_LIMIT_SESSION, cpus().length || 1),
      containerMemoryBatch: config.CONTAINER_MEMORY_LIMIT_BATCH,
      containerMemorySession: config.CONTAINER_MEMORY_LIMIT_SESSION,
      containerMemoryDockerAccess: config.CONTAINER_MEMORY_LIMIT_DOCKER_ACCESS,
      containerMemoryPerUserTotal: config.CONTAINER_MEMORY_LIMIT_PER_USER_TOTAL,
      containerPidsLimitDockerAccess: config.CONTAINER_PIDS_LIMIT_DOCKER_ACCESS,
      dockerAccessMode: config.DOCKER_ACCESS_MODE,
      fileServerPort: config.FILE_SERVER_PORT,
      previewUrlTemplate: config.PREVIEW_URL_TEMPLATE,
      internalServerUrl: config.INTERNAL_SERVER_URL,
      localToolsServerUrl: config.INTERNAL_SERVER_URL || config.LOCAL_TOOLS_SERVER_URL,
      encryptionKey: config.ENCRYPTION_KEY,
      egressEnforcement: config.EGRESS_ENFORCEMENT,
      egressProxyNetwork: config.EGRESS_PROXY_NETWORK,
      egressProxySecret: config.EGRESS_PROXY_SECRET ?? config.ENCRYPTION_KEY,
      egressBaseline: egressAllowBaseline,
    },
  });

  const preparedWorkspaces = new PreparedWorkspaces(
    sessionRegistry,
    orchestrator,
    { max: config.DOCKER_ENABLED ? config.PREPARED_WORKSPACES_MAX : 0, ttlMs: config.PREPARED_WORKSPACE_TTL_SECS * 1000 },
    server.log,
  );
  orchestrator.reclaimPrepared = (userId) => preparedWorkspaces.reclaim(userId);

  // Idle-pause exemptions (issue #333): never pause playbook sessions — a
  // chain sitting in its chain_delay_ms gap has no WS connection and no
  // active task, so it looks idle by wall-clock — nor any session whose task
  // is currently dispatching (covers the goal loop's rounds).
  sessionRegistry.isSessionPausable = (sessionId) =>
    !sessionId.startsWith("pb-") && !orchestrator.hasActiveSessionTask(sessionId);

  // Services
  const taskService = new TaskService(db, queue, orchestrator, profileService);
  const workspaceService = new WorkspaceService(db, sessionRegistry, containerManager, sessionPresence, {
    stopSession: (sessionId) => orchestrator.stopDeletedSession(sessionId),
    eventLog,
  });
  const playbookService = new PlaybookService(db, integrationService);
  const notificationService = new NotificationService({
    telegramService,
    integrationService,
    notificationBus,
    db,
    dashboardUrl: config.BETTER_AUTH_URL,
    log: server.log,
  });
  // Cross-surface fallback for AskUserQuestion: when the agent asks
  // and no in-band surface (dashboard WS / Telegram chat / Slack thread)
  // can deliver, push a notification through the user's account-level
  // channels with a link back to the dashboard.
  const askUserFallback = createAskUserFallback({
    sessionRegistry,
    notificationService,
    sessionPresence,
    dashboardUrl: config.BETTER_AUTH_URL,
    log: server.log,
  });
  orchestrator.on("task:ask_user", (taskId: string, sessionId: string | undefined, input: unknown) => {
    // Fire-and-forget; the fallback never throws and we don't want to
    // block the in-band relays (WS, Telegram, Slack) waiting on it.
    void askUserFallback(taskId, sessionId, input);
  });
  const chainRunner = new ChainRunner({
    playbookService,
    orchestrator,
    db,
    submitTask: (input) => taskService.submit(input, [input.profile_id!]),
    notificationService,
    log: server.log,
    // SaaS seams — wrapped so a cp-server that mutates coreDeps AFTER this
    // construction still resolves at call time (same pattern as recordTaskOrg
    // wiring in the task routes below).
    recordTaskOrg: (taskId, orgId) =>
      coreDeps.recordTaskOrg ? coreDeps.recordTaskOrg(taskId, orgId) : Promise.resolve(),
    resolveOrgIdForUser: (userId) =>
      coreDeps.resolveOrgIdForUser ? coreDeps.resolveOrgIdForUser(userId) : Promise.resolve(null),
  });
  const playbookScheduler = new PlaybookScheduler(playbookService, chainRunner, server.log);

  // Health endpoint (no auth)
  server.get("/health", async () => {
    return {
      status: "ok",
      version: process.env.VONZIO_VERSION ?? "dev",
      pool: {
        idle: containerPool.idleCount,
        busy: containerPool.busyCount,
        total: containerPool.totalCount,
      },
      sessions: sessionRegistry.activeCount,
      connections: connectionManager.count,
    };
  });

  // Public config (no auth). `setupNeeded` is true when REGISTRATION_ENABLED
  // is off (OSS single-user mode) AND no users exist yet — the dashboard
  // uses this to route a fresh OSS instance to its first-run setup wizard
  // instead of the login screen.
  server.get("/api/config", async () => {
    let setupNeeded = false;
    if (!config.REGISTRATION_ENABLED) {
      const countRow = (await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM "user"`)).rows[0] as { cnt: number } | undefined;
      setupNeeded = (countRow?.cnt ?? 0) === 0;
    }
    return {
      version: process.env.VONZIO_VERSION ?? "dev",
      registrationEnabled: config.REGISTRATION_ENABLED,
      setupNeeded,
      // True iff an outbound email channel (Resend) is configured. The
      // dashboard uses this to hide "Forgot password" — without email
      // there is no path for a reset link to reach the user, so showing
      // the link only leads to a confusing dead end.
      emailEnabled: !!config.RESEND_API_KEY,
      authProviders: {
        google: !!config.AUTH_GOOGLE_CLIENT_ID,
        github: !!config.AUTH_GITHUB_CLIENT_ID,
      },
      turnstileSiteKey: config.TURNSTILE_SITE_KEY ?? null,
      marketingUrl: config.MARKETING_URL ?? null,
      // Canonical customer-dashboard URL. Same value as BETTER_AUTH_URL;
      // sibling SPAs (e.g. admin-dashboard in SaaS) read this to redirect
      // users to /login on the right host instead of guessing from
      // window.location.
      appUrl: config.BETTER_AUTH_URL,
      previewUrlTemplate: config.PREVIEW_URL_TEMPLATE,
      fileServerPort: config.FILE_SERVER_PORT,
      // Feature 0041: default + max workspace memory, for the agent-editor field.
      memoryLimitDefault: config.CONTAINER_MEMORY_LIMIT_SESSION,
      memoryLimitMax: config.CONTAINER_MEMORY_LIMIT_MAX,
      maxTurns: config.MAX_TURNS,
      ollamaEnabled: config.OLLAMA_ENABLED,
      maxDocumentMb: config.MAX_DOCUMENT_MB,
      // Shared cap for chat attachments + Files-panel uploads. The client
      // enforces this before sending so an oversized file fails fast with a
      // clear message instead of blowing past the WS frame limit (infinite
      // resubmit loop) or the multipart limit (silent drop).
      maxUploadMb: config.MAX_UPLOAD_MB,
      // Whether agent egress allowlists are enforced at the network layer
      // (feature 0005). Drives the Network panel banner: "enforced" vs the
      // advisory note when off.
      egressEnforcement: config.EGRESS_ENFORCEMENT,
      // Hosts every agent may reach under enforcement (shown in the Network
      // panel so the per-agent list isn't mistaken for the whole allowlist).
      // This route is public (pre-login), so only the built-in list is named;
      // the operator's EGRESS_ALLOWED_HOSTS (possibly internal hostnames) is
      // reported as a count.
      egressBaseline: config.EGRESS_ENFORCEMENT && config.EGRESS_BUILTIN_ALLOWLIST ? [...DEFAULT_EGRESS_ALLOWLIST] : [],
      egressExtraHostCount: config.EGRESS_ENFORCEMENT
        ? egressAllowBaseline.length - (config.EGRESS_BUILTIN_ALLOWLIST ? egressBaseline({ builtin: true }).length : 0)
        : 0,
    };
  });

  // Event tracker (beta observability)
  const eventTracker = createEventTracker(db, server.log);

  // Load the proprietary control plane (cp-server) module up front, if
  // installed, so we can ask it for its Better Auth plugin contributions
  // BEFORE constructing the auth instance. Better Auth bakes plugins in
  // at construction time and exposes no add-after API, so plugin
  // injection has to happen before createAuth. The mount itself still
  // runs later (after profile/orchestrator setup).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let cpServerModule: any = null;
  try {
    // Dynamic specifier so tsc doesn't try to resolve @vonzio/cp-server
    // at compile time — OSS distributions don't ship it.
    const cpServerSpec = "@vonzio/cp-server";
    cpServerModule = await import(/* @vite-ignore */ cpServerSpec);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    const msg = (err as Error)?.message ?? "";
    const isCpMissing = code === "ERR_MODULE_NOT_FOUND" && msg.includes("@vonzio/cp-server");
    if (!isCpMissing) throw err;
    // OSS — left null; admin-plugin contributions empty, mount skipped below.
  }

  // Better Auth (tracker wired for signup/login events). Plugins from
  // cp-server (e.g. better-auth's admin plugin for user management)
  // are merged in here; OSS leaves the array empty.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const extraAuthPlugins: any[] = cpServerModule?.getAuthPlugins?.() ?? [];
  // Extra databaseHooks contributions from cp-server (e.g. personal-org
  // auto-create on signup). Optional-chained so OSS-only deployments and
  // older cp-server builds without this export keep working unchanged —
  // createAuth then sees the default empty object.
  // `await` defends against an accidentally-async getAuthHooks: on a Promise
  // it unwraps; on a sync return it's a no-op. Without this, a Promise would
  // satisfy `?? {}` (truthy) and then userCreateAfter would be undefined.
  const extraAuthHooks: ExtraAuthHooks = (await cpServerModule?.getAuthHooks?.({ db })) ?? {};
  const auth = createAuth(config, pgPool, db, eventTracker, extraAuthPlugins, extraAuthHooks);

  // First-run OSS setup wizard. Creates the lone admin on a fresh
  // single-user instance, then disables itself (the no-users precondition
  // can never become true again). Idempotent: 409 once a user exists.
  server.post<{
    Body: { email: string; password: string; name: string };
  }>("/api/setup", async (request, reply) => {
    if (config.REGISTRATION_ENABLED) {
      return reply.code(403).send({ error: "Setup wizard is OSS-only — use /api/auth/sign-up" });
    }
    const { email, password, name } = request.body ?? ({} as { email?: string; password?: string; name?: string });
    if (!email || !password || !name) {
      return reply.code(400).send({ error: "email, password, and name are required" });
    }
    if (password.length < 8) {
      return reply.code(400).send({ error: "Password must be at least 8 characters" });
    }
    const countRow = (await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM "user"`)).rows[0] as { cnt: number } | undefined;
    if ((countRow?.cnt ?? 0) > 0) {
      return reply.code(409).send({ error: "Setup already completed — a user exists" });
    }
    try {
      // Direct user+account insert. We can't use auth.api.signUpEmail
      // (gated by disableSignUp=!REGISTRATION_ENABLED, which is exactly
      // the OSS configuration) or auth.api.createUser from the admin
      // plugin (requires an admin session — none exists yet, that's
      // the point of setup). hashPassword is Better Auth's own helper
      // so the user can sign in normally afterward.
      const { hashPassword } = await import("better-auth/crypto");
      const hashed = await hashPassword(password);
      const userId = nanoid(24);
      const accountId = nanoid(24);
      const now = new Date();
      await db.execute(sql`
        INSERT INTO "user" (id, name, email, "emailVerified", role, feature_flags, "createdAt", "updatedAt")
        VALUES (${userId}, ${name}, ${email}, true, 'admin', '', ${now}, ${now})
      `);
      await db.execute(sql`
        INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
        VALUES (${accountId}, ${userId}, 'credential', ${userId}, ${hashed}, ${now}, ${now})
      `);
      return { status: "ok", email };
    } catch (err) {
      request.log.error({ err }, "setup wizard failed");
      return reply.code(500).send({ error: err instanceof Error ? err.message : "Failed to create account" });
    }
  });

  const authHook = userAuthHook(auth, coreDeps.tokenValidator);
  // Shared preview-auth checker used by chat-surface relays (WS/Telegram/Slack)
  // to mint short-lived _pvt tokens for agent-generated image URLs. Same secret
  // as the preview routes' internal checker — tokens are interchangeable.
  const previewAuthChecker = createPreviewAuthChecker(auth, sessionRegistry, config.BETTER_AUTH_SECRET, config.ENCRYPTION_KEY);
  // Session-aware wrapper around the rewriter with container-name caching.
  // One instance, three consumers (WS handler, Telegram relay, Slack relay).
  const imageRewriterService = new ImageRewriterService({
    sessionRegistry, containerManager, previewAuthChecker,
    previewUrlTemplate: config.PREVIEW_URL_TEMPLATE,
  });

  // Hostname-based preview proxy — must be registered before any routes
  // so it intercepts *.vonzio.localhost before the SPA fallback
  if (config.PREVIEW_MODE === "hostname" && config.PREVIEW_DOMAIN) {
    setupHostnamePreviewProxy(server, containerManager, config.PREVIEW_DOMAIN, auth, sessionRegistry, config.BETTER_AUTH_URL, config.BETTER_AUTH_SECRET, config.ENCRYPTION_KEY);
  }

  // Mount Better Auth routes (before auth-guarded routes, after CORS)
  mountBetterAuth(server, auth);

  // Session enrichment: returns the current user plus entitlements computed
  // by coreDeps.entitlementsProvider. The dashboard fetches this once on
  // boot and provides the result through EntitlementsProvider context so
  // routes/nav/settings can self-gate. 401 when no session.
  server.get("/api/me", async (request, reply) => {
    try {
      const headers = fromNodeHeaders(request.headers);
      const session = await auth.api.getSession({ headers });
      if (!session?.user) return reply.code(401).send({ error: "unauthorized" });
      // Better Auth surfaces additionalFields under their schema-registered
      // key (snake_case `feature_flags` per auth/better-auth.ts), but some
      // serialization paths camelCase it. Read both like the dashboard
      // does in App.tsx.
      const u = session.user as Record<string, unknown> & {
        id: string;
        email: string;
        name?: string | null;
        role?: string | null;
      };
      const featureFlags = (u.feature_flags ?? u.featureFlags ?? undefined) as string | undefined;
      const entitlements = await coreDeps.entitlementsProvider.compute({
        id: u.id,
        email: u.email,
        role: u.role ?? undefined,
        featureFlags,
      });
      return {
        user: { id: u.id, email: u.email, name: u.name ?? null, role: u.role ?? null },
        entitlements,
      };
    } catch (err) {
      server.log.error({ err }, "/api/me failed");
      return reply.code(500).send({ error: "internal" });
    }
  });

  // Cross-site session indicator for the marketing site. The marketing
  // surface (vonzio.com) can't read Better Auth's HttpOnly+SameSite=Lax
  // session cookie via document.cookie, so this endpoint surfaces a
  // boolean the landing page can fetch with credentials:include to swap
  // "Sign in" for "Open the app".
  //
  // Two signal sources, checked in order:
  //   1. `vonzio_authed=1` mirror cookie — set by mountBetterAuth() at
  //      login. SameSite=None + Secure so it survives the cross-site fetch.
  //   2. Real Better Auth session — only present on same-origin requests
  //      (SameSite=Lax). Covers users whose mirror cookie expired or
  //      predates the mirror feature shipping.
  //
  // No auth on purpose — leaks no user data, only the existence of a
  // session. `Cache-Control: no-store` keeps the answer accurate after
  // sign-in / sign-out.
  server.get("/v1/session/hint", { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");

    const cookieHeader = request.headers.cookie ?? "";
    for (const part of cookieHeader.split(/;\s*/)) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() === "vonzio_authed" && part.slice(eq + 1).trim() === "1") {
        return { authed: true };
      }
    }

    try {
      const headers = fromNodeHeaders(request.headers);
      const session = await auth.api.getSession({ headers });
      if (session?.user) return { authed: true };
    } catch {
      // Better Auth threw — treat as not authed and fall through.
    }

    return { authed: false };
  });

  // WebSocket support (must be registered before WS routes)
  // Size the WS frame limit from the shared upload cap. A chat turn carries
  // attachments inline as base64 (~1.34x) plus the JSON envelope; 4x the cap
  // gives headroom (incl. a couple of files) so a within-cap attachment never
  // trips ws's maxPayload — the failure mode that left the turn stuck
  // "Working…" and looped on reconnect. The client guard keeps per-file size
  // ≤ the cap regardless.
  server.register(websocket, {
    options: { maxPayload: config.MAX_UPLOAD_MB * 1024 * 1024 * 4 },
  });

  // /v1/* routes — user auth scoped here only
  server.register(async (v1) => {
    v1.addHook("onRequest", authHook);
    v1.register(eventTrackerPlugin, {
      tracker: eventTracker,
      routeEvents: ROUTE_EVENTS,
      getUserId: getUserIdFromRequest,
    });
    v1.register(eventRoutes, { tracker: eventTracker });
    v1.register(taskRoutes, {
      taskService,
      sessionRegistry,
      eventLog,
      profileService,
      // Late-bind for the same reason resolveOrgIdForTask is — cp-server
      // mounts AFTER v1 is registered. Reading at call time picks up
      // the mutation.
      recordTaskOrg: (taskId, orgId) =>
        coreDeps.recordTaskOrg
          ? coreDeps.recordTaskOrg(taskId, orgId)
          : Promise.resolve(),
      visibleProfileIdsForOrg: (userId, activeOrgId, candidates) =>
        coreDeps.visibleProfileIdsForOrg
          ? coreDeps.visibleProfileIdsForOrg(userId, activeOrgId, candidates)
          : Promise.resolve(null),
    });
    v1.register(workspaceRoutes, { workspaceService, profileService, apiKeyService, eventLog, orchestrator, containerManager, encryptionKey: config.ENCRYPTION_KEY });
    v1.register(workspaceFilesRoutes, { sessionRegistry, containerManager, maxUploadBytes: config.MAX_UPLOAD_MB * 1024 * 1024 });
    v1.register(workspaceTerminalRoutes, {
      sessionRegistry,
      containerManager,
      gitEnv: async (profileId) => {
        const profile = await profileService.get(profileId);
        return profile ? gitProviderService.envFor(profile, (err, providerId) => server.log.warn({ err, providerId, profileId }, "Git connection gave no token")) : {};
      },
    });
    v1.register(profileRoutes, {
      profileService,
      apiKeyService,
      modelListService,
      // Feature 0041: live-apply a memory change to the user's running workspaces.
      applyMemoryChange: (userId, profileId) => orchestrator.applyMemoryToRunningWorkspaces(userId, profileId),
      // Late-binding wrappers — cp-server populates these AFTER
      // server.ts captures coreDeps. Same pattern as recordTaskOrg /
      // hiddenUserSecretIdsForOrg above.
      recordProfileOrg: (profileId, orgId) => coreDeps.recordProfileOrg
        ? coreDeps.recordProfileOrg(profileId, orgId)
        : Promise.resolve(),
      forgetProfileOrg: (profileId) => coreDeps.forgetProfileOrg
        ? coreDeps.forgetProfileOrg(profileId)
        : Promise.resolve(),
      visibleProfileIdsForOrg: (userId, activeOrgId, candidates) =>
        coreDeps.visibleProfileIdsForOrg
          ? coreDeps.visibleProfileIdsForOrg(userId, activeOrgId, candidates)
          : Promise.resolve(null),
      isMaterializedOrgProfile: (profileId) =>
        coreDeps.isMaterializedOrgProfile
          ? coreDeps.isMaterializedOrgProfile(profileId)
          : Promise.resolve(false),
      materializedOrgProfileIds: (profileIds) =>
        coreDeps.materializedOrgProfileIds
          ? coreDeps.materializedOrgProfileIds(profileIds)
          : Promise.resolve(new Set<string>()),
    });
    const connectionService = new ConnectionService(db, profileService, apiKeyService, {
      managedAgentIds: (ids) => coreDeps.materializedOrgProfileIds ? coreDeps.materializedOrgProfileIds(ids) : Promise.resolve(new Set<string>()),
      updateChat: (sessionId, fields) => workspaceService.update(sessionId, fields),
    });
    v1.register(connectionRoutes, { connectionService });
    v1.register(userResourceRoutes, {
      db,
      encryptionKey: config.ENCRYPTION_KEY,
      apiKeyService,
      connectionService,
      profileService,
      toolFileService,
      skillService,
      subagentService,
      gitProviderService,
      secretVaultService,
      documentService,
      // Late-bind: cp-server mutates coreDeps.hiddenUserSecretIdsForOrg
      // AFTER this register call, same pattern as recordTaskOrg /
      // resolveOrgIdForTask in PRs #52 + #53.
      hiddenUserSecretIdsForOrg: (userId, activeOrgId) =>
        coreDeps.hiddenUserSecretIdsForOrg
          ? coreDeps.hiddenUserSecretIdsForOrg(userId, activeOrgId)
          : Promise.resolve(new Set()),
    });
    // Late-bind the org-membership resolver (cp-server mutates coreDeps after
    // boot). list() uses it to keep admin cross-user key shares visible to
    // grantees who aren't members of the key's (incidentally stamped) org.
    apiKeyService.setOrgMembershipResolver((userId) =>
      coreDeps.orgIdsForUserMembership
        ? coreDeps.orgIdsForUserMembership(userId)
        : Promise.resolve(new Set<string>()),
    );
    // Docker image catalogue — same data as /admin/images, but
    // visible to any logged-in user (org owners need it for the
    // team-agent editor's container picker). Image names aren't
    // sensitive.
    v1.get<{ Querystring: { filter?: string } }>("/v1/images", async (request) => {
      return containerManager.listImages(request.query.filter ?? "vonzio");
    });
    v1.register(gitOAuthRoutes, { config, gitProviderService, githubAppService, encryptionKey: config.ENCRYPTION_KEY });
    // /v1/integrations/slack/* + /v1/integrations/telegram/* routes
    // moved to their respective plugins (registered via init()).
    v1.register(integrationRoutes, { integrationService, notificationService, profileService });
    v1.register(memoryRoutes, { memoryService });
    v1.register(playbookRoutes, { playbookService, profileService, chainRunner, playbookScheduler });
    v1.register(poolRoutes, {
      pool: containerPool,
      sessionRegistry,
      containerManager,
      // Read-only ops (pool/containers) admit an admin's API token by resolving
      // the token owner's real role from the better-auth `user` table.
      resolveUserRole: async (userId: string) => {
        const res = await db.execute(sql`SELECT role FROM "user" WHERE id = ${userId}`);
        return (res.rows[0] as { role?: string } | undefined)?.role;
      },
    });
    v1.register(deviceApproveRoutes, { deviceService });

    // Ollama Cloud is key-based and usable regardless of OLLAMA_ENABLED (which
    // gates local-Ollama wiring). The model-list route must always be available
    // or the agent/profile model picker can't load models for an Ollama key —
    // leaving the profile model unset ("default") and breaking chat.
    {
      const { ollamaRoutes } = await import("./routes/ollama.js");
      v1.register(ollamaRoutes, { apiKeyService });
    }
    {
      const { agentTemplateRoutes } = await import("./routes/agent-templates.js");
      v1.register(agentTemplateRoutes);
    }

    // WS handler lives under /v1 scope (needs auth)
    setupWsHandler(v1, {
      connectionManager,
      taskService,
      workspaceService,
      sessionRegistry,
      orchestrator,
      containerManager,
      profileService,
      eventLog,
      imageRewriterService,
      preparedWorkspaces,
      apiKeyService,
      log: server.log,
      // Same late-binding pattern as the /v1/tasks route — cp-server
      // mutates coreDeps.recordTaskOrg AFTER this register call, so a
      // direct field reference would capture undefined forever.
      recordTaskOrg: (taskId, orgId) =>
        coreDeps.recordTaskOrg
          ? coreDeps.recordTaskOrg(taskId, orgId)
          : Promise.resolve(),
      visibleProfileIdsForOrg: (userId, activeOrgId, candidates) =>
        coreDeps.visibleProfileIdsForOrg
          ? coreDeps.visibleProfileIdsForOrg(userId, activeOrgId, candidates)
          : Promise.resolve(null),
    });
  });

  // OAuth callbacks (no auth — browser redirect from provider)
  server.register(devicePublicRoutes, { deviceService });
  server.register(gitOAuthCallbackRoute, { config, gitProviderService, githubAppService, encryptionKey: config.ENCRYPTION_KEY });
  // Slack OAuth callback moved to @vonzio/plugin-slack.

  // Playbook webhook trigger (no auth — token-based)
  server.register(playbookWebhookRoute, { playbookService, chainRunner });

  // Memory MCP endpoint (token-based auth — used by agent containers)
  server.register(memoryMcpPlugin, {
    memoryService,
    resolveSession: (token) => {
      const session = orchestrator.resolveMemoryToken(token);
      return session
        ? { userId: session.userId, profileId: session.profileId, orgId: session.orgId }
        : null;
    },
  });

  // Mail MCP endpoint (token-based auth — used by agent containers)
  server.register(mailMcpPlugin, {
    integrationService,
    resolveSession: (token: string) => {
      const session = orchestrator.resolveMailToken(token);
      return session ? { userId: session.userId, sessionId: session.sessionId, profileId: session.profileId } : null;
    },
  });

  // Calendar MCP endpoint (token-based auth — used by agent containers)
  server.register(calendarMcpPlugin, {
    integrationService,
    resolveSession: (token: string) => {
      const session = orchestrator.resolveCalendarToken(token);
      return session ? { userId: session.userId, sessionId: session.sessionId, profileId: session.profileId } : null;
    },
  });

  // Notify MCP endpoint (token-based auth — used by agent containers)
  server.register(notifyMcpPlugin, {
    notificationService,
    resolveSession: (token: string) => {
      const session = orchestrator.resolveNotifyToken(token);
      return session ? { userId: session.userId, sessionId: session.sessionId } : null;
    },
  });

  // Platform MCP endpoint (token-based auth — used by agent containers)
  server.register(platformMcpPlugin, {
    playbookService,
    taskService,
    chainRunner,
    integrationService,
    workspaceService,
    profileService,
    skillService,
    subagentService,
    documentService,
    eventLog,
    encryptionKey: config.ENCRYPTION_KEY,
    resolveSession: (token: string) => {
      const session = orchestrator.resolvePlatformToken(token);
      return session
        ? {
            userId: session.userId,
            profileId: session.profileId,
            orgId: session.orgId,
            sessionId: session.sessionId,
            capabilities: session.capabilities,
          }
        : null;
    },
  });

  // Local-fs MCP endpoint (CLI `--local-exec`). Token-based auth; each tool
  // call is fanned out to the session's CLI over the WS by the orchestrator.
  server.register(localFsMcpPlugin, {
    resolveSession: (token: string) => orchestrator.resolveLocalFsToken(token) ?? null,
    callLocalTool: (sessionId, tool, input) => orchestrator.callLocalTool(sessionId, tool, input),
  });

  // Slack events + Telegram webhook both moved to their respective
  // plugins (3D.1d.1, 3E.2). Each plugin's init() registers its own
  // routes via ctx.server; no slack/telegram code in server.ts.

  // Telegram webhook + outbound relay now live in
  // @vonzio/plugin-telegram (Phase 3D.1d.1). PlatformBotService is
  // constructed inside the plugin's init() instead of here.

  // /admin/* routes — admin role auth scoped here only
  server.register(adminRoutes, { auth, db, tokenValidator: coreDeps.tokenValidator, profileService, apiKeyService, toolFileService, skillService, subagentService, gitProviderService, containerManager });

  // Admin events (separate plugin because adminRoutes scopes its own auth hook)
  server.register(async (adminScope) => {
    adminScope.addHook("onRequest", authHook);
    adminScope.addHook("onRequest", adminOnlyHook);
    adminScope.register(adminEventRoutes, { db });
  });

  // Mount the proprietary control plane (cp-server) using the module
  // we already loaded above for plugin discovery. SaaS path runs the
  // mount; OSS leaves cpServerModule null and skips.
  if (cpServerModule) {
    await cpServerModule.registerCpServer(server, {
      db,
      auth,
      authHook,
      adminOnlyHook,
      coreDeps,
      orchestrator,
      modelListService,
      config: {
        BETTER_AUTH_URL: config.BETTER_AUTH_URL,
        EMAIL_FROM: config.EMAIL_FROM,
        RESEND_API_KEY: config.RESEND_API_KEY,
        ENCRYPTION_KEY: config.ENCRYPTION_KEY,
      },
    });
    server.log.info("cp-server mounted (multi-tenant control plane)");
    if (!config.REGISTRATION_ENABLED) {
      server.log.warn(
        "cp-server is mounted but REGISTRATION_ENABLED=false — signin works, " +
          "but no new users can be created via signup or invite-accept. Set " +
          "REGISTRATION_ENABLED=true if this SaaS deployment expects new accounts.",
      );
    }
  } else {
    server.log.info("cp-server not installed — running single-user OSS");
  }

  // Preview proxy (auth-gated — session cookie + container ownership check)
  server.register(previewRoutes, {
    containerManager,
    previewMode: config.PREVIEW_MODE,
    previewDomain: config.PREVIEW_DOMAIN,
    auth,
    sessionRegistry,
    dashboardUrl: config.BETTER_AUTH_URL,
    secret: config.BETTER_AUTH_SECRET,
    encryptionKey: config.ENCRYPTION_KEY,
  });

  // Prometheus metrics endpoint
  if (config.PROMETHEUS_ENABLED) {
    server.get("/metrics", async (request, reply) => {
      reply.type("text/plain; charset=utf-8");
      return metrics.toPrometheus();
    });
  }

  const __dirname = dirname(fileURLToPath(import.meta.url));

  // Serve dashboard static files if the build exists.
  // DASHBOARD_DIST env var overrides the default path — SaaS deployments
  // point this at packages/cp-dashboard/dist to serve the SaaS composition
  // instead of the OSS shell.
  const dashboardDist = process.env.DASHBOARD_DIST
    ? resolve(process.env.DASHBOARD_DIST)
    : join(__dirname, "../../dashboard/dist");
  if (existsSync(dashboardDist)) {
    // Fail boot loudly if the dashboard bundle's approved-frontend set/hash
    // disagrees with the runtime plugin policy (operator drift: forgot to
    // rebuild, or edited the policy after building). No-op when the dashboard
    // wasn't built with the vonzio Vite plugin (no .plugins.json).
    assertDashboardParity({ dashboardDist });

    // Read index.html once at boot. It's served per-request (not statically) so
    // each response gets a fresh CSP nonce substituted for the build-time
    // placeholder the dashboard Vite plugin stamped onto every <script> tag.
    const indexPath = join(dashboardDist, "index.html");
    const indexTemplate = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : null;

    server.register(fastifyStatic, {
      root: dashboardDist,
      prefix: "/",
      wildcard: false,
      cacheControl: false,
      // index.html is served via serveDashboardIndex (per-request nonce), NOT
      // statically — so the static handler must not auto-serve it at "/".
      index: false,
      // Hashed assets ship with content-addressed filenames, immutable for a
      // year. (index.html no longer flows through here.)
      // @fastify/static v10 passes the FastifyReply here, not the raw
      // ServerResponse v9 passed.
      setHeaders: (reply) => {
        reply.header("cache-control", "public, max-age=31536000, immutable");
      },
    });
    // index.html + SPA fallback: serve with a per-request CSP nonce. "/" and any
    // non-API unmatched route land here (static index is disabled above).
    server.setNotFoundHandler(async (request, reply) => {
      // A root-relative request from a path-mode preview page that the
      // proxy's HTML/CSS rewrite couldn't catch (URL built in JS, fetch):
      // send it back under the preview prefix, where auth applies as usual.
      if (config.PREVIEW_MODE === "path") {
        const target = previewRefererRedirect(request.method, request.url, request.headers.referer, request.headers.host);
        if (target) return reply.redirect(target, 307);
      }
      // API namespaces + /assets (a missing hashed asset must 404, not get the
      // SPA shell with text/html — which would surface as a confusing MIME
      // error in the browser). /widget was the embeddable chat, removed in
      // v0.6.0: a site still loading its script gets a 404, not a page.
      if (request.url.startsWith("/v1") || request.url.startsWith("/admin/") || request.url.startsWith("/api/") || request.url.startsWith("/preview") || request.url.startsWith("/widget") || request.url.startsWith("/assets/")) {
        return reply.code(404).send(errorResponse(ErrorCodes.NOT_FOUND, "Not found"));
      }
      if (!indexTemplate) {
        return reply.code(404).send(errorResponse(ErrorCodes.NOT_FOUND, "Not found"));
      }
      // frame-src: previews, plus the Cloudflare Turnstile challenge iframe
      // when captcha is configured — without it the login widget renders a
      // blocked frame and sign-in dead-ends with Turnstile error 300030.
      const previewSrc = previewSources(
        config.PREVIEW_MODE === "hostname" ? config.PREVIEW_DOMAIN : undefined,
      );
      let frameSrc = previewSrc;
      if (config.TURNSTILE_SITE_KEY) frameSrc += " https://challenges.cloudflare.com";
      return serveDashboardIndex(
        reply,
        indexTemplate,
        frameSrc,
        previewSrc,
      );
    });
  }

  // Plugin loader. Registered as a Fastify plugin (`server.register`)
  // so it runs in the boot phase WHERE NEW ROUTES CAN STILL BE ADDED
  // -- the previous attempt put this inside `onReady` and crashed
  // with "Root plugin has already booted" because by onReady the
  // routing tree is finalized. Sandboxed: a failed plugin is logged
  // and skipped; core proceeds without it.
  server.register(async (scope) => {
    loadedPlugins = await loadPluginsFromEnv({
      envList: config.VONZIO_PLUGINS,
      // Hand the plugin loader the SAME server instance core uses --
      // not the inner `scope` -- so the plugin's routePrefix.absolute
      // mounts land at the URL the dashboard expects, not under an
      // auto-generated scope prefix.
      server,
      handle,
      config,
      notificationBus,
      mcpRegistry,
      scheduler,
      integrationService,
      profileService,
      workspaceService,
      // Services exposed in 3D.1b for telegram-events.ts's upcoming
      // move into the plugin -- the plugin needs taskService.submit,
      // sessionRegistry mutations, orchestrator.wakeWorkspaceContainer,
      // event-log appends/reads, dashboard WS push, image rewriter,
      // and the model-list lookup.
      taskService,
      sessionRegistry,
      orchestrator,
      eventLog,
      connectionManager,
      imageRewriterService,
      modelListService,
      // Orchestrator extends node:events.EventEmitter, so it satisfies
      // SessionEventEmitterLike directly. Plugins that subscribe via
      // ctx.sessionEvents.on(...) get a thin typed facade over it.
      sessionEventEmitter: orchestrator,
      // Plugins whose routes need authenticated access opt into this
      // hook themselves. Same hook v1 uses.
      authHook,
      // Plugins contribute chat-surface presence providers (telegram,
      // slack-when-extracted, ...) so core's orchestrator + fallback
      // logic can ask "is this session reachable?" without reading
      // plugin-owned tables.
      sessionPresence,
      // Principal-context wrapper for plugins that initiate sessions
      // from inbound chat/webhooks (no request context). Resolves the
      // principal's org via the SaaS seam and pins it with runWithOrgId
      // so downstream workspace inserts get org-tagged. OSS:
      // resolveOrgIdForUser is undefined -> null -> runWithOrgId is a
      // pass-through, preserving org_id=null behaviour.
      runForPrincipal: async (principal, fn) => {
        const orgId = coreDeps.resolveOrgIdForUser
          ? await coreDeps.resolveOrgIdForUser(principal.userId)
          : null;
        return runWithOrgId(orgId, fn);
      },
    });
    void scope; // unused -- see comment above
  });

  // Preview WebSocket proxy (intercepts 'upgrade' on the raw http.Server for preview URLs)
  server.addHook("onReady", () => {
    setupPreviewWebSocketProxy(
      server.server,
      containerManager,
      config.PREVIEW_MODE,
      config.PREVIEW_DOMAIN,
      auth,
      sessionRegistry,
      config.BETTER_AUTH_SECRET,
      config.ENCRYPTION_KEY,
    );
  });

  // Lifecycle hooks
  server.addHook("onReady", async () => {
    // Run Better Auth migrations
    const { getMigrations } = await import("better-auth/db/migration");
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();

    // Backfill: assign orphaned data to the first registered user
    try {
      const firstUser = (await db.execute(sql`SELECT id FROM "user" ORDER BY "createdAt" ASC LIMIT 1`)).rows;
      if (firstUser.length > 0) {
        const userId = (firstUser[0] as { id: string }).id;
        // Profiles with user_id=NULL are shared — don't reassign them
        await db.execute(sql`UPDATE workspaces SET user_id = ${userId} WHERE user_id IS NULL`);
        await db.execute(sql`UPDATE api_tokens SET user_id = ${userId} WHERE user_id IS NULL`);
        await db.execute(sql`UPDATE workspaces SET name = 'Workspace ' || substr(created_at, 1, 10) WHERE name IS NULL`);
      }
    } catch { /* No users yet — skip backfill */ }

    // Mark stale running/queued tasks as failed on startup
    // (their containers are gone after a restart)
    const staleResult = await db.execute(sql`UPDATE tasks SET status = 'failed', error = 'Server restarted' WHERE status IN ('running', 'queued')`);
    if (staleResult.rowCount && staleResult.rowCount > 0) {
      server.log.info({ count: staleResult.rowCount }, "Marked stale tasks as failed");
    }

    // Order matters: hydrate session registry FIRST so containerPool.init()'s
    // sweepOrphans() can see existing workspace containers and skip them.
    // Otherwise it nukes every paused/running session container on every
    // server restart, and loadFromDB then marks them all resumable.
    await sessionRegistry.loadFromDB(containerManager);
    if (config.DOCKER_ENABLED) {
      await containerPool.init();
    }
    orchestrator.start();
    sessionRegistry.start();
    connectionManager.start();
    playbookScheduler.start();
    metrics.startPeriodicFlush(config.METRICS_FLUSH_INTERVAL_SECS * 1000);
    // PlatformBotService now lives in @vonzio/plugin-telegram and is
    // init-fired from the plugin's init(). resyncTelegramBotCommands
    // too.

    server.log.info("Vonzio server ready");
  });

  server.addHook("onClose", async () => {
    // Plugins teardown FIRST so their handlers (telegramService etc.)
    // can flush state before the DB closes. scheduler.stopAll() is
    // belt-and-suspenders for any plugin that didn't clear its own
    // intervals in teardown().
    await teardownPlugins(loadedPlugins, server.log);
    scheduler.stopAll();
    await preparedWorkspaces.discardAll();
    await orchestrator.stop();
    await containerPool.shutdown();
    playbookScheduler.stop();
    sessionRegistry.stop();
    connectionManager.stop();
    metrics.stop();
    modelListService.stop();
    orchestrator.removeAllListeners();
  });

  return server;
}
