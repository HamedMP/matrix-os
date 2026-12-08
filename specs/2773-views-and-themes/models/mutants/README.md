# EventFanOut mutation checks

Run from `specs/2773-views-and-themes/models` with the TLC jar pinned in
`scripts/formal/check-models.sh`. Each command uses a fresh temporary metadir.
The configs sit below the positive-check glob.

```bash
tlc="${XDG_CACHE_HOME:-$HOME/.cache}/matrix-os-tla/tla2tools-1.7.4.jar"
for cfg in mutants/*.cfg; do
  (
    states=$(mktemp -d)
    trap 'rm -rf "$states"' EXIT
    java -Xmx1g -XX:+UseParallelGC -cp "$tlc" tlc2.TLC -workers 2 \
      -config "$cfg" -metadir "$states" EventFanOut.tla
  )
done
```

| Config | Deliberate bug | Observed TLC failure |
| --- | --- | --- |
| `EventFanOut-ignore_epoch.cfg` | Client compares sequence numbers across epochs | `GapRequiresResync`, exit 13 |
| `EventFanOut-ignore_resync.cfg` | Client discards the server's resync marker | `GapRequiresResync`, exit 13 |
| `EventFanOut-ignore_window.cfg` | Server replays a suffix for a cursor older than the retained window | `ReplayMatchesCursor`, exit 13 |
| `EventFanOut-keep_repeats.cfg` | Client delivers a repeated frame | `ViewIsPrefixOfOrder`, exit 12 |
| `EventFanOut-no_reopen.cfg` | Client stays in resync after the snapshot arrives | `EventuallyConsistent`, exit 13 |
| `EventFanOut-producer_lifo.cfg` | Serializer emits one producer's queued events newest first | `ProducerFifo`, exit 12 |
| `EventFanOut-server_ignore_epoch.cfg` | Server serves a cursor from a previous epoch | `ReplayMatchesCursor`, exit 13 |
| `EventFanOut-skip_gap-agree.cfg` | Client delivers past a lost frame and disagrees with a peer | `SurfacesAgree`, exit 12 |
| `EventFanOut-skip_gap.cfg` | Client delivers past a lost frame | `ViewIsPrefixOfOrder`, exit 12 |
| `EventFanOut-stale_resume.cfg` | Client applies the snapshot but reopens from its old cursor | `ViewIsPrefixOfOrder`, exit 12 |
| `EventFanOut-volatile_tail.cfg` | Restart loses the authoritative record of a delivered event | `NoPhantom`, exit 12 |
