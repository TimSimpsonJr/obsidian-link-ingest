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
