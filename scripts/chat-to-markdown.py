#!/usr/bin/env python3
"""Turn a Claude Code session export into one readable Markdown file.

    python3 scripts/chat-to-markdown.py path/to/transcript.jsonl ai-chats/claude-code-session.md

Claude Code saves a session as one JSON record per line. This script walks the
records in order and writes them out as they are: it does not summarise or
reword anything.

  - Every message typed by the person: in full.
  - Every reply from Claude: in full.
  - Every tool call Claude made (files written, commands run, pages opened):
    the call in full, and its output up to OUTPUT_LIMIT characters.

Left out, and marked where it happens:
  - anything read from or written to private files outside this project (see
    PRIVATE_MARKERS): the call is listed, its contents and output are not;
  - context the app adds by itself around a message (account details, reminders);
  - images (screenshots are named, not embedded).
"""

import json
import sys
from pathlib import Path

OUTPUT_LIMIT = 3000
# A tool call that touches one of these is listed, but what it read or wrote is not
# copied into the export: they are personal notes that have nothing to do with this project.
PRIVATE_MARKERS = ("/.claude/projects/", "/memory/", "internship-tracker.md", "private-data scan", "personal-data scan")
PRIVATE_NOTE = "[A private notes file outside this project. Its contents are left out of this export.]"
FENCE = "````"


def text_of(content):
    """The plain text of a message or tool result, and how many images it held."""
    if isinstance(content, str):
        return content, 0
    parts, images = [], 0
    for block in content or []:
        if isinstance(block, str):
            parts.append(block)
        elif block.get("type") == "text":
            parts.append(block.get("text", ""))
        elif block.get("type") == "image":
            images += 1
        elif block.get("type") == "document":
            parts.append("[document attached]")
    return "\n".join(parts), images


def strip_reminders(text):
    """Drop <system-reminder> blocks: the app writes those, not the person."""
    out, rest = [], text
    while True:
        start = rest.find("<system-reminder")
        if start < 0:
            out.append(rest)
            break
        out.append(rest[:start])
        end = rest.find("</system-reminder>", start)
        if end < 0:
            break
        close = rest.find(">", end + len("</system-reminder"))
        rest = rest[close + 1 :] if close >= 0 else ""
    return "".join(out).strip()


def fenced(text, language=""):
    return f"{FENCE}{language}\n{text.rstrip()}\n{FENCE}\n"


def quote(text):
    return "\n".join(f"> {line}" if line else ">" for line in text.splitlines()) + "\n"


def describe_call(name, args):
    """One tool call, written out in full."""
    lines = [f"**Tool call: `{name}`**\n"]
    if name == "Bash" and "command" in args:
        if args.get("description"):
            lines.append(f"{args['description']}\n")
        if is_private({"input": args}):
            lines.append(PRIVATE_NOTE + "\n")
        else:
            lines.append(fenced(args["command"], "bash"))
    elif name in ("Write", "Edit") and "file_path" in args:
        lines.append(f"File: `{args['file_path']}`\n")
        if is_private({"input": args}):
            lines.append(PRIVATE_NOTE + "\n")
            return "\n".join(lines)
        for key in ("content", "old_string", "new_string"):
            if key in args:
                lines.append(f"{key}:\n")
                lines.append(fenced(str(args[key])))
    else:
        lines.append(fenced(json.dumps(args, indent=2, ensure_ascii=False), "json"))
    return "\n".join(lines)


def is_private(call):
    if not call:
        return False
    target = json.dumps(call.get("input", {}))
    return any(marker in target for marker in PRIVATE_MARKERS)


