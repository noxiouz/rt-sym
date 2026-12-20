# Browser observer

Use the browser observer to follow a simulation, plot signals and replay recorded samples. The editor or Python script that started the run keeps control. Each observer can explore the history independently.

Connect to a running simulation server over TCP. Open `/observer` at the HTTP address the server prints. The default local URL is `http://127.0.0.1:8080/observer`. The page, its assets and the simulation API share that origin.

**From Python.** Start a run and call `run.observer()`. In the browser, enter the handle’s `run_id` in **Run ID** and its `credential` in **Observer credential**, then choose **Connect**. Use the read-only credential for this handoff. The page sends it only in the Authorization header and clears the input after connecting. Reconnect after a page reload.

**From the editor.** For a run you started in the editor, choose **Tools → Open read-only observer**. The editor passes only the read-only credential through the same-origin connection. A new tab connects once to the active run and keeps its own Playback cursor. If you open a branch in the editor, the tab stays on the original run.

If the editor handoff fails, use the connection form to attach manually. After connecting, the form closes. Use **Connected** to replace the run. On phones, look for the plug icon. On narrow screens, the active view name opens the menu for switching workspaces.

Select the run number to open **Run details**. Check the current model time, server pace, trace generation and solver. For adaptive runs, you can also see the last accepted step size and the number of rejected steps. The plot uses the recorded time of each point.

To choose a solver when creating a run in Python, pass `solver="rk4"` for Runge–Kutta 4 or `solver="dopri5"` for adaptive Dormand–Prince 5(4).

