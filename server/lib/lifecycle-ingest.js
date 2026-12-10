/**
 * @file Persists normalized provider events and publishes committed session, agent and timeline updates.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { createHash } = require("node:crypto");
const { db, stmts } = require("../db");
const { broadcast } = require("../websocket");
const { LIFECYCLE_PROVIDERS, isLifecycleProvider } = require("./lifecycle-providers");

const ACTIONS = {
  open: ["SessionStart", "Session opened"],
  start: ["UserPromptSubmit", "Turn started"],
  step: ["PreToolUse", "Tool started"],
  wait: ["Notification", "Waiting for input"],
  resume: ["PostToolUse", "Input received"],
  finish: ["Stop", "Turn finished"],
  error: ["APIError", "Turn failed"],
  interrupt: ["Interrupted", "Turn interrupted"],
  close: ["SessionEnd", "Session closed"],
};

function normalizeLifecycleEvent(raw) {
  if (
    !raw ||
    !isLifecycleProvider(raw.provider) ||
    typeof raw.action !== "string" ||
    !Object.hasOwn(ACTIONS, raw.action)
  )
    return null;
  const text = (key, max) =>
    typeof raw[key] === "string" && raw[key].length <= max ? raw[key].trim() || null : null;
  const sessionId = text("session_id", 240);
  const requestId = text("request_id", 240);
  const turnId = text("turn_id", 240);
  const eventId = text("event_id", 240);
  const timestamp = raw.timestamp_ms;
  if (
    !sessionId ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > Date.now() + 60_000 ||
    (raw.turn_id != null && !turnId) ||
    (raw.event_id != null && !eventId) ||
    ((raw.action === "wait" || raw.action === "resume") && !requestId)
  )
    return null;
  return {
    provider: raw.provider,
    sessionId,
    turnId,
    requestId,
    eventId,
    timestamp,
    action: raw.action,
    cwd: text("cwd", 2048),
    tool: text("tool", 160),
    title: raw.provider === "workbuddy" ? text("title", 240) : null,
    userInput:
      raw.provider === "codebuddy" &&
      raw.action === "start" &&
      typeof raw.user_input === "string" &&
      raw.user_input.length <= 250_000 &&
      raw.user_input.trim()
        ? raw.user_input
        : null,
  };
}

const getState = db.prepare("SELECT * FROM lifecycle_state WHERE session_id = ?");
const putState = db.prepare(
  "INSERT INTO lifecycle_state(session_id, turn_id, phase, observed_ms, pending) VALUES (?, ?, ?, ?, ?) " +
    "ON CONFLICT(session_id) DO UPDATE SET turn_id=excluded.turn_id, phase=excluded.phase, " +
    "observed_ms=excluded.observed_ms, pending=excluded.pending"
);
const claimEvent = db.prepare("INSERT INTO lifecycle_receipts(session_id, receipt) VALUES (?, ?)");
const hasEvent = db.prepare(
  "SELECT 1 FROM lifecycle_receipts WHERE session_id = ? AND receipt = ?"
);
const putSession = db.prepare(
  "INSERT INTO sessions (id, provider, source, name, status, cwd, started_at, updated_at, ended_at, " +
    "awaiting_input_since, awaiting_reason) VALUES (?, ?, 'local', ?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, " +
    "cwd=COALESCE(excluded.cwd,sessions.cwd), " +
    "updated_at=excluded.updated_at, ended_at=excluded.ended_at, " +
    "awaiting_reason=excluded.awaiting_reason, awaiting_input_since=excluded.awaiting_input_since"
);
const putUserInput = db.prepare(
  "INSERT INTO lifecycle_user_inputs(event_id, session_id, content) VALUES (?, ?, ?)"
);
const putAgent = db.prepare(
  "INSERT INTO agents (id, session_id, name, type, status, current_tool, started_at, updated_at, " +
    "ended_at, awaiting_input_since, awaiting_reason) VALUES (?, ?, ?, 'main', ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET status=excluded.status, current_tool=excluded.current_tool, " +
    "updated_at=excluded.updated_at, ended_at=excluded.ended_at, " +
    "awaiting_reason=excluded.awaiting_reason, awaiting_input_since=excluded.awaiting_input_since"
);

function storageId(event) {
  return event.provider + ":" + Buffer.from(event.sessionId).toString("base64url");
}

function completesAfterTurn(provider) {
  return provider === "hermes" || provider === "workbuddy" || provider === "antigravity";
}

function nativeLifecycleSessionId(provider, id) {
  const prefix = provider + ":";
  if (!id.startsWith(prefix)) return null;
  const sessionId = Buffer.from(id.slice(prefix.length), "base64url").toString();
  return storageId({ provider, sessionId }) === id ? sessionId : null;
}

const setNativeTitle = db.prepare(
  "UPDATE sessions SET name = ? WHERE id = ? AND name IS ? AND source = 'local' " +
    "AND json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, " +
    "'$.' || provider || '_title_source') IS NOT 'manual'"
);

function updateLifecycleNativeTitle(id, name, title) {
  if (!title || title === name || !setNativeTitle.run(title, id, name).changes) return null;
  const session = stmts.getSession.get(id);
  return stmts.isMonitorSessionHidden.get(id) ? { ...session, monitor_hidden: true } : session;
}

function reduce(event, state, sessionId) {
  const { action, turnId, requestId, timestamp, provider } = event;
  const phase = state?.phase;
  if (state && timestamp < state.observed_ms) return null;
  const activeTurn = phase === "working" || phase === "blocked";
  // Some WorkBuddy prompts omit the turn id that subsequent tool hooks carry.
  const bindWorkBuddyTurn =
    provider === "workbuddy" && activeTurn && !state.turn_id && action !== "start" && turnId;
  if (bindWorkBuddyTurn && hasEvent.get(sessionId, "turn:" + turnId)) return null;
  const currentTurn = bindWorkBuddyTurn ? turnId : (state?.turn_id ?? null);
  const closed = ["closed", "closed_error", "closed_interrupt"].includes(phase);

  const implicitStart =
    (action === "step" || action === "wait") &&
    (completesAfterTurn(provider) || provider === "codebuddy") &&
    !activeTurn &&
    !closed;
  if (action === "start" || implicitStart) {
    if (turnId && (turnId === currentTurn || hasEvent.get(sessionId, "turn:" + turnId)))
      return null;
    return {
      turn: turnId,
      phase: action === "wait" ? "blocked" : "working",
      pending: action === "wait" ? [requestId] : [],
    };
  }

  // Legacy senders omit turn ids on some hooks. An explicit id must match.
  if (turnId && turnId !== currentTurn) return null;
  const pending = JSON.parse(state?.pending ?? "[]");
  switch (action) {
    case "open":
      return !state || (closed && !completesAfterTurn(provider))
        ? { turn: null, phase: "idle", pending: [] }
        : null;
    case "step":
      return activeTurn ? { turn: currentTurn, phase, pending } : null;
    case "wait":
      if (!activeTurn || pending.includes(requestId) || pending.length >= 128) return null;
      pending.push(requestId);
      return { turn: currentTurn, phase: "blocked", pending };
    case "resume": {
      if (!activeTurn || !pending.includes(requestId)) return null;
      const remaining = pending.filter((id) => id !== requestId);
      return {
        turn: currentTurn,
        phase: remaining.length ? "blocked" : "working",
        pending: remaining,
      };
    }
    case "finish": {
      // A WorkBuddy asynchronous choice can outlive the model's Stop hook.
      const blocked =
        provider === "workbuddy"
          ? pending.some((id) => id.startsWith("async:"))
          : (provider === "codebuddy" || provider === "antigravity") && pending.length > 0;
      if (!activeTurn || blocked) return null;
      return { turn: currentTurn, phase: "finished", pending: [] };
    }
    case "error":
    case "interrupt":
      return activeTurn || (provider === "hermes" && phase === "finished")
        ? { turn: currentTurn, phase: action, pending: [] }
        : null;
    case "close": {
      if (!state || closed) return null;
      let nextPhase = "closed";
      if (phase === "error") nextPhase = "closed_error";
      if (completesAfterTurn(provider) && phase === "interrupt") nextPhase = "closed_interrupt";
      return { turn: currentTurn, phase: nextPhase, pending: [] };
    }
    default:
      return null;
  }
}

function projectLifecycleStatus(provider, phase) {
  const turnBased = completesAfterTurn(provider);
  const sessionStatus =
    phase === "closed" || (turnBased && phase === "finished")
      ? "completed"
      : phase === "error" || phase === "closed_error"
        ? "error"
        : turnBased && (phase === "interrupt" || phase === "closed_interrupt")
          ? "abandoned"
          : "active";
  const reason =
    sessionStatus !== "active"
      ? null
      : phase === "blocked"
        ? "notification"
        : turnBased
          ? null
          : ({ idle: "session_start", finished: "stop", interrupt: "interrupted" }[phase] ?? null);
  const agentStatus =
    sessionStatus === "active"
      ? reason
        ? "waiting"
        : "working"
      : sessionStatus === "abandoned"
        ? "completed"
        : sessionStatus;
  return { sessionStatus, agentStatus, reason };
}

// Upgrade the persisted presentation without inventing a new Hermes event.
const legacyHermesStatuses = db.prepare(
  `SELECT s.id, ls.phase, ls.observed_ms
   FROM lifecycle_state ls JOIN sessions s ON s.id = ls.session_id
   WHERE s.provider = 'hermes' AND s.source = 'local' AND (
     (ls.phase IN ('finished', 'interrupt') AND s.awaiting_reason IN ('stop', 'interrupted'))
     OR (ls.phase = 'idle' AND s.status = 'active' AND s.awaiting_reason = 'session_start')
   )`
);
const repairHermesSession = db.prepare(
  `UPDATE sessions SET status = ?, ended_at = ?, awaiting_reason = NULL, awaiting_input_since = NULL
   WHERE id = ?`
);
const repairHermesAgent = db.prepare(
  "UPDATE agents SET status = ?1, ended_at = ?2, awaiting_reason = NULL, awaiting_input_since = NULL, " +
    "current_tool = CASE WHEN ?1 = 'working' THEN current_tool ELSE NULL END WHERE id = ?3 AND session_id = ?4"
);

function repairHermesStatus(id, phase, timestamp) {
  const { sessionStatus, agentStatus } = projectLifecycleStatus("hermes", phase);
  const ended = sessionStatus === "active" ? null : new Date(timestamp).toISOString();
  const agentId = id + ":main";
  repairHermesSession.run(sessionStatus, ended, id);
  repairHermesAgent.run(agentStatus, ended, agentId, id);
  return { session: stmts.getSession.get(id), agent: stmts.getAgent.get(agentId) };
}

const reconcileHermesTurnStatuses = db.transaction(() =>
  legacyHermesStatuses
    .all()
    .map(({ id, phase, observed_ms }) => repairHermesStatus(id, phase, observed_ms))
);

const finishHermesWorkingState = db.prepare(
  "UPDATE lifecycle_state SET phase = 'finished', pending = '[]' WHERE session_id = ? AND phase = 'working'"
);

/** Restore an earlier confirmed finish without replaying it or rewinding the event cursor. */
const restoreHermesTurnFinish = db.transaction((id, timestamp) =>
  finishHermesWorkingState.run(id).changes ? repairHermesStatus(id, "finished", timestamp) : null
);

