# Tasks

## 1. GUI Staging

- [x] 1.1 Parameterize target staging to support symlinked editable sources while preserving copy-only staging for `model check`; verify unit tests assert check staging copies and GUI staging symlinks overlay files for changes and core files for `core`.
- [x] 1.2 Implement target resolution for `core` or an existing active change id with model files, returning clear errors listing valid targets; verify unit tests cover valid and unknown targets.
- [x] 1.3 Implement staged module selection returning all overlay files by default (or all core files for `core`) or only validated repo-relative `alloy/<rel>.md` paths from explicit args; verify unit tests cover defaults, explicit files, and unknown paths.

## 2. GUI Command and Recipe

- [x] 2.1 Add `model gui <target> [files...]` subcommand resolving and version-checking alloy, staging the target, spawning `alloy6 gui` with selected staged paths from the staging root, and waiting for exit status; verify a unit/integration test with a fake `alloy6` records cwd/args and relays failures.
- [x] 2.2 Add `alloy` recipe to `Justfile` forwarding target and file args to `cargo run ... model gui`, using the same `nix shell nixpkgs#alloy6` fallback as `check`; verify `just --dry-run alloy core` shows the expected invocation.
- [x] 2.3 Document usage in CLI help and verify `cargo run --manifest-path internal/Cargo.toml -- model gui --help` shows the target/file arguments.

## 3. Verification

- [x] 3.1 Run `cargo fmt --check`, `cargo test --manifest-path internal/Cargo.toml`, and `just check`; verify existing check behavior and new tests pass.
- [x] 3.2 Manually run `just alloy core` and a change target, execute a command in the GUI, confirm save-through updates the symlinked source, and verify `just check` then sees those edits.

## Workflow follow-up

- Archive the change after verification.
