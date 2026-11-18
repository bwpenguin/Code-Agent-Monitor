/**
 * @file Cordis bridge for DSH session events. Delivers lifecycle metadata to the dashboard.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import transport from "./hook-transport.js";
import serverInfo from "../server/lib/server-info.js";

export const name = "ccam-dsh";
export const inject = ["sessions"];

export function createDshBridge({
  send = (event) =>
    transport.sendHook(serverInfo.resolveHookIngestPorts, "/api/hooks/lifecycle", event),
  now = Date.now,
} = {}) {
  const active = new Map();
  const questions = new Map();
  let queue = Promise.resolve();
  let queued = 0;
  let disposed = false;

  function enqueue(event, preceding = null) {
    if (disposed || queued >= 512) return;
    queued++;
    queue = queue
      .then(async () => {
        if (preceding) await send(preceding);
        await send(event);
      })
      .catch(() => {})
      .finally(() => queued--);
  }

  function onEvent(session, event) {
    const sessionId = session?.id;
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 240) return;
    const data = event?.data ?? {};
    const type = event?.type;
    const current = active.get(sessionId);
    const turnId = Number.isSafeInteger(data.turn) ? String(data.turn) : current?.turn_id;
    if (!turnId) return;
    if (current && Number(turnId) < Number(current.turn_id)) return;
    const timestamp = now();
    const base = {
      provider: "dsh",
      session_id: sessionId,
      turn_id: turnId,
      cwd: session.header?.cwd,
      timestamp_ms: timestamp,
    };
    if (type === "turn/start") {
      if (current?.turn_id === turnId) return;
      const start = { ...base, action: "start" };
      active.set(sessionId, start);
      questions.delete(sessionId);
      enqueue(start);
      return;
    }

    if (current && current.turn_id !== turnId) return;
    let action;
    let requestId;
    if (type === "approval/asked" || type === "approval/decided") {
      action = type === "approval/asked" ? "wait" : "resume";
      requestId = typeof data.id === "string" && data.id ? "approval:" + data.id : null;
    } else if (type === "tool/call" && data.name === "ask_user_question") {
      if (typeof data.callId !== "string" || !data.callId) return;
      const calls = questions.get(sessionId) ?? new Set();
      calls.add(data.callId);
      questions.set(sessionId, calls);
      action = "wait";
      requestId = "question:" + data.callId;
    } else if (
      type === "tool/result" &&
      questions.get(sessionId)?.delete(data.message?.toolCallId)
    ) {
      action = "resume";
      requestId = "question:" + data.message.toolCallId;
    } else if (type === "turn/end") {
      action =
        data.reason?.kind === "completed"
          ? "finish"
          : data.reason?.kind === "aborted"
            ? "interrupt"
            : "error";
    } else {
      return;
    }
    if ((action === "wait" || action === "resume") && !requestId) return;
    const start = current ?? { ...base, action: "start" };
    if (type === "turn/end") {
      active.delete(sessionId);
      questions.delete(sessionId);
    } else {
      active.set(sessionId, start);
    }
    enqueue(
      {
        ...base,
        action,
        request_id: requestId,
        event_id: Number.isSafeInteger(event.seq) && event.seq >= 0 ? String(event.seq) : undefined,
      },
      start
    );
  }

  function onDispose(session) {
    const sessionId = session?.id;
    if (typeof sessionId !== "string" || !sessionId) return;
    const current = active.get(sessionId);
    active.delete(sessionId);
    questions.delete(sessionId);
    enqueue(
      { provider: "dsh", session_id: sessionId, action: "close", timestamp_ms: now() },
      current
    );
  }

  return {
    onEvent,
    onDispose,
    idle: () => queue,
    stop: () => {
      disposed = true;
    },
  };
}

export function apply(ctx) {
  const bridge = createDshBridge();
  ctx.on("session/event", (session, event) => bridge.onEvent(session, event));
  ctx.on("session/disposed", (session) => bridge.onDispose(session));
  ctx.effect(() => () => bridge.stop(), "Code Agent Monitor DSH bridge");
}
