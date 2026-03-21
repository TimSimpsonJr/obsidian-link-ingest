#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const VAULT_PATH = "C:\\Users\\tim\\OneDrive\\Documents\\Tim's Vault";
const REPO_PATH =
  "C:\\Users\\tim\\OneDrive\\Documents\\Projects\\obsidian-link-ingest";
const INBOX_PATH = path.join(VAULT_PATH, "System", "Link Inbox.md");
const STATUS_PATH = path.join(VAULT_PATH, "System", ".link-ingest-status.json");
const LOG_PATH = path.join(VAULT_PATH, "System", ".link-ingest-log.json");
const PID_PATH = path.join(REPO_PATH, "watcher", "watcher.pid");
const RESEARCH_WORKFLOW_DOCKER =
  "C:\\Users\\tim\\.claude\\plugins\\marketplaces\\fieldwork-plugins\\research-workflow\\docker";
const DEBOUNCE_MS = 500;

// ---------------------------------------------------------------------------
// Optional dependency: node-notifier
// ---------------------------------------------------------------------------

let notifier = null;
try {
  notifier = require("node-notifier");
} catch {
  // node-notifier not installed — notifications silently disabled
}

// ---------------------------------------------------------------------------
// PID Lockfile
// ---------------------------------------------------------------------------

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function checkLock() {
  if (fs.existsSync(PID_PATH)) {
    const raw = fs.readFileSync(PID_PATH, "utf-8").trim();
    const pid = parseInt(raw, 10);
    if (!isNaN(pid) && isProcessAlive(pid)) {
      console.error(
        `Another watcher is already running (PID ${pid}). Exiting.`
      );
      process.exit(1);
    }
    // Stale lockfile — remove it
    fs.unlinkSync(PID_PATH);
    log("lock_removed", { stale_pid: pid });
  }
  fs.writeFileSync(PID_PATH, String(process.pid), "utf-8");
}

function removeLock() {
  try {
    if (fs.existsSync(PID_PATH)) {
      fs.unlinkSync(PID_PATH);
    }
  } catch {
    // best-effort cleanup
  }
}

// ---------------------------------------------------------------------------
// Logging  (System/.link-ingest-log.json — last 100 entries)
// ---------------------------------------------------------------------------

function log(event, data = {}) {
  const entry = { timestamp: new Date().toISOString(), event, ...data };
  let entries = [];
  try {
    if (fs.existsSync(LOG_PATH)) {
      entries = JSON.parse(fs.readFileSync(LOG_PATH, "utf-8"));
      if (!Array.isArray(entries)) entries = [];
    }
  } catch {
    entries = [];
  }
  entries.push(entry);
  if (entries.length > 100) {
    entries = entries.slice(entries.length - 100);
  }
  try {
    fs.writeFileSync(LOG_PATH, JSON.stringify(entries, null, 2), "utf-8");
  } catch (err) {
    console.error("Failed to write log:", err.message);
  }
  // Also emit to stdout for debugging
  console.log(`[${entry.timestamp}] ${event}`, data);
}

// ---------------------------------------------------------------------------
// Status file  (System/.link-ingest-status.json)
// ---------------------------------------------------------------------------

let recentEntries = [];

function writeStatus(status, extra = {}) {
  const payload = { status, recent: recentEntries, ...extra };
  try {
    fs.writeFileSync(STATUS_PATH, JSON.stringify(payload, null, 2), "utf-8");
  } catch (err) {
    console.error("Failed to write status:", err.message);
  }
}

function addRecentEntry(entry) {
  recentEntries.push({ ...entry, at: new Date().toISOString() });
  if (recentEntries.length > 5) {
    recentEntries = recentEntries.slice(recentEntries.length - 5);
  }
}

// ---------------------------------------------------------------------------
// Desktop Notifications
// ---------------------------------------------------------------------------

function notify(title, message) {
  if (!notifier) return;
  try {
    notifier.notify({ title, message, sound: true });
  } catch {
    // ignore notification failures
  }
}

// ---------------------------------------------------------------------------
// Inbox Parsing
// ---------------------------------------------------------------------------

function parseInbox() {
  if (!fs.existsSync(INBOX_PATH)) return [];

  let content;
  try {
    content = fs.readFileSync(INBOX_PATH, "utf-8");
  } catch {
    return [];
  }

  // Strip YAML frontmatter
  content = content.replace(/^---[\s\S]*?---\n?/, "");

  const results = [];
  const lines = content.split("\n");

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Extract ::hint suffix (space before ::)
    let hint = "auto";
    let urlPart = line;
    const hintMatch = line.match(/\s+::(\S+)\s*$/);
    if (hintMatch) {
      hint = hintMatch[1];
      urlPart = line.slice(0, hintMatch.index).trim();
    }

    // Try markdown link: [title](url)
    const mdMatch = urlPart.match(/\[.*?\]\((https?:\/\/[^\s)]+)\)/);
    if (mdMatch) {
      results.push({ url: mdMatch[1], hint, originalLine: rawLine });
      continue;
    }

    // Try bare URL
    const bareMatch = urlPart.match(/(https?:\/\/\S+)/);
    if (bareMatch) {
      results.push({ url: bareMatch[1], hint, originalLine: rawLine });
      continue;
    }

    // Malformed line
    log("parse_warning", { line, reason: "not a valid URL" });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Line Removal
// ---------------------------------------------------------------------------

function removeLineFromInbox(originalLine) {
  if (!fs.existsSync(INBOX_PATH)) return;
  const content = fs.readFileSync(INBOX_PATH, "utf-8");
  const lines = content.split("\n");
  const filtered = lines.filter((l) => l !== originalLine);
  fs.writeFileSync(INBOX_PATH, filtered.join("\n"), "utf-8");
}

