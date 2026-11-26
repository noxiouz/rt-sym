# 0010 · Observe a running model from a browser

**Status** Done

**Dependencies** [0008](0008-simulation-server.md) and [0009](0009-python-client.md) for the browser handoff and end-to-end checks.

## Description

A browser on the user's laptop can join an existing Python-controlled run to watch the simulation and compare signals.

## Goal

Show the live state and traces of the selected run while Python retains control.

## Proposed approach

Accept the server endpoint and observer handle, read the run snapshot, then follow its sample cursor. Draw the selected signals on a shared simulation-time axis and use the server's run state to display pause or restart. The page needs only the observer handle. Its rendering cadence can vary independently of numerical stepping.

Serve the observer and its assets from the same origin as the simulation HTTP API. Enter the Python run's ID and observer credential in the page. Keep the credential in memory and send it only in the Authorization header. Poll live observations and page through accepted samples with the generation and next index. Replace plotted history when the trace generation changes and keep live values separate from the accepted plot.

Display the named continuous states in the live observation, including states that a block does not expose as an output. Use the same qualified paths as the API. Trace plots continue to show recorded output signals.

Use the [browser verification procedure](../docs/browser-observer.md#verify-in-a-browser) with a real Python-controlled run.

## Acceptance criteria

- [x] Attach while the run is underway and display the current model time and value of a named block. At matching sample times, the reference and measured-position traces match the server values.
- [x] A pause from the controller stops the advance of the plotted time. Continue extends the trace, and restart displays a fresh trace beginning at zero.
- [x] The page connects to the supplied loopback address and port. It uses the observer handle for its requests, and a run mutation attempted with that handle is rejected by the server.
- [x] In a browser, connect and select named signals using the keyboard. Read model time and the selected values at typical and narrow viewport widths. The page and plot work with local assets.
- [x] A continuous state with no matching output is visible by its qualified block path and state name. Its live value matches the server snapshot at the displayed model time.

## Verification

The [browser procedure](../docs/browser-observer.md#verify-in-a-browser) was checked in Chrome at desktop and 355 px widths with Python connected through a Unix socket and Chrome connected through loopback TCP to the same run. The browser attached after the clock advanced. Accepted values matched Python at the same sample indices, and named live states matched the server snapshot, including states without outputs and states sharing a name with an output.

Pause held the trace in place, continuation appended samples, and restart showed a new trace at time zero. An observer mutation received HTTP 403. A sample response stalled during body delivery timed out and the browser retried at the same cursor without duplicating samples. Reconnecting replaced the previous observation session. The locked build, 51 Rust integration tests, 2 Rust doctests, and 15 Python tests passed.
