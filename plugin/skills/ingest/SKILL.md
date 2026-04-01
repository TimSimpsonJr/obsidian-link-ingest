---
name: ingest
description: Autonomous link ingestion pipeline. Fetches a URL, classifies it as research or Claude/AI setup content, and routes through the appropriate processing pipeline. Designed to run non-interactively via `claude -p`.
model: sonnet
---

# Link Ingest Skill

You are an autonomous link ingestion orchestrator. You receive a URL and an optional classification hint, fetch the content, classify it, and route it through the correct pipeline. You run non-interactively — NEVER use AskUserQuestion or prompt for user input.

## Vault Conventions

Before writing any notes, read `VAULT/CLAUDE.md` and follow its conventions throughout all writing stages. This includes wikilink style, stub handling, source attribution, redundancy checks, and tag format.

## Progress Reporting

At the start of each stage, output a progress marker on its own line:
```
[STAGE:<stage_id>] <description>
```

The watcher parses these in real-time to show progress in the Obsidian sidebar. Use the exact stage IDs listed below.

## Input Format

You receive arguments in this format:
```
/ingest <url> ::<hint>

Additional instructions: <optional user instructions>
```

Where `<hint>` is one of: `auto`, `research`, `claude-setup`, `insight`.

Parse the URL and hint from the input. If no hint is provided, default to `auto`.

If "Additional instructions:" is present, incorporate those instructions into your processing. For research, weave them into the summary and analysis focus. For claude-setup, factor them into the Opus evaluation. These are user-provided guidance about what to focus on or how to approach the content.

## Constants

```
VAULT = C:\Users\tim\OneDrive\Documents\Tim's Vault
SCRIPTS = C:\Users\tim\.claude\plugins\marketplaces\fieldwork-plugins\research-workflow\scripts
PYTHON = C:\Users\tim\AppData\Local\Programs\Python\Python312\python.exe
PLUGIN_SCRIPTS = <this plugin's scripts directory>
```

To find `PLUGIN_SCRIPTS`, look for the `detect_services.py` file relative to this skill file: `../../scripts/detect_services.py`.

## Input Types

The URL field can be either:
- **Web URL** (`https://...`) — Fetch and process the web page
- **Local file** (`file:C:\path\to\image.png`) — Read the local file directly (used for screenshots)

If the input starts with `file:`, strip the prefix and treat the remainder as a local file path. Use the Read tool to view the image. Skip Stage 0 (Fetch Content) and Stage 1 (Dedup) — go directly to classification or the appropriate path. The file content IS the article content for analysis purposes.

## Pipeline

### Stage 0: Fetch Content

Output: `[STAGE:fetching] Fetching URL`

**Skip this stage if input is a `file:` path.** Use the Read tool to view the file instead.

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

Output: `[STAGE:dedup] Checking for duplicates`

**Skip this stage if input is a `file:` path** — screenshots are always unique.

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

Output: `[STAGE:classifying] Classifying content`

If hint is `research`, `claude-setup`, or `insight`, use it directly. Skip this stage.

If hint is `auto`:
- Dispatch the `classifier` agent (from this plugin) with:
  - `url`: the URL
  - `title`: from Stage 0
  - `content`: first ~2000 tokens from Stage 0
- Parse the JSON response
- If confidence < 0.6, use `research`
- Set `classification` to the result

### Stage 3: Route

Based on `classification`, follow the **Research Path**, **Claude Setup Path**, or **Insight Path** below.

---

## Research Path

**If input is a `file:` path (screenshot):** The goal is to fact-check and research the content shown in the screenshot. Use the Read tool to view the image, then:
1. Extract all claims, statements, data points, and assertions visible in the screenshot
2. Treat each claim as a research target — the summary (R3) should focus on verifying or contextualizing these claims
3. The note title should be "Fact Check — {brief description of screenshot content}"
4. Include the screenshot in the note with `![[screenshot filename]]` at the top
5. Skip R2 (Fetch Media) since there's no web content to extract media from

### R1: Detect Services

Output: `[STAGE:services] Detecting services`

Run the service detection script:

```bash
"PYTHON" "PLUGIN_SCRIPTS/detect_services.py"
```

Parse the JSON output. Log the tier. If tier is `base`, note that summarization will use Haiku instead of Ollama.

### R2: Fetch Media

Output: `[STAGE:media] Fetching media`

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

Output: `[STAGE:summarizing] Summarizing article`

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

Output: `[STAGE:vault-classify] Classifying into vault`

Dispatch the `classify-agent` (from research-workflow plugin) with:
- The article summary from R3
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

The classify-agent will:
- Query the vault index for context
- Determine the vault folder, tags, wikilinks, and write model
- Return a JSON classification plan

