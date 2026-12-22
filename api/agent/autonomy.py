"""How much the Agent may do by itself: one choice per person (docs/agent.md).

* ``ask``: it looks things up, explains and recommends. Nothing is made and nothing is proposed.
* ``assist`` (the usual one): what is private to the person happens at once; what others see waits for their click.
* ``auto``: as ``assist``, and a task may also do what the person allowed on that task beforehand.

It never widens what the person's own role allows.
"""

from __future__ import annotations

MODES = ("ask", "assist", "auto")


def mode(conn) -> str:
    row = conn.execute("SELECT mode FROM biz.agent_prefs WHERE user_id = biz.current_user_id()").fetchone()
    return row["mode"] if row else "assist"


def set_mode(conn, who, value: str) -> str:
    if value not in MODES:
        raise ValueError(value)
    conn.execute("INSERT INTO biz.agent_prefs (workspace_id, user_id, mode) VALUES (%s, %s, %s)"
                 " ON CONFLICT (workspace_id, user_id) DO UPDATE SET mode = excluded.mode",
                 (who.workspace_id, who.user_id, value))  # fmt: skip
    return value
