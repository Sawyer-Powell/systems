# Sandbox

Confines local Pi coding tools to the session folder while every session runs:

- `bash` commands are rewritten to run through `pi-sandbox` (bubblewrap): read-only system paths, the session folder read-write, an ephemeral `/tmp`, a cleared environment, no home directory, and no network.
- `read`, `write`, and `edit` are refused when the canonical target path leaves the session folder.
- Sessions on other machines (folders outside `/home/sawyer`) and non-coding tools (Exa, ytcurate, nvimrpc, terminals, plugin and MCP tools) pass through unchanged.

The wrapper is installed by `home/sawyer/pi-roam.nix`. The plugin is linked into `~/.config/pi/plugins/sandbox`.

Out of scope for this MVP: approved access outside the sandbox (the Inbox approvals plugin is the intended home for it), network allowlists, sandboxing plugin/MCP tools, and remote machines.
