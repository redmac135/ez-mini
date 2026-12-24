"""Exercise the normal, non-WebDriver Linux app with real X11 keyboard input.

WebKit automation can use an ephemeral storage session. This separate test runs the
same packaged executable normally, with no automation bridge, in a disposable profile
and display. Verify a committed IndexedDB value and recover it after process restart
with the startup snapshot removed.
"""

import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

SAMPLE = "Blank native durable restart 752903"
BINARY = Path("src-tauri/target/debug/ez-blank-native").resolve()


def run(*args, timeout=10, **kwargs):
    return subprocess.run(args, check=True, timeout=timeout, **kwargs)


def wait_for(check, description, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            result = check()
            if result:
                return result
        except (subprocess.SubprocessError, OSError, sqlite3.Error):
            pass
        time.sleep(0.25)
    raise AssertionError("Timed out: " + description)


def clipboard_set(text):
    run(
        "xclip", "-selection", "clipboard", "-in",
        input=text.encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )


def clipboard_read():
    return run(
        "xclip", "-selection", "clipboard", "-out",
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ).stdout.decode()


def focus_editor(window):
    run("xdotool", "windowfocus", "--sync", window)
    # Centered editor area, safely beneath the toolbar in the 1000x720 preview.
    run("xdotool", "mousemove", "--window", window, "500", "150", "click", "1")


def copy_editor(window):
    clipboard_set("clipboard sentinel, not the note")
    focus_editor(window)
    run("xdotool", "key", "--clearmodifiers", "ctrl+a", "ctrl+c")
    time.sleep(0.15)
    return clipboard_read().strip()


def committed_update(profile):
    for file in profile.rglob("IndexedDB.sqlite3"):
        with sqlite3.connect(file.as_uri() + "?mode=ro", uri=True) as db:
            # WebKit's SQLite store serializes JS values; the Yjs binary contains the
            # inserted UTF-8 text as part of its single paste update. Read a committed
            # record in the updates object store, not a WAL byte scan or snapshot.
            rows = db.execute(
                "SELECT Records.value FROM Records "
                "JOIN ObjectStoreInfo ON Records.objectStoreID = ObjectStoreInfo.id "
                "WHERE ObjectStoreInfo.name = 'updates'"
            )
            if any(isinstance(value, bytes) and SAMPLE.encode() in value for (value,) in rows):
                return True
    return False


def launch(env):
    app = subprocess.Popen([str(BINARY)], env=env)
    try:
        window = wait_for(
            lambda: run(
                "xdotool", "search", "--onlyvisible", "--pid", str(app.pid),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            ).stdout.decode().splitlines()[-1],
            "native window"
        )
        # The native window can appear before the JS editor loads.
        time.sleep(2)
        return app, window
    except BaseException:
        app.kill()
        app.wait(timeout=10)
        raise


def stop(app):
    if app is None:
        return
    if app.poll() is None:
        app.terminate()
        try:
            app.wait(timeout=10)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait(timeout=10)


def clear_snapshot(profile):
    # Never touch an actual user profile. Only remove localStorage data from the
    # isolated test profile, preserving IndexedDB. Fail if no actual snapshot
    # database can be located; otherwise a startup picture could mask failure.
    files = [
        p for p in profile.rglob("*")
        if p.is_file() and (
            "localstorage" in p.name.lower() or
            any(parent.name.lower() == "localstorage" for parent in p.parents if parent != profile)
        )
    ]
    assert files, "WebKit localStorage database not found"
    for p in files:
        p.unlink()
    print("Removed only the test profile's localStorage snapshot files.", flush=True)


def main():
    assert BINARY.is_file(), BINARY
    with tempfile.TemporaryDirectory(prefix="blank-native-restart-") as directory:
        profile = Path(directory)
        env = os.environ.copy()
        env.pop("TAURI_WEBVIEW_AUTOMATION", None)
        env.pop("TAURI_AUTOMATION", None)
        for key, child in (
            ("HOME", "home"), ("XDG_DATA_HOME", "data"),
            ("XDG_CONFIG_HOME", "config"), ("XDG_CACHE_HOME", "cache"),
        ):
            p = profile / child
            p.mkdir()
            env[key] = str(p)
        app = None
        try:
            app, window = launch(env)
            focus_editor(window)
            clipboard_set(SAMPLE)
            run("xdotool", "key", "--clearmodifiers", "ctrl+v")
            wait_for(lambda: copy_editor(window) == SAMPLE, "note typed in normal app")
            wait_for(lambda: committed_update(profile), "committed Yjs record in WebKit IndexedDB")
            print("Verified normal packaged app wrote the Yjs update to disk.", flush=True)
            # The DB transaction is committed; terminate the process, then ensure
            # the next render is loaded from the persistent update log.
            stop(app)
            app = None
            time.sleep(1)
            clear_snapshot(profile)
            assert committed_update(profile), "committed update missing after process exit"
            app, window = launch(env)
            wait_for(lambda: copy_editor(window) == SAMPLE, "recovered editor content after restart")
            assert committed_update(profile), "restarted app lost Yjs record"
            print("Real packaged WebKit app restored its committed note after process restart.", flush=True)
        finally:
            stop(app)


if __name__ == "__main__":
    main()
