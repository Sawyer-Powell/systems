---
title: Alloy core sanity module
---

# Alloy Core

This is the minimal shared living model module. It demonstrates the literate
Alloy Markdown conventions and gives `model check` a core sanity command.

```alloy
module alloy/core

sig Item {}

run sanity {
  some Item
} expect 1
```
