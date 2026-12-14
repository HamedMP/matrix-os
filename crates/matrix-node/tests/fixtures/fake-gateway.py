#!/usr/bin/env python3
"""A stand-in gateway for the launch contract tests (tests/gateway_launch.rs).

It follows the gateway's side of handoff/matrix-node-2800-launch-contract.md:
two lines on the bootstrap descriptor, a private socket, one bearer claim,
/health, and exit 0 when the descriptor reaches end of file.

`<MATRIX_HOME>/mode` picks a behaviour: ready (default), exit3, crash,
never-listen, never-ready, migrating, wrong-bearer, ignore-stop,
crash-after (ready, then exit 1 after half a second), exit3-after, quit-after
(exit 0 unasked), sick-after (ready, then `failing`), busy and busy-uncounted
(work is still running when asked to quiesce), quiesce-fails, quiesce-stalls.
What it saw is written to `<MATRIX_HOME>/seen.json`.
"""
import json
import os
import secrets
import socket
import sys
import threading
import time

home = os.environ["MATRIX_HOME"]
try:
    mode = open(os.path.join(home, "mode")).read().strip()
except FileNotFoundError:
    mode = "ready"

fd = int(os.environ["MATRIX_BOOTSTRAP_FD"])
boot = socket.socket(fileno=fd)
buffered = b""
while buffered.count(b"\n") < 2:
    piece = boot.recv(4096)
    if not piece:
        sys.exit(3)
    buffered += piece
secret, identity = buffered.decode().split("\n")[:2]

fd_directory = "/dev/fd" if sys.platform == "darwin" else "/proc/self/fd"
open_fds = sorted(int(name) for name in os.listdir(fd_directory) if name.isdigit())
with open(os.path.join(home, "seen.json"), "w") as out:
    json.dump({"env": dict(os.environ), "argv": sys.argv[1:], "identity": json.loads(identity),
               "secretLength": len(secret), "cwd": os.getcwd(), "fds": open_fds}, out)

if mode == "exit3":
    sys.exit(3)
if mode == "crash":
    sys.exit(1)
if mode == "never-listen":
    time.sleep(600)

bearer = secrets.token_urlsafe(32)
state = {"claimed": False, "started": time.time(), "exit_armed": False}


def watch_supervisor():
    while True:
        try:
            gone = not boot.recv(1)
        except OSError:
            gone = True
        if gone:
            if mode == "ignore-stop":
                time.sleep(600)
            os._exit(0)


threading.Thread(target=watch_supervisor, daemon=True).start()

LATER_EXIT = {"crash-after": 1, "exit3-after": 3, "quit-after": 0}

listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
path = os.environ["MATRIX_SOCKET"]
if os.path.exists(path):
    os.unlink(path)
listener.bind(path)
listener.listen(8)


def reply(conn, status, body):
    payload = json.dumps(body).encode()
    conn.sendall(f"HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n"
                 f"Content-Length: {len(payload)}\r\nCache-Control: no-store\r\n\r\n".encode() + payload)


def health_state():
    if mode == "never-ready":
        return "starting"
    if mode == "sick-after" and time.time() - state["started"] > 0.5:
        return "failing"
    if mode == "migrating" and time.time() - state["started"] < 1.5:
        return "migrating"
    return "ready"


while True:
    conn, _ = listener.accept()
    with conn:
        raw = b""
        while b"\r\n\r\n" not in raw:
            piece = conn.recv(4096)
            if not piece:
                break
            raw += piece
        head, _, body = raw.partition(b"\r\n\r\n")
        lines = head.decode().split("\r\n")
        method, target = lines[0].split(" ")[:2]
        headers = {name.strip().lower(): value.strip()
                   for name, value in (line.split(":", 1) for line in lines[1:] if ":" in line)}
        while len(body) < int(headers.get("content-length", "0")):
            body += conn.recv(4096)
        with open(os.path.join(home, "requests.log"), "a") as log:
            entry = {"method": method, "target": target, "headers": sorted(headers)}
            if target.startswith("/supervisor/"):
                entry["body"] = body.decode()
            log.write(json.dumps(entry) + "\n")
        if headers.get("host") != "localhost" or "origin" in headers:
            reply(conn, 401, {"error": "unauthorized"})
        elif method == "GET" and target == "/health":
            health = health_state()
            reply(conn, 200, {"state": health, "version": "0.0.0-fake"})
            # Budget the ready window from observed readiness, excluding
            # process startup, socket setup and bootstrap scheduling time.
            if health == "ready" and state["claimed"] and mode in LATER_EXIT and not state["exit_armed"]:
                state["exit_armed"] = True
                threading.Timer(0.5, lambda: os._exit(LATER_EXIT[mode])).start()
        elif method == "POST" and target == "/bootstrap":
            ok = False
            try:
                ok = (not state["claimed"] and "authorization" not in headers
                      and headers.get("content-type") == "application/json" and len(body) <= 256
                      and json.loads(body) == {"secret": secret})
            except ValueError:
                ok = False
            if ok:
                state["claimed"] = True
                reply(conn, 200, {"bearer": "short" if mode == "wrong-bearer" else bearer})
            else:
                reply(conn, 401, {"error": "unauthorized"})
                if not state["claimed"]:
                    os._exit(3)
        elif headers.get("authorization") != f"Bearer {bearer}":
            reply(conn, 401, {"error": "unauthorized"})
        elif method == "POST" and target == "/supervisor/quiesce":
            try:
                asked = json.loads(body)
            except ValueError:
                asked = None
            valid = (isinstance(asked, dict) and sorted(asked) == ["onTimeout", "reason", "waitMs"]
                     and asked["reason"] in ("handover", "restart", "link", "stop")
                     and isinstance(asked["waitMs"], int) and 0 <= asked["waitMs"] <= 300000
                     and asked["onTimeout"] in ("report", "interrupt") and len(body) <= 1024)
            if not valid:
                reply(conn, 400, {"error": {"code": "invalid_request"}})
            elif mode == "quiesce-fails":
                reply(conn, 503, {"error": {"code": "unavailable"}})
            elif mode == "quiesce-stalls":
                time.sleep(600)
            elif mode == "busy" and asked["onTimeout"] == "report":
                # Like the gateway: the answer comes when the wait is over.
                time.sleep(asked["waitMs"] / 1000)
                reply(conn, 200, {"state": "busy", "active": 2})
            elif mode == "busy-uncounted" and asked["onTimeout"] == "report":
                reply(conn, 200, {"state": "busy", "active": None})
            elif mode in ("busy", "busy-uncounted"):
                reply(conn, 200, {"state": "quiesced", "interrupted": 2})
            else:
                reply(conn, 200, {"state": "quiesced", "interrupted": 0})
        elif method == "POST" and target == "/supervisor/resume":
            reply(conn, 200, {"state": "ready"})
        elif True:
            reply(conn, 200, {"ok": True})
        else:
            reply(conn, 401, {"error": "unauthorized"})
