---
title: "DM Domain Specification"
type: spec
study: STUDY-001
domain: DM
lang: en
---
# DM Domain Mapping

The Demographics domain contains one record per subject with variables for demographics data.

## Variables

| Variable | Label | Type | Derivation |
|----------|-------|------|-----------|
| USUBJID | Unique Subject ID | Char | Concatenate STUDYID, SITEID, SUBJID |
| AGE | Age | Num | RFSTDTC - BRTHDTC in years |
| SEX | Sex | Char | From CRF page 1 |

## Date Formats

All dates use ISO 8601 format: YYYY-MM-DD.