def convert(source):
    out = []
    calls = {}  # tool call id -> the call, so each output can be matched to it
    last_speaker = None
    counts = {"you": 0, "claude": 0, "tools": 0}

    def speaker(name):
        nonlocal last_speaker
        if last_speaker != name:
            out.append(f"\n---\n\n## {name}\n")
            last_speaker = name

    for line in source.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        kind = record.get("type")
        stamp = (record.get("timestamp") or "")[:16].replace("T", " ")

        # A message typed while Claude was still working is stored as an attachment.
        if kind == "attachment" and not record.get("isSidechain"):
            attachment = record.get("attachment") or {}
            typed = attachment.get("prompt")
            if attachment.get("type") == "queued_command" and isinstance(typed, str) and not typed.lstrip().startswith("<"):
                speaker(f"You ({stamp} UTC, sent while Claude was working)")
                out.append(quote(typed))
                counts["you"] += 1
                last_speaker = None
            continue

        if kind not in ("user", "assistant") or record.get("isSidechain"):
            continue
        content = (record.get("message") or {}).get("content")

        if kind == "assistant":
            for block in content or []:
                if block.get("type") == "text" and block.get("text", "").strip():
                    speaker("Claude")
                    out.append(block["text"].strip() + "\n")
                    counts["claude"] += 1
                elif block.get("type") == "tool_use":
                    speaker("Claude")
                    calls[block.get("id")] = block
                    out.append(describe_call(block.get("name", "tool"), block.get("input") or {}))
                    counts["tools"] += 1
            continue

        # A "user" record is either something the person typed or a tool's output.
        results = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_result"] if isinstance(content, list) else []
        if results:
            for block in results:
                call = calls.get(block.get("tool_use_id"))
                name = (call or {}).get("name", "tool")
                if is_private(call):
                    body, note = PRIVATE_NOTE, ""
                else:
                    body, images = text_of(block.get("content"))
                    body = strip_reminders(body)
                    note = f" ({images} screenshot{'s' if images != 1 else ''} not embedded)" if images else ""
                    if len(body) > OUTPUT_LIMIT:
                        body = body[:OUTPUT_LIMIT] + f"\n[… {len(body) - OUTPUT_LIMIT:,} more characters of output not shown]"
                out.append(f"<details><summary>Output of <code>{name}</code>{note}</summary>\n\n{fenced(body or '(no text output)')}\n</details>\n")
            continue

        body, _ = text_of(content)
        body = strip_reminders(body)
        if not body:
            continue
        if record.get("isMeta"):
            first = body.splitlines()[0][:120]
            speaker("Claude")
            out.append(f"*[Instructions loaded by the app, not typed by the person: {first}…]*\n")
            continue
        origin = (record.get("origin") or {}).get("kind", "human")
        if origin != "human":
            # The app tells Claude when a background command finishes. Nobody typed this.
            speaker("Claude")
            out.append(f"*[Notice from the app, not typed by the person: {origin}]*\n")
            continue
        speaker(f"You ({stamp} UTC)" if stamp else "You")
        out.append(quote(body))
        counts["you"] += 1
        last_speaker = None  # every typed message gets its own heading

    return "\n".join(out), counts


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    body, counts = convert(source)
    header = (
        "# Claude Code session: building the company search\n\n"
        "This is the whole conversation in which this project was built, exported from Claude Code's own session file "
        "by [`scripts/chat-to-markdown.py`](../scripts/chat-to-markdown.py). Nothing is summarised or reworded.\n\n"
        f"- Messages typed by me: **{counts['you']}**, each under a `You` heading, in full.\n"
        f"- Replies from Claude: **{counts['claude']}**, in full.\n"
        f"- Tool calls Claude made (files written, commands run, pages checked): **{counts['tools']}**, each in full, "
        f"with up to {OUTPUT_LIMIT:,} characters of its output folded underneath.\n\n"
        "Left out, and marked where it happens: what was read from or written to my private notes files outside "
        "this project, context the app adds around messages by itself (account details, reminders), and screenshots.\n"
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(header + body + "\n", encoding="utf-8")
    print(f"Wrote {target} ({target.stat().st_size:,} bytes): {counts}")


if __name__ == "__main__":
    main()
