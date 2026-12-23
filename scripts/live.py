"""Run Veridair on this computer with live data, and without Docker.

On Windows double-click live.cmd, or run ``./tasks.ps1 live``. Elsewhere run ``make live``.

It needs PostgreSQL 14 or newer and Node.js 22 or newer. The database gets files of its own in
data/live and a free port, so a database you already have stays as it is. The first start loads
three months of readings and builds the web app, which takes a few minutes.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Callable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any

import asyncpg

ROOT = Path(__file__).resolve().parents[1]
HOME = ROOT / "data" / "live"
WEB = ROOT / "apps" / "web"
BUILD = ".next-live"
NEXT = "node_modules/next/dist/bin/next"
OLDEST_POSTGRES = 14  # the first with date_bin
# Only this computer can reach the site, so the demo account's password can be a simple one.
EMAIL, PASSWORD = "demo@example.com", "peshawar"

# A console of its own keeps Ctrl+C and a closed window away from a program, so it can be stopped
# in order. A process group of its own does so for Ctrl+C alone.
HIDDEN: dict[str, Any] = {"start_new_session": True}
GROUPED = HIDDEN
if sys.platform == "win32":
    HIDDEN = {"creationflags": subprocess.CREATE_NO_WINDOW}
    GROUPED = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}


class Stopped(Exception):
    """Something went wrong. The text says what, and what to do."""


def in_use(port: int) -> bool:
    with socket.socket() as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def last_lines(log: Path, count: int = 15) -> str:
    lines = log.read_text(encoding="utf-8", errors="replace").splitlines() if log.exists() else []
    return "\n".join(["", *(f"  {line}" for line in lines[-count:]), f"The whole log: {log}"])


def run(
    what: str, command: Sequence[str | Path], cwd: Path, env: Mapping[str, str], log: Path
) -> None:
    """Run one step to its end. Its output goes to a log, which is shown only if it fails."""
    with log.open("wb") as output:
        done = subprocess.run(command, cwd=cwd, env=env, stdout=output, stderr=subprocess.STDOUT)
    if done.returncode:
        raise Stopped(f"{what} failed.{last_lines(log)}")


# --- The database -----------------------------------------------------------------------------


def installed() -> Iterator[Path]:
    """Folders that may hold PostgreSQL's programs."""
    if folder := os.environ.get("POSTGRES_BIN"):
        yield Path(folder)
    if found := shutil.which("postgres"):
        yield Path(found).resolve().parent
    for base, pattern in (
        ("C:/Program Files/PostgreSQL", "*/bin"),
        ("/usr/lib/postgresql", "*/bin"),
        ("/usr", "pgsql-*/bin"),
        ("/opt/homebrew/opt", "postgresql*/bin"),
        ("/usr/local/opt", "postgresql*/bin"),
        ("/Applications/Postgres.app/Contents/Versions", "*/bin"),
    ):
        yield from sorted(Path(base).glob(pattern))


def find_postgres(files: Path) -> Path:
    """The newest PostgreSQL here, or the version that made these files: others can't read them."""
    versions: dict[int, Path] = {}
    for folder in installed():
        if program := shutil.which("postgres", path=str(folder)):
            shown = subprocess.run([program, "--version"], capture_output=True, text=True).stdout
            if version := re.search(r"\d+", shown):
                versions.setdefault(int(version[0]), folder)
    made_by = files / "PG_VERSION"
    if made_by.exists():
        needed = int(made_by.read_text())
        if needed not in versions:
            raise Stopped(
                f"The database in {files} was made by PostgreSQL {needed}, which isn't here any "
                f"more. Install it again, or delete {files} to start with an empty database."
            )
        return versions[needed]
    if not versions or max(versions) < OLDEST_POSTGRES:
        raise Stopped(
            f"This needs PostgreSQL {OLDEST_POSTGRES} or newer. Install it from "
            "https://www.postgresql.org/download and start again. If it is in an unusual place, "
            "set POSTGRES_BIN to its bin folder."
        )
    return versions[max(versions)]


def secret(file: Path) -> str:
    """A random password, kept beside the database that it opens."""
    if not file.exists():
        file.touch(mode=0o600)
        file.write_text(secrets.token_urlsafe(24), encoding="ascii")
    return file.read_text(encoding="ascii")


