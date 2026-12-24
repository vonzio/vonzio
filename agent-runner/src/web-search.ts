/**
 * Whether WebSearch can work on this turn. Anthropic runs it natively. Every
 * other provider goes through the in-container gateway, which knows whether
 * the provider offers a search service. Without one the tool is not offered:
 * the model would invent results.
 */
const STATUS_PATH = "/internal/web-search";

export async function webSearchAvailable(env: NodeJS.ProcessEnv = process.env, waitMs = 6000): Promise<boolean> {
  const mode = env.LLM_GATEWAY_MODE;
  if (!mode || mode === "passthrough") return true;
  const base = env.ANTHROPIC_BASE_URL;
  if (!base) return false;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const res = await fetch(`${base.replace(/\/+$/, "")}${STATUS_PATH}`, {
        headers: { "x-api-key": env.ANTHROPIC_API_KEY ?? "" },
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (!res.ok) return false;
      return ((await res.json()) as { available?: boolean }).available === true;
    } catch {
      // The gateway may still be starting on a workspace's first message.
      if (Date.now() + 100 >= deadline) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
