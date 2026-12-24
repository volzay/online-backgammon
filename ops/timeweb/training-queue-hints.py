"""Print a temporary psql input for priority only. Never read or sort on results."""
import hashlib
import json
import pathlib
import sys

directory = pathlib.Path(sys.argv[1])
rows = {}
for path in directory.glob("*.json"):
    if path.is_symlink() or path.stat().st_size > 500000:
        continue
    entry = json.loads(path.read_bytes())["payload"]
    m = entry["manifest"]
    if entry.get("result") or m["runtimeDigest"] != "551cee2f2f3e2c27806045d36570776a7041104ddd03645f2a9a7406f0f064f6":
        continue
    source = f"{m['gameId']}:{m['fingerprint']}:{m['sourceTurnIndex']}"
    key = hashlib.sha256(source.encode()).hexdigest()[:24]
    pair = [entry["arms"][arm] for arm in ("control", "recommended")]
    plies = sum(int(a["plies"]) for a in pair)
    completed = sum(bool(a["state"].get("winner")) for a in pair)
    if 2 <= plies <= 1024 and completed < 2:
        rows[key] = max((completed, plies), rows.get(key, (0, 0)))
print("create temporary table queue_hints(k text primary key, plies int, finished_arms int);")
print("copy pg_temp.queue_hints from stdin;")
for key, (completed, plies) in rows.items():
    print(key, plies, completed, sep="\t")
print(r"\.")
