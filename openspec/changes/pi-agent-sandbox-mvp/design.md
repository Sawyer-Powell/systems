# Design

## Context

See proposal.md for motivation. Pi Roam runs session workers as `sawyer`; Durable's coding tools call `ExecutionEnv` directly (bash via shell, read/write/edit via `NodeExecutionEnv` file ops), so they inherit the full home directory and network. Pi exposes always-installed harness extensions: a plugin worker can contribute `defineExtension({ name, hooks: [hook(ToolTask, { beforeTool })] })` to `HarnessPlugins`, and `beforeTool` may replace a call's arguments or block it. The session's folder comes from `SessionHarness`'s `location(conversationKey, context)`.

bubblewrap is already available on couchtop and works unprivileged (verified: hides `/home/sawyer`, `--unshare-all` blocks network).

## Goals / Non-Goals

**Goals:**
- Local coding tool calls are sandboxed by default with no per-session setup.
- `bash` cannot read the home directory or reach the network; file tools cannot leave the session folder.
- Nix-evaluable, small surface: one Home Manager package, one plugin directory.

**Non-Goals:**
- Approval/elevation UI for requesting access outside the sandbox.
- Network allowlists or egress proxies.
- Sandboxing plugin/MCP tools (Exa, ytcurate, nvimrpc, terminals) which run outside the coding tools.
- Remote machines (SSH/Radius) and non-Linux hosts.
- Running read/write/edit inside bwrap; they are path-gated in Node only.

## Decisions

- **Hook at `beforeTool` instead of a custom `ExecutionEnv`.** An env replacement would need to intercept `MachineEnvs` before the built-in environments plugin and reimplement file/grep/listing APIs; the hook is the documented approval/policy seam and covers model and nested code-mode calls. Trade-off: read/write/edit are path-checked in the worker process rather than isolated by the kernel.
- **Rewrite bash to a wrapper that base64-encodes the original command.** `pi-sandbox --workspace <folder> --b64 <command>` avoids shell-quoting bugs and keeps the exact command visible in the original transcript (the stored arguments retain the original text; the rewrite is in the executed arguments). The wrapper always runs bwrap; if bwrap or workspace validation fails the call exits non-zero and never falls back to the host.
- **Mount set: read-only `/nix`, `/run/current-system`, `/etc`, `/bin`, `/usr/bin/env`; tmpfs `/tmp`; read-write only the session folder; `--unshare-all`; `--clearenv` with a minimal PATH and HOME=/tmp.** This supports NixOS binaries and common tools while hiding the real home and blocking network, including loopback.
- **Apply only when the session folder is under `/home/sawyer`.** Remote-machine paths are not under this machine's home; they pass through unchanged. This is a pragmatic local-host check rather than a machine-id lookup.
- **Path gate resolves symlinks by canonicalizing the deepest existing ancestor.** Relative paths resolve against the session folder; anything whose canonical target (or future target's parent) leaves the folder is blocked.

## Risks / Trade-offs

- [Plugin/MCP tools still have host access and can be prompt-injected] → documented out of scope; next step is approvals for tools with side effects and egress policy.
- [Commands needing network (`git push`, `npm install`, `curl`) fail] → expected MVP trade-off; users can use the trusted tools (which run outside the sandbox) or a later approved-egress phase.
- [A symlink race between check and open in read/write/edit] → the path gate narrows the window; full kernel isolation for file tools is deferred.
- [bwrap needs unprivileged user namespaces] → verified working on couchtop; if disabled, bash calls fail closed rather than running unsandboxed.
- [Session location lookup fails or has no location] → hook passes the call through unchanged only when no folder is available; in practice no machine means coding tools cannot run.

## Migration Plan

Deploy: `nixos-rebuild switch --flake .#couchtop` (Home Manager installs `pi-sandbox` and links the plugin). Pi Roam picks up plugins from `~/.config/pi/plugins`; restart `pi-roam.service` (or apply via Pi control) so workers load the gate. Rollback: remove the `sandbox` plugin link from `home/sawyer/pi-roam.nix`, rebuild, restart. Existing sessions' stored arguments are unchanged.
