---
title: "LOCF Imputation with admiral"
type: note
lang: en
---
# LOCF Imputation

Last Observation Carried Forward (LOCF) imputation is a method for handling missing data in clinical trials.

In admiral, use `derive_var_merged_exist_flag()` combined with `LOCF` strategy to fill missing AVAL values.

## Example
When visit data is missing, carry forward the last non-missing observation from prior timepoints.
