---
title: "DM Domain Code"
type: note
lang: en
---
# DM Mapping Code

```r
# Derive age from birth date and reference start date
dm <- adsl %>%
  select(USUBJID, AGE, SEX, RACE) %>%
  derive_vars_dt(dtc = BRTHDTC, new_vars_prefix = "BRTH") %>%
  mutate(AGE = as.numeric(difftime(RFSTDTC, BRTHDTC, units = "days")) / 365.25)
```

Derives age from birth date and reference start date.
