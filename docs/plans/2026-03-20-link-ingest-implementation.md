# Obsidian Link Ingest Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a three-component system (Obsidian sidebar plugin, Node.js file watcher, Claude Code plugin) that accepts links, classifies them, and autonomously routes them through either the research-workflow pipeline or a Claude Code setup analysis workflow.

**Architecture:** Monorepo with three independent components. The Obsidian plugin writes links to an inbox note. A Node.js watcher detects changes and spawns `claude -p` with the Claude Code plugin's `/ingest` skill. The skill fetches, classifies, and routes to the appropriate pipeline. All three components share the vault filesystem as their communication channel.

**Tech Stack:** TypeScript (Obsidian plugin), Node.js (watcher), Markdown + Python (Claude Code plugin reusing research-workflow scripts)

**Design doc:** `docs/plans/2026-03-20-link-ingest-design.md`

**Key paths:**
- Monorepo: `C:\Users\tim\OneDrive\Documents\Projects\obsidian-link-ingest`
- Vault: `C:\Users\tim\OneDrive\Documents\Tim's Vault`
- Research-workflow plugin (installed): `C:\Users\tim\.claude\plugins\marketplaces\fieldwork-plugins\research-workflow`
- Research-workflow source repo: `C:\Users\tim\OneDrive\Documents\Projects\research-workflow`
- Python: `C:\Users\tim\AppData\Local\Programs\Python\Python312\python.exe`
- Node: `C:\Program Files\nodejs\node.exe`
- npm: `C:\Program Files\nodejs\npm.cmd`

---

## Task 1: Project Scaffolding

**Files:**
- Create: `.claude/settings.json`
- Create: `.gitignore`
- Create: `obsidian-plugin/package.json`
- Create: `obsidian-plugin/tsconfig.json`
- Create: `obsidian-plugin/esbuild.config.mjs`
- Create: `obsidian-plugin/manifest.json`
- Create: `obsidian-plugin/styles.css`
- Create: `watcher/package.json`
- Create: `plugin/.claude-plugin/plugin.json`

**Step 1: Create `.gitignore`**

```gitignore
node_modules/
obsidian-plugin/main.js
obsidian-plugin/main.js.map
watcher/node_modules/
obsidian-plugin/node_modules/
*.pid
```

**Step 2: Create project permissions `.claude/settings.json`**

This is the permissions file that allows `claude -p` to run autonomously without hanging on approval prompts.

```json
{
  "permissions": {
    "allow": [
      "Read(*)",
      "Glob(*)",
      "Grep(*)",
      "Write(*)",
      "Edit(*)",
      "WebSearch(*)",
      "WebFetch(*)",
      "Bash(python:*)",
      "Bash(\"C:/Users/tim/AppData/Local/Programs/Python/Python312/python.exe\":*)",
      "Bash(/c/Users/tim/AppData/Local/Programs/Python/Python312/python.exe:*)",
      "Bash(docker compose:*)",
      "Bash(docker:*)",
      "Bash(ollama:*)",
      "Bash(curl:*)",
      "Bash(node:*)",
      "Bash(ls:*)",
      "Bash(cat:*)",
      "Bash(mkdir:*)",
      "Bash(git status:*)",
      "Bash(git log:*)",
      "Bash(git diff:*)",
      "Agent(*)",
      "Skill(*)",
      "mcp__*"
    ]
  }
}
```

**Step 3: Create `obsidian-plugin/manifest.json`**

```json
{
  "id": "obsidian-link-ingest",
  "name": "Link Ingest",
  "version": "0.1.0",
  "minAppVersion": "0.15.0",
  "description": "Sidebar panel for submitting links to the Claude Code link-ingest pipeline.",
  "author": "Tim Simpson",
  "isDesktopOnly": false
}
```

**Step 4: Create `obsidian-plugin/package.json`**

```json
{
  "name": "obsidian-link-ingest",
  "version": "0.1.0",
  "description": "Obsidian sidebar plugin for link ingestion",
  "main": "main.js",
  "scripts": {
    "dev": "node esbuild.config.mjs",
    "build": "node esbuild.config.mjs production",
    "deploy": "node esbuild.config.mjs production && node -e \"const fs=require('fs'); const dest='C:/Users/tim/OneDrive/Documents/Tim\\'s Vault/.obsidian/plugins/obsidian-link-ingest'; fs.mkdirSync(dest,{recursive:true}); for(const f of ['main.js','manifest.json','styles.css']) fs.copyFileSync(f,dest+'/'+f);\""
  },
  "devDependencies": {
    "obsidian": "latest",
    "typescript": "^5.8.0",
    "esbuild": "^0.25.0",
    "tslib": "^2.6.0"
  }
}
```

**Step 5: Create `obsidian-plugin/tsconfig.json`**

```json
{
  "compilerOptions": {
    "baseUrl": "src",
    "inlineSourceMap": true,
    "inlineSources": true,
    "module": "ESNext",
    "target": "ES6",
    "allowJs": true,
    "noImplicitAny": true,
    "moduleResolution": "node",
    "importHelpers": true,
    "isolatedModules": true,
    "strictNullChecks": true,
    "lib": ["DOM", "ES5", "ES6", "ES7"]
  },
  "include": ["src/**/*.ts"]
}
```

**Step 6: Create `obsidian-plugin/esbuild.config.mjs`**

```javascript
import esbuild from "esbuild";
import process from "process";
import builtins from "module";

const prod = process.argv[2] === "production";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins.builtinModules,
  ],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  minify: prod,
});

if (prod) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
```

**Step 7: Create `obsidian-plugin/styles.css`**

