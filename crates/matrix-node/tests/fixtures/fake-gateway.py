#!/usr/bin/env python3
"""A stand-in gateway for the launch contract tests (tests/gateway_launch.rs).

It follows the gateway's side of handoff/matrix-node-2800-launch-contract.md:
two lines on the bootstrap descriptor, a private socket, one bearer claim,
/health, and exit 0 when the descriptor reaches end of file.

`<MATRIX_HOME>/mode` picks a behaviour: ready (default), exit3, crash,
never-listen, never-ready, migrating, wrong-bearer, ignore-stop,
crash-after (ready, then exit 1 after half a second), exit3-after, quit-after
(exit 0 unasked), sick-after (ready, then `failing`).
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

open_fds = sorted(int(name) for name in os.listdir("/proc/self/fd") if name.isdigit())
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
state = {"claimed": False, "started": time.time()}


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
if mode in LATER_EXIT:
    threading.Timer(0.5, lambda: os._exit(LATER_EXIT[mode])).start()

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
            log.write(json.dumps({"method": method, "target": target, "headers": sorted(headers)}) + "\n")
        if headers.get("host") != "localhost" or "origin" in headers:
            reply(conn, 401, {"error": "unauthorized"})
        elif method == "GET" and target == "/health":
            reply(conn, 200, {"state": health_state(), "version": "0.0.0-fake"})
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
        elif headers.get("authorization") == f"Bearer {bearer}":
            reply(conn, 200, {"ok": True})
        else:
            reply(conn, 401, {"error": "unauthorized"})
