#!/usr/bin/env python3
"""Plain-Python self-test for mini_cerebro.py live run publishing."""
import datetime
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

# Ensure agy-cerebro directory is in sys.path
HERE = pathlib.Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import mini_cerebro


def test_passing_run_and_live_snapshot():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work"
        runs_dir = tmp_path / "runs"
        snapshot_file = tmp_path / "snapshot.json"
        worker_script = tmp_path / "worker.py"

        # Worker script: writes expected output file and reads run file while live
        worker_code = """import json, pathlib, sys, time

runs_dir = pathlib.Path(sys.argv[1])
snapshot_out = pathlib.Path(sys.argv[2])

# Write expected output file
pathlib.Path("expected.txt").write_text("ok", encoding="utf-8")

# Poll runs_dir to record live snapshot
deadline = time.time() + 5.0
snapshot_recorded = False
while time.time() < deadline:
    files = list(runs_dir.glob("*.json"))
    if files:
        try:
            data = json.loads(files[0].read_text(encoding="utf-8"))
            if data.get("state") == "live" and any(t.get("status") == "running" for t in data.get("tasks", [])):
                snapshot_out.write_text(json.dumps(data), encoding="utf-8")
                snapshot_recorded = True
                break
        except Exception:
            pass
    time.sleep(0.01)

if not snapshot_recorded:
    sys.exit(2)
"""
        worker_script.write_text(worker_code, encoding="utf-8")

        manifest = {
            "run_name": "test-pass",
            "workdir": str(workdir),
            "runs_dir": str(runs_dir),
            "max_parallel": 1,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
                str(runs_dir),
                str(snapshot_file),
            ],
            "tasks": [
                {
                    "key": "task-pass-1",
                    "spec": "do passing task",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                }
            ],
        }

        # Override heartbeat so test does not wait 20s
        mini_cerebro.HEARTBEAT_S = 0.05

        res = mini_cerebro.run_swarm(manifest)
        assert len(res) == 1 and res[0]["pass"] is True, f"Task did not pass: {res}"

        # 1. Assert live snapshot observed by worker mid-run
        assert snapshot_file.is_file(), "Snapshot file was not written by worker"
        live_snap = json.loads(snapshot_file.read_text(encoding="utf-8"))
        assert live_snap["state"] == "live", f"Expected state 'live', got {live_snap.get('state')}"
        assert live_snap["finished"] is False, f"Expected finished False, got {live_snap.get('finished')}"
        assert len(live_snap["tasks"]) == 1
        live_task = live_snap["tasks"][0]
        assert live_task["key"] == "task-pass-1"
        assert live_task["status"] == "running", f"Expected task status 'running', got {live_task.get('status')}"
        assert live_task["attempts"] == 1, f"Expected attempts 1, got {live_task.get('attempts')}"

        # 2. Assert final run file in runs_dir
        run_files = list(runs_dir.glob("*.json"))
        assert len(run_files) == 1, f"Expected 1 run file, found: {run_files}"
        run_file = run_files[0]
        final_data = json.loads(run_file.read_text(encoding="utf-8"))

        # Exact keys verification
        expected_run_keys = {
            "run_id", "run_name", "state", "started_at", "elapsed_s",
            "pass", "fail", "finished", "tokens", "usage", "tasks"
        }
        assert set(final_data.keys()) == expected_run_keys, f"Mismatch in run keys: {set(final_data.keys()) ^ expected_run_keys}"

        expected_task_keys = {
            "key", "engine", "model", "status", "attempts",
            "elapsed_s", "timeout_s", "verdict", "check_output_tail", "tokens", "usage"
        }
        assert set(final_data["tasks"][0].keys()) == expected_task_keys, f"Mismatch in task keys: {set(final_data['tasks'][0].keys()) ^ expected_task_keys}"

        assert final_data["run_name"] == "test-pass"
        assert final_data["run_id"].startswith("test-pass-")
        assert final_data["state"] == "done", f"Expected state 'done', got {final_data.get('state')}"
        assert final_data["finished"] is True, f"Expected finished True, got {final_data.get('finished')}"
        assert final_data["pass"] == 1, f"Expected pass 1, got {final_data.get('pass')}"
        assert final_data["fail"] == 0, f"Expected fail 0, got {final_data.get('fail')}"
        assert final_data["tokens"] == 0, f"Expected tokens 0, got {final_data.get('tokens')}"
        assert isinstance(final_data["elapsed_s"], int)

        # Assert started_at is parseable ISO 8601 UTC string
        started_at_str = final_data["started_at"]
        parsed_dt = datetime.datetime.fromisoformat(started_at_str)
        assert parsed_dt.tzinfo is not None, "started_at must have timezone info"

        # Assert task fields
        assert len(final_data["tasks"]) == 1
        t = final_data["tasks"][0]
        assert t["key"] == "task-pass-1"
        assert t["engine"] == os.path.basename(sys.executable)
        assert t["model"] == "gemini-4-hydrogen-medium"
        assert t["status"] == "done", f"Expected status 'done', got {t.get('status')}"
        assert t["verdict"] == "PASS", f"Expected verdict 'PASS', got {t.get('verdict')}"
        assert t["attempts"] == 1
        assert t["timeout_s"] == 30
        assert t["check_output_tail"] == []
        assert t["tokens"] == 0
        assert isinstance(t["elapsed_s"], int)


