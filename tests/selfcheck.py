#!/usr/bin/env python3
"""Calibration self-check: the four published anchors + bundled examples."""
import json
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import engine  # noqa: E402

ANCHORS = {
    "V0": ("The total equals the sum. First, the computed hash matches the record. "
           "Second, the verified proof results derive the total. Therefore the ledger "
           "index is fixed, for example the formula in the matrix. Possibly the code "
           "remains public.",
           (38, 22, 2, 1.1685, 5.2768, "OBJECTIVE")),
    "V1": ("The affidavit records the evidence. The sealed exhibit verifies the count, "
           "and the sworn document certifies the hash of the record.",
           (21, 2, 0, 1.1467, 0.3562, "SUB-GATE")),
    "V2": ("Perhaps it seems generally true, apparently, and possibly the outcome is "
           "virtually certain, clearly and obviously.",
           (16, 0, 4, 1.1945, 0.0000, "SUB-GATE")),
    "V3": ("The record seems complete. The affidavit possibly omits the count.",
           (10, 1, 1, 1.2400, 0.0000, "SUB-GATE")),
}

passed = 0
for name, (text, exp) in ANCHORS.items():
    r = engine.analyze(text)
    got = (r["words"], r["S"], r["D"], r["pic"], r["td"], engine.disp(r["status"]))
    ok = got == exp
    passed += int(ok)
    print(f"{name}: got={got} expected={exp} -> {'PASS' if ok else 'FAIL'}")
print(f"ANCHORS: {passed} OF {len(ANCHORS)}")
assert passed == len(ANCHORS), "CALIBRATION FAILURE"

here = os.path.dirname(os.path.abspath(__file__))

golden_path = os.path.join(here, "golden.jsonl")
g_rows = g_passed = 0
with open(golden_path, encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        g_rows += 1
        if engine.audit(row["text"]) == row["audit"]:
            g_passed += 1
        else:
            print(f"GOLDEN FAIL {row['id']}")
            print("  got:", json.dumps(engine.audit(row["text"]), sort_keys=True)[:300])
            print("  exp:", json.dumps(row["audit"], sort_keys=True)[:300])
print(f"GOLDEN: {g_passed} OF {g_rows}")
assert g_passed == g_rows, "GOLDEN FAILURE"

for fn in sorted(os.listdir(os.path.join(here, "..", "examples"))):
    path = os.path.join(here, "..", "examples", fn)
    text = open(path, encoding="utf-8").read()
    res = engine.audit(text)
    print(f"{fn}: verdict={res['verdict']} S={res['readings']['S']} "
          f"D={res['readings']['D']} PIC={res['readings']['PIC']} "
          f"T_d={res['readings']['T_d']} ops={res['operations']}")
print("SELF-CHECK OK")
