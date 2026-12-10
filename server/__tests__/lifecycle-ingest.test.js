/**
 * @file Exercises the lifecycle hook, SQLite state, WebSocket frames, and local adapter replays.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, writeFileSync, appendFileSync, rmSync } = require("node:fs");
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
const { initWebSocket, closeWebSocket, broadcast } = require("../websocket");
const { db, stmts } = require("../db");
const { reconcileHermesTurnStatuses, storageId } = require("../lib/lifecycle-ingest");
const { pollHermesEvents } = require("../lib/hermes-lifecycle");
const { refreshWorkBuddyTitles } = require("../lib/workbuddy-titles");
const { codeBuddyEvent } = require("../../scripts/codebuddy-hook-handler");
const { mergeCodeBuddyHooks } = require("../../scripts/install-codebuddy-hooks");
const { workBuddyEvent } = require("../../scripts/workbuddy-hook-handler");
const { mergeWorkBuddyHooks } = require("../../scripts/install-workbuddy-hooks");
const { antigravityEvent, hookReply } = require("../../scripts/antigravity-hook-handler");
const { mergeAntigravityHooks } = require("../../scripts/install-antigravity-hooks");
const { refreshAntigravityMetadata } = require("../lib/antigravity-sync");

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
  const finished = session("hermes", "local-parent");
  assert.equal(finished.status, "completed");
  assert.equal(finished.awaiting_reason, null);
  assert.ok(finished.ended_at);
  const next = parent("step", { tool: "run" });
  writeFileSync(file, line(next));
  assert.equal(await poll(), 1);
  const continued = session("hermes", "local-parent");
  assert.equal(continued.id, finished.id);
  assert.equal(continued.status, "active");
  assert.equal(continued.ended_at, null);
  assert.equal(continued.awaiting_reason, null);
  assert.equal(await poll(), 0);
  native.close();
});

test("Hermes ignores background tool hooks after a confirmed answer and repairs a stale Working card", async () => {
  const home = mkdtempSync(path.join(root, "hermes-post-turn-"));
  const file = path.join(home, "hermes.jsonl");
  const native = new DatabaseSync(path.join(home, "state.db"));
  native.exec(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT); " +
      "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, timestamp REAL, " +
      "finish_reason TEXT, content TEXT, tool_calls TEXT, display_kind TEXT)"
  );
  const sid = "hermes-post-turn";
  native.prepare("INSERT INTO sessions VALUES (?, 'local', NULL)").run(sid);
  const message = native.prepare(
    "INSERT INTO messages (session_id, role, timestamp, finish_reason, content) VALUES (?, ?, ?, ?, ?)"
  );
  const line = (event, fields = {}) =>
    JSON.stringify({ event, session_id: sid, ts: tick() / 1000, ...fields }) + "\n";
  const poll = () => pollHermesEvents({ file, hermesHome: home, startTime: 0 });
  try {
    writeFileSync(file, line("start") + line("done", { turn_id: "first" }));
    await poll();
    const completed = session("hermes", sid);
    assert.equal(completed.status, "completed");

    // With no native reply yet, the legacy hook still supports an implicit start.
    appendFileSync(file, line("step", { tool: "skills_list" }));
    await poll();
    assert.equal(session("hermes", sid).status, "active");
    const history = stmts.listEventsBySession.all(completed.id);
    message.run(sid, "assistant", Date.parse(completed.ended_at) / 1000, "stop", "Final response.");
    assert.equal(await poll(), 1);
    assert.equal(session("hermes", sid).status, "completed");
    assert.equal(session("hermes", sid).ended_at, completed.ended_at);
    assert.equal(stmts.getAgent.get(completed.id + ":main").status, "completed");
    assert.equal(stmts.getAgent.get(completed.id + ":main").current_tool, null);
    assert.deepEqual(stmts.listEventsBySession.all(completed.id), history);

    appendFileSync(file, line("step", { tool: "skill_manage" }));
    assert.equal(await poll(), 0);
    assert.deepEqual(stmts.listEventsBySession.all(completed.id), history);

    // A real follow-up can invoke the exact same tool after a new user message.
    message.run(sid, "user", tick() / 1000, null, "Update a skill.");
    appendFileSync(file, line("step", { tool: "skill_manage" }));
    assert.equal(await poll(), 1);
    assert.equal(session("hermes", sid).status, "active");
    assert.equal(session("hermes", sid).ended_at, null);

    const replyAt = tick();
    message.run(sid, "assistant", replyAt / 1000, "stop", "Second response.");
    appendFileSync(file, line("done", { turn_id: "second" }));
    await poll();
    assert.equal(session("hermes", sid).status, "completed");
    appendFileSync(file, line("start") + line("step", { tool: "skill_view" }));
    await poll();
    assert.equal(session("hermes", sid).status, "active", "a newer explicit start wins");
    appendFileSync(file, line("wait", { call_id: "new-approval" }));
    await poll();
    assert.equal(session("hermes", sid).awaiting_reason, "notification");
    assert.equal(await poll(), 0);
  } finally {
    native.close();
  }
});

test("Hermes waits only for pending input and reuses a completed card on the next prompt", async () => {
  const sid = "hermes-turn-status";
  const emit = (action, fields = {}) =>
    ingest({
      provider: "hermes",
      session_id: sid,
      action,
      timestamp_ms: tick(),
      ...fields,
    });
  const get = () => session("hermes", sid);
  assert.equal(await emit("open"), true);
  assert.equal(get().status, "active");
  assert.equal(get().awaiting_reason, null);
  await emit("start", { turn_id: "first" });
  await emit("wait", { request_id: "approval" });
  await emit("wait", { request_id: "choice" });
  const since = get().awaiting_input_since;
  assert.equal(get().awaiting_reason, "notification");
  await emit("resume", { request_id: "approval" });
  assert.equal(get().awaiting_input_since, since);
  await emit("resume", { request_id: "choice" });
  assert.equal(get().awaiting_reason, null);
  await emit("finish", { turn_id: "first" });
  const completed = get();
  assert.equal(completed.status, "completed");
  assert.equal(stmts.getAgent.get(completed.id + ":main").status, "completed");
  const page = await fetch(
    origin + "/api/sessions?monitoring=true&provider=hermes&status=completed"
  );
  assert.ok((await page.json()).sessions.some(({ id }) => id === completed.id));
  await emit("close");
  assert.equal(await emit("open"), false);
  assert.equal(get().ended_at, completed.ended_at);
  assert.equal(await emit("start", { turn_id: "next" }), true);
  assert.equal(get().id, completed.id);
  assert.equal(get().status, "active");
  assert.equal(get().ended_at, null);
  await emit("interrupt", { turn_id: "next" });
  assert.equal(get().status, "abandoned");
  assert.equal(get().awaiting_reason, null);
  await emit("close");
  assert.equal(get().status, "abandoned");
});

test("Hermes upgrades previous waiting rows without revealing hidden sessions or creating events", async () => {
  const sid = "hermes-old-wait";
  for (const action of ["start", "finish"]) {
    await ingest({ provider: "hermes", session_id: sid, action, timestamp_ms: tick() });
  }
  const before = session("hermes", sid);
  stmts.hideMonitoredSession.run(before.id);
  stmts.reactivateSession.run(before.id);
  stmts.setSessionAwaitingInput.run(before.ended_at, "stop", before.id);
  stmts.setAgentAwaitingInput.run(before.ended_at, "stop", before.id + ":main");
  const oldRow = session("hermes", sid);
  const history = stmts.listEventsBySession.all(before.id);
  const [repair] = reconcileHermesTurnStatuses();
  assert.equal(repair.session.status, "completed");
  assert.equal(repair.session.ended_at, before.ended_at);
  assert.equal(repair.session.updated_at, oldRow.updated_at);
  assert.equal(repair.session.awaiting_reason, null);
  assert.equal(repair.agent.awaiting_reason, null);
  assert.ok(stmts.isMonitorSessionHidden.get(before.id));
  assert.deepEqual(stmts.listEventsBySession.all(before.id), history);
  assert.deepEqual(reconcileHermesTurnStatuses(), []);
});

test("WorkBuddy refreshes existing cards with exact local titles across both desktop editions", async () => {
  const home = path.join(root, "workbuddy-title-test");
  function createNativeDb(folder) {
    const dir = path.join(home, folder);
    mkdirSync(dir, { recursive: true });
    const native = new DatabaseSync(path.join(dir, "workbuddy.db"));
    native.exec(
      "CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, custom_title TEXT, deleted_at INTEGER)"
    );
    return native;
  }
  const domestic = createNativeDb(".workbuddy");
  const international = createNativeDb(".workbuddy-ai");
  try {
    const sid = "title-test-shared";
    const intl = "international:" + sid;
    const deleted = "title-test-deleted";
    for (const session_id of [sid, intl, deleted]) {
      assert.equal(
        await ingest({
          provider: "workbuddy",
          action: "start",
          session_id,
          timestamp_ms: tick(),
        }),
        true
      );
    }
    const before = session("workbuddy", sid);
    const hiddenResponse = await fetch(
      origin + "/api/sessions/" + encodeURIComponent(before.id) + "/hide",
      { method: "POST" }
    );
    assert.equal(hiddenResponse.status, 200);
    const eventsBefore = db
      .prepare("SELECT count(*) AS total FROM events WHERE session_id = ?")
      .get(before.id).total;
    domestic
      .prepare("INSERT INTO sessions VALUES (?, ?, ?, NULL)")
      .run(sid, "自动标题", "原始会话名称");
    international
      .prepare("INSERT INTO sessions VALUES (?, ?, ?, NULL)")
      .run(sid, "International title", "  ");
    domestic.prepare("INSERT INTO sessions VALUES (?, ?, NULL, ?)").run(deleted, "Deleted", tick());
    domestic
      .prepare("INSERT INTO sessions VALUES (?, ?, NULL, NULL)")
      .run("workbuddy-unobserved", "Outside the dashboard");

    const ws = new WebSocket(origin.replace("http:", "ws:") + "/ws");
    try {
      await once(ws, "open");
      const updated = once(ws, "message");
      assert.equal(refreshWorkBuddyTitles({ home }), 2);
      const [message] = await updated;
      const frame = JSON.parse(message);
      assert.equal(frame.type, "session_updated");
      assert.equal(frame.data.name, "原始会话名称");
      assert.equal(frame.data.monitor_hidden, true);
    } finally {
      ws.close();
    }
    const page = await fetch(origin + "/api/sessions?provider=workbuddy");
    assert.ok(
      (await page.json()).sessions.some(
        (row) => row.id === before.id && row.name === "原始会话名称"
      )
    );
    assert.equal(session("workbuddy", sid).updated_at, before.updated_at);
    assert.equal(session("workbuddy", sid).status, before.status);
    assert.equal(
      db.prepare("SELECT count(*) AS total FROM events WHERE session_id = ?").get(before.id).total,
      eventsBefore
    );
    assert.ok(stmts.isMonitorSessionHidden.get(before.id));
    assert.equal(session("workbuddy", intl).name, "International title");
    assert.match(session("workbuddy", deleted).name, /^WorkBuddy · /);
    assert.equal(session("workbuddy", "workbuddy-unobserved"), undefined);

    domestic.prepare("UPDATE sessions SET custom_title = ? WHERE id = ?").run("改名后的标题", sid);
    assert.equal(refreshWorkBuddyTitles({ home }), 1);
    assert.equal(session("workbuddy", sid).name, "改名后的标题");
    assert.equal(refreshWorkBuddyTitles({ home }), 0);
    const rename = await fetch(origin + "/api/sessions/" + encodeURIComponent(before.id), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Dashboard title" }),
    });
    assert.equal(rename.status, 200);
    assert.equal(refreshWorkBuddyTitles({ home }), 0);
    assert.equal(session("workbuddy", sid).name, "Dashboard title");
  } finally {
    domestic.close();
    international.close();
  }
});

test("WorkBuddy maps native desktop hooks into its own sessions and statuses", async () => {
  const sid = "workbuddy-shared";
  const raw = (kind, extra = {}) => ({
    session_id: sid,
    hook_event_name: kind,
    timestamp_ms: tick(),
    ...extra,
  });
  const emit = (kind, extra) => ingest(workBuddyEvent(raw(kind, extra)));
  const get = () => session("workbuddy", sid);

  assert.equal(await emit("SessionStart"), true);
  assert.equal(get().awaiting_reason, null);
  assert.equal(
    await emit("UserPromptSubmit", { session_title: "Native WorkBuddy title", prompt: "not sent" }),
    true
  );
  assert.equal(get().name, "Native WorkBuddy title");

  const key = { turn_id: "first", tool_name: "Bash", tool_use_id: "tool-1" };
  assert.equal(await emit("PreToolUse", key), true);
  assert.equal(await emit("PermissionRequest", key), true);
  assert.equal(get().awaiting_reason, "notification");
  assert.equal(await emit("PostToolUse", { ...key, tool_use_id: "unrelated" }), false);
  assert.equal(await emit("PostToolUse", key), true);
  assert.equal(get().awaiting_reason, null);

  const question = {
    turn_id: "first",
    tool_name: "mcp__user__request_user_input",
    tool_input: { questions: [{ question: "not sent" }] },
  };
  const waiting = workBuddyEvent(raw("PreToolUse", question));
  assert.equal(waiting.action, "wait");
  assert.ok(waiting.request_id);
  assert.doesNotMatch(JSON.stringify(waiting), /not sent/);
  assert.equal(await ingest(waiting), true);
  const answer = workBuddyEvent(raw("PostToolUse", { ...question, tool_response: "not sent" }));
  assert.equal(answer.request_id, waiting.request_id);
  assert.equal(await ingest(answer), true);

  assert.equal(await emit("Stop", { turn_id: "first" }), true);
  assert.equal(get().status, "completed");
  assert.equal(get().awaiting_reason, null);
  assert.equal(await emit("SessionStart"), false);

  const page = await fetch(
    origin + "/api/sessions?provider=workbuddy&monitoring=1&status=completed"
  );
  const completed = (await page.json()).sessions;
  assert.ok(completed.some(({ id, provider }) => id === get().id && provider === "workbuddy"));

  assert.equal(await emit("UserPromptSubmit", { turnId: "second" }), true);
  assert.equal(get().status, "active");
  assert.equal(get().ended_at, null);
  assert.equal(await emit("Stop", { turnId: "first" }), false);
  assert.equal(await emit("Stop", { turnId: "second", stop_reason: "interrupted" }), true);
  assert.equal(get().status, "abandoned");
  assert.equal(await emit("SessionEnd"), true);
  assert.equal(get().status, "abandoned");

  const global = workBuddyEvent(raw("UserPromptSubmit"), "international");
  assert.notEqual(global.session_id, sid);
  assert.equal(await ingest(global), true);
  assert.notEqual(session("workbuddy", global.session_id).id, get().id);
});

test("WorkBuddy keeps an asynchronous choice pending after the tool acknowledgement", async () => {
  const sid = "workbuddy-async";
  const event = (kind, extra = {}) =>
    workBuddyEvent({ sessionId: sid, hookEventName: kind, timestamp_ms: tick(), ...extra });
  const tool = { toolName: "request_user_input_async", toolUseId: "question" };
  await ingest(event("UserPromptSubmit"));
  assert.equal(await ingest(event("PreToolUse", tool)), true);
  assert.equal(event("PostToolUse", tool), null);
  assert.equal(await ingest(event("Stop")), false);
  assert.equal(session("workbuddy", sid).awaiting_reason, "notification");
  assert.equal(await ingest(event("UserPromptSubmit")), true);
  assert.equal(session("workbuddy", sid).awaiting_reason, null);
});

test("the WorkBuddy installer preserves Agent Companion hooks and removes only its own entries", () => {
  const existing = { type: "command", command: "agent-studio-runtime.exe hook --source workbuddy" };
  const config = { hooks: { Stop: [{ matcher: "", hooks: [existing] }] } };
  const command = "node /fixtures/workbuddy-hook-handler.js domestic";
  mergeWorkBuddyHooks(config, command);
  mergeWorkBuddyHooks(config, command);
  assert.deepEqual(config.hooks.Stop[0].hooks, [existing]);
  assert.deepEqual(config.hooks.Stop[1].hooks, [
    { type: "command", command, timeout: 3, async: true },
  ]);
  assert.equal(config.hooks.SessionEnd[0].hooks[0].async, undefined);
  mergeWorkBuddyHooks(config, command, true);
  assert.deepEqual(config, { hooks: { Stop: [{ matcher: "", hooks: [existing] }] } });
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

test("monitoring hides a session until new activity without removing its history", async () => {
  const action = (phase, fields = {}) => ({
    provider: "dsh",
    session_id: "visibility",
    turn_id: "1",
    action: phase,
    timestamp_ms: Date.now() - 1000,
    ...fields,
  });
  assert.equal(await ingest(action("start")), true);
  const sid = id("dsh", "visibility");
  const get = (route) => fetch(origin + route).then((res) => res.json());
  const hide = await fetch(origin + "/api/sessions/" + sid + "/hide", { method: "POST" });
  assert.equal(hide.status, 200);
  assert.equal((await hide.json()).session.monitor_hidden, true);
  assert.equal(session("dsh", "visibility").status, "active");

  function applyHistorical(type, timestamp, data) {
    stmts.insertEventAt.run(sid, sid + ":main", type, null, type, JSON.stringify(data), timestamp);
  }
  applyHistorical("UserPromptSubmit", new Date(Date.now() - 3_600_000).toISOString(), {});
  applyHistorical("SessionEnd", new Date().toISOString(), { source: "liveness-probe" });
  stmts.updateSession.run("Renamed while hidden", null, null, null, sid);
  assert.equal(
    (await get("/api/sessions?monitoring=1")).sessions.some((item) => item.id === sid),
    false
  );
  assert.equal((await get("/api/agents?monitoring=1&session_id=" + sid)).agents.length, 0);
  assert.equal((await get("/api/events?monitoring=1&session_id=" + sid)).total, 0);
  assert.equal((await get("/api/events?session_id=" + sid)).total, 3);

  assert.equal(
    await ingest(action("wait", { request_id: "permission", timestamp_ms: Date.now() })),
    true
  );
  const visible = (await get("/api/sessions?monitoring=1")).sessions.find(
    (item) => item.id === sid
  );
  assert.equal(visible.awaiting_reason, "notification");
  assert.equal(visible.name, "Renamed while hidden");
  assert.equal((await get("/api/agents?monitoring=1&session_id=" + sid)).agents.length, 1);
  assert.equal((await get("/api/events?monitoring=1&session_id=" + sid)).total, 4);
});

test("clears the visible scope of an entire provider or status column", async () => {
  const create = (provider, sessionId, action = "start", extra = {}) =>
    ingest({
      provider,
      session_id: sessionId,
      action,
      turn_id: "column-1",
      timestamp_ms: tick(),
      ...extra,
    });

  assert.equal(await create("dsh", "column-working"), true);
  assert.equal(await create("dsh", "column-waiting"), true);
  assert.equal(await create("dsh", "column-waiting", "wait", { request_id: "approval" }), true);
  assert.equal(await create("dsh", "column-remote"), true);
  assert.equal(await create("codebuddy", "column-ide"), true);
  const working = id("dsh", "column-working");
  const waiting = id("dsh", "column-waiting");
  const remote = id("dsh", "column-remote");
  const ide = id("codebuddy", "column-ide");
  db.prepare("UPDATE sessions SET source = 'remote-column' WHERE id = ?").run(remote);

  const clear = (filter, query = "") =>
    fetch(origin + "/api/sessions/hide" + query, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(filter),
    });
  assert.equal((await clear({})).status, 400);
  assert.equal((await clear({ status: "active" }, "?providers=invalid")).status, 400);
  assert.equal((await clear({ status: "active", provider: "dsh" })).status, 400);
  const localDsh = "?sources=local&providers=dsh";
  const activeIds = (await (await clear({ status: "active" }, localDsh)).json()).hidden_ids;
  assert.ok(activeIds.includes(working));
  assert.ok(!activeIds.includes(waiting));
  assert.ok(!activeIds.includes(remote));
  assert.ok(!activeIds.includes(ide));
  const waitingIds = (await (await clear({ status: "waiting" }, localDsh)).json()).hidden_ids;
  assert.ok(waitingIds.includes(waiting));
  assert.ok(!waitingIds.includes(working));

  const providerIds = (await (await clear({ provider: "codebuddy" })).json()).hidden_ids;
  assert.ok(providerIds.includes(ide));
  assert.ok(!providerIds.includes(remote));

  assert.equal(await create("dsh", "column-working", "finish", { timestamp_ms: Date.now() }), true);
  assert.equal(stmts.isMonitorSessionHidden.get(working), undefined);
  assert.ok(stmts.isMonitorSessionHidden.get(waiting));
  assert.equal(stmts.getSession.get(working).status, "active");
});

test("hides only structured Codex Guardian reviews from live monitoring and preserves the history", async () => {
  const { randomUUID } = require("node:crypto");
  const guardian = randomUUID();
  const user = randomUUID();
  const oldReview = randomUUID();
  const {
    ingestCodexTranscript,
    ingestCodexHook,
    syncCodexStateSessions,
  } = require("../lib/codex-ingest");
  const guardPath = path.join(root, "rollout-2026-11-19T09-00-00-" + guardian + ".jsonl");
  writeFileSync(
    guardPath,
    JSON.stringify({
      type: "session_meta",
      payload: {
        id: guardian,
        timestamp: new Date(tick()).toISOString(),
        thread_source: "guardian_review",
        source: { subagent: { other: "guardian" } },
      },
    }) +
      "\n" +
      JSON.stringify({
        type: "event_msg",
        timestamp: new Date(tick()).toISOString(),
        payload: { type: "task_started" },
      }) +
      "\n"
  );
  assert.equal(ingestCodexTranscript(guardPath, { root }).session.id, guardian);
  for (const sessionId of [user, oldReview]) {
    assert.equal(
      ingestCodexHook(null, "SessionStart", { session_id: sessionId }).session.id,
      sessionId
    );
  }
  stmts.updateSessionName.run("Guardian review notes", user, "Guardian review notes");
  const native = new DatabaseSync(path.join(root, "state_5.sqlite"));
  native.exec(
    "CREATE TABLE threads (id TEXT, rollout_path TEXT, created_at INTEGER, cwd TEXT, model TEXT, model_provider TEXT, cli_version TEXT, archived INTEGER, source TEXT, thread_source TEXT)"
  );
  native
    .prepare(
      "INSERT INTO threads(id, created_at, archived, source, thread_source) VALUES (?, ?, 0, ?, ?)"
    )
    .run(oldReview, 0, JSON.stringify({ subagent: { other: "guardian" } }), null);
  native.close();
  const previousHome = process.env.DASHBOARD_CODEX_HOME;
  process.env.DASHBOARD_CODEX_HOME = root;
  try {
    assert.ok(syncCodexStateSessions().some((result) => result.session.id === oldReview));
  } finally {
    if (previousHome === undefined) delete process.env.DASHBOARD_CODEX_HOME;
    else process.env.DASHBOARD_CODEX_HOME = previousHome;
  }

  ingestCodexHook(null, "UserPromptSubmit", { session_id: guardian, prompt: "review fixture" });
  const get = (route) => fetch(origin + route).then((response) => response.json());
  const { sessions } = await get("/api/sessions?monitoring=1&provider=codex");
  const monitorIds = sessions.map((session) => session.id);
  assert.ok(monitorIds.includes(user));
  assert.ok(!monitorIds.includes(guardian));
  assert.ok(!monitorIds.includes(oldReview));
  assert.equal((await get("/api/agents?monitoring=1&session_id=" + guardian)).agents.length, 0);
  assert.equal((await get("/api/events?monitoring=1&session_id=" + guardian)).total, 0);
  assert.equal((await get("/api/sessions/" + guardian)).session.id, guardian);
  assert.ok((await get("/api/events?session_id=" + guardian)).total > 0);
});

test("hides Codex internal tasks from monitoring while retaining ordinary sessions and history", async () => {
  const { randomUUID } = require("node:crypto");
  const { ingestCodexHook, ingestCodexTranscript } = require("../lib/codex-ingest");
  const { backfillCodexInternalSessions } = require("../lib/monitor-sessions");
  const memory =
    "Consolidate the supplied rollout summaries into `memory_summary.md` so another agent understands the user, finds relevant prior work, and continues correctly.";
  const suggestions =
    "# Overview\nGenerate 0 to 3 hyperpersonalized suggestions for what this user can do with Codex in this local project.";
  const internalPrompts = [
    memory.replaceAll(" ", "\n\t") + "\nAdditional summaries.",
    suggestions,
    "## Memory Writing Agent: Phase 2 (Consolidation)\nYou are a Memory Writing Agent.\nYour job: consolidate raw memories.",
    "This is an app-generated request for a suggested next user message. The user did not write this message. Your suggestion will appear in the user's empty message composer.",
    "You are an expert at upholding safety and compliance standards for Codex ambient suggestions.",
    "Your task is to generate a very short title for a conversation based on the user's first message. The title must be 3–7 words, sentence case, with no quotation marks and no markdown formatting.",
  ];
  const hooks = internalPrompts.map(() => randomUUID());
  const hook = hooks[0];
  const rollout = randomUUID();
  const old = randomUUID();
  const legacy = randomUUID();
  const renamed = randomUUID();
  const user = randomUUID();
  const mentioned = randomUUID();
  const otherProvider = randomUUID();

  function submit(sessionId, ...prompts) {
    ingestCodexHook(null, "SessionStart", { session_id: sessionId });
    for (const prompt of prompts) {
      ingestCodexHook(null, "UserPromptSubmit", { session_id: sessionId, prompt });
    }
  }
  for (const [index, prompt] of internalPrompts.entries()) {
    submit(hooks[index], prompt);
    assert.ok(stmts.isMonitorSessionHidden.get(hooks[index]));
  }
  submit(user, "Consolidate the supplied rollout summaries for my project");
  submit(mentioned, "Review my project", suggestions);
  const quoted = randomUUID();
  submit(quoted, "Explain this template: " + suggestions);
  assert.equal(stmts.isMonitorSessionHidden.get(user), undefined);
  assert.equal(stmts.isMonitorSessionHidden.get(mentioned), undefined);

  const time = new Date(tick()).toISOString();
  const file = path.join(root, "rollout-2026-12-10T08-00-00-" + rollout + ".jsonl");
  writeFileSync(
    file,
    [
      { type: "session_meta", payload: { id: rollout, timestamp: time } },
      { type: "event_msg", timestamp: time, payload: { type: "user_message", message: memory } },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n") + "\n"
  );
  assert.equal(ingestCodexTranscript(file, { root }).session.id, rollout);
  assert.ok(stmts.isMonitorSessionHidden.get(rollout));

  stmts.insertCodexSession.run(
    old,
    memory,
    "completed",
    null,
    "unknown",
    "local",
    time,
    time,
    null
  );
  stmts.insertSession.run(otherProvider, memory, "completed", null, "unknown", null);
  for (const sessionId of [legacy, renamed]) {
    stmts.insertCodexSession.run(
      sessionId,
      "Edited title",
      "completed",
      null,
      "unknown",
      "local",
      time,
      time,
      null
    );
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS codex_memory_sessions (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE)"
  );
  db.prepare("INSERT INTO codex_memory_sessions(session_id) VALUES (?)").run(legacy);
  stmts.insertEventAt.run(renamed, null, "codex_user_message", null, suggestions, null, time);
  assert.equal(stmts.isMonitorSessionHidden.get(old), undefined);
  backfillCodexInternalSessions(db, stmts);
  for (const sessionId of [old, legacy, renamed])
    assert.ok(stmts.isMonitorSessionHidden.get(sessionId));
  assert.equal(stmts.isMonitorSessionHidden.get(otherProvider), undefined);
  assert.equal(stmts.isMonitorSessionHidden.get(mentioned), undefined);
  ingestCodexHook(null, "Stop", { session_id: hook });
  assert.ok(stmts.isMonitorSessionHidden.get(hook));

  const get = (route) => fetch(origin + route).then((response) => response.json());
  const live = (await get("/api/sessions?monitoring=1&limit=10000")).sessions.map((row) => row.id);
  for (const id of [user, mentioned, quoted, otherProvider]) assert.ok(live.includes(id));
  for (const id of [...hooks, rollout, old, legacy, renamed]) assert.ok(!live.includes(id));
  assert.equal((await get("/api/agents?monitoring=1&session_id=" + hook)).agents.length, 0);
  assert.equal((await get("/api/events?monitoring=1&session_id=" + hook)).total, 0);
  assert.equal((await get("/api/sessions/" + hook)).session.id, hook);
  assert.ok((await get("/api/events?session_id=" + hook)).total > 0);

  const ws = new WebSocket(origin.replace("http:", "ws:") + "/ws");
  try {
    await once(ws, "open");
    const received = once(ws, "message");
    broadcast("session_updated", stmts.getSession.get(hook));
    const [message] = await received;
    assert.equal(JSON.parse(message).data.monitor_hidden, true);
  } finally {
    ws.close();
  }
});

test("syncs Hermes titles from SQLite or legacy metadata without reopening or overwriting manual names", async () => {
  const home = mkdtempSync(path.join(root, "hermes-title-"));
  const file = path.join(home, "hermes.jsonl");
  const native = new DatabaseSync(path.join(home, "state.db"));
  native.exec(
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, title TEXT)"
  );
  native.exec("INSERT INTO sessions VALUES ('native-title', 'cli', NULL, 'Hermes native title')");
  native.close();
  const line = (key, kind, extra = {}) =>
    JSON.stringify({ event: kind, session_id: key, ts: tick() / 1000, ...extra }) + "\n";
  writeFileSync(file, line("native-title", "start") + line("legacy-title", "start"));
  const poll = () => pollHermesEvents({ file, hermesHome: home, startTime: 0 });
  assert.equal(await poll(), 2);
  assert.equal(session("hermes", "native-title").name, "Hermes native title");

  const legacy = session("hermes", "legacy-title");
  stmts.hideMonitoredSession.run(legacy.id);
  appendFileSync(file, line("legacy-title", "meta", { title: "Title from bridge", ts: 1 }));
  assert.equal(await poll(), 1);
  const renamed = session("hermes", "legacy-title");
  assert.equal(renamed.name, "Title from bridge");
  assert.equal(renamed.updated_at, legacy.updated_at);
  assert.equal(renamed.status, legacy.status);
  assert.ok(stmts.isMonitorSessionHidden.get(legacy.id));
  assert.equal(stmts.listEventsBySession.all(legacy.id).length, 1);

  stmts.updateSession.run("My local name", null, null, null, legacy.id);
  appendFileSync(file, line("legacy-title", "meta", { title: "Changed native title" }));
  assert.equal(await poll(), 0);
  assert.equal(session("hermes", "legacy-title").name, "My local name");
});

test("Antigravity follows desktop turns, native questions and the original title", async () => {
  const sid = "dc992af4-589f-4f2d-8311-bdb800888001";
  const transcriptPath =
    "C:/Users/example/.gemini/antigravity/brain/" +
    sid +
    "/.system_generated/logs/transcript.jsonl";
  const data = (hookEventName, fields = {}) => ({
    hookEventName,
    conversationId: sid,
    transcriptPath,
    lastUserInput: "private input",
    ...fields,
  });
  const report = (name, fields) => antigravityEvent(data(name, fields), tick());
  const get = () => session("antigravity", sid);
  const request = { toolCall: { name: "ask_question", id: "tool-7", args: "private questions" } };

  assert.equal(
    report("PreInvocation", {
      transcriptPath: transcriptPath.replace("/antigravity/", "/antigravity-cli/"),
    }),
    null
  );
  assert.deepEqual(hookReply("PreToolUse"), { decision: "allow" });
  assert.deepEqual(hookReply("Stop"), { decision: "stop" });
  assert.equal(await ingest(report("SessionStart")), true);
  assert.equal(await ingest(report("PreInvocation")), true);
  assert.equal(get().status, "active");
  assert.equal(report("PreToolUse", { toolCall: { name: "run_command", id: "other" } }), null);

  const waiting = report("PreToolUse", request);
  assert.doesNotMatch(JSON.stringify(waiting), /private|transcript/);
  assert.equal(await ingest(waiting), true);
  assert.equal(get().awaiting_reason, "notification");
  assert.equal(await ingest(report("Stop", { fullyIdle: true })), false);
  assert.equal(await ingest(report("PostToolUse", request)), true);
  assert.equal(get().awaiting_reason, null);

  assert.equal(report("Stop", { fullyIdle: false }), null);
  const file = path.join(root, "antigravity-summaries.db");
  const native = new DatabaseSync(file);
  try {
    native.exec(
      "CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, " +
        "status TEXT, not_fully_idle INTEGER, killed INTEGER, last_modified_time TEXT, " +
        "last_user_input_time TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)"
    );
    const write = native.prepare(
      "INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)"
    );
    const date = (ms) => new Date(ms).toISOString();
    const inputAt = date(now - 1000);
    write.run(
      sid,
      "Antigravity 原始标题",
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      date(now - 500),
      inputAt
    );
    assert.equal(refreshAntigravityMetadata({ file }), 1);
    assert.equal(get().name, "Antigravity 原始标题");
    assert.equal(get().status, "active");

    write.run(sid, "Antigravity 原始标题", "CASCADE_RUN_STATUS_IDLE", 1, 0, date(tick()), inputAt);
    assert.equal(refreshAntigravityMetadata({ file }), 0);
    write.run(sid, "Antigravity 原始标题", "CASCADE_RUN_STATUS_IDLE", 0, 0, date(tick()), inputAt);
    assert.equal(refreshAntigravityMetadata({ file }), 1);
    assert.equal(get().status, "completed");
    assert.equal(refreshAntigravityMetadata({ file }), 0);

    assert.equal(await ingest(report("PreInvocation")), true);
    assert.equal(get().status, "active");
    assert.equal(refreshAntigravityMetadata({ file }), 0);
    assert.equal(
      await ingest(report("Stop", { fullyIdle: true, terminationReason: "NO_TOOL_CALL" })),
      true
    );
    assert.equal(get().status, "completed");

    assert.equal(await ingest(report("PreInvocation")), true);
    assert.equal(
      await ingest(report("Stop", { fullyIdle: true, terminationReason: "USER_CANCELED" })),
      true
    );
    assert.equal(get().status, "abandoned");
    assert.equal(await ingest(report("PreInvocation")), true);
    assert.equal(
      await ingest(report("Stop", { fullyIdle: true, terminationReason: "ERROR" })),
      true
    );
    assert.equal(get().status, "error");
  } finally {
    native.close();
  }
});

test("the Antigravity installer preserves existing groups and uses each event's hook schema", () => {
  const original = { custom: { enabled: false, Stop: [{ command: "existing command" }] } };
  const config = mergeAntigravityHooks(structuredClone(original), "monitor");
  const group = config["code-agent-monitor-antigravity"];
  assert.deepEqual(group.PreInvocation, [
    { type: "command", command: "monitor PreInvocation", timeout: 3 },
  ]);
  assert.equal(group.PreToolUse[0].matcher, "^ask_question$");
  assert.equal(group.PreToolUse[0].hooks[0].command, "monitor PreToolUse");
  assert.deepEqual(mergeAntigravityHooks(structuredClone(config), "monitor"), config);
  assert.deepEqual(mergeAntigravityHooks(config, "monitor", true), original);
});

test("Antigravity discovers desktop sessions without hooks and only reopens on actual activity", async () => {
  const file = path.join(root, "antigravity-native-discovery.db");
  const native = new DatabaseSync(file);
  const sid = "6c6d26e0-aa17-417f-b3e1-e72c6d763256";
  const child = "6c6d26e0-aa17-417f-b3e1-e72c6d763257";
  const get = () => session("antigravity", sid);
  const date = (ms) => new Date(ms).toISOString();
  const update = () => refreshAntigravityMetadata({ file });
  try {
    native.exec(
      "CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, " +
        "status TEXT, not_fully_idle INTEGER, killed INTEGER, last_modified_time TEXT, " +
        "last_user_input_time TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)"
    );
    const write = native.prepare(
      "INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    let inputAt = date(tick());
    write.run(
      sid,
      "Original desktop title",
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      date(tick()),
      inputAt,
      null,
      0
    );
    write.run(
      child,
      "Child task",
      "CASCADE_RUN_STATUS_RUNNING",
      1,
      0,
      date(tick()),
      inputAt,
      sid,
      1
    );
    assert.equal(get(), undefined);
    assert.equal(update(), 2);
    const before = get();
    assert.equal(before.name, "Original desktop title");
    assert.equal(before.status, "completed");
    assert.equal(session("antigravity", child), undefined);
    assert.equal(update(), 0);

    const hide = await fetch(origin + "/api/sessions/" + before.id + "/hide", { method: "POST" });
    assert.equal(hide.status, 200);
    write.run(
      sid,
      "Renamed desktop title",
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      date(tick()),
      inputAt,
      null,
      0
    );
    assert.equal(update(), 1);
    assert.equal(get().updated_at, before.updated_at);
    assert.ok(stmts.isMonitorSessionHidden.get(before.id));

    inputAt = date(Date.now() + 500);
    write.run(
      sid,
      "Renamed desktop title",
      "CASCADE_RUN_STATUS_RUNNING",
      1,
      0,
      inputAt,
      inputAt,
      null,
      0
    );
    assert.equal(update(), 1);
    assert.equal(get().status, "active");
    assert.equal(stmts.isMonitorSessionHidden.get(before.id), undefined);
    assert.equal(update(), 0);
  } finally {
    native.close();
  }
});
