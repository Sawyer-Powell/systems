# Tasks

## 1. Model scaffold and conventions

- [x] 1.1 Add `alloy/core.md` as a literate starter module (`---` YAML front matter, prose, `module alloy/core`, plus a trivial sanity command with explicit `expect`) and verify it parses/checks with `nix shell nixpkgs#alloy6 -c alloy6 exec -t text -o /tmp/alloy-core-check -f alloy/core.md`
- [x] 1.2 Add gitignore entries for `.alloy-check/` and `internal/target/` and verify both paths are ignored with `git check-ignore -v`
- [x] 1.3 Add `docs/alloy.md` documenting `.md`-only sources, overlay path mapping, explicit `expect` convention, and `just check`; verify the documented paths/commands match the repository files

## 2. Minimal Rust CLI and staging

- [x] 2.1 Create the minimal `internal/` Rust crate using `clap` for argument parsing with `model check [--root]`; apply Google rust-skills unsafe-review requirements (no unsafe surfaces; clippy denies `unsafe_code` via `just lint`); verify `cargo test --manifest-path internal/Cargo.toml` and `just lint` pass
- [x] 2.2 Implement repo/core/active-change target discovery (every non-archived change with a non-empty `model/` directory, including non-`.md` files so they can be rejected; skip `openspec/changes/archive/`) and verify temp-workspace unit tests cover core, active `.md`, `.als`-only targets rejected, and archived changes skipped
- [x] 2.3 Implement per-target `.alloy-check/<target>/alloy/` staging: recreate staging, copy core `.md` files, overlay `openspec/changes/<id>/model/<rel>.md` as staged `alloy/<rel>.md`, reject non-`.md` files under core/change model dirs, and leave source tree unchanged; verify unit tests cover replacement, addition, rejection, and source tree unchanged

## 3. Native Alloy execution

- [x] 3.1 Implement Alloy resolution via `ALLOY_BIN` or `PATH` with 6.2.0 version validation and clear missing/version-mismatch errors; verify tests cover success, missing binary, and version mismatch
- [x] 3.2 Implement native execution: invoke `alloy6 exec` on every staged `.md` file from the staging root, relay stdout/stderr and exit status without parsing receipts, outputs, or source contents; verify tests cover parse failure, expectation mismatch failure, expected counterexample success, and pure module default behavior
- [x] 3.3 Implement per-target reporting and nonzero exit on failures; verify tests check exit status and target naming with relayed Alloy diagnostics
- [x] 3.4 Add `.md` smoke fixtures under `internal/` covering literate imports, `.md` overlay, explicit expectation outcomes, `.als` rejection, and pure modules; verify `cargo test` plus an actual Alloy 6.2.0 run over a temp workspace containing the fixtures

## 4. Local workflow entrypoint

- [x] 4.1 Add generic `just lint`, `just check`, and `just test` recipes (`just check` runs model checking with Alloy 6.2.0); verify `just check` runs against the repo and reports missing-toolchain failure when `ALLOY_BIN=/nonexistent`

## 5. Integration verification

- [x] 5.1 Verify `cargo test --manifest-path internal/Cargo.toml`, `just check`, `openspec validate alloy-support --strict`, and that no staging/analyzer output is tracked or unignored

## Workflow follow-up

- Archive the change after review and implementation are complete.
- Verify the archived result.
