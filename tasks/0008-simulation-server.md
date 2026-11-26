# 0008 · Serve a model and its run through a configurable endpoint

**Status** Done

**Dependencies** [0007](0007-run-lifecycle.md).

## Description

Python controls the experiment through a server process. The server owns the model and performs every integration step on the host where it runs.

## Goal

Let clients address one simulation server, control a run, and retrieve its state and samples.

## Proposed approach

Use a versioned HTTP JSON API with a configurable listen address and a loopback default. Upload the existing checked model document as data, configure the step size, and create a run at time zero. Return separate controller and observer credentials for the same run. Both can read snapshots and samples. Only the controller can start or resume stepping, pause, edit parameters, or restart. Use qualified instance paths and member names to address signals and parameters.

On Unix, offer a local Unix-domain socket for the same API. The server can listen on the socket alone or expose both the socket and TCP against the same run store. Browsers use the HTTP URL of the TCP listener. Refuse occupied socket paths and clean up the server's own socket on orderly shutdown.

Run integration on the server between requests. Schedule a bounded number of accepted steps per start or resume command, and release the run lock at each accepted boundary so pause commands and observer reads can interleave. Record stepping failures and stop advancing at the prior accepted boundary. Return trace pages with a generation and next sample index. After a restart, tell a reader holding an older generation to begin again at index zero. Use the [simulation HTTP API](../docs/http-api.md) for request and response fields, errors, and a reproducible loopback invocation.

## Acceptance criteria

- [x] On one machine, start the service on a chosen loopback port, send a model, start it, and retrieve its model time and samples through that address.
- [x] The controller can pause, edit a parameter, continue, and restart. A mutation made with the observer handle is rejected and leaves the run intact.
- [x] An observer joining after time advances can read the current state and follow later samples from the same run. A restart is distinguishable from continuation of the previous trace.
- [x] Over the HTTP API, a fixed run of 3,000 steps of 0.001 s drives an integrator with constant input 2 to output 6 within 0.000001. The client can retrieve the accepted sample at that step independently of request timing.
- [x] On Unix, exercise the API through a socket-only process, then create and control a run over a Unix socket and observe that same run over TCP in dual-listener mode. Startup preserves occupied paths, and orderly shutdown removes the socket created by the server.
