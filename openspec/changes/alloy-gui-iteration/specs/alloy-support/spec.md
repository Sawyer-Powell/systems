# Spec Delta

## ADDED Requirements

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
