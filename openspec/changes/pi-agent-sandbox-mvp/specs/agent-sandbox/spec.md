# agent-sandbox Specification

## Purpose

Confine Pi coding tools in local sessions so an agent cannot read or modify files outside the conversation's folder, see the user's home environment, or reach the network through `bash`.

## ADDED Requirements

### Requirement: Sandboxed Local Bash

A local session's `bash` tool calls SHALL run inside an unprivileged sandbox mounted with only the session folder writable, `/tmp` as an ephemeral tmpfs, no home directory, a cleared environment, and no network access.

#### Scenario: Command runs in the folder only

- **WHEN** an agent runs `bash` in a session located under `/home/sawyer`
- **THEN** the command executes inside the sandbox with the session folder as its working directory and writable, and no path under `/home/sawyer` outside that folder is visible

#### Scenario: Network is unavailable

- **WHEN** a sandboxed command attempts outbound network access
- **THEN** the connection fails

#### Scenario: Sandbox failure never falls back to the host

- **WHEN** the sandbox wrapper cannot start or refuses the workspace
- **THEN** the `bash` call fails and the command does not run on the host

### Requirement: File Tool Confinement

In a local session, `read`, `write`, and `edit` calls SHALL be refused unless the target path, after resolving relative paths and symbolic links, lies inside the session folder.

#### Scenario: Relative path inside the folder

- **WHEN** the agent reads or writes a relative path that resolves inside the session folder
- **THEN** the call is allowed

#### Scenario: Path outside the folder refused

- **WHEN** the agent asks to read, write, or edit a path outside the session folder, including one reached through `..`, `~`, or a symbolic link
- **THEN** the call is blocked with a message naming the session-folder boundary

### Requirement: Non-Local Sessions and Other Tools Unchanged

The sandbox SHALL NOT rewrite or block tool calls in sessions whose folder is not under `/home/sawyer` (remote machines), and SHALL leave non-coding tools (plugin and MCP tools) unchanged.

#### Scenario: Remote machine session passes through

- **WHEN** a session's folder is outside `/home/sawyer`
- **THEN** its coding tool calls are not rewritten or blocked by the sandbox

#### Scenario: Plugin tool calls pass through

- **WHEN** an agent calls a plugin or MCP tool such as Exa or ytcurate
- **THEN** the call is not rewritten or blocked by the sandbox
