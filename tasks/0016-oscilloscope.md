# 0016 · Plot wired signals with an oscilloscope block

**Status** Done

**Dependencies** [0010](0010-browser-observer.md), [0011](0011-pilot-experiment.md), [0012](0012-graphical-editor.md), and [0015](0015-block-library-panel.md).

## Description

Users need to place an oscilloscope on the diagram and open it to inspect several wired signals together, such as reference and measured position in the pilot.

## Goal

Open a named Scope instance to compare its connected channels against accepted simulation time.

## Proposed approach

A saved instrument attachment would avoid adding an executable declaration, but would keep its connections outside the shared graph and require separate handling during grouping and subsystem reuse. Use a genuine version-1 built-in sink named `scope` with one or more named inputs and no outputs, parameters, or states. Unconnected inputs are allowed. Expose Scope in the top library with two optional channels by default, so reference and position can be wired immediately. Allow a different positive channel count during placement without requiring a dialog for the default. Saved definitions retain their declared ports. Validation checks the declaration, and compilation adds no output, derivative, or sampled-history operation. The native exporter omits its execution while preserving the rest of the model.

Use the Scope block's native button activation to open a separate same-origin browser tab. Keep the schematic, generic monitor, and run controls in the editor. Reuse and focus the existing tab for the same qualified Scope in the same draft revision while it remains open. Report when the browser blocks opening a tab. Hand off the observer credential and wired channels only after a same-origin readiness exchange that checks the originating window. Keep credentials out of URLs and storage. The child uses the existing read-only observer renderer and sample cursor.

Resolve each channel to the qualified driving output in the active instance, following enclosing input bindings as needed. Use channel names as series identities and show the source names in the legend. Opening the tab after a batch finishes still shows the trace from index zero. Pause and continuation retain accepted samples, and restart replaces the generation. Provide a clear empty state when the scope has no connected channels or no matching run. An open scope can attach when a run starts for its unchanged draft.

On an acknowledged return to the draft, retain only a read-only handle for the latest editor run and associate it with the exact draft revision that created it. Clear the association and invalidate its open scope tabs when a model edit takes effect or on New or Open. A new run for an unchanged draft replaces the previous run and its trace. Layout changes and selection can retain the association. If the editor closes, an already authorized tab can continue reading its last assigned run for as long as the server serves it. The tab cannot attach to another run on its own. Keep this association in the editor session and leave run storage unchanged.

## Acceptance criteria

- [x] Place a Scope from the top library on the full pilot using the default two channels. Wire reference and position. In a real browser, open a separate top-level tab from the block by mouse and by native keyboard activation. The original editor remains usable, and opening an already open scope reuses its tab. The scope plots both inputs automatically on one time axis. Named channel values match the public Python API at the same accepted indices, including the initial sample and the position at one second. Verify that a single wired input works and a different positive channel count can be chosen during placement.
- [x] Open the Scope after a run with more than one sample page. It retrieves history from index zero. Control pause, continuation, and restart from the editor and verify their effect in the separate read-only tab. Inspect the history after returning to the unchanged draft. Rewiring or opening another document clears the old trace in its open tab. Unconnected channels and scopes without a run explain the empty state. Credentials are absent from tab URLs and storage.
- [x] Open equivalent scopes inside two reused subsystem instances wired to different inputs. Each scope shows its own series and exact qualified source identities, including a channel fed through an enclosing subsystem input.
- [x] Export and reload the instrumented diagram through public Python. At matching indices, its output signals and continuous states agree with the diagram without Scope, including while some Scope channels are unconnected. The standalone native exporter also runs the instrumented model without changing its numerical results.
- [x] The [starter block reference](../docs/design.md#starter-block-declarations) lists all seven supported built-in operations and identifies Scope as a sink with one or more named inputs, which may be unconnected, and no outputs, parameters, or continuous states. The six other operations retain their documented output named `y`.

## Verification

Follow the [two-tab workflow](../docs/graphical-editor.md#plot-signals-with-scope) with the pilot model. In Chrome, mouse and keyboard activation opened a separate Scope tab and repeated activation reused it. The editor retained its controller and general trace selection. Both wired channels matched Python at accepted indices 0, 256, 512, and 1000. Position at one second was 0.448272831 m. Single, duplicate-source, and unconnected channels were checked with the default count and alternate counts.

The Scope read the completed trace from index zero. Pause and continuation retained earlier samples, and restart began a new generation. Returning to the unchanged draft kept 1,106 accepted samples available. Rewiring and opening a different document cleared the old trace. The Scope tab used only the observer handle and kept credentials out of its URL and browser storage. Scopes in two reused instances followed their own qualified sources through enclosing bindings.

Public Python reload and native export preserved the instrumented model's numerical results. The Rust suite passed 57 integration tests and two doctests. All 16 Python tests and six JavaScript regressions passed.

The starter block reference was checked against executable declaration validation. All seven operations are listed, including Scope with unwired inputs allowed and no outputs, parameters, or states.