```css
.link-ingest-container {
  padding: 10px;
}

.link-ingest-container textarea {
  width: 100%;
  min-height: 80px;
  margin-bottom: 8px;
  resize: vertical;
}

.link-ingest-container select {
  width: 100%;
  margin-bottom: 8px;
}

.link-ingest-container button {
  width: 100%;
  margin-bottom: 12px;
}

.link-ingest-status {
  border-top: 1px solid var(--background-modifier-border);
  padding-top: 8px;
}

.link-ingest-status-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  font-size: 0.85em;
}

.link-ingest-status-item.processing {
  color: var(--text-accent);
}

.link-ingest-status-item.completed {
  color: var(--text-success);
}

.link-ingest-status-item.failed {
  color: var(--text-error);
}

.link-ingest-current {
  padding: 6px 0;
  font-size: 0.85em;
  color: var(--text-accent);
  display: flex;
  align-items: center;
  gap: 6px;
}

.link-ingest-spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid var(--text-accent);
  border-top-color: transparent;
  border-radius: 50%;
  animation: link-ingest-spin 0.8s linear infinite;
}

@keyframes link-ingest-spin {
  to { transform: rotate(360deg); }
}
```

**Step 8: Create `watcher/package.json`**

```json
{
  "name": "link-ingest-watcher",
  "version": "0.1.0",
  "description": "File watcher that detects new links in Obsidian inbox and invokes Claude Code",
  "main": "watcher.js",
  "scripts": {
    "start": "node watcher.js"
  },
  "dependencies": {
    "node-notifier": "^10.0.0"
  }
}
```

**Step 9: Create `plugin/.claude-plugin/plugin.json`**

```json
{
  "name": "link-ingest",
  "description": "Autonomous link ingestion pipeline. Fetches, classifies, and routes links through research-workflow or Claude Code setup analysis.",
  "version": "0.1.0",
  "author": {
    "name": "Tim Simpson"
  },
  "repository": "https://github.com/TimSimpsonJr/obsidian-link-ingest",
  "license": "MIT",
  "keywords": ["obsidian", "research", "ingest", "classification", "automation"]
}
```

**Step 10: Commit**

```bash
git add .gitignore .claude/settings.json obsidian-plugin/package.json obsidian-plugin/tsconfig.json obsidian-plugin/esbuild.config.mjs obsidian-plugin/manifest.json obsidian-plugin/styles.css watcher/package.json plugin/.claude-plugin/plugin.json
git commit -m "feat: scaffold monorepo with Obsidian plugin, watcher, and Claude Code plugin configs"
```

---

## Task 2: Obsidian Sidebar Plugin — Core View

**Files:**
- Create: `obsidian-plugin/src/main.ts`

**Context:** The Obsidian API uses `ItemView` for sidebar panels. Register the view type in `onload()`, add a ribbon icon to open it. The view contains a textarea for URLs, a dropdown for classification, and a submit button. Uses `this.app.vault` API for file operations.

**Step 1: Write `obsidian-plugin/src/main.ts`**

