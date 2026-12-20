# Alloy support for specificatons

What and why:

In this repo we want to support specifying the system against an alloy model. For now this alloy
model will not be used to perform any conformance testing against the implementation. The primary
purpose will be to aid in carefully designing the system. English is an imprecise tool for
specifying the behavior of software, Alloy is excellent in forcing us to think very precisely
about our systems.

The goal here is to have a living alloy model that describes _the current implementation_
our goal is not to describe every part of the system, but rather to describe systems that
need describing. The goal is to give precision where english fails to give precision. To 
offer a rigorous foundation where we feel we need it.

## Invariants

The living spec should always describe the _current_ code
- Changes to the codebase should always arrive _with changes to the model_, in the same revision, if they break the currency of the shared model
- We do not enforce a conformance oracle yet against the implementation 

The living spec does not need to be exhaustive

The living spec should be well normalized/modularized. This enables changes to 
propose new modules or replacements to existing modules without needing to restate 
the entire model.

Changes should be able to import the core spec and propose alternatives.
- In the case where refinement is possible, the core is imported and constrained
- In the case where refinement is not possible, the change can import the parts of the core
it doesn't change, and author replacements to the parts it does.

Alloy specs included in changes (via .md or .als) should be able to import the shared spec easily

> Agent note (review): `.md` only for now; see `## Decisions`.

We should support literate authoring of als specifications through .md files

Alloy specs in changes should always pass verification unless the change is explicitly marked archived

The model is the single source of truth, all changes modify that core model, 
only reimplementing parts that must be re-implemented to satisfy the change.

Revisions that author changes _never_ can modify the shared core.
- This ties into the invariant that the core always describes the current state of the code
never the desired state, changes encode the desired state.

The core model is always consistent and passes manual alloy verification.

CI setup is NOT a concern for this set of changes.

## Implementation details

> **Superseded (agent):** the stacking/diff/merge and `.md`/`.als` details below are earlier draft notes; see `## Decisions` for v1 per-change checks and `.md`-only rules.

Folder structure
```text
   alloy/
        core.md
        ... modules/policies

   openspec/
     config.yaml
     specs/                                 # current prose specs (empty baseline)
     changes/
       archive/                             # immutable ledger
       alloy-support/
         .openspec.yaml
         notes.md                           # human notes, non-schema
         proposal.md
         specs/alloy-support/spec.md        # delta requirements
         design.md
         tasks.md
         model/
           <rel>.md                         # mirrors alloy/<rel>.md for overlays

   internal/
    ... # rust based CLI program for validation/operations in repo, i.e. performing alloy checks
   
   Justfile
```
Justfiles are added to simplify command execution in repo for routine tasks, builds, etc

Toolchain will be on alloy 6.2.0

The rust based CLI program will be a simple rust binary that we compile and install.
It should be dead simple, for now just supporting some very basic commands:

- `model check`: 
    - Runs alloy 6 on the core model and all non archived changes that declare alloy specs 
    - Alloy specs in changes/[change-name]/model are run as if they exist in the root
      `alloy` folder in the repo
    - Any files in changes that match the rel path of files in `alloy` are overridden by change
      this is what allows changes to supersed modules in the core spec
    - Changes can change the same file in the core each change independently is diffed
      with the file in the core, those diffs are then stacked to produce a merged file.
      Similar to how systems like git handle merges. Check fails if there is a merge conflict.
      Machine checking the spec is what surfaces semantic merge conflicts.
    - model check really then takes the core changes, takes the proposed changes, compiles
      a new model doing file diffing in a .gitignored folder, then runs normal alloy over
      it. 

## Decisions (agent authored/maintained, checkmarks indicate author has reviewed and approved model decisions)

### `model check` v1 semantics

- [x] **Per-change independent checks (no stacking).** `model check` verifies:
  1. the core `alloy/` staged alone, and
  2. each non-archived change that declares Alloy specs, staged as `core + that change's overlay`.

  Active changes are not stacked, diffed against each other, or merged together in v1.
  Archived changes are skipped/immutable. If cross-change stacking is added later, it should
  use `git merge-file`/`diff3` (or equivalent) rather than a custom merge implementation.

    - [x] TODO(sawyer): Should use a simple small rust crate here, not shell out ideally.
    - Modification (agent): v1 performs no stacking/diff/merge at all, so no shell-out or merge code is needed. If cross-change stacking is added later, prefer a small Rust crate over shelling out.

