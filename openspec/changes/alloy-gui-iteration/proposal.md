# Proposal

## Why

Iterating on an Alloy model is currently a batch-only loop: edit source, run `just check`, read CLI diagnostics, repeat. There is no supported way to open a change's staged model in the Alloy GUI and use its executor/visualizer while editing the change-local model.

## What Changes

- Add a `just alloy <change-id|core> [file...]` command that stages the selected target into `.alloy-check/<target>/` and opens the staged files in the Alloy GUI.
- During GUI staging, symlink change overlay files (or core files when targeting `core`) to their repository sources so saves from the Alloy editor write through to source. Other staged files remain copies.
- Open all overlay files by default for a change, all core files for `core`, or only the requested staged modules when positional file args are given.
- Validate the target and requested module paths against the staged tree and reuse existing Alloy binary resolution and 6.2.0 version verification.
- Keep `model check`, including `just check`, unchanged and untargeted.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `alloy-support`: Adds a local GUI iteration workflow alongside the existing check workflow, including write-through symlinked staging for editable sources.

## Impact

- `internal/` Rust CLI: new GUI staging/launch command path; check path unchanged.
- `Justfile`: new `alloy` recipe.
- `openspec/specs/alloy-support/spec.md` after archive.
- No new dependencies beyond existing `alloy6` 6.2.0 toolchain.
