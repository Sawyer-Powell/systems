# nvimrpc

Lets Pi sessions read and edit running Neovim buffers over one authenticated WebSocket, with visible agent extmark locks and selection-scoped prompts.

- Attach route: `/x/sawyer.nvimrpc/attach` with `Authorization: Bearer <token>` from `~/.config/pi/nvimrpc.json`.
- Agent tools: `read`, `write`, `edit`, `save`, `info`, `lock`, `unlock`, `locks`, `attach`, `detach` under the `sawyer.nvimrpc.tools` switches.
- Session binding is agent-side: a Pi session binds to a Neovim instance with `attach` (or automatically on its first targeted tool call); visual-selection prompts from Neovim route to the bound session.
- Neovim client: `dotfiles/nvim/plugin/nvimrpc.lua` (copied into the MacBook dotfiles `nvim/plugin/`).
- Commands: `:NvimrpcConnect <ws-url> <token>`, `:NvimrpcStatus`, `:NvimrpcUnlock [lockId|all]`, `:NvimrpcDisconnect`; visual prompt keymap `<leader>ai`.
- Transport: plain `ws://` (Neovim Lua has no TLS); on couchtop, relay port 9443 to Pi's `127.0.0.1:8799`, allowed by `hosts` in `server.ts`.

See `pi-roam/skills/nvimrpc/SKILL.md` for agent conventions.
