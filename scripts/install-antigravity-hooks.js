#!/usr/bin/env node
// Adds a named, removable monitoring group to Antigravity's global hooks file.
// @author Son Nguyen <hoangson091104@gmail.com>

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { updateHookSettings } = require("./install-codebuddy-hooks");
const { ANTIGRAVITY_HOOK_EVENTS } = require("./antigravity-hook-handler");

const GROUP = "code-agent-monitor-antigravity";

function mergeAntigravityHooks(config, command, remove = false) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Invalid Antigravity hooks configuration");
  }
  if (remove) {
    delete config[GROUP];
    return config;
  }
  const enabled = config[GROUP]?.enabled ?? true;
  const group = { enabled };
  for (const event of ANTIGRAVITY_HOOK_EVENTS) {
    const hook = { type: "command", command: command + " " + event, timeout: 3 };
    group[event] = event.endsWith("ToolUse")
      ? [{ matcher: "^ask_question$", hooks: [hook] }]
      : [hook];
  }
  config[GROUP] = group;
  return config;
}

function quote(value) {
  if (process.platform === "win32") return '"' + value.replace(/\\/g, "/") + '"';
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

if (require.main === module) {
  try {
    const { values } = parseArgs({
      options: { settings: { type: "string" }, remove: { type: "boolean" } },
    });
    const file = path.resolve(
      values.settings || path.join(os.homedir(), ".gemini", "config", "hooks.json")
    );
    const node = process.platform === "win32" ? "node" : quote(process.execPath);
    const command = node + " " + quote(path.join(__dirname, "antigravity-hook-handler.js"));
    if (!values.remove) fs.mkdirSync(path.dirname(file), { recursive: true });
    updateHookSettings(file, (config) => mergeAntigravityHooks(config, command, values.remove), {
      remove: values.remove,
      backup: true,
    });
    console.log(file);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { mergeAntigravityHooks };
