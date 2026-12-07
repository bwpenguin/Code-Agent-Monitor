/**
 * @file Synchronizes monitored WorkBuddy titles from the desktop's local SQLite databases.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const os = require("node:os");
const path = require("node:path");
const Database = require("../compat-sqlite");
const { db, stmts } = require("../db");
const { publishLifecycle } = require("./lifecycle-ingest");

const REFRESH_MS = 5_000;
const DASHBOARD_PREFIX = "workbuddy:";
const INTERNATIONAL_PREFIX = "international:";
const monitored = db.prepare(
  "SELECT id, name FROM sessions WHERE provider = 'workbuddy' AND source = 'local'"
);
const setTitle = db.prepare(
  "UPDATE sessions SET name = ? WHERE id = ? AND name IS ? " +
    "AND provider = 'workbuddy' AND source = 'local' " +
    "AND json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, " +
    "'$.workbuddy_title_source') IS NOT 'manual'"
);

function readTitles(file, sessions) {
  if (!sessions.length) return [];
  let nativeDb;
  try {
    nativeDb = new Database(file, { readonly: true, fileMustExist: true });
    const find = nativeDb.prepare(
      "SELECT title, custom_title FROM sessions WHERE id = ? AND deleted_at IS NULL"
    );
    const updates = [];
    for (const { id, name, nativeId } of sessions) {
      const row = find.get(nativeId);
      if (!row) continue;
      const customTitle = typeof row.custom_title === "string" ? row.custom_title.trim() : "";
      const title = customTitle || (typeof row.title === "string" ? row.title.trim() : "");
      if (title && title !== name) updates.push({ id, title, name });
    }
    return updates;
  } catch {
    // A missing, locked, or migrating source can be retried on the next refresh.
    return [];
  } finally {
    nativeDb?.close();
  }
}

const applyTitles = db.transaction((updates) => {
  const changed = [];
  for (const { id, name, title } of updates) {
    if (!setTitle.run(title, id, name).changes) continue;
    const session = stmts.getSession.get(id);
    changed.push(
      stmts.isMonitorSessionHidden.get(id) ? { ...session, monitor_hidden: true } : session
    );
  }
  return changed;
});

function refreshWorkBuddyTitles({ home = os.homedir() } = {}) {
  const domestic = [];
  const international = [];
  for (const session of monitored.all()) {
    if (!session.id.startsWith(DASHBOARD_PREFIX)) continue;
    const rawId = Buffer.from(session.id.slice(DASHBOARD_PREFIX.length), "base64url").toString();
    if (rawId.startsWith(INTERNATIONAL_PREFIX)) {
      international.push({ ...session, nativeId: rawId.slice(INTERNATIONAL_PREFIX.length) });
    } else {
      domestic.push({ ...session, nativeId: rawId });
    }
  }
  const updates = [
    ...readTitles(path.join(home, ".workbuddy", "workbuddy.db"), domestic),
    ...readTitles(path.join(home, ".workbuddy-ai", "workbuddy.db"), international),
  ];
  if (!updates.length) return 0;

  // Keep the session status, event history, and visibility checkpoint intact.
  const changed = applyTitles(updates);
  for (const session of changed) publishLifecycle({ session });
  return changed.length;
}

let poller;
function startWorkBuddyTitleSync() {
  if (poller) return;
  function refresh() {
    try {
      refreshWorkBuddyTitles();
    } catch (error) {
      if (error.code !== "SQLITE_BUSY") console.warn("WorkBuddy title sync failed:", error.message);
    }
  }
  poller = setInterval(refresh, REFRESH_MS);
  poller.unref();
  refresh();
}

module.exports = { refreshWorkBuddyTitles, startWorkBuddyTitleSync };
