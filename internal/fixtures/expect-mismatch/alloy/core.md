---
title: Expect mismatch
---
# Expect mismatch

```alloy
module alloy/core

sig Item {}

run sanity {
  some Item
} expect 0
```
