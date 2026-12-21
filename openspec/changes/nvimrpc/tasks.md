# Tasks

## 1. Transport spike

- [x] 1.1 Add `pi-roam/bin/nvimrpc-relay` bound to the tailnet IP :9443 forwarding to `127.0.0.1:8799` (user systemd service in `pi-roam.nix`) and verify WebSocket attach with Host `couchtop.elver-ray.ts.net:9443` locally and from MacBook
- [x] 1.2 Add the `sawyer.nvimrpc` public socket route with token check and verify a Lua TCP/WebSocket handshake + hello/reply from both machines

## 2. Plugin scaffold and buffer operations

- [x] 2.1 Create `pi-roam/plugins/nvimrpc/` scaffold (`plugin.json`, `package.json`, `plugin.ts`, `contract.ts`, `server.ts`, `worker.ts`, `tools.ts`) with tool switch kind and `NvimTools` remote object
- [x] 2.2 Implement connection registry, JSON request/reply dispatch, and `read`/`write`/`edit`/`save`/`info` tools + Lua handlers (API-only, unique/atomic edit, path/buf/active-prompt targeting)
- [x] 2.3 Verify plain edit tools against local Neovim: unique matches, no-op on ambiguous/missing, cursor/mode undisturbed

## 3. Locks

- [x] 3.1 Implement `agent` extmark namespace, lock table, highlight + virtual text (+ optional sign), TTL, disconnect cleanup, and `lock`/`unlock`/`locks` tools
- [x] 3.2 Verify locks list/clear/TTL and Sawyer typing inside range leaves text and cursor undisturbed

## 4. Prompt and range constraint

- [x] 4.1 Implement `:NvimrpcConnect`, `:NvimrpcStatus`, `:NvimrpcUnlock`, visual prompt keymap (`<leader>ai`), and `prompt`/`unlock` client requests; session selection is agent-side, not in Neovim
- [x] 4.2 Implement server prompt lifecycle: busy/active rejection, constraint lock, `SessionControl.send` as plugin author, completion polling, TTL and disconnect cleanup
- [x] 4.3 Implement constraint enforcement in Lua `edit`/`write` and verify in-range succeeds, out-of-range fails, Sawyer edits shift range correctly

## 5. Deployment, skill, and end-to-end tests

- [x] 5.1 Add plugin symlink in `home/sawyer/pi-roam.nix`, skill at `pi-roam/skills/nvimrpc/SKILL.md`, Lua client at `dotfiles/nvim/plugin/nvimrpc.lua`, and token file setup
- [x] 5.2 Deploy plugin and run end-to-end against Neovim in a Rex session on couchtop (attach, read/edit/save, locks, prompt+constraint)
- [x] 5.3 Copy Lua client + connect token to MacBook and run the same end-to-end checks from/against MacBook Neovim

## 6. Agent-side session binding

- [x] 6.1 Replace the Neovim session picker with `attach`/`detach` agent tools, one bound session per instance, auto-bind on first targeted tool use, and binding events to Neovim
- [x] 6.2 Route Neovim visual prompts to the bound session (reject unbound, reject busy/active prompt per Neovim), show bound session in `:NvimrpcStatus`, and update docs/spec/skill
- [x] 6.3 Verify on live Neovim: no session chosen in nvim, unbound prompt rejected, attach/auto-bind works, bound prompt routes and constraint still enforces range
