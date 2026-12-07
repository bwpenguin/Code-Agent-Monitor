#!/usr/bin/env node
// Adds or removes Code Agent Monitor hooks in WorkBuddy desktop user settings.
// @author Son Nguyen <hoangson091104@gmail.com>

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { mergeCommandHooks, updateHookSettings } = require("./install-codebuddy-hooks");
const { WORKBUDDY_HOOK_EVENTS } = require("./workbuddy-hook-handler");

const HANDLER = "workbuddy-hook-handler.js";

function mergeWorkBuddyHooks(config, command, remove = false) {
  return mergeCommandHooks(config, command, {
    events: WORKBUDDY_HOOK_EVENTS,
    handlerName: HANDLER,
    asyncHooks: true,
    remove,
  });
}

function quoteArgument(value) {
  if (process.platform === "win32") return '"' + value.replace(/\\/g, "/") + '"';
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

if (require.main === module) {
  try {
    const { values } = parseArgs({
      options: { settings: { type: "string", multiple: true }, remove: { type: "boolean" } },
    });
    const targets =
      values.settings ??
      [".workbuddy", ".workbuddy-ai"]
        .map((dir) => path.join(os.homedir(), dir, "settings.json"))
        .filter((file) => fs.existsSync(path.dirname(file)));
    if (!targets.length)
      throw new Error("No WorkBuddy settings directory found. Pass --settings <file>.");
    const base = [
      quoteArgument(process.execPath),
      quoteArgument(path.join(__dirname, HANDLER)),
    ].join(" ");
    for (const target of new Set(targets.map((file) => path.resolve(file)))) {
      const edition =
        path.basename(path.dirname(target)).toLowerCase() === ".workbuddy-ai"
          ? "international"
          : "domestic";
      const command = base + " " + edition;
      updateHookSettings(target, (config) => mergeWorkBuddyHooks(config, command, values.remove), {
        remove: values.remove,
        backup: true,
      });
      console.log(target);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { mergeWorkBuddyHooks };
