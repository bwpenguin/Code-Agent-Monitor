/**
 * @file Reads user inputs for lifecycle providers from their native transcripts or CodeBuddy hook receipts.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { createZstdDecompress } = require("node:zlib");
const Database = require("../compat-sqlite");
const { db } = require("../db");
const { isLifecycleProvider } = require("./lifecycle-providers");
const { nativeLifecycleSessionId } = require("./lifecycle-ingest");

const readCodeBuddy = db.prepare(
  "SELECT p.event_id AS id, p.content AS text, e.created_at AS timestamp " +
    "FROM lifecycle_user_inputs p JOIN events e ON e.id = p.event_id " +
    "WHERE p.session_id = ? ORDER BY e.id"
);

function safeSegment(id) {
  return /^[a-z0-9][a-z0-9._-]{0,239}$/i.test(id);
}

async function entries(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function existingFile(file) {
  try {
    return (await fsp.lstat(file)).isFile();
  } catch {
    return false;
  }
}

async function filesInProject(root, ending) {
  const dirs = (await entries(root)).filter((entry) => entry.isDirectory());
  const found = await Promise.all(
    dirs.map(async (entry) => {
      const file = path.join(root, entry.name, ending);
      return (await existingFile(file)) ? file : null;
    })
  );
  return found.filter(Boolean);
}

function textFrom(content, kinds) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((chunk) => kinds.includes(chunk?.type) && typeof chunk.text === "string")
    .map((chunk) => chunk.text)
    .join("\n");
}

function withoutFramingNewlines(text) {
  return text.replace(/^\r?\n|\r?\n$/g, "");
}

function workBuddyInput(row) {
  const info = row.providerData;
  if (info?.startsNewUserRequest === false || info?.isSummary || info?.isCompactInternal) return "";

  const raw = textFrom(row.content, ["input_text", "text"]);
  const leadingReminders = /^(?:\s*<system-reminder(?:\s[^>]*)?>[\s\S]*?<\/system-reminder\s*>)+/i;
  const text = raw.replace(leadingReminders, "");
  if (/^\s*<(?:task-notification|cb_summary|system-reminder)(?:\s|>)/i.test(text)) return "";

  // Read the query after the prefixed context and omit appended attachment paths.
  const query = text.match(
    /^\s*<user_query\s*>([\s\S]*)<\/user_query\s*>(?=\s*(?:<image_local_path\b|$))/i
  );
  if (query) return withoutFramingNewlines(query[1]);
  if (/^\s*<user_query\s*>/i.test(text)) return "";
  return text === raw ? text : text.trimStart();
}

function antigravityInput(text) {
  if (typeof text !== "string") return "";
  // Match the outer envelope so a literal closing tag in the request is kept.
  const request = text.match(
    /^\s*<USER_REQUEST\s*>([\s\S]*)<\/USER_REQUEST\s*>(?=\s*(?:<ADDITIONAL_METADATA\b|<USER_SETTINGS_CHANGE\b|$))/i
  );
  if (request) return withoutFramingNewlines(request[1]);
  if (/^\s*<(?:USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)(?:\s|>)/i.test(text))
    return "";
  return text;
}

function message(id, text, when) {
  if (id == null || typeof text !== "string" || !text.trim()) return null;
  let timestamp = typeof when === "number" ? when : Date.parse(when);
  if (typeof when === "number" && Math.abs(when) < 1e11) timestamp *= 1000;
  return {
    id: String(id),
    type: "user",
    sender: "user",
    timestamp:
      Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15
        ? new Date(timestamp).toISOString()
        : null,
    content: [{ type: "text", text }],
  };
}

async function readJsonLines(file, visit) {
  const raw = fs.createReadStream(file);
  const input = file.endsWith(".zstd") ? raw.pipe(createZstdDecompress()) : raw;
  if (raw !== input) raw.on("error", (error) => input.destroy(error));
  const lines = createInterface({ input, crlfDelay: Infinity });
  let inputError;
  input.on("error", (error) => {
    inputError = error;
    lines.close();
  });
  try {
    for await (const line of lines) {
      try {
        const record = JSON.parse(line);
        if (record && typeof record === "object") visit(record);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (inputError) throw inputError;
  } finally {
    lines.close();
    input.destroy();
    if (raw !== input) raw.destroy();
  }
}

async function readHermes(nativeId, home) {
  const root = process.env.HERMES_HOME || path.join(home, ".hermes");
  const profiles = path.join(root, "profiles");
  const folders = [
    root,
    ...(await entries(profiles))
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(profiles, entry.name)),
  ];
  for (const folder of folders) {
    let native;
    try {
      native = new Database(path.join(folder, "state.db"), { readonly: true, fileMustExist: true });
      if (!native.prepare("SELECT 1 FROM sessions WHERE id = ?").get(nativeId)) continue;
      return native
        .prepare(
          "SELECT id, content, timestamp FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id"
        )
        .all(nativeId)
        .map((row) => message(row.id, row.content, row.timestamp))
        .filter(Boolean);
    } catch {
      // An unavailable or older profile must not block the other profiles.
    } finally {
      native?.close();
    }
  }
  return [];
}

async function readWorkBuddy(nativeId, home) {
  const international = nativeId.startsWith("international:");
  const id = international ? nativeId.slice("international:".length) : nativeId;
  if (!safeSegment(id)) return [];
  const root = path.join(home, international ? ".workbuddy-ai" : ".workbuddy", "projects");
  const files = await filesInProject(root, id + ".jsonl");
  const messages = new Map();
  for (const file of files) {
    await readJsonLines(file, (row) => {
      if (row.sessionId !== id || row.type !== "message" || row.role !== "user") return;
      const entry = message(row.id, workBuddyInput(row), row.timestamp);
      if (entry) messages.set(entry.id, entry);
    });
  }
  return [...messages.values()].sort((a, b) =>
    (a.timestamp || "").localeCompare(b.timestamp || "")
  );
}

async function readAntigravity(nativeId, home) {
  if (!safeSegment(nativeId)) return [];
  const file = path.join(
    home,
    ".gemini",
    "antigravity",
    "brain",
    nativeId,
    ".system_generated",
    "logs",
    "transcript.jsonl"
  );
  if (!(await existingFile(file))) return [];
  const messages = new Map();
  await readJsonLines(file, (row) => {
    if (row.type !== "USER_INPUT") return;
    const entry = message(row.step_index, antigravityInput(row.content), row.created_at);
    if (entry) messages.set(entry.id, entry);
  });
  return [...messages.values()];
}

async function readDsh(nativeId, home) {
  if (!safeSegment(nativeId)) return [];
  const root = path.join(process.env.DSH_HOME || path.join(home, ".dsh"), "sessions");
  const projects = (await entries(root)).filter((entry) => entry.isDirectory());
  const messages = new Map();
  for (const project of projects) {
    const dir = path.join(root, project.name, nativeId);
    try {
      if (!(await fsp.lstat(dir)).isDirectory()) continue;
    } catch {
      continue;
    }
    const segments = (await entries(dir))
      .filter((entry) => entry.isFile() && /\.(?:zstd|jsonl)$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const segment of segments) {
      await readJsonLines(path.join(dir, segment), (row) => {
        const data = row.data;
        if (row.type !== "user/message" || data?.role !== "user") return;
        // DSH also stores injected runtime contexts under user/message.
        if (data.source?.kind && data.source.kind !== "user") return;
        const entry = message(data.id ?? row.seq, textFrom(data.content, ["text"]), row.time);
        if (entry) messages.set(entry.id, entry);
      });
    }
  }
  return [...messages.values()].sort((a, b) =>
    (a.timestamp || "").localeCompare(b.timestamp || "")
  );
}

const readers = {
  hermes: readHermes,
  workbuddy: readWorkBuddy,
  antigravity: readAntigravity,
  dsh: readDsh,
};

async function readInputs(session, home = os.homedir()) {
  if (session.source !== "local" || !isLifecycleProvider(session.provider)) return [];
  const id = nativeLifecycleSessionId(session.provider, session.id);
  if (!id) return [];
  try {
    if (session.provider === "codebuddy") {
      return readCodeBuddy.all(session.id).map((row) => message(row.id, row.text, row.timestamp));
    }
    return await readers[session.provider](id, home);
  } catch {
    // Files can be rotated or replaced during reads.
    return [];
  }
}

async function readLifecycleTranscript(session, { offset, limit, afterLine, beforeLine, main }) {
  const messages = main ? await readInputs(session) : [];
  const total = messages.length;
  const size = Math.max(1, limit);
  const before = beforeLine > 0 ? Math.min(beforeLine - 1, total) : total;
  const first =
    afterLine !== null ? Math.max(0, afterLine) : offset > 0 ? offset : Math.max(0, before - size);
  const end = Math.min(first + size, before);
  const page = messages.slice(first, end);
  return {
    messages: page,
    total,
    has_more: beforeLine !== null || (afterLine === null && offset === 0) ? first > 0 : end < total,
    first_line: page.length ? first + 1 : 0,
    last_line: page.length ? end : 0,
  };
}

const previews = new Map();
const PREVIEW_CACHE_MS = 3000;
function attachLifecyclePreview(session) {
  if (session.source !== "local" || !isLifecycleProvider(session.provider))
    return Promise.resolve();
  const now = Date.now();
  let entry = previews.get(session.id);
  if (!entry || entry.expires <= now || entry.updatedAt !== session.updated_at) {
    if (previews.size >= 256) previews.delete(previews.keys().next().value);
    const value = readInputs(session).then((messages) => {
      const recent = new Set();
      for (let index = messages.length - 1; index >= 0 && recent.size < 2; index--) {
        const text = messages[index].content[0].text.replace(/\s+/g, " ").trim().slice(0, 300);
        if (text) recent.add(text);
      }
      return [...recent].reverse().join("\n");
    });
    entry = { expires: now + PREVIEW_CACHE_MS, updatedAt: session.updated_at, value };
    previews.set(session.id, entry);
  }
  return entry.value.then((preview) => {
    if (preview) session.prompt_preview = preview;
  });
}

async function attachLifecyclePreviews(sessions) {
  for (let i = 0; i < sessions.length; i += 8) {
    await Promise.all(sessions.slice(i, i + 8).map(attachLifecyclePreview));
  }
  return sessions;
}

module.exports = { attachLifecyclePreviews, readLifecycleTranscript };
