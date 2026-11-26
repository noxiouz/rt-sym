# 0009 · Build and run diagrams from headless Python

**Status** Open

**Dependencies** [0008](0008-simulation-server.md).

## Description

A terminal script must support the complete experiment, from constructing a diagram to checking numeric results.

## Goal

Provide a Python API for graph construction, persistence, run control, and access to sampled signals.

## Proposed approach

Provide model-building operations for definitions, subsystem instances, block parameters, and connections. Submit the resulting document to the configured server endpoint and return a controller handle for run commands and time-stamped reads. Keep numerical evaluation on the server. Expose an observer handle that a separate client can use to follow the run.

Accept an HTTP server URL or, on Unix, a `socket_path` for the local listener. Both transports use the [same HTTP API](../docs/http-api.md). A browser observer connects through the TCP listener when the server offers both transports.

## Acceptance criteria

- [ ] A terminal script creates an integrator driven by 2, saves and reloads the diagram, connects to a supplied loopback address, and obtains 6 at 3 s within 0.000001.
- [ ] A script defines one subsystem, places two instances, and retrieves each instance's signals by its own path.
- [ ] The script can pause, change a parameter, continue, and retrieve matching model-time and signal samples with the graphical clients closed.
- [ ] On Unix, the script can submit and control a run through a supplied local socket path.
