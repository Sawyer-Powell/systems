---
title: Smoke overlay core
---
# Overlay core replacement

```alloy
module alloy/core

sig Item {
  label: one Label
}

sig Label {}

run sanity {
  some Item
} expect 1
```
