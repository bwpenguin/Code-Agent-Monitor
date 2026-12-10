/**
 * @file provider-filter.js
 * @description Shared parsing and SQL filters for dashboard-wide product
 * scope and exact stored-provider filters. Legacy Claude scopes include
 * Cursor. Explicit provider selections match the listed IDs exactly.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { LIFECYCLE_PROVIDERS } = require("./lifecycle-providers");

const VALID_PROVIDERS = new Set(["claude", "cursor", "codex", ...Object.keys(LIFECYCLE_PROVIDERS)]);

function isSessionProvider(value) {
  return VALID_PROVIDERS.has(value);
}

/** Parse `?providers=claude,codex`; absent means every provider. */
function parseProviders(req) {
  const raw = req.query ? req.query.providers : undefined;
  if (typeof raw !== "string") return null;
  const providers = [
    ...new Set(
      raw
        .split(",")
        .map((v) => v.trim())
        .filter((v) => VALID_PROVIDERS.has(v))
    ),
  ];
  if (providers.length === 0) return null;
  // Keep the Claude-compatible preset for existing callers and onboarding.
  if (
    req.query.provider_match !== "exact" &&
    providers.includes("claude") &&
    !providers.includes("cursor")
  ) {
    providers.push("cursor");
  }
  return providers;
}

/** Parse an exact `?provider=...` stored-provider filter. */
function parseExactProvider(req) {
  const raw = req.query ? req.query.provider : undefined;
  if (typeof raw !== "string") return null;
  const provider = raw.trim();
  return VALID_PROVIDERS.has(provider) ? provider : null;
}

/** SQL predicate for a query that already aliases sessions. */
function providerColumnClause(providers, col = "s.provider") {
  if (!providers || providers.length === 0) return { clause: "", params: [] };
  return { clause: `${col} IN (${providers.map(() => "?").join(",")})`, params: providers };
}

/** SQL predicate for tables that only carry a session id. */
function sessionIdInProvidersClause(providers, sessionIdCol) {
  if (!providers || providers.length === 0) return { clause: "", params: [] };
  return {
    clause: `${sessionIdCol} IN (SELECT id FROM sessions WHERE provider IN (${providers
      .map(() => "?")
      .join(",")}))`,
    params: providers,
  };
}

module.exports = {
  parseProviders,
  isSessionProvider,
  parseExactProvider,
  providerColumnClause,
  sessionIdInProvidersClause,
};