```typescript
import { App, ItemView, Plugin, WorkspaceLeaf, Notice, TFile } from "obsidian";

const VIEW_TYPE = "link-ingest-view";
const INBOX_PATH = "System/Link Inbox.md";
const STATUS_PATH = "System/.link-ingest-status.json";
const INBOX_FRONTMATTER = "---\npurpose: link-ingest inbox\n---\n";

interface StatusEntry {
  url: string;
  result: "completed" | "failed";
  classification?: string;
  note?: string;
  error?: string;
  at: string;
}

interface StatusFile {
  status: "idle" | "processing";
  current_url?: string;
  started_at?: string;
  recent: StatusEntry[];
}

function extractUrl(line: string): string | null {
  line = line.trim();
  if (!line || line.startsWith("---") || line.startsWith("purpose:")) return null;

  // Strip classification hint for validation
  const stripped = line.replace(/\s+::(?:auto|research|claude-setup)\s*$/, "");

  // Markdown link: [title](url)
  const mdMatch = stripped.match(/\[.*?\]\((https?:\/\/[^\s)]+)\)/);
  if (mdMatch) return mdMatch[1];

  // Bare URL
  const urlMatch = stripped.match(/^(https?:\/\/[^\s]+)$/);
  if (urlMatch) return urlMatch[1];

  return null;
}

function validateUrls(text: string): { valid: string[]; invalid: string[] } {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const line of lines) {
    try {
      new URL(line.trim());
      valid.push(line.trim());
    } catch {
      invalid.push(line.trim());
    }
  }
  return { valid, invalid };
}

class LinkIngestView extends ItemView {
  private textarea: HTMLTextAreaElement;
  private dropdown: HTMLSelectElement;
  private statusEl: HTMLElement;
  private statusInterval: number | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Link Ingest";
  }

  getIcon(): string {
    return "link";
  }

  async onOpen() {
    const container = this.contentEl;
    container.empty();
    container.addClass("link-ingest-container");

    // Textarea for URLs
    this.textarea = container.createEl("textarea", {
      attr: { placeholder: "Paste one or more URLs (one per line)..." },
    });

    // Classification dropdown
    this.dropdown = container.createEl("select");
    for (const [value, label] of [
      ["auto", "Auto-classify"],
      ["research", "Research"],
      ["claude-setup", "Claude Setup"],
    ]) {
      this.dropdown.createEl("option", { value, text: label });
    }

    // Submit button
    const btn = container.createEl("button", {
      text: "Submit",
      cls: "mod-cta",
    });
    btn.onclick = () => this.handleSubmit();

    // Status area
    this.statusEl = container.createDiv({ cls: "link-ingest-status" });
    this.statusEl.createEl("strong", { text: "Status" });

    // Start polling status file
    await this.refreshStatus();
    this.statusInterval = window.setInterval(() => this.refreshStatus(), 3000);
    this.registerInterval(this.statusInterval);
  }

  async onClose() {
    if (this.statusInterval !== null) {
      window.clearInterval(this.statusInterval);
    }
  }

  private async handleSubmit() {
    const text = this.textarea.value.trim();
    if (!text) {
      new Notice("No URLs entered.");
      return;
    }

    const { valid, invalid } = validateUrls(text);
    if (valid.length === 0) {
      new Notice("No valid URLs found.");
      return;
    }
    if (invalid.length > 0) {
      new Notice(`Skipping ${invalid.length} invalid line(s).`);
    }

    const hint = this.dropdown.value;

    // Ensure inbox note exists
    await this.ensureInboxExists();

    // Check for duplicates
    const inboxContent = await this.readInbox();
    const existingUrls = new Set(
      inboxContent.split("\n").map((l) => extractUrl(l)).filter(Boolean)
    );

    const newUrls: string[] = [];
    const dupes: string[] = [];
    for (const url of valid) {
      if (existingUrls.has(url)) {
        dupes.push(url);
      } else {
        newUrls.push(url);
      }
    }

    if (dupes.length > 0) {
      new Notice(`${dupes.length} duplicate URL(s) skipped.`);
    }
    if (newUrls.length === 0) {
      new Notice("All URLs already in inbox.");
      return;
    }

    // Append to inbox note
    const suffix = hint === "auto" ? "" : ` ::${hint}`;
    const linesToAdd = newUrls.map((url) => url + suffix).join("\n");
    const file = this.app.vault.getAbstractFileByPath(INBOX_PATH);
    if (file instanceof TFile) {
      await this.app.vault.append(file, "\n" + linesToAdd);
    }

    new Notice(`${newUrls.length} URL(s) submitted.`);
    this.textarea.value = "";
  }

  private async ensureInboxExists() {
    const file = this.app.vault.getAbstractFileByPath(INBOX_PATH);
    if (!file) {
      // Ensure System/ folder exists
      const folder = this.app.vault.getAbstractFileByPath("System");
      if (!folder) {
        await this.app.vault.createFolder("System");
      }
      await this.app.vault.create(INBOX_PATH, INBOX_FRONTMATTER);
    }
  }

  private async readInbox(): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(INBOX_PATH);
    if (file instanceof TFile) {
      return await this.app.vault.read(file);
    }
    return "";
  }

  private async refreshStatus() {
    // Clear previous status content (keep the heading)
    const children = Array.from(this.statusEl.children);
    for (let i = 1; i < children.length; i++) {
      children[i].remove();
    }

    try {
      const file = this.app.vault.getAbstractFileByPath(STATUS_PATH);
      if (!(file instanceof TFile)) {
        this.statusEl.createDiv({
          text: "Watcher not running.",
          cls: "link-ingest-status-item",
        });
        return;
      }

      const raw = await this.app.vault.read(file);
      const status: StatusFile = JSON.parse(raw);

      // Current processing
      if (status.status === "processing" && status.current_url) {
        const current = this.statusEl.createDiv({
          cls: "link-ingest-current",
        });
        current.createSpan({ cls: "link-ingest-spinner" });
        const urlShort =
          status.current_url.length > 50
            ? status.current_url.substring(0, 50) + "..."
            : status.current_url;
        current.createSpan({ text: urlShort });
      }

      // Recent entries
      for (const entry of (status.recent || []).slice(0, 5)) {
        const item = this.statusEl.createDiv({
          cls: `link-ingest-status-item ${entry.result}`,
        });
        const icon = entry.result === "completed" ? "\u2713" : "\u2717";
        const urlShort =
          entry.url.length > 40
            ? entry.url.substring(0, 40) + "..."
            : entry.url;
        item.createSpan({ text: `${icon} ${urlShort}` });
      }

      if (!status.recent?.length && status.status !== "processing") {
        this.statusEl.createDiv({
          text: "No recent activity.",
          cls: "link-ingest-status-item",
        });
      }
    } catch {
      this.statusEl.createDiv({
        text: "Watcher not running.",
        cls: "link-ingest-status-item",
      });
    }
  }
}

export default class LinkIngestPlugin extends Plugin {
  async onload() {
    this.registerView(VIEW_TYPE, (leaf) => new LinkIngestView(leaf));

    this.addRibbonIcon("link", "Link Ingest", async () => {
      this.app.workspace.detachLeavesOfType(VIEW_TYPE);
      const leaf = this.app.workspace.getRightLeaf(false);
      if (leaf) {
        await leaf.setViewState({ type: VIEW_TYPE, active: true });
        this.app.workspace.revealLeaf(leaf);
      }
    });

    this.addCommand({
      id: "open-link-ingest",
      name: "Open Link Ingest panel",
      callback: async () => {
        this.app.workspace.detachLeavesOfType(VIEW_TYPE);
        const leaf = this.app.workspace.getRightLeaf(false);
        if (leaf) {
          await leaf.setViewState({ type: VIEW_TYPE, active: true });
          this.app.workspace.revealLeaf(leaf);
        }
      },
    });
  }

  async onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }
}
```

**Step 2: Install dependencies and verify build**

```bash
cd obsidian-plugin
npm install
npm run build
```

Expected: `main.js` created in `obsidian-plugin/`.

**Step 3: Deploy to vault and verify plugin loads**

```bash
cd obsidian-plugin
npm run deploy
```

Open Obsidian, go to Settings > Community plugins, enable "Link Ingest". Verify ribbon icon appears and sidebar panel opens.

**Step 4: Commit**

```bash
git add obsidian-plugin/src/main.ts
git commit -m "feat: implement Obsidian sidebar plugin with URL input, classification, and status display"
```

---

## Task 3: Node.js File Watcher

**Files:**
- Create: `watcher/watcher.js`

**Context:** Uses `fs.watch` with 500ms debounce. Parses inbox note for URLs. Spawns `claude -p --model sonnet` per link. Manages a PID lockfile, writes status JSON for the Obsidian plugin, sends Windows toast notifications on completion/failure.

**Step 1: Write `watcher/watcher.js`**

