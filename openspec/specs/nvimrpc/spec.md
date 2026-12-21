# nvimrpc Specification

## Purpose

Let Pi sessions work in a live Neovim buffer on couchtop or the MacBook through one authenticated WebSocket connection, with native agent tools, visible agent marks, and range-constrained prompts from Neovim selections.

## Requirements

### Requirement: Authenticated Neovim Attach

A `sawyer.nvimrpc` Pi Roam plugin SHALL serve a public WebSocket route at `/x/sawyer.nvimrpc/attach`. Each Neovim instance SHALL connect outbound with `Authorization: Bearer <token>` matching `~/.config/pi/nvimrpc.json`; mismatches SHALL be closed and unknown. The plugin SHALL track attached instances in memory and remove them on disconnect.

#### Scenario: Matching token attaches

- **WHEN** Neovim connects with the configured Bearer token
- **THEN** the plugin accepts the upgrade, records the instance, and handles requests until close

#### Scenario: Wrong token refused

- **WHEN** a connection presents a missing or wrong token
- **THEN** the plugin closes it without registering an instance

#### Scenario: Disconnect cleans up

- **WHEN** an attached Neovim connection closes
- **THEN** its instance and any active prompt constraints are removed, and Neovim clears its nvimrpc extmarks

### Requirement: API-Only Buffer Operations

The plugin SHALL provide agent tools `read`, `write`, `edit`, `save`, `info`, `lock`, `unlock`, `locks`, `attach`, and `detach` under the `sawyer.nvimrpc.tools` switches, acting on attached instances. All buffer changes SHALL use Neovim APIs (no keystrokes, no cursor moves, no mode changes). Target buffers resolve by buffer number, open path, or the session's active prompt; unopened paths SHALL error with open buffers listed and never auto-open.

#### Scenario: Read numbered lines

- **WHEN** an agent reads an attached buffer range
- **THEN** the tool returns numbered lines from `nvim_buf_get_lines`

#### Scenario: Edit requires unique matches

- **WHEN** `edit` receives `oldText` that is missing or occurs more than once
- **THEN** the tool errors and changes nothing

#### Scenario: Edit applies atomically

- **WHEN** all `oldText` entries match uniquely and do not overlap
- **THEN** all replacements apply in one Lua call with `nvim_buf_set_text` (from the end so offsets stay valid) and the result reports the replacements

#### Scenario: Save explicit

- **WHEN** an agent saves a buffer
- **THEN** `:write` runs in that buffer via `nvim_buf_call`, and other edits leave the file unsaved

#### Scenario: Unopened path fails clearly

- **WHEN** a tool targets a path not open in any attached instance
- **THEN** it errors and lists the open buffers

### Requirement: Visible Soft Locks

The plugin SHALL let agents create, list, and clear soft extmark locks in the `agent` namespace: a highlight over the range and a virtual-text label (optional sign), with no text change and no cursor movement. Locks SHALL carry an id, owner/session, label and range, expire by TTL, and be cleared by explicit unlock or connection close. Sawyer SHALL still be able to type anywhere, including inside locked ranges.

#### Scenario: Lock draws marks

- **WHEN** an agent locks a line range with a label
- **THEN** Neovim shows the highlight and label extmarks and `locks` lists the lock

#### Scenario: Lock clears

- **WHEN** the lock is unlocked, its TTL expires, or the connection closes
- **THEN** its extmarks disappear

### Requirement: Neovim Commands

The Lua client SHALL provide :NvimrpcConnect <ws-url> <token>, :NvimrpcStatus, :NvimrpcUnlock, and :NvimrpcDisconnect. Neovim SHALL NOT pick a Pi session in its UI; the bound session is chosen from the agent side.

#### Scenario: Connect saves state

- **WHEN** :NvimrpcConnect <ws-url> <token> runs
- **THEN** the URL and token are saved locally and the client connects

#### Scenario: Status shows bound session

- **WHEN** :NvimrpcStatus runs
- **THEN** it reports connection state, instance name, and the bound Pi session (or none)

### Requirement: Agent-Side Session Binding

A Pi session SHALL bind itself to an attached Neovim instance from the agent side: explicitly with the `attach` tool, or automatically on its first targeted buffer/lock operation against an unbound instance. The plugin SHALL track one bound session per Neovim connection and notify Neovim of binding changes; `detach` SHALL release the session's binding.

#### Scenario: Explicit attach

- **WHEN** a session calls `attach` for an attached instance
- **THEN** that instance is bound to the session and Neovim receives the binding update

#### Scenario: Auto-bind on first use

- **WHEN** a session calls a targeted buffer or lock tool on an unbound instance
- **THEN** the instance is bound to that session before the operation runs

#### Scenario: Detach releases binding

- **WHEN** the bound session calls `detach`
- **THEN** the instance becomes unbound and Neovim prompts no longer route to that session

### Requirement: Visual Prompt Flow

A visual-mode keymap SHALL send the selected range, text, file path, and prompt to the plugin; Neovim SHALL NOT send a session id. The plugin SHALL route the prompt to the instance's bound session, reject it if no session is bound, the session is busy, or that Neovim/session already has an active prompt; otherwise it SHALL create a constraint lock, send plugin-authored input, and poll until completion.

#### Scenario: Prompt creates range constraint

- **WHEN** Sawyer submits a visual-selection prompt on a bound instance to an idle session
- **THEN** a constraint lock exists over the selection and the prompt appears in the bound session

#### Scenario: Unbound prompt rejected

- **WHEN** no Pi session is bound to that Neovim instance
- **THEN** the prompt is rejected without creating a lock

#### Scenario: Busy or active prompt rejected

- **WHEN** the bound session is working or that Neovim already has an active Neovim prompt
- **THEN** the prompt is rejected and no new constraint is created

#### Scenario: Completion unlocks

- **WHEN** the session becomes idle after the prompt or times out
- **THEN** the constraint lock is removed and the active prompt is cleared

### Requirement: Range-Constrained Edits

While a session has an active visual prompt on an instance and buffer, its `edit` calls SHALL apply only when every match lies within the constraint extmark's current range, and its `write` calls SHALL be rejected. Other sessions and buffers SHALL be unaffected. Sawyer's own edits remain allowed and move the extmark with the text.

#### Scenario: In-range edit allowed

- **WHEN** the constrained session edits text wholly inside the selection
- **THEN** the edit succeeds

#### Scenario: Out-of-range edit rejected

- **WHEN** the constrained session's edit or write touches anything outside the selection
- **THEN** the call errors and the buffer is unchanged

### Requirement: Minimal Neovim Setup and Skill

Neovim SHALL load one self-contained `nvimrpc.lua` from its `plugin/` directory; no other Neovim dependency is required. A `nvimrpc` skill SHALL describe the conventions: API edits only, match content not line numbers, verify by reading back, lock before multi-edit stretches, unlock when done, and expect Sawyer to be typing.

#### Scenario: One file client

- **WHEN** Neovim starts with `plugin/nvimrpc.lua` present
- **THEN** the client reconnects from saved state without further configuration

#### Scenario: Skill present

- **WHEN** agents look up the `nvimrpc` skill
- **THEN** its conventions are available at `~/.agents/skills/nvimrpc/SKILL.md`
