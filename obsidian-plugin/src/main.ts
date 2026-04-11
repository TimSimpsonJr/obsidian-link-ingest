import { ItemView, Plugin, WorkspaceLeaf, Notice, TFile } from "obsidian";
import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const VIEW_TYPE = "link-ingest-view";
const INBOX_PATHS: Record<string, string> = {
  default: "+Inbox/Link Inbox.md",
  insight: "+Inbox/Insight Inbox.md",
  research: "+Inbox/Research Inbox.md",
};
const INBOX_FRONTMATTER = "---\npurpose: link-ingest inbox\n---\n";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractUrl(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === "---") return null;
  const withoutHint = trimmed.replace(/\s+::(?:auto|research|claude-setup)\s*$/, "").trim();
  const mdMatch = withoutHint.match(/\[.*?\]\((.*?)\)/);
  const candidate = mdMatch ? mdMatch[1] : withoutHint;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return candidate;
    return null;
  } catch { return null; }
}

function validateUrls(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (extractUrl(line) !== null) valid.push(line);
    else invalid.push(line);
  }
  return { valid, invalid };
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

interface StreamLine {
  t: "text" | "think" | "tool" | "result";
  v?: string;
  name?: string;
  detail?: string;
}

interface StatusFile {
  status: "idle" | "processing";
  current_url?: string;
  current_stage?: string;
  queue_position?: number;
  queue_total?: number;
  recent?: { url: string; result: string; at: string }[];
}

class LinkIngestView extends ItemView {
  private textareaEl: HTMLTextAreaElement;
  private instructionsEl: HTMLTextAreaElement;
  private selectEl: HTMLSelectElement;
  private indicatorEl: HTMLElement;
  private statusEl: HTMLElement;
  private streamEl: HTMLElement;
  private thinkingEl: HTMLElement;
  private pollInterval: number | null = null;
  private typeInterval: number | null = null;
  private plugin: LinkIngestPlugin;
  private lastLineCount: number = 0;
  private pendingLines: StreamLine[] = [];
  private currentTypingEl: HTMLElement | null = null;
  private currentTypingText: string = "";
  private currentTypingPos: number = 0;
  private userScrolled: boolean = false;
  private lastToolGroupEl: HTMLElement | null = null;
  private consecutiveToolCount: number = 0;
  private isThinking: boolean = false;

  constructor(leaf: WorkspaceLeaf, plugin: LinkIngestPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return "Link Ingest"; }
  getIcon(): string { return "link"; }

