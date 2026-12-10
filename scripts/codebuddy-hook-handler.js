#!/usr/bin/env node
// Reports CodeBuddy IDE and VS Code lifecycle metadata from command hooks.
// @author Son Nguyen <hoangson091104@gmail.com>

const { createHash } = require("node:crypto");
const { sendHook } = require("./hook-transport");
const { resolveHookIngestPorts } = require("../server/lib/server-info");

const CLIENTS = new Set(["codebuddyide", "codebuddy", "vscode"]);
const QUESTIONS = new Set(["ask_followup_question", "ask_user_question", "askuserquestion"]);
const ACTIONS = {
  SessionStart: "open",
  UserPromptSubmit: "start",
  PreToolUse: "step",
  Stop: "finish",
  SessionEnd: "close",
};

function questionId(data) {
  // Some IDE builds omit the tool-use ID. A digest of the input pairs pre/post
  // without collecting the question text or sending the raw arguments.
  if (typeof data.tool_use_id === "string" && data.tool_use_id) return data.tool_use_id;
  if (data.tool_input == null) return null;
  return "input:" + createHash("sha256").update(JSON.stringify(data.tool_input)).digest("hex");
}

function isPending(response) {
  if (typeof response === "string") {
    try {
      return isPending(JSON.parse(response));
    } catch {
      return /^\s*(pending|unanswered|waiting)\b/i.test(response);
    }
  }
  if (!response || typeof response !== "object") return false;
  if (response.type === "multi_question_result" || Object.hasOwn(response, "answers")) {
    const answers = response.answers;
    return (
      !answers ||
      Object.values(answers).every(
        (value) => value == null || value === "" || (Array.isArray(value) && !value.length)
      )
    );
  }
  return (
    response.answered === false ||
    response.pending === true ||
    ["pending", "unanswered", "waiting"].includes(response.status) ||
    isPending(response.result)
  );
}

function codeBuddyEvent(data, now = Date.now()) {
  if (
    !data ||
    !CLIENTS.has(String(data.client).toLowerCase()) ||
    typeof data.session_id !== "string" ||
    !data.session_id
  )
    return null;
  const kind = data.hook_event_name;
  const tool = typeof data.tool_name === "string" ? data.tool_name : undefined;
  const question = QUESTIONS.has(tool?.toLowerCase());
  let action = Object.hasOwn(ACTIONS, kind) ? ACTIONS[kind] : null;
  let requestId;
  if (question && (kind === "PreToolUse" || kind === "PostToolUse")) {
    requestId = questionId(data);
    if (!requestId || (kind === "PostToolUse" && isPending(data.tool_response))) return null;
    action = kind === "PreToolUse" ? "wait" : "resume";
  }
  if (kind === "Stop" && data.stop_reason === "error") action = "error";
  if (kind === "Stop" && ["interrupted", "aborted", "cancelled"].includes(data.stop_reason))
    action = "interrupt";
  if (!action) return null;
  const timestamp =
    typeof data.timestamp === "string" ? Date.parse(data.timestamp) : data.timestamp;
  const timestampMs =
    Number.isFinite(timestamp) && timestamp > 0
      ? Math.round(timestamp < 1e11 ? timestamp * 1000 : timestamp)
      : now;
  const turnId =
    action !== "open" && action !== "close" && typeof data.generation_id === "string"
      ? data.generation_id
      : undefined;
  return {
    provider: "codebuddy",
    session_id: data.session_id,
    turn_id: turnId,
    action,
    request_id: requestId,
    event_id:
      typeof data.tool_use_id === "string" && data.tool_use_id
        ? action + ":" + data.tool_use_id
        : undefined,
    timestamp_ms: timestampMs,
    cwd: data.cwd,
    tool,
    user_input:
      kind === "UserPromptSubmit" && typeof data.prompt === "string" ? data.prompt : undefined,
  };
}

if (require.main === module) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (input.length > 1024 * 1024) process.exit(0);
  });
  process.stdin.on("end", async () => {
    try {
      const event = codeBuddyEvent(JSON.parse(input));
      if (event) await sendHook(resolveHookIngestPorts, "/api/hooks/lifecycle", event);
    } catch {
      // Monitoring must not change the outcome of the client's hook.
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2500).unref();
}

module.exports = { ACTIONS, codeBuddyEvent };
