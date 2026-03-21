# Obsidian Link Ingest - Design Document

## Overview

A three-component system that accepts links (via Obsidian sidebar or mobile inbox note), classifies them, and routes them through either the research-workflow pipeline or a Claude Code setup analysis workflow. Fully autonomous after link submission.

## Architecture

```
Obsidian sidebar plugin ──writes──> System/Link Inbox.md
Mobile paste            ──writes──> System/Link Inbox.md
                                         |
                  Node.js watcher (fs.watch, debounced)
                                         |
                               Detect new link(s)
                                         |
                          claude -p --model sonnet
                            "/ingest <url> ::hint"
                                         |
                          ┌──────────────┴──────────────┐
                     Research?                      Claude Setup?
                          |                              |
                   Start services              Read + evaluate against
                   (ollama, searxng)            full Claude Code ecosystem
                          |                     (Opus subagent)
                   Fetch URL directly                    |
                   (skip search stage)           Write analysis note to
                          |                     Infrastructure Notes/
                   Summarize, classify,          Claude Setup Analyses/
                   write notes, wikilink                 |
                   scan, thread discovery        Update Integration
                          |                     Opportunities.md
                          v                              v
                   Remove link from inbox    Remove link from inbox
                   Desktop notification      Desktop notification
```

## Components

### Component 1: Obsidian Sidebar Plugin (`obsidian-link-ingest`)

Minimal Obsidian community plugin providing a sidebar panel for link submission.

**UI Elements:**
- Text input field accepting single URL or multiple URLs (one per line)
- Classification dropdown: Auto / Research / Claude Setup
- Submit button
- Status area showing:
  - Current processing state (spinner + URL + classification)
  - Last 5 completed/failed results with checkmarks/X marks

**Behavior:**
- On submit: validates URLs, checks for duplicates against inbox note, appends to `System/Link Inbox.md` with classification hint suffix, clears input
- Auto-creates `System/Link Inbox.md` with frontmatter if it doesn't exist
- Watches `System/.link-ingest-status.json` (written by watcher) to update status area
- URL formats accepted: bare URLs and markdown links `[title](url)`

**Inbox note format:**
```markdown
---
purpose: link-ingest inbox
---
https://example.com/article
https://example.com/ai-tool ::claude-setup
https://example.com/research-topic ::research
[Title](https://example.com/with-title) ::auto
```

`::auto` is the default (omitted when not specified). `::research` and `::claude-setup` are manual overrides. Suffix is parsed and stripped by the watcher.

**Build & deployment:**
- Standard Obsidian plugin toolchain: TypeScript, esbuild
- Files: `manifest.json`, `package.json`, `tsconfig.json`, `esbuild.config.mjs`, `src/main.ts`
- Build script auto-copies output (`main.js`, `manifest.json`, `styles.css`) to vault's `.obsidian/plugins/obsidian-link-ingest/`

**Mobile workflow:** Open `System/Link Inbox.md` directly in Obsidian mobile, paste a URL on a new line. The watcher picks it up the same way.

### Component 2: Node.js File Watcher (`link-ingest-watcher`)

Lightweight background service. Single responsibility: detect new links, invoke Claude.

**Core behavior:**
- `fs.watch` on `System/Link Inbox.md` with 500ms debounce
- On change: reads file, parses new lines as URLs (bare or markdown format), extracts `::classification` hints
- Processes links sequentially (one at a time)
- For each link: spawns `claude -p --model sonnet "/ingest <url> <hint>"` from the `obsidian-link-ingest` repo directory (so project-level permissions apply)
- After Claude exits successfully: atomically removes the processed line from inbox note
- Writes processing status to `System/.link-ingest-status.json` for the Obsidian plugin to read
- Writes debug log to `System/.link-ingest-log.json`
- Sends Windows desktop toast notification on completion or failure

**Status file format (`System/.link-ingest-status.json`):**
```json
{
  "status": "processing",
  "current_url": "https://example.com/article",
  "started_at": "2026-03-20T14:30:00Z",
  "recent": [
    {
      "url": "https://example.com/done",
      "result": "completed",
      "classification": "research",
      "note": "Projects/...",
      "at": "2026-03-20T14:28:00Z"
    },
    {
      "url": "https://example.com/broken",
      "result": "failed",
      "error": "404",
      "at": "2026-03-20T14:25:00Z"
    }
  ]
}
```

