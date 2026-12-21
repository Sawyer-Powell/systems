# Proposal

## Why

Pi agents work in files, while Sawyer works in live Neovim buffers; reaching a running Neovim by hand (Rex session, socket lookup, shell quoting, script copy) is ad hoc and gives Sawyer no visible sign of what an agent is touching. Neovim can prompt an agent about selected text and keep that edit scoped to the selection, all through a native Pi Roam plugin.

## What Changes

- Add the `sawyer.nvimrpc` Pi Roam plugin with:
  - an authenticated public WebSocket route `/x/sawyer.nvimrpc/attach` that Neovim instances connect to;
  - native agent tools `read`, `write`, `edit`, `save`, `info`, `lock`, `unlock`, `locks` that act on attached Neovim instances and their open buffers using the Neovim API only (never keystrokes, cursor moves or mode changes);
  - visible soft extmark locks (highlight, virtual text label, optional sign) with owner/label, TTL, and cleanup on unlock or disconnect;
  - a Neovim-to-session prompt path: a visual selection plus prompt goes into a chosen Pi session, an active range constraint locks that task to the selection and rejects out-of-range `edit`/`write` calls until the turn finishes or is cleared.
- Add one self-contained Lua client `nvimrpc.lua` loaded from Neovim's `plugin/` directory: WebSocket client/reconnect, `:NvimrpcConnect`, `:NvimrpcStatus`, `:NvimrpcUnlock`, visual-mode prompt keymap, buffer operations, extmark locks. Neovim does not pick a session; a Pi session binds to an instance with `attach` (or auto-binds on first targeted tool use), and Neovim prompts route to the bound session.
- Add a static token file at `~/.config/pi/nvimrpc.json` (mode 600) on Pi; Neovim saves `{url, token, session}` in `stdpath("state")/nvimrpc.json` via `:NvimrpcConnect <ws-url> <token> [session]`.
- Add the `nvimrpc` skill with editing and locking conventions; wire the plugin symlink in `home/sawyer/pi-roam.nix`.
- Add `pi-roam/bin/nvimrpc-relay`, a small tailnet-bound plain-TCP relay to Pi's local `127.0.0.1:8799` (user systemd service), so Lua can use plain `ws://` (Neovim 0.12 has no TLS) without `tailscale serve` root-only config.
- Add `attach` and `detach` agent tools and an agent-side binding registry so Neovim needs no session picker.
- Out of scope: standalone CLI, Rex tunnel, socket discovery, auto-mark/fade on edit/write, statusline helper, web/settings page, custom transcript card, enforced soft locks, multiple concurrent prompts, writing unopened files.

## Capabilities

### New Capabilities

- `nvimrpc`: Pi Roam plugin that bridges attached Neovim instances and Pi sessions: authenticated WebSocket attach, API-only buffer read/write/edit/save/info, visible extmark locks, session selection, and range-constrained visual-selection prompts.

### Modified Capabilities

- None.

## Impact

Adds `pi-roam/plugins/nvimrpc/`, `pi-roam/skills/nvimrpc/SKILL.md`, `dotfiles/nvim/plugin/nvimrpc.lua`, a plugin symlink in `home/sawyer/pi-roam.nix`, and a tailnet relay service on couchtop. No existing Pi Roam plugins or OpenSpec specs are modified. The MacBook needs a copy of `nvimrpc.lua` in its dotfiles and a one-time `:NvimrpcConnect`.
