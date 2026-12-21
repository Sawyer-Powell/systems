---
title: Fleet
---

For managing a fleet of computers via vultr for running software like my PDS, a tangled knot, etc.

```alloy
module alloy/fleet
```

High level, the fleet is a set of computers running on vultr which are running a particular nix system closure.
The difficulty in managing this system is:
1. Knowing which system closure exactly they are running
2. Versioning, upgrading and managing the shared base closure all machines use.

The shared base closure that all machines use is to be saved in vultr via a system snapshot. There
are some subsequent concerns about exactly what that snapshot and how we ensure that it accurately
is described by the system closures in this repo.

## The syncing model 

Let's start by describing what our repo holds, focusing now just on what the repo describes.
The repo, at it's tip on main, always describes exactly _one_ base closure for all of our systems.

Our repo always describes one base closure and many systems extending that base closure. Systems
are modeled as a set of closures, and have a definition in the repo. The systems we describe in
the repo always include the base closure in their closures

```alloy
sig NixClosure {}
sig System {
    system_closure: some NixClosure
}

one sig Repo {
    repo_base_closure: one NixClosure,
    repo_systems: set System
}

// All system closures contain the base closure
fact system_closures_contain_base {
    all s: Repo.repo_systems | some (s.system_closure & Repo.repo_base_closure)
}
```

Next, we define the machines that we are running in Vultr. In Vultr, we curate system snapshots and create
new images based off of those snapshots. Both the snapshots and the vultr machines are described by a potential
set or composition of nix closures. Vultr can carry many snapshots and many machines.

```alloy
sig Snapshot {
    snapshot_closure: some NixClosure
}

sig VultrMachine {
    base: some NixClosure
}

one sig Vultr {
    snapshots: set Snapshot,
    machines: set VultrMachine
}
```

We initialize our vultr system to have no snapshots and no machines.

```alloy
fact init {
    no Vultr.snapshots
    no Vultr.machines
}
```

Our first command is "publish". This is a command implemented by a program that operates on the repo's state.

```alloy
pred publish[s: Snapshot] {
    s.defines = Repo.repo_base
    s not in Vultr.snapshots
    Vultr.snapshots' = Vultr.snapshots + s
}
```
