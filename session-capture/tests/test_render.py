import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPTS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts"))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import scrub
import render

RENDER_PY = os.path.join(SCRIPTS_DIR, "render.py")


def make_fixture_db(home: str, cwd: str) -> str:
    norm_cwd = os.path.normpath(cwd)
    db_hash = render.context_db_key(norm_cwd)
    db_dir = os.path.join(home, ".claude", "context-mode", "sessions")
    os.makedirs(db_dir, exist_ok=True)
    db_path = os.path.join(db_dir, f"{db_hash}.db")

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE session_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            type TEXT NOT NULL,
            category TEXT NOT NULL,
            priority INTEGER NOT NULL DEFAULT 2,
            data TEXT NOT NULL,
            project_dir TEXT NOT NULL DEFAULT ''
        );
    """)
    cur.execute("""
        CREATE TABLE session_meta (
            session_id TEXT PRIMARY KEY,
            project_dir TEXT NOT NULL,
            started_at TEXT,
            last_event_at TEXT,
            event_count INTEGER NOT NULL DEFAULT 0
        );
    """)
    conn.commit()
    conn.close()
    return db_path


class TestRender(unittest.TestCase):
    def test_scrub_each_pattern(self) -> None:
        # sk- and sk_live_
        self.assertEqual(scrub.scrub("sk-" + "a" * 25), "[REDACTED]")
        self.assertEqual(scrub.scrub("sk_live_" + "b" * 15), "[REDACTED]")
        # AWS access key
        self.assertEqual(scrub.scrub("AKIA" + "1234567890ABCDEF"), "[REDACTED]")
        # GitHub and GitLab tokens
        self.assertEqual(scrub.scrub("ghp_" + "a" * 36), "[REDACTED]")
        self.assertEqual(scrub.scrub("github_pat_" + "a" * 30), "[REDACTED]")
        self.assertEqual(scrub.scrub("glpat-" + "a" * 20), "[REDACTED]")
        # Slack
        self.assertEqual(scrub.scrub("xoxb-" + "123456789012"), "[REDACTED]")
        # Google
        self.assertEqual(scrub.scrub("AIza" + "a" * 35), "[REDACTED]")
        # JWT
        self.assertEqual(scrub.scrub("eyJ" + "a" * 5 + ".eyJ" + "b" * 5 + "." + "c" * 5), "[REDACTED]")
        # PEM multi-line
        pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----"
        self.assertEqual(scrub.scrub(pem), "[REDACTED]")
        # Bearer keeps scheme word
        self.assertEqual(scrub.scrub("Bearer " + "a" * 20), "Bearer [REDACTED]")
        # URL credentials
        self.assertEqual(
            scrub.scrub("https://alice:secret123@example.com/api"),
            "https://[REDACTED]@example.com/api",
        )
        # key=value assignments
        self.assertEqual(scrub.scrub("password=hunter2"), "password=[REDACTED]")
        self.assertEqual(scrub.scrub("API_TOKEN: abc123"), "API_TOKEN: [REDACTED]")
        # Plain sentence unchanged
        plain = "This is a normal sentence with no secrets."
        self.assertEqual(scrub.scrub(plain), plain)

    def test_render_sections_and_order(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            db_path = make_fixture_db(home, cwd)
            conn = sqlite3.connect(db_path)
            cur = conn.cursor()

            for i in range(1, 11):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'user_prompt', 'prompt', ?)",
                    (sid, f"Prompt {i}"),
                )
            for i in range(1, 5):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'turn_end', 'turn', ?)",
                    (sid, json.dumps({"stop_hook_active": False, "last_assistant_message": f"Reply {i}"})),
                )
            for i in range(1, 7):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'git_commit', 'commit', ?)",
                    (sid, f"feat: commit {i}\n\nCo-Authored-By: user"),
                )
            cur.execute(
                "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'intent', 'intent', 'implement')",
                (sid,),
            )
            conn.commit()
            conn.close()

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Reply 4")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            self.assertTrue(os.path.exists(out_file))

            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            p_last = content.find("## Last reply")
            p_req = content.find("## Requests")
            p_earlier = content.find("## Earlier replies")
            p_commit = content.find("## Commits")

            self.assertTrue(0 <= p_last < p_req < p_earlier < p_commit)
            self.assertNotIn("## Git", content)

            req_section = content[p_req:p_earlier]
            req_lines = [l for l in req_section.splitlines() if l.startswith("- ")]
            self.assertEqual(len(req_lines), 8)
            self.assertEqual(req_lines[0], "- Prompt 3")
            self.assertEqual(req_lines[-1], "- Prompt 10")

            commit_section = content[p_commit:]
            commit_lines = [l for l in commit_section.splitlines() if l.startswith("- ")]
            self.assertEqual(len(commit_lines), 5)
            self.assertEqual(commit_lines[0], "- feat: commit 2")
            self.assertEqual(commit_lines[-1], "- feat: commit 6")

    def test_render_total_under_6000(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            db_path = make_fixture_db(home, cwd)
            conn = sqlite3.connect(db_path)
            cur = conn.cursor()

            large_payload = "A" * 50000
            for _ in range(5):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'user_prompt', 'prompt', ?)",
                    (sid, large_payload),
                )
            for _ in range(3):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'turn_end', 'turn', ?)",
                    (sid, json.dumps({"stop_hook_active": False, "last_assistant_message": large_payload})),
                )
            for _ in range(5):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'git_commit', 'commit', ?)",
                    (sid, large_payload),
                )
            conn.commit()
            conn.close()

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write(large_payload)

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertLessEqual(len(content), 6000)

    def test_dedup_current_turn_in_db(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            db_path = make_fixture_db(home, cwd)
            conn = sqlite3.connect(db_path)
            cur = conn.cursor()
            for i in range(1, 4):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'turn_end', 'turn', ?)",
                    (sid, json.dumps({"stop_hook_active": False, "last_assistant_message": f"Reply {i}"})),
                )
            conn.commit()
            conn.close()

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Reply 3")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("- Turns: 3", content)
            self.assertIn("## Earlier replies\n- Reply 1\n- Reply 2", content)
            self.assertIn("## Last reply\nReply 3", content)

    def test_dedup_current_turn_not_in_db(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            db_path = make_fixture_db(home, cwd)
            conn = sqlite3.connect(db_path)
            cur = conn.cursor()
            for i in range(1, 4):
                cur.execute(
                    "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'turn_end', 'turn', ?)",
                    (sid, json.dumps({"stop_hook_active": False, "last_assistant_message": f"Reply {i}"})),
                )
            conn.commit()
            conn.close()

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Reply 4")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("- Turns: 4", content)
            self.assertIn("## Earlier replies\n- Reply 2\n- Reply 3", content)
            self.assertIn("## Last reply\nReply 4", content)

    def test_scrub_before_truncate(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            db_path = make_fixture_db(home, cwd)
            conn = sqlite3.connect(db_path)
            cur = conn.cursor()

            # ghp_ token begins at offset 140, crossing 150-char cap boundary
            secret_prompt = "x" * 140 + "ghp_" + "a" * 36
            cur.execute(
                "INSERT INTO session_events (session_id, type, category, data) VALUES (?, 'user_prompt', 'prompt', ?)",
                (sid, secret_prompt),
            )
            conn.commit()
            conn.close()

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Done")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertNotIn("ghp_", content)
            self.assertIn("[REDACTED]", content)

    def test_missing_db_still_renders(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Autonomous reply without DB")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            self.assertTrue(os.path.exists(out_file))

            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("# Handoff: untitled", content)
            self.assertIn("## Last reply\nAutonomous reply without DB", content)

    def test_unreadable_db_keeps_existing_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            slug = render.project_slug(cwd)
            sid = "11111111-1111-1111-1111-111111111111"

            out_dir = os.path.join(home, ".claude", "handoffs", slug)
            os.makedirs(out_dir, exist_ok=True)

            session_file = os.path.join(out_dir, f"{sid}.md")
            latest_file = os.path.join(out_dir, "LATEST.md")
            with open(session_file, "wb") as f:
                f.write(b"SENTINEL_SESSION_DATA")
            with open(latest_file, "wb") as f:
                f.write(b"SENTINEL_LATEST_DATA")

            norm_cwd = os.path.normpath(cwd)
            db_hash = render.context_db_key(norm_cwd)
            db_dir = os.path.join(home, ".claude", "context-mode", "sessions")
            os.makedirs(db_dir, exist_ok=True)
            db_path = os.path.join(db_dir, f"{db_hash}.db")
            with open(db_path, "wb") as f:
                f.write(b"CORRUPTED_GARBAGE_NOT_SQLITE_1234567890")

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("New reply that should not overwrite")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            with open(session_file, "rb") as f:
                self.assertEqual(f.read(), b"SENTINEL_SESSION_DATA")
            with open(latest_file, "rb") as f:
                self.assertEqual(f.read(), b"SENTINEL_LATEST_DATA")

    def test_unreadable_db_no_existing_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            sid = "11111111-1111-1111-1111-111111111111"

            norm_cwd = os.path.normpath(cwd)
            db_hash = render.context_db_key(norm_cwd)
            db_dir = os.path.join(home, ".claude", "context-mode", "sessions")
            os.makedirs(db_dir, exist_ok=True)
            db_path = os.path.join(db_dir, f"{db_hash}.db")
            with open(db_path, "wb") as f:
                f.write(b"CORRUPTED_GARBAGE_NOT_SQLITE_1234567890")

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Graceful degraded reply")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            self.assertTrue(os.path.exists(out_file))

            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("# Handoff: untitled", content)
            self.assertIn("## Last reply\nGraceful degraded reply", content)

    def test_atomic_and_latest(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"
            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Atomic check")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_dir = os.path.join(home, ".claude", "handoffs", slug)
            session_file = os.path.join(out_dir, f"{sid}.md")
            latest_file = os.path.join(out_dir, "LATEST.md")

            with open(session_file, "r", encoding="utf-8") as f:
                session_content = f.read()
            with open(latest_file, "r", encoding="utf-8") as f:
                latest_content = f.read()

            self.assertEqual(session_content, latest_content)
            all_files = os.listdir(out_dir)
            tmp_files = [f for f in all_files if f.endswith(".tmp") or ".tmp" in f]
            self.assertEqual(tmp_files, [])

    def test_retention(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            slug = render.project_slug(cwd)
            out_dir = os.path.join(home, ".claude", "handoffs", slug)
            os.makedirs(out_dir, exist_ok=True)

            now = time.time()
            # 5 existing UUID files with staggered mtimes
            for i in range(1, 6):
                fname = f"00000000-0000-0000-0000-00000000000{i}.md"
                fpath = os.path.join(out_dir, fname)
                with open(fpath, "w", encoding="utf-8") as f:
                    f.write(f"Session {i}")
                mtime = now - (100 * (6 - i))
                os.utime(fpath, (mtime, mtime))

            notes_file = os.path.join(out_dir, "notes.md")
            with open(notes_file, "w", encoding="utf-8") as f:
                f.write("Important notes")

            latest_file = os.path.join(out_dir, "LATEST.md")
            with open(latest_file, "w", encoding="utf-8") as f:
                f.write("Old latest")

            new_sid = "11111111-1111-1111-1111-111111111111"
            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Newest session")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", new_sid, "--cwd", cwd, "--last-file", last_file, "--home", home, "--keep", "3"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            remaining_uuid_files = [
                f for f in os.listdir(out_dir)
                if scrub.re.match(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md$", f)
            ]
            self.assertEqual(len(remaining_uuid_files), 3)
            self.assertIn(f"{new_sid}.md", remaining_uuid_files)
            self.assertIn("00000000-0000-0000-0000-000000000005.md", remaining_uuid_files)
            self.assertIn("00000000-0000-0000-0000-000000000004.md", remaining_uuid_files)

            self.assertTrue(os.path.exists(notes_file))
            with open(notes_file, "r", encoding="utf-8") as f:
                self.assertEqual(f.read(), "Important notes")
            self.assertTrue(os.path.exists(latest_file))

    def test_invalid_session_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Exploit attempt")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", "../../etc/passwd", "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(os.listdir(home), [])

    def test_lock_timeout_exits_quietly(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            sid = "11111111-1111-1111-1111-111111111111"

            state_dir = os.path.join(home, ".claude", "handoffs", ".state")
            os.makedirs(state_dir, exist_ok=True)
            lock_path = os.path.join(state_dir, f"{sid}.lock")

            lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
            self.assertTrue(render.try_lock(lock_fd))

            try:
                last_file = os.path.join(temp_dir, "last_reply.txt")
                with open(last_file, "w", encoding="utf-8") as f:
                    f.write("Should timeout")

                res = subprocess.run(
                    [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home, "--lock-timeout", "1"],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(res.returncode, 0)

                slug = render.project_slug(cwd)
                session_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
                self.assertFalse(os.path.exists(session_file))
            finally:
                render.unlock(lock_fd)
                os.close(lock_fd)

    def test_git_section(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "repo")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            subprocess.run(["git", "init", "-q"], cwd=cwd, check=True)
            subprocess.run(
                ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "feat: initial test commit"],
                cwd=cwd,
                check=True,
            )
            branch = subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=cwd, text=True).strip()

            sid = "11111111-1111-1111-1111-111111111111"
            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Checked git repo")

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("## Git", content)
            self.assertIn("feat: initial test commit", content)
            self.assertIn(f"- Branch: {branch}", content)

    def test_pick_newest_excludes_and_ages(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            slug = render.project_slug(cwd)
            out_dir = os.path.join(home, ".claude", "handoffs", slug)
            os.makedirs(out_dir, exist_ok=True)

            u_ex = "11111111-1111-1111-1111-111111111111"
            u_mid = "22222222-2222-2222-2222-222222222222"
            u_old = "33333333-3333-3333-3333-333333333333"

            now = time.time()
            for u, age_offset in [(u_ex, 0), (u_mid, 86400), (u_old, 86400 * 10)]:
                fpath = os.path.join(out_dir, f"{u}.md")
                with open(fpath, "w", encoding="utf-8") as f:
                    f.write("content")
                mtime = now - age_offset
                os.utime(fpath, (mtime, mtime))

            # Pick default: excludes newest, oldest is > 7 days, picks middle
            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--pick", "--cwd", cwd, "--exclude", u_ex, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)
            parts = res.stdout.strip().split("\t")
            self.assertEqual(len(parts), 2)
            self.assertEqual(parts[0], os.path.abspath(os.path.join(out_dir, f"{u_mid}.md")))
            self.assertAlmostEqual(int(parts[1]), 86400, delta=100)

            # Max age 0.5 days filters out 1-day old file
            res_strict = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--pick", "--cwd", cwd, "--exclude", u_ex, "--home", home, "--max-age-days", "0.5"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_strict.returncode, 0)
            self.assertEqual(res_strict.stdout, "")

            # Missing directory returns empty string
            res_missing = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--pick", "--cwd", "/nonexistent/path", "--exclude", u_ex, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_missing.returncode, 0)
            self.assertEqual(res_missing.stdout, "")

    def test_cwd_trailing_slash_same_slug(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd1 = os.path.join(temp_dir, "project")
            cwd2 = cwd1 + "/"
            os.makedirs(cwd1, exist_ok=True)

            make_fixture_db(home, cwd1)

            sid1 = "11111111-1111-1111-1111-111111111111"
            sid2 = "22222222-2222-2222-2222-222222222222"

            last_file = os.path.join(temp_dir, "last_reply.txt")
            with open(last_file, "w", encoding="utf-8") as f:
                f.write("Same slug check")

            res1 = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid1, "--cwd", cwd1, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res1.returncode, 0)

            res2 = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid2, "--cwd", cwd2, "--last-file", last_file, "--home", home],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res2.returncode, 0)

            handoffs_dir = os.path.join(home, ".claude", "handoffs")
            slug_dirs = [d for d in os.listdir(handoffs_dir) if d != ".state"]
            self.assertEqual(len(slug_dirs), 1)

            single_dir = os.path.join(handoffs_dir, slug_dirs[0])
            self.assertTrue(os.path.exists(os.path.join(single_dir, f"{sid1}.md")))
            self.assertTrue(os.path.exists(os.path.join(single_dir, f"{sid2}.md")))

    def test_last_file_stdin(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            home = os.path.join(temp_dir, "home")
            cwd = os.path.join(temp_dir, "project")
            os.makedirs(home, exist_ok=True)
            os.makedirs(cwd, exist_ok=True)

            sid = "11111111-1111-1111-1111-111111111111"

            res = subprocess.run(
                [sys.executable, "-I", RENDER_PY, "--session", sid, "--cwd", cwd, "--last-file", "-", "--home", home],
                input="reply from stdin",
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0)

            slug = render.project_slug(cwd)
            out_file = os.path.join(home, ".claude", "handoffs", slug, f"{sid}.md")
            self.assertTrue(os.path.exists(out_file))

            with open(out_file, "r", encoding="utf-8") as f:
                content = f.read()

            self.assertIn("## Last reply\nreply from stdin", content)

    def test_slug_is_a_single_relative_folder_name(self) -> None:
        slug = render.project_slug(os.path.abspath("project"))
        self.assertFalse(os.path.isabs(slug))
        self.assertNotIn(os.sep, slug)

    def test_context_db_key(self) -> None:
        if os.name == "nt":
            expected = hashlib.sha256(b"c:/users/someone/proj").hexdigest()[:16]
            self.assertEqual(render.context_db_key("C:\\Users\\Someone\\Proj"), expected)
        else:
            expected = hashlib.sha256(b"/home/Someone/Proj").hexdigest()[:16]
            self.assertEqual(render.context_db_key("/home/Someone/Proj"), expected)


if __name__ == "__main__":
    unittest.main()
