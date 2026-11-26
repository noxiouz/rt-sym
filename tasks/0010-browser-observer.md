# 0010 · Observe a running model from a browser

**Status** Open

**Dependencies** [0008](0008-simulation-server.md).

## Description

A browser on the user's laptop can join an existing Python-controlled run to watch the simulation and compare signals.

## Goal

Show the live state and traces of the selected run while Python retains control.

## Proposed approach

Accept the server endpoint and observer handle, read the run snapshot, then follow its sample cursor. Draw the selected signals on a shared simulation-time axis and use the server's run state to display pause or restart. The page needs only the observer handle. Its rendering cadence can vary independently of numerical stepping.

## Acceptance criteria

- [ ] Attach while the run is underway and display the current model time and value of a named block. At matching sample times, the reference and measured-position traces match the server values.
- [ ] A pause from the controller stops the advance of the plotted time. Continue extends the trace, and restart displays a fresh trace beginning at zero.
- [ ] The page connects to the supplied loopback address and port. It uses the observer handle for its requests, and a run mutation attempted with that handle is rejected by the server.
