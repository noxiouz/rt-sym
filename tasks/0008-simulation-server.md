# 0008 · Serve a model and its run through a configurable endpoint

**Status** Open

**Dependencies** [0007](0007-run-lifecycle.md).

## Description

Python controls the experiment through a server process. The server owns the model and performs every integration step on the host where it runs.

## Goal

Let clients address one simulation server, control a run, and retrieve its state and samples.

## Proposed approach

A small HTTP API with JSON commands and a sample cursor is a candidate. It allows commands, snapshots, and incremental reads with a single transport. Transfer the diagram as data and address signals by their model paths. Give the controller permission to mutate its run and issue a separate read-only handle for observers. Enforce that distinction on the server. Clients can select a different server address to run the model on another machine.

## Acceptance criteria

- [ ] On one machine, start the service on a chosen loopback port, send a model, start it, and retrieve its model time and samples through that address.
- [ ] The controller can pause, edit a parameter, continue, and restart. A mutation made with the observer handle is rejected and leaves the run intact.
- [ ] An observer joining after time advances can read the current state and follow later samples from the same run. A restart is distinguishable from continuation of the previous trace.
