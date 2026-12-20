---
title: Smoke imports
---
# Imports

Imports the literate core module and expects a counterexample.

```alloy
module alloy/imports

open alloy/core

check hasCounterexample {
  no Item
} expect 1
```