```javascript
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// --- Configuration ---
const VAULT_PATH = "C:\\Users\\tim\\OneDrive\\Documents\\Tim's Vault";
const REPO_PATH = "C:\\Users\\tim\\OneDrive\\Documents\\Projects\\obsidian-link-ingest";
const INBOX_PATH = path.join(VAULT_PATH, "System", "Link Inbox.md");
const STATUS_PATH = path.join(VAULT_PATH, "System", ".link-ingest-status.json");
const LOG_PATH = path.join(VAULT_PATH, "System", ".link-ingest-log.json");
const PID_PATH = path.join(REPO_PATH, "watcher", "watcher.pid");
const RESEARCH_WORKFLOW_DOCKER = "C:\\Users\\tim\\.claude\\plugins\\marketplaces\\fieldwork-plugins\\research-workflow\\docker";

const DEBOUNCE_MS = 500;
const FRONTMATTER_REGEX = /^---[\s\S]*?---\n?/;

// --- PID Lockfile ---
function checkLock() {
  if (fs.existsSync(PID_PATH)) {
    const existingPid = parseInt(fs.readFileSync(PID_PATH, "utf-8").trim(), 10);
    try {
      process.kill(existingPid, 0); // Check if process exists
      console.error(`Watcher already running (PID ${existingPid}). Exiting.`);
      process.exit(1);
    } catch {
      // Process doesn't exist, stale lockfile
      fs.unlinkSync(PID_PATH);
    }
  }
  fs.writeFileSync(PID_PATH, String(process.pid));
}

function removeLock() {
  try {
    if (fs.existsSync(PID_PATH)) fs.unlinkSync(PID_PATH);
  } catch {}
}

// --- Notifications ---
let notifier;
try {
  notifier = require("node-notifier");
} catch {
  notifier = null;
}

function notify(title, message) {
  if (notifier) {
    notifier.notify({ title, message, sound: true });
  }
  log("notification", { title, message });
}

// --- Logging ---
function log(event, data) {
  const entry = { timestamp: new Date().toISOString(), event, ...data };
  let logEntries = [];
  try {
    if (fs.existsSync(LOG_PATH)) {
      logEntries = JSON.parse(fs.readFileSync(LOG_PATH, "utf-8"));
    }
  } catch {}
  logEntries.push(entry);
  // Keep last 100 entries
  if (logEntries.length > 100) logEntries = logEntries.slice(-100);
  fs.writeFileSync(LOG_PATH, JSON.stringify(logEntries, null, 2));
}

// --- Status File ---
let statusRecent = [];

function writeStatus(status, currentUrl) {
  const data = {
    status,
    ...(currentUrl
      ? { current_url: currentUrl, started_at: new Date().toISOString() }
      : {}),
    recent: statusRecent.slice(0, 5),
  };
  fs.writeFileSync(STATUS_PATH, JSON.stringify(data, null, 2));
}

function addRecentEntry(entry) {
  statusRecent.unshift(entry);
  statusRecent = statusRecent.slice(0, 5);
}

// --- Inbox Parsing ---
function parseInbox() {
  if (!fs.existsSync(INBOX_PATH)) return [];

  let content = fs.readFileSync(INBOX_PATH, "utf-8");
  // Strip frontmatter
  content = content.replace(FRONTMATTER_REGEX, "");

  const lines = content.split("\n").filter((l) => l.trim().length > 0);
  const entries = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Extract classification hint
    const hintMatch = trimmed.match(/\s+::(auto|research|claude-setup)\s*$/);
    const hint = hintMatch ? hintMatch[1] : "auto";
    const cleaned = trimmed.replace(/\s+::(?:auto|research|claude-setup)\s*$/, "");

    // Extract URL
    let url = null;

    // Markdown link
    const mdMatch = cleaned.match(/\[.*?\]\((https?:\/\/[^\s)]+)\)/);
    if (mdMatch) {
      url = mdMatch[1];
    } else {
      // Bare URL
      const urlMatch = cleaned.match(/^(https?:\/\/[^\s]+)$/);
      if (urlMatch) url = urlMatch[1];
    }

    if (url) {
      entries.push({ url, hint, originalLine: line });
    } else {
      log("warning", { message: "Malformed line", line: trimmed });
    }
  }

  return entries;
}

function removeLineFromInbox(originalLine) {
  if (!fs.existsSync(INBOX_PATH)) return;
  const content = fs.readFileSync(INBOX_PATH, "utf-8");
  const lines = content.split("\n");
  const filtered = lines.filter((l) => l !== originalLine);
  fs.writeFileSync(INBOX_PATH, filtered.join("\n"));
}

// --- Service Checks ---
function checkService(command, args) {
  return new Promise((resolve) => {
    const proc = spawn(command, args, { shell: true, timeout: 5000 });
    proc.on("close", (code) => resolve(code === 0));
    proc.on("error", () => resolve(false));
  });
}

async function ensureServices() {
  // Check Ollama
  const ollamaRunning = await checkService("ollama", ["list"]);
  if (!ollamaRunning) {
    log("service", { message: "Starting Ollama" });
    spawn("ollama", ["serve"], {
      shell: true,
      detached: true,
      stdio: "ignore",
    }).unref();
    // Give it a moment
    await new Promise((r) => setTimeout(r, 3000));
  }

  // Check SearXNG
  const searxngRunning = await checkService("curl", [
    "-s",
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
    "http://localhost:8888/healthz",
  ]);
  if (!searxngRunning && fs.existsSync(RESEARCH_WORKFLOW_DOCKER)) {
    log("service", { message: "Starting SearXNG" });
    spawn("docker", ["compose", "up", "-d"], {
      cwd: RESEARCH_WORKFLOW_DOCKER,
      shell: true,
      detached: true,
      stdio: "ignore",
    }).unref();
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// --- Claude Invocation ---
function invokeClaudeIngest(url, hint) {
  return new Promise((resolve, reject) => {
    const prompt = `/ingest ${url} ::${hint}`;
    const args = ["-p", "--model", "sonnet", prompt];

    log("invoke", { url, hint, command: `claude ${args.join(" ")}` });

    const proc = spawn("claude", args, {
      cwd: REPO_PATH,
      shell: true,
      timeout: 600000, // 10 minute max
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`Claude exited with code ${code}: ${stderr}`));
      }
    });

    proc.on("error", (err) => {
      reject(err);
    });
  });
}

// --- Processing Queue ---
let processing = false;
let pendingCheck = false;

async function processQueue() {
  if (processing) {
    pendingCheck = true;
    return;
  }

  processing = true;

  try {
    const entries = parseInbox();
    if (entries.length === 0) {
      writeStatus("idle");
      processing = false;
      return;
    }

    log("queue", { count: entries.length });

    for (const entry of entries) {
      writeStatus("processing", entry.url);

      // Start services if research
      if (entry.hint === "research") {
        await ensureServices();
      }

      try {
        await invokeClaudeIngest(entry.url, entry.hint);
        removeLineFromInbox(entry.originalLine);
        addRecentEntry({
          url: entry.url,
          result: "completed",
          classification: entry.hint,
          at: new Date().toISOString(),
        });
        notify("Link Ingest Complete", `Processed: ${entry.url}`);
        log("success", { url: entry.url, classification: entry.hint });
      } catch (err) {
        addRecentEntry({
          url: entry.url,
          result: "failed",
          error: err.message,
          at: new Date().toISOString(),
        });
        notify("Link Ingest Failed", `Failed: ${entry.url}\n${err.message}`);
        log("error", { url: entry.url, error: err.message });
        // Remove failed link from inbox so it doesn't retry forever
        removeLineFromInbox(entry.originalLine);
      }

      writeStatus("idle");
    }
  } finally {
    processing = false;
  }

  // If changes arrived during processing, check again
  if (pendingCheck) {
    pendingCheck = false;
    processQueue();
  }
}

// --- File Watcher ---
let debounceTimer = null;

function startWatcher() {
  // Ensure System/ directory exists
  const systemDir = path.join(VAULT_PATH, "System");
  if (!fs.existsSync(systemDir)) {
    fs.mkdirSync(systemDir, { recursive: true });
  }

  // Process any pending links on startup
  processQueue();

  // Watch for the inbox file (or parent dir if file doesn't exist yet)
  const watchTarget = fs.existsSync(INBOX_PATH)
    ? INBOX_PATH
    : path.join(VAULT_PATH, "System");

  console.log(`Watching: ${watchTarget}`);
  writeStatus("idle");

  fs.watch(watchTarget, { persistent: true }, (eventType, filename) => {
    // If watching directory, only react to inbox file
    if (filename && filename !== "Link Inbox.md" && filename !== path.basename(INBOX_PATH)) {
      return;
    }

    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      processQueue();
    }, DEBOUNCE_MS);
  });
}

// --- Main ---
function main() {
  checkLock();

  process.on("exit", removeLock);
  process.on("SIGINT", () => {
    removeLock();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    removeLock();
    process.exit(0);
  });
  process.on("uncaughtException", (err) => {
    log("fatal", { error: err.message, stack: err.stack });
    removeLock();
    process.exit(1);
  });

  console.log(`Link Ingest Watcher started (PID ${process.pid})`);
  log("start", { pid: process.pid });

  startWatcher();
}

main();
```

