# Design

## Context

See `proposal.md` - Why. Today `internal/` exposes only `model check`, which recreates `.alloy-check/`, copies core and one change overlay under `.alloy-check/<target>/alloy/`, and runs `alloy6 exec` per `.md`. `alloy6 gui <paths...>` opens each path as a GUI tab (its `SimpleGUI` constructor loops over all args); running from the staging root keeps `module alloy/...` imports resolving against the staged tree. `stage_target` deletes all of `.alloy-check/` per invocation.

## Goals / Non-Goals

**Goals:**

- Add GUI staging/launch through the existing `internal` CLI and a `just alloy` recipe.
- Let GUI editor saves write through to the selected source files (change overlays, or core when targeting `core`).
- Reuse alloy resolution, 6.2.0 verification, and staging layout.

**Non-Goals:**

- Targeted `just check` / `model check <target>`; check remains all-targets.
- Syncing files newly created inside the Alloy GUI back into source.
- Live restaging while a GUI is open, file watching, or auto-reload.
- Changing `model check` semantics or `.alloy-check` location/gitignore.

## Decisions

- **CLI shape**: add `model gui <target> [files...]` (`target` is a change id or literal `core`; `files` are optional args). Alloy resolution and version verification reuse the existing helpers. Unknown target/file -> nonzero error listing valid targets or available staged modules.
  - Alternative: shell logic in `Justfile`. Rejected: duplicating target discovery, stage layout, and alloy resolution in shell.
- **Symlinked staging for GUI**: parameterize staging so GUI staging creates symlinks for editable sources and copies dependencies. For a change target, overlay sources are symlinked to `openspec/changes/<id>/model/<rel>` and core sources are copied. For `core`, all core sources are symlinked. Check staging keeps copying all sources, preserving the existing isolation requirement.
  - Alternative: copy all files and copy back on exit. Rejected: brittle ownership detection and partial save/window-close loses changes.
- **Launch from staging root**: spawn `alloy6 gui` with cwd `.alloy-check/<target>/` and args `alloy/<rel>.md`. Default file set is all staged overlay modules for a change, all core modules for `core`; explicit args must be repo-relative under `alloy/` and exist in the staged tree.
- **Foreground execution**: `just alloy` blocks until the GUI process exits, preventing a later invocation from deleting `.alloy-check/` under an open GUI. No detach/background mode.
- **Staging reuse**: GUI staging recreates `.alloy-check/<target>/` using the same staging root and cleanup behavior as `check_target`. Staging all targets remains check-only.

## Risks / Trade-offs

- [Alloy GUI save replaces symlink instead of writing target] -> Verify save-through on first manual use; if Java does atomic rename, change GUI staging to hardlinks or write-then-copy-back and update design.
- [Files created inside the GUI editor stay in staging] -> Documented non-goal; create new modules in source first, then run `just alloy`.
- [Running GUI while another `just check`/`just alloy` runs deletes staging] -> Same `.alloy-check/` root is already single-run; foreground execution prevents the same-terminal race, docs note not to run concurrently.
- [Symlinked core during `core` target can be edited accidentally] -> Intentional for core iteration; save-through is the point.

## Migration Plan

Additive command and staging mode; no data or state migration. Rollback removes the `model gui` subcommand, `just alloy` recipe, and the added spec requirement.
