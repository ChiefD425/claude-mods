#!/usr/bin/env python3
"""Minimal Cerebro runner: parallel agy workers, executed checks, one retry. Stdlib only.

    python mini_cerebro.py swarm.json [--max-parallel N]

Same manifest shape as Cerebro (run_name, workdir, max_parallel, worktrees, repo,
tasks[key, spec, check, expect_files, timeout_s, model, engine_args]), so Cerebro
templates port over. Exit 0 only if every task PASSed.
"""
import datetime, json, os, pathlib, re, shutil, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

WIN = os.name == "nt"
HERE = pathlib.Path(__file__).resolve().parent.as_posix()  # "{cerebro_dir}" in a check expands to this folder
AGY = shutil.which("agy") or "agy"
DEFAULT_CMD = [AGY, "--dangerously-skip-permissions", "--model", "{model}", "{engine_args}",
               "--output-format", "json", "--print-timeout", "20m", "--print", "{spec}"]
USAGE_KEYS = ("input", "output", "thinking", "cache_read")
HEARTBEAT_S = float(os.environ.get("CEREBRO_HEARTBEAT_S", 20))


class RunPublisher:
    def __init__(self, m):
        self.enabled = True
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.heartbeat_thread = None
        try:
            self.m = m
            runs_dir_raw = m.get("runs_dir") or "~/.cerebro/runs"
            self.runs_dir = pathlib.Path(os.path.expanduser(runs_dir_raw))
            self.runs_dir.mkdir(parents=True, exist_ok=True)
            now_utc = datetime.datetime.now(datetime.timezone.utc)
            self.run_name = m.get("run_name") or "run"
            self.run_id = f"{self.run_name}-{now_utc.strftime('%Y%m%dT%H%M%S')}"
            self.run_file = self.runs_dir / f"{self.run_id}.json"
            self.started_at = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
            self.t_start = time.time()
            self.state = "live"
            self.finished = False

            engine_name = os.path.basename(m["engine_cmd"][0]) if m.get("engine_cmd") else "agy"
            self.tasks_data = []
            self.task_idx = {}
            for idx, t in enumerate(m.get("tasks", [])):
                key = t["key"]
                self.task_idx[key] = idx
                model = t.get("model") or m.get("model_default", "gemini-4-hydrogen-medium")
                timeout_s = int(t.get("timeout_s", 900))
                self.tasks_data.append({
                    "key": key,
                    "engine": engine_name,
                    "model": model,
                    "status": "queued",
                    "attempts": 0,
                    "start_time": None,
                    "end_time": None,
                    "timeout_s": timeout_s,
                    "verdict": "",
                    "check_output_tail": [],
                    "tokens": 0,
                    "usage": {k: 0 for k in USAGE_KEYS},
                })
        except Exception:
            self.enabled = False

    def _heartbeat_worker(self):
        while not self.stop_event.is_set():
            interval = getattr(sys.modules[__name__], "HEARTBEAT_S", 20)
            if self.stop_event.wait(max(0.001, float(interval))):
                break
            self.publish()

    def _update_active(self, add):
        """Advisory: add or remove this run in active-runs.json (next to runs_dir). Never raises."""
        if not self.enabled:
            return
        try:
            active_path = self.runs_dir.parent / "active-runs.json"
            data = {}
            try:
                with open(active_path, encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                pass
            if add:
                data[self.run_id] = {
                    "pid": os.getpid(),
                    "workdir": os.path.expanduser(self.m.get("workdir") or ""),
                    "run_name": self.run_name,
                    "started_at": self.started_at,
                }
            else:
                data.pop(self.run_id, None)
            tmp_path = self.runs_dir.parent / f"active-runs.json.tmp.{os.getpid()}_{threading.get_ident()}"
            try:
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(data, f, indent=2)
                os.replace(tmp_path, active_path)
            finally:
                try:
                    if tmp_path.exists():
                        tmp_path.unlink()
                except Exception:
                    pass
        except Exception:
            pass

    def start(self):
        if not self.enabled:
            return
        try:
            self.publish()
            self.heartbeat_thread = threading.Thread(target=self._heartbeat_worker, daemon=True)
            self.heartbeat_thread.start()
            self._update_active(True)
        except Exception:
            pass

    def finish(self):
        if not self.enabled:
            return
        try:
            self.stop_event.set()
            with self.lock:
                self.state = "done"
                self.finished = True
            self.publish()
        except Exception:
            pass
        try:
            self._update_active(False)
        except Exception:
            pass

    def task_started(self, key, attempt):
        if not self.enabled:
            return
        try:
            with self.lock:
                idx = self.task_idx.get(key)
                if idx is not None:
                    td = self.tasks_data[idx]
                    td["status"] = "running"
                    td["attempts"] = attempt
                    if td["start_time"] is None:
                        td["start_time"] = time.time()
            self.publish()
        except Exception:
            pass

    def task_finished(self, key, ok, attempts, why=""):
        if not self.enabled:
            return
        try:
            with self.lock:
                idx = self.task_idx.get(key)
                if idx is not None:
                    td = self.tasks_data[idx]
                    td["status"] = "done" if ok else "failed"
                    td["verdict"] = "PASS" if ok else "FAIL"
                    td["attempts"] = attempts
                    td["end_time"] = time.time()
                    if td["start_time"] is None:
                        td["start_time"] = td["end_time"]
                    if ok:
                        td["check_output_tail"] = []
                    else:
                        lines = [line.strip() for line in str(why).splitlines() if line.strip()]
                        td["check_output_tail"] = lines[-5:] if lines else []
            self.publish()
        except Exception:
            pass

    def add_usage(self, key, detail):
        if not self.enabled:
            return
        try:
            with self.lock:
                idx = self.task_idx.get(key)
                if idx is not None:
                    self.tasks_data[idx]["tokens"] += detail["total"]
                    for k in USAGE_KEYS:
                        self.tasks_data[idx]["usage"][k] += detail[k]
            self.publish()
        except Exception:
            pass

    def _build_snapshot(self):
        now = time.time()
        pass_count = 0
        fail_count = 0
        tasks = []
        for td in self.tasks_data:
            if td["verdict"] == "PASS":
                pass_count += 1
            elif td["verdict"] == "FAIL":
                fail_count += 1

            if td["status"] == "running":
                elapsed = int(now - td["start_time"]) if td["start_time"] else 0
            elif td["status"] in ("done", "failed"):
                if td["start_time"] and td["end_time"]:
                    elapsed = int(td["end_time"] - td["start_time"])
                else:
                    elapsed = 0
            else:
                elapsed = 0

            tasks.append({
                "key": td["key"],
                "engine": td["engine"],
                "model": td["model"],
                "status": td["status"],
                "attempts": td["attempts"],
                "elapsed_s": elapsed,
                "timeout_s": td["timeout_s"],
                "verdict": td["verdict"],
                "check_output_tail": td["check_output_tail"],
                "tokens": td["tokens"],
                "usage": dict(td["usage"]),
            })

        return {
            "run_id": self.run_id,
            "run_name": self.run_name,
            "state": self.state,
            "started_at": self.started_at,
            "elapsed_s": int(now - self.t_start),
            "pass": pass_count,
            "fail": fail_count,
            "finished": self.finished,
            "tokens": sum(t["tokens"] for t in tasks),
            "usage": {k: sum(t["usage"][k] for t in tasks) for k in USAGE_KEYS},
            "tasks": tasks,
        }

    def _atomic_write(self, data):
        tmp_path = self.runs_dir / f"{self.run_id}.tmp.{os.getpid()}_{threading.get_ident()}"
        try:
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
            for attempt in range(5):
                try:
                    os.replace(tmp_path, self.run_file)
                    break
                except OSError:
                    if attempt == 4:
                        raise
                    time.sleep(0.01)
        finally:
            try:
                if tmp_path.exists():
                    tmp_path.unlink()
            except Exception:
                pass

    def publish(self):
        if not self.enabled:
            return
        try:
            with self.lock:
                snapshot = self._build_snapshot()
                self._atomic_write(snapshot)
        except Exception:
            pass


def _usage_obj(out):
    """Scan lines from the end; return the first JSON object that has a usage dict, else None. Never raises."""
    try:
        if not out or not isinstance(out, str):
            return None
        for line in reversed(out.splitlines()):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if isinstance(obj, dict) and isinstance(obj.get("usage"), dict):
                return obj
        return None
    except Exception:
        return None


def parse_usage_detail(out):
    """Return {input, output, thinking, cache_read, total} from the last usage line, or None. Never raises."""
    try:
        obj = _usage_obj(out)
        if obj is None:
            return None
        u = obj["usage"]

        def num(k):
            v = u.get(k)
            return v if isinstance(v, int) and not isinstance(v, bool) else 0
        d = {"input": num("input_tokens"), "output": num("output_tokens"),
             "thinking": num("thinking_tokens"), "cache_read": num("cache_read_tokens")}
        tot = u.get("total_tokens")
        d["total"] = tot if isinstance(tot, int) and not isinstance(tot, bool) else d["input"] + d["output"] + d["thinking"]
        return d
    except Exception:
        return None


def parse_usage(out):
    """Scan lines from the end for a JSON object with a usage dict; return (tokens, response). Never raises."""
    try:
        obj = _usage_obj(out)
        if obj is None:
            return 0, None
        detail = parse_usage_detail(out)
        resp = obj.get("response")
        return (detail["total"] if detail else 0), resp if isinstance(resp, str) else None
    except Exception:
        return 0, None


def run(cmd, cwd, timeout, shell=False):
    """stdin closed (headless agy hangs or drops output otherwise); whole process tree killed on timeout."""
    p = subprocess.Popen(cmd, cwd=cwd, shell=shell, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         start_new_session=not WIN)
    try:
        out, _ = p.communicate(timeout=timeout)
        return p.returncode, out or ""
    except subprocess.TimeoutExpired:
        if WIN:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        else:
            os.killpg(p.pid, 9)
        out, _ = p.communicate()
        return 124, (out or "") + f"\n[killed after {timeout}s]"


def do_task(m, t, pub=None):
    wd = pathlib.Path(os.path.expanduser(m["workdir"]))
    d = wd / t["key"]
    (wd / "logs").mkdir(parents=True, exist_ok=True)
    if m.get("worktrees"):
        if d.exists():  # a previous run's worktree: never overwrite it, fail this task with the fix spelled out
            raise RuntimeError(f"{d} already exists (previous run?). Use a fresh workdir, or run "
                               f"'git worktree remove --force \"{d}\"' then 'git worktree prune' on the repo")
        subprocess.run(["git", "-C", os.path.expanduser(m["repo"]), "worktree", "add", "--detach", str(d)],
                       check=True, capture_output=True)
    else:
        d.mkdir(parents=True, exist_ok=True)
    model = t.get("model") or m.get("model_default", "gemini-4-hydrogen-medium")
    spec, why, ok, t0 = t["spec"], "", False, time.time()
    task_tokens = 0
    task_usage = {k: 0 for k in USAGE_KEYS}
    task_usage["total"] = 0
    for attempt in (1, 2):  # one retry, with the failure injected
        if pub:
            try:
                pub.task_started(t["key"], attempt)
            except Exception:
                pass
        cmd = []
        for a in m.get("engine_cmd", DEFAULT_CMD):
            if a == "{engine_args}":
                cmd += t.get("engine_args", [])
            else:
                cmd.append(a.replace("{model}", model).replace("{spec}", spec))  # spec last: its text is never re-expanded
        rc, out = run(cmd, d, t.get("timeout_s", 900))
        tok, resp = parse_usage(out)
        detail = parse_usage_detail(out)
        if detail:
            for k in task_usage:
                task_usage[k] += detail[k]
            if pub:
                try:
                    pub.add_usage(t["key"], detail)
                except Exception:
                    pass
        task_tokens += tok
        with open(wd / "logs" / f"{t['key']}.log", "a", encoding="utf-8") as f:
            if detail or resp is not None or tok > 0:
                body = resp if (resp and resp.endswith("\n")) else (resp + "\n" if resp else "")
                d_ = detail or {k: 0 for k in task_usage}
                f.write(f"=== attempt {attempt} rc={rc}\n{body}[tokens: {tok} | in {d_['input']} · out {d_['output']} "
                        f"· think {d_['thinking']} · cache {d_['cache_read']}]\n")
            else:
                f.write(f"=== attempt {attempt} rc={rc}\n{out}\n")
        missing = [x for x in t.get("expect_files", []) if not (d / x).is_file() or (d / x).stat().st_size == 0]
        if rc == 124:  # killed on timeout: a worker that never finished is a FAIL whatever the check says
            why = f"worker timed out after {t.get('timeout_s', 900)}s"
        elif missing:
            why = f"expected files missing or empty: {missing}. Worker output tail: {out[-500:] or '(empty)'}"
        else:
            crc, cout = run(t["check"].replace("{cerebro_dir}", HERE), d, 300, shell=True)
            ok, why = crc == 0, cout
        if ok:
            break
        spec = t["spec"] + f"\n\nYour previous attempt FAILED verification. Check output:\n{why[-2000:]}\nFix the cause and finish."
    if m.get("worktrees"):  # worktree is kept; export what the worker changed
        subprocess.run(["git", "-C", str(d), "add", "-N", "."], capture_output=True)
        patch = subprocess.run(["git", "-C", str(d), "diff", "HEAD"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
        (wd / f"{t['key']}.patch").write_text(patch, encoding="utf-8")
    if pub:
        try:
            pub.task_finished(t["key"], ok=ok, attempts=attempt, why=why)
        except Exception:
            pass
    return {"key": t["key"], "pass": ok, "attempts": attempt, "secs": round(time.time() - t0),
            "detail": "" if ok else why[-800:], "tokens": task_tokens,
            "usage": {k: task_usage[k] for k in USAGE_KEYS}}


def safe_task(m, t, pub=None):
    """One task blowing up (bad worktree, missing repo) must not take the other tasks down with it."""
    t0 = time.time()
    try:
        return do_task(m, t, pub)
    except subprocess.CalledProcessError as e:
        why = f"{' '.join(map(str, e.cmd))}\n{(e.stderr or b'').decode('utf-8', 'replace') if isinstance(e.stderr, bytes) else e.stderr or ''}"
    except Exception as e:
        why = f"{type(e).__name__}: {e}"
    if pub:
        try:
            pub.task_finished(t["key"], ok=False, attempts=0, why=why)
        except Exception:
            pass
    return {"key": t["key"], "pass": False, "attempts": 0, "secs": round(time.time() - t0), "detail": why[-800:], "tokens": 0,
            "usage": {k: 0 for k in USAGE_KEYS}}


def update_agy():
    """Keep agy current; a failed update never blocks the run."""
    try:
        ok = subprocess.run([AGY, "update"], stdin=subprocess.DEVNULL, capture_output=True, timeout=60).returncode == 0
    except (OSError, subprocess.SubprocessError):
        ok = False
    if not ok:
        print("mini_cerebro: agy update failed, running the installed version.", file=sys.stderr)


def run_swarm(m, max_parallel=None):
    par = max_parallel if max_parallel is not None else m.get("max_parallel", 3)
    if "engine_cmd" not in m:  # only the default command is agy
        update_agy()
    pub = RunPublisher(m)
    pub.start()
    try:
        with ThreadPoolExecutor(par) as ex:
            res = list(ex.map(lambda t: safe_task(m, t, pub), m["tasks"]))
    finally:
        pub.finish()
    wd = pathlib.Path(os.path.expanduser(m["workdir"]))
    wd.mkdir(parents=True, exist_ok=True)
    (wd / "results.json").write_text(json.dumps(res, indent=2), encoding="utf-8")
    for r in res:
        print(f"{'PASS' if r['pass'] else 'FAIL':5} {r['key']:30} attempts={r['attempts']} {r['secs']}s")
        if not r["pass"]:
            print("      " + r["detail"].replace("\n", "\n      "))
    return res


_POINTER_RE = re.compile(r"(?i)\b(read|open|follow|see)\b[^.\n]{0,80}\.(md|txt|json|ya?ml)\b")
_COMMIT_RE = re.compile(r"(?i)\bcommit\b")
_NEGATION_RE = re.compile(r"(?i)\b(not|never|no|without)\b|n't")
_QUIET_GREP_RE = re.compile(r"-[A-Za-z]*q[A-Za-z]*|--quiet|--silent")


def _check_cannot_fail(segments):
    if not segments:
        return False
    for seg in segments:
        if "|" in seg:
            return False
        if seg in ("true", ":", "exit 0"):
            continue
        words = seg.split()
        if not words or words[0] not in ("echo", "printf"):
            return False
    return True


def _check_may_fail_silently(check, segments):
    if len(segments) != 1 or "|" in check:
        return False
    words = segments[0].split()
    if not words:
        return False
    w, args = words[0], words[1:]
    if w in ("test", "[", "[["):
        return True
    if w in ("grep", "egrep", "fgrep", "rg"):
        return any(_QUIET_GREP_RE.fullmatch(a) for a in args)
    if w == "cmp":
        return any(a in ("-s", "--silent", "--quiet") for a in args)
    return False


def lint_manifest(m, max_parallel=None):
    """Return a list of human-readable findings about a manifest. Never raises, never touches the network."""
    if not isinstance(m, dict):
        return ["manifest: no tasks"]
    tasks = m.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        return ["manifest: no tasks"]

    findings = []
    workdir = m.get("workdir")
    workdir = workdir if isinstance(workdir, str) else ""
    if not workdir.strip():
        findings.append("manifest: no workdir")

    worktrees = bool(m.get("worktrees"))
    repo = m.get("repo")
    repo = repo if isinstance(repo, str) else ""
    if worktrees and not repo.strip():
        findings.append("manifest: worktrees is on but repo is missing")

    seen_keys = set()
    dup_keys = set()
    collisions = {}  # norm_path -> (first_raw_path, [keys])
    for t in tasks:
        if not isinstance(t, dict):
            continue
        k = t.get("key")
        if not isinstance(k, str) or not k.strip():
            continue
        if k in seen_keys and k not in dup_keys:
            findings.append(f"manifest: duplicate task key {k}")
            dup_keys.add(k)
        seen_keys.add(k)
        if not worktrees:
            expect_files = t.get("expect_files")
            if isinstance(expect_files, list):
                for p in expect_files:
                    if not isinstance(p, str):
                        continue
                    expanded = os.path.expanduser(p)
                    if not os.path.isabs(expanded):
                        continue
                    norm = os.path.normcase(os.path.normpath(expanded))
                    if norm not in collisions:
                        collisions[norm] = (p, [k])
                    elif k not in collisions[norm][1]:
                        collisions[norm][1].append(k)

    for raw_path, keys in collisions.values():
        if len(keys) >= 2:
            findings.append(f"manifest: write collision on {raw_path}: listed by {', '.join(keys)}")

    par = max_parallel if max_parallel is not None else m.get("max_parallel", 3)
    if len(tasks) >= 3 and par == 1 and not isinstance(par, bool):
        findings.append(f"manifest: {len(tasks)} tasks will run one at a time; set max_parallel")

    for idx, t in enumerate(tasks, 1):
        if not isinstance(t, dict) or not isinstance(t.get("key"), str) or not t["key"].strip():
            findings.append(f"task #{idx}: no key")
            continue
        key = t["key"]

        spec = t.get("spec")
        if not isinstance(spec, str) or not spec.strip():
            findings.append(f"{key}: no spec")
        else:
            if len(spec.strip()) < 80:
                findings.append(f"{key}: spec is probably underspecified; workers are stateless and cannot ask questions")
            if len(spec.strip()) < 400 and _POINTER_RE.search(spec):
                findings.append(f"{key}: spec only points at another file; put the instructions in the spec itself so the retry prompt carries them")
            if worktrees and any(_COMMIT_RE.search(s) and not _NEGATION_RE.search(s) for s in re.split(r"[.!?\n]+", spec)):
                findings.append(f"{key}: worker commits are lost because the patch is the diff against HEAD; tell the worker to leave changes uncommitted")

        check = t.get("check")
        if not isinstance(check, str) or not check.strip():
            findings.append(f"{key}: no check, so the task cannot be verified")
        else:
            segments = [s.strip() for s in re.split(r"&&|\|\||;|\n", check) if s.strip()]
            if _check_cannot_fail(segments):
                findings.append(f"{key}: check cannot fail, so the task cannot be verified")
            if _check_may_fail_silently(check, segments):
                findings.append(f"{key}: check may fail without saying why; the retry prompt needs its output")

        engine = t.get("engine")
        if isinstance(engine, str) and engine != "agy" and "engine_cmd" not in m:
            findings.append(f'{key}: engine "{engine}" is ignored; mini_cerebro runs one engine per manifest, set engine_cmd for it')

        if worktrees and workdir.strip():
            wt_dir = os.path.join(os.path.expanduser(workdir), key)
            if os.path.exists(wt_dir):
                findings.append(f"{key}: {wt_dir} already exists (previous run?); use a fresh workdir")

    return findings


def agy_missing(m):
    """True when the manifest uses the default agy engine (no engine_cmd) and agy is not on PATH."""
    return isinstance(m, dict) and "engine_cmd" not in m and shutil.which("agy") is None


def compute_stats(runs_dir, since=None):
    """Summarize the run files in runs_dir. since is an optional 'YYYY-MM-DD'; runs that started earlier are skipped."""
    runs = tasks = passed = first_try = after_retry = failed = unfinished = tokens = 0
    earliest = None
    engines = {}
    root = pathlib.Path(os.path.expanduser(runs_dir))
    try:
        files = sorted(root.glob("*.json")) if root.is_dir() else []
    except OSError:
        files = []
    for path in files:
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        started_at = data.get("started_at")
        if isinstance(started_at, str) and len(started_at) >= 10:
            start_date = started_at[:10]
        else:
            try:
                start_date = datetime.date.fromtimestamp(path.stat().st_mtime).isoformat()
            except OSError:
                continue
        if since and start_date < since:
            continue
        runs += 1
        if earliest is None or start_date < earliest:
            earliest = start_date
        tok = data.get("tokens")
        if isinstance(tok, (int, float)) and not isinstance(tok, bool):
            tokens += int(tok)
        task_list = data.get("tasks")
        if not isinstance(task_list, list):
            continue
        for task in task_list:
            if not isinstance(task, dict):
                continue
            tasks += 1
            eng = task.get("engine") or "unknown"
            engines[eng] = engines.get(eng, 0) + 1
            verdict = task.get("verdict")
            status = task.get("status")
            if verdict == "PASS" or status in ("pass", "passed", "done"):
                passed += 1
                if task.get("attempts") == 1:
                    first_try += 1
                else:
                    after_retry += 1
            elif verdict in ("FAIL", "TIMEOUT") or status in ("fail", "failed"):
                failed += 1
            else:
                unfinished += 1
    return {
        "runs": runs,
        "since": earliest,
        "tasks": tasks,
        "finished": passed + failed,
        "unfinished": unfinished,
        "passed": passed,
        "first_try": first_try,
        "after_retry": after_retry,
        "failed": failed,
        "tokens": tokens,
        "engines": engines,
    }


def format_stats(s, runs_dir):
    """Plain-text report for compute_stats output."""
    if s["runs"] == 0:
        return f"No runs found in {runs_dir}"
    finished = s["finished"]
    pct = lambda x: f"{100 * x / finished:.1f}" if finished else "0.0"
    eng_str = ", ".join(
        f"{name} {count}"
        for name, count in sorted(s["engines"].items(), key=lambda kv: (-kv[1], kv[0]))
    ) if s["engines"] else "none"
    return "\n".join([
        f"Runs: {s['runs']} (since {s['since']})",
        f"Tasks: {s['tasks']} ({finished} finished, {s['unfinished']} unfinished)",
        f"Passed: {s['passed']} ({pct(s['passed'])}% of finished)",
        f"  first try: {s['first_try']} ({pct(s['first_try'])}% of finished)",
        f"  after a retry: {s['after_retry']}",
        f"Failed: {s['failed']}",
        f"Tokens: {s['tokens']:,}",
        f"Engines: {eng_str}",
    ])


def main():
    # A Windows console is cp1252: check output (e.g. claude's ❯) would crash the summary print.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if len(sys.argv) > 1 and sys.argv[1] == "stats":
        runs_dir = sys.argv[sys.argv.index("--runs-dir") + 1] if "--runs-dir" in sys.argv else "~/.cerebro/runs"
        since = sys.argv[sys.argv.index("--since") + 1] if "--since" in sys.argv else None
        s = compute_stats(runs_dir, since)
        if "--json" in sys.argv:
            print(json.dumps(s, indent=2))
        else:
            print(format_stats(s, runs_dir))
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "lint":
        if len(sys.argv) < 3 or sys.argv[2] == "--max-parallel":
            print("usage: mini_cerebro.py lint <manifest.json> [--max-parallel N]", file=sys.stderr)
            sys.exit(2)
        path = sys.argv[2]
        try:
            with open(path, encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError) as e:
            print(f"lint: cannot read {path}: {e}", file=sys.stderr)
            sys.exit(2)
        par = int(sys.argv[sys.argv.index("--max-parallel") + 1]) if "--max-parallel" in sys.argv else None
        findings = lint_manifest(m, max_parallel=par)
        if agy_missing(m):
            findings.insert(0, "manifest: the default engine is agy, which is not on PATH; install agy or set engine_cmd")
        if not findings:
            n = len(m["tasks"]) if isinstance(m, dict) and isinstance(m.get("tasks"), list) else 0
            print(f"lint: clean ({n} tasks)")
            sys.exit(0)
        for finding in findings:
            print(f"lint: {finding}")
        sys.exit(1)
    m = json.load(open(sys.argv[1], encoding="utf-8"))
    if agy_missing(m):
        print("mini_cerebro: agy is not installed and the manifest sets no engine_cmd. Install agy, or set engine_cmd to another worker CLI.", file=sys.stderr)
        sys.exit(2)
    par = int(sys.argv[sys.argv.index("--max-parallel") + 1]) if "--max-parallel" in sys.argv else m.get("max_parallel", 3)
    for finding in lint_manifest(m, par):
        print(f"lint warning: {finding}", file=sys.stderr)
    res = run_swarm(m, par)
    sys.exit(0 if all(r["pass"] for r in res) else 1)


if __name__ == "__main__":
    main()
