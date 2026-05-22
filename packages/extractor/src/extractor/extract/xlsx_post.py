from __future__ import annotations

import re
from pathlib import Path

_TOKEN_LIMIT = 512
_CHARS_PER_TOKEN = 4  # rough approximation

_HEADING_RE = re.compile(r"^#{1,3}\s+(.+)$", re.MULTILINE)
_SEPARATOR_RE = re.compile(r"^\s*\|[-| :]+\|\s*$")


def _count_tokens(text: str) -> int:
    return max(1, len(text) // _CHARS_PER_TOKEN)


def _split_by_headings(text: str) -> list[tuple[str, str]]:
    """Split markdown text into (heading_name, body) pairs."""
    matches = list(_HEADING_RE.finditer(text))
    if not matches:
        return [("Sheet1", text.strip())]

    sections: list[tuple[str, str]] = []
    for idx, match in enumerate(matches):
        name = match.group(1).strip()
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        sections.append((name, body))
    return sections


def _split_table_rows(
    table_text: str,
    sheet_name: str,
) -> list[str]:
    """Split a single markdown table into token-bounded chunks.

    The header row (and separator) are re-prepended on every chunk after the first.
    Returns a list of markdown sub-section strings (each starting with ``## sheet_name``).
    """
    rows = [r for r in table_text.splitlines() if r.strip()]
    if not rows:
        return [f"\n## {sheet_name}\n\n```xlsx\n{table_text.strip()}\n```\n"]

    # Identify header (row 0) and optional separator (row 1).
    header_row = rows[0]
    if len(rows) > 1 and _SEPARATOR_RE.match(rows[1]):
        separator_row = rows[1]
        data_rows = rows[2:]
    else:
        separator_row = None
        data_rows = rows[1:]

    header_lines = [header_row] + ([separator_row] if separator_row else [])
    header_text = "\n".join(header_lines)
    header_tokens = _count_tokens(header_text)

    # Check whether splitting is needed at all.
    full_table = "\n".join([header_text] + data_rows)
    if _count_tokens(full_table) <= _TOKEN_LIMIT:
        return [f"\n## {sheet_name}\n\n```xlsx\n{full_table}\n```\n"]

    # Build split chunks.
    parts: list[str] = []
    current_rows: list[str] = []
    current_tokens = header_tokens

    def _flush() -> None:
        chunk = "\n".join([header_text] + current_rows)
        parts.append(f"\n## {sheet_name}\n\n```xlsx\n{chunk}\n```\n")

    for row in data_rows:
        row_tokens = _count_tokens(row)
        if current_tokens + row_tokens > _TOKEN_LIMIT and current_rows:
            _flush()
            current_rows = [row]
            current_tokens = header_tokens + row_tokens
        else:
            current_rows.append(row)
            current_tokens += row_tokens

    if current_rows:
        _flush()

    return parts


def xlsx_post_process(raw_markdown: str, filename: str) -> tuple[str, dict]:
    """Post-process Docling XLSX markdown output.

    Splits sheets that exceed *_TOKEN_LIMIT* tokens at row boundaries,
    re-prepending the header row on every subsequent chunk.
    Returns ``(markdown, meta)``.
    """
    if not raw_markdown.strip():
        return raw_markdown, {}

    stem = Path(filename).stem
    sections = _split_by_headings(raw_markdown)

    parts: list[str] = [f"# {stem}\n"]
    for sheet_name, table_text in sections:
        parts.extend(_split_table_rows(table_text, sheet_name))

    return "".join(parts), {}