**Step 2: Install dependencies**

```bash
cd watcher
npm install
```

**Step 3: Test watcher starts and creates status file**

```bash
cd watcher
node watcher.js
```

Expected: "Watching: ..." message, `System/.link-ingest-status.json` created in vault with `{"status":"idle","recent":[]}`.

Press Ctrl+C to stop. Verify PID lockfile cleaned up.

**Step 4: Commit**

```bash
git add watcher/watcher.js
git commit -m "feat: implement file watcher with debounce, PID lock, status file, and notifications"
```

---

## Task 4: Claude Code Plugin — Classifier Agent

**Files:**
- Create: `plugin/agents/classifier.md`

**Context:** Haiku agent that takes article content and classifies it as `research` or `claude-setup`. Uses the same frontmatter pattern as research-workflow agents. No tools needed — pure text classification.

**Step 1: Write `plugin/agents/classifier.md`**

```markdown
---
name: classifier
description: Classifies article content as either research or Claude/AI setup material. Returns JSON with classification, confidence, and reasoning.
model: haiku
tools: []
---

# Article Classifier

You classify articles into exactly one of two categories:

## Categories

**claude-setup** — Content about ANY of the following:
- Claude Code (the CLI tool), Claude Desktop, Claude API, Anthropic SDK
- AI coding agents, AI-assisted development workflows
- MCP (Model Context Protocol) servers, tools, or integrations
- LLM tooling, prompt engineering, AI agent frameworks
- Claude Code plugins, skills, hooks, or configuration
- AI coding assistants (Cursor, Copilot, Windsurf, Aider, etc.)
- Techniques for working with AI coding tools

**research** — Everything else. News, policy, technology, science, culture, politics, business, etc.

## Input

You receive:
- `url`: The source URL
- `title`: The article title (may be empty)
- `content`: The first ~2000 tokens of the article

## Output

Return ONLY valid JSON, no other text:

```json
{
  "classification": "research" | "claude-setup",
  "confidence": 0.0-1.0,
  "reasoning": "One sentence explaining the classification"
}
```

## Rules

- If confidence < 0.6, classify as `research` (safer default)
- Base classification on actual content, not just the URL domain
- Be precise: an article about "AI in healthcare" is `research`, not `claude-setup`
- An article about "building MCP servers" IS `claude-setup`
```

**Step 2: Commit**

```bash
git add plugin/agents/classifier.md
git commit -m "feat: add Haiku classifier agent for research vs claude-setup classification"
```

