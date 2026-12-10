/**
 * @file Verifies lifecycle input adapters through the authenticated dashboard routes.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { zstdCompressSync } = require("node:zlib");
const { before, after, test } = require("node:test");

const root = mkdtempSync(path.join(os.tmpdir(), "ccam-native-inputs-"));
const home = path.join(root, "user");
Object.assign(process.env, {
  USERPROFILE: home,
  HOME: home,
  HERMES_HOME: path.join(home, ".hermes"),
  DSH_HOME: path.join(home, ".dsh"),
  DASHBOARD_DATA_DIR: root,
  DASHBOARD_DB_PATH: path.join(root, "dashboard.db"),
  DASHBOARD_TOKEN: "fixture-lifecycle-reader",
  DASHBOARD_HOOK_TOKEN: "fixture-lifecycle-writer",
});

const { createApp } = require("../index");
const { db } = require("../db");
const { storageId } = require("../lib/lifecycle-ingest");
const { codeBuddyEvent } = require("../../scripts/codebuddy-hook-handler");
let server;
let origin;

before(async () => {
  server = http.createServer(createApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function writeLines(file, rows) {
  mkdirSync(path.dirname(file), { recursive: true });
  const body = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(file, file.endsWith(".zstd") ? zstdCompressSync(Buffer.from(body)) : body);
}

const time = Date.now() - 5000;
const labels = [
  "请检查日志\n字面示例： </USER_REQUEST> <div>保留</div>",
  "继续处理\n保留段落",
  "相同输入",
  "相同输入",
];
const auth = { Authorization: "Bearer fixture-lifecycle-reader" };
const filename = (parts) => path.join(home, ...parts);
const body = (i) => [{ type: "text", text: labels[i] }];

async function report(provider, sid, extra = {}) {
  const response = await fetch(origin + "/api/hooks/lifecycle", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-ccam-hook-token": "fixture-lifecycle-writer",
    },
    body: JSON.stringify({
      provider,
      session_id: sid,
      action: "start",
      timestamp_ms: time,
      ...extra,
    }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).applied, true);
}

async function get(route) {
  const response = await fetch(origin + route, { headers: auth });
  assert.equal(response.status, 200);
  return response.json();
}

test("all four native formats expose only user input, preserve repeated turns, and paginate", async () => {
  const sid = "dc1d4792-9d85-4036-b4b2-b7cfa90d3df1";
  const rows = labels.map((_, i) => i);
  const hermes = filename([".hermes", "profiles", "fixture", "state.db"]);
  mkdirSync(path.dirname(hermes), { recursive: true });
  const local = new DatabaseSync(hermes);
  try {
    local.exec(
      "CREATE TABLE sessions(id TEXT); CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL)"
    );
    local.prepare("INSERT INTO sessions VALUES (?)").run(sid);
    const insert = local.prepare(
      "INSERT INTO messages(session_id,role,content,timestamp) VALUES (?,?,?,?)"
    );
    for (const i of rows) insert.run(sid, "user", labels[i], (time + i) / 1000);
    insert.run(sid, "assistant", "unexposed answer", (time + 10) / 1000);
  } finally {
    local.close();
  }

  const international = "international:" + sid;
  writeLines(filename([".workbuddy-ai", "projects", "example", sid + ".jsonl"]), [
    ...rows.map((i) => ({
      type: "message",
      role: "user",
      sessionId: sid,
      id: "w" + i,
      timestamp: time + i,
      providerData: { startsNewUserRequest: true },
      content: [
        {
          type: "input_text",
          text:
            "<system-reminder>private work context</system-reminder>\n<user_query>\n" +
            labels[i] +
            "\n</user_query>\n<image_local_path>private attachment path</image_local_path>",
        },
      ],
    })),
    {
      type: "message",
      role: "user",
      sessionId: "other",
      id: "other",
      content: "unexposed foreign entry",
    },
    {
      type: "message",
      role: "user",
      sessionId: sid,
      id: "middleware",
      content: "<system-reminder>private work context</system-reminder>",
    },
    {
      type: "message",
      role: "user",
      sessionId: sid,
      id: "notification",
      content: "<task-notification>background task summary</task-notification>\nRead output",
    },
    {
      type: "message",
      role: "user",
      sessionId: sid,
      id: "compaction",
      providerData: { isCompactInternal: true },
      content: "private compaction summary",
    },
    {
      type: "message",
      role: "user",
      sessionId: sid,
      id: "rerun",
      providerData: { startsNewUserRequest: false },
      content: "<user_query>private tool continuation</user_query>",
    },
  ]);
  writeLines(
    filename([
      ".gemini",
      "antigravity",
      "brain",
      sid,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    ]),
    [
      ...rows.map((i) => ({
        type: "USER_INPUT",
        step_index: i,
        created_at: new Date(time + i).toISOString(),
        content:
          "<USER_REQUEST>\n" +
          labels[i] +
          "\n</USER_REQUEST>\n\n" +
          "<ADDITIONAL_METADATA>private editor context</ADDITIONAL_METADATA>\n" +
          "<USER_SETTINGS_CHANGE>private settings</USER_SETTINGS_CHANGE>",
      })),
      { type: "PLANNER_RESPONSE", content: "unexposed answer" },
      {
        type: "USER_INPUT",
        step_index: 25,
        content: "<ADDITIONAL_METADATA>private placeholder</ADDITIONAL_METADATA>",
      },
    ]
  );
  const dshRows = rows.map((i) => ({
    type: "user/message",
    time: time + i,
    seq: i,
    data: { id: "d" + i, role: "user", content: body(i), source: { kind: "user" } },
  }));
  writeLines(filename([".dsh", "sessions", "workspace", sid, "000.jsonl.zstd"]), [
    ...dshRows,
    dshRows[3],
  ]);
  writeLines(filename([".dsh", "sessions", "workspace", sid, "001.jsonl"]), [
    dshRows[2],
    { type: "model/message", data: { role: "user", content: "unexposed surface copy" } },
    {
      type: "user/message",
      seq: 32,
      time: time + 100,
      data: {
        role: "user",
        content: "private memory context without wrappers",
        source: { kind: "dsh-mnemon", form: "recall" },
      },
    },
  ]);

  for (const [provider, id] of [
    ["hermes", sid],
    ["workbuddy", international],
    ["antigravity", sid],
    ["dsh", sid],
  ]) {
    await report(provider, id);
    const encoded = encodeURIComponent(storageId({ provider, sessionId: id }));
    const base = "/api/sessions/" + encoded;
    assert.equal((await fetch(origin + base + "/transcript")).status, 401);
    const listing = await get("/api/sessions?provider=" + provider + "&monitoring=1");
    assert.equal(listing.sessions[0].prompt_preview, "继续处理 保留段落\n相同输入");
    assert.equal((await get(base + "/transcripts")).transcripts[0].id, "main");
    const tail = await get(base + "/transcript?limit=2");
    assert.deepEqual(
      tail.messages.map((msg) => msg.content[0].text),
      labels.slice(2)
    );
    assert.equal(tail.first_line, 3);
    assert.equal(tail.last_line, 4);
    assert.equal(tail.total, 4);
    assert.equal(tail.has_more, true);
    const earlier = await get(base + "/transcript?before=3&limit=2");
    assert.deepEqual(
      earlier.messages.map((msg) => msg.content[0].text),
      labels.slice(0, 2)
    );
    assert.equal(earlier.has_more, false);
    const after = await get(base + "/transcript?after=2");
    assert.deepEqual(
      after.messages.map((msg) => msg.content[0].text),
      labels.slice(2)
    );
    assert.equal((await get(base + "/transcript?agent_id=unknown")).total, 0);
    assert.equal(
      (await fetch(origin + base + "/transcript?providers=codex", { headers: auth })).status,
      404
    );
  }
});

test("the CodeBuddy documented prompt field is captured on new turns without entering the lifecycle event payload", async () => {
  const sid = "codebuddy-test-input";
  const data = {
    client: "codebuddyide",
    session_id: sid,
    hook_event_name: "UserPromptSubmit",
    prompt: "CodeBuddy 已验证的输入",
  };
  await report("codebuddy", sid, codeBuddyEvent(data, time));
  const base =
    "/api/sessions/" + encodeURIComponent(storageId({ provider: "codebuddy", sessionId: sid }));
  const detail = await get(base);
  assert.equal(detail.session.prompt_preview, data.prompt);
  assert.doesNotMatch(JSON.stringify(detail.events), /CodeBuddy 已验证的输入/);
  const transcript = await get(base + "/transcript");
  assert.equal(transcript.messages[0].content[0].text, data.prompt);
});
