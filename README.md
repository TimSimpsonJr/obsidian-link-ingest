# Obsidian Link Ingest

Drop a URL into an Obsidian sidebar, walk away, and come back to structured notes in your vault. A file watcher picks up new links, hands them to Claude Code with a classification skill, and writes the results as properly tagged, wikilinked vault notes.

It handles 3 content types. Research articles get fetched, summarized via Ollama, and filed into your vault's folder taxonomy with proper tags. Claude/AI setup guides get a deeper Opus pass that pulls out actionable config changes. Screenshots go through OCR and insight extraction.

## Architecture

```
Obsidian sidebar        writes URL to        +Inbox/Link Inbox.md
        |                                           |
        v                                           v
  watcher.js (Node)     detects change,      spawns claude -p /ingest
        |                                           |
        v                                           v
  /ingest skill         classifies URL,      routes to pipeline
        |                                           |
        v                                           v
  research-workflow     fetches, summarizes,  writes vault notes
```

The Obsidian plugin provides the UI: URL input, progress display, and live streaming of Claude's output. Under the hood, a standalone Node.js watcher monitors the inbox files and spawns Claude Code whenever something new appears. The `/ingest` skill inside Claude Code does the actual fetching, classification, and note writing.

## Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [Obsidian](https://obsidian.md/)
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI installed and authenticated
- [research-workflow](https://github.com/TimSimpsonJr/research-workflow) plugin (for the research pipeline)

## Setup

1. Clone the repo:

```bash
git clone https://github.com/TimSimpsonJr/obsidian-link-ingest.git
cd obsidian-link-ingest
```

2. Create your config:

```bash
cp .env.example .env
```

Edit `.env` and fill in your vault path (required) and any optional paths. See `.env.example` for all available variables.

3. Install watcher dependencies:

```bash
cd watcher
npm install
```

4. Build and deploy the Obsidian plugin:

```bash
cd obsidian-plugin
npm install
VAULT_PATH="/path/to/your/vault" npm run deploy
```

Or build manually and symlink/copy `main.js`, `manifest.json`, and `styles.css` into your vault's `.obsidian/plugins/obsidian-link-ingest/` directory.

5. Configure the plugin's repo path. Create (or edit) the file at:

```
<your-vault>/.obsidian/plugins/obsidian-link-ingest/data.json
```

```json
{
  "repoPath": "C:\\path\\to\\obsidian-link-ingest"
}
```

6. Restart Obsidian and enable the "Link Ingest" plugin.

## How it works

The plugin auto-starts the watcher when Obsidian loads. Paste URLs into the sidebar, pick a classification hint (auto, research, claude-setup, or insight), and submit. The watcher detects the new lines in your inbox file, spins up Claude Code with the `/ingest` skill, and streams progress back to the sidebar in real-time.

Each URL goes through: fetch, dedup check, classification, summarization, vault note creation, and wikilink scanning. Research links also get routed through Ollama and SearXNG if you have them running (the pipeline works without them, but summarization quality drops).

## License

[MIT](LICENSE)
