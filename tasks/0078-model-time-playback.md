# 0078 · Play recorded model time across simulation views

**Status** Open

**Dependencies** [0077](0077-recorded-frames.md), [0026](0026-zoom-scope-plot.md), [0046](0046-live-symbol-states.md), [0064](0064-operator-panel.md), [0075](0075-event-alarm-journal.md), and [0076](0076-pumping-station-demo.md).

## Description

The observer trace slider and editor readings currently follow different sources. After a fast run or a fault the operator needs to see the same accepted instant in the chart, equipment, instruments and journal.

## Goal

Give the editor and each observer a local, read-only Playback session covering the current recorded generation. Make the selected recorded sample and the return to Live visible in every affected view.

## Proposed approach

Use one cursor and committed frame per session. The editor owns its cursor for Diagram, Scope, Operator panel and Event journal. A standalone browser observer owns its own cursor for its available workspaces. Embedded monitors and Scope tabs opened by the editor follow the editor by default. Reuse the existing same-origin parent or opener messaging and verify the known window, matching run and generation before using a reported cursor. An opened Scope can turn off **Follow editor** and navigate its own recording without changing the editor or other viewers. Turning it back on picks up the current editor cursor. While a Scope follows, show its cursor and disable its local seek controls until the user takes it independent. Attachments and messages carry only the existing observer authority into those views.

Provide a model-time scrubber, numeric time jump, first and last frame actions, **Play** and **Pause playback**, choices ×0.1, ×1 and ×10, and a separate **Go Live** action. Mark the mode, selected accepted time and index, recorded extent and server run status separately. Use elapsed monotonic viewer time in model seconds, with the previous accepted frame held between timestamps. End playback at the recorded end captured when Play was pressed, retaining an explicit paused Playback state. A subsequent Play or jump can use a newly confirmed extent. Selecting any index on the existing chart slider enters or stays in Playback, including at the last frame. Preserve chart zoom, pinned baselines and A/B measurements as local tools independent of the playback cursor. Keep the cursor inside the generation and let every viewer seek across the whole extent even while chart projections are backfilling. A Time plot displays the cursor at its accepted time. The XY plot marks the matching accepted point when that sample's two chosen values are available.

Give renderers the same accepted frame for the visible diagram outputs, continuous-state inspectors and equipment bindings, and instrument readings. Project only the sources the active views need. Existing chart pages can stay asynchronous. If a consumer has yet to resolve the selected frame, it shows its loading or unavailable state with the right timestamp. Keep accepted and live source maps distinct. Suppress live-only parameter settings, freeze annotations and write actions in Playback. The server continues independently while the viewer seeks and plays. In Live use each existing surface's source contract, including the panel's latest accepted measurements and its separately confirmed controls.

Filter retained journal entries to the selected time and expose the matching accepted index on a journal jump. Show startup, accepted, live and failure bases and keep their timing clear when multiple entries share one accepted index. Evaluate historical alarm status from the declared Boolean source in the selected accepted frame. Expose the immutable alarm names and exact output selectors through a bounded read with either run credential. The existing model route serves the model alone, and current journal alarm entries expose name and status. Missing, inactive or nonbinary values are unavailable. Retain the journal's visible eviction gap and page from its own cursor. Historical alarm values remain available from the accepted output when an edge has aged out. Journal navigation to a model owner also preserves the cursor.

Fence reads and messages by run, generation and local request revision. Abort obsolete projections. Clear held readings and pause Playback when a generation or run changes, then open Live on the newly confirmed run. A stale response cannot change the cursor or mode. Keep the browser's playback clock and any server execution speed control under distinct names. [Browser observer](../docs/browser-observer.md)

## Acceptance criteria

- [ ] In Chrome, use the pumping-station example to seek 1 s before and after a live half-open valve edit, and check the accepted outlet reading stays about 0.5028912 m³/s while the Live diagram reads about 0.2514456 m³/s. Confirm the chart marker, diagram, panel, and journal refer to the same accepted frame. Check keyboard transport and a 320 px viewport. Use a second fixture whose equipment reads a continuous state with no corresponding output, and confirm it follows the same frame.
- [ ] With a controlled viewer clock, play an irregular adaptive recording at each speed. Time advances with represented model seconds, reaches the recorded end, and stays there in paused Playback. Seek between accepted times, jump to a journal event and back, then use Go Live explicitly. Check a long recording whose chart has loaded only its first page and a manual slider seek to its last index.
- [ ] Attach two standalone observers and two opened Scope tabs. Following tabs track the editor, an opted-out tab and observers can disagree without changing the controller, and reattaching the follower snaps to the current editor cursor. Seeking, playing and pausing playback change no accepted samples, batch budget or control settings.
- [ ] Force delayed reads while seeking rapidly, switching views and restarting. A response for an earlier cursor or generation cannot repaint any surface. Verify clear unavailable and journal-gap states and disabled owner writes in Playback. In the standalone observer, seek to a time whose alarm edge has been evicted and compare its projected accepted status with Python. Check a dormant source and a paused live alarm edit at the same index.
