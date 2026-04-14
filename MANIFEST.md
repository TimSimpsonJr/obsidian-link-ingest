# Obsidian Link Ingest

## Stack
- TypeScript + Obsidian API (sidebar plugin)
- Node.js + dotenv (file watcher service)
- Claude Code plugin SDK (skills, agents)
- Python (reuses research-workflow scripts)

## Structure
```
obsidian-link-ingest/
  .env.example                        # Configuration template (paths, optional services)
  .gitignore                          # Excludes .env, .claude/settings.json, build artifacts
  LICENSE                             # MIT
  README.md                           # Setup guide and architecture overview
  docs/plans/                         # Design and implementation docs
  obsidian-plugin/                    # Obsidian sidebar plugin (Component 1)
    src/main.ts                       # ItemView sidebar, URL input, status display
    manifest.json                     # Obsidian plugin manifest
    esbuild.config.mjs                # Build config, outputs main.js
    styles.css                        # Sidebar panel styles
  watcher/                            # Node.js file watcher (Component 2)
    watcher.js                        # fs.watch, claude -p dispatch, notifications
    start-watcher.cmd                 # Windows startup script
  plugin/                             # Claude Code plugin (Component 3)
    .claude-plugin/plugin.json        # Plugin metadata
    skills/ingest/SKILL.md            # /ingest orchestrator skill (Sonnet)
    agents/classifier.md              # Research vs claude-setup classifier (Haiku)
    scripts/detect_services.py        # Ollama + SearXNG availability check
    scripts/apply_wikilink_edits.py   # Deterministic applier for wikilink-scanner edit JSON
```

## Key Relationships
- `watcher/watcher.js` loads config from `.env` via dotenv, spawns `claude -p` which loads `plugin/skills/ingest/SKILL.md`
- `obsidian-plugin/src/main.ts` derives vault path from Obsidian API, reads repo path from plugin `data.json` settings
- `obsidian-plugin/src/main.ts` writes to `+Inbox/Link Inbox.md`, reads `System/link-ingest-status.json` and `System/link-ingest-stream.jsonl`
- `watcher/watcher.js` reads `+Inbox/*.md` inbox files, writes `System/link-ingest-status.json` and `System/link-ingest-stream.jsonl`
- `plugin/skills/ingest/SKILL.md` calls research-workflow agents and scripts from the external research-workflow plugin
- `plugin/agents/classifier.md` is dispatched by the ingest skill for auto-classification
- `plugin/scripts/detect_services.py` is called by the ingest skill before the research path
- `plugin/scripts/apply_wikilink_edits.py` runs after the wikilink-scanner agent to apply edits without LLM-driven Edit tool calls (bypasses the 30k input tokens/minute rate limit that previously crashed the wikilinks stage)