def test_failing_run():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work_fail"
        runs_dir = tmp_path / "runs_fail"
        worker_script = tmp_path / "worker_fail.py"

        # Worker script: writes expected.txt
        worker_script.write_text(
            'import pathlib\npathlib.Path("expected.txt").write_text("ok", encoding="utf-8")\n',
            encoding="utf-8",
        )

        manifest = {
            "run_name": "test-fail",
            "workdir": str(workdir),
            "runs_dir": str(runs_dir),
            "max_parallel": 1,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
            ],
            "tasks": [
                {
                    "key": "task-failing-1",
                    "spec": "do failing task",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.stdout.write(\'CHECK FAILED reason line 1\\nCHECK FAILED reason line 2\\n\'); sys.exit(1)"',
                }
            ],
        }

        mini_cerebro.HEARTBEAT_S = 0.05
        res = mini_cerebro.run_swarm(manifest)
        assert len(res) == 1 and res[0]["pass"] is False, f"Expected task failure: {res}"

        run_files = list(runs_dir.glob("*.json"))
        assert len(run_files) == 1, f"Expected 1 run file, found: {run_files}"
        final_data = json.loads(run_files[0].read_text(encoding="utf-8"))

        assert final_data["state"] == "done"
        assert final_data["finished"] is True
        assert final_data["pass"] == 0
        assert final_data["fail"] == 1

        assert len(final_data["tasks"]) == 1
        t = final_data["tasks"][0]
        assert t["key"] == "task-failing-1"
        assert t["status"] == "failed", f"Expected status 'failed', got {t.get('status')}"
        assert t["verdict"] == "FAIL", f"Expected verdict 'FAIL', got {t.get('verdict')}"
        assert t["attempts"] == 2  # retried once
        assert isinstance(t["check_output_tail"], list)
        assert len(t["check_output_tail"]) > 0, "check_output_tail must be non-empty on failure"
        assert any("CHECK FAILED reason line 2" in line for line in t["check_output_tail"]), f"Unexpected tail: {t['check_output_tail']}"


def test_heartbeat_injectable():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work_hb"
        runs_dir = tmp_path / "runs_hb"
        worker_script = tmp_path / "worker_hb.py"
        record_file = tmp_path / "hb_record.json"

        # Worker script: writes expected.txt, records run file mtime, sleeps 150ms, records mtime again
        worker_code = """import json, pathlib, sys, time

runs_dir = pathlib.Path(sys.argv[1])
record_out = pathlib.Path(sys.argv[2])

pathlib.Path("expected.txt").write_text("ok", encoding="utf-8")

# Wait for run file to appear
deadline = time.time() + 5.0
rf = None
while time.time() < deadline:
    files = list(runs_dir.glob("*.json"))
    if files:
        rf = files[0]
        break
    time.sleep(0.01)

mtime1 = rf.stat().st_mtime_ns
time.sleep(0.15)
mtime2 = rf.stat().st_mtime_ns

record_out.write_text(json.dumps({"mtime1": mtime1, "mtime2": mtime2}), encoding="utf-8")
"""
        worker_script.write_text(worker_code, encoding="utf-8")

        manifest = {
            "run_name": "test-hb",
            "workdir": str(workdir),
            "runs_dir": str(runs_dir),
            "max_parallel": 1,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
                str(runs_dir),
                str(record_file),
            ],
            "tasks": [
                {
                    "key": "task-hb-1",
                    "spec": "hb task",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                }
            ],
        }

        # Inject fast heartbeat interval: 50ms (overriding default 20s)
        mini_cerebro.HEARTBEAT_S = 0.05
        mini_cerebro.run_swarm(manifest)

        assert record_file.is_file(), "Heartbeat record file missing"
        rec = json.loads(record_file.read_text(encoding="utf-8"))
        # Since heartbeat is 50ms and sleep is 150ms, heartbeat thread must have updated mtime
        assert rec["mtime2"] > rec["mtime1"], f"Heartbeat did not update mtime: {rec}"


