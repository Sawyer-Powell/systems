---
title: ALs rejection core
---
# Core

```alloy
module alloy/core

sig Item {}

run sanity {
  some Item
} expect 1
```
