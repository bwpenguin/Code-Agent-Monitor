/**
 * @file Provider labels and capabilities for monitored dashboard sessions.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

export const LIFECYCLE_PROVIDERS = {
  hermes: "Hermes",
  codebuddy: "CodeBuddy",
  workbuddy: "WorkBuddy",
  antigravity: "Antigravity",
  dsh: "DSH",
} as const;

export type LifecycleProvider = keyof typeof LIFECYCLE_PROVIDERS;
export type SessionProvider = "claude" | "cursor" | "codex" | LifecycleProvider;

export const LIFECYCLE_PROVIDER_IDS = Object.keys(LIFECYCLE_PROVIDERS) as LifecycleProvider[];

export const SESSION_PROVIDER_IDS = [
  "claude",
  "cursor",
  "codex",
  ...LIFECYCLE_PROVIDER_IDS,
] as const;

export function providerDisplayName(provider: SessionProvider): string {
  return provider === "claude" ? "Claude Code" : providerLabel(provider);
}

export function isLifecycleProvider(
  provider: SessionProvider | undefined
): provider is LifecycleProvider {
  return (
    provider !== undefined && Object.prototype.hasOwnProperty.call(LIFECYCLE_PROVIDERS, provider)
  );
}

export function providerLabel(provider: SessionProvider | undefined): string {
  if (isLifecycleProvider(provider)) return LIFECYCLE_PROVIDERS[provider];
  if (provider === "codex") return "Codex";
  if (provider === "cursor") return "Cursor";
  return "Claude";
}
