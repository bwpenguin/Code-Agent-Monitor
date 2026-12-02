"""Write Hermes session and turn lifecycle metadata for Code Agent Monitor.

@author Son Nguyen <hoangson091104@gmail.com>
"""

import atexit
import json
import os
from pathlib import Path
from queue import Queue, Full
from threading import Thread
import time
from uuid import uuid4

HOME = Path(os.environ.get("AGENT_STUDIO_HOME") or Path.home())
EVENT_FILE = Path(
    os.environ.get("DASHBOARD_HERMES_EVENT_FILE")
    or HOME / ".agent-studio" / "ccam-hermes-hooks.jsonl"
)
QUEUE = Queue(maxsize=512)


def _write():
    while (event := QUEUE.get()) is not None:
        try:
            EVENT_FILE.parent.mkdir(parents=True, exist_ok=True)
            data = (json.dumps(event, ensure_ascii=False) + "\n").encode()
            # A single append write also keeps independent CLI/gateway writers
            # from interleaving fragments of the same record.
            fd = os.open(EVENT_FILE, os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_BINARY", 0), 0o600)
            try:
                os.write(fd, data)
            finally:
                os.close(fd)
        except OSError:
            pass


def _offer(event):
    try:
        QUEUE.put_nowait(event)
    except Full:
        pass


def _emit(action, *, session_id=None, turn_id=None, parent_session_id=None,
          cwd=None, tool_name=None, request_id=None, **_):
    if not isinstance(session_id, str) or not session_id or len(session_id) > 240:
        return
    if parent_session_id and parent_session_id != session_id:
        return
    _offer({
        "provider": "hermes",
        "action": action,
        "session_id": session_id,
        "turn_id": turn_id if isinstance(turn_id, str) else None,
        "event_id": uuid4().hex,
        "request_id": request_id if isinstance(request_id, str) else None,
        "timestamp_ms": time.time_ns() // 1_000_000,
        "cwd": cwd if isinstance(cwd, str) else None,
        "tool": tool_name if isinstance(tool_name, str) else None,
    })


def _finish(failed=False, interrupted=False, completed=None, **fields):
    if not (failed or interrupted or completed or fields.get("turn_id")):
        return
    _emit("interrupt" if interrupted else "error" if failed else "finish", **fields)


def _approval(action, tool_call_id=None, request_id=None, **fields):
    key = request_id or tool_call_id
    if key:
        _emit(action, request_id=str(key), **fields)


def register(ctx):
    if str(EVENT_FILE) == "0":
        return
    writer = Thread(target=_write, name="ccam-hermes-writer", daemon=True)
    writer.start()

    def flush_on_exit():
        _offer(None)
        writer.join(timeout=0.25)

    atexit.register(flush_on_exit)
    ctx.register_hook("on_session_start", lambda **data: _emit("open", **data))
    ctx.register_hook("pre_llm_call", lambda **data: _emit("start", **data))
    ctx.register_hook("pre_tool_call", lambda **data: _emit("step", **data))
    ctx.register_hook("pre_approval_request", lambda **data: _approval("wait", **data))
    ctx.register_hook("post_approval_response", lambda **data: _approval("resume", **data))
    ctx.register_hook("on_human_input_request", lambda **data: _approval("wait", **data))
    ctx.register_hook("on_human_input_resolved", lambda **data: _approval("resume", **data))
    ctx.register_hook("on_session_end", _finish)
    ctx.register_hook("on_session_finalize", lambda **data: _emit("close", **data))
