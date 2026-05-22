from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

# ---------------------------------------------------------------------------
# Patterns
# ---------------------------------------------------------------------------

_MACRO_START_RE = re.compile(r"^\s*%macro\s+(\w+)", re.IGNORECASE)
_PROC_START_RE = re.compile(r"^\s*proc\s+(\w+)", re.IGNORECASE)
_DATA_START_RE = re.compile(r"^\s*data\s+([\w.]+)", re.IGNORECASE)
_MACRO_END_RE = re.compile(r"^\s*%mend\b", re.IGNORECASE)
_STEP_END_RE = re.compile(r"^\s*(run|quit)\s*;", re.IGNORECASE)
_LINE_COMMENT_RE = re.compile(r"^\s*\*[^;]*;", re.DOTALL)
_BLOCK_OPEN_RE = re.compile(r"/\*")
_BLOCK_CLOSE_RE = re.compile(r"\*/")


# ---------------------------------------------------------------------------
# Data model
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SasSection:
    name: str
    prose: str   # comments immediately preceding the construct
    code: str    # full construct body including the opening statement


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _is_comment_or_blank(line: str) -> bool:
    stripped = line.strip()
    if not stripped:
        return True
    if stripped.startswith("/*"):
        return True
    if _LINE_COMMENT_RE.match(line):
        return True
    return False


def _trailing_comments(lines: list[str]) -> list[str]:
    """Return the contiguous comment/blank block at the end of *lines*."""
    result: list[str] = []
    for line in reversed(lines):
        if _is_comment_or_blank(line):
            result.append(line)
        else:
            break
    return list(reversed(result))


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def _split_sas(text: str) -> list[SasSection]:
    """Split SAS source into sections at %macro, proc, and data boundaries."""
    lines = text.splitlines(keepends=True)
    sections: list[SasSection] = []
    between: list[str] = []     # lines accumulated between constructs
    in_block_comment = False
    i = 0

    while i < len(lines):
        line = lines[i]

        # ---- block comment tracking ----
        if in_block_comment:
            between.append(line)
            if _BLOCK_CLOSE_RE.search(line):
                in_block_comment = False
            i += 1
            continue

        stripped = line.strip()
        open_pos = stripped.find("/*")
        if open_pos != -1:
            after_open = stripped[open_pos + 2 :]
            if "*/" not in after_open:
                in_block_comment = True
                between.append(line)
                i += 1
                continue

        # ---- construct detection ----
        macro_m = _MACRO_START_RE.match(line)
        proc_m = _PROC_START_RE.match(line)
        data_m = _DATA_START_RE.match(line)

        if macro_m or proc_m or data_m:
            if macro_m:
                name = macro_m.group(1)
                end_re = _MACRO_END_RE
            elif proc_m:
                name = proc_m.group(1)
                end_re = _STEP_END_RE
            else:
                assert data_m
                name = data_m.group(1)
                end_re = _STEP_END_RE

            prose_lines = _trailing_comments(between)
            body: list[str] = [line]
            i += 1

            while i < len(lines):
                body.append(lines[i])
                if end_re.match(lines[i]):
                    i += 1
                    break
                i += 1

            sections.append(
                SasSection(
                    name=name,
                    prose="".join(prose_lines).strip(),
                    code="".join(body).strip(),
                )
            )
            between = []
        else:
            between.append(line)
            i += 1

    return sections


def extract_sas(path: Path) -> tuple[str, dict]:
    """Convert a SAS file to structured markdown with headings per construct."""
    text = path.read_text(encoding="utf-8", errors="replace")
    stem = path.stem
    sections = _split_sas(text)

    parts: list[str] = [f"# {stem}\n"]
    for section in sections:
        parts.append(f"\n## {section.name}\n")
        if section.prose:
            parts.append(f"\n{section.prose}\n")
        if section.code:
            parts.append(f"\n```sas\n{section.code}\n```\n")

    if not sections:
        # No recognisable constructs — emit the raw file as a code block.
        parts.append(f"\n```sas\n{text.strip()}\n```\n")

    return "".join(parts), {}
