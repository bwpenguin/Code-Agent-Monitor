/**
 * @file Shared exclusion for live monitoring lists while preserving session history.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const MONITOR_HIDDEN_TABLES = [
  "hidden_monitor_sessions",
  "codex_guardian_sessions",
  "codex_internal_sessions",
];

// Canonical openings of app-generated tasks. Match from the beginning so a
// normal prompt that quotes or discusses one of these templates stays visible.
const CODEX_INTERNAL_PROMPT_PREFIXES = [
  "# overview generate 0 to 3 hyperpersonalized suggestions for what this user can do with codex",
  "you are an expert at upholding safety and compliance standards for codex ambient suggestions.",
  "## memory writing agent: phase 2 (consolidation) you are a memory writing agent.",
  "consolidate the supplied rollout summaries into memory_summary.md so another agent understands the user, finds relevant prior work, and continues correctly.",
  "this is an app-generated request for a suggested next user message. the user did not write this message. your suggestion will appear in the user's empty message composer.",
  "your task is to generate a very short title for a conversation based on the user's first message. the title must be 3–7 words, sentence case, with no quotation marks and no markdown formatting.",
];

function isCodexInternalPrompt(value) {
  if (typeof value !== "string") return false;
  const normalized = value.replace(/`/g, "").trim().replace(/\s+/g, " ").toLowerCase();
  return CODEX_INTERNAL_PROMPT_PREFIXES.some(
    (prefix) =>
      normalized.startsWith(prefix) &&
      /^(?:$|\s|[.!?:](?:\s|$))/.test(normalized.slice(prefix.length))
  );
}

function firstCodexPromptSql(sessionId) {
  return (
    "SELECT summary FROM events WHERE session_id = " +
    sessionId +
    " AND event_type = 'codex_user_message' AND summary IS NOT NULL AND trim(summary) != ''" +
    " ORDER BY created_at ASC, id ASC LIMIT 1"
  );
}

function hiddenMonitorSessionIds(condition = "") {
  return MONITOR_HIDDEN_TABLES.map((table) => "SELECT session_id FROM " + table + condition).join(
    " UNION ALL "
  );
}

function monitoredSessionClause(column) {
  return column + " NOT IN (" + hiddenMonitorSessionIds() + ")";
}

/** Classify existing Codex history by its first prompt even after a native rename. */
function backfillCodexInternalSessions(db, stmts) {
  const previousTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'codex_memory_sessions'")
    .get();
  if (previousTable) {
    db.exec(
      "INSERT OR IGNORE INTO codex_internal_sessions(session_id) SELECT session_id FROM codex_memory_sessions"
    );
  }

  const candidates = db
    .prepare(
      "SELECT s.id, s.name, s.card_prompt_preview, (" +
        firstCodexPromptSql("s.id") +
        ") AS first_prompt " +
        "FROM sessions s WHERE s.provider = 'codex' " +
        "AND s.id NOT IN (SELECT session_id FROM codex_internal_sessions)"
    )
    .all();
  const internal = candidates.filter((session) =>
    session.first_prompt
      ? isCodexInternalPrompt(session.first_prompt)
      : isCodexInternalPrompt(session.name) || isCodexInternalPrompt(session.card_prompt_preview)
  );
  if (!internal.length) return;

  db.transaction(() => {
    for (const session of internal) stmts.markCodexInternalSession.run(session.id);
  })();
}

module.exports = {
  backfillCodexInternalSessions,
  firstCodexPromptSql,
  hiddenMonitorSessionIds,
  isCodexInternalPrompt,
  monitoredSessionClause,
};