def test_advisory_publishing_on_unwritable_runs_dir():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work_adv"
        worker_script = tmp_path / "worker_adv.py"

        # Make runs_dir point to an impossible directory (a file treated as a directory)
        dummy_file = tmp_path / "not_a_dir"
        dummy_file.write_text("blocked", encoding="utf-8")
        bad_runs_dir = dummy_file / "subfolder"

        worker_script.write_text(
            'import pathlib\npathlib.Path("expected.txt").write_text("ok", encoding="utf-8")\n',
            encoding="utf-8",
        )

        manifest = {
            "run_name": "test-adv",
            "workdir": str(workdir),
            "runs_dir": str(bad_runs_dir),
            "max_parallel": 1,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
            ],
            "tasks": [
                {
                    "key": "task-adv-1",
                    "spec": "adv task",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                }
            ],
        }

        # Publishing failure must be completely swallowed and not crash the swarm
        res = mini_cerebro.run_swarm(manifest)
        assert len(res) == 1 and res[0]["pass"] is True
        assert (workdir / "results.json").is_file()


def test_subprocess_cli_invocation():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work_cli"
        runs_dir = tmp_path / "runs_cli"
        worker_script = tmp_path / "worker_cli.py"

        worker_script.write_text(
            'import pathlib\npathlib.Path("expected.txt").write_text("cli_ok", encoding="utf-8")\n',
            encoding="utf-8",
        )

        manifest = {
            "run_name": "test-cli",
            "workdir": str(workdir),
            "runs_dir": str(runs_dir),
            "max_parallel": 1,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
            ],
            "tasks": [
                {
                    "key": "task-cli-1",
                    "spec": "cli task",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                }
            ],
        }

        m_file = tmp_path / "swarm.json"
        m_file.write_text(json.dumps(manifest), encoding="utf-8")

        env = os.environ.copy()
        env["CEREBRO_HEARTBEAT_S"] = "0.05"
        cp = subprocess.run(
            [sys.executable, str(HERE / "mini_cerebro.py"), str(m_file), "--max-parallel", "1"],
            capture_output=True,
            text=True,
            env=env,
        )
        assert cp.returncode == 0, f"CLI exited with {cp.returncode}: {cp.stderr}"
        run_files = list(runs_dir.glob("*.json"))
        assert len(run_files) == 1, f"Expected 1 run file, got {run_files}"
        cli_run = json.loads(run_files[0].read_text(encoding="utf-8"))
        assert cli_run["state"] == "done"
        assert cli_run["pass"] == 1


def test_parse_usage():
    # 1. The example line
    example = (
        '{"conversation_id":"c-123","status":"SUCCESS","response":"ok\\n","duration_seconds":2.8,'
        '"num_turns":1,"usage":{"input_tokens":12608,"output_tokens":1,"thinking_tokens":0,'
        '"cache_read_tokens":0,"total_tokens":12609}}'
    )
    tokens, resp = mini_cerebro.parse_usage(example)
    assert tokens == 12609, f"Expected 12609, got {tokens}"
    assert resp == "ok\n", f"Expected 'ok\\n', got {resp!r}"

    # Also with noise lines preceding the JSON line
    with_noise = f"some noise output\nstderr warning line\n{example}"
    tokens, resp = mini_cerebro.parse_usage(with_noise)
    assert tokens == 12609
    assert resp == "ok\n"

    # 2. A line without total_tokens (sums the parts)
    without_total = (
        '{"response":"done","usage":{"input_tokens":500,"output_tokens":40,"thinking_tokens":10}}'
    )
    tokens, resp = mini_cerebro.parse_usage(without_total)
    assert tokens == 550, f"Expected 550, got {tokens}"
    assert resp == "done", f"Expected 'done', got {resp!r}"

    # Missing parts count 0
    missing_parts = '{"response":"partial","usage":{"input_tokens":100,"output_tokens":20}}'
    tokens, resp = mini_cerebro.parse_usage(missing_parts)
    assert tokens == 120, f"Expected 120, got {tokens}"
    assert resp == "partial"

    # 3. Garbage
    assert mini_cerebro.parse_usage("some random stdout garbage\nnot json") == (0, None)
    assert mini_cerebro.parse_usage('{"not": "usage", "foo": "bar"}') == (0, None)

    # 4. Empty
    assert mini_cerebro.parse_usage("") == (0, None)
    assert mini_cerebro.parse_usage("   \n\n  ") == (0, None)
    assert mini_cerebro.parse_usage(None) == (0, None)