**Service management for research path:**
- Before invoking Claude for a research-classified link, checks if Ollama and SearXNG are running
- Starts them if needed (`ollama serve`, `docker compose up -d` from research-workflow's docker directory)
- Leaves them running for subsequent links

**Resilience:**
- PID lockfile prevents duplicate instances
- File doesn't exist yet: no-op, waits for creation
- Empty file or frontmatter-only: no-op
- Malformed line (not a URL): skip, leave in file, log warning
- Claude CLI fails: leave link in inbox, log error, send failure notification, continue to next
- Multiple changes while processing: queues them, processes after current finishes
- On startup: processes all pending links in inbox (handles accumulated mobile submissions)

**Atomic file writes:** Read inbox note, remove only the processed line, write back. Prevents race conditions with Obsidian writing new links concurrently.

**Runs as:** Windows startup script launching `node watcher.js` on login.

**Dependencies:** `node-notifier` for desktop toasts. Everything else is Node built-ins.

### Component 3: Claude Code Plugin (`link-ingest`)

The brain. Receives a URL and classification hint, fetches content, classifies if needed, routes to the appropriate pipeline.

**Plugin structure:**
```
link-ingest/
  .claude-plugin/
    plugin.json
  skills/
    ingest/
      SKILL.md              # /ingest skill - Sonnet orchestrator
  agents/
    classifier.md           # Classification agent (Haiku)
  scripts/
    detect_services.py      # Check/start Ollama + SearXNG
```

**`/ingest` skill (Sonnet orchestrator):**

1. **Receive** - URL + optional classification hint from watcher
2. **Fetch** - download and clean the article content (reuse research-workflow's `fetch_and_clean.py`)
3. **Dedup check** - query research-workflow's SQLite vault index for existing notes with this source URL. If found: exit early, report "already processed"
4. **Classify** - if hint is `::auto`, dispatch classifier agent. If manual hint, skip classification.
5. **Route** to research or Claude Setup path

**Classifier agent (Haiku):**
- Input: article title, URL, first ~2000 tokens of content
- Output: `{ "classification": "research" | "claude-setup", "confidence": 0.0-1.0, "reasoning": "..." }`
- Classification criteria:
  - `claude-setup`: Claude Code, AI agents, MCP servers, LLM tooling, prompt engineering, Claude API, AI coding workflows
  - `research`: everything else
- Low confidence (<0.6) defaults to `research`

**Fetch failures:** If the URL returns 404, paywall, or timeout, the skill exits with an error message. The watcher removes the link from inbox and logs the failure.

#### Research Path

Reuses research-workflow agents and scripts directly. Skips search (Stage 3) since the URL is already known.

**Pipeline:**
1. Update vault index (Stage 0 equivalent)
2. Fetch URL content via `fetch_and_clean.py`
3. Download media via `fetch_media.py`
4. Summarize via `summarize.py` (Ollama if available, Haiku fallback)
5. Classify into vault structure via classify-agent (Haiku)
6. Write notes to vault (Sonnet orchestrator)
7. Wikilink scan via wikilink-scanner agent (Haiku)
8. Thread discovery via thread-discoverer agent (Haiku) - results written into the note as a "Suggested Threads" section, no interactive approval prompt, threads are not auto-queued

**Auto-approve mechanism:** The research-workflow's Stage 2 (plan approval) and Stage 9 (thread queue approval) are bypassed. Stage 2 is skipped entirely (no plan needed for a single URL). Stage 9 runs discovery but writes results to the note instead of prompting.

This requires a small modification to the research-workflow plugin: an `--auto` flag or detection of non-interactive mode that skips the two approval gates. The flag only activates in autonomous contexts, not during normal interactive `/research` use.

#### Claude Setup Path

Fetches and analyzes the article against the user's full Claude Code ecosystem.

**Pipeline:**
1. Fetch and read article content (already done in step 2 above)
2. Read the full Claude Code ecosystem snapshot:
   - Installed plugins list with descriptions
   - All skill names and descriptions
   - All agent definitions
   - Global and project CLAUDE.md files
   - Global and project settings.json (permissions, hooks)
   - Memory index (MEMORY.md)
   - Hook configurations across all plugins
3. Dispatch Opus subagent for analysis:
   - What does the article cover?
   - What overlaps with existing setup?
   - What's worth integrating and why?
   - What doesn't apply and why?
4. Write analysis note to `Infrastructure Notes/Claude Setup Analyses/Analysis - {Article Title}.md`
5. If actionable items found: append checkbox entries to `System/Integration Opportunities.md`

**Note: if ecosystem snapshot size becomes a context issue, compress into a summary document rather than reading every file. Flagged for monitoring.**

**Analysis note template (`Infrastructure Notes/Claude Setup Analyses/Analysis - {Article Title}.md`):**
```markdown
---
title: "Analysis - {Article Title}"
source: "{URL}"
classification: claude-setup
analyzed: {YYYY-MM-DD}
tags: [claude-setup, analysis]
---

## Summary
{What the article covers}

## Relevant to Current Setup
{What overlaps with existing plugins/skills/config}

## Integration Opportunities
{Specific things worth adopting, with rationale}

## Not Applicable
{What doesn't apply and why - prevents re-evaluation}

## Suggested Threads
{Related topics worth exploring, if any}
```

**Integration Opportunities entry (`System/Integration Opportunities.md`):**
```markdown
- [ ] **{Action item}** - {brief rationale}. See [[Analysis - {Article Title}]]
```

## Permissions & Hang Prevention

The watcher invokes `claude -p --model sonnet` from the `obsidian-link-ingest` repo directory. A project-level `.claude/settings.json` pre-approves all tools the ingest skill needs.

**Required permissions:**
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
      "Bash(ollama:*)",
      "Bash(curl:*)",
      "Bash(node:*)",
      "Bash(ls:*)",
      "Bash(cat:*)",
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

**Hang prevention checklist:**
- All tool permissions pre-approved in project settings
- Research-workflow Stage 2 (plan approval): skipped for single-URL ingest
- Research-workflow Stage 9 (thread approval): runs discovery, writes to note, skips prompt
- `claude -p` mode: exits on completion, no interactive session to manage
- Plugin hooks (e.g. cortex PreToolUse): have timeouts configured, won't block indefinitely
- No `AskUserQuestion` calls in any ingest code path
- Model explicitly set via `--model sonnet` flag

## Repo Structure (Monorepo)

```
obsidian-link-ingest/
  .claude/
    settings.json                    # Project permissions for autonomous operation
  docs/
    plans/
      2026-03-20-link-ingest-design.md
  obsidian-plugin/                   # Component 1: Obsidian sidebar plugin
    manifest.json
    package.json
    tsconfig.json
    esbuild.config.mjs
    src/
      main.ts                        # Plugin + ItemView + status watcher
    styles.css
  watcher/                           # Component 2: Node.js file watcher
    package.json
    watcher.js                       # fs.watch + claude invocation + notifications
  plugin/                            # Component 3: Claude Code plugin
    .claude-plugin/
      plugin.json
    skills/
      ingest/
        SKILL.md
    agents/
      classifier.md
    scripts/
      detect_services.py
  MANIFEST.md
```

## External Dependencies

**Research-workflow plugin (owned, at `C:\Users\tim\OneDrive\Documents\Projects\research-workflow`):**
- Agents: classify-agent, wikilink-scanner, thread-discoverer
- Scripts: fetch_and_clean.py, fetch_media.py, summarize.py, vault_index.py, detect_tier.py, config_manager.py, state.py
- Modification needed: auto-approve flag for Stage 2 and Stage 9 to support non-interactive invocation

**Infrastructure services:**
- Ollama (local LLM for summarization)
- SearXNG via Docker (private search)
- Both auto-started by the watcher when needed for research path

**Obsidian vault (`C:\Users\tim\OneDrive\Documents\Tim's Vault`):**
- `System/Link Inbox.md` - input
- `System/.link-ingest-status.json` - watcher status
- `System/.link-ingest-log.json` - debug log
- `System/Integration Opportunities.md` - Claude Setup action items
- `Infrastructure Notes/Claude Setup Analyses/` - analysis notes
- `.research-workflow/vault_index.db` - SQLite FTS5 index for dedup
