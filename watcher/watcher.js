#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// ---------------------------------------------------------------------------
// Configuration (loaded from .env in repo root)
// ---------------------------------------------------------------------------

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const VAULT_PATH = process.env.VAULT_PATH;
if (!VAULT_PATH) {
  console.error("VAULT_PATH is required. Copy .env.example to .env and fill in your paths.");
  process.exit(1);
}
const REPO_PATH = process.env.REPO_PATH || path.resolve(__dirname, "..");
const INBOX_PATHS = [
  path.join(VAULT_PATH, "+Inbox", "Link Inbox.md"),
  path.join(VAULT_PATH, "+Inbox", "Insight Inbox.md"),
  path.join(VAULT_PATH, "+Inbox", "Research Inbox.md"),
];
const STATUS_PATH = path.join(VAULT_PATH, "System", "link-ingest-status.json");
const LOG_PATH = path.join(VAULT_PATH, "System", "link-ingest-log.json");
const PID_PATH = path.join(REPO_PATH, "watcher", "watcher.pid");
const RESEARCH_WORKFLOW_DOCKER = process.env.RESEARCH_WORKFLOW_DOCKER || "";
const CLAUDE_PATH = process.env.CLAUDE_PATH || "claude";
const RESEARCH_WORKFLOW_PLUGIN_DIR = process.env.RESEARCH_WORKFLOW_PLUGIN_DIR || "";
const DEBOUNCE_MS = 500;
const INACTIVITY_TIMEOUT_MS = parseInt(process.env.INACTIVITY_TIMEOUT_MS, 10) || 180000; // 3 minutes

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
// Logging  (System/link-ingest-log.json — last 100 entries)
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
// Status file  (System/link-ingest-status.json)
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

function parseInboxFile(inboxPath) {
  if (!fs.existsSync(inboxPath)) return [];

  let content;
  try {
    content = fs.readFileSync(inboxPath, "utf-8");
  } catch {
    return [];
  }

  // Strip YAML frontmatter
  content = content.replace(/^---[\s\S]*?---\n?/, "");

  // Determine default hint from inbox file name
  const isInsight = inboxPath.includes("Insight Inbox");
  const isResearch = inboxPath.includes("Research Inbox");
  const defaultHint = isInsight ? "insight" : isResearch ? "research" : "auto";

  const results = [];
  const lines = content.split("\n");

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Extract ::ctx: instructions (must be parsed before ::hint)
    let context = "";
    let remainder = line;
    const ctxMatch = line.match(/\s+::ctx:\s*(.*)/);
    if (ctxMatch) {
      context = ctxMatch[1].trim();
      remainder = line.slice(0, ctxMatch.index).trim();
    }

    // Extract ::hint suffix (space before ::)
    let hint = defaultHint;
    let urlPart = remainder;
    const hintMatch = remainder.match(/\s+::(\S+)\s*$/);
    if (hintMatch) {
      hint = hintMatch[1];
      urlPart = remainder.slice(0, hintMatch.index).trim();
    }

    // Try file: path (screenshots)
    const fileMatch = urlPart.match(/^file:(.+)$/);
    if (fileMatch) {
      results.push({ url: `file:${fileMatch[1].trim()}`, hint, context, originalLine: rawLine, inboxPath });
      continue;
    }

    // Try markdown link: [title](url)
    const mdMatch = urlPart.match(/\[.*?\]\((https?:\/\/[^\s)]+)\)/);
    if (mdMatch) {
      results.push({ url: mdMatch[1], hint, context, originalLine: rawLine, inboxPath });
      continue;
    }

    // Try bare URL
    const bareMatch = urlPart.match(/(https?:\/\/\S+)/);
    if (bareMatch) {
      results.push({ url: bareMatch[1], hint, context, originalLine: rawLine, inboxPath });
      continue;
    }

    // Malformed line
    log("parse_warning", { line, reason: "not a valid URL" });
  }

  return results;
}

function parseAllInboxes() {
  const results = [];
  for (const inboxPath of INBOX_PATHS) {
    results.push(...parseInboxFile(inboxPath));
  }
  return results;
}

// ---------------------------------------------------------------------------
// Line Removal
// ---------------------------------------------------------------------------

