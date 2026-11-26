# Browser observer

Start the simulation server with a TCP listener and open `/observer` at the printed HTTP address. For example, enter `http://127.0.0.1:8080/observer` after starting the server with its default options. The browser uses this same origin for the page, its local assets, and the simulation API.

Start a run from Python. Obtain the existing run's observer handle with `run.observer()` and enter its `run_id` and `credential` into the browser form. Use the observer credential for this handoff. The page sends it only in the Authorization header and clears the input after connecting. A page reload requires connecting again.

Select the signals to plot, such as `reference / y` and `plant / q` for the pilot diagram. The plot uses model time in seconds. Use the sample slider to inspect a recorded timestamp and read the selected values in the table. The zero-based index beside the time identifies that sample within the displayed generation. The table lists live values separately, since a paused edit can change the live observation while the accepted sample stays fixed. The live continuous state table lists every state by its block path and name, including states without output signals.

Pause and continue from Python to stop and extend the trace. A restart begins a new generation at time zero. The browser replaces the previous plot and keeps the same signal selection. The observer page uses read requests throughout. If a response times out, the page keeps the last displayed values and retries from its accepted sample cursor.

## Verify in a browser

1. Build and start the server with `cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:0`.
2. Use the [Python client](python-client.md) to create a run and start a batch. Connect from the browser after model time advances.
3. Tab through Run ID, Observer credential, and Connect. After connecting, select two signals using Tab and Space. Move the accepted-sample slider with the arrow keys and compare the displayed values with Python's `sample` at that index.
4. Pause and continue from Python. Restart and check that only the new generation remains. Confirm a controller command sent using the observer credential receives HTTP 403.
5. Repeat the observation at a narrow viewport and verify that the time, signals, plot, and sample controls remain readable.
