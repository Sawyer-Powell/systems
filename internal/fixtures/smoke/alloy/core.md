---
title: Smoke core
---
# Smoke core

```alloy
module alloy/core

sig Item {}

run sanity {
  some Item
} expect 1
```
