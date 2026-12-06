"""Portable check for a fix task: owned-files only + verify command passes. Run from the task dir (a worktree)."""
import argparse, subprocess, sys
a = argparse.ArgumentParser()
a.add_argument("--owned", nargs="+", required=True)
a.add_argument("--verify", required=True)
a = a.parse_args()
subprocess.run(["git", "add", "-N", "."], capture_output=True)
changed = subprocess.run(["git", "diff", "--name-only", "HEAD"], capture_output=True, text=True).stdout.split()
changed = [c for c in changed if c != "fix-summary.md"]
if not changed:
    sys.exit("FAIL: worker changed no files")
stray = [c for c in changed if not any(c == o or c.startswith(o.rstrip("/") + "/") for o in a.owned)]
if stray:
    sys.exit(f"FAIL: files changed outside the owned list: {stray}")
r = subprocess.run(a.verify, shell=True, capture_output=True, text=True)
print(r.stdout[-1500:], r.stderr[-1500:])
sys.exit(r.returncode)
