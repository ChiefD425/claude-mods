import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import time

# Script dir must be explicitly added when invoked via python3 -I
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scrub

if os.name == "nt":
    import msvcrt
else:
    import fcntl

UUID_REGEX = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
UUID_PATTERN = re.compile(UUID_REGEX, re.IGNORECASE)
UUID_FILE_PATTERN = re.compile(
    r"^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.md$",
    re.IGNORECASE,
)


def run_git(git_args: list[str], cwd: str) -> str:
    cmd = ["git", "--no-optional-locks", "-C", cwd] + git_args
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3)
        if res.returncode == 0:
            return res.stdout
        return ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def try_lock(fd: int) -> bool:
    try:
        if os.name == "nt":
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def unlock(fd: int) -> None:
    if os.name == "nt":
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
    else:
        fcntl.flock(fd, fcntl.LOCK_UN)


def project_slug(cwd: str) -> str:
    # A Windows path left as is would be absolute, and os.path.join would write into the project folder.
    if os.name == "nt":
        return re.sub(r"[\\/:]", "-", cwd)
    return cwd.replace("/", "-")


def context_db_key(cwd: str) -> str:
    # context-mode names its Windows databases from the lowercased forward-slash path.
    if os.name == "nt":
        cwd = cwd.replace("\\", "/").lower()
    return hashlib.sha256(cwd.encode("utf-8")).hexdigest()[:16]


def handle_pick(args: argparse.Namespace) -> None:
    cwd = os.path.normpath(args.cwd)
    slug = project_slug(cwd)
    home = os.path.abspath(args.home)
    out_dir = os.path.join(home, ".claude", "handoffs", slug)
    if not os.path.isdir(out_dir):
        return

    exclude_lower = args.exclude.lower()
    now = time.time()
    max_age_sec = args.max_age_days * 86400.0

    try:
        entries = os.listdir(out_dir)
    except OSError:
        return

    candidates = []
    for name in entries:
        m = UUID_FILE_PATTERN.match(name)
        if not m:
            continue
        stem = m.group(1)
        if stem.lower() == exclude_lower:
            continue
        fpath = os.path.join(out_dir, name)
        try:
            mtime = os.path.getmtime(fpath)
        except OSError:
            continue
        age = max(0.0, now - mtime)
        if age <= max_age_sec:
            candidates.append((mtime, age, os.path.abspath(fpath)))

    if not candidates:
        return

    # Sort newest mtime first
    candidates.sort(key=lambda x: x[0], reverse=True)
    best_mtime, best_age, best_path = candidates[0]
    print(f"{best_path}\t{int(best_age)}")


