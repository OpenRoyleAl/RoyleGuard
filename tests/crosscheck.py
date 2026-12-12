#!/usr/bin/env python3
"""Cross-check: Python engine vs JS engine, transcript-for-transcript.

Usage: python3 tests/crosscheck.py texts.jsonl   (one {"id":..,"text":..} per line)
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
import engine  # noqa: E402

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "examples", "clean-support.txt")
rows = []
with open(path, encoding="utf-8") as fh:
    for i, line in enumerate(fh):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            obj = {"id": f"row_{i}", "text": line}
        rows.append(obj)

proc = subprocess.run(
    ["node", os.path.join(HERE, "js_batch.js")],
    input="\n".join(json.dumps(r) for r in rows),
    capture_output=True, text=True, check=True)
js = {json.loads(l)["id"]: json.loads(l)["audit"] for l in proc.stdout.splitlines() if l}

bad = 0
for r in rows:
    py = engine.audit(r["text"])
    j = js.get(r["id"])
    if py != j:
        bad += 1
        if bad <= 5:
            print(f"MISMATCH {r.get('id')}")
            print("  py:", json.dumps(py, sort_keys=True)[:400])
            print("  js:", json.dumps(j, sort_keys=True)[:400])
print(f"cross-check: {len(rows) - bad}/{len(rows)} identical (python vs js)")
sys.exit(1 if bad else 0)