class Database:
    """A PostgreSQL server with files of its own, which only this computer can reach."""

    def __init__(self, home: Path) -> None:
        self.files, self.log = home / "pg", home / "postgres.log"
        self.programs = find_postgres(self.files)
        self._home = home
        self._owner, self._reader = secret(home / "owner.key"), secret(home / "reader.key")
        self.port = 0
        self.server: subprocess.Popen[bytes] | None = None

    def urls(self) -> dict[str, str]:
        base = "postgresql+asyncpg://{}:{}@127.0.0.1:{}/veridair"
        return {
            "DATABASE_URL": base.format("veridair", self._owner, self.port),
            "DATABASE_RO_URL": base.format("veridair_ro", self._reader, self.port),
        }

    def _program(self, name: str) -> str:
        return shutil.which(name, path=str(self.programs)) or name

    def _create(self) -> None:
        # Made under another name first, so an interrupted start doesn't leave half a database.
        draft = self._home / "pg.new"
        if draft.exists():
            shutil.rmtree(draft)
        run(
            "Creating the database",
            [
                *(self._program("initdb"), "-D", draft, "-U", "veridair", "-E", "UTF8"),
                *("--locale=C", "--auth=scram-sha-256", f"--pwfile={self._home / 'owner.key'}"),
            ],
            self._home,
            os.environ,
            self.log,
        )
        draft.rename(self.files)

    async def _connect(self, port: int) -> asyncpg.Connection | None:
        """None while the server isn't ready."""
        try:
            return await asyncpg.connect(
                host="127.0.0.1",
                port=port,
                user="veridair",
                password=self._owner,
                database="postgres",
                timeout=2,
            )
        except (OSError, TimeoutError, asyncpg.PostgresError):
            return None

    async def _open(self, port: int) -> bool:
        """Whether our server answers on this port. If it does, it has our database afterwards."""
        if (connection := await self._connect(port)) is None:
            return False
        try:
            query = "SELECT 1 FROM pg_database WHERE datname = 'veridair'"
            if not await connection.fetchval(query):
                await connection.execute("CREATE DATABASE veridair")
        finally:
            await connection.close()
        return True

    def start(self) -> None:
        if not self.files.exists():
            self._create()
        lock = self.files / "postmaster.pid"
        if lock.exists():  # still running, if the last window was closed the hard way
            for line in lock.read_text().splitlines()[3:4]:
                self.port = int(line)
                if asyncio.run(self._open(self.port)):
                    return
        self.port = next(p for p in range(5435, 5535) if not in_use(p))
        settings = {
            "listen_addresses": "127.0.0.1",
            "unix_socket_directories": "",
            "port": self.port,
            "timezone": "UTC",
            "shared_buffers": "64MB",
            "max_connections": 40,
            "jit": "off",
        }
        command = [self._program("postgres"), "-D", str(self.files)]
        for name, value in settings.items():
            command += ["-c", f"{name}={value}"]
        with self.log.open("wb") as output:
            self.server = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                **HIDDEN,
            )
        deadline = time.monotonic() + 90
        while not asyncio.run(self._open(self.port)):
            if self.server.poll() is not None or time.monotonic() > deadline:
                raise Stopped(f"PostgreSQL didn't start.{last_lines(self.log)}")
            time.sleep(0.2)

    def stop(self) -> None:
        if not (self.files / "postmaster.pid").exists():
            return
        command = [self._program("pg_ctl"), "stop", "-D", str(self.files), "-m", "fast", "-t", "20"]
        subprocess.run(command, capture_output=True, stdin=subprocess.DEVNULL, **HIDDEN)


# --- The web app ------------------------------------------------------------------------------


def build_web(node: str, home: Path, settings: Mapping[str, str]) -> None:
    """Build the web app, unless this version of it was built before with the same settings."""
    if not (WEB / "node_modules").exists():
        print("  Installing the web app's packages")
        npm = shutil.which("npm") or "npm"
        run("npm ci", [npm, "ci"], WEB, os.environ, home / "build.log")
    marker, built = home / "build.json", WEB / BUILD / "BUILD_ID"
    parts = [WEB / n for n in ("app", "components", "lib", "public")]
    files = [f for part in parts for f in part.rglob("*") if f.is_file()]
    files += [WEB / "next.config.ts", WEB / "postcss.config.mjs", WEB / "package-lock.json"]
    if built.exists() and marker.exists():
        known = json.loads(marker.read_text(encoding="utf-8"))
        unchanged = max(f.stat().st_mtime for f in files) < built.stat().st_mtime
        if unchanged and known == {**settings, "build": built.read_text()}:
            return
    print("  Building the web app, about a minute")
    environment = {**os.environ, **settings}
    run("Building the web app", [node, NEXT, "build"], WEB, environment, home / "build.log")
    marker.write_text(json.dumps({**settings, "build": built.read_text()}), encoding="utf-8")


# --- Start, watch, stop -----------------------------------------------------------------------


def start(command: Sequence[str | Path], cwd: Path, env: Mapping[str, str], log: Path) -> Any:
    with log.open("wb") as output:
        return subprocess.Popen(
            command,
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            **GROUPED,
        )


def stop(server: subprocess.Popen[bytes]) -> None:
    if server.poll() is not None:
        return
    try:
        # On Windows this is the only polite way to ask, and it needs a shared console.
        server.send_signal(getattr(signal, "CTRL_BREAK_EVENT", signal.SIGTERM))
        server.wait(8)
    except (OSError, subprocess.TimeoutExpired):
        server.kill()
        server.wait(8)