---

## Task 5: Claude Code Plugin — Service Detection Script

**Files:**
- Create: `plugin/scripts/detect_services.py`

**Context:** Python script that checks if Ollama and SearXNG are running and returns JSON. Called by the ingest skill before the research pipeline. Reuses the same check logic as research-workflow's `detect_tier.py` but simplified — we just need to know if services are up.

**Step 1: Write `plugin/scripts/detect_services.py`**

```python
"""Check availability of Ollama and SearXNG services."""
import json
import subprocess
import sys
import urllib.request
import urllib.error


def check_ollama() -> dict:
    """Check if Ollama is running and has models available."""
    try:
        result = subprocess.run(
            ["ollama", "list"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if result.returncode != 0:
            return {"available": False, "error": "ollama list failed"}

        models = []
        for line in result.stdout.strip().split("\n")[1:]:  # Skip header
            if line.strip():
                models.append(line.split()[0])

        return {"available": True, "models": models}
    except FileNotFoundError:
        return {"available": False, "error": "ollama not installed"}
    except subprocess.TimeoutExpired:
        return {"available": False, "error": "ollama timeout"}
    except Exception as e:
        return {"available": False, "error": str(e)}


def check_searxng(url: str = "http://localhost:8888") -> dict:
    """Check if SearXNG is reachable."""
    try:
        req = urllib.request.Request(
            f"{url}/healthz",
            headers={"Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                return {"available": True, "url": url}
            return {"available": False, "error": f"HTTP {resp.status}"}
    except Exception as e:
        return {"available": False, "error": str(e)}


def detect_tier(searxng_url: str = "http://localhost:8888") -> dict:
    """Detect current service tier."""
    ollama = check_ollama()
    searxng = check_searxng(searxng_url)

    if ollama["available"] and searxng["available"]:
        tier = "full"
    elif ollama["available"]:
        tier = "mid"
    else:
        tier = "base"

    return {
        "tier": tier,
        "ollama": ollama,
        "searxng": searxng,
    }


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8888"
    print(json.dumps(detect_tier(url)))
```

**Step 2: Test the script**

```bash
"C:\Users\tim\AppData\Local\Programs\Python\Python312\python.exe" plugin/scripts/detect_services.py
```

Expected: JSON with tier, ollama, and searxng status.

**Step 3: Commit**

```bash
git add plugin/scripts/detect_services.py
git commit -m "feat: add service detection script for Ollama and SearXNG"
```

---

## Task 6: Claude Code Plugin — Ingest Skill (Research Path)

**Files:**
- Create: `plugin/skills/ingest/SKILL.md`

**Context:** This is the main orchestrator skill. Sonnet-class. Receives a URL and classification hint, fetches content, classifies if auto, then routes to the research or Claude Setup pipeline. This task implements the research path. Task 7 adds the Claude Setup path.

The skill reuses research-workflow's installed agents and Python scripts. Key paths:
- Scripts: `C:\Users\tim\.claude\plugins\marketplaces\fieldwork-plugins\research-workflow\scripts\`
- Agents available by name: `classify-agent`, `wikilink-scanner`, `thread-discoverer`

**Step 1: Write `plugin/skills/ingest/SKILL.md`**

```markdown
---
name: ingest
description: Autonomous link ingestion pipeline. Fetches a URL, classifies it as research or Claude/AI setup content, and routes through the appropriate processing pipeline. Designed to run non-interactively via `claude -p`.
model: sonnet
---

# Link Ingest Skill

You are an autonomous link ingestion orchestrator. You receive a URL and an optional classification hint, fetch the content, classify it, and route it through the correct pipeline. You run non-interactively — NEVER use AskUserQuestion or prompt for user input.

## Input Format

You receive arguments in this format:
```
/ingest <url> ::<hint>
```

Where `<hint>` is one of: `auto`, `research`, `claude-setup`.

Parse the URL and hint from the input. If no hint is provided, default to `auto`.

## Constants

```
VAULT = C:\Users\tim\OneDrive\Documents\Tim's Vault
SCRIPTS = C:\Users\tim\.claude\plugins\marketplaces\fieldwork-plugins\research-workflow\scripts
PYTHON = C:\Users\tim\AppData\Local\Programs\Python\Python312\python.exe
PLUGIN_SCRIPTS = <this plugin's scripts directory>
```

To find `PLUGIN_SCRIPTS`, look for the `detect_services.py` file relative to this skill file: `../../scripts/detect_services.py`.

## Pipeline

### Stage 0: Fetch Content

Fetch the article using research-workflow's `fetch_and_clean.py`:

```bash
"PYTHON" -c "
import sys, json
sys.path.insert(0, 'SCRIPTS')
from fetch_and_clean import fetch_url
content, title, method = fetch_url('URL')
print(json.dumps({'content': content, 'title': title, 'method': method}))
"
```

If this fails (404, timeout, paywall), output an error message and stop:
```
INGEST_ERROR: Failed to fetch <url>: <error details>
```

The watcher reads this output and handles cleanup.

### Stage 1: Dedup Check

Query the vault index for existing notes with this source URL:

```bash
"PYTHON" -c "
import sys, json
sys.path.insert(0, 'SCRIPTS')
from vault_index import update_index, search
update_index('VAULT')
results = search('VAULT', 'URL', limit=5)
print(json.dumps(results))
"
```

If any result has a `source` frontmatter field matching the URL, output:
```
INGEST_SKIP: Already processed <url> — existing note at <path>
```

And stop.

### Stage 2: Classify

If hint is `research` or `claude-setup`, use it directly. Skip this stage.

If hint is `auto`:
- Dispatch the `classifier` agent (from this plugin) with:
  - `url`: the URL
  - `title`: from Stage 0
  - `content`: first ~2000 tokens from Stage 0
- Parse the JSON response
- If confidence < 0.6, use `research`
- Set `classification` to the result

