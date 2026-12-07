# Hermes, WorkBuddy, CodeBuddy and DSH monitoring

In the dashboard, select **Settings → Display → All providers**. Use the provider filter in **Sessions** to select Hermes, WorkBuddy, CodeBuddy, or DSH. These sources show live agent and session status plus a lifecycle timeline. They report identifiers, timestamps, the working directory when supplied, and tool names. Conversation text, tool arguments and outputs, usage and pricing are outside this integration.

## Hermes Agent

If the Agent Companion Hermes bridge already writes `~/.agent-studio/hermes-hooks.jsonl`, start the dashboard and leave the existing plugin enabled. The dashboard reads complete lines incrementally. Cards use titles from the local Hermes state database, falling back to title updates in the Agent Companion feed. A title changed in the dashboard is preserved. The legacy bridge reports approvals. A follow-up becomes visible as Active when the bridge emits a start, tool call or approval request.

For explicit turn starts, including text-only turns, and clarification dialogs reported by Hermes, use the bundled `scripts/hermes/ccam-hermes` plugin. Copy that directory into your Hermes user's `plugins` directory under `HERMES_HOME` (default `~/.hermes`), enable it with `hermes plugins enable ccam-hermes`, and restart Hermes. It writes `~/.agent-studio/ccam-hermes-hooks.jsonl`. The dashboard prefers this feed once the file exists. When the dashboard and Hermes have different filesystem views, set `DASHBOARD_HERMES_EVENT_FILE` in each process to its path to the same file. The default feed directory respects `AGENT_STUDIO_HOME` if set.

The first read considers up to the latest 1 MiB and events within the last 24 hours. The dashboard saves its offset with the imported rows. It queries Hermes `state.db` and readable profile stores for exact child IDs using read-only connections. Set `DASHBOARD_HERMES_EVENT_FILE=0` in the dashboard environment to disable the feed.

## WorkBuddy Desktop

On the machine running WorkBuddy and the dashboard, install the monitoring hooks:

```sh
node scripts/install-workbuddy-hooks.js
```

The installer discovers existing `~/.workbuddy` and `~/.workbuddy-ai` settings directories. Use `--settings <file>` for another settings file, or `--remove` to remove this dashboard's hooks. The installer backs up an existing settings file before changing it and preserves Agent Companion and other hook commands. WorkBuddy and WorkBuddy International appear in the same **WorkBuddy** column with separate session identities.

Reload WorkBuddy if it still uses its previous hook configuration, then submit a new message. The dashboard shows live hook activity and refreshes titles for observed sessions from the local WorkBuddy database. A custom title in WorkBuddy takes precedence over its generated title. A name set through the dashboard session API takes precedence over both. Only session identifiers and display metadata are sent. Hook events pair approvals and supported question tools with their results. An asynchronous choice can stay Waiting until WorkBuddy receives another prompt or closes the session. The integration starts observing at the first new hook and does not import earlier conversations.

## CodeBuddy IDE and VS Code

From the repository on the same machine as the IDE, run:

```sh
node scripts/install-codebuddy-hooks.js
```

The installer updates settings under existing `~/.codebuddy` and `~/.codebuddycn` directories. Supply `--settings <path>` to select a different existing configuration directory. The installer preserves other hook commands and can be run again. Pass `--remove` with the same settings selection to remove the dashboard hooks. Reload the IDE or VS Code after installation, then start a fresh turn. This adapter targets the IDE and VS Code extension clients. The standalone CodeBuddy CLI has a separate hook contract.

The command hook sends a small normalized event and lets the IDE continue when the dashboard is down. For follow-up questions, it uses the tool call ID when available and a digest of the question input as a fallback. Identical concurrent questions require distinct tool call IDs to track separately.

## DeepSeek DSH

Add an entry to your DSH Cordis configuration (`$DSH_HOME/cordis.patch.yml`), pointing to the absolute file URL for `scripts/dsh-lifecycle-plugin.mjs` in this checkout. For example:

```yaml
- insert:
    - id: ccam-dsh
      name: "file:///D:/code/Code-Agent-Monitor/scripts/dsh-lifecycle-plugin.mjs"
```

Reload or restart DSH and start a turn. The bridge handles approvals, synchronous question tools, normal completion, errors, interruption, and session disposal. A question that remains pending in the background after the tool returns is outside the bridge's foreground tracking. To remove the integration, delete its Cordis entry and reload DSH.

## Targets and status

WorkBuddy, CodeBuddy, and DSH use the existing local dashboard port discovery. Set `CLAUDE_DASHBOARD_PORT` for a fixed local port. When `DASHBOARD_HOOK_TOKEN` is configured, set `CCAM_HOOK_TOKEN` or `CCAM_HOOK_TOKEN_FILE` for the sender through its environment.

A started turn appears as Working. An approval or question marks it Waiting for input until outstanding requests resolve. A finished Hermes or WorkBuddy turn moves to Completed and a new prompt reactivates the same session. An interrupted Hermes or WorkBuddy turn moves to Abandoned. During the first sync after upgrading, older Hermes waiting rows are reclassified using their stored phases. CodeBuddy and DSH show a finished turn as Waiting until the next prompt. An explicit close records the outcome and preserves a preceding error. WorkBuddy, CodeBuddy, and DSH send events live, so activity while the dashboard is unavailable may be missing. Hermes can pick up complete records that accumulated while the dashboard was stopped.

External producers can send normalized metadata using the [lifecycle hook API](./API.md#lifecycle-hook). The dashboard applies compatible events in a single SQLite transaction and publishes the existing session, agent and event WebSocket messages after the commit.
