# Proposal

## Why

English prose cannot show whether system specifications are precise, consistent, or still describe the implementation. A living Alloy model provides rigor where needed while remaining selective rather than exhaustively modeling the system. Changes need a way to propose and machine-check model refinements or replacements against the current core without mutating it or requiring a code-conformance oracle.

## What Changes

- Add a modular, literate living Alloy model under `alloy/` authored as `.md` files only, describing selected current system behavior and updated with implementation revisions when needed.
- Define change-local Alloy overlays at `openspec/changes/<id>/model/<rel>.md` that replace matching `alloy/<rel>.md` modules or add modules without modifying the shared core.
- Add a small Rust CLI under `internal/` implementing `model check`:
  - verify the core model and each non-archived change independently as `core + overlay`;
  - stage each check in gitignored `.alloy-check/` at the repo root and run Alloy 6.2.0 (`alloy6 exec`) over the staged `.md` files;
  - relay Alloy's native stdout/stderr/exit status without parsing receipts, output, or Alloy source contents;
  - reject `.als` files;
  - never stack or merge changes in v1 and skip archived changes.
- Document `expect` as an authoring convention: Alloy natively fails expectation mismatches when `expect` is declared. The runner does not validate source contents.
- Add a `Justfile` entrypoint (`just check`) for the check workflow and ignore staging/analyzer outputs.
- Include a minimal `.md` smoke fixture proving literate modules, imports, overlays, and native expectation enforcement.
- Explicitly keep implementation conformance checking and CI configuration out of scope; checks are manual/local.

## Capabilities

### New Capabilities

- `alloy-support`: literate `.md` Alloy model conventions, change-local module overlays, and manual `model check` verification of the core and active changes.

### Modified Capabilities

- None.

## Impact

Adds `alloy/`, `docs/alloy.md`, `internal/` (Rust CLI), `Justfile`, and `.gitignore` entries for `.alloy-check/` and Rust build outputs. No production NixOS/nix-darwin, dotfiles, or existing OpenSpec specs are affected, and no real domain model content is introduced in this change.
