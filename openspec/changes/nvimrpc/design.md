# Design

## Overview

One Pi Roam plugin (`sawyer.nvimrpc`) owns WebSocket connections from Neovim instances and exposes native agent tools that proxy operations to those instances. One self-contained Lua file in Neovim implements the WebSocket client, buffer operations with nvim APIs, extmarks, and command/keymaps for prompting.

## Transport

- Pi listens only on `127.0.0.1:8799`; Tailscale Serve already proxies HTTPS on 8443, but Neovim 0.12 has no TLS.
- `pi-roam/bin/nvimrpc-relay` listens on the tailnet IP (`tailscale ip -4`, port 9443) and forwards plain TCP to `127.0.0.1:8799`; run it as the user systemd service `nvimrpc-relay`.
- Lua connects with plain `ws://`, sending `Host: couchtop.elver-ray.ts.net:9443` (allowed in the plugin's `Http.hosts`) and `Authorization: Bearer <token>`.
- The plugin's `Http` socket is `public: true`; the handler checks the token against `~/.config/pi/nvimrpc.json` and closes unauthorized connections.
- Neovim's Lua client is a small RFC 6455 text-frame implementation using `vim.uv.new_tcp()` and `vim.json`: buffered handshake, masked client frames, unmasked server frames, partial/coalesced chunks, ping/pong, close, reconnect, no extensions/compression, fixed valid `Sec-WebSocket-Key`, no accept verification.

## Wire Protocol

JSON text frames, per-connection integer ids:

- Client→Pi: `{type:"hello", instance, version:1}`; `{type:"reply", id, ok, result?, error?}`; `{type:"request", id, method, params}` with methods `prompt`, `unlock`.
- Pi→Client: `{type:"request", id, method, params}` with methods `read|write|edit|save|info|lock|unlock|locks`; `{type:"reply", id, ok, result?, error?}`; `{type:"event", event:"binding", binding?}`.
- `prompt` params: `{file, start:{line,col}, end:{line,col}, text, prompt}`; result `{lockId}`. The plugin routes it to the instance's bound session.
- Agent tools add `attach` and `detach`; binding changes are pushed to Neovim as `binding` events (session id or omitted when unbound).
- Buffer positions use 1-based lines and 0-based byte columns.

## Plugin Layout

`pi-roam/plugins/nvimrpc/`:

- `plugin.json`, `package.json`, `plugin.ts` — manifest and `plugin("sawyer.nvimrpc")`.
- `contract.ts` — tool switches; `own.ts` holds shared argument/result schemas and the `NvimTools` remote object.
- `server.ts` — `Http` socket route, token check, connection registry with pending request map, `NvimTools` methods, prompt lifecycle and polling, session list.
- `worker.ts` — `switchedTools` / `switchesTools`.
- `tools.ts` — ten `defineTool` tools (read/write/edit/save/info/lock/unlock/locks/attach/detach) calling `NvimTools` through `chord(ctx.get(...))`.
- `dotfiles/nvim/plugin/nvimrpc.lua` — canonical Lua client; symlinked/copied into Neovim's `plugin/` (and the MacBook dotfiles repo).

Tools install as `sawyer__nvimrpc__tools__read`, `__write`, `__edit`, `__save`, `__info`, `__lock`, `__unlock`, `__locks`, `__attach`, `__detach`.

## Server State and Prompt Lifecycle

- `connections: Map<connId, { socket, instance, pending }>` and lookup by instance id; `hello` registers and sends the current binding event.
- `bindings: Map<connId, SessionId>` — one bound Pi session per Neovim instance, set by `attach`, cleared by `detach` or disconnect, and auto-set when a session first calls a targeted buffer/lock tool on an unbound instance. `info` does not bind.
- `activePrompts: Map<SessionId, { connId, bufferPath, lockId, sentAt, seenWorking }>` — one per session; `promptingSessions`/`promptingConns` reserve the session and instance while a prompt starts, and one active prompt per Neovim is enforced.
- Prompt handling: look up the bound session for the connection (reject when unbound); reject when `SessionControl.answer({entries:1}).state === "working"` or an active prompt exists; ask Neovim for a constraint lock over the selection; call `SessionControl.send` via `runtime.value.host.root(...)` with author `{kind:"plugin", plugin:"sawyer.nvimrpc", name:"Neovim"}` and `whenBusy: "followUp"`; on send error unlock; poll `answer({entries:10})` each second until idle after the prompt or TTL (10 min), then unlock and clear.

## Neovim Lua

- Commands: `:NvimrpcConnect <ws-url> <token>` saves `{url, token}` and connects; `:NvimrpcStatus` shows connection/instance/bound session; `:NvimrpcUnlock [lockId]`; `:NvimrpcDisconnect`. No session picker exists in Neovim.
- Binding events update `ws.binding` and notify on changes; visual prompts use the server-side bound session.
- Visual keymap (`<leader>ai`): prompts for text, sends `prompt` request with `vim.fn.getpos` selection range and selected text.
- Buffer ops: `read` via `nvim_buf_get_lines`; `edit` finds all `oldText` matches uniquely and non-overlapping in current buffer text, computes match positions, enforces the constraint when its lock belongs to that buffer, then applies replacements with `nvim_buf_set_text` from the end in one Lua handler call; `write` replaces lines 0..-1 (refused only on the constrained buffer); `save` calls `:write` in `nvim_buf_call`; `info` returns buffers/cursor/mode.
- Locks: `agent` extmark namespace; lock table `{id, owner, label, extmark_id, buf, constraint, timer}`; highlight + `virt_text` on first line + optional `sign_text`; TTL timer; clear all on socket close.
- Constraint extmark uses `right_gravity=false`, `end_right_gravity=true`, so Sawyer's edits above shift it and inserts inside stay inside. The server always sends the session's active prompt lock id to `edit`/`write`; Lua resolves the target buffer and enforces the range (or rejects `write`) only when that lock belongs to the buffer, so `buf` and symlinked paths cannot bypass it.

## Auth and Deployment

- Static token in `~/.config/pi/nvimrpc.json` (chmod 600); Neovim state in `stdpath("state")/nvimrpc.json`.
- Plugin symlink in `home/sawyer/pi-roam.nix`; skill in `pi-roam/skills/nvimrpc/SKILL.md`; Lua file in `dotfiles/nvim/plugin/nvimrpc.lua` and copied to the MacBook dotfiles repo.
- Tailnet relay on couchtop (`:9443` → `127.0.0.1:8799`) via `nvimrpc-relay`; allowed host `couchtop.elver-ray.ts.net:9443` in `server.ts`; documented in skill/README.

## Verification

- Unit/build checks: plugin typecheck/test if existing tooling supports local plugins; Lua ops tested in headless Neovim.
- Live end-to-end 1: Neovim inside a Rex session on couchtop connects to Pi and agent tools read/edit/lock/prompt with constraint.
- Live end-to-end 2: Neovim on the MacBook connects over Tailscale and passes the same checks.
