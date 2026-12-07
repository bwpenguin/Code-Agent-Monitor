#!/usr/bin/env node
// Merges dashboard command hooks into selected CodeBuddy IDE user settings.
// @author Son Nguyen <hoangson091104@gmail.com>

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { ACTIONS } = require("./codebuddy-hook-handler");

const events = [...Object.keys(ACTIONS), "PostToolUse"];
const handler = path.resolve(__dirname, "codebuddy-hook-handler.js").replace(/\\/g, "/");

function mergeCommandHooks(config, command, { events, handlerName, remove, asyncHooks = false }) {
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    (config.hooks != null && (typeof config.hooks !== "object" || Array.isArray(config.hooks)))
  ) {
    throw new Error("Invalid settings or hooks map");
  }
  if (remove && !config.hooks) return config;
  config.hooks ??= {};
  for (const event of events) {
    const groups = config.hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new Error("Invalid hooks list for " + event);
    const retained = groups.flatMap((group) => {
      if (!Array.isArray(group?.hooks)) return [group];
      const hooks = group.hooks.filter(
        (hook) => typeof hook?.command !== "string" || !hook.command.includes(handlerName)
      );
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (!remove) {
      const hook = { type: "command", command, timeout: 3 };
      if (asyncHooks && event !== "SessionEnd") hook.async = true;
      retained.push({ matcher: "", hooks: [hook] });
    }
    if (retained.length) config.hooks[event] = retained;
    else delete config.hooks[event];
  }
  return config;
}

function mergeCodeBuddyHooks(config, command, remove = false) {
  return mergeCommandHooks(config, command, {
    events,
    handlerName: "codebuddy-hook-handler.js",
    remove,
  });
}

function updateHookSettings(file, transform, { remove = false, backup = false } = {}) {
  const exists = fs.existsSync(file);
  if (remove && !exists) return;
  const before = exists ? fs.readFileSync(file, "utf8") : "{}";
  const config = transform(JSON.parse(before.replace(/^\uFEFF/, "")));
  const after = JSON.stringify(config, null, 2) + "\n";
  if (after === before) return;
  if (backup && exists) {
    fs.writeFileSync(file + ".ccam-" + Date.now() + "-" + process.pid + ".bak", before, {
      flag: "wx",
      mode: 0o600,
    });
  }
  const temp = file + ".ccam-" + process.pid + ".tmp";
  fs.writeFileSync(temp, after, { flag: "wx", mode: 0o600 });
  try {
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

if (require.main === module) {
  try {
    const { values } = parseArgs({
      options: {
        settings: { type: "string", multiple: true },
        remove: { type: "boolean" },
      },
    });
    const targets =
      values.settings ??
      [".codebuddy", ".codebuddycn"]
        .map((dir) => path.join(os.homedir(), dir, "settings.json"))
        .filter((file) => fs.existsSync(path.dirname(file)));
    if (!targets.length)
      throw new Error("No CodeBuddy settings directory found. Pass --settings <file>.");
    const command =
      "node " +
      (process.platform === "win32"
        ? '"' + handler + '"'
        : "'" + handler.replace(/'/g, "'\\''") + "'");
    for (const target of targets) {
      const file = path.resolve(target);
      updateHookSettings(file, (config) => mergeCodeBuddyHooks(config, command, values.remove), {
        remove: values.remove,
      });
      console.log(file);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { mergeCodeBuddyHooks, mergeCommandHooks, updateHookSettings };
