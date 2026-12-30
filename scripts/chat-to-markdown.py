#!/usr/bin/env python3
"""Turn a Claude Code session export into one readable Markdown file.

    python3 scripts/chat-to-markdown.py transcript.jsonl ai-chats/claude-code-session.md [private file ...]

A later session gets its own file, with its own heading and first sentence:

    python3 scripts/chat-to-markdown.py --title="..." --about="..." transcript.jsonl ai-chats/other.md [private file ...]

Claude Code saves a session as one JSON record per line. This script walks the
records in order and writes them out as they are: it does not summarise or
reword anything.

  - Every message typed by the person: in full.
  - Every reply from Claude that the session file holds: in full. Notes Claude
    wrote while working are kept there only in a short form, and are marked.
  - Every tool call Claude made (files written, commands run, pages opened):
    the call in full, and its output up to OUTPUT_LIMIT characters.

Left out, with a note in its place saying why:
  - what was read from or written to private notes outside this project;
  - the commands listed in WITHHELD, which spell out personal details;
  - context the app adds by itself around a message (account details, reminders);
  - images (screenshots are counted, not embedded).

Name the private files on the command line. They are used to spot command output
that repeats them, and to check the result: if a phone number, email address or
birth date from one of them is in it, nothing is written.
"""

import json
import re
import sys
from pathlib import Path

OUTPUT_LIMIT = 5000
PRIVATE_FOLDER = "/.claude/projects/"
PRIVATE_FILE = "internship-tracker.md"
PRIVATE_NOTE = "[Left out: private notes from outside this project.]"
WITHHELD_NOTE = "[Left out: {}]"
# Single records that hold personal details, and why.
WITHHELD = {
    "toolu_01WYTi8GJi5HpqAXBCKoaFAM": "It is about my other job applications.",
    "toolu_01XvYJzuk3ynAkPu3hU1mpLZ": "It is about my other job applications.",
    "7afa125c-1fa4-4980-b934-69a9ec09e998": "It is about my other job applications.",
    "toolu_01PbQh7QvPoZS4Jib6B1YbyF": "It searched the export for my phone number, address and other personal details, so it spells them out.",
    "toolu_01CuaL3gchtiY2Ruvow5aw4z": "It searched the export for my phone number, address and other personal details, so it spells them out.",
    "toolu_01AXYzHSqNmYmBAFQJZc62oy": "It edits my private notes, so it quotes them.",
    # The second session (the check against the brief).
    "toolu_012XEraQ8kqhiXMnEz6RMoq9": "It searched my other chats, and the result quotes one about my other job applications.",
    "toolu_01VXm6aQVhfCT8dqb9Sxba1J": "It lists my other chats, which are about other things.",
    "toolu_01AcnmWxWp1gEd2FzY5MMRnT": "It lists what I typed in my other chats, which are about other things.",
    "toolu_018itj8nf4NQ178EqsV2qncd": "It searched the export for personal details and for names from my other chats, so it spells them out.",
    "toolu_0168yxihBFHcxiCcSRrEsvbH": "It searched the export for personal details and for names from my other chats, so it spells them out.",
    "toolu_01F9XXaTCRyjmWcDNkpaizzN": "It lists the folders of my other work.",
    "toolu_01HrBcjb4iqSKmZC6TaWwJGs": "It lists my Codex chats, one of which is about other work.",
    "toolu_01KEnD4NsVwPNarcAY2D19XY": "Its output names the key files of my other projects.",
    "toolu_01AykiFRtTU6Dv3hqR6M7QFK": "Its output names the key files of my other projects.",
}
TITLE = "Claude Code session: building the company search"
ABOUT = "This is the whole conversation in which this project was built"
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


def describe_call(call):
    """One tool call, written out in full."""
    name, args = call.get("name", "tool"), call.get("input") or {}
    lines = [f"**Tool call: `{name}`**\n"]
    if name == "Bash" and "command" in args:
        if args.get("description"):
            lines.append(f"{args['description']}\n")
        reason = WITHHELD.get(call.get("id"))
        lines.append(WITHHELD_NOTE.format(reason) + "\n" if reason else fenced(args["command"], "bash"))
    elif name in ("Write", "Edit") and "file_path" in args:
        lines.append(f"File: `{args['file_path']}`\n")
        if opens_private_file(call):
            lines.append(PRIVATE_NOTE + "\n")
            return "\n".join(lines)
        for key in ("content", "old_string", "new_string"):
            if key in args:
                lines.append(f"{key}:\n")
                lines.append(fenced(str(args[key])))
    else:
        lines.append(fenced(json.dumps(args, indent=2, ensure_ascii=False), "json"))
    return "\n".join(lines)


def opens_private_file(call):
    """Did a file tool (Read, Write, Edit) open one of the private notes?"""
    path = (call.get("input") or {}).get("file_path", "")
    return path.endswith(PRIVATE_FILE) or (PRIVATE_FOLDER in path and "/memory/" in path)


def mentions_private_file(call):
    command = (call.get("input") or {}).get("command", "")
    return PRIVATE_FOLDER in command or PRIVATE_FILE in command


STRETCH = 24  # this many characters in a row, word for word, counts as repeating a private file


def stretches(text):
    flat = " ".join(text.split())
    return {flat[i : i + STRETCH] for i in range(len(flat) - STRETCH + 1)}