def test_parse_usage_detail():
    line = ('{"usage":{"input_tokens":105788,"output_tokens":2309,"thinking_tokens":955,'
            '"cache_read_tokens":129180,"total_tokens":108097}}')
    assert mini_cerebro.parse_usage_detail(line) == {
        "input": 105788, "output": 2309, "thinking": 955, "cache_read": 129180, "total": 108097}

    no_total = '{"usage":{"input_tokens":500,"output_tokens":40,"thinking_tokens":10}}'
    d = mini_cerebro.parse_usage_detail(no_total)
    assert d["total"] == 550 and d["cache_read"] == 0, d

    d = mini_cerebro.parse_usage_detail('{"usage":{"input_tokens":5,"thinking_tokens":true}}')
    assert d["thinking"] == 0 and d["total"] == 5, d

    for bad in ("garbage\nnot json", "", None):
        assert mini_cerebro.parse_usage_detail(bad) is None



def test_tokens_recorded():
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = pathlib.Path(tmp_dir)
        workdir = tmp_path / "work_tok"
        runs_dir = tmp_path / "runs_tok"
        worker_script = tmp_path / "worker_tok.py"

        # Worker script: writes expected output file.
        # If arg is "json", prints noise line then JSON with total_tokens 12609.
        # Otherwise, prints plain text only.
        worker_code = """import json, pathlib, sys

pathlib.Path("expected.txt").write_text("ok", encoding="utf-8")
mode = sys.argv[1] if len(sys.argv) > 1 else "plain"
if mode == "json":
    print("noise line preceding json")
    payload = {
        "conversation_id": "test-c1",
        "status": "SUCCESS",
        "response": "ok\\n",
        "duration_seconds": 2.8,
        "num_turns": 1,
        "usage": {
            "input_tokens": 12000,
            "output_tokens": 500,
            "thinking_tokens": 109,
            "cache_read_tokens": 9000,
            "total_tokens": 12609,
        },
    }
    print(json.dumps(payload))
else:
    print("plain text only without usage json")
"""
        worker_script.write_text(worker_code, encoding="utf-8")

        manifest = {
            "run_name": "test-tok",
            "workdir": str(workdir),
            "runs_dir": str(runs_dir),
            "max_parallel": 2,
            "engine_cmd": [
                sys.executable,
                str(worker_script),
                "{spec}",
            ],
            "tasks": [
                {
                    "key": "task-tokens-1",
                    "spec": "json",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                },
                {
                    "key": "task-tokens-2",
                    "spec": "plain",
                    "expect_files": ["expected.txt"],
                    "timeout_s": 30,
                    "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
                },
            ],
        }

        mini_cerebro.HEARTBEAT_S = 0.05
        res = mini_cerebro.run_swarm(manifest)
        assert len(res) == 2 and all(r["pass"] for r in res), f"Tasks failed: {res}"

        # 1. Assert results.json's task "tokens"
        results_file = workdir / "results.json"
        assert results_file.is_file(), "results.json was not created"
        results_data = {r["key"]: r for r in json.loads(results_file.read_text(encoding="utf-8"))}
        assert results_data["task-tokens-1"]["tokens"] == 12609, f"Expected 12609, got {results_data['task-tokens-1'].get('tokens')}"
        assert results_data["task-tokens-2"]["tokens"] == 0, f"Expected 0, got {results_data['task-tokens-2'].get('tokens')}"
        expected_usage = {"input": 12000, "output": 500, "thinking": 109, "cache_read": 9000}
        assert results_data["task-tokens-1"]["usage"] == expected_usage, results_data["task-tokens-1"].get("usage")

        # 2. Assert run file's task "tokens" and run-level "tokens"
        run_files = list(runs_dir.glob("*.json"))
        assert len(run_files) == 1, f"Expected 1 run file, found: {run_files}"
        run_data = json.loads(run_files[0].read_text(encoding="utf-8"))
        run_tasks = {t["key"]: t for t in run_data["tasks"]}
        assert run_tasks["task-tokens-1"]["tokens"] == 12609, f"Expected 12609, got {run_tasks['task-tokens-1'].get('tokens')}"
        assert run_tasks["task-tokens-2"]["tokens"] == 0, f"Expected 0, got {run_tasks['task-tokens-2'].get('tokens')}"
        assert run_data["tokens"] == 12609, f"Expected run tokens 12609, got {run_data.get('tokens')}"
        zeros = {"input": 0, "output": 0, "thinking": 0, "cache_read": 0}
        assert run_tasks["task-tokens-1"]["usage"] == expected_usage, run_tasks["task-tokens-1"].get("usage")
        assert run_tasks["task-tokens-2"]["usage"] == zeros, run_tasks["task-tokens-2"].get("usage")
        assert run_data["usage"] == expected_usage, run_data.get("usage")

        # 3. Assert task logs: response text and [tokens: N] recorded
        log1 = (workdir / "logs" / "task-tokens-1.log").read_text(encoding="utf-8")
        assert "[tokens: 12609 |" in log1
        assert "in 12000 · out 500 · think 109 · cache 9000" in log1
        assert "ok\n" in log1
        assert "noise line preceding json" not in log1

        log2 = (workdir / "logs" / "task-tokens-2.log").read_text(encoding="utf-8")
        assert "plain text only without usage json" in log2
        assert "[tokens:" not in log2