// ---------------------------------------------------------------------------
// Service Checks
// ---------------------------------------------------------------------------

function spawnWithTimeout(cmd, args, opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    if (child.stdout) child.stdout.on("data", (d) => (stdout += d));
    if (child.stderr) child.stderr.on("data", (d) => (stderr += d));

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureOllama() {
  try {
    const result = await spawnWithTimeout("ollama", ["list"], {}, 5000);
    if (result.code === 0) return;
  } catch {
    // not running
  }

  log("service_start", { service: "ollama" });
  const child = spawn("ollama", ["serve"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  await sleep(3000);
}

async function ensureSearxng() {
  try {
    const result = await spawnWithTimeout(
      "curl",
      ["-s", "-o", "/dev/null", "-w", "%{http_code}", "http://localhost:8888/healthz"],
      {},
      5000
    );
    if (result.stdout.trim() === "200") return;
  } catch {
    // not running
  }

  if (!fs.existsSync(RESEARCH_WORKFLOW_DOCKER)) {
    log("service_skip", {
      service: "searxng",
      reason: "docker dir not found",
    });
    return;
  }

  log("service_start", { service: "searxng" });
  try {
    await spawnWithTimeout(
      "docker",
      ["compose", "up", "-d"],
      { cwd: RESEARCH_WORKFLOW_DOCKER },
      30000
    );
    await sleep(5000);
  } catch (err) {
    log("service_error", { service: "searxng", error: err.message });
  }
}

async function ensureServices() {
  await ensureOllama();
  await ensureSearxng();
}

// ---------------------------------------------------------------------------
// Claude Invocation
// ---------------------------------------------------------------------------

function invokeClaudeIngest(url, hint) {
  return new Promise((resolve, reject) => {
    const prompt = `/ingest ${url} ::${hint}`;
    const child = spawn("claude", ["-p", "--model", "sonnet", prompt], {
      cwd: REPO_PATH,
      shell: true,
      timeout: 600000,
    });

    let stdout = "";
    let stderr = "";

    if (child.stdout) child.stdout.on("data", (d) => (stdout += d));
    if (child.stderr) child.stderr.on("data", (d) => (stderr += d));

    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(
            `claude exited with code ${code}\nstdout: ${stdout}\nstderr: ${stderr}`
          )
        );
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Processing Queue
// ---------------------------------------------------------------------------

let processing = false;
let pendingCheck = false;

async function processQueue() {
  if (processing) {
    pendingCheck = true;
    return;
  }
  processing = true;
  pendingCheck = false;

  try {
    const entries = parseInbox();
    if (entries.length === 0) {
      writeStatus("idle");
      processing = false;
      return;
    }

    log("queue_start", { count: entries.length });

    for (const entry of entries) {
      const { url, hint, originalLine } = entry;
      log("processing", { url, hint });
      writeStatus("processing", {
        current_url: url,
        started_at: new Date().toISOString(),
      });

      try {
        // Ensure services for research hints
        if (hint === "research") {
          await ensureServices();
        }

        const result = await invokeClaudeIngest(url, hint);

        // Try to extract classification from stdout
        let classification = null;
        let note = null;
        try {
          const parsed = JSON.parse(result.stdout);
          classification = parsed.classification || null;
          note = parsed.note || null;
        } catch {
          // stdout wasn't JSON — that's fine
        }

        removeLineFromInbox(originalLine);
        addRecentEntry({ url, result: "success", classification, note });
        writeStatus("processing");
        notify("Link Ingested", `${url}`);
        log("success", { url, classification });
      } catch (err) {
        addRecentEntry({ url, result: "failed", error: err.message });
        notify("Ingest Failed", `${url}: ${err.message}`);
        log("error", { url, error: err.message });
        // Remove the line even on failure to avoid infinite retry loops
        removeLineFromInbox(originalLine);
      }
    }

    writeStatus("idle");
  } catch (err) {
    log("queue_error", { error: err.message });
    writeStatus("idle");
  } finally {
    processing = false;
  }

  // If a change came in while we were processing, run again
  if (pendingCheck) {
    processQueue();
  }
}

// ---------------------------------------------------------------------------
// File Watcher
// ---------------------------------------------------------------------------

function startWatcher() {
  const systemDir = path.join(VAULT_PATH, "System");

  // Ensure System/ directory exists
  if (!fs.existsSync(systemDir)) {
    fs.mkdirSync(systemDir, { recursive: true });
  }

  // Process any pending links on startup
  processQueue();

  let debounceTimer = null;

  function onFileChange() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      processQueue();
    }, DEBOUNCE_MS);
  }

  if (fs.existsSync(INBOX_PATH)) {
    // Watch the file directly
    log("watch_start", { target: INBOX_PATH });
    fs.watch(INBOX_PATH, (eventType) => {
      if (eventType === "change") {
        onFileChange();
      }
    });
  } else {
    // Watch the parent directory until the file appears
    log("watch_start", { target: systemDir, mode: "directory" });
    fs.watch(systemDir, (eventType, filename) => {
      if (filename === "Link Inbox.md") {
        onFileChange();
      }
    });
  }

  log("watcher_ready", {});
  console.log("Link Ingest watcher is running. Press Ctrl+C to stop.");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  checkLock();

  // Cleanup handlers
  const cleanup = () => {
    removeLock();
  };

  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    log("shutdown", { signal: "SIGINT" });
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    log("shutdown", { signal: "SIGTERM" });
    cleanup();
    process.exit(0);
  });
  process.on("uncaughtException", (err) => {
    log("crash", { error: err.message, stack: err.stack });
    console.error("Uncaught exception:", err);
    cleanup();
    process.exit(1);
  });

  log("start", { pid: process.pid });
  startWatcher();
}

main();
