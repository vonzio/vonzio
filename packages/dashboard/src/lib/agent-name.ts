/** The product's own name, for the agent the server sets up on first use. */
export const HOUSE_NAME = "vonzio";

/** What an agent is called on screen. "default" is a setup name, not a name. */
export function agentLabel(name: string | null | undefined): string {
  const trimmed = name?.trim();
  return !trimmed || trimmed.toLowerCase() === "default" ? HOUSE_NAME : trimmed;
}