GOOD_SPEC = (
    "You own only src/a.py. Fix parse_row so a None cell returns an empty string. "
    "Run python -m pytest tests -q and make it pass. Write ./summary.md."
)
GOOD_CHECK = 'python "{cerebro_dir}/check_fix.py" --owned src/a.py'


def _task(key="t1", **kw):
    d = {"key": key, "spec": GOOD_SPEC, "check": GOOD_CHECK, "expect_files": ["summary.md"]}
    d.update(kw)
    return d


def _manifest(tasks, **kw):
    m = {"run_name": "x", "workdir": os.path.join(tempfile.gettempdir(), "mc-lint-nonexistent-workdir"), "tasks": tasks}
    m.update(kw)
    return m


def _hits(findings, prefix, needle):
    return [f for f in findings if f.startswith(prefix) and needle in f]


def test_lint_clean():
    assert mini_cerebro.lint_manifest(_manifest([_task()])) == []


def test_lint_missing_check():
    for chk in (None, "", "   "):
        t = _task()
        if chk is None:
            del t["check"]
        else:
            t["check"] = chk
        f = mini_cerebro.lint_manifest(_manifest([t]))
        assert len(f) == 1 and f[0].startswith("t1:") and "no check" in f[0], f
        assert not _hits(f, "t1:", "cannot fail")


def test_lint_check_cannot_fail():
    for chk in ("true", ":", "exit 0", "echo ok", "echo a && printf b", "true; echo done", "echo ok\ntrue"):
        f = mini_cerebro.lint_manifest(_manifest([_task(check=chk)]))
        assert _hits(f, "t1:", "cannot fail"), (chk, f)
    for chk in ("python check.py", "echo x && exit 1", "echo ok | grep -q x", "test -f a.txt"):
        f = mini_cerebro.lint_manifest(_manifest([_task(check=chk)]))
        assert not _hits(f, "t1:", "cannot fail"), (chk, f)


def test_lint_check_silent():
    for chk in ("test -f out.md", "[ -s out.md ]", "grep -q foo out.md", "grep -rq foo .", "cmp -s a b"):
        f = mini_cerebro.lint_manifest(_manifest([_task(check=chk)]))
        assert _hits(f, "t1:", "without saying why"), (chk, f)
    for chk in ('python "{cerebro_dir}/check_report.py" report.md', "grep foo out.md", "test -f a && python x.py", "grep -q x f | tee log"):
        f = mini_cerebro.lint_manifest(_manifest([_task(check=chk)]))
        assert not _hits(f, "t1:", "without saying why"), (chk, f)


def test_lint_spec_rules():
    f = mini_cerebro.lint_manifest(_manifest([_task(spec="Fix it.")]))
    assert _hits(f, "t1:", "underspecified")
    f = mini_cerebro.lint_manifest(_manifest([_task(spec="Read /tmp/instructions.md and do what it says.")]))
    assert _hits(f, "t1:", "only points at another file")
    long_spec = GOOD_SPEC + " Read docs/context.md for background. " + "More detail here. " * 40
    f = mini_cerebro.lint_manifest(_manifest([_task(spec=long_spec)]))
    assert not _hits(f, "t1:", "only points at another file")
    assert not _hits(f, "t1:", "underspecified")


def test_lint_commit_in_worktree():
    wt = {"worktrees": True, "repo": "/tmp/r"}
    f = mini_cerebro.lint_manifest(_manifest([_task(spec=GOOD_SPEC + " Then git commit the changes.")], **wt))
    assert _hits(f, "t1:", "commits are lost")
    f = mini_cerebro.lint_manifest(_manifest([_task(spec=GOOD_SPEC + " Do not git commit.")], **wt))
    assert not _hits(f, "t1:", "commits are lost")
    f = mini_cerebro.lint_manifest(_manifest([_task(spec=GOOD_SPEC + " Then git commit the changes.")]))
    assert not _hits(f, "t1:", "commits are lost")


def test_lint_write_collision():
    shared = os.path.abspath(os.path.join(tempfile.gettempdir(), "out.md"))
    a = _task("a", expect_files=[shared])
    b = _task("b", expect_files=[shared])
    f = mini_cerebro.lint_manifest(_manifest([a, b]))
    hits = _hits(f, "manifest:", "write collision")
    assert len(hits) == 1 and "a, b" in hits[0], f
    f = mini_cerebro.lint_manifest(_manifest([a, b], worktrees=True, repo="/tmp/r"))
    assert not _hits(f, "manifest:", "write collision")
    f = mini_cerebro.lint_manifest(_manifest([_task("a"), _task("b")]))
    assert not _hits(f, "manifest:", "write collision")


