# Proposal

## Why

Pi agents run coding tools (`bash`, `read`, `write`, `edit`) as `sawyer` with full home and network access, so a prompt injection or a mistake can reach secrets or delete personal data. Pi has no OS sandbox for these tools; a small default-on containment is needed now.

## What Changes

- Add an always-installed Pi Roam plugin `sawyer.sandbox` that hooks every coding tool call:
  - rewrites each `bash` command to run inside a bubblewrap sandbox confined to the conversation's folder;
  - rejects `read`, `write`, and `edit` paths whose canonical target is outside that folder;
  - leaves sessions outside this machine's home (remote machines) and non-coding tools unchanged.
- Add a `pi-sandbox` wrapper package (Home Manager) that builds the `bwrap` invocation: read-only `/nix`, `/run/current-system`, `/etc`, `/bin`, and `/usr/bin/env`; read-write only the workspace; tmpfs `/tmp`; cleared environment; all namespaces unshared, including network.
- Link the plugin into `~/.config/pi/plugins/sandbox` from `home/sawyer/pi-roam.nix`.
- Out of scope: approval UI, egress proxies or host allowlists, sandboxing plugin/MCP tools (Exa, ytcurate, nvimrpc), remote machines, and running `read`/`write`/`edit` themselves inside bwrap (their paths are gated only).

## Capabilities

### New Capabilities

- `agent-sandbox`: default-on local sandboxing of Pi coding tool calls (bash inside bubblewrap, file paths confined to the session folder).

### Modified Capabilities

## Impact

- `home/sawyer/pi-roam.nix`: new `pi-sandbox` package and `sandbox` plugin link.
- `pi-roam/plugins/sandbox/`: new Pi Roam plugin.
- All local sessions' coding tools: `bash` loses home and network access; file tools are confined to the conversation folder. Commands needing network (`git push`, package installs, `curl`) now fail inside the sandbox.