function removeLineFromInbox(originalLine, inboxPath) {
  if (!fs.existsSync(inboxPath)) return;
  const content = fs.readFileSync(inboxPath, "utf-8");
  const lines = content.split("\n");
  const filtered = lines.filter((l) => l !== originalLine);
  fs.writeFileSync(inboxPath, filtered.join("\n"), "utf-8");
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
  child.on("error", (err) => {
    log("service_error", { service: "ollama", error: err.message });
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

const STAGE_LABELS = {
  fetching: "Fetching URL",
  dedup: "Checking duplicates",
  classifying: "Classifying",
  services: "Detecting services",
  media: "Fetching media",
  summarizing: "Summarizing",
  "vault-classify": "Classifying into vault",
  writing: "Writing notes",
  wikilinks: "Scanning wikilinks",
  threads: "Discovering threads",
  ecosystem: "Reading ecosystem",
  analyzing: "Analyzing with Opus",
  opportunities: "Updating opportunities",
  "deep-analysis": "Deep analysis",
  "key-insights": "Extracting insights",
  "writing-insight": "Writing insight note",
};

const STREAM_PATH = path.join(VAULT_PATH, "System", "link-ingest-stream.jsonl");
const STREAM_MAX_LINES = 500;

function invokeClaudeIngest(url, hint, context, queuePosition, queueTotal) {
  return new Promise((resolve, reject) => {
    let prompt = `/ingest ${url} ::${hint}`;
    if (context) {
      prompt += `\n\nAdditional instructions: ${context}`;
    }
    const args = [
      "-p", "--verbose", "--model", "sonnet",
      "--output-format", "stream-json",
      "--plugin-dir", path.join(REPO_PATH, "plugin"),
    ];
    if (RESEARCH_WORKFLOW_PLUGIN_DIR) {
      args.push("--plugin-dir", RESEARCH_WORKFLOW_PLUGIN_DIR);
    }
    args.push(prompt);
    const child = spawn(CLAUDE_PATH, args, {
      cwd: REPO_PATH,
    });

    let fullText = "";
    let stderr = "";
    let lineBuf = "";
    let streamLines = [];

    // Inactivity timeout — kills process only when no output for INACTIVITY_TIMEOUT_MS
    let inactivityTimer = setTimeout(() => {
      log("inactivity_timeout", { url, elapsed_ms: INACTIVITY_TIMEOUT_MS });
      child.kill();
    }, INACTIVITY_TIMEOUT_MS);

    function resetInactivityTimer() {
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        log("inactivity_timeout", { url, elapsed_ms: INACTIVITY_TIMEOUT_MS });
        child.kill();
      }, INACTIVITY_TIMEOUT_MS);
    }

    // Clear stream file at start
    try { fs.writeFileSync(STREAM_PATH, "", "utf-8"); } catch {}

    // Append a structured line to the stream file
    function appendStream(entry) {
      streamLines.push(JSON.stringify(entry));
      if (streamLines.length > STREAM_MAX_LINES) {
        streamLines = streamLines.slice(streamLines.length - STREAM_MAX_LINES);
      }
      try { fs.writeFileSync(STREAM_PATH, streamLines.join("\n") + "\n", "utf-8"); } catch {}
    }

    if (child.stdout) {
      child.stdout.on("data", (d) => {
        resetInactivityTimer();
        lineBuf += d.toString();

        // Process complete lines (newline-delimited JSON)
        let newlineIdx;
        while ((newlineIdx = lineBuf.indexOf("\n")) !== -1) {
          const line = lineBuf.slice(0, newlineIdx).trim();
          lineBuf = lineBuf.slice(newlineIdx + 1);
          if (!line) continue;

          try {
            const obj = JSON.parse(line);

            // Extract text and thinking from assistant messages
            if (obj.type === "assistant" && obj.message?.content) {
              for (const block of obj.message.content) {
                if (block.type === "text" && block.text) {
                  fullText += block.text;
                  appendStream({ t: "text", v: block.text });

                  // Check for stage markers in the text
                  const stageMatch = block.text.match(/\[STAGE:(\S+)\]/);
                  if (stageMatch) {
                    const stageId = stageMatch[1];
                    const stageLabel = STAGE_LABELS[stageId] || stageId;
                    log("stage", { url, stage: stageId });
                    writeStatus("processing", {
                      current_url: url,
                      current_stage: stageLabel,
                      queue_position: queuePosition,
                      queue_total: queueTotal,
                      started_at: new Date().toISOString(),
                    });
                  }
                }
                if (block.type === "thinking" && block.thinking) {
                  appendStream({ t: "think", v: block.thinking });
                }
                if (block.type === "tool_use") {
                  const inp = block.input || {};
                  // Build a full detail string from input
                  const full = JSON.stringify(inp, null, 2);
                  appendStream({ t: "tool", name: block.name, detail: full });
                }
              }
            }

            // Capture tool results
            if (obj.type === "user" && obj.message?.content) {
              for (const block of obj.message.content) {
                if (block.type === "tool_result") {
                  const res = obj.tool_use_result;
                  let summary = "";
                  if (res?.file) {
                    summary = `${res.file.filePath} (${res.file.totalLines || "?"} lines)`;
                  } else if (typeof block.content === "string") {
                    summary = block.content.slice(0, 200).replace(/\n/g, " ");
                  }
                  appendStream({ t: "result", v: summary });
                }
              }
            }

            // Also capture final result text
            if (obj.type === "result" && obj.result) {
              if (!fullText) fullText = obj.result;
            }
          } catch {
            // Non-JSON line — ignore
          }
        }
      });
    }
    if (child.stderr) child.stderr.on("data", (d) => {
      resetInactivityTimer();
      stderr += d;
    });

    child.on("error", (err) => {
      clearTimeout(inactivityTimer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(inactivityTimer);
      // Log the full output for debugging
      log("claude_output", {
        url,
        code,
        text_length: fullText.length,
        text_preview: fullText.slice(0, 2000),
        stderr_preview: stderr.slice(0, 500),
        remaining_buf: lineBuf.slice(0, 500),
      });
      if (code === 0) {
        resolve({ stdout: fullText, stderr });
      } else {
        reject(
          new Error(
            `claude exited with code ${code}\nstdout: ${fullText}\nstderr: ${stderr}`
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
let queue = [];

async function processQueue() {
  if (processing) return;
  processing = true;

  // Absorb all current inbox entries into the queue (dedup by URL)
  const queuedUrls = new Set(queue.map((e) => e.url));
  const entries = parseAllInboxes();
  for (const entry of entries) {
    if (!queuedUrls.has(entry.url)) {
      queue.push(entry);
      queuedUrls.add(entry.url);
    }
  }

  if (queue.length === 0) {
    writeStatus("idle");
    processing = false;
    return;
  }
  log("queue_start", { count: queue.length });

  while (queue.length > 0) {
    // Re-check inboxes for newly added links each iteration
    const freshEntries = parseAllInboxes();
    const freshUrls = new Set(queue.map((e) => e.url));
    for (const entry of freshEntries) {
      if (!freshUrls.has(entry.url)) {
        queue.push(entry);
        freshUrls.add(entry.url);
        log("queue_added", { url: entry.url, new_total: queue.length });
      }
    }

    const total = queue.length;
    const entry = queue[0];
    const { url, hint, context, originalLine, inboxPath } = entry;
    log("processing", { url, hint, context: context || undefined, position: 1, total });
    writeStatus("processing", {
      current_url: url,
      current_stage: "Starting",
      queue_position: 1,
      queue_total: total,
      started_at: new Date().toISOString(),
    });

    try {
      if (hint === "research") {
        await ensureServices();
      }

      const result = await invokeClaudeIngest(url, hint, context, 1, total);
      const text = result.stdout;

      const completeMatch = text.match(/INGEST_COMPLETE:\s*(\S+)\s*\|\s*(.+)/);
      const skipMatch = text.match(/INGEST_SKIP:\s*(.+)/);
      const errorMatch = text.match(/INGEST_ERROR:\s*(.+)/);

      if (completeMatch) {
        const classification = completeMatch[1].trim();
        const note = completeMatch[2].trim();
        removeLineFromInbox(originalLine, inboxPath);
        addRecentEntry({ url, result: "success", classification, note });
        notify("Link Ingested", `${url}`);
        log("success", { url, classification, note });
      } else if (skipMatch) {
        removeLineFromInbox(originalLine, inboxPath);
        addRecentEntry({ url, result: "skipped", reason: skipMatch[1].trim() });
        log("skipped", { url, reason: skipMatch[1].trim() });
      } else {
        const errorMsg = errorMatch
          ? errorMatch[1].trim()
          : "No INGEST_COMPLETE marker in output";
        addRecentEntry({ url, result: "failed", error: errorMsg });
        notify("Ingest Failed", `${url}: ${errorMsg}`);
        log("error", { url, error: errorMsg });
        // Don't remove from inbox on failure — leave it for retry
      }
    } catch (err) {
      addRecentEntry({ url, result: "failed", error: err.message });
      notify("Ingest Failed", `${url}: ${err.message}`);
      log("error", { url, error: err.message });
      // Don't remove from inbox on failure — leave it for retry
    }

    // Remove from queue regardless (avoid infinite loop on persistent failures)
    queue.shift();
  }

  writeStatus("idle");
  processing = false;
}

// ---------------------------------------------------------------------------
// File Watcher
// ---------------------------------------------------------------------------

function startWatcher() {
  const inboxDir = path.join(VAULT_PATH, "+Inbox");
  const INBOX_FILENAMES = ["Link Inbox.md", "Insight Inbox.md", "Research Inbox.md"];

  // Ensure +Inbox/ directory exists
  if (!fs.existsSync(inboxDir)) {
    fs.mkdirSync(inboxDir, { recursive: true });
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

  // Watch each existing inbox file directly
  for (const inboxPath of INBOX_PATHS) {
    if (fs.existsSync(inboxPath)) {
      log("watch_start", { target: inboxPath });
      fs.watch(inboxPath, (eventType) => {
        if (eventType === "change") onFileChange();
      });
    }
  }

  // Also watch the directory for newly created inbox files
  log("watch_start", { target: inboxDir, mode: "directory" });
  fs.watch(inboxDir, (eventType, filename) => {
    if (INBOX_FILENAMES.includes(filename)) {
      onFileChange();
    }
  });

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

  process.on("unhandledRejection", (reason) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const stack = reason instanceof Error ? reason.stack : undefined;
    log("unhandled_rejection", { error: message, stack });
    console.error("Unhandled promise rejection:", reason);
    // Don't exit — log and continue so the watcher stays alive
  });

  log("start", { pid: process.pid });
  startWatcher();
}

main();