def test_lint_serial():
    three = [_task("a"), _task("b"), _task("c")]
    f = mini_cerebro.lint_manifest(_manifest(three, max_parallel=1))
    assert _hits(f, "manifest:", "one at a time") and "3 tasks" in f[0], f
    assert not _hits(mini_cerebro.lint_manifest(_manifest(three[:2], max_parallel=1)), "manifest:", "one at a time")
    assert not _hits(mini_cerebro.lint_manifest(_manifest(three)), "manifest:", "one at a time")
    assert _hits(mini_cerebro.lint_manifest(_manifest(three), max_parallel=1), "manifest:", "one at a time")


def test_lint_structure():
    assert mini_cerebro.lint_manifest({}) == ["manifest: no tasks"]
    assert mini_cerebro.lint_manifest({"tasks": []}) == ["manifest: no tasks"]
    m = _manifest([_task()])
    del m["workdir"]
    assert _hits(mini_cerebro.lint_manifest(m), "manifest:", "no workdir")
    f = mini_cerebro.lint_manifest(_manifest([_task()], worktrees=True))
    assert _hits(f, "manifest:", "repo is missing")
    f = mini_cerebro.lint_manifest(_manifest([_task("a"), _task("a")]))
    assert _hits(f, "manifest:", "duplicate task key a")
    t = _task()
    del t["spec"]
    f = mini_cerebro.lint_manifest(_manifest([t]))
    assert _hits(f, "t1:", "no spec") and not _hits(f, "t1:", "underspecified")


def test_lint_existing_worktree_dir():
    with tempfile.TemporaryDirectory() as tmp:
        (pathlib.Path(tmp) / "t1").mkdir()
        f = mini_cerebro.lint_manifest(_manifest([_task()], workdir=tmp, worktrees=True, repo="/tmp/r"))
        assert _hits(f, "t1:", "already exists"), f
        f = mini_cerebro.lint_manifest(_manifest([_task()], workdir=tmp))
        assert not _hits(f, "t1:", "already exists")


def test_lint_never_raises():
    for bad in ({"tasks": [{}]}, {"tasks": ["x", None, 3]}, {"tasks": "nope"}, {"tasks": [{"key": "k", "spec": 5, "check": ["x"]}], "workdir": 7}):
        out = mini_cerebro.lint_manifest(bad)
        assert isinstance(out, list)
    f = mini_cerebro.lint_manifest({"tasks": [{}]})
    assert _hits(f, "task #1:", "no key")


def _run_cli(*args, env=None):
    return subprocess.run([sys.executable, str(HERE / "mini_cerebro.py"), *args], capture_output=True, text=True, env=env)


def test_lint_cli():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        good = tmp_path / "good.json"
        good.write_text(json.dumps(_manifest([_task()])), encoding="utf-8")
        cp = _run_cli("lint", str(good))
        assert cp.returncode == 0, cp.stderr
        assert cp.stdout.strip() == "lint: clean (1 tasks)", cp.stdout

        bad = tmp_path / "bad.json"
        bad.write_text(json.dumps(_manifest([_task(check="true")])), encoding="utf-8")
        cp = _run_cli("lint", str(bad))
        assert cp.returncode == 1, cp.stdout
        assert "lint: t1: check cannot fail" in cp.stdout, cp.stdout

        three = tmp_path / "three.json"
        three.write_text(json.dumps(_manifest([_task("a"), _task("b"), _task("c")])), encoding="utf-8")
        assert _run_cli("lint", str(three)).returncode == 0
        cp = _run_cli("lint", str(three), "--max-parallel", "1")
        assert cp.returncode == 1 and "one at a time" in cp.stdout, cp.stdout

        cp = _run_cli("lint", str(tmp_path / "missing.json"))
        assert cp.returncode == 2 and "lint: cannot read" in cp.stderr, cp.stderr
        cp = _run_cli("lint")
        assert cp.returncode == 2 and "usage:" in cp.stderr, cp.stderr


def test_run_prints_lint_warnings_but_still_runs():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        worker = tmp_path / "worker.py"
        worker.write_text('import pathlib\npathlib.Path("expected.txt").write_text("ok", encoding="utf-8")\n', encoding="utf-8")
        runs_dir = tmp_path / "runs"
        manifest = {
            "run_name": "test-lint-warn",
            "workdir": str(tmp_path / "work"),
            "runs_dir": str(runs_dir),
            "max_parallel": 1,
            "engine_cmd": [sys.executable, str(worker)],
            "tasks": [{
                "key": "cli-1",
                "spec": "cli task",
                "expect_files": ["expected.txt"],
                "timeout_s": 30,
                "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
            }],
        }
        m_file = tmp_path / "swarm.json"
        m_file.write_text(json.dumps(manifest), encoding="utf-8")
        env = os.environ.copy()
        env["CEREBRO_HEARTBEAT_S"] = "0.05"
        cp = _run_cli(str(m_file), "--max-parallel", "1", env=env)
        assert cp.returncode == 0, cp.stderr
        assert "lint warning: cli-1: spec is probably underspecified" in cp.stderr, cp.stderr
        assert "PASS" in cp.stdout, cp.stdout


