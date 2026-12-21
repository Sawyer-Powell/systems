# alloy-support Specification

## Purpose

Provide a selective, machine-checkable living Alloy model for the repository and a manual check command that verifies the core model and model overlays proposed by active changes.

## Requirements

### Requirement: Living Core Model

The repository SHALL maintain a living Alloy model under `alloy/` describing current implemented behavior where precision is needed. The model MAY be non-exhaustive and SHALL be modularized so changes can reuse stable modules and replace only affected modules.

#### Scenario: Core provides reusable modules

- **WHEN** a subsystem is modeled under `alloy/`
- **THEN** changes can import or reference its modules without copying unrelated definitions

#### Scenario: Core tracks current implementation

- **WHEN** an implementation revision changes behavior covered by the shared model
- **THEN** the same revision updates the affected `alloy/` modules to describe current behavior

### Requirement: Literate Markdown Sources Only

All shared and change model sources SHALL be native Alloy Markdown `.md` files. `.als` files SHALL be rejected by `model check`, and no separate extraction step is required.

#### Scenario: Markdown source accepted

- **WHEN** a staged model source is a `.md` file
- **THEN** Alloy 6.2.0 parses and checks it directly from the staged tree

#### Scenario: Plain Alloy source rejected

- **WHEN** a `.als` file appears under `alloy/` or a change's `model/` directory
- **THEN** `model check` fails that target

### Requirement: Change-Local Model Overlays

A change SHALL author proposed model files at `openspec/changes/<id>/model/<rel>.md`. For checking, the runner SHALL stage the core `alloy/` tree and replace matching `alloy/<rel>.md` paths with change-local files, adding paths that do not exist in core.

#### Scenario: Matching path replaces core module

- **WHEN** a change contains `model/core.md` and the core contains `alloy/core.md`
- **THEN** the staged tree uses the change file at `alloy/core.md` instead of the core file

#### Scenario: New path adds module

- **WHEN** a change contains `model/extra.md` and the core has no `alloy/extra.md`
- **THEN** the staged tree includes the change file at `alloy/extra.md`

### Requirement: Independent Core and Active Change Checks

`model check` SHALL verify the shared core alone and each non-archived change with files under its `model/` directory independently as core plus that change's overlay. It SHALL NOT stack, diff, or merge multiple active changes, and SHALL skip archived changes.

#### Scenario: Core checked alone

- **WHEN** `model check` runs
- **THEN** the shared `alloy/` tree is checked without any change overlay

#### Scenario: Active change checked independently

- **WHEN** an active change has `.md` files under its `model/` directory
- **THEN** `model check` checks core plus that change's overlay without applying other active changes

#### Scenario: Active changes touching the same module do not conflict

- **WHEN** two active changes each replace the same core module differently
- **THEN** each is checked against the core in its own run and neither is merged with the other

#### Scenario: Archived change skipped

- **WHEN** a change is under `openspec/changes/archive/`
- **THEN** `model check` does not execute or validate its Alloy sources

### Requirement: Isolated Staging

`model check` SHALL recreate a gitignored `.alloy-check/` staging directory at the repo root for each check, SHALL NOT mutate the source tree, and SHALL NOT commit staging or analyzer output files.

#### Scenario: Staging directory recreated per check

- **WHEN** `model check` starts a core or change check
- **THEN** it recreates `.alloy-check/` for that target

#### Scenario: Source tree remains unmodified

- **WHEN** `model check` stages core and overlay files and runs Alloy
- **THEN** it leaves the repository's tracked source files unchanged

### Requirement: Native Alloy Execution

For each staged target, `model check` SHALL invoke Alloy 6.2.0 on every staged `.md` file from the staging root and relay Alloy's stdout, stderr, and exit status. It SHALL NOT parse or validate Alloy source contents, receipts, or command output.

#### Scenario: Staged Markdown files executed

- **WHEN** a target tree is staged under `.alloy-check/`
- **THEN** Alloy 6.2.0 executes each staged `.md` model source and the runner relays its output and exit status

#### Scenario: Alloy diagnostics relayed

- **WHEN** Alloy reports a parse, compile, or expectation failure
- **THEN** its diagnostics are shown unchanged and the target fails