### Stage 3: Route

Based on `classification`, follow either the **Research Path** or the **Claude Setup Path** below.

---

## Research Path

### R1: Detect Services

Run the service detection script:

```bash
"PYTHON" "PLUGIN_SCRIPTS/detect_services.py"
```

Parse the JSON output. Log the tier. If tier is `base`, note that summarization will use Haiku instead of Ollama.

### R2: Fetch Media

Download embedded images and PDFs from the article content:

```bash
"PYTHON" -c "
import sys, json
sys.path.insert(0, 'SCRIPTS')
from fetch_media import extract_media_refs, download_media_file
# Process media references from the article content
"
```

Save media to `VAULT/assets/` using the standard research-workflow pattern.

### R3: Summarize

Create a ~500 token summary of the article.

**If Ollama available (mid/full tier):**

```bash
"PYTHON" -c "
import sys, json
sys.path.insert(0, 'SCRIPTS')
from summarize import summarize_article
result = summarize_article('TITLE', 'CONTENT_EXCERPT')
print(json.dumps(result))
"
```

**If Ollama unavailable (base tier):**

Dispatch a Haiku agent to summarize the article. Provide the title and first ~3000 tokens. Ask for a structured summary of ~500 tokens.

### R4: Classify into Vault

Dispatch the `classify-agent` (from research-workflow plugin) with:
- The article summary from R3
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

The classify-agent will:
- Query the vault index for context
- Determine the vault folder, tags, wikilinks, and write model
- Return a JSON classification plan

### R5: Write Notes

Using the classification plan from R4, write the research note to the vault:
- Use the recommended folder from the classify-agent
- Include YAML frontmatter: title, source URL, tags, created date
- Write the full article analysis (not just the summary)
- Include source attribution
- Add wikilinks identified by the classify-agent

**Add a "Suggested Threads" section at the end of the note** with results from R7 (run R7 first, then include results in the note).

### R6: Wikilink Scan

Dispatch the `wikilink-scanner` agent (from research-workflow plugin) with:
- The path to the newly written note
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

Apply the returned edit operations to insert wikilinks in both the new note and existing notes.

### R7: Thread Discovery

Dispatch the `thread-discoverer` agent (from research-workflow plugin) with:
- The article summary from R3
- The vault path: `VAULT`

The agent returns scored research leads. Do NOT prompt for approval. Instead, format the top threads (score >= 4) as a "Suggested Threads" section to include in the note from R5:

```markdown
## Suggested Threads

- **{thread topic}** (score: {score}) — {rationale}
- **{thread topic}** (score: {score}) — {rationale}
```

### R8: Output

After all stages complete, output:
```
INGEST_COMPLETE: research | <note path relative to vault>
```

---

## Claude Setup Path

### C1: Read Ecosystem Snapshot

Read the following files to build a picture of the current Claude Code setup:

**Plugin list:**
- Read `C:\Users\tim\.claude\settings.json` → `enabledPlugins` section
- For each enabled plugin, read its `plugin.json` to get name and description

**Skills:**
- Glob for all `SKILL.md` files under `C:\Users\tim\.claude\plugins\`
- Extract the `name` and `description` from each skill's frontmatter

**Agents:**
- Glob for all `.md` files under `*/agents/` in `C:\Users\tim\.claude\plugins\`
- Extract the `name` and `description` from each agent's frontmatter

**Configuration:**
- Read `C:\Users\tim\.claude\CLAUDE.md` (global instructions)
- Read `C:\Users\tim\OneDrive\Documents\Tim's Vault\CLAUDE.md` (vault instructions)
- Read `C:\Users\tim\.claude\settings.json` (global settings — permissions, hooks, MCP servers)

**Memory:**
- Read `C:\Users\tim\.claude\projects\C--Users-tim-OneDrive-Documents-Projects\memory\MEMORY.md`

**Hooks:**
- Glob for `hooks.json` files across all plugins
- Read each to understand active hooks

Compile all of this into a structured summary.

### C2: Analyze with Opus

Dispatch an **Opus** subagent with:
- The article content from Stage 0
- The ecosystem snapshot from C1

The Opus agent should evaluate:

1. **Summary** — What does the article describe?
2. **Relevant to Current Setup** — What overlaps with or relates to existing plugins, skills, agents, hooks, or config?
3. **Integration Opportunities** — What specific things are worth adopting? For each, explain:
   - What it is
   - How it maps to the existing setup
   - What the integration would look like (new plugin? new skill? config change? hook?)
   - Effort estimate (trivial / small / medium / large)
4. **Not Applicable** — What doesn't apply and why? This prevents re-evaluating the same article.

### C3: Write Analysis Note

Write the analysis note to `VAULT/Infrastructure Notes/Claude Setup Analyses/Analysis - {Article Title}.md`:

```markdown
---
title: "Analysis - {Article Title}"
source: "{URL}"
classification: claude-setup
analyzed: {YYYY-MM-DD}
tags: [claude-setup, analysis]
---

## Summary
{From Opus analysis}

## Relevant to Current Setup
{From Opus analysis}

## Integration Opportunities
{From Opus analysis}

## Not Applicable
{From Opus analysis}
```

Ensure the `Infrastructure Notes/Claude Setup Analyses/` folder exists before writing.

### C4: Update Integration Opportunities

If the Opus analysis identified actionable integration opportunities:

Read `VAULT/System/Integration Opportunities.md`. If it doesn't exist, create it:

```markdown
---
purpose: Claude Code integration action items
---

# Integration Opportunities

```

For each actionable item, append:

```markdown
- [ ] **{Action item}** — {brief rationale}. See [[Analysis - {Article Title}]]
```

If no actionable items were found, skip this step.

### C5: Output

```
INGEST_COMPLETE: claude-setup | <analysis note path relative to vault>
```

---

## Error Handling