def test_lint_engine_field():
    f = mini_cerebro.lint_manifest(_manifest([_task(engine="codex")]))
    assert _hits(f, "t1:", 'engine "codex" is ignored'), f
    f = mini_cerebro.lint_manifest(_manifest([_task(engine="agy")]))
    assert not _hits(f, "t1:", "engine"), f
    f = mini_cerebro.lint_manifest(_manifest([_task(engine="codex")], engine_cmd=["codex", "exec", "{spec}"]))
    assert not _hits(f, "t1:", "engine"), f


def _active_manifest(tmp_path):
    return {
        "run_name": "act",
        "workdir": str(tmp_path / "work"),
        "runs_dir": str(tmp_path / "runs"),
        "tasks": [{"key": "t1", "spec": "s", "check": "true"}],
    }


def test_active_runs_registered_and_cleared():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        active = tmp_path / "active-runs.json"
        active.write_text(json.dumps({"other-run": {"pid": 1, "workdir": "/x"}}), encoding="utf-8")
        pub = mini_cerebro.RunPublisher(_active_manifest(tmp_path))
        pub.start()
        data = json.loads(active.read_text(encoding="utf-8"))
        assert data["other-run"] == {"pid": 1, "workdir": "/x"}
        entry = data[pub.run_id]
        assert entry["pid"] == os.getpid()
        assert entry["workdir"] == str(tmp_path / "work")
        assert entry["run_name"] == "act"
        pub.finish()
        data = json.loads(active.read_text(encoding="utf-8"))
        assert pub.run_id not in data
        assert "other-run" in data
        assert not list(tmp_path.glob("active-runs.json.tmp.*"))


def test_active_runs_tolerates_garbage():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        active = tmp_path / "active-runs.json"
        active.write_text("not json at all", encoding="utf-8")
        pub = mini_cerebro.RunPublisher(_active_manifest(tmp_path))
        pub.start()
        assert pub.run_id in json.loads(active.read_text(encoding="utf-8"))
        pub.finish()
        assert json.loads(active.read_text(encoding="utf-8")) == {}
        active.write_text("[1, 2]", encoding="utf-8")
        pub2 = mini_cerebro.RunPublisher(_active_manifest(tmp_path))
        pub2.start()
        pub2.finish()
        assert json.loads(active.read_text(encoding="utf-8")) == {}


def test_agy_missing_helper():
    with tempfile.TemporaryDirectory() as tmp:
        old = os.environ.get("PATH")
        os.environ["PATH"] = tmp
        try:
            assert mini_cerebro.agy_missing({"tasks": []}) is True
            assert mini_cerebro.agy_missing({"tasks": [], "engine_cmd": ["x"]}) is False
            assert mini_cerebro.agy_missing([]) is False
        finally:
            if old is None:
                del os.environ["PATH"]
            else:
                os.environ["PATH"] = old


def test_without_agy_cli_gives_clear_errors_and_engine_cmd_still_runs():
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        empty = tmp_path / "empty-bin"
        empty.mkdir()
        env = os.environ.copy()
        env["PATH"] = str(empty)

        default = tmp_path / "default.json"
        default.write_text(json.dumps(_manifest([_task()])), encoding="utf-8")
        cp = _run_cli("lint", str(default), env=env)
        assert cp.returncode == 1 and "agy, which is not on PATH" in cp.stdout, cp.stdout
        cp = _run_cli(str(default), env=env)
        assert cp.returncode == 2 and "agy is not installed" in cp.stderr, cp.stderr

        worker = tmp_path / "worker.py"
        worker.write_text('import pathlib\npathlib.Path("expected.txt").write_text("ok", encoding="utf-8")\n', encoding="utf-8")
        manifest = {
            "run_name": "no-agy",
            "workdir": str(tmp_path / "work"),
            "runs_dir": str(tmp_path / "runs"),
            "max_parallel": 1,
            "engine_cmd": [sys.executable, str(worker)],
            "tasks": [{
                "key": "t1",
                "spec": "x",
                "expect_files": ["expected.txt"],
                "timeout_s": 30,
                "check": f'"{sys.executable}" -c "import sys; sys.exit(0)"',
            }],
        }
        m_file = tmp_path / "swarm.json"
        m_file.write_text(json.dumps(manifest), encoding="utf-8")
        cp = _run_cli(str(m_file), env=env)
        assert cp.returncode == 0, cp.stderr
        assert "PASS" in cp.stdout, cp.stdout


