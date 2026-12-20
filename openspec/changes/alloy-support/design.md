# Design

## Context

See `proposal.md` for motivation. The repo is a `jj`-managed NixOS/nix-darwin flake using OpenSpec 2.4.1 with the default `spec-driven` schema. Today it has no `alloy/` model, `internal/` Rust CLI, `Justfile`, or CI configuration; `openspec/specs/` is empty. Alloy 6.2.0 is available from nixpkgs as `alloy6`, and Alloy natively parses Markdown files with YAML front matter and `alloy` fenced blocks.

## Goals / Non-Goals

**Goals:**

- Provide a selective, modular, literate living Alloy model of current implemented behavior, authored as `.md` files only for now.
- Let changes propose `.md` module replacements or additions under their own directory without touching the shared core.
- Keep the runner deliberately small: stage core + overlay in `.alloy-check/`, invoke native Alloy, relay diagnostics/exit status, and use `clap` for CLI arguments.
- Provide a local `just check` command runnable without CI.

**Non-Goals:**

- Implementation conformance checking against code.
- `.als` source support for now.
- Cross-change stacking, diffing, or merging of active proposals.
- Parsing or validating Alloy source contents, receipts, or command outputs (including explicit `expect` presence; that is documented authoring convention).
- Enforcing that active-change revisions leave shared core untouched (review/convention only, not checked by `model check`).
- Automatically updating the shared core or archiving changes.
- CI setup, editor/agent integrations, or exhaustive system modeling.

## Decisions

### Living model layout and module convention

- Shared core lives under `alloy/`; changes live under `openspec/changes/<id>/model/`.
- All model sources are native Alloy Markdown `.md` files; `.als` files are rejected by a simple extension check.
- `openspec/changes/<id>/model/<rel>.md` maps directly to staged `alloy/<rel>.md`. Matching paths replace core files; new paths add modules.
- Module declarations/imports are left to Alloy; the runner performs no content validation.
- Documentation such as `docs/alloy.md` lives outside `alloy/` so every `.md` under `alloy/` is a model source.

### Full module replacement

- A change authors complete replacement files for modules it changes.
- Rationale: matches Alloy's module granularity and keeps the runner simple; core modularity keeps replacement files small.
- Alternative considered: patch/fragment syntax (rejected for v1: custom parser/merge complexity and unclear Alloy semantics).
- Note: if cross-change stacking is added later, prefer a small Rust crate over shelling out; v1 performs no stacking/diff/merge.

### Independent per-change checks

- `model check` checks core alone and each active change independently as `core + overlay`.
- Target discovery selects every non-archived change with a non-empty `model/` directory before `.md` validation, so `.als`-only changes fail rather than being silently skipped.
- Active changes are never stacked or merged; archived changes are skipped.
- Rationale: avoids conflating alternative proposals and keeps v1 free of merge logic.

### Staging isolation

- For each target, recreate gitignored `.alloy-check/`, stage the core `alloy/` tree at `.alloy-check/<target>/alloy/`, overlay change files, and run Alloy with the staging target as the root.
- Source tree is never mutated; staging/analyzer outputs are gitignored and not committed.
- Rationale: avoids modifying shared core and guarantees module resolution matches repo-root layout.

### Minimal Rust CLI and toolchain

- Implement a small Rust binary under `internal/` with one command: `model check`, using `clap` for argument parsing.
- Resolve the Alloy executable from `ALLOY_BIN` or `PATH`, verify its version is 6.2.0, and report a clear error when missing or mismatched.
- Expose generic `lint`, `check`, and `test` recipes through a root `Justfile`; `just check` runs model checking.
- Enforce no unsafe code via clippy (`just lint`: `cargo clippy --all-targets -- -D unsafe_code`) rather than source attributes; follow the Google rust-skills unsafe-review requirements by having no unsafe surfaces.
- Rationale: a standard CLI library removes hand-rolled argument handling; the rest of the runner is filesystem staging plus process invocation and status relay.
- Alternative considered: shell script only (rejected: target discovery/overlay/error reporting are cleaner in Rust); full custom parser (rejected as unnecessary complexity).
- CI configuration is explicitly out of scope; checks run manually/locally.

### Native Alloy execution

- Stage core and overlays, then invoke `alloy6 exec` on every staged `.md` file from the staging root; let Alloy write its analyzer outputs inside the hidden staging directory.
- Relay Alloy stdout/stderr and exit status per target. Do not parse receipts/JSON, source contents, or classify SAT/UNSAT outcomes.
- Drop custom command-entrypoint discovery, zero-command-target failure, YAML/module parsing, duplicate-module detection, module-declaration/path validation, and source-level `expect` scanning; Alloy natively handles syntax, imports, and expectation enforcement when `expect` is declared. Pure modules may execute with Alloy's normal default behavior.
- Rationale: Alloy is the parser and checker; the runner should stay a thin overlay/execute wrapper.

### Expectations convention

- Authors include explicit `expect 0`/`expect 1` on commands so Alloy natively fails mismatches; this is documented in `docs/alloy.md`.
- The runner does not inspect or reject missing `expect`; unannotated commands follow Alloy's normal exit behavior. This is accepted to keep the runner free of Alloy source parsing.

## Risks / Trade-offs

- **Bounded analysis is not proof** -> Document that passing checks means no counterexample within declared scope; do not claim proof or conformance.
- **Unannotated commands may pass** -> Document explicit `expect` convention; without it, Alloy may exit zero on a found counterexample.
- **Full replacement may drift from core** -> Keep modules small/normalized and review overlays; overrides only include intended changed modules.
- **Independent checks miss cross-change conflicts** -> Deferred by design; future stacking can add compatibility checks, preferably via a small Rust crate.
- **Alloy Markdown/module path pitfalls** -> Let Alloy surface syntax/import errors; tests cover literate overlays/imports.
- **Pure module files run with Alloy default command** -> Accepted trade-off for removing entrypoint parsing; hidden staging keeps outputs isolated.
- **Alloy toolchain variation** -> Resolve `ALLOY_BIN`/`PATH`, verify 6.2.0, and test missing-toolchain failure.
- **Unsafe code enforcement** -> `just lint` denies `unsafe_code` via clippy; source files carry no `forbid` attributes.
- **Manual checks may be skipped** -> Accepted scope; CI integration is explicitly out of scope.

## Migration Plan

No existing behavior or data is migrated. The change is additive; rollback removes `alloy/`, `docs/alloy.md`, `internal/`, `Justfile`, the gitignore entries, and this change's specs after archive.
