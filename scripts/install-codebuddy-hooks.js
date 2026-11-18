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

function mergeCodeBuddyHooks(config, command, remove = false) {
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    (config.hooks != null && (typeof config.hooks !== "object" || Array.isArray(config.hooks)))
  ) {
    throw new Error("Invalid CodeBuddy settings or hooks map");
  }
  if (remove && !config.hooks) return config;
  config.hooks ??= {};
  for (const event of events) {
    const groups = config.hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new Error("Invalid hooks list for " + event);
    const retained = groups.flatMap((group) => {
      if (!Array.isArray(group?.hooks)) return [group];
      const hooks = group.hooks.filter(
        (hook) => !hook?.command?.includes("codebuddy-hook-handler.js")
      );
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (!remove) retained.push({ matcher: "", hooks: [{ type: "command", command, timeout: 3 }] });
    if (retained.length) config.hooks[event] = retained;
    else delete config.hooks[event];
  }
  return config;
}

function updateSettings(file, command, remove) {
  if (remove && !fs.existsSync(file)) return;
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}";
  const config = mergeCodeBuddyHooks(JSON.parse(before.replace(/^\uFEFF/, "")), command, remove);
  const after = JSON.stringify(config, null, 2) + "\n";
  if (after === before) return;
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
      updateSettings(file, command, values.remove);
      console.log(file);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { mergeCodeBuddyHooks };
