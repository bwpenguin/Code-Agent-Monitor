#!/usr/bin/env node
// Forwards WorkBuddy desktop lifecycle events without forwarding tool inputs or transcripts.
// @author Son Nguyen <hoangson091104@gmail.com>

const { createHash } = require("node:crypto");
const { sendHook } = require("./hook-transport");
const { resolveHookIngestPorts } = require("../server/lib/server-info");

const HOOK_ACTIONS = {
  SessionStart: "open",
  SessionEnd: "close",
  UserPromptSubmit: "start",
  PreToolUse: "step",
  PostToolUse: "resume",
  PostToolUseFailure: "resume",
  PermissionRequest: "wait",
  Stop: "finish",
};
const QUESTION_TOOL =
  /(?:^|[._])(?:request_user_input(?:_async)?|ask_user_question|AskUserQuestion|RequestUserInput)$/i;
const INTERRUPT_REASONS = new Set([
  "abort",
  "aborted",
  "cancelled",
  "canceled",
  "interrupted",
  "user_cancelled",
]);

function cleanText(value, limit) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text && text.length <= limit ? text : undefined;
}

function hookTimestamp(value, now) {
  if (value == null || value === "") return now;
  const number = Number(value);
  const parsed = Number.isFinite(number)
    ? number < 1e11
      ? number * 1000
      : number
    : Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : now;
}

function requestKey(data, tool, callId) {
  if (callId) return callId;
  const explicit = cleanText(data.request_id ?? data.requestId, 240);
  if (explicit) return explicit;
  const input = data.tool_input ?? data.toolInput;
  if (!tool || input == null) return undefined;
  // Older hooks only supply tool input. Pair equivalent payloads with a hash.
  return (
    "tool:" +
    createHash("sha256")
      .update(JSON.stringify([tool, input]))
      .digest("hex")
  );
}

function workBuddyEvent(data, edition = "domestic", now = Date.now()) {
  if (!data || typeof data !== "object") return null;
  const sessionId = cleanText(data.session_id ?? data.sessionId, 226);
  const kind = data.hook_event_name ?? data.hookEventName;
  if (!sessionId || typeof kind !== "string" || !Object.hasOwn(HOOK_ACTIONS, kind)) return null;

  const tool = cleanText(data.tool_name ?? data.toolName, 160);
  const callId = cleanText(data.tool_use_id ?? data.toolUseId ?? data.tool_call_id, 240);
  let action = HOOK_ACTIONS[kind];
  const asyncQuestion = /request_user_input_async$/i.test(tool || "");
  if (kind === "PreToolUse" && QUESTION_TOOL.test(tool || "")) action = "wait";
  if (kind === "PostToolUse" && asyncQuestion) return null;
  if (kind === "Stop") {
    const reason = String(data.stop_reason ?? data.stopReason ?? "").toLowerCase();
    if (INTERRUPT_REASONS.has(reason) || data.interrupted === true) action = "interrupt";
    else if (reason === "error" || reason === "api_error" || data.failed === true) action = "error";
  }

  let requestId;
  if (action === "wait" || action === "resume") {
    requestId = requestKey(data, tool, callId);
    if (!requestId) return null;
    if (asyncQuestion) requestId = "async:" + createHash("sha256").update(requestId).digest("hex");
  }
  const eventKey = cleanText(data.event_id ?? data.eventId, 240) || callId;
  // The same tool produces several hook types. Their receipts must differ.
  const eventId = eventKey
    ? action + ":" + createHash("sha256").update(eventKey).digest("hex")
    : undefined;
  return {
    provider: "workbuddy",
    session_id: edition === "international" ? "international:" + sessionId : sessionId,
    action,
    turn_id:
      action === "open" || action === "close"
        ? undefined
        : cleanText(data.turn_id ?? data.turnId ?? data.generation_id, 240),
    request_id: requestId,
    event_id: eventId,
    timestamp_ms: Number.isSafeInteger(data.timestamp_ms)
      ? data.timestamp_ms
      : hookTimestamp(data.timestamp, now),
    cwd: cleanText(data.cwd, 2048),
    tool,
    title: cleanText(data.session_title ?? data.sessionTitle, 240),
  };
}

if (require.main === module) {
  // The desktop expects JSON output even when the dashboard is down.
  process.stdout.on("error", () => {});
  process.stdout.write("{}\n");
  let input = "";
  const timeout = setTimeout(() => process.exit(0), 2500);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (input.length > 1024 * 1024) process.exit(0);
  });
  process.stdin.on("end", async () => {
    try {
      const event = workBuddyEvent(JSON.parse(input), process.argv[2]);
      if (event) await sendHook(resolveHookIngestPorts, "/api/hooks/lifecycle", event);
    } catch {
      // Monitoring never approves, denies or interrupts the original action.
    } finally {
      clearTimeout(timeout);
    }
  });
  process.stdin.on("error", () => clearTimeout(timeout));
}

module.exports = { WORKBUDDY_HOOK_EVENTS: Object.keys(HOOK_ACTIONS), workBuddyEvent };
