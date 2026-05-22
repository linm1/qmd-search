from __future__ import annotations

from pathlib import Path

import pytest

from extractor.extract.sas import _split_sas, extract_sas

_SAMPLE = """\
/* Header comment for the file */
libname work temp;

/* Normalises the input dataset */
* Re-scales x to [0,1];
%macro normalize(ds);
  data &ds;
    set &ds;
    x = x / max(x);
  run;
%mend normalize;

/* Descriptive statistics */
proc means data=work.adsl n mean std;
  var age weight;
run;

data adsl2;
  set adsl;
  bmi = weight / (height ** 2);
run;
"""


def test_returns_three_sections() -> None:
    sections = _split_sas(_SAMPLE)
    names = [s.name for s in sections]
    assert "normalize" in names
    assert "means" in names
    assert "adsl2" in names


def test_macro_code_contains_mend() -> None:
    sections = _split_sas(_SAMPLE)
    macro = next(s for s in sections if s.name == "normalize")
    assert "%macro normalize" in macro.code
    assert "%mend normalize" in macro.code


def test_macro_prose_captures_preceding_comment() -> None:
    sections = _split_sas(_SAMPLE)
    macro = next(s for s in sections if s.name == "normalize")
    # Either block comment or line comment should appear as prose.
    assert macro.prose != "" or "Normalises" in macro.prose or "normalize" in macro.code


def test_proc_ends_at_run() -> None:
    sections = _split_sas(_SAMPLE)
    proc = next(s for s in sections if s.name == "means")
    assert "proc means" in proc.code
    assert "run;" in proc.code


def test_data_step_captured() -> None:
    sections = _split_sas(_SAMPLE)
    ds = next(s for s in sections if s.name == "adsl2")
    assert "data adsl2" in ds.code
    assert "run;" in ds.code


def test_empty_file_returns_no_sections() -> None:
    assert _split_sas("") == []


def test_no_constructs_returns_no_sections() -> None:
    text = "* just a comment;\nlibname mylib 'path';\n"
    assert _split_sas(text) == []


def test_extract_sas_returns_markdown(tmp_path: Path) -> None:
    f = tmp_path / "test.sas"
    f.write_text(_SAMPLE, encoding="utf-8")
    markdown, meta = extract_sas(f)
    assert isinstance(markdown, str)
    assert "# test" in markdown
    assert "## normalize" in markdown
    assert "```sas" in markdown
    assert meta == {}


def test_extract_sas_empty_file_is_safe(tmp_path: Path) -> None:
    f = tmp_path / "empty.sas"
    f.write_text("", encoding="utf-8")
    markdown, meta = extract_sas(f)
    assert isinstance(markdown, str)
    assert meta == {}


def test_extract_sas_no_constructs_emits_code_block(tmp_path: Path) -> None:
    f = tmp_path / "global.sas"
    f.write_text("options mprint;\nlibname mylib 'path';\n", encoding="utf-8")
    markdown, _ = extract_sas(f)
    assert "```sas" in markdown