def handle_render(args: argparse.Namespace) -> None:
    home = os.path.abspath(args.home)
    cwd = os.path.normpath(args.cwd)
    slug = project_slug(cwd)
    session = args.session

    state_dir = os.path.join(home, ".claude", "handoffs", ".state")
    out_dir = os.path.join(home, ".claude", "handoffs", slug)
    session_md_path = os.path.join(out_dir, f"{session}.md")

    os.makedirs(state_dir, exist_ok=True)
    lock_path = os.path.join(state_dir, f"{session}.lock")

    try:
        lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        sys.exit(0)

    # Poll flock until timeout
    deadline = time.time() + args.lock_timeout
    locked = False
    while True:
        if try_lock(lock_fd):
            locked = True
            break
        if time.time() >= deadline:
            break
        time.sleep(0.1)

    if not locked:
        try:
            os.close(lock_fd)
        except OSError:
            pass
        sys.exit(0)

    try:
        # Read last assistant message
        last_text = ""
        if args.last_file == "-":
            try:
                if hasattr(sys.stdin, "buffer"):
                    last_text = sys.stdin.buffer.read().decode("utf-8", errors="replace").strip()
                else:
                    last_text = sys.stdin.read().strip()
            except (OSError, UnicodeDecodeError, ValueError):
                last_text = ""
        elif args.last_file and os.path.exists(args.last_file):
            try:
                with open(args.last_file, "r", encoding="utf-8", errors="replace") as f:
                    last_text = f.read().strip()
            except OSError:
                last_text = ""

        # Query context-mode database
        db_hash = context_db_key(cwd)
        db_path = os.path.join(home, ".claude", "context-mode", "sessions", f"{db_hash}.db")

        events_ok = False
        raw_title = ""
        raw_prompts: list[str] = []
        raw_replies: list[str] = []
        raw_commits: list[str] = []
        raw_intent = ""

        if os.path.exists(db_path):
            try:
                conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
                try:
                    cur = conn.cursor()
                    cur.execute(
                        "SELECT data FROM session_events WHERE session_id = ? AND type = 'user_prompt' ORDER BY id ASC LIMIT 1",
                        (session,),
                    )
                    row = cur.fetchone()
                    if row:
                        raw_title = row[0]

                    cur.execute(
                        "SELECT data FROM session_events WHERE session_id = ? AND type = 'user_prompt' ORDER BY id ASC",
                        (session,),
                    )
                    all_prompts = [r[0] for r in cur.fetchall()]
                    raw_prompts = all_prompts[-8:]

                    cur.execute(
                        "SELECT data FROM session_events WHERE session_id = ? AND type = 'turn_end' ORDER BY id ASC",
                        (session,),
                    )
                    for (data_str,) in cur.fetchall():
                        try:
                            payload = json.loads(data_str)
                            if isinstance(payload, dict) and "last_assistant_message" in payload:
                                msg = payload["last_assistant_message"]
                                if isinstance(msg, str):
                                    raw_replies.append(msg)
                        except (json.JSONDecodeError, TypeError, ValueError):
                            continue

                    cur.execute(
                        "SELECT data FROM session_events WHERE session_id = ? AND type = 'git_commit' ORDER BY id ASC",
                        (session,),
                    )
                    all_commits = [r[0] for r in cur.fetchall()]
                    raw_commits = all_commits[-5:]

                    cur.execute(
                        "SELECT data FROM session_events WHERE session_id = ? AND type = 'intent' ORDER BY id ASC",
                        (session,),
                    )
                    intent_rows = cur.fetchall()
                    if intent_rows:
                        raw_intent = intent_rows[-1][0]

                    events_ok = True
                finally:
                    conn.close()
            except sqlite3.Error:
                # Corrupted or unreadable DB must not destroy existing handoffs
                if os.path.exists(session_md_path):
                    sys.exit(0)
                events_ok = False
                raw_title = ""
                raw_prompts = []
                raw_replies = []
                raw_commits = []
                raw_intent = ""

        # Reply deduplication
        msgs = raw_replies
        last = last_text
        if last and msgs and msgs[-1].strip() == last:
            last_reply_raw = last
            earlier_raw = msgs[:-1][-2:]
            turns = len(msgs)
        elif not last and msgs:
            last_reply_raw = msgs[-1]
            earlier_raw = msgs[:-1][-2:]
            turns = len(msgs)
        else:
            last_reply_raw = last
            earlier_raw = msgs[-2:]
            turns = len(msgs) + (1 if last else 0)

        # Git data
        branch_out = run_git(["rev-parse", "--abbrev-ref", "HEAD"], cwd).strip()
        branch = branch_out if branch_out else "-"
        status_raw = run_git(["status", "--short"], cwd)
        log_raw = run_git(["log", "--oneline", "-3"], cwd)

        # Title formatting
        if raw_title:
            collapsed = " ".join(scrub.scrub(raw_title).split())
            title = collapsed[:80] if collapsed else "untitled"
        else:
            title = "untitled"

        # Intent formatting
        if raw_intent:
            scrubbed_intent = scrub.scrub(raw_intent).strip()
            words = scrubbed_intent.split()
            intent = words[0] if words else "-"
        else:
            intent = "-"

        # Single-line sections
        request_lines = []
        for p in raw_prompts:
            clean = " ".join(scrub.scrub(p).split())[:150]
            if clean:
                request_lines.append(f"- {clean}")

        earlier_lines = []
        for r in earlier_raw:
            clean = " ".join(scrub.scrub(r).split())[:300]
            if clean:
                earlier_lines.append(f"- {clean}")

        commit_lines = []
        for c in raw_commits:
            lines = scrub.scrub(c).splitlines()
            first_line = lines[0] if lines else ""
            clean = " ".join(first_line.split())[:100]
            if clean:
                commit_lines.append(f"- {clean}")

        # Multiline sections
        last_reply_clean = ""
        if last_reply_raw:
            last_reply_clean = scrub.scrub(last_reply_raw).rstrip()[:1800]

        git_clean = ""
        git_pieces = []
        if status_raw:
            status_lines = scrub.scrub(status_raw).splitlines()[:15]
            if status_lines:
                git_pieces.append("\n".join(status_lines))
        if log_raw:
            scrubbed_log = scrub.scrub(log_raw).strip()
            if scrubbed_log:
                git_pieces.append(scrubbed_log)
        if git_pieces:
            git_clean = "\n".join(git_pieces).rstrip()[:600]

        now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")
        header = (
            f"# Handoff: {title}\n"
            f"- Session: {session}\n"
            f"- Project: {cwd}\n"
            f"- Branch: {branch}\n"
            f"- Updated: {now_utc}\n"
            f"- Turns: {turns}\n"
            f"- Intent: {intent}"
        )

        sections = [header]
        if last_reply_clean:
            sections.append(f"## Last reply\n{last_reply_clean}")
        if request_lines:
            sections.append("## Requests\n" + "\n".join(request_lines))
        if earlier_lines:
            sections.append("## Earlier replies\n" + "\n".join(earlier_lines))
        if commit_lines:
            sections.append("## Commits\n" + "\n".join(commit_lines))
        if git_clean:
            sections.append(f"## Git\n{git_clean}")

        output = "\n\n".join(sections) + "\n"
        if len(output) > 6000:
            output = output[:6000]

        os.makedirs(out_dir, exist_ok=True)

        session_tmp = os.path.join(out_dir, f".{session}.md.tmp")
        with open(session_tmp, "w", encoding="utf-8") as f:
            f.write(output)
        os.replace(session_tmp, session_md_path)

        latest_md_path = os.path.join(out_dir, "LATEST.md")
        latest_tmp = os.path.join(out_dir, ".LATEST.md.tmp")
        with open(latest_tmp, "w", encoding="utf-8") as f:
            f.write(output)
        os.replace(latest_tmp, latest_md_path)

        # Retention cleanup
        uuid_files = []
        try:
            for fname in os.listdir(out_dir):
                if UUID_FILE_PATTERN.match(fname):
                    fpath = os.path.join(out_dir, fname)
                    try:
                        mtime = os.path.getmtime(fpath)
                        uuid_files.append((mtime, fpath))
                    except OSError:
                        pass
            uuid_files.sort(key=lambda x: x[0], reverse=True)
            for _, fpath in uuid_files[args.keep:]:
                try:
                    os.remove(fpath)
                except OSError:
                    pass
        except OSError:
            pass

    finally:
        try:
            unlock(lock_fd)
            os.close(lock_fd)
        except OSError:
            pass


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Render session handoff")
    parser.add_argument("--session", help="Session UUID")
    parser.add_argument("--pick", action="store_true", help="Pick newest handoff")
    parser.add_argument("--cwd", required=True, help="Current working directory")
    parser.add_argument("--last-file", help="Path to last assistant message file")
    parser.add_argument("--exclude", help="Session UUID to exclude when picking")
    parser.add_argument("--home", default=os.path.expanduser("~"), help="Home directory")
    parser.add_argument("--keep", type=int, default=50, help="Number of handoffs to retain")
    parser.add_argument("--lock-timeout", type=float, default=5.0, help="Lock timeout in seconds")
    parser.add_argument("--max-age-days", type=float, default=7.0, help="Max age in days for picking")

    args = parser.parse_args()

    if args.pick:
        if not args.exclude or not UUID_PATTERN.match(args.exclude):
            sys.exit(2)
        handle_pick(args)
    else:
        if not args.session or not UUID_PATTERN.match(args.session):
            sys.exit(2)
        if not args.last_file:
            sys.exit(2)
        handle_render(args)


if __name__ == "__main__":
    main()
