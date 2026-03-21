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
    start-watcher.cmd                # Windows startup script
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
