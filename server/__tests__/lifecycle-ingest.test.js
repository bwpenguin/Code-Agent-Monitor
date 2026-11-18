/**
 * @file Exercises the lifecycle hook, SQLite state, WebSocket frames, and local adapter replays.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdtempSync, writeFileSync, appendFileSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { before, after, test } = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const WebSocket = require("ws");

const root = mkdtempSync(path.join(os.tmpdir(), "ccam-lifecycle-"));
process.env.DASHBOARD_DB_PATH = path.join(root, "dashboard.db");
process.env.DASHBOARD_DATA_DIR = root;
process.env.DASHBOARD_HOOK_TOKEN = "lifecycle-test-hook";
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp } = require("../index");
const { initWebSocket, closeWebSocket } = require("../websocket");
const { db, stmts } = require("../db");
const { storageId } = require("../lib/lifecycle-ingest");
const { pollHermesEvents } = require("../lib/hermes-lifecycle");
const { codeBuddyEvent } = require("../../scripts/codebuddy-hook-handler");
const { mergeCodeBuddyHooks } = require("../../scripts/install-codebuddy-hooks");

let server;
let origin;
let now = Date.now() - 30_000;
const tick = () => ++now;
const id = (provider, sessionId) => storageId({ provider, sessionId });
const session = (provider, sid) => stmts.getSession.get(id(provider, sid));

before(async () => {
  server = require("node:http").createServer(createApp());
  initWebSocket(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
});

after(async () => {
  closeWebSocket();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(root, { recursive: true, force: true });
});

async function post(event, token = "lifecycle-test-hook") {
  return fetch(origin + "/api/hooks/lifecycle", {
    method: "POST",
    headers: { "content-type": "application/json", "x-ccam-hook-token": token },
    body: JSON.stringify(event),
  });
}

async function ingest(event) {
  const response = await post(event);
  assert.equal(response.status, 200);
  return (await response.json()).applied;
}

test("persists isolated provider sessions, resolves multiple requests and ignores replay or stale turns", async () => {
  const ws = new WebSocket(origin.replace("http:", "ws:") + "/ws");
  try {
    await once(ws, "open");
    const nextFrame = once(ws, "message");
    const event = (action, extra = {}) => ({
      provider: "dsh",
      session_id: "shared",
      turn_id: "1",
      action,
      timestamp_ms: tick(),
      ...extra,
    });
    const start = event("start", { event_id: "start", prompt: "discard me" });
    assert.equal((await post(start, "bad-token")).status, 401);
    assert.equal((await post(event("wait"))).status, 400);
    assert.equal(await ingest(start), true);
    const [raw] = await nextFrame;
    const frame = JSON.parse(raw);
    assert.equal(frame.type, "session_created");
    assert.equal(frame.data.id, id("dsh", "shared"));
    assert.deepEqual(frame.data, JSON.parse(JSON.stringify(session("dsh", "shared"))));
    assert.equal(await ingest({ ...start, timestamp_ms: tick() }), false);
    assert.equal(await ingest(event("wait", { request_id: "x" })), true);
    const since = session("dsh", "shared").awaiting_input_since;
    assert.equal(await ingest(event("wait", { request_id: "y" })), true);
    assert.equal(await ingest(event("resume", { request_id: "x" })), true);
    assert.equal(session("dsh", "shared").awaiting_input_since, since);
    assert.equal(await ingest(event("resume", { request_id: "y" })), true);
    assert.equal(session("dsh", "shared").awaiting_input_since, null);
    assert.equal(await ingest(event("finish")), true);
    assert.equal(session("dsh", "shared").awaiting_reason, "stop");
    assert.equal(await ingest(event("start", { turn_id: "2" })), true);
    assert.equal(await ingest(event("finish")), false);
    assert.equal(await ingest(event("start", { event_id: "another-receipt" })), false);
    assert.equal(session("dsh", "shared").awaiting_reason, null);
    assert.equal(await ingest(event("error", { turn_id: "2" })), true);
    assert.equal(await ingest(event("close", { turn_id: "2" })), true);
    assert.equal(session("dsh", "shared").status, "error");
    assert.equal(stmts.listEventsBySession.all(id("dsh", "shared"))[1].event_type, "APIError");
    assert.equal(await ingest(event("start", { provider: "codebuddy" })), true);
    assert.notEqual(session("dsh", "shared").id, session("codebuddy", "shared").id);
    const listing = await fetch(origin + "/api/sessions?provider=dsh").then((res) => res.json());
    assert.ok(listing.sessions.some((row) => row.id === id("dsh", "shared")));
    assert.ok(listing.sessions.every((row) => row.provider === "dsh"));
    const transcript = await fetch(
      origin + "/api/sessions/" + id("dsh", "shared") + "/transcripts"
    ).then((res) => res.json());
    assert.deepEqual(transcript, { transcripts: [] });
    assert.ok(
      stmts.listEventsBySession
        .all(id("dsh", "shared"))
        .every((entry) => !entry.data.includes("discard me"))
    );
  } finally {
    ws.terminate();
  }
});

test("Hermes tails complete records, filters exact child IDs and resumes after a rewritten log", async () => {
  const file = path.join(root, "hermes.jsonl");
  const native = new DatabaseSync(path.join(root, "state.db"));
  native.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT)");
  native.exec("INSERT INTO sessions VALUES ('child', 'subagent', 'local-parent')");
  const parent = (event, fields = {}) => ({
    event,
    session_id: "local-parent",
    ts: tick() / 1000,
    ...fields,
  });
  const line = (event) => JSON.stringify(event) + "\n";
  const start = parent("start");
  const wait = parent("wait", { session_id: "agent:main:local:dm:local-parent", call_id: "perm" });
  writeFileSync(
    file,
    line(start) + line(parent("start", { session_id: "child" })) + JSON.stringify(wait)
  );
  const poll = () => pollHermesEvents({ file, hermesHome: root, startTime: 0 });
  assert.equal(await poll(), 1);
  assert.equal(session("hermes", "child"), undefined);
  assert.equal(session("hermes", "local-parent").awaiting_reason, null);
  appendFileSync(file, "\n");
  assert.equal(await poll(), 1);
  assert.equal(session("hermes", "local-parent").awaiting_reason, "notification");
  assert.equal(await poll(), 0);
  appendFileSync(
    file,
    line(parent("resolve", { call_id: "perm" })) +
      line(parent("done", { turn_id: "h1" })) +
      line(parent("end"))
  );
  assert.equal(await poll(), 2);
  assert.equal(session("hermes", "local-parent").awaiting_reason, "stop");
  const next = parent("step", { tool: "run" });
  writeFileSync(file, line(next));
  assert.equal(await poll(), 1);
  assert.equal(session("hermes", "local-parent").awaiting_reason, null);
  assert.equal(await poll(), 0);
  native.close();
});

test("CodeBuddy handles unanswered question payloads and merges its own settings entries only", async () => {
  const input = {
    client: "VSCode",
    session_id: "ide",
    generation_id: "g1",
    tool_name: "ask_followup_question",
    tool_input: { question: "private" },
  };
  const report = (kind, fields = {}) =>
    codeBuddyEvent({ ...input, ...fields, hook_event_name: kind }, tick());
  assert.equal(await ingest(report("UserPromptSubmit")), true);
  const waiting = report("PreToolUse");
  assert.equal(waiting.action, "wait");
  assert.ok(!JSON.stringify(waiting).includes("private"));
  assert.equal(await ingest(waiting), true);
  assert.equal(
    report("PostToolUse", {
      tool_response: '{"result":{"type":"multi_question_result","answers":{}}}',
    }),
    null
  );
  assert.equal(await ingest(report("Stop")), false);
  const answer = report("PostToolUse", { tool_response: { answers: { q: "private" } } });
  assert.equal(answer.request_id, waiting.request_id);
  assert.equal(await ingest(answer), true);
  assert.equal(await ingest(report("SessionEnd")), true);
  assert.equal(session("codebuddy", "ide").status, "completed");

  const existing = { matcher: "custom", hooks: [{ type: "command", command: "other.js" }] };
  const config = { hooks: { Stop: [existing] } };
  const command = 'node "dir with spaces/codebuddy-hook-handler.js"';
  mergeCodeBuddyHooks(config, command);
  mergeCodeBuddyHooks(config, command);
  assert.equal(config.hooks.Stop.length, 2);
  mergeCodeBuddyHooks(config, command, true);
  assert.deepEqual(config.hooks.Stop, [existing]);
});

test("DSH bridge emits only metadata and closes an idle session after finishing its turn", async () => {
  const { createDshBridge } = await import("../../scripts/dsh-lifecycle-plugin.mjs");
  const events = [];
  const bridge = createDshBridge({ send: (event) => events.push(event), now: tick });
  const s = { id: "bridge", header: { cwd: root } };
  bridge.onEvent(s, { type: "turn/start", data: { turn: 1, input: "private" }, seq: 1 });
  bridge.onEvent(s, { type: "approval/asked", data: { id: "a", command: "private" }, seq: 2 });
  bridge.onEvent(s, { type: "approval/decided", data: { id: "a" }, seq: 3 });
  bridge.onEvent(s, {
    type: "tool/call",
    data: { name: "ask_user_question", callId: "q" },
    seq: 4,
  });
  bridge.onEvent(s, {
    type: "tool/result",
    data: { message: { toolCallId: "q", content: "private" } },
    seq: 5,
  });
  bridge.onEvent(s, { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } }, seq: 6 });
  bridge.onDispose(s);
  await bridge.idle();
  assert.ok(!JSON.stringify(events).includes("private"));
  const applied = [];
  for (const event of events) {
    if (await ingest(event)) applied.push(event.action);
  }
  assert.deepEqual(applied, ["start", "wait", "resume", "wait", "resume", "finish", "close"]);
  assert.equal(session("dsh", "bridge").status, "completed");
});
