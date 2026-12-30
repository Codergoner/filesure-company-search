#!/usr/bin/env python3
"""Turn a Codex session file into one readable Markdown file.

    python3 scripts/codex-to-markdown.py --title="..." --about="..." rollout.jsonl ai-chats/codex-session.md [private file ...]

Codex (the ChatGPT desktop app's coding agent) saves a conversation as one JSON
record per line under ~/.codex/sessions/. This script walks the records in order
and writes them out as they are: it does not summarise or reword anything.

  - Every message typed by the person: in full.
  - Every reply from Codex: in full.
  - Every tool call Codex made (commands run, files written, pages opened):
    the call in full, and its output up to OUTPUT_LIMIT characters.

Left out, with a note in its place where it stood in the conversation:
  - the output of the tool calls listed in WITHHELD, which shows things that
    are not about this project (the call itself is kept);
  - context the app adds by itself (its own instructions, the folder and
    permission settings sent with a message);
  - Codex's private reasoning, which the file holds only in encrypted form;
  - images (screenshots are counted, not embedded).

Name private files on the command line to check the result: if a phone number,
email address or birth date from one of them is in it, nothing is written.
"""

import json
import re
import sys
from pathlib import Path

OUTPUT_LIMIT = 5000
WITHHELD_NOTE = "[Left out: {}]"
# Tool calls whose output shows things that are not about this project, and why.
WITHHELD = {
    "call_a80d8426d2ef4ef6802abd855e5542f9": "It lists the key files of my other projects.",
}
FENCE = "````"
# Blocks the app puts in the "user" slot by itself. Nobody typed these.
APP_BLOCKS = ("<environment_context", "<user_instructions", "<permissions", "<turn_aborted", "<collaboration_mode", "<skills", "<apps")


def fenced(text, language=""):
    return f"{FENCE}{language}\n{text.rstrip()}\n{FENCE}\n"


def quote(text):
    return "\n".join(f"> {line}" if line else ">" for line in text.splitlines()) + "\n"


def text_of(content):
    """The plain text of a message or tool output, and how many images it held."""
    if isinstance(content, str):
        return content, 0
    parts, images = [], 0
    for block in content or []:
        if isinstance(block, str):
            parts.append(block)
        elif "image" in (block.get("type") or ""):
            images += 1
        elif isinstance(block.get("text"), str):
            parts.append(block["text"])
    return "\n".join(parts), images


def pretty(raw):
    """Tool arguments arrive as a string: JSON is laid out, anything else is kept as it is."""
    if not isinstance(raw, str):
        return json.dumps(raw, indent=2, ensure_ascii=False), "json"
    try:
        return json.dumps(json.loads(raw), indent=2, ensure_ascii=False), "json"
    except ValueError:
        return raw, ""