**Server pace** in **Run details** shows the confirmed setting. Only the controller can change the [live simulation speed](graphical-editor.md#set-the-live-simulation-speed). In **History**, **Playback speed** changes only your local cursor.

- **Max** runs as fast as the server can compute.
- **×2.5 target** aims to advance 2.5 model seconds per second of wall time.
- **500 ms/step · 2 steps/s target** sets one interval per accepted step, even when steps cover different amounts of model time.

Solver cost and scheduling can slow execution. During **Final pacing wait**, you can read the last accepted sample while the server still reports the batch as running. See the [live speed API](http-api.md#pace-live-simulation).

In **Trace**, open **Signals** and filter by name. For the pilot, select `reference / y` and `plant / q`. Press Escape to close the tool and see both curves.

Open **Values** to inspect a sample. In **Live**, the table separates current values from the last accepted sample loaded by the observer. Editing a parameter while paused can change the live reading and leave that sample intact. The continuous state table lists states by exact block path and name, including states without output signals.

Open **History** to inspect the same recorded moment in Trace, Mimic, Operator panel and Event journal. The exact time and zero-based index identify the selected frame. The current server mode and time remain visible separately.

- Enter model seconds and choose **Seek**, or drag the scrubber. With the scrubber focused, use the arrow keys to move one accepted sample at a time. Home and End jump to the recorded endpoints.
- **Play** advances through recorded model time at ×0.1, ×1 or ×10. It pauses at the end that was available when playback began.
- **Go Live** follows the server again. A successful Restart clears playback and returns to Live.

The selected frame can appear before the chart retrieves its earlier pages. Changing the plotted signals keeps the selected position. Clear all signals to inspect just the timeline. In Playback, the state table uses recorded states when the run was created with `record_states=True` and identifies states that were unavailable at the selected frame. Each observer has its own cursor.

To observe a checkpoint branch, connect with the new branch's run ID and observer credential. **History** shows its source run, saved time and label. **Beginning** goes to the branch's accepted index zero at the saved time. An observer attached to the source keeps its original run. [Checkpoint workflow](graphical-editor.md#save-and-branch-from-an-accepted-boundary)

Pause and continue from Python to stop and extend the trace. A restart begins a new generation at time zero. The browser replaces the previous plot and keeps the same signal selection. The observer page uses read requests throughout. If a response times out, the page keeps the last displayed values and retries from its accepted sample cursor.

In **Run details**, expand **Frozen blocks** to see which block instances the controller has put on hold. The plot keeps showing accepted samples. The editor or Python script still controls the run.

Expand **Disabled placements** to see which blocks the draft sets to zero or bypasses. The observer marks their internal signals and continuous states as inactive and displays the effective boundary outputs. The plot flags selected inactive signals, forced zeros and bypass outputs even when **Values** is closed. A Scope inside a disabled subsystem marks its connected channels as inactive.

In **Run details**, expand **Project variables** to read the run's confirmed values and any qualified frozen or compile-fixed recipient. A paused controller edit can change live readings while the accepted sample remains unchanged.

If the model has saved instruments, choose **Operator panel** to monitor their latest accepted measurements. The observer obtains the configuration once per attachment with the read-only credential and reads a single projected sample per update. It resumes loading the trace from its previous cursor when you choose **Trace**. The panel shows the sample's index, generation, recorded model time, and reading quality. It keeps a confirmed paused row through idle periods and labels retained readings **Stale** after a read fails. [Build an operator panel](graphical-editor.md#build-an-operator-panel)

In Live, saved knobs and switches show read-only confirmed settings, including custom values set from Python and blockers for frozen or fixed parameters. In Playback, measurements show the selected frame and the setting cards prompt you to return to Live.

## View a Mimic

When the uploaded model contains an artboard, choose **Mimic** in the workspace selector. The saved scene opens centered in the available space. Use **Fit**, zoom or **Pan** to view its labels and process areas. On narrow screens these actions are under **View**. Playback and current run status remain available above it. Returning to **Trace** resumes chart loading at the existing cursor. An unavailable Mimic view reports invalid artwork while Trace remains available. [Author a Mimic artboard](graphical-editor.md#author-a-mimic-artboard)

Bound equipment shows Live values from the confirmed observation. In Playback, the Mimic reads the selected frame. Open **Readings** to check the time and any presentation fallbacks. Continuous states are available in Playback when the controller enabled state recording. Unavailable or stale readings leave the equipment neutral and describe its status. [Bind process equipment and readings](graphical-editor.md#bind-process-equipment-and-readings)

Click bound equipment to inspect its exact readings and accepted trend. At narrow widths, choose the item under **Equipment** and activate **Inspect**. The card uses this observer's local cursor and remains read-only. It stays open when you seek. Close it with **Close** or Escape to see the full drawing again. [Equipment cards](graphical-editor.md#inspect-equipment-cards)

On a pump with diagnostics, expand **Permissive checks** under **Current conditions** for the readings and their exact source paths. Use **Seek to stop** under **Last measured stop** to inspect the falling edge of the running output. **Seek to recorded transition** on a check opens the corresponding retained interlock transition. These actions move only this observer's cursor. [Pump diagnostics](graphical-editor.md#explain-pump-conditions)

Saved buttons and switches show their action, qualified owner, and confirmed setting in Live. The observer is read-only and has no receipt or retry action. In Playback the Live setting is hidden. Choose a placement beside **Control** and use **Zoom to control** to read its details on a narrow screen. [Mimic controls](graphical-editor.md#place-and-use-mimic-controls).

Saved presentation rules can change a caption, color, visibility, or position. A rule uses its fallback when its source is unavailable. Open **Readings** and expand **Presentation fallbacks** to see the affected properties. The pulse on a pipe follows the confirmed model time and holds when the viewer or simulation pauses. [Set presentation bindings](graphical-editor.md#set-presentation-bindings-and-preview-a-rule)

Custom symbols use the saved drawing and each placement's tint. Their color, visibility and position rules follow the current Live observation or accepted Playback frame. The Trace workspace remains available if the attached model has an invalid symbol scene. [Custom Mimic symbols](graphical-editor.md#import-a-custom-mimic-symbol)

## Native host feed

Open the companion's printed **Native observer** address and enter the separate session ID and view credential. The form clears the credential after use. Reopening or reloading the page requires entering it again. See [how to launch an observed C host](standalone-export.md#observe-a-native-host).

Filter the signal list by its displayed name and select signals to plot. Each signal and continuous state uses its full qualified name. The Inspect retained sample slider moves among received snapshots and displays their actual capture index and time. Press End on the slider to follow the newest sample again. The first capture is index 0 at the boundary where the host attached.

Up to 512 snapshots fit in the retained window, subject to a 1 MiB sample payload limit. Expand the unavailable capture indices above the plot to see missing or evicted ranges. Lines break at a missed capture and isolated readings appear as points. The latest received time and continuous state remain visible when the feed ends. **Final boundary unconfirmed** means the last snapshot on screen may precede the host's final accepted step. Use the host's local controls to continue or stop it.

### Host control

If the host was launched with `--allow-control`, the panel shows control connection health, the last confirmed mode, and browser authority separately. **Local host** means the application owns progression, including any local wait at a checkpoint. A stationary or ended plot leaves the last confirmed mode unchanged.

Enter the separate control credential and choose **Take control** to request the single lease. The active tab renews its lease while connected. Choose **Pause**, then **Step once**. A failed step keeps the last accepted values. If an acknowledgement is missing, choose **Retry request** to ask for the same result. When authority is revoked or expires, the panel releases the controls and the plot stays available. Resume is a local host action. [Launch, grant, and revoke example](standalone-export.md#pause-and-step-an-opted-in-host)

## Verify in a browser

1. To verify a build from source, run `cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:0` from the repository root. Open `/observer` at the address the server prints.
2. Use the [Python client](python-client.md) to create a run and start a batch. Connect from the browser after model time advances.
3. Tab through Run ID, Observer credential, and Connect. After connecting, open **Signals** and select two signals using Tab and Space. Press Escape and open **History**. Seek with the scrubber's arrow keys and compare the readings in **Values** with Python's `frame` at that index.
4. Pause and continue from Python while inspecting a recorded position. Restart and check that the observer returns to Live in the new generation. Confirm a controller command sent using the observer credential receives HTTP 403.
5. Repeat the observation at a narrow viewport and verify that the time, signals, plot and sample controls remain readable. Use **Connected** to replace the attachment. Check that the form clears the credential and the previous trace disappears.
6. In the browser network log, inspect the `POST /samples/query` requests. A page with no selected outputs sends `"signals":[]`. Select an output after several pages have loaded and verify that the next query starts at index zero with its exact name. Change the selection again while a page is pending and compare accepted values at index zero and across a page boundary.
7. Open `/observer?attach=editor` without an editor opener. Confirm the connection form is available after the failed handoff and connect manually.

## Read the journal

After connecting, choose **Event journal** to see committed settings, discrete controls, alarms, and batch failures. Choose **Seek to event** to inspect a record's accepted index. Playback shows retained events through that index and reads alarm states directly at the selected frame, even when the corresponding change has been evicted. Returning to **Trace** resumes sample reads. A fresh generation clears the previous journal, and a cursor gap indicates older records were evicted. [Experiment and alarm walkthrough](experiments.md#read-the-event-and-alarm-journal)
