"""Enforce the 7-day message retention that Synapse's own purge job cannot.

Synapse's retention job purges only events older than a room's newest expired
event, so that event survives: in an idle portal its last message, and in any
room a message followed by a long gap. Every 6 h this sweep finds rooms whose
newest expired event is a message and purges history up to the first later
event. An idle room gets one first: a content-free marker sent by the room's
bridge bot (or its owner, through the double-puppet appservice). Runs in the
retention-sweep container (stdlib only). Logs counts and Matrix error codes
only, never room content or tokens.

Operator check, on a portal whose newest message is older than 7 days: run
the sweep (docker compose restart retention-sweep), then confirm that
GET /_synapse/admin/v1/rooms/<room>/messages?dir=b&limit=5 no longer returns
that message, only state events and a com.matrix-os.retention.marker event.
"""
import json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

BASE = os.environ.get("MBH_SYNAPSE_URL", "http://synapse:8008")
MAX_LIFETIME_MS = 7 * 86_400_000  # homeserver.yaml retention max_lifetime
INTERVAL_S = 6 * 3600
MAX_ROOMS, MAX_PURGES, PURGE_WAIT_S = 20_000, 500, 120
MARKER = "com.matrix-os.retention.marker"
BOT = re.compile(r"^@(whatsapp|telegram|linkedin)bot:")
OWNER = re.compile(r"^@mxo_[a-z0-9]+:")


class ApiError(Exception):
    pass


def q(value):
    return urllib.parse.quote(str(value), safe="")


def call(method, path, token, body=None, query=None, missing_ok=False):
    url = BASE + path + ("?" + urllib.parse.urlencode(query) if query else "")
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read(1 << 20) or b"{}")
    except urllib.error.HTTPError as err:
        if missing_ok and err.code == 404:
            return None
        try:
            code = json.loads(err.read(4096) or b"{}").get("errcode")
        except ValueError:
            code = None
        raise ApiError("%s %s: HTTP %d %s" % (method, path, err.code, code or ""))


def appservice_tokens(directory):
    tokens = {}
    for name in sorted(n for n in os.listdir(directory) if n.endswith(".yaml")):
        with open(os.path.join(directory, name), encoding="utf-8") as handle:
            text = handle.read()
        reg, tok = re.search(r"^id: (\S+)$", text, re.M), re.search(r'^as_token: "([^"]+)"$', text, re.M)
        if reg and tok:
            tokens[reg.group(1)] = tok.group(1)
    return tokens


def pick_sender(members, tokens):
    for user in sorted(members, key=lambda user: not BOT.match(user)):
        bot = BOT.match(user)
        reg = bot.group(1) if bot else ("doublepuppet" if OWNER.match(user) else None)
        if reg in tokens:
            return user, tokens[reg]
    return None


def list_rooms(admin):
    rooms, start = [], 0
    while True:
        page = call("GET", "/_synapse/admin/v1/rooms", admin, query={"from": start, "limit": 100})
        rooms += [room["room_id"] for room in page.get("rooms", [])]
        if len(rooms) > MAX_ROOMS:
            raise ApiError("room count above the sweep cap of %d" % MAX_ROOMS)
        nxt = page.get("next_batch")
        if nxt is None:
            return rooms
        if not isinstance(nxt, int) or nxt <= start:
            raise ApiError("rooms list returned an invalid next_batch")
        start = nxt


def purge_room(admin, tokens, room, cutoff, stats):
    base = "/_synapse/admin/v1/rooms/" + q(room)
    last = call("GET", base + "/timestamp_to_event", admin, query={"ts": cutoff, "dir": "b"}, missing_ok=True)
    if not last:
        return
    ctx = call("GET", base + "/context/" + q(last["event_id"]), admin,
               query={"limit": 0, "filter": json.dumps({"lazy_load_members": True})})
    event = ctx["event"]
    # State is never purged, and everything before a state event or a marker
    # is already removed by Synapse's own job.
    if "state_key" in event or event.get("type") == MARKER:
        return
    if stats["purged"] >= MAX_PURGES:
        stats["deferred"] += 1
        return
    later = call("GET", base + "/timestamp_to_event", admin, query={"ts": cutoff + 1, "dir": "f"}, missing_ok=True)
    target = later["event_id"] if later else None
    if not target:
        sender = pick_sender(call("GET", base + "/members", admin)["members"], tokens)
        if not sender:
            stats["no_sender"] += 1
            return
        sent = call("PUT", "/_matrix/client/v3/rooms/%s/send/%s/mbh-retention-%d" % (q(room), MARKER, cutoff),
                    sender[1], body={}, query={"user_id": sender[0]})
        target = sent["event_id"]
        stats["marked"] += 1
    purge = call("POST", "/_synapse/admin/v1/purge_history/" + q(room), admin,
                 body={"purge_up_to_event_id": target, "delete_local_events": True})
    deadline = time.monotonic() + PURGE_WAIT_S
    while True:
        status = call("GET", "/_synapse/admin/v1/purge_history_status/" + q(purge["purge_id"]), admin)["status"]
        if status == "complete":
            break
        if status != "active" or time.monotonic() > deadline:
            raise ApiError("purge ended with status %s" % status)
        time.sleep(1)
    stats["purged"] += 1


def sweep():
    with open(os.environ.get("MBH_ADMIN_TOKEN_FILE", "/run/mbh/admin-token"), encoding="utf-8") as handle:
        admin = handle.read().strip()
    tokens = appservice_tokens(os.environ.get("MBH_APPSERVICE_DIR", "/run/mbh/appservices"))
    cutoff = int(time.time() * 1000) - MAX_LIFETIME_MS
    stats = dict.fromkeys(("purged", "marked", "failed", "no_sender", "deferred"), 0)
    for room in list_rooms(admin):
        try:
            purge_room(admin, tokens, room, cutoff, stats)
        except (ApiError, OSError, ValueError, KeyError, TypeError) as err:
            stats["failed"] += 1
            print("retention sweep: room failed: %s" % err, file=sys.stderr)
    print("retention sweep: " + " ".join("%s=%d" % item for item in stats.items()), flush=True)
    return stats["failed"] == 0


def main():
    try:
        ok = sweep()
    except (ApiError, OSError, ValueError, KeyError, TypeError) as err:
        print("retention sweep failed: %s" % err, file=sys.stderr)
        ok = False
    if ok:
        with open(os.environ.get("MBH_SWEEP_HEARTBEAT", "/tmp/retention-sweep-ok"), "w", encoding="utf-8"):
            pass
    if os.environ.get("MBH_SWEEP_ONCE") == "1":
        sys.exit(0 if ok else 1)
    time.sleep(INTERVAL_S)
    # Re-exec so a bundle upgrade's new script takes effect without a restart.
    os.execv(sys.executable, [sys.executable, "-I", os.path.abspath(__file__)])


if __name__ == "__main__":
    main()
