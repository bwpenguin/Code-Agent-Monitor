/**
 * @file Discovers Antigravity desktop sessions and reconciles titles and turns from local summaries.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const os = require("node:os");
const path = require("node:path");
const Database = require("../compat-sqlite");
const { db, stmts } = require("../db");
const {
  normalizeLifecycleEvent,
  publishLifecycle,
  storageId,
  updateLifecycleNativeTitle,
  writeLifecycleEvent,
} = require("./lifecycle-ingest");

const PROVIDER = "antigravity";
const REFRESH_MS = 4_000;
const readState = db.prepare("SELECT phase, observed_ms FROM lifecycle_state WHERE session_id = ?");

function readSummaries(file) {
  let native;
  try {
    native = new Database(file, { readonly: true, fileMustExist: true });
    return native
      .prepare(
        "SELECT conversation_id, title, status, not_fully_idle, killed, " +
          "last_user_input_time, last_modified_time FROM conversation_summaries " +
          "WHERE last_user_input_time IS NOT NULL AND COALESCE(nesting_depth, 0) = 0 " +
          "AND (parent_conversation_id IS NULL OR parent_conversation_id = '')"
      )
      .all();
  } catch {
    // An unavailable or migrating source is retried on the next refresh.
    return [];
  } finally {
    native?.close();
  }
}

function writeObservation(action, nativeId, timestamp) {
  const event = normalizeLifecycleEvent({
    provider: PROVIDER,
    session_id: nativeId,
    action,
    timestamp_ms: timestamp,
    event_id: "summary:" + action + ":" + timestamp,
  });
  return event ? writeLifecycleEvent(event) : null;
}

const applySummaries = db.transaction((rows) => {
  const results = [];
  for (const summary of rows) {
    const nativeId = summary.conversation_id;
    if (typeof nativeId !== "string" || !nativeId.trim() || nativeId.length > 240) continue;
    const id = storageId({ provider: PROVIDER, sessionId: nativeId });
    const first = results.length;
    let state = readState.get(id);
    const inputAt = Date.parse(summary.last_user_input_time);
    const modified = Date.parse(summary.last_modified_time);

    // A timestamp from a real prompt advances the lifecycle even when the
    // desktop hook never arrived. Mere title changes do not start a new turn.
    if (
      Number.isFinite(inputAt) &&
      (!state ||
        inputAt > state.observed_ms ||
        (state.phase === "idle" && modified >= state.observed_ms))
    ) {
      const start = writeObservation("start", nativeId, Math.max(inputAt, state?.observed_ms ?? 0));
      if (start) {
        results.push(start);
        state = readState.get(id);
      }
    }
    if (state?.phase === "working" && modified >= state.observed_ms) {
      const action =
        summary.killed === 1
          ? "interrupt"
          : summary.status === "CASCADE_RUN_STATUS_IDLE" && summary.not_fully_idle === 0
            ? "finish"
            : null;
      if (action) {
        const terminal = writeObservation(action, nativeId, modified);
        if (terminal) results.push(terminal);
      }
    }
    // Pending choices still depend on explicit hook events. The summary store
    // supplies the title without changing the status or the visibility cutoff.
    const title = typeof summary.title === "string" ? summary.title.trim() : "";
    const session = stmts.getSession.get(id);
    const renamed = session && updateLifecycleNativeTitle(id, session.name, title);
    if (renamed) {
      if (first === results.length) results.push({ session: renamed });
      else {
        for (let index = first; index < results.length; index++) {
          results[index].session.name = renamed.name;
        }
      }
    }
  }
  return results;
});

function refreshAntigravityMetadata({
  file = path.join(os.homedir(), ".gemini", "antigravity", "conversation_summaries.db"),
} = {}) {
  const rows = readSummaries(file);
  if (!rows.length) return 0;
  const results = applySummaries(rows);
  for (const result of results) publishLifecycle(result);
  return results.length;
}

let poller;
function startAntigravitySync() {
  if (poller) return;
  function refresh() {
    try {
      refreshAntigravityMetadata();
    } catch (error) {
      if (error.code !== "SQLITE_BUSY") console.warn("Antigravity sync failed:", error.message);
    }
  }
  poller = setInterval(refresh, REFRESH_MS);
  poller.unref();
  refresh();
}

module.exports = { refreshAntigravityMetadata, startAntigravitySync };