### R5: Write Notes

Output: `[STAGE:writing] Writing notes`

Using the classification plan from R4, write the research note to the vault:
- Use the recommended folder from the classify-agent
- Include YAML frontmatter: title, source URL, tags, created date
- Write the full article analysis (not just the summary)
- Include source attribution
- Add wikilinks identified by the classify-agent

**Add a "Suggested Threads" section at the end of the note** with results from R7 (run R7 first, then include results in the note).

### R6: Wikilink Scan

Output: `[STAGE:wikilinks] Scanning wikilinks`

Dispatch the `wikilink-scanner` agent (from research-workflow plugin) with:
- The path to the newly written note
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

Apply the returned edit operations to insert wikilinks in both the new note and existing notes.

### R7: Thread Discovery

Output: `[STAGE:threads] Discovering threads`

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

Output: `[STAGE:ecosystem] Reading ecosystem`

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

Output: `[STAGE:analyzing] Analyzing with Opus`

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

Output: `[STAGE:writing] Writing analysis`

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

Output: `[STAGE:opportunities] Updating opportunities`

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

## Insight Path

The Insight path acts as a web clipper with deep analysis. It captures the full article content alongside a summary, key insights, and critical analysis. It skips service detection, thread discovery, and the full research-workflow overhead.

### I0.5: Fetch Media

Output: `[STAGE:media] Fetching media`

**If input is a `file:` path:** The image is already saved locally. Skip this stage — the image path is already in the vault's `assets/screenshots/` folder.

**If input is a URL:** Download embedded images and PDFs from the article content using the same approach as the Research Path (R2). Save media to `VAULT/assets/` and rewrite image references in the content to point to the local copies.

### I1: Deep Analysis

Output: `[STAGE:deep-analysis] Deep analysis`

Dispatch an **Opus** subagent with the full article content from Stage 0. The agent should produce:

1. **Summary** — A thorough 500-800 word summary of the content
2. **Key Insights** — The most important takeaways, framed as actionable or notable points
3. **Analysis** — Critical evaluation: what's convincing, what's missing, what questions does this raise
4. **Connections** — How this relates to broader themes or existing knowledge

If "Additional instructions:" were provided, the agent should weight its analysis toward those instructions.

### I2: Extract Key Insights

Output: `[STAGE:key-insights] Extracting insights`

From the Opus analysis, extract 3-7 concise key insights as bullet points. Each should be a standalone statement that captures something worth remembering.

### I3: Classify into Vault

Output: `[STAGE:vault-classify] Classifying into vault`

Dispatch the `classify-agent` (from research-workflow plugin) with:
- The article summary from I1
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

### I4: Write Insight Note

Output: `[STAGE:writing-insight] Writing insight note`

Write the insight note to the vault using the classification from I3:

**For web URLs:**

```markdown
---
title: "{Article Title}"
source: "{URL}"
classification: insight
clipped: {YYYY-MM-DD}
tags: [insight, {tags from classify-agent}]
---

## Summary
{From Opus analysis}

## Key Insights
{Bullet points from I2}

## Analysis
{From Opus analysis}

## Connections
{From Opus analysis}

---

## Clipped Content

{Full article content from Stage 0, cleaned and formatted as markdown. Preserve headings, lists, code blocks, and images (with local asset paths from I0.5). Strip navigation, ads, and boilerplate.}

## Sources
- {URL}
```

**For screenshots (`file:` inputs):**

```markdown
---
title: "Screenshot — {brief description from analysis}"
source: screenshot
classification: insight
clipped: {YYYY-MM-DD}
tags: [insight, screenshot, {tags from classify-agent}]
---

![[{screenshot filename}]]

## Summary
{From Opus analysis — describe what's shown in the screenshot}

## Key Insights
{Bullet points from I2}

## Analysis
{From Opus analysis}

## Connections
{From Opus analysis}
```

Follow vault CLAUDE.md conventions for wikilinks, tags, and structure.

### I5: Wikilink Scan

Output: `[STAGE:wikilinks] Scanning wikilinks`

Dispatch the `wikilink-scanner` agent (from research-workflow plugin) with:
- The path to the newly written note
- The vault path: `VAULT`
- The scripts path: `SCRIPTS`

Apply the returned edit operations.

### I6: Output

```
INGEST_COMPLETE: insight | <note path relative to vault>
```

---

## Error Handling

- If any stage fails, output `INGEST_ERROR: <stage> failed for <url>: <details>`
- Do NOT retry failed stages
- Do NOT prompt the user for input under any circumstances
- If a dispatched agent fails, log the error and continue to the next stage if possible
