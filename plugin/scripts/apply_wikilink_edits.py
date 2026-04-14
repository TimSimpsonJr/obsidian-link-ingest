#!/usr/bin/env python
"""
apply_wikilink_edits.py — Deterministic applier for wikilink-scanner edits.

The wikilink-scanner agent returns a JSON object describing find/replace edits
to apply across vault notes. Historically the ingest skill applied each edit
via a Sonnet Edit tool call, which pulled the target file contents into the
main conversation context. Applying several edits in rapid succession
reliably blew out the 30,000 input tokens / minute rate limit at the end of
the pipeline.

This script does the same work without an LLM: read the JSON, apply each
first-occurrence replacement (with optional context disambiguation), write a
summary to stdout.

Usage:
    python apply_wikilink_edits.py --vault <vault_root> --edits <edits.json>

Input JSON (same shape the wikilink-scanner agent emits):
    {
      "edits": [
        {
          "file": "Relative/Path.md",
          "find": "text to locate",
          "replace": "new text",
          "context": "~20 chars of surrounding text",
          "direction": "new_to_existing" | "existing_to_new"
        },
        ...
      ],
      "stats": {...}   # ignored
    }

Output JSON (stdout):
    {
      "applied": [{"file": ..., "direction": ..., "message": ...}, ...],
      "failed":  [{"file": ..., "direction": ..., "message": ...}, ...],
      "stats":   {"applied": N, "failed": M, "total": N+M}
    }
"""

import argparse
import json
import sys
from pathlib import Path


CONTEXT_WINDOW = 120  # chars on each side of a match when disambiguating


def apply_edit(vault_root: Path, edit: dict) -> tuple[bool, str]:
    rel_path = (edit.get("file") or "").strip()
    find_text = edit.get("find") or ""
    replace_text = edit.get("replace") or ""
    context = (edit.get("context") or "").strip()

    if not rel_path:
        return False, "missing 'file' field"
    if not find_text:
        return False, "missing 'find' field"
    if find_text == replace_text:
        return False, "find and replace are identical (no-op)"

    target = vault_root / rel_path
    if not target.exists():
        return False, f"file not found: {rel_path}"

    try:
        text = target.read_text(encoding="utf-8")
    except Exception as exc:
        return False, f"read failed: {exc}"

    occurrences = text.count(find_text)
    if occurrences == 0:
        return False, "find text not present in file"

    # Already applied? If the replacement is already in the file, treat as a
    # no-op success so partial reruns are idempotent.
    if replace_text and replace_text in text:
        return True, "already applied (replacement already present)"

    if occurrences == 1 or not context:
        new_text = text.replace(find_text, replace_text, 1)
        try:
            target.write_text(new_text, encoding="utf-8")
        except Exception as exc:
            return False, f"write failed: {exc}"
        return True, "applied"

    # Multiple occurrences: pick the one whose surrounding window contains the
    # disambiguating context.
    search_from = 0
    while search_from < len(text):
        match_idx = text.find(find_text, search_from)
        if match_idx == -1:
            return False, "could not disambiguate with context"
        window_start = max(0, match_idx - CONTEXT_WINDOW)
        window_end = min(len(text), match_idx + len(find_text) + CONTEXT_WINDOW)
        if context in text[window_start:window_end]:
            new_text = text[:match_idx] + replace_text + text[match_idx + len(find_text):]
            try:
                target.write_text(new_text, encoding="utf-8")
            except Exception as exc:
                return False, f"write failed: {exc}"
            return True, "applied (context-disambiguated)"
        search_from = match_idx + 1

    return False, "context did not match any occurrence"


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply wikilink edits deterministically.")
    parser.add_argument("--vault", required=True, help="Absolute path to the vault root")
    parser.add_argument("--edits", required=True, help="Path to the edits JSON file")
    args = parser.parse_args()

    sys.stdout.reconfigure(encoding="utf-8")

    vault_root = Path(args.vault)
    if not vault_root.is_dir():
        print(json.dumps({"error": f"vault root does not exist: {vault_root}"}))
        sys.exit(1)

    edits_path = Path(args.edits)
    try:
        payload = json.loads(edits_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        print(json.dumps({"error": f"edits file not found: {edits_path}"}))
        sys.exit(1)
    except json.JSONDecodeError as exc:
        print(json.dumps({"error": f"edits file is not valid JSON: {exc}"}))
        sys.exit(1)

    edits = payload.get("edits") or []
    applied: list[dict] = []
    failed: list[dict] = []

    for edit in edits:
        ok, message = apply_edit(vault_root, edit)
        entry = {
            "file": edit.get("file", ""),
            "direction": edit.get("direction", ""),
            "message": message,
        }
        (applied if ok else failed).append(entry)

    print(json.dumps({
        "applied": applied,
        "failed": failed,
        "stats": {
            "applied": len(applied),
            "failed": len(failed),
            "total": len(applied) + len(failed),
        },
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