  async onOpen(): Promise<void> {
    const container = this.contentEl.createDiv({ cls: "link-ingest-container" });

    this.indicatorEl = container.createDiv({ cls: "link-ingest-indicator-row" });

    // Drop zone for screenshots
    const dropZone = container.createDiv({ cls: "link-ingest-drop-zone" });
    dropZone.createSpan({ text: "Drop or paste a screenshot here" });
    dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.addClass("link-ingest-drop-active"); });
    dropZone.addEventListener("dragleave", () => dropZone.removeClass("link-ingest-drop-active"));
    dropZone.addEventListener("drop", (e) => { e.preventDefault(); dropZone.removeClass("link-ingest-drop-active"); this.handleImageDrop(e); });
    dropZone.addEventListener("paste", (e) => this.handleImagePaste(e));
    // Make drop zone focusable for paste events
    dropZone.setAttribute("tabindex", "0");

    this.textareaEl = container.createEl("textarea", {
      attr: { placeholder: "Paste one or more URLs (one per line)..." },
    });

    this.instructionsEl = container.createEl("textarea", {
      attr: { placeholder: "Optional instructions for Claude..." },
      cls: "link-ingest-instructions",
    });

    this.selectEl = container.createEl("select");
    for (const [value, label] of [["auto", "Auto-classify"], ["research", "Research"], ["claude-setup", "Claude Setup"], ["insight", "Insight"]] as [string, string][]) {
      this.selectEl.createEl("option", { text: label, value });
    }

    const btn = container.createEl("button", { text: "Submit", cls: "mod-cta" });
    btn.addEventListener("click", () => this.handleSubmit());

    this.statusEl = container.createDiv({ cls: "link-ingest-status" });

    // Thinking indicator (hidden by default)
    this.thinkingEl = container.createDiv({ cls: "link-ingest-thinking" });
    this.thinkingEl.style.display = "none";

    // Stream output area
    this.streamEl = container.createDiv({ cls: "link-ingest-stream" });

    // Detect user scroll — lock auto-scroll when scrolled up
    this.streamEl.addEventListener("scroll", () => {
      const el = this.streamEl;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
      this.userScrolled = !atBottom;
    });

    this.startPolling();
  }

  async onClose(): Promise<void> {
    this.stopPolling();
    this.stopTyping();
  }

  // ---- Submit logic -------------------------------------------------------

  private async handleSubmit(): Promise<void> {
    const raw = this.textareaEl.value.trim();
    if (!raw) { new Notice("No URLs entered."); return; }

    const { valid, invalid } = validateUrls(raw);
    if (valid.length === 0) { new Notice("No valid URLs found."); return; }
    if (invalid.length > 0) new Notice(`${invalid.length} invalid line(s) skipped.`);

    const classification = this.selectEl.value;
    const vault = this.app.vault;
    const inboxPath = classification === "insight" ? INBOX_PATHS.insight
      : classification === "research" ? INBOX_PATHS.research
      : INBOX_PATHS.default;
    let inboxFile = vault.getAbstractFileByPath(inboxPath);
    let existingContent = "";

    if (!inboxFile) {
      const folder = vault.getAbstractFileByPath("+Inbox");
      if (!folder) await vault.createFolder("+Inbox");
      await vault.create(inboxPath, INBOX_FRONTMATTER);
      inboxFile = vault.getAbstractFileByPath(inboxPath);
    }

    if (inboxFile instanceof TFile) existingContent = await vault.read(inboxFile);

    const existingUrls = new Set<string>();
    for (const line of existingContent.split("\n")) {
      const url = extractUrl(line);
      if (url) existingUrls.add(url);
    }
    const suffix = classification === "auto" ? "" : ` ::${classification}`;
    const instructions = this.instructionsEl.value.trim();
    const ctxSuffix = instructions ? ` ::ctx: ${instructions.replace(/\n/g, " ")}` : "";
    const linesToAppend: string[] = [];
    let dupCount = 0;

    for (const entry of valid) {
      const url = extractUrl(entry);
      if (!url) continue;
      if (existingUrls.has(url)) { dupCount++; continue; }
      existingUrls.add(url);
      linesToAppend.push(`${url}${suffix}${ctxSuffix}`);
    }

    if (dupCount > 0) new Notice(`${dupCount} duplicate(s) skipped.`);
    if (linesToAppend.length === 0) { new Notice("All URLs are duplicates — nothing added."); return; }

    if (inboxFile instanceof TFile) {
      await vault.append(inboxFile, "\n" + linesToAppend.join("\n") + "\n");
    }

    const inboxName = classification === "insight" ? "Insight Inbox"
      : classification === "research" ? "Research Inbox"
      : "Link Inbox";
    new Notice(`${linesToAppend.length} URL(s) added to ${inboxName}.`);
    this.textareaEl.value = "";
    this.instructionsEl.value = "";
  }

  // ---- Screenshot handling --------------------------------------------------

  private async handleImageDrop(e: DragEvent): Promise<void> {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.type.startsWith("image/")) {
        await this.saveAndQueueImage(file);
      }
    }
  }

  private async handleImagePaste(e: ClipboardEvent): Promise<void> {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) await this.saveAndQueueImage(file);
      }
    }
  }

  private async saveAndQueueImage(file: File): Promise<void> {
    const vault = this.app.vault;
    const ext = file.type.split("/")[1] || "png";
    const timestamp = Date.now();
    const filename = `screenshot-${timestamp}.${ext}`;
    const assetDir = "assets/screenshots";
    const assetPath = `${assetDir}/${filename}`;

    // Ensure directory exists
    if (!vault.getAbstractFileByPath(assetDir)) {
      if (!vault.getAbstractFileByPath("assets")) await vault.createFolder("assets");
      await vault.createFolder(assetDir);
    }

    // Read file as ArrayBuffer and save to vault
    const buffer = await file.arrayBuffer();
    await vault.createBinary(assetPath, buffer);

    // Get the full filesystem path for the watcher
    const vaultRoot = (this.app.vault.adapter as any).getBasePath();
    const fullPath = `${vaultRoot}\\${assetPath.replace(/\//g, "\\")}`;

    // Route to inbox based on dropdown — default screenshots to insight
    const classification = this.selectEl.value;
    const hint = classification === "research" ? "research" : "insight";
    const inboxPath = hint === "research" ? INBOX_PATHS.research : INBOX_PATHS.insight;
    let inboxFile = vault.getAbstractFileByPath(inboxPath);
    if (!inboxFile) {
      const folder = vault.getAbstractFileByPath("+Inbox");
      if (!folder) await vault.createFolder("+Inbox");
      await vault.create(inboxPath, INBOX_FRONTMATTER);
      inboxFile = vault.getAbstractFileByPath(inboxPath);
    }

    const instructions = this.instructionsEl.value.trim();
    const ctxSuffix = instructions ? ` ::ctx: ${instructions.replace(/\n/g, " ")}` : "";
    const line = `file:${fullPath} ::${hint}${ctxSuffix}`;

    if (inboxFile instanceof TFile) {
      await vault.append(inboxFile, "\n" + line + "\n");
    }

    const label = hint === "research" ? "research" : "insight analysis";
    new Notice(`Screenshot queued for ${label}.`);
    this.instructionsEl.value = "";
  }

  // ---- Watcher indicator ---------------------------------------------------

  private startPolling(): void {
    this.refreshIndicator();
    this.pollInterval = window.setInterval(() => this.refreshIndicator(), 2000);
    this.registerInterval(this.pollInterval);
  }

  private stopPolling(): void {
    if (this.pollInterval !== null) {
      window.clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private refreshIndicator(): void {
    const alive = this.plugin.isWatcherAlive();

    this.indicatorEl.empty();
    const dot = this.indicatorEl.createSpan({ text: "\u25CF" });
    dot.addClass(alive ? "link-ingest-dot-on" : "link-ingest-dot-off");
    this.indicatorEl.createSpan({ text: alive ? " Watcher running" : " Watcher stopped", cls: "link-ingest-indicator-label" });

    this.statusEl.empty();
    const status = this.plugin.readStatus();
    if (!status) return;

    if (status.status === "processing" && status.current_url) {
      const queueText = status.queue_total && status.queue_total > 1
        ? `Processing ${status.queue_position}/${status.queue_total}`
        : "Processing";
      const stageText = status.current_stage ? ` \u2014 ${status.current_stage}` : "";

      const progressRow = this.statusEl.createDiv({ cls: "link-ingest-progress" });
      progressRow.createSpan({ cls: "link-ingest-spinner" });
      progressRow.createSpan({ text: `${queueText}${stageText}` });

      this.statusEl.createDiv({ text: status.current_url, cls: "link-ingest-current-url" });
    }

    const recent = (status.recent || []).slice(0, 5);
    for (const entry of recent) {
      const ok = entry.result === "success";
      const row = this.statusEl.createDiv({ cls: "link-ingest-recent" });
      row.createSpan({ text: ok ? "\u2713 " : "\u2717 ", cls: ok ? "link-ingest-dot-on" : "link-ingest-dot-off" });
      try {
        const hostname = new URL(entry.url).hostname;
        row.createSpan({ text: hostname, cls: "link-ingest-indicator-label" });
      } catch {
        row.createSpan({ text: entry.url, cls: "link-ingest-indicator-label" });
      }
    }

    this.refreshStream(status.status === "processing");
  }

  // ---- Stream display ------------------------------------------------------

  private refreshStream(isProcessing: boolean): void {
    if (!isProcessing) {
      this.stopTyping();
      this.setThinking(false);
      this.streamEl.style.display = this.streamEl.childElementCount > 0 ? "block" : "none";
      return;
    }

    try {
      const streamPath = this.plugin.streamPath;
      if (!streamPath || !fs.existsSync(streamPath)) return;
      const raw = fs.readFileSync(streamPath, "utf-8").trim();
      if (!raw) return;

      const lines = raw.split("\n");
      if (lines.length === this.lastLineCount) return;

      // New run — clear
      if (lines.length < this.lastLineCount) {
        this.streamEl.empty();
        this.pendingLines = [];
        this.currentTypingEl = null;
        this.currentTypingText = "";
        this.currentTypingPos = 0;
        this.lastToolGroupEl = null;
        this.consecutiveToolCount = 0;
      }

      const newLines: StreamLine[] = [];
      for (let i = this.lastLineCount; i < lines.length; i++) {
        try { newLines.push(JSON.parse(lines[i]) as StreamLine); } catch { /* skip */ }
      }
      this.lastLineCount = lines.length;

      if (newLines.length > 0) {
        this.pendingLines.push(...newLines);
        this.streamEl.style.display = "block";
        this.startTyping();
      }
    } catch { /* ignore */ }
  }

  private startTyping(): void {
    if (this.typeInterval !== null) return;
    this.typeInterval = window.setInterval(() => this.typeStep(), 30);
    this.registerInterval(this.typeInterval);
  }

  private stopTyping(): void {
    if (this.typeInterval !== null) {
      window.clearInterval(this.typeInterval);
      this.typeInterval = null;
    }
  }

  private typeStep(): void {
    // Continue typing current element
    if (this.currentTypingEl && this.currentTypingPos < this.currentTypingText.length) {
      const remaining = this.currentTypingText.length - this.currentTypingPos;
      const chunk = Math.min(remaining, Math.max(2, Math.ceil(remaining / 40)));
      this.currentTypingPos += chunk;
      this.currentTypingEl.textContent = this.currentTypingText.slice(0, this.currentTypingPos);
      this.autoScroll();
      return;
    }

    if (this.pendingLines.length === 0) {
      this.stopTyping();
      return;
    }

    const entry = this.pendingLines.shift()!;
    this.renderStreamEntry(entry);
  }

  private renderStreamEntry(entry: StreamLine): void {
    // Track thinking state
    if (entry.t === "think") {
      this.setThinking(true);
    } else if (entry.t === "text" || entry.t === "tool") {
      this.setThinking(false);
    }

    if (entry.t === "tool" || entry.t === "result") {
      // Group consecutive tools/results
      this.consecutiveToolCount++;

      if (this.consecutiveToolCount === 1) {
        // First tool — create new group
        this.lastToolGroupEl = this.streamEl.createDiv({ cls: "link-ingest-tool-group link-ingest-stream-enter" });
      }

      const container = this.lastToolGroupEl || this.streamEl;

      if (entry.t === "tool") {
        const row = container.createDiv({ cls: "link-ingest-tool-row" });
        const header = row.createDiv({ cls: "link-ingest-tool-header" });
        header.createSpan({ text: "\u2192 ", cls: "link-ingest-tool-arrow" });
        header.createSpan({ text: entry.name || "tool", cls: "link-ingest-tool-name" });

        const detail = entry.detail || "";
        if (detail) {
          const preview = detail.replace(/\n/g, " ").slice(0, 60);
          header.createSpan({ text: ` ${preview}${detail.length > 60 ? "\u2026" : ""}`, cls: "link-ingest-tool-preview" });

          if (detail.length > 60) {
            const expandEl = row.createDiv({ cls: "link-ingest-tool-detail" });
            expandEl.textContent = detail;
            header.addClass("link-ingest-tool-clickable");
            header.addEventListener("click", (e) => {
              e.stopPropagation();
              const isExpanded = row.hasClass("link-ingest-tool-expanded");
              row.toggleClass("link-ingest-tool-expanded", !isExpanded);
            });
          }
        }
      } else {
        // result
        const row = container.createDiv({ cls: "link-ingest-result-row" });
        row.createSpan({ text: "\u2713 ", cls: "link-ingest-dot-on" });
        row.createSpan({ text: (entry.v || "").slice(0, 120), cls: "link-ingest-result-text" });
      }

      // If group has 3+ items, make it collapsible
      if (this.consecutiveToolCount === 3 && this.lastToolGroupEl) {
        this.makeGroupCollapsible(this.lastToolGroupEl);
      }

      this.autoScroll();
      this.currentTypingEl = null;
      this.currentTypingText = "";
      this.currentTypingPos = 0;
    } else {
      // text or think — reset tool group tracking
      this.lastToolGroupEl = null;
      this.consecutiveToolCount = 0;

      if (entry.t === "think") {
        // Thinking lines go into the indicator, not the stream
        this.currentTypingEl = null;
        this.currentTypingText = "";
        this.currentTypingPos = 0;
      } else {
        const row = this.streamEl.createDiv({ cls: "link-ingest-text-line link-ingest-stream-enter" });
        this.currentTypingEl = row;
        this.currentTypingText = entry.v || "";
        this.currentTypingPos = 0;
        this.autoScroll();
      }
    }

    // Trim old children
    while (this.streamEl.childElementCount > 200) {
      this.streamEl.firstChild?.remove();
    }
  }

  private makeGroupCollapsible(group: HTMLElement): void {
    if (group.hasClass("link-ingest-tool-collapsible")) return;
    group.addClass("link-ingest-tool-collapsible");
    group.addClass("link-ingest-tool-collapsed");

    const toggle = group.createDiv({ cls: "link-ingest-tool-toggle" });
    const updateLabel = () => {
      const count = group.querySelectorAll(".link-ingest-tool-row, .link-ingest-result-row").length;
      const collapsed = group.hasClass("link-ingest-tool-collapsed");
      toggle.textContent = collapsed ? `\u25B6 ${count} tool calls` : `\u25BC ${count} tool calls`;
    };
    updateLabel();

    // Insert toggle at top of group
    group.insertBefore(toggle, group.firstChild);

    toggle.addEventListener("click", () => {
      group.toggleClass("link-ingest-tool-collapsed", !group.hasClass("link-ingest-tool-collapsed"));
      updateLabel();
    });
  }

  private setThinking(active: boolean): void {
    if (active === this.isThinking) return;
    this.isThinking = active;
    if (active) {
      this.thinkingEl.style.display = "flex";
      this.thinkingEl.empty();
      this.thinkingEl.createSpan({ cls: "link-ingest-thinking-dot" });
      this.thinkingEl.createSpan({ text: "Thinking\u2026", cls: "link-ingest-thinking-label" });
    } else {
      this.thinkingEl.style.display = "none";
    }
  }

  private autoScroll(): void {
    if (this.userScrolled) return;
    this.streamEl.scrollTo({
      top: this.streamEl.scrollHeight,
      behavior: "smooth",
    });
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

interface LinkIngestSettings {
  repoPath: string;
}

const DEFAULT_SETTINGS: LinkIngestSettings = {
  repoPath: "",
};

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export default class LinkIngestPlugin extends Plugin {
  settings: LinkIngestSettings = DEFAULT_SETTINGS;
  private watcherProcess: ChildProcess | null = null;

  private get vaultPath(): string {
    return (this.app.vault.adapter as any).basePath;
  }

  private get repoPath(): string {
    return this.settings.repoPath;
  }

  private get watcherScript(): string {
    return this.repoPath ? `${this.repoPath}\\watcher\\watcher.js` : "";
  }

  private get pidPath(): string {
    return this.repoPath ? `${this.repoPath}\\watcher\\watcher.pid` : "";
  }

  get statusPath(): string {
    return `${this.vaultPath}\\System\\link-ingest-status.json`;
  }

  get streamPath(): string {
    return `${this.vaultPath}\\System\\link-ingest-stream.jsonl`;
  }

  async onload(): Promise<void> {
    await this.loadSettings();

    if (!this.settings.repoPath) {
      console.warn("[link-ingest] repoPath not configured. Set it in data.json. Watcher will not start.");
    }

    this.registerView(VIEW_TYPE, (leaf) => new LinkIngestView(leaf, this));
    this.addRibbonIcon("link", "Open Link Ingest", () => this.activateView());
    this.addCommand({
      id: "open-link-ingest",
      name: "Open Link Ingest panel",
      callback: () => this.activateView(),
    });

    if (this.settings.repoPath) {
      this.startWatcher();
    }
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  onunload(): void {
    this.stopWatcher();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  readStatus(): StatusFile | null {
    try {
      if (!fs.existsSync(this.statusPath)) return null;
      const raw = fs.readFileSync(this.statusPath, "utf-8");
      return JSON.parse(raw) as StatusFile;
    } catch { return null; }
  }

  isWatcherAlive(): boolean {
    try {
      if (!this.pidPath || !fs.existsSync(this.pidPath)) return false;
      const pid = parseInt(fs.readFileSync(this.pidPath, "utf-8").trim(), 10);
      if (isNaN(pid)) return false;
      process.kill(pid, 0);
      return true;
    } catch { return false; }
  }

  private startWatcher(): void {
    try {
      this.watcherProcess = spawn("node", [this.watcherScript], {
        stdio: "ignore",
      });
      console.log(`[link-ingest] Watcher started (PID ${this.watcherProcess.pid})`);
    } catch (err) {
      console.error("[link-ingest] Failed to start watcher:", err);
    }
  }

  private stopWatcher(): void {
    // Kill via process reference
    if (this.watcherProcess?.pid) {
      try { process.kill(this.watcherProcess.pid); } catch { /* already exited */ }
      this.watcherProcess = null;
    }
    // Also kill via PID file as fallback
    try {
      if (this.pidPath && fs.existsSync(this.pidPath)) {
        const pid = parseInt(fs.readFileSync(this.pidPath, "utf-8").trim(), 10);
        if (!isNaN(pid)) {
          try { process.kill(pid); } catch { /* already exited */ }
        }
        fs.unlinkSync(this.pidPath);
      }
    } catch { /* best effort */ }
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