- [x] **Full module replacement, not patches.** A change authors complete replacement files for the
  modules it changes (or new modules). No fragment/patch syntax. Core modularity keeps replaced
  modules small.

- [x] **Overlay path mapping.** Change-local `openspec/changes/<id>/model/alloy/<rel>` maps to
  repo-root `alloy/<rel>`. The runner stages the core `alloy/` tree, copies change-local files
  over matching paths (new paths are added), and runs Alloy from the staging root. Module
  declarations keep their final repo-relative names (`module alloy/...`) so imports resolve
  unchanged in the staged tree.

    - [x] NOTE(sawyer): No, `openspec/changes/<id>/model/alloy/<rel>` should instead just be `openspec/changes/<id>/model/<rel>`
    - Modification (agent): Change-local model files live at `openspec/changes/<id>/model/<rel>` (no extra `alloy/` segment) and map directly to repo-root `alloy/<rel>`; e.g. `model/core.md` overrides `alloy/core.md`. The original text above is superseded.
    - Modification (agent, review): Only `.md` sources are accepted for now; `.als` files fail the check. Every source must declare `module alloy/<rel>` matching its staged path (without `.md`); mismatches and duplicate module names fail before Alloy runs.
    - Modification (agent, simplification): Drop module-declaration/path and duplicate-module validation; only reject `.als` by extension and let Alloy report import/syntax failures. Docs move outside `alloy/` (`docs/alloy.md`) so every staged `.md` is a model source.

- [x] **Staging isolation.** `model check` uses a gitignored staging directory, recreated per
  core/change check; the source tree is never mutated and analyzer outputs/staging are not
  committed.

    - Modification (agent, review): The staging directory is `.alloy-check/` at the repo root.

- [x] **Command entrypoints.** In each staged tree, run every `.md`/`.als` source that declares
  `run`/`check` commands (pure module files are skipped). Duplicate module declarations are a
  check failure. Both native Alloy Markdown (YAML header + ```alloy blocks) and `.als` are
  supported directly by Alloy 6.2.0; no markdown extraction step.

    - Modification (agent, review): Only `.md` files; parse `alloy` fenced blocks for top-level `run`/`check` command paragraphs (ignore prose/comments); fail targets with zero command entrypoints, duplicate module declarations, or `.als` sources.
    - Modification (agent, simplification): Drop command-entrypoint discovery, zero-command failure, and custom Alloy/module parsing; run `alloy6 exec` on every staged `.md` file from the staging root and let Alloy handle pure modules/default behavior.

- [x] **Result classification.** Alloy CLI exit status alone is insufficient (it exits 0 even
  when a check finds a counterexample). The runner parses per-command results/receipt and
  compares them to the command's `expect` annotation (defaults: `check` expects no
  counterexample, `run` expects an instance). Intentional counterexamples must be annotated
  with `expect`. Unexpected counterexample, unexpected UNSAT, parse/compile error, duplicate
  module, or missing Alloy binary fails the run with nonzero exit; report per-core/change
  results.

    - Modification (agent, review): Require explicit `expect` on every command; rely on Alloy 6.2.0's native exit status/stderr for enforcement; relay diagnostics directly and drop default/receipt reclassification.
    - Modification (agent, simplification): Keep only a minimal source scan to reject missing `expect`; remove the mini Alloy tokenizer and use `clap` for CLI args.
    - Modification (agent, simplification 2): Drop the source scan entirely to eliminate Alloy content checks; explicit `expect` is documented authoring convention and Alloy natively enforces it when present. `model check` relays Alloy exit/output only.

- [x] **CLI/tooling scope.** v1 Rust binary (`internal/`) only implements `model check`.
  Toolchain is Alloy 6.2.0 (`nixpkgs#alloy6`); Justfile provides the routine build/check
  entrypoint. CI configuration is out of scope for this change; checks are manual/local.

    - Modification (agent, review): Runner resolves Alloy from `ALLOY_BIN` or `PATH`, verifies version 6.2.0, and the Justfile recipe is `just model-check`.
    - Modification (agent, review 2): Justfile recipes simplified to generic `lint`, `check`, and `test`; model checking is `just check`.
    - Modification (agent, simplification): Use the established `clap` crate for the small Rust CLI; keep implementation limited to target discovery, staging, minimal `expect` guard, and Alloy process relay.

- [x] **Initial scope.** This change delivers conventions, tooling, and a minimal smoke fixture
  proving literate imports, module overlay, and pass/fail classification. No real system
  domain model content is added yet.