def _write_runs(tmp_path):
    runs = tmp_path / "runs"
    runs.mkdir()
    (runs / "a.json").write_text(json.dumps({
        "run_id": "a", "started_at": "2026-07-08T10:00:00Z", "tokens": 1000,
        "tasks": [
            {"key": "a1", "engine": "agy", "status": "pass", "verdict": "PASS", "attempts": 1},
            {"key": "a2", "engine": "agy", "status": "pass", "verdict": "PASS", "attempts": 2},
            {"key": "a3", "engine": "codex", "status": "fail", "verdict": "FAIL", "attempts": 2},
            {"key": "a4", "engine": "agy", "status": "running", "verdict": None, "attempts": 1},
        ]}), encoding="utf-8")
    (runs / "b.json").write_text(json.dumps({
        "run_id": "b", "started_at": "2026-12-01T10:00:00Z", "tokens": 500,
        "tasks": [
            {"key": "b1", "engine": "agy", "status": "done", "verdict": "PASS", "attempts": 1},
            {"key": "b2", "engine": "agy", "status": "failed", "verdict": "FAIL", "attempts": 2},
            {"key": "b3", "engine": "agy", "status": "failed", "verdict": "TIMEOUT", "attempts": 1},
        ]}), encoding="utf-8")
    (runs / "bad.json").write_text("not json", encoding="utf-8")
    (runs / "notes.txt").write_text("ignored", encoding="utf-8")
    return runs


def test_compute_stats():
    with tempfile.TemporaryDirectory() as tmp:
        runs = _write_runs(pathlib.Path(tmp))
        s = mini_cerebro.compute_stats(str(runs))
        assert s == {"runs": 2, "since": "2026-07-08", "tasks": 7, "finished": 6, "unfinished": 1, "passed": 3,
                     "first_try": 2, "after_retry": 1, "failed": 3, "tokens": 1500, "engines": {"agy": 6, "codex": 1}}, s
        s = mini_cerebro.compute_stats(str(runs), since="2026-11-01")
        assert (s["runs"], s["tasks"], s["passed"], s["failed"], s["since"]) == (1, 3, 1, 2, "2026-12-01"), s
        s = mini_cerebro.compute_stats(str(runs / "missing"))
        assert s["runs"] == 0 and s["tasks"] == 0 and s["since"] is None, s


def test_stats_cli():
    with tempfile.TemporaryDirectory() as tmp:
        runs = _write_runs(pathlib.Path(tmp))
        cp = _run_cli("stats", "--runs-dir", str(runs))
        assert cp.returncode == 0, cp.stderr
        assert "Runs: 2 (since 2026-07-08)" in cp.stdout, cp.stdout
        assert "Passed: 3 (50.0% of finished)" in cp.stdout, cp.stdout
        assert "first try: 2 (33.3% of finished)" in cp.stdout, cp.stdout
        assert "Tokens: 1,500" in cp.stdout, cp.stdout
        assert "Engines: agy 6, codex 1" in cp.stdout, cp.stdout
        cp = _run_cli("stats", "--runs-dir", str(runs), "--json")
        assert json.loads(cp.stdout)["passed"] == 3, cp.stdout
        cp = _run_cli("stats", "--runs-dir", str(runs), "--since", "2026-11-01")
        assert "Runs: 1 (since 2026-12-01)" in cp.stdout, cp.stdout
        cp = _run_cli("stats", "--runs-dir", str(pathlib.Path(tmp) / "none"))
        assert cp.returncode == 0 and "No runs found" in cp.stdout, cp.stdout


if __name__ == "__main__":
    test_parse_usage()
    test_parse_usage_detail()
    test_tokens_recorded()
    test_passing_run_and_live_snapshot()
    test_failing_run()
    test_heartbeat_injectable()
    test_advisory_publishing_on_unwritable_runs_dir()
    test_subprocess_cli_invocation()
    test_lint_clean()
    test_lint_missing_check()
    test_lint_check_cannot_fail()
    test_lint_check_silent()
    test_lint_spec_rules()
    test_lint_commit_in_worktree()
    test_lint_write_collision()
    test_lint_serial()
    test_lint_structure()
    test_lint_existing_worktree_dir()
    test_lint_never_raises()
    test_lint_cli()
    test_run_prints_lint_warnings_but_still_runs()
    test_lint_engine_field()
    test_active_runs_registered_and_cleared()
    test_active_runs_tolerates_garbage()
    test_agy_missing_helper()
    test_without_agy_cli_gives_clear_errors_and_engine_cmd_still_runs()
    test_compute_stats()
    test_stats_cli()
    print("OK")
    sys.exit(0)
