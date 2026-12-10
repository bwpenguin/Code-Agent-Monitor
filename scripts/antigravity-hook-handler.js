#!/usr/bin/env node
// Forwards Antigravity desktop lifecycle metadata without changing hook policy.
// @author Son Nguyen <hoangson091104@gmail.com>

const { sendHook } = require("./hook-transport");
const { resolveHookIngestPorts } = require("../server/lib/server-info");

const ANTIGRAVITY_HOOK_EVENTS = [
  "SessionStart",
  "PreInvocation",
  "PreToolUse",
  "PostToolUse",
  "Stop",
];

const STOP_ERRORS = new Set([
  "ERROR",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
]);

function hookReply(kind) {
  if (kind === "PreToolUse") return { decision: "allow" };
  if (kind === "Stop") return { decision: "stop" };
  return {};
}

function antigravityEvent(data, now = Date.now()) {
  const id = data?.conversationId;
  const kind = data?.hookEventName;
  if (
    typeof id !== "string" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
    !ANTIGRAVITY_HOOK_EVENTS.includes(kind)
  )
    return null;

  // The global hook file is shared across products. Keep this adapter scoped
  // to desktop conversations using the documented transcript location.
  const transcript = typeof data.transcriptPath === "string" ? data.transcriptPath : "";
  if (
    !transcript
      .replace(/\\/g, "/")
      .toLowerCase()
      .endsWith(
        "/antigravity/brain/" + id.toLowerCase() + "/.system_generated/logs/transcript.jsonl"
      )
  )
    return null;

  let action;
  let requestId;
  if (kind === "SessionStart") action = "open";
  else if (kind === "PreInvocation") action = "step";
  else if (kind === "Stop") {
    if (data.terminationReason === "USER_CANCELED") action = "interrupt";
    else if (STOP_ERRORS.has(data.terminationReason)) action = "error";
    else if (data.fullyIdle === true) action = "finish";
    else return null;
  } else {
    const call = data.toolCall;
    if (
      call?.name !== "ask_question" ||
      typeof call.id !== "string" ||
      !call.id.trim() ||
      call.id.length > 220
    )
      return null;
    requestId = call.id;
    action = kind === "PreToolUse" ? "wait" : "resume";
  }
  return {
    provider: "antigravity",
    session_id: id,
    action,
    timestamp_ms: now,
    cwd: typeof data.cwd === "string" && data.cwd.length <= 2048 ? data.cwd : undefined,
    request_id: requestId,
    event_id: requestId ? action + ":" + requestId : undefined,
    tool: requestId ? "ask_question" : undefined,
  };
}

if (require.main === module) {
  const kind = process.argv[2];
  process.stdout.on("error", () => {});
  process.stdout.write(JSON.stringify(hookReply(kind)) + "\n");
  let input = "";
  const timeout = setTimeout(() => process.exit(0), 2400);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (input.length > 1024 * 1024) process.exit(0);
  });
  process.stdin.on("end", async () => {
    try {
      const data = JSON.parse(input.replace(/^\uFEFF/, ""));
      const event = data?.hookEventName === kind ? antigravityEvent(data) : null;
      if (event) await sendHook(resolveHookIngestPorts, "/api/hooks/lifecycle", event);
    } catch {
      // An unavailable dashboard must never abort the conversation.
    } finally {
      clearTimeout(timeout);
    }
  });
  process.stdin.on("error", () => clearTimeout(timeout));
}

module.exports = { ANTIGRAVITY_HOOK_EVENTS, antigravityEvent, hookReply };
