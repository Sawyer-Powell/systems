---
name: nvimrpc
description: Read and edit Sawyer's running Neovim buffers on couchtop or the MacBook with the nvimrpc tools, using API-only edits and visible agent locks. Use when asked to look at, fix, or change something open in Neovim, or when responding to a prompt that came from a Neovim visual selection.
---

# nvimrpc

The `sawyer.nvimrpc` plugin leaves tools in the `sawyer__nvimrpc__tools` namespace:
`read`, `write`, `edit`, `save`, `info`, `lock`, `unlock`, `locks`, `attach`, `detach`.
Each acts on an attached Neovim instance and one of its open buffers. Call them through code mode:
`api("sawyer__nvimrpc__tools")` lists the exact signatures.

## Connecting and binding

Neovim attaches to Pi on its own; **Sawyer never picks a session in Neovim**. The Pi session binds
itself to a Neovim instance instead:

- Call `attach({ instance? })` when Sawyer asks you to connect to/work in Neovim, or when several
  Neovim instances are attached and he names one. With one attached instance, `instance` can be omitted.
- The first targeted `read`/`write`/`edit`/`save`/`lock`/`unlock`/`locks` call from a session
  auto-binds an unbound Neovim instance.
- That binding decides where visual-selection prompts from Neovim are delivered. `:NvimrpcStatus` in
  Neovim shows the bound session. Use `detach` to release an instance so prompts no longer route here.
- `info` lists attached instances and open buffers; it does not bind.

## Rules

- **API edits only.** These tools use Neovim APIs for everything; never send keystrokes, never move the
  cursor, never change mode. Sawyer may be typing in the same buffer.
- **Match content, not line numbers.** Use `edit` with `oldText` that occurs exactly once and does not overlap
  another edit in the same call. Do not trust line numbers while someone is typing.
- **Verify by reading back.** After `edit`/`write`, call `read` (or `info`) and report what actually changed.
- **Explicit save.** `edit`/`write` change the buffer only; call `save` only when the user wants the file written.
- **Target carefully.** With one attached Neovim, `file` or `buf` chooses the buffer (no target = the active
  prompt buffer or current buffer). With several instances, pass `instance` from `info`. A path that is not open
  is an error listing open buffers — never create or auto-open files here.
- **Locks are visible, soft signs.** Before a multi-edit stretch, `lock` the range with a short label and a `start`
  and `end` position ({ line: 1-based, col: 0-based byte }); call `unlock` when done. Sawyer can keep editing
  inside or around a lock. Use `locks` to see what is marked. `write`/`edit` do not auto-mark.
- **Selection prompts are constrained.** A prompt that arrived from a Neovim visual selection carries a range lock
  for that session and buffer. While it is active, `edit` must match only text wholly inside the selection and
  `write` is refused. Stay inside the selected range; if the task needs more, say so instead of attempting it.
  The lock clears when the turn finishes, on `:NvimrpcUnlock`, or on disconnect.

## Neovim side

The plugin ships one Lua file, `nvimrpc.lua`, loaded from Neovim's `plugin/` directory. It provides:
`:NvimrpcConnect <ws-url> <token>`, `:NvimrpcStatus`, `:NvimrpcUnlock [lockId|all]`,
`:NvimrpcDisconnect`, and the visual-mode prompt keymap `<leader>ai`.
Plain `ws://` only (Neovim Lua has no TLS): locally `ws://127.0.0.1:8799/x/sawyer.nvimrpc/attach`; from the
MacBook through the tailnet relay, `ws://couchtop.elver-ray.ts.net:9443/x/sawyer.nvimrpc/attach`.
The token comes from `~/.config/pi/nvimrpc.json` on Pi. If no session is bound, `<leader>ai` reports that
no Pi session is attached; call `attach` from the session Sawyer wants to prompt.

## What not to do

- Do not shell out to `nvim --server ... --remote-expr` or copy scripts when these tools work.
- Do not write around a selection lock with bash/shell file edits; respect the selected range.
- Do not edit or delete agent extmarks/locks directly.
