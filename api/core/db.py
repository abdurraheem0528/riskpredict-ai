"""Database access for the API and the worker, as an ``rp_app`` login.

Neon free tier (contracts decision 10): the pool starts empty (``min_size=0``)
and closes connections idle for more than 60 s, so the compute can scale to
zero. Nothing holds a connection open between requests or ticks.

Serverless (Vercel): startup hooks may not run, so the pool opens itself on
first use (``open()`` is idempotent), and every connection is checked before it
is handed out: an instance that was frozen for a while finds its sockets dead.

Row-level security context (decision 3) is always transaction-local:
``set_config('app.workspace_id', ..., true)`` inside the transaction, never a
session-level ``SET`` (which would leak on a pooled connection).
"""

from __future__ import annotations

import logging
import threading
from contextlib import contextmanager
from typing import Callable, Iterator
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

log = logging.getLogger("riskpredict.db")


class Database:
    def __init__(
        self, dsn: str, *, max_size: int = 5, max_idle: float = 60.0, application_name: str = "riskpredict-api",
        connection_class: type[psycopg.Connection] | None = None, close_credential: Callable[[], None] | None = None,
    ):
        if connection_class is not None and dsn:
            raise ValueError("A custom connection must not receive a static DSN")
        if connection_class is None and not dsn:
            raise ValueError("DATABASE_URL_APP is not set")
        args = {
            "autocommit": True,  # each with conn.transaction() is a real BEGIN/COMMIT
            "row_factory": dict_row,
            "prepare_threshold": None,  # safe on pooled hosts
            "connect_timeout": 6 if connection_class is not None else 20,
        }
        if connection_class is None:
            args["application_name"] = application_name
        self._pool = ConnectionPool(
            dsn,
            min_size=0,
            max_size=max_size,
            max_idle=max_idle,
            open=False,
            timeout=8 if connection_class is not None else 20,
            check=ConnectionPool.check_connection,
            connection_class=connection_class or psycopg.Connection,
            kwargs=args,
            name=application_name,
        )
        self._close_credential = close_credential
        self._lock = threading.Lock()
        self._opened = False
        self._closed = False
        # Run once, on the first connection handed out (the API's schema check).
        self.on_first_use = None

    def open(self) -> None:
        with self._lock:
            if not self._opened and not self._closed:
                self._pool.open(wait=False)
                self._opened = True

    def close(self) -> None:
        with self._lock:
            self._closed = True
            try:
                if self._opened:
                    self._pool.close()
            finally:
                if self._close_credential is not None:
                    self._close_credential()

    @contextmanager
    def tx(self) -> Iterator[psycopg.Connection]:
        """One transaction with no session context: only `feeds` and the lookups are visible."""
        if not self._opened:
            self.open()
        with self._pool.connection() as conn:
            hook = self.on_first_use
            if hook is not None:
                hook(conn)  # clears itself once it has succeeded
            with conn.transaction():
                yield conn

    @contextmanager
    def user_tx(self, user_id: UUID | str) -> Iterator[psycopg.Connection]:
        with self.tx() as conn:
            set_user(conn, user_id)
            yield conn

    @contextmanager
    def workspace_tx(self, workspace_id: UUID | str, user_id: UUID | str | None = None) -> Iterator[psycopg.Connection]:
        """For the worker and webhooks, which have already resolved the workspace
        through a SECURITY DEFINER lookup. The API's user requests go through
        ``api.context`` instead, which checks the membership first."""
        with self.tx() as conn:
            if user_id is not None:
                set_user(conn, user_id)
            set_workspace(conn, workspace_id)
            yield conn


def set_user(conn: psycopg.Connection, user_id: UUID | str) -> None:
    conn.execute("SELECT set_config('app.user_id', %s, true)", (str(user_id),))


def set_workspace(conn: psycopg.Connection, workspace_id: UUID | str) -> None:
    conn.execute("SELECT set_config('app.workspace_id', %s, true)", (str(workspace_id),))


def schema_version(conn: psycopg.Connection) -> str | None:
    row = conn.execute("SELECT max(version) AS v FROM feeds.schema_migrations").fetchone()
    return row["v"] if row else None


def has_migration(conn: psycopg.Connection, version: str) -> bool:
    return conn.execute("SELECT 1 FROM feeds.schema_migrations WHERE version = %s", (version,)).fetchone() is not None
