import { App, FileSystemAdapter, ItemView, Plugin, WorkspaceLeaf, Notice, TFile } from "obsidian";
import { ChildProcess, spawn } from "child_process";

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const VIEW_TYPE = "link-ingest-view";
const INBOX_PATH = "System/Link Inbox.md";
const STATUS_PATH = "System/link-ingest-status.json";
const INBOX_FRONTMATTER = "---\npurpose: link-ingest inbox\n---\n";
const WATCHER_SCRIPT = "C:\\Users\\tim\\OneDrive\\Documents\\Projects\\obsidian-link-ingest\\watcher\\watcher.js";
const NODE_PATH = "C:\\Program Files\\nodejs\\node.exe";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse a single line to extract a URL.
 * Handles bare URLs, markdown links `[title](url)`, and lines with `::hint`
 * suffixes. Returns null for frontmatter delimiters or unparseable lines.
 */
function extractUrl(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === "---") return null;

  // Strip ::hint suffix before parsing
  const withoutHint = trimmed.replace(/\s+::(?:auto|research|claude-setup)\s*$/, "").trim();

  // Markdown link: [text](url)
  const mdMatch = withoutHint.match(/\[.*?\]\((.*?)\)/);
  const candidate = mdMatch ? mdMatch[1] : withoutHint;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Split text by newlines, validate each as a URL, and return arrays of
 * valid / invalid lines.
 */
function validateUrls(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (extractUrl(line) !== null) {
      valid.push(line);
    } else {
      invalid.push(line);
    }
  }
  return { valid, invalid };
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

class LinkIngestView extends ItemView {
  private textareaEl: HTMLTextAreaElement;
  private selectEl: HTMLSelectElement;
  private statusEl: HTMLElement;
  private pollInterval: number | null = null;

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

  async onOpen(): Promise<void> {
    const container = this.contentEl.createDiv({ cls: "link-ingest-container" });

    // Textarea
    this.textareaEl = container.createEl("textarea", {
      attr: { placeholder: "Paste one or more URLs (one per line)..." },
    });

    // Classification dropdown
    this.selectEl = container.createEl("select");
    const options: [string, string][] = [
      ["auto", "Auto-classify"],
      ["research", "Research"],
      ["claude-setup", "Claude Setup"],
    ];
    for (const [value, label] of options) {
      this.selectEl.createEl("option", { text: label, value });
    }

    // Submit button
    const btn = container.createEl("button", {
      text: "Submit",
      cls: "mod-cta",
    });
    btn.addEventListener("click", () => this.handleSubmit());

    // Status area
    this.statusEl = container.createDiv({ cls: "link-ingest-status" });

    // Start polling
    this.startPolling();
  }

  async onClose(): Promise<void> {
    this.stopPolling();
  }

  // ---- Submit logic -------------------------------------------------------

  private async handleSubmit(): Promise<void> {
    const raw = this.textareaEl.value.trim();
    if (!raw) {
      new Notice("No URLs entered.");
      return;
    }

    const { valid, invalid } = validateUrls(raw);

    if (valid.length === 0) {
      new Notice("No valid URLs found.");
      return;
    }

    if (invalid.length > 0) {
      new Notice(`${invalid.length} invalid line(s) skipped.`);
    }

    // Read (or create) the inbox note
    const vault = this.app.vault;
    let inboxFile = vault.getAbstractFileByPath(INBOX_PATH);
    let existingContent = "";

    if (!inboxFile) {
      // Ensure System/ folder exists
      const folder = vault.getAbstractFileByPath("System");
      if (!folder) {
        await vault.createFolder("System");
      }
      await vault.create(INBOX_PATH, INBOX_FRONTMATTER);
      inboxFile = vault.getAbstractFileByPath(INBOX_PATH);
    }

    if (inboxFile instanceof TFile) {
      existingContent = await vault.read(inboxFile);
    }

    // Extract URLs already present in inbox for duplicate detection
    const existingUrls = new Set<string>();
    for (const line of existingContent.split("\n")) {
      const url = extractUrl(line);
      if (url) existingUrls.add(url);
    }

    // Build lines to append, skipping duplicates
    const classification = this.selectEl.value;
    const suffix = classification === "auto" ? "" : ` ::${classification}`;
    const linesToAppend: string[] = [];
    let dupCount = 0;

    for (const entry of valid) {
      const url = extractUrl(entry);
      if (!url) continue;
      if (existingUrls.has(url)) {
        dupCount++;
        continue;
      }
      existingUrls.add(url);
      linesToAppend.push(`${url}${suffix}`);
    }

    if (dupCount > 0) {
      new Notice(`${dupCount} duplicate(s) skipped.`);
    }

    if (linesToAppend.length === 0) {
      new Notice("All URLs are duplicates — nothing added.");
      return;
    }

    // Append to inbox
    if (inboxFile instanceof TFile) {
      await vault.append(inboxFile, "\n" + linesToAppend.join("\n") + "\n");
    }

    new Notice(`${linesToAppend.length} URL(s) added to Link Inbox.`);
    this.textareaEl.value = "";
  }