#### Scenario: Expectation mismatch fails natively

- **WHEN** a command declares `expect` and Alloy's result differs from that expectation
- **THEN** Alloy 6.2.0 exits nonzero, and `model check` relays the diagnostic and fails

#### Scenario: Expected counterexample passes

- **WHEN** a `check` command declares `expect 1` and Alloy finds a counterexample
- **THEN** Alloy exits zero and `model check` reports success for that target

#### Scenario: Pure module sources tolerated

- **WHEN** a staged `.md` file contains no explicit commands
- **THEN** Alloy executes it with its normal default behavior; the runner does not reject it

### Requirement: Check Failure Reporting

`model check` SHALL exit nonzero on any Alloy failure, `.als` source, or missing Alloy toolchain, and SHALL report results per checked core or change target.

#### Scenario: Failure identifies target

- **WHEN** a core check or a specific change check fails
- **THEN** `model check` exits nonzero and reports which target failed with Alloy diagnostics

#### Scenario: Missing Alloy toolchain fails

- **WHEN** Alloy 6.2.0 is unavailable
- **THEN** `model check` fails with a clear error and nonzero exit

### Requirement: Manual Local Tooling

The repository SHALL expose model checking through a routine `Justfile` command (`just check`) and SHALL use Alloy 6.2.0. The workflow SHALL NOT require CI configuration, and SHALL NOT act as an implementation conformance oracle.

#### Scenario: Local check command

- **WHEN** a user runs `just check` locally
- **THEN** the core and active change checks run without CI

#### Scenario: Implementation drift does not affect model check

- **WHEN** implementation code diverges from the Alloy model without changing the model
- **THEN** `model check` still evaluates only Alloy model consistency and expectations, not code conformance

### Requirement: GUI Iteration Command

The repository SHALL expose a local `just alloy <change-id|core> [file...]` command that stages the selected target and launches Alloy 6.2.0's GUI from the staging root. It SHALL run in the foreground until the GUI exits and SHALL NOT change `model check` behavior.

#### Scenario: Open change model in GUI

- **WHEN** a user runs `just alloy <change-id>`
- **THEN** core plus that change's overlay are staged under `.alloy-check/<change-id>/`, and Alloy's GUI opens from that staging root

#### Scenario: Open core model in GUI

- **WHEN** a user runs `just alloy core`
- **THEN** the shared core is staged under `.alloy-check/core/`, and Alloy's GUI opens from that staging root

#### Scenario: Invalid target or file fails

- **WHEN** the target or a requested staged module does not exist
- **THEN** the command fails nonzero and lists the valid choices without launching the GUI

### Requirement: Write-Through Source Staging for GUI

GUI staging SHALL symlink editable source files to their repository originals so saves from the Alloy editor update source. Change overlays SHALL be symlinked to `openspec/changes/<change-id>/model/<rel>`; core files SHALL be copied for change targets and symlinked for the `core` target.

#### Scenario: Change overlay edit writes source

- **WHEN** a user edits a staged overlay file in the Alloy GUI and saves
- **THEN** the matching `openspec/changes/<change-id>/model/<rel>` source file is updated

#### Scenario: Change target leaves shared core untouched

- **WHEN** a user saves a staged file for a change target that came from the shared core
- **THEN** only the staged copy changes and `alloy/` sources remain unmodified

#### Scenario: Core target edit writes source

- **WHEN** a user edits a staged core file in the Alloy GUI and saves
- **THEN** the matching `alloy/<rel>` source file is updated

### Requirement: GUI File Selection

With no file arguments, the GUI SHALL open all overlay files for a change target or all core files for the `core` target. With file arguments, the GUI SHALL open only the specified repo-relative paths under `alloy/`.

#### Scenario: Default files opened

- **WHEN** a user runs `just alloy <change-id>` without file arguments
- **THEN** every staged overlay file for that change opens in the GUI

#### Scenario: Specific modules opened

- **WHEN** a user runs `just alloy <change-id> core.md sub/part.md`
- **THEN** only staged `alloy/core.md` and `alloy/sub/part.md` open in the GUI
