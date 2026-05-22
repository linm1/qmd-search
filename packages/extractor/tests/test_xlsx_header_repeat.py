from __future__ import annotations

from extractor.extract.xlsx_post import xlsx_post_process


_SMALL_SHEET = """\
# Sheet1

| A | B | C |
| - | - | - |
| 1 | 2 | 3 |
| 4 | 5 | 6 |
"""


def _make_large_docling_md(n_rows: int) -> str:
    header = "| Col1 | Col2 | Col3 | Col4 |\n| ---- | ---- | ---- | ---- |\n"
    rows = "\n".join(
        f"| value_{i}_a | value_{i}_b | value_{i}_c | value_{i}_d |"
        for i in range(n_rows)
    )
    return f"# BigSheet\n\n{header}{rows}\n"


def test_small_sheet_not_split() -> None:
    markdown, meta = xlsx_post_process(_SMALL_SHEET, "test.xlsx")
    assert markdown.count("## Sheet1") == 1
    assert meta == {}


def test_filename_stem_as_h1() -> None:
    markdown, _ = xlsx_post_process(_SMALL_SHEET, "my_data.xlsx")
    assert "# my_data" in markdown


def test_large_sheet_splits_into_multiple_chunks() -> None:
    large = _make_large_docling_md(200)
    markdown, _ = xlsx_post_process(large, "test.xlsx")
    assert markdown.count("## BigSheet") > 1


def test_header_row_repeated_on_every_split() -> None:
    large = _make_large_docling_md(200)
    markdown, _ = xlsx_post_process(large, "test.xlsx")
    chunks = markdown.split("## BigSheet")
    # Every chunk (after the H1 preamble) must contain the header row.
    for chunk in chunks[1:]:
        assert "| Col1 | Col2 | Col3 | Col4 |" in chunk


def test_two_sheets_both_appear() -> None:
    two_sheets = (
        "# Sheet1\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n"
        "# Sheet2\n\n| X | Y |\n| - | - |\n| 3 | 4 |\n"
    )
    markdown, _ = xlsx_post_process(two_sheets, "report.xlsx")
    assert "## Sheet1" in markdown
    assert "## Sheet2" in markdown


def test_empty_input_is_safe() -> None:
    markdown, meta = xlsx_post_process("", "test.xlsx")
    assert isinstance(markdown, str)
    assert meta == {}


def test_no_headings_treated_as_single_sheet() -> None:
    plain_table = "| A | B |\n| - | - |\n| 1 | 2 |\n"
    markdown, _ = xlsx_post_process(plain_table, "test.xlsx")
    assert "## Sheet1" in markdown