def personal_details(private_texts):
    """Phone numbers, email addresses and birth dates that appear in the private files."""
    found = set()
    for text in private_texts:
        found.update(re.findall(r"\+\d[\d \-]{7,}\d", text))
        found.update(re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+\w", text))
        found.update(d for d in re.findall(r"\b\d{1,2} [A-Z][a-z]+ (?:19|20)\d{2}\b", text) if int(d[-4:]) < 2015)
    return found


def convert(source, private_texts):
    private = set().union(*map(stretches, private_texts))
    out = []
    calls = {}  # tool call id -> the call, so each output can be matched to it
    last_speaker = None
    counts = {"you": 0, "claude": 0, "notes": 0, "tools": 0}
    typed_messages = []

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
                typed_messages.append(typed)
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
                elif block.get("type") == "thinking" and block.get("thinking", "").strip():
                    speaker("Claude")
                    reason = WITHHELD.get(record.get("uuid"))
                    note = WITHHELD_NOTE.format(reason) if reason else block["thinking"].strip()
                    out.append(f"*Progress note:* {note}\n")
                    counts["notes"] += 1
                elif block.get("type") == "tool_use":
                    speaker("Claude")
                    calls[block.get("id")] = block
                    out.append(describe_call(block))
                    counts["tools"] += 1
            continue

        # A "user" record is either something the person typed or a tool's output.
        results = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_result"] if isinstance(content, list) else []
        if results:
            for block in results:
                call = calls.get(block.get("tool_use_id")) or {}
                name = call.get("name", "tool")
                body, images = text_of(block.get("content"))
                body = strip_reminders(body)
                # Output of a command on a private file is fine if it repeats nothing from it (a count, say).
                repeats = mentions_private_file(call) and (not private or not private.isdisjoint(stretches(body)))
                if opens_private_file(call) or repeats:
                    body, note = PRIVATE_NOTE, ""
                elif call.get("id") in WITHHELD:
                    body, note = WITHHELD_NOTE.format(WITHHELD[call["id"]]), ""
                else:
                    note = f" ({images} screenshot{'s' if images != 1 else ''} not embedded)" if images else ""
                    if len(body) > OUTPUT_LIMIT:
                        body = body[:OUTPUT_LIMIT] + f"\n[… {len(body) - OUTPUT_LIMIT:,} more characters of output not shown]"
                out.append(f"<details><summary>Output of <code>{name}</code>{note}</summary>\n\n{fenced(body or '(no text output)')}\n</details>\n")
            continue

        if record.get("isCompactSummary"):
            # A long session outgrows what Claude can hold at once. The app then hands Claude a summary
            # of the earlier part. Nobody typed it, and everything it summarises is above, in full.
            speaker("Claude")
            out.append("*[The app gave Claude a summary of the conversation so far, to continue from. Not typed by the person; the conversation itself is above in full.]*\n")
            continue
        body, _ = text_of(content)
        body = strip_reminders(body)
        if not body:
            continue
        if body.startswith(("<command-name>", "<local-command")):
            name = re.search(r"<command-name>(.*?)</command-name>", body)
            speaker("Claude")
            out.append(f"*[App command run by the person: {name.group(1) if name else 'output'}]*\n")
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
        typed_messages.append(body)
        counts["you"] += 1
        last_speaker = None  # every typed message gets its own heading

    return "\n".join(out), counts, typed_messages


def main():
    options = dict(arg[2:].split("=", 1) for arg in sys.argv[1:] if arg.startswith("--") and "=" in arg)
    names = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    if len(names) < 2:
        sys.exit(__doc__)
    source, target = Path(names[0]), Path(names[1])
    private_texts = [Path(name).read_text(encoding="utf-8") for name in names[2:]]
    body, counts, typed_messages = convert(source, private_texts)
    leaked = sum(detail in body for detail in personal_details(private_texts))
    if leaked:
        sys.exit(f"Not written: {leaked} personal detail(s) from the private files are in the result.")
    header = (
        f"# {options.get('title', TITLE)}\n\n"
        f"{options.get('about', ABOUT)}, exported from Claude Code's own session file "
        "by [`scripts/chat-to-markdown.py`](../scripts/chat-to-markdown.py). Nothing is summarised or reworded.\n\n"
        f"- Messages typed by me: **{counts['you']}**, each under a `You` heading, in full.\n"
        f"- Replies from Claude: **{counts['claude']}**, in full.\n"
        f"- Progress notes from Claude while it worked: **{counts['notes']}**. The session file keeps only a short form of these.\n"
        f"- Tool calls Claude made (files written, commands run, pages checked): **{counts['tools']}**, each in full, "
        f"with up to {OUTPUT_LIMIT:,} characters of its output folded underneath.\n\n"
        "Left out, each with a note in its place: what was read from or written to my private notes outside this "
        "project, and the few commands that spell out my personal details. Also not included: context the app adds "
        "around messages by itself (account details, reminders), and screenshots.\n\n"
        "My messages, in order (search the page for `## You` to jump between them):\n\n"
        + "".join(f"{i}. {' '.join(text.split())}\n" for i, text in enumerate(typed_messages, 1))
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(header + body + "\n", encoding="utf-8")
    print(f"Wrote {target} ({target.stat().st_size:,} bytes): {counts}")


if __name__ == "__main__":
    main()
