/**
 * @file Resumes the local Hermes JSONL lifecycle feed from a committed byte cursor.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { db, stmts } = require("../db");
const Database = require("../compat-sqlite");
const {
  normalizeLifecycleEvent,
  publishLifecycle,
  reconcileHermesTurnStatuses,
  storageId,
  writeLifecycleEvent,
} = require("./lifecycle-ingest");

const CHUNK_BYTES = 256 * 1024;
const REPLAY_BYTES = 4 * CHUNK_BYTES;
const BOUNDARY_BYTES = 64;
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const TITLE_REFRESH_MS = 30_000;
const lastTitleRefresh = new Map();

const getCursor = db.prepare("SELECT * FROM lifecycle_streams WHERE path = ?");
const setCursor = db.prepare(
  "INSERT INTO lifecycle_streams(path, identity, offset, boundary) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(path) DO UPDATE SET identity=excluded.identity, offset=excluded.offset, boundary=excluded.boundary"
);
const activeHermes = db.prepare(
  "SELECT s.id FROM sessions s JOIN lifecycle_state ls ON ls.session_id=s.id " +
    "WHERE s.provider='hermes' AND s.source='local' AND s.status='active'"
);
const knownHermes = db.prepare(
  "SELECT id FROM sessions WHERE provider='hermes' AND source='local'"
);
const updateHermesTitle = db.prepare("UPDATE sessions SET name = ?, metadata = ? WHERE id = ?");
const childReceipts = db.prepare(
  "INSERT OR IGNORE INTO lifecycle_hermes_children(session_id) VALUES (?)"
);
const isKnownChild = db.prepare("SELECT 1 FROM lifecycle_hermes_children WHERE session_id = ?");

function sessionKey(id) {
  if (typeof id !== "string") return null;
  // Local DM is the only alias that the installed bridge can resolve exactly.
  return /^agent:main:local:dm:local-[^:]+$/.test(id) ? id.slice(id.lastIndexOf(":") + 1) : id;
}

function readHermesRecord(line) {
  try {
    const raw = JSON.parse(line);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function normalizeHermes(raw) {
  if (!raw) return null;
  if (raw.provider === "hermes" && raw.action) {
    return normalizeLifecycleEvent({ ...raw, session_id: sessionKey(raw.session_id) });
  }
  // Older Agent Companion writers carry a turn ID only on done. Use it to
  // dedupe that record without requiring earlier start/step events to have it.
  const actions = {
    start: "start",
    step: "step",
    wait: "wait",
    resolve: "resume",
    done: "finish",
    end: raw.interrupted ? "interrupt" : raw.failed ? "error" : "finish",
    finalize: "close",
  };
  return normalizeLifecycleEvent({
    provider: "hermes",
    action: Object.hasOwn(actions, raw.event) ? actions[raw.event] : null,
    session_id: sessionKey(raw.session_id),
    event_id: raw.event === "done" && raw.turn_id ? "done:" + raw.turn_id : undefined,
    request_id: raw.call_id,
    timestamp_ms: Number.isFinite(raw.ts)
      ? Math.round(raw.ts < 1e11 ? raw.ts * 1000 : raw.ts)
      : null,
    cwd: raw.cwd,
    tool: raw.tool,
  });
}

function openNativeLookups(hermesHome) {
  const folders = [hermesHome];
  try {
    // The legacy feed combines profiles without writing the profile to each
    // record. Query by exact ID in each readable profile on this machine.
    const profiles = path.join(hermesHome, "profiles");
    for (const entry of fs.readdirSync(profiles, { withFileTypes: true })) {
      if (entry.isDirectory()) folders.push(path.join(profiles, entry.name));
    }
  } catch {
    // A single-profile installation may have no profile directory.
  }

  const queries = [];
  for (const folder of folders) {
    let native;
    try {
      native = new Database(path.join(folder, "state.db"), { readonly: true, fileMustExist: true });
      let statement;
      try {
        statement = native.prepare(
          "SELECT source, parent_session_id AS parent, title FROM sessions WHERE id = ?"
        );
      } catch {
        statement = native.prepare(
          "SELECT source, parent_session_id AS parent FROM sessions WHERE id = ?"
        );
      }
      queries.push({ native, statement });
    } catch {
      native?.close();
    }
  }
  const observations = new Map();
  function lookup(id) {
    if (!observations.has(id)) {
      const observation = { child: false, title: null };
      for (const { statement } of queries) {
        try {
          const row = statement.get(id);
          if (!row) continue;
          observation.child ||=
            row.source === "subagent" || Boolean(row.parent && row.parent !== id);
          observation.title ||= usableTitle(row.title);
        } catch {
          // A locked profile is optional and will be retried on the next poll.
        }
      }
      observations.set(id, observation);
    }
    return observations.get(id);
  }
  return {
    isChild: (id) => lookup(id).child,
    title: (id) => lookup(id).title,
    close() {
      for (const { native } of queries) native.close();
    },
  };
}

function usableTitle(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : null;
}

function nativeId(dashboardId) {
  return Buffer.from(dashboardId.slice("hermes:".length), "base64url").toString();
}

function syncHermesTitle(sid, title) {
  if (!title) return null;
  const id = storageId({ provider: "hermes", sessionId: sid });
  const row = stmts.getSession.get(id);
  if (!row || row.provider !== "hermes" || row.source !== "local" || row.name === title)
    return null;
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata || "{}") ?? {};
  } catch {
    // Keep title recovery independent of malformed historical metadata.
  }
  const fallback = "Hermes · " + sid.slice(0, 12);
  // Preserve names explicitly edited in this dashboard.
  if (row.name && row.name !== fallback && row.name !== metadata.hermes_native_title) return null;
  updateHermesTitle.run(title, JSON.stringify({ ...metadata, hermes_native_title: title }), id);
  return { session: stmts.getSession.get(id) };
}

function retireKnownChildren(lookup, timestamp) {
  const retired = [];
  for (const { id } of activeHermes.all()) {
    const sid = nativeId(id);
    if (!isKnownChild.get(sid) && !lookup.isChild(sid)) continue;
    childReceipts.run(sid);
    const event = normalizeLifecycleEvent({
      provider: "hermes",
      session_id: sid,
      action: "close",
      timestamp_ms: timestamp,
    });
    const result = writeLifecycleEvent(event);
    if (result) retired.push(result);
  }
  return retired;
}

const commit = db.transaction((file, cursor, records, native, startTime, refreshTitles) => {
  for (const raw of records) {
    const sid = sessionKey(raw?.session_id);
    const child = sessionKey(raw?.child_session_id);
    const parent = sessionKey(raw?.parent_session_id);
    if (raw?.event === "subagent_start" && child && child !== sid) childReceipts.run(child);
    if (sid && parent && parent !== sid) childReceipts.run(sid);
  }

  const results = [];
  for (const raw of records) {
    const sid = sessionKey(raw?.session_id);
    if (!sid || isKnownChild.get(sid)) continue;
    const event = normalizeHermes(raw);
    if ((!event && raw.event !== "meta") || (event && event.timestamp < startTime)) continue;
    if (native.isChild(sid)) {
      childReceipts.run(sid);
      continue;
    }
    const changed = event ? writeLifecycleEvent(event) : null;
    const renamed = syncHermesTitle(sid, native.title(sid) || usableTitle(raw.title));
    if (changed) {
      if (renamed) changed.session = renamed.session;
      results.push(changed);
    } else if (renamed) {
      results.push(renamed);
    }
  }
  if (refreshTitles) {
    for (const { id } of knownHermes.all()) {
      const sid = nativeId(id);
      if (isKnownChild.get(sid) || native.isChild(sid)) continue;
      const renamed = syncHermesTitle(sid, native.title(sid));
      if (renamed) results.push(renamed);
    }
  }
  if (cursor) setCursor.run(file, cursor.identity, cursor.offset, cursor.boundary);
  return results.concat(retireKnownChildren(native, Date.now()));
});

async function readBytes(handle, offset, length) {
  const data = Buffer.alloc(length);
  let count = 0;
  while (count < length) {
    const { bytesRead } = await handle.read(data, count, length - count, offset + count);
    if (!bytesRead) break;
    count += bytesRead;
  }
  return data.subarray(0, count);
}

async function boundaryAt(handle, offset) {
  const start = Math.max(0, offset - BOUNDARY_BYTES);
  const bytes = await readBytes(handle, start, offset - start);
  return createHash("sha256").update(bytes).digest("hex");
}

function defaultEventFile() {
  if (process.env.DASHBOARD_HERMES_EVENT_FILE) return process.env.DASHBOARD_HERMES_EVENT_FILE;
  const dir = path.join(process.env.AGENT_STUDIO_HOME || os.homedir(), ".agent-studio");
  const bundled = path.join(dir, "ccam-hermes-hooks.jsonl");
  return fs.existsSync(bundled) ? bundled : path.join(dir, "hermes-hooks.jsonl");
}

async function pollHermesEvents({
  file = defaultEventFile(),
  hermesHome = process.env.HERMES_HOME || path.join(os.homedir(), ".hermes"),
  startTime = Date.now() - DEFAULT_WINDOW_MS,
} = {}) {
  file = path.resolve(file);
  let handle;
  try {
    handle = await fsp.open(file, "r");
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return 0;
    const identity = [stat.dev, stat.ino, stat.birthtimeMs].join(":");
    const previous = getCursor.get(file);
    const validCursor =
      previous?.identity === identity &&
      previous.offset <= stat.size &&
      previous.boundary === (await boundaryAt(handle, previous.offset));
    let offset = validCursor ? previous.offset : Math.max(0, stat.size - REPLAY_BYTES);
    const buffer = await readBytes(handle, offset, Math.min(CHUNK_BYTES, stat.size - offset));
    const lastNewline = buffer.lastIndexOf(10);
    const records = [];
    let cursor = null;
    if (lastNewline >= 0) {
      // When initially opening a large stream, the tail window may start
      // inside an older record. JSON parsing discards only that fragment.
      for (const line of buffer
        .subarray(0, lastNewline + 1)
        .toString("utf8")
        .split("\n")) {
        if (line) records.push(readHermesRecord(line));
      }
      offset += lastNewline + 1;
    } else if (buffer.length === CHUNK_BYTES) {
      offset += buffer.length; // An oversized or corrupt record must not stall the tail.
    }
    if (lastNewline >= 0 || buffer.length === CHUNK_BYTES) {
      cursor = { offset, identity, boundary: await boundaryAt(handle, offset) };
    }
    const refreshKey = JSON.stringify([file, hermesHome]);
    const checkTime = Date.now();
    const refreshTitles = checkTime - (lastTitleRefresh.get(refreshKey) || 0) >= TITLE_REFRESH_MS;
    if (!cursor && !activeHermes.get() && !refreshTitles) return 0;
    const native = openNativeLookups(hermesHome);
    try {
      // A second server sharing the DB may have advanced the same cursor while
      // we awaited file IO. Re-open from the new checkpoint next tick.
      const current = getCursor.get(file);
      if (
        current?.identity !== previous?.identity ||
        current?.offset !== previous?.offset ||
        current?.boundary !== previous?.boundary
      )
        return 0;
      const results = commit(file, cursor, records, native, startTime, refreshTitles);
      if (refreshTitles) lastTitleRefresh.set(refreshKey, checkTime);
      results.forEach(publishLifecycle);
      return results.length;
    } finally {
      native.close();
    }
  } finally {
    await handle.close();
  }
}

let poller;
function startHermesSessionSync() {
  if (poller || process.env.DASHBOARD_HERMES_EVENT_FILE === "0") return;
  let pending = false;
  let repaired = false;
  let lastError;
  function tick() {
    if (pending) return;
    pending = true;
    Promise.resolve()
      .then(() => {
        if (!repaired) {
          reconcileHermesTurnStatuses().forEach(publishLifecycle);
          repaired = true;
        }
        return pollHermesEvents();
      })
      .then(() => {
        lastError = null;
      })
      .catch((error) => {
        if (lastError !== error.message) console.warn("Hermes event sync failed:", error.message);
        lastError = error.message;
      })
      .finally(() => {
        pending = false;
      });
  }
  poller = setInterval(tick, 1500);
  poller.unref();
  tick();
}

module.exports = { normalizeHermes, pollHermesEvents, startHermesSessionSync };
