"""Portable check for a review task: report exists and has the required sections."""
import sys
t = open(sys.argv[1], encoding="utf-8").read()
need = ["# Review Report", "## Findings", "## Clean", "## Assumptions"]
miss = [n for n in need if n not in t]
if miss:
    sys.exit(f"FAIL: report missing sections: {miss}")
print("ok:", len(t.split()), "words")
