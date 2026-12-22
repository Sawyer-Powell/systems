# Tasks

## 1. Sandbox Wrapper and Wiring

- [x] 1.1 Add the `pi-sandbox` bubblewrap wrapper package to `home/sawyer/pi-roam.nix` and verify `bash -n`-equivalent shellcheck passes and a sample workspace command runs with home hidden and network blocked
- [x] 1.2 Install `pi-sandbox` in `home.packages` and link `pi-roam/plugins/sandbox` to `~/.config/pi/plugins/sandbox`; verify `nix eval` on the home-manager config succeeds

## 2. Sandbox Plugin

- [x] 2.1 Create `pi-roam/plugins/sandbox` (`plugin.json`, `package.json`, `plugin.ts`, `worker.ts`, `README.md`) registering an always-installed `HarnessPlugins` extension whose `beforeTool` hook rewrites local `bash` calls and path-gates `read`/`write`/`edit`; verify plugin files load without syntax errors and the hook logic is covered by a node test script
- [x] 2.2 Verify remote-machine folders and non-coding tools pass through untouched, and path checks reject `..`, `~`, and symlink escapes

## 3. Integration

- [x] 3.1 Build the home-manager configuration (`nixos-rebuild build --flake .#couchtop`) and verify it evaluates and the wrapper behaves as specified
