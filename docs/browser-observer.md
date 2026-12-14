# Browser observer

Start the simulation server with a TCP listener and open `/observer` at the printed HTTP address. For example, enter `http://127.0.0.1:8080/observer` after starting the server with its default options. The browser uses this same origin for the page, its local assets, and the simulation API.

Start a run from Python. Obtain the existing run's observer handle with `run.observer()` and enter its `run_id` and `credential` into the browser form. Use the observer credential for this handoff. The page sends it only in the Authorization header and clears the input after connecting. A page reload requires connecting again.

The readout shows the solver chosen when the run was created. Use `solver="rk4"` in the Python create call to follow Runge–Kutta 4, or `solver="dopri5"` for adaptive Dormand–Prince 5(4). Adaptive runs also show the last accepted width and rejected-step count. Their plotted points use the actual recorded times.

Select the signals to plot, such as `reference / y` and `plant / q` for the pilot diagram. The plot uses model time in seconds. Use the sample slider to inspect a recorded timestamp and read the selected values in the table. The zero-based index beside the time identifies that sample within the displayed generation. The table lists live values separately, since a paused edit can change the live observation while the accepted sample stays fixed. The live continuous state table lists every state by its block path and name, including states without output signals.

The page retrieves accepted values for the selected outputs from time zero. You can change the selection while inspecting an older sample. Clear all signals to inspect accepted times with the same slider.

Pause and continue from Python to stop and extend the trace. A restart begins a new generation at time zero. The browser replaces the previous plot and keeps the same signal selection. The observer page uses read requests throughout. If a response times out, the page keeps the last displayed values and retries from its accepted sample cursor.

When the controller freezes a block in a server run, expand **Frozen blocks** to see the exact held placements. Observation continues and the plot still shows accepted samples. Control remains with the editor or Python controller. Expand **Disabled placements** to see draft-configured zero and bypass modes. The observer labels internal signals and continuous states inactive and displays effective boundary outputs. A Scope inside a disabled subsystem labels its connected channels inactive.

Expand **Project variables** to read the run's confirmed values and any qualified frozen or compile-fixed recipient. A paused controller edit can change live readings while the accepted sample remains unchanged.

If the model has saved instruments, choose **Operator panel** to monitor their latest accepted measurements. The observer obtains the configuration once per attachment with the read-only credential and reads a single projected sample per update. It resumes loading the trace from its previous cursor when you choose **Trace**. The panel shows the sample's index, generation, recorded model time, and reading quality. It keeps a confirmed paused row through idle periods and labels retained readings **Stale** after a read fails. [Build an operator panel](graphical-editor.md#build-an-operator-panel)

Saved knobs and switches show read-only confirmed settings, including custom values set from Python and blockers for frozen or fixed parameters. Measurements on the same panel retain their accepted values until a new sample arrives. Any adjustment belongs to the controlling client.

## Native host feed

Open the companion's printed **Native observer** address and enter the separate session ID and view credential. The form clears the credential after use. Reopening or reloading the page requires entering it again. See [how to launch an observed C host](standalone-export.md#observe-a-native-host).

Filter the signal list by its displayed name and select signals to plot. Each signal and continuous state uses its full qualified name. The Inspect retained sample slider moves among received snapshots and displays their actual capture index and time. Press End on the slider to follow the newest sample again. The first capture is index 0 at the boundary where the host attached.

Up to 512 snapshots fit in the retained window, subject to a 1 MiB sample payload limit. Expand the unavailable capture indices above the plot to see missing or evicted ranges. Lines break at a missed capture and isolated readings appear as points. The latest received time and continuous state remain visible when the feed ends. **Final boundary unconfirmed** means the last snapshot on screen may precede the host's final accepted step. Use the host's local controls to continue or stop it.

### Host control

If the host was launched with `--allow-control`, the panel shows control connection health, the last confirmed mode, and browser authority separately. **Local host** means the application owns progression, including any local wait at a checkpoint. A stationary or ended plot leaves the last confirmed mode unchanged.

Enter the separate control credential and choose **Take control** to request the single lease. The active tab renews its lease while connected. Choose **Pause**, then **Step once**. A failed step keeps the last accepted values. If an acknowledgement is missing, choose **Retry request** to ask for the same result. When authority is revoked or expires, the panel releases the controls and the plot stays available. Resume is a local host action. [Launch, grant, and revoke example](standalone-export.md#pause-and-step-an-opted-in-host)

## Verify in a browser

1. Build and start the server with `cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:0`.
2. Use the [Python client](python-client.md) to create a run and start a batch. Connect from the browser after model time advances.
3. Tab through Run ID, Observer credential, and Connect. After connecting, select two signals using Tab and Space. Move the accepted-sample slider with the arrow keys and compare the displayed values with Python's `sample` at that index.
4. Pause and continue from Python. Restart and check that only the new generation remains. Confirm a controller command sent using the observer credential receives HTTP 403.
5. Repeat the observation at a narrow viewport and verify that the time, signals, plot, and sample controls remain readable.
6. In the browser network log, inspect the `POST /samples/query` requests. A page with no selected outputs sends `"signals":[]`. Select an output after several pages have loaded and verify that the next query starts at index zero with its exact name. Change the selection again while a page is pending and compare accepted values at index zero and across a page boundary.


## Read the journal

After connecting, choose **Event journal** to see committed settings, discrete controls, alarms, and batch failures. The observer shows exact paths and current alarm states with read-only access. Returning to **Trace** resumes sample reads. A fresh generation clears the previous journal, and a cursor gap indicates older records were evicted. [Experiment and alarm walkthrough](experiments.md#read-the-event-and-alarm-journal)