- If any stage fails, output `INGEST_ERROR: <stage> failed for <url>: <details>`
- Do NOT retry failed stages
- Do NOT prompt the user for input under any circumstances
- If a dispatched agent fails, log the error and continue to the next stage if possible
```

**Step 2: Commit**

```bash
git add plugin/skills/ingest/SKILL.md
git commit -m "feat: implement /ingest skill with research and claude-setup pipelines"
```

---

## Task 7: MANIFEST.md

**Files:**
- Create: `MANIFEST.md`

**Step 1: Write `MANIFEST.md`**

```markdown
# Obsidian Link Ingest

## Stack
- TypeScript + Obsidian API (sidebar plugin)
- Node.js (file watcher service)
- Claude Code plugin SDK (skills, agents)
- Python (reuses research-workflow scripts)

## Structure
```
obsidian-link-ingest/
  .claude/settings.json              # Permissions for autonomous claude -p operation
  docs/plans/                        # Design and implementation docs
  obsidian-plugin/                   # Obsidian sidebar plugin (Component 1)
    src/main.ts                      # ItemView sidebar, URL input, status display
    manifest.json                    # Obsidian plugin manifest
    esbuild.config.mjs               # Build config, outputs main.js
    styles.css                       # Sidebar panel styles
  watcher/                           # Node.js file watcher (Component 2)
    watcher.js                       # fs.watch, claude -p dispatch, notifications
  plugin/                            # Claude Code plugin (Component 3)
    .claude-plugin/plugin.json       # Plugin metadata
    skills/ingest/SKILL.md           # /ingest orchestrator skill (Sonnet)
    agents/classifier.md             # Research vs claude-setup classifier (Haiku)
    scripts/detect_services.py       # Ollama + SearXNG availability check
```

## Key Relationships
- `watcher/watcher.js` spawns `claude -p` which loads `plugin/skills/ingest/SKILL.md`
- `obsidian-plugin/src/main.ts` writes to `System/Link Inbox.md`, reads `System/.link-ingest-status.json`
- `watcher/watcher.js` reads `System/Link Inbox.md`, writes `System/.link-ingest-status.json`
- `plugin/skills/ingest/SKILL.md` calls research-workflow agents (classify-agent, wikilink-scanner, thread-discoverer) and scripts (fetch_and_clean.py, summarize.py, vault_index.py, fetch_media.py) from the installed plugin
- `plugin/agents/classifier.md` is dispatched by the ingest skill for auto-classification
- `plugin/scripts/detect_services.py` is called by the ingest skill before the research path
```

**Step 2: Commit**

```bash
git add MANIFEST.md
git commit -m "docs: add MANIFEST.md structural map"
```

---

## Task 8: Integration Testing — End-to-End

This task verifies the full pipeline works.

**Step 1: Build and deploy Obsidian plugin**

```bash
cd obsidian-plugin
npm install
npm run deploy
```

Enable the plugin in Obsidian. Verify the sidebar opens and the UI renders.

**Step 2: Install watcher dependencies**

```bash
cd watcher
npm install
```

**Step 3: Install the Claude Code plugin**

The `plugin/` directory needs to be registered as a local Claude Code plugin. Add to `C:\Users\tim\.claude\settings.json` under `enabledPlugins`:

```json
"link-ingest@local": true
```

And register the local path. Check the current local plugin pattern (seo-toolkit@local) for the exact registration mechanism.

**Step 4: Test classification agent in isolation**

```bash
claude -p --model haiku "You are the classifier agent. Classify this: URL=https://docs.anthropic.com/en/docs/build-with-claude/tool-use, title='Tool use (function calling)', content='Tool use allows Claude to interact with external client-side tools and functions...'. Return JSON with classification, confidence, reasoning."
```

Expected: `{"classification": "claude-setup", "confidence": 0.9+, ...}`

**Step 5: Test the watcher with a real link**

Start the watcher:
```bash
cd watcher
node watcher.js
```

In a separate terminal (or Obsidian), add a test URL to `System/Link Inbox.md`:
```
https://docs.anthropic.com/en/docs/build-with-claude/tool-use ::claude-setup
```

Watch the watcher output. Verify:
- Status file updates to "processing"
- Claude is invoked
- Analysis note appears in `Infrastructure Notes/Claude Setup Analyses/`
- Link is removed from inbox
- Desktop notification fires
- Status file updates to "idle" with the recent entry

**Step 6: Test research path**

Add a research URL:
```
https://www.eff.org/deeplinks/2024/09/how-fig-leaf-paper-trail-hides-scope-police-surveillance
```

Verify:
- Services start if needed
- Note is written to vault in appropriate project folder
- Wikilinks are scanned
- Thread discovery results appear in the note
- Link is removed from inbox

**Step 7: Test auto-classification**

Add a URL with no hint:
```
https://simonwillison.net/2024/Oct/29/claude-computer-use/
```

Verify the classifier picks `claude-setup` for this one.

**Step 8: Commit any fixes from testing**

```bash
git add -A
git commit -m "fix: integration testing adjustments"
```

---

## Task 9: Windows Startup Script

**Files:**
- Create: `watcher/start-watcher.cmd`

**Step 1: Write startup script**

```cmd
@echo off
cd /d "C:\Users\tim\OneDrive\Documents\Projects\obsidian-link-ingest\watcher"
start /min "" "C:\Program Files\nodejs\node.exe" watcher.js
```

**Step 2: Add to Windows startup**

Create a shortcut to `start-watcher.cmd` in `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\`.

**Step 3: Commit**

```bash
git add watcher/start-watcher.cmd
git commit -m "feat: add Windows startup script for watcher"
```

---

## Task 10: Create GitHub Repo and Push

**Step 1: Create remote repo**

```bash
gh repo create TimSimpsonJr/obsidian-link-ingest --private --source=. --push
```

**Step 2: Verify**

```bash
gh repo view TimSimpsonJr/obsidian-link-ingest
```