function writeLifecycleEvent(event) {
  const sessionId = storageId(event);
  const agentId = sessionId + ":main";
  const session = stmts.getSession.get(sessionId);
  if (session && (session.provider !== event.provider || session.source !== "local")) return null;
  const agent = stmts.getAgent.get(agentId);
  if (agent && agent.session_id !== sessionId) return null;
  const receipt = createHash("sha256")
    .update(
      JSON.stringify(
        event.eventId
          ? [event.turnId, event.eventId]
          : [event.turnId, event.action, event.requestId, event.timestamp, event.tool]
      )
    )
    .digest("hex");
  if (hasEvent.get(sessionId, receipt)) return null;
  const state = getState.get(sessionId);
  const next = reduce(event, state, sessionId);
  if (!next) return null;

  const timestamp = new Date(event.timestamp).toISOString();
  const { sessionStatus, agentStatus, reason } = projectLifecycleStatus(event.provider, next.phase);
  const since = reason
    ? (session?.awaiting_reason === reason ? session.awaiting_input_since : null) || timestamp
    : null;
  const ended =
    sessionStatus === "active"
      ? null
      : completesAfterTurn(event.provider) &&
          event.action === "close" &&
          session?.status === sessionStatus
        ? session.ended_at || timestamp
        : timestamp;
  const label = LIFECYCLE_PROVIDERS[event.provider];
  const fallbackName = label + " · " + event.sessionId.slice(0, 12);
  const name =
    session?.name && session.name !== fallbackName ? session.name : event.title || fallbackName;
  putSession.run(
    sessionId,
    event.provider,
    name,
    sessionStatus,
    event.cwd,
    timestamp,
    timestamp,
    ended,
    since,
    reason
  );
  putAgent.run(
    agentId,
    sessionId,
    label,
    agentStatus,
    next.phase === "working" ? event.tool : null,
    timestamp,
    timestamp,
    ended,
    since,
    reason
  );
  claimEvent.run(sessionId, receipt);
  if (next.turn && next.turn !== state?.turn_id) claimEvent.run(sessionId, "turn:" + next.turn);
  putState.run(sessionId, next.turn, next.phase, event.timestamp, JSON.stringify(next.pending));

  const [eventType, summary] = ACTIONS[event.action];
  const data = JSON.stringify({
    provider: event.provider,
    action: event.action,
    turn_id: next.turn,
  });
  const inserted = stmts.insertEventAt.run(
    sessionId,
    agentId,
    eventType,
    event.tool,
    summary,
    data,
    timestamp
  );
  if (event.userInput) putUserInput.run(inserted.lastInsertRowid, sessionId, event.userInput);
  return {
    session: stmts.getSession.get(sessionId),
    agent: stmts.getAgent.get(agentId),
    sessionCreated: !session,
    agentCreated: !agent,
    event: {
      id: Number(inserted.lastInsertRowid),
      session_id: sessionId,
      agent_id: agentId,
      event_type: eventType,
      tool_name: event.tool,
      summary,
      data,
      created_at: timestamp,
    },
  };
}

function publishLifecycle(result) {
  if (!result) return;
  broadcast(result.sessionCreated ? "session_created" : "session_updated", result.session);
  if (result.agent)
    broadcast(result.agentCreated ? "agent_created" : "agent_updated", result.agent);
  if (result.event) broadcast("new_event", result.event);
}

const ingest = db.transaction(writeLifecycleEvent);

function ingestLifecycle(event) {
  const result = ingest(event);
  publishLifecycle(result);
  return Boolean(result);
}

module.exports = {
  ingestLifecycle,
  normalizeLifecycleEvent,
  nativeLifecycleSessionId,
  publishLifecycle,
  reconcileHermesTurnStatuses,
  restoreHermesTurnFinish,
  storageId,
  updateLifecycleNativeTitle,
  writeLifecycleEvent,
};