def when_window_closes(action: Callable[[], None]) -> object:
    """Windows gives a closed console a few seconds. Keep the result, or the handler is lost."""
    if sys.platform != "win32":
        return None
    import ctypes

    def handle(event: int) -> int:
        if event not in (2, 5, 6):  # closed, signed out, shut down
            return 0
        action()
        return 1

    handler = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_uint)(handle)
    ctypes.windll.kernel32.SetConsoleCtrlHandler(handler, 1)
    return handler


def name_window(title: str) -> None:
    """Next.js puts its own name on the window, which says little about what closing it stops."""
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.kernel32.SetConsoleTitleW(title)


def wait_until_ready(url: str, servers: Mapping[str, subprocess.Popen[bytes]], home: Path) -> None:
    deadline = time.monotonic() + 180
    while True:
        check(servers, home)
        try:
            with urllib.request.urlopen(url, timeout=5) as answer:
                if json.load(answer)["status"] == "ok":
                    return
        except (OSError, ValueError, KeyError, urllib.error.URLError):
            pass
        if time.monotonic() > deadline:
            raise Stopped(f"The server didn't answer in time.{last_lines(home / 'api.log')}")
        time.sleep(0.5)


def check(servers: Mapping[str, subprocess.Popen[bytes]], home: Path) -> None:
    for name, server in servers.items():
        if server.poll() is not None:
            raise Stopped(f"The {name} server stopped.{last_lines(home / f'{name}.log')}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Veridair with live data, without Docker.")
    parser.add_argument("--port", type=int, default=3000, help="where the site opens")
    parser.add_argument("--api-port", type=int, default=8000)
    parser.add_argument("--no-browser", action="store_true", help="don't open the site")
    options = parser.parse_args()
    for port in (options.port, options.api_port):
        if in_use(port):
            raise Stopped(
                f"Port {port} is in use. Close the other Veridair, or the program that uses it, "
                "and start again."
            )
    if (node := shutil.which("node")) is None:
        raise Stopped("This needs Node.js 22 or newer. Install it from https://nodejs.org.")

    HOME.mkdir(parents=True, exist_ok=True)
    site, api = f"http://localhost:{options.port}", f"http://127.0.0.1:{options.api_port}"
    database = Database(HOME)
    servers: dict[str, subprocess.Popen[bytes]] = {}

    def stop_all() -> None:
        for server in servers.values():
            stop(server)
        database.stop()

    handler = when_window_closes(stop_all)
    for name in ("SIGTERM", "SIGBREAK"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), lambda *_: sys.exit(0))
    try:
        print("Starting Veridair with live data")
        database.start()
        environment = {
            **os.environ,
            **database.urls(),
            "REDIS_URL": "memory://",
            "OBJECT_STORE_PATH": str(HOME / "objects"),
            "WEB_ORIGIN": site,
            "DEMO_PASSWORD": PASSWORD,
            "PYTHONUTF8": "1",
            "PYTHONUNBUFFERED": "1",
        }
        python, log = sys.executable, HOME / "setup.log"
        upgrade = [python, "-m", "alembic", "upgrade", "head"]
        run("Preparing the tables", upgrade, ROOT / "apps" / "api", environment, log)
        run("Setup", [python, "-m", "veridair_api.bootstrap"], ROOT, environment, log)
        print("  Checking the sensors. The first time, their history is loaded")
        seed = [python, "-m", "veridair_api.seed", "--live"]
        if subprocess.run(seed, cwd=ROOT, env=environment).returncode:
            raise Stopped("Loading the sensors failed. The lines above say why.")
        build = {"BUILD_DIR": BUILD, "API_URL": api, "NEXT_PUBLIC_STATUS_PAGE": "peshawar"}
        build_web(node, HOME, build)

        serve = [python, "-m", "uvicorn", "veridair_api.main:app", "--host", "127.0.0.1"]
        serve += ["--port", str(options.api_port), "--no-access-log"]
        # If the API closes an idle connection just as the web server uses it again, that request
        # fails. So it waits much longer than the web server, which gives up after 5 seconds.
        serve += ["--timeout-keep-alive", "130"]
        servers["api"] = start(serve, ROOT, environment, HOME / "api.log")
        pages = [node, NEXT, "start", "-H", "127.0.0.1", "-p", str(options.port)]
        servers["web"] = start(pages, WEB, {**os.environ, **build}, HOME / "web.log")
        for address in (api, f"http://127.0.0.1:{options.port}"):
            wait_until_ready(f"{address}/v1/health", servers, HOME)
        name_window("Veridair")
        print(f"\nVeridair is running: {site}")
        print(f"Sign in as {EMAIL} with the password {PASSWORD}")
        print("New readings arrive every 15 minutes. To stop, close this window or press Ctrl+C.")
        if not options.no_browser:
            webbrowser.open(site)
        while True:
            check(servers, HOME)
            time.sleep(1)
    except KeyboardInterrupt:
        print("Stopping")
    finally:
        stop_all()
        del handler


if __name__ == "__main__":
    try:
        main()
    except Stopped as problem:
        raise SystemExit(str(problem)) from None
