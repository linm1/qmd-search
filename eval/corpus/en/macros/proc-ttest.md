---
title: "PROC TTEST Macro"
type: macro-doc
lang: en
---
# PROC TTEST Wrapper

SAS macro for running t-tests with treatment comparison across domains.

## Usage
```sas
%proc_ttest(data=adsl, var=AGE, class=TRT01P);
```

Runs a two-sample t-test comparison between treatment groups.