def personal_details(private_texts):
    """Phone numbers, email addresses and birth dates that appear in the private files."""
    found = set()
    for text in private_texts:
        found.update(re.findall(r"\+\d[\d \-]{7,}\d", text))
        found.update(re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+\w", text))
        found.update(d for d in re.findall(r"\b\d{1,2} [A-Z][a-z]+ (?:19|20)\d{2}\b", text) if int(d[-4:]) < 2015)
    return found


def convert(source):
    out = []
    calls = {}  # call id -> tool name, so each output can be matched to its call
    last_speaker = None
    counts = {"you": 0, "codex": 0, "tools": 0, "reasoning": 0, "app": 0}
    typed_messages = []

    def speaker(name):
        nonlocal last_speaker
        if last_speaker != name:
            out.append(f"\n---\n\n## {name}\n")
            last_speaker = name

    with source.open(encoding="utf-8") as lines:
        for line in lines:
            if not line.strip():
                continue
            record = json.loads(line)
            kind = record.get("type")
            item = record.get("payload") or {}
            stamp = (record.get("timestamp") or "")[:16].replace("T", " ")

            if kind == "compacted":
                speaker("Codex")
                out.append("*[The app shortened its own memory of the conversation here. Nothing in this file is affected.]*\n")
                continue
            if kind != "response_item":
                continue
            what = item.get("type")

            if what == "message":
                role = item.get("role")
                if role == "developer":
                    counts["app"] += 1
                    continue
                body, images = text_of(item.get("content"))
                body = body.strip()
                if role == "assistant":
                    if body:
                        speaker("Codex")
                        out.append(body + "\n")
                        counts["codex"] += 1
                    continue
                if not body and not images:
                    continue
                if body.startswith(APP_BLOCKS):
                    counts["app"] += 1
                    continue
                speaker(f"You ({stamp} UTC)" if stamp else "You")
                if body:
                    out.append(quote(body))
                if images:
                    out.append(f"*({images} image{'s' if images != 1 else ''} attached, not embedded)*\n")
                typed_messages.append(body or "(image only)")
                counts["you"] += 1
                last_speaker = None  # every typed message gets its own heading
            elif what == "reasoning":
                counts["reasoning"] += 1
            elif what in ("custom_tool_call", "function_call"):
                name = ".".join(part for part in (item.get("namespace"), item.get("name")) if part) or "tool"
                call_id = item.get("call_id")
                calls[call_id] = name
                speaker("Codex")
                counts["tools"] += 1
                out.append(f"**Tool call: `{name}`**\n")
                text, language = pretty(item.get("input") if what == "custom_tool_call" else item.get("arguments"))
                out.append(fenced(text, language))
            elif what in ("custom_tool_call_output", "function_call_output"):
                call_id = item.get("call_id")
                name = calls.get(call_id) or item.get("name") or "tool"
                body, images = text_of(item.get("output"))
                note = f" ({images} screenshot{'s' if images != 1 else ''} not embedded)" if images else ""
                if call_id in WITHHELD:
                    body, note = WITHHELD_NOTE.format(WITHHELD[call_id]), ""
                elif len(body) > OUTPUT_LIMIT:
                    body = body[:OUTPUT_LIMIT] + f"\n[… {len(body) - OUTPUT_LIMIT:,} more characters of output not shown]"
                speaker("Codex")
                out.append(f"<details><summary>Output of <code>{name}</code>{note}</summary>\n\n{fenced(body or '(no text output)')}\n</details>\n")

    return "\n".join(out), counts, typed_messages


def main():
    options = dict(arg[2:].split("=", 1) for arg in sys.argv[1:] if arg.startswith("--") and "=" in arg)
    names = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    if len(names) < 2:
        sys.exit(__doc__)
    source, target = Path(names[0]), Path(names[1])
    private_texts = [Path(name).read_text(encoding="utf-8") for name in names[2:]]
    body, counts, typed_messages = convert(source)
    leaked = sum(detail in body for detail in personal_details(private_texts))
    if leaked:
        sys.exit(f"Not written: {leaked} personal detail(s) from the private files are in the result.")
    withheld = sum(1 for call_id in WITHHELD if WITHHELD_NOTE.format(WITHHELD[call_id]) in body)
    header = (
        f"# {options.get('title', 'Codex session')}\n\n"
        f"{options.get('about', 'This is the whole conversation')}, exported from Codex's own session file "
        "by [`scripts/codex-to-markdown.py`](../scripts/codex-to-markdown.py). Nothing is summarised or reworded.\n\n"
        f"- Messages typed by me: **{counts['you']}**, each under a `You` heading, in full.\n"
        f"- Replies from Codex: **{counts['codex']}**, in full.\n"
        f"- Tool calls Codex made (commands run, files written, pages checked): **{counts['tools']}**, each in full, "
        f"with up to {OUTPUT_LIMIT:,} characters of its output folded underneath.\n\n"
        + (f"Left out, each with a note in its place: the output of {withheld} tool call(s) that shows things that are not about this project. " if withheld else "")
        + "Not included: context the app adds by itself (its own instructions and settings), Codex's private "
        f"reasoning, which the session file holds only in encrypted form ({counts['reasoning']} blocks), and screenshots.\n\n"
        "My messages, in order (search the page for `## You` to jump between them):\n\n"
        + "".join(f"{i}. {' '.join(text.split())}\n" for i, text in enumerate(typed_messages, 1))
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(header + body + "\n", encoding="utf-8")
    print(f"Wrote {target} ({target.stat().st_size:,} bytes): {counts}")


if __name__ == "__main__":
    main()