  // ---- Status polling -----------------------------------------------------

  private startPolling(): void {
    this.refreshStatus();
    this.pollInterval = window.setInterval(() => this.refreshStatus(), 3000);
    this.registerInterval(this.pollInterval);
  }

  private stopPolling(): void {
    if (this.pollInterval !== null) {
      window.clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private async refreshStatus(): Promise<void> {
    const el = this.statusEl;
    el.empty();

    let status: StatusFile | null = null;
    try {
      const adapter = this.app.vault.adapter;
      if (adapter instanceof FileSystemAdapter) {
        const fullPath = adapter.getBasePath() + "/" + STATUS_PATH;
        const fs = require("fs");
        if (fs.existsSync(fullPath)) {
          const raw = fs.readFileSync(fullPath, "utf-8");
          status = JSON.parse(raw) as StatusFile;
        }
      }
    } catch {
      // ignore parse / read errors
    }

    if (!status) {
      el.createDiv({ text: "Watcher not running.", cls: "link-ingest-status-item" });
      return;
    }

    // Processing indicator
    if (status.status === "processing" && status.current_url) {
      const row = el.createDiv({ cls: "link-ingest-current" });
      row.createSpan({ cls: "link-ingest-spinner" });
      row.createSpan({ text: status.current_url });
    }

    // Recent entries (last 5)
    const recent = (status.recent || []).slice(0, 5);
    for (const entry of recent) {
      const cls =
        entry.result === "completed"
          ? "link-ingest-status-item completed"
          : "link-ingest-status-item failed";
      const icon = entry.result === "completed" ? "\u2713" : "\u2717";
      const row = el.createDiv({ cls });
      row.createSpan({ text: icon });
      row.createSpan({ text: entry.url });
    }
  }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export default class LinkIngestPlugin extends Plugin {
  private watcherProcess: ChildProcess | null = null;

  async onload(): Promise<void> {
    this.registerView(VIEW_TYPE, (leaf) => new LinkIngestView(leaf));

    // Ribbon icon
    this.addRibbonIcon("link", "Open Link Ingest", () => {
      this.activateView();
    });

    // Command
    this.addCommand({
      id: "open-link-ingest",
      name: "Open Link Ingest panel",
      callback: () => {
        this.activateView();
      },
    });

    // Start the file watcher
    this.startWatcher();
  }

  onunload(): void {
    this.stopWatcher();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  private startWatcher(): void {
    try {
      this.watcherProcess = spawn(NODE_PATH, [WATCHER_SCRIPT], {
        stdio: "ignore",
        detached: true,
      });
      this.watcherProcess.unref();
      console.log(`[link-ingest] Watcher started (PID ${this.watcherProcess.pid})`);
    } catch (err) {
      console.error("[link-ingest] Failed to start watcher:", err);
    }
  }

  private stopWatcher(): void {
    if (this.watcherProcess?.pid) {
      try {
        process.kill(this.watcherProcess.pid);
        console.log("[link-ingest] Watcher stopped");
      } catch {
        // Already exited
      }
      this.watcherProcess = null;
    }
  }

  private async activateView(): Promise<void> {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
    const leaf = this.app.workspace.getRightLeaf(false);
    if (leaf) {
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
      this.app.workspace.revealLeaf(leaf);
    }
  }
}
