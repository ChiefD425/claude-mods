#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const DIR = path.join(os.homedir(), ".cerebro");
const CALL_LOG = path.join(DIR, "agy-calls.jsonl");
const CALL_ARCHIVE = path.join(DIR, "agy-calls.archive.jsonl");
const CALL_LOG_MAX = 2 * 1024 * 1024;

// shortcut: no lock; two wrappers rotating at the same instant can drop a line, add a lockfile if that shows
function rotateCallLog(file, archive, maxBytes) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  if (stat.size <= maxBytes) return;
  const text = fs.readFileSync(file, "utf8");
  const cut = text.indexOf("\n", Math.floor(text.length / 2));
  if (cut < 0) return;
  fs.appendFileSync(archive, text.slice(0, cut + 1));
  fs.writeFileSync(file, text.slice(cut + 1));
}

function logCall(obj) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    rotateCallLog(CALL_LOG, CALL_ARCHIVE, CALL_LOG_MAX);
    fs.appendFileSync(CALL_LOG, JSON.stringify(obj) + "\n");
  } catch {
    // logging must never break a call
  }
}

// A "@/tmp/.../spec.md" prompt says nothing in the Cerebro card: show the spec's first line instead.
function cardHead(arg) {
  if (!arg.startsWith("@")) return arg;
  try {
    const first = fs.readFileSync(arg.slice(1), "utf8").split("\n").find((l) => l.trim()) || "";
    return first.replace(/^\s*(\[[^\]]*\]\s*)+/, "").trim() || arg;
  } catch {
    return arg;
  }
}

function main() {
  const callId = process.pid + "-" + Date.now();
  const args = process.argv.slice(2);
  const printIdx = args.findIndex((a) => a === "--print" || a === "-p");
  const head = printIdx === -1 ? "" : cardHead(args[printIdx + 1] || "").replace(/\s+/g, " ").slice(0, 140);
  const modelIdx = args.indexOf("--model");
  const model = modelIdx >= 0 ? (args[modelIdx + 1] || "") : "";
  const cwd = process.cwd();

  logCall({ ev: "start", id: callId, pid: process.pid, ts: new Date().toISOString(), model, cwd, head });

  function finish(status, usage) {
    const s = status ?? 1;
    logCall({
      ev: "end",
      id: callId,
      ts: new Date().toISOString(),
      status: s,
      ok: s === 0,
      inputTokens: usage?.input_tokens || 0,
      outputTokens: usage?.output_tokens || 0,
    });
  }

  // Keep agy current; a failed update never blocks the call.
  const upd = spawnSync("agy", ["update"], { stdio: "ignore", timeout: 60000 });
  if (upd.status !== 0) process.stderr.write("agy-print: agy update failed, running the installed version.\n");

  const result = spawnSync("agy", [...args, "--output-format", "json"], {
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: 100 * 1024 * 1024,
    env: { ...process.env, AGY_LOGGED: "1" },
  });

  if (result.error || !result.stdout) {
    process.stderr.write("agy-print: spawn failed or empty output.\n");
    finish(result.status ?? 1);
    process.exit(result.status ?? 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    process.stdout.write(result.stdout);
    finish(result.status ?? 0);
    process.exit(result.status ?? 0);
  }

  process.stdout.write(parsed.response ?? "");
  const usage = parsed.usage || {};
  process.stderr.write(
    `agy usage: input=${usage.input_tokens || 0} output=${usage.output_tokens || 0} cacheRead=${usage.cache_read_tokens || 0}\n`
  );
  finish(result.status ?? 0, parsed.usage);
  process.exit(result.status ?? 0);
}

module.exports = { rotateCallLog };

if (require.main === module) {
  main();
}
