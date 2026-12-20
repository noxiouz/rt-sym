# Simulation HTTP API

Use the HTTP API to create a simulation, control it and read samples. If you already have a running server, use its address in the requests below. To start a local server from source, run this command from the repository root.

```sh
cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:8080
```

The server prints `http://ADDRESS:PORT` when the TCP listener is ready. With neither listener option, it listens on `127.0.0.1:8080`. Pass `--listen 127.0.0.1:0` to let the operating system choose a local port.

**Unix socket.** For a socket-only server, choose an unused path in a private directory that you own.

```sh
socket_dir=$(mktemp -d /tmp/rt-sym.XXXXXX)
cargo run --locked --bin rt-sym-server -- --unix-socket "$socket_dir/server.sock"
```

The server prints `unix:PATH` when the Unix listener is ready. To use both transports, specify both options explicitly, for example `--unix-socket "$socket_dir/server.sock" --listen 127.0.0.1:0`. The server binds all requested listeners before printing either address or serving requests. It prints the TCP address first.

Both listeners share the same API, runs and credentials. To open the [browser observer](browser-observer.md), append `/observer` to the TCP URL.

The socket path must be unoccupied. Startup preserves existing files, symlinks, and active or stale sockets. On Unix, SIGINT and SIGTERM request bounded graceful shutdown. The server removes its own socket entry on shutdown or a later startup failure when the entry still matches the type, device, and inode recorded at bind. A forced exit can leave the path occupied.

**Run access.** The server uses HTTP/1 and JSON. It keeps hosted runs, uploaded models and samples in memory for the life of the process. Each run has two independent bearer credentials, both scoped to that run ID.

- The controller can read and change the run.
- The observer can read the run.

Send the credential in `Authorization: Bearer TOKEN`.

## Create a run

Send `POST /v1/runs` with `Content-Type: application/json`. The body has a complete `model` object and a positive finite `step_size` in simulation seconds. The server checks the model, compiles it, and accepts the configured initial state at time zero. The run starts paused with one recorded sample and trace generation zero.

**Example.** Connect a constant to an integrator as in the pilot check. In a second terminal, use `jq` and `curl` to upload the saved model. This example uses the default local address. The same request format works for diagrams with connections, equations and subsystems.

```sh
cat > /tmp/rt-sym-integrator.json <<'JSON'
{
  "version": 1,
  "definitions": {
    "source": {
      "kind": "built_in", "operation": "constant",
      "inputs": [], "outputs": ["y"],
      "parameters": {"value": 2}, "initial_state": {}
    },
    "integrator": {
      "kind": "built_in", "operation": "integrator",
      "inputs": ["u"], "outputs": ["y"],
      "parameters": {}, "initial_state": {"x": 0}
    }
  },
  "root": {
    "instances": {
      "constant": {"definition": "source", "parameters": {}, "initial_state": {}},
      "integral": {"definition": "integrator", "parameters": {}, "initial_state": {}}
    },
    "connections": [
      {
        "source": {"instance": "constant", "port": "y"},
        "destination": {"instance": "integral", "port": "u"}
      }
    ]
  }
}
JSON

base=http://127.0.0.1:8080
jq -n --slurpfile model /tmp/rt-sym-integrator.json \
  '{model: $model[0], step_size: 0.001}' |
  curl -fsS "$base/v1/runs" -H 'Content-Type: application/json' -d @-
```

On success the server returns HTTP 201 with `run_id`, `controller` and `observer`. Before making the remaining requests, set the shell variables `run_id`, `controller` and `observer` to the corresponding values in the response.

**Unix socket example.** If you started a socket listener, use the same saved file to create a run through that socket.

```sh
jq -n --slurpfile model /tmp/rt-sym-integrator.json \
  '{model: $model[0], step_size: 0.001}' |
  curl --unix-socket "$socket_dir/server.sock" -fsS http://localhost/v1/runs \
  -H 'Content-Type: application/json' -d @-
```

**Model metadata.** A supplied model may include the optional [editor layout](graphical-editor.md#saved-layout). The server executes the model graph and returns the uploaded metadata from `GET /v1/runs/{run_id}/model`. The browser submits the executable draft when creating a run or checking an equation.

The uploaded model may include optional Mimic artwork. The server retains it with the uploaded model for authorized model reads. Mimic has its own format version and does not change the model's executable version or required features. [Mimic format](python-client.md#add-a-mimic-artboard)

**Solver.** The optional `solver` string selects `euler` for forward Euler, `rk4` for classical fixed-step Runge–Kutta 4, or `dopri5` for adaptive Dormand–Prince 5(4). Omitting the field selects Euler. An explicit null, another JSON type, or an unknown name returns HTTP 422. The solver stays with the run through batches, paused edits, and restarts.

With a fixed solver, `step_size` must be at most the shortest effective Transport Delay in the expanded diagram. With `dopri5`, `step_size` is the requested initial step. To configure adaptive integration, supply an `adaptive` object. The defaults are `min_step: 1e-6`, `max_step: 0.1`, `abs_tol: 1e-6` and `rel_tol: 1e-3`.

All settings must be finite and satisfy `0 < min_step ≤ step_size ≤ max_step`, `abs_tol > 0` and `rel_tol ≥ 0`. The server returns HTTP 422 for malformed settings, unknown fields, adaptive settings supplied with a fixed solver or a minimum step above an enabled Transport Delay. During adaptive integration, each proposed step must fit all active, unheld Transport Delays. Thaw restores the applicable cap.

**Events.** Set the optional Boolean `events` to `true` in the named creation object to split at known jumps and timer deadlines or localize bracketed relay crossings. An explicit null, another JSON type or a positional event option returns HTTP 422. Omit it or pass `false` for the default behavior and unchanged response shape. Event-aware snapshots and successful batch endpoints contain `"events": true`. Each positive accepted boundary consumes one batch step. Samples use the existing schema and carry their actual times. Restart keeps the option and starts a fresh generation. [Event-aware integration](design.md#event-aware-server-runs)

**State recording.** Set the optional Boolean `record_states` to `true` in the named creation object to store each accepted continuous-state row, starting at index zero. The default is false. An explicit null, another JSON type or a positional option returns HTTP 422. Observations and completed batch endpoints include `"record_states": true` when enabled.

The server allows up to 64 MiB of state payload per run. If a new row would exceed that limit or its storage cannot be reserved, the batch fails at the previous accepted boundary. A successful Restart retains the setting and begins a fresh generation with its initialized states. [Read a recorded frame](#read-a-recorded-frame)

**Block settings.** Transport Delay's `delay` and `initial` parameters are fixed for the run. A paused controller request to change either through `POST /v1/runs/{run_id}/parameter` returns HTTP 422. Upstream edits enter delay history at the next accepted step. Restart replaces that history with a fresh time-zero sample.

The `unit_delay` block returns the preceding accepted input and supports any valid step size. Its `initial` parameter is fixed for the run. A paused controller request to change it through `POST /v1/runs/{run_id}/parameter` returns HTTP 422 with the qualified instance.

The `transfer_function` block's `aN` and `bN` coefficients are fixed for the run. A paused controller request to change one through `POST /v1/runs/{run_id}/parameter` returns HTTP 422 with the qualified instance.

A `sampled_signal` definition has no inputs or state and one scalar output `y`. Declare at least one pair using contiguous zero-based `tN` and `vN` parameters and `interpolation` equal to 0 for Linear or 1 for Hold. For example, `{"interpolation":0,"t0":0,"v0":2,"t1":1,"v1":6}` gives a ramp from 2 to 6 over one second. Both modes use stored values at exact knots and extend the first and last values outside the table.

Run creation checks finite values and strictly increasing times on the defaults and after applying instance overrides. A paused controller request to edit any table parameter through `POST /v1/runs/{run_id}/parameter` returns HTTP 422 with its qualified instance and member.

A Mux or Demux derives its width from its numbered port declarations. A connection between concrete vector ports requires matching widths, and a width-one vector still has vector shape. Creating a run rejects incompatible ports, conflicting bindings and output lane name collisions. Vector output lanes use the existing scalar records and selectors, with members such as `y[2]` or an exposed `bus[2]` on the qualified instance path.

### Attach an experiment plan

A named run creation request can include `experiment` together with explicit `"events": true`. The experiment object contains `kind: "rt-sym-experiment"`, `version: 1` and `writes`.

- Each write has a finite nonnegative `time`, a finite `value`, an exact `target` and an optional `label` of at most 160 UTF-8 bytes.
- A target can name a project variable, as in `{"kind":"project_variable","name":"primary available"}`, or a parameter, as in `{"kind":"parameter","path":["station","primary"],"member":"available"}`. For a bound member, name its underlying owner.
- The plan can contain up to 1,024 writes and 256 KiB of encoded UTF-8 JSON. Clients send compact UTF-8 JSON.

Scheduled times and values use positive zero for either signed zero. Application stamps preserve the sign of previous readings. Writes at the same time keep their original order. Repeated writes to the same owner at the same time are invalid.

The server resolves the writable owners before run creation. At each scheduled time it stages the whole group and commits one right-side sample with the new settings. A failed group leaves the previous accepted row and the group pending for retry. Restart restores uploaded values for scheduled owners, applies time-zero writes, and keeps confirmed settings for unscheduled owners. The uploaded model returned from `GET /model` remains the diagram.

Snapshots and successful batch endpoints for scheduled runs include `experiment` with `total_writes`, `applied_writes`, `applied_groups`, `next_time` and `latest`. The most recent group stamp has `generation`, zero-based `group_index`, accepted sample `index`, `time` and `writes`. Each applied write contains its exact `target`, `previous` value, new `value` and optional `label`. The next time is null after the final group. Each group applied during stepping advances the panel revision once and preserves the last acknowledged panel receipt. The panel starts at revision zero in each generation, including when a group applied at time zero. [Experiment workflow](experiments.md)

The same plan accepts an optional `alarms` array. Use an empty `writes` array for an alarm-only plan. Each declaration specifies a unique, nonempty, exact name of at most 160 UTF-8 bytes and a signal with an instance path array and scalar observation member. Include at most 128 alarms.

```json
{
  "kind": "rt-sym-experiment",
  "version": 1,
  "writes": [],
  "alarms": [
    {"name": "Standby enabled", "signal": {"instance": ["Pump / A[1]"], "member": "Standby on"}}
  ]
}
```

## Run a saved scenario

Send a [scenario file](scenarios.md) as the complete body of `POST /v1/scenarios/run?case=0` with `Content-Type: application/json`. The required `case` index starts at zero. Submit cases one at a time in file order. Each request runs from the saved initial conditions at Max and needs no run credential. Existing run IDs and speed settings are invalid inputs.

```sh
curl -fsS "$base/v1/scenarios/run?case=0" -H 'Content-Type: application/json' \
  --data-binary @standby.json | jq -rj '.report.text'
```

Use a UTF-8 JSON object of at most 2 MiB. The six required fields are as follows.

| Field | Contents |
| --- | --- |
| `kind` | `"rt-sym-scenario"` |
| `version` | Integer `1` |
| `model` | A complete saved diagram including any presentation metadata. All numbers must be finite, including in metadata. |
| `settings` | The [creation settings](#create-a-run) `solver`, `step_size`, `events` set to true and Boolean `record_states`, plus positive finite `end_time` in model seconds and integer `max_steps` from 1 to 10,000. Only `dopri5` takes `adaptive`, which then requires all four options. |
| `cases` | 1 to 16 objects each with a `name` and a complete [version 1 plan](#attach-an-experiment-plan) in `experiment`. Empty `writes` are valid. |
| `checks` | 1 to 32 checks, together at most 64 KiB of UTF-8 JSON. Count the entire array as received, excluding only whitespace between tokens. Number spellings, string escapes and spaces in strings count as sent. Each check has a `name`, `kind` and the fields below. |

Names must be nonblank, unique within each list and at most 160 UTF-8 bytes. The server checks every plan's format and resolves owners and time-zero writes only for the selected case. All cases use the same settings and checks. Select an exact output with `{"instance":["Station control"],"member":"standby_run"}`. Use a one-based member such as `y[2]` for a vector lane.

| Kind | Other fields | Accepted samples |
| --- | --- | --- |
| `range` | `signal` and at least one of `min`, `max` | Bounds are inclusive, finite and ordered. Each valid sample counts as an activation. Each contiguous excursion counts as one violation. |
| `min_high` | `signal`, positive `seconds` | A high ends too early if the first low precedes the rise time plus `seconds`. |
| `response` | `trigger`, `signal`, nonnegative `seconds` | Each trigger rise needs a high signal at an accepted row from the rise through the inclusive deadline. One high can satisfy several pending rises. |

The server runs the ordinary [time target](#run-to-a-target) batch first and then checks the immutable trace including row zero and the final row. Temporal checks require exact 0 or 1. A rise is an activation and an initial 1 counts as a rise. Compare the recorded time directly with the binary64 sum of origin time and `seconds`. Checks never interpolate, change step boundaries or stop integration.

HTTP 200 returns `{"report":{...}}`, including when a check fails or a batch stops early. The report contains `case_index`, `name`, `settings`, `stop_reason`, `complete`, `sample_count` including row zero, actual `end_time`, ordered `checks` and newline-terminated `text`. The case is complete only for `time_reached`. A `step_limit` or `failed` outcome includes a `reason` and preserves the last accepted row. Solver errors and recording failures both produce `failed`. A very long diagnostic retains its beginning and final cause with an ellipsis between them. A case has a 64 MiB output payload limit, counting each stored slot once per row. State capture has its own 64 MiB limit. The server checks capacity before advancing.

Each result contains the original `check`, `status`, `activations` and `violations`. A proven violation yields `fail`. Otherwise incomplete evidence yields `inconclusive`, a temporal check without a rise yields `not_exercised`, and a completed, exercised check yields `pass`. A `reason` identifies incomplete coverage even alongside `fail`. This includes early stops, missing or inactive outputs, invalid Boolean values, unrepresentable thresholds and unfinished waits. The evidence ends at the first unavailable reading. Effective disabled boundary outputs remain readable.

A failing result adds `first_violation` with `failure` and, when available, `origin`. Each row gives the `case` and `check` names, exact `signal`, zero-based `index`, `time` and `value`. A range shows the preceding row when present and the first excursion row. A short pulse shows the rise, first low and measured `duration`. A missed response shows the trigger rise, `deadline` and first response row at or after that deadline, even if that first later row already reads high. Further violations contribute to the count only.

The report fits in 1 MiB including its text and carries no credentials or session identifiers. Concatenate each case's `text` unchanged to save a report. By default the server discards the execution. Add `&inspect=true` to replay and retain one paused run, including for an incomplete case. The response then adds a separate `created` object with `run_id`, `controller` and `observer`. Use generation zero and the evidence indices to read [frames](#read-a-recorded-frame) and compare [journal entries](#read-the-event-journal). Each inspection retains another run for the process lifetime. Avoid retrying it automatically after a lost reply.

An invalid query or case index returns HTTP 400. Invalid scenario fields, unsupported versions, invalid plans and initialization errors return HTTP 422. An oversized request or report returns HTTP 413. Rejected requests create no hosted runs.

## Check a diagram

Send `POST /v1/diagrams/check` with `Content-Type: application/json` and a JSON object containing the `model`. The route needs no run credential. It validates and compiles the draft and returns HTTP 200 with `{"valid":true}`. It performs no startup evaluation, step-size checks, run registration, or sample acceptance.

```sh
jq -n --slurpfile model examples/dc_motor.json '{model: $model[0]}' |
  curl -fsS "$base/v1/diagrams/check" -H 'Content-Type: application/json' -d @-
```

The first model or compiler error returns HTTP 422 with the same `error` text as run creation at the corresponding stage. An optional `diagnostic` object supplies a `kind` and port details.

| Kind | Detail |
| --- | --- |
| `missing_input` | `target` points to the required input |
| `instantaneous_cycle` | `targets` lists the outputs in one cycle in order |

Each target contains a `path` array of exact instance IDs, a `side` of `inputs` or `outputs`, and the declared `port`. A lowered vector port also includes its one-based `lane`. For example, the first missing lane of a Demux reports `"port":"u","lane":1`. A scalar input literally named `u[1]` reports `"port":"u[1]"` alone. Malformed requests use the normal JSON request error statuses.

## Validate an equation definition

Send `POST /v1/equations/validate` with `Content-Type: application/json`. The body contains the proposed draft as `model` and the exact definition ID as the string `definition`. This request needs no run credential.

```sh
jq -n --slurpfile model tests/fixtures/native_pilot.json --arg definition plant \
  '{model: $model[0], definition: $definition}' |
  curl -fsS "$base/v1/equations/validate" -H 'Content-Type: application/json' -d @-
```

Success returns HTTP 200 with `{"valid":true}`. The server checks model version, graph references, exposed bindings, and instance overrides, then compiles the named equation's declarations and source. Equation definitions can be unused or have instances with unwired inputs. Creating a run performs the executable wiring, cycle, and initial evaluation checks.

A rejected model or equation definition returns HTTP 422 with an `error` string. Source diagnostics include a line and column when available. Malformed requests use the normal JSON request error statuses. Validation only checks the supplied draft.

## Validate a Transfer Function definition

Send `POST /v1/transfer-functions/validate` with `Content-Type: application/json`. The body contains the `model` and its exact `definition` ID. This request needs no run credential.

```sh
jq -n --slurpfile model tests/fixtures/transfer_function.json --arg definition filter \
  '{model: $model[0], definition: $definition}' |
  curl -fsS "$base/v1/transfer-functions/validate" -H 'Content-Type: application/json' -d @-
```

Success returns HTTP 200 with `{"valid":true}`. The server checks the proposed graph and validates the selected definition's default and effective coefficients, including overrides inside shared subsystem definitions. The definition may be unused, and its instances may have unwired inputs. Invalid definitions, removed declarations with overrides, and out-of-range coefficients return HTTP 422 with an `error` string. Creating a run performs the wiring, cycle, and initial evaluation checks.

## Read and control a run

The paths below are relative to `/v1/runs/{run_id}`. Body-bearing requests use `Content-Type: application/json`.

| Request | Credential | Success |
| --- | --- | --- |
| `GET /model` | Either | HTTP 200 with the uploaded model object. Runtime parameter edits are kept in the run. |
| `GET /snapshot` | Either | HTTP 200 with the current observation. |
| `GET /samples` | Either | HTTP 200 with a page of accepted samples. |
| `POST /samples/query` | Either | HTTP 200 with a page of accepted samples projected to the requested outputs. |
| `POST /samples/frame` | Either | HTTP 200 with one projected accepted boundary and its current trace extent. |
| `POST /start` | Controller | HTTP 202 with an observation at scheduling time, a `batch_id`, and a `run_scope`. Body `{"steps": 3000}` starts or resumes a batch of 1 to 10,000 steps. |
| `POST /speed` | Controller | HTTP 200 with the current observation. Send `{"generation": 0, "speed": 1}` to set the live simulation speed while paused or running. |
| `GET /batches/{batch_id}?run_scope=SCOPE` | Either | HTTP 200 with the receipt for an issued batch. |
| `POST /pause` | Controller | HTTP 200 with the acknowledged observation. The remaining budget is discarded. The request has no body. |
| `POST /parameter` | Controller | HTTP 200 with the updated observation. The body is `{"instance":["controller"],"member":"gain","value":3,"generation":0}`. The run must be paused. `generation` is required for exposed subsystem parameters and optional for ordinary leaf parameters. |
| `GET /panel/controls` | Either | HTTP 200 with the current generation, panel revision, and saved control settings and blockers. The latest receipt is visible to the controller. |
| `POST /panel/controls` | Controller | Apply an absolute setting from a saved control at an accepted boundary, including while a batch is active. Returns the terminal receipt with HTTP 200 on success or HTTP 422 for an admitted rejection. |
| `POST /project-variable` | Controller | HTTP 200 with the updated observation. Send `{"name":"gain/β[1]","value":5,"generation":0}` while paused. |
| `POST /freeze` | Controller | HTTP 200 with the acknowledged observation. The body is `{"instance":["controller","integral"],"frozen":true,"generation":0}`. Use `false` to unfreeze. The command works during a batch or while paused. |
| `POST /restart` | Controller | HTTP 200 with the new generation at time zero, using the current runtime parameters and configured initial state. A successful restart cancels any active budget, clears freezes, and leaves the run paused. The request has no body. |

Each path segment inside `instance` is one exact instance identifier. A name such as `"axis.left"` stays in one segment. A parameter edit targets the placed block or subsystem that owns the member.

The observation has `time`, `mode` (`running` or `paused`), `solver`, `generation`, `sample_count` including the first accepted row, `remaining_steps`, `frozen_paths` (exact instance path arrays for direct holds), `disabled_paths` (entries with exact `path` arrays and `mode`), `failure` (a string or null), `state` (the named continuous states), and `signals`. Each state and signal has `instance`, `member`, and `value`. The fields reflect one coherent accepted boundary, with the live values from any successful paused edits. A completed batch's endpoint reports its solver and the frozen paths at completion. Disabled paths are fixed for the run and list explicitly disabled placements. A descendant inherits inactivity from its outermost disabled path.

Each step accepts one endpoint using the elapsed interval represented by its floating-point start and end times. RK4 evaluates trial rates at the start, twice at the midpoint, and at the endpoint. Trials leave sampled history untouched. A Step block supplies its after value for any trial at or after the switch time. The solver takes no extra steps at discontinuities.

For an adaptive run, current observations and completed batch endpoints add an `adaptive` object with `initial_step`, `min_step`, `max_step`, `abs_tol`, `rel_tol`, `last_step`, and `rejected_steps`. `last_step` is the actual elapsed width of the last accepted step or null at time zero. `rejected_steps` counts rejected attempts in the current generation. A failed batch leaves the last accepted state in the current observation and reports its failure. A successful Restart resets both fields. Batch `steps` budgets count accepted steps, so the recorded end time of an adaptive batch can vary. Sample rows keep their existing schema and carry the actual accepted time.

The server advances the batch independently of further requests and releases the run lock at accepted boundaries. It pauses at completion or when a step fails. Failures retain the last accepted boundary and report the error in `failure`. A successful start or restart clears that field. The core run preserves its mode on restart. The HTTP restart accepts the new initial sample, cancels the outstanding batch, and pauses the run as one operation. A failed restart preserves the previous run and batch. A successful parameter edit can refresh live values at the paused timestamp. Recorded samples keep their original values.

For a PID, a paused controller can edit `kp`, `ki`, `kd`, or `tau` on the qualified instance. The response uses the current `integral` and `filter` states with the proposed parameter. A nonpositive `tau` or a resulting non-finite evaluation returns HTTP 422 and preserves the previous parameter, observation, and trace.

For a Sine source, a paused controller can edit `amplitude`, `frequency`, `phase`, or `offset` on the qualified instance. The response evaluates the proposed waveform at the same model time. Frequency is in Hz and must be nonnegative, and phase is in radians. An invalid frequency or a non-finite evaluation returns HTTP 422 and preserves the previous observation and parameter values.

```sh
curl -fsS "$base/v1/runs/$run_id/start" \
  -H "Authorization: Bearer $controller" -H 'Content-Type: application/json' \
  -d '{"steps":3000}'

curl -fsS "$base/v1/runs/$run_id/snapshot" \
  -H "Authorization: Bearer $observer"
```

### Pace live simulation

Send `POST /speed` with the current `generation` and one `speed` value. The command works while paused or running. New runs start at Max.

| Example body | Effect |
| --- | --- |
| `{"generation":0,"speed":"max"}` | Release any wait and run as fast as the server allows. Observations omit `speed`. |
| `{"generation":0,"speed":2.5}` | Target 2.5 model seconds per wall second. Supply a finite number from 0.01 through 10. Observations return the number. |
| `{"generation":0,"speed":{"step_interval_ms":500}}` | Target one step every 500 ms. Supply exactly this one field with an integer from 1 through 60,000. Observations return the object. |

Invalid fields or values return HTTP 422, a stale generation returns HTTP 409, and an observer credential returns HTTP 403. These requests leave the current setting unchanged. Pause, continuation and Restart retain the setting. A restored checkpoint uses the captured setting. Each new batch starts with a fresh clock.

The first step can start immediately. At a numeric rate the server uses each accepted step's actual model duration divided by the rate. At a fixed interval the server times each step from its actual start to the next start or final completion. Computation counts toward that interval. An overrun permits the next step immediately and starts a fresh interval. A shortened or localized step still gets the full interval. Rejected trials add no separate wait. Solver work and scheduling can prevent real-time execution even at ×1. Viewer Playback is independent.

Repeating a setting preserves its deadline. Switching between rates keeps the remaining model duration. A change to or from a fixed interval carries the unpaid fraction of the last accepted step into its new duration. For example, 100 ms into a 0.25 s step at ×1, switching to 500 ms per step leaves 300 ms. Switching to ×2 after another 100 ms leaves 50 ms. Late credit is discarded. Leaving Max charges only future steps.

The final accepted row is readable immediately. Until its interval is charged, the observation shows `mode: "running"`, `remaining_steps: 0` and `pace_pending: true`. Its receipt stays `active` with a null endpoint. Start and paused-only writes return HTTP 409 during this wait. Freeze, supported panel writes and speed changes remain available. Completion publishes the endpoint captured at acceptance, including the speed at that boundary. Pause interrupts a finishing batch and retains its accepted row. A successful Restart supersedes the batch. A failed Restart preserves its wait. A live target already satisfied at admission and a failed attempted step need no additional wait. [Track a batch](#track-a-batch)

### Operator panel metadata

A model may include `operator_panel` with an ordered `cards` array. Each supported card has an `id`, `kind`, `label`, optional `units`, and optional `source`. The source has a `path` array of exact instance identifiers, a physical output `port`, and a one-based `lane` for a vector output. Omit `source` for an unbound card and omit `lane` for a scalar output. Supported kinds are `numeric`, `gauge` with finite increasing `minimum` and `maximum`, and `lamp` with a finite `threshold`. Unknown card kinds are retained as presentation data in saved files. The metadata does not change the executable model or its required feature list.

The standalone browser observer reads the saved panel from the authorized `GET /model` and projects just the confirmed head row using `POST /samples/query` with `limit` equal to 1. It converts a bound vector lane to the corresponding member on that exact path. Disabled internal placeholders and unknown outputs are excluded from the selector list.

#### Saved operator controls

A `knob` or `switch` card has a `target`. Use `{"kind":"project_variable","name":"Command"}` or `{"kind":"parameter","path":["Amplifier"],"member":"Gain"}`. Knobs have `minimum`, `increment`, and `increments` and accept ticks from 0 through the saved number of increments, inclusive. The host verifies that all grid values are finite and strictly increasing. Switches have `off` and `on` objects with different `label` strings and distinct finite `value` numbers. Unbound or malformed control cards are unavailable to the API. Card IDs must be unique across the saved panel.

Send the current `generation` and `expected_revision` when writing a saved control. `request_id` accepts 1 through 64 ASCII letters, digits, dots, underscores, or hyphens. Use either `{"tick":2}` or `{"position":"on"}` for the absolute setting.

```json
{"card_id":"gain-dial","generation":0,"expected_revision":0,"request_id":"adjust-01","setting":{"tick":2}}
```

An admitted attempt consumes one revision even when validation or evaluation rejects the setting. The receipt contains the request fields, new `revision`, accepted boundary `index` and `time`, confirmed `value` when available, and `error` on failure. Resending the exact latest attempt returns its immutable receipt. Stale generations and revisions, or conflicting use of the last request ID, return HTTP 409. Unknown or malformed controls and malformed requests can be rejected before admission without consuming a revision.

Successful ordinary parameter and project variable edits, and changes to the frozen paths, advance the panel revision. Restart starts revision zero in a new generation and clears the receipt. `GET /panel/controls` returns the current `generation`, `revision`, and `controls` with `card_id`, confirmed `value` when available, and optional `blocker`. The controller also receives the latest `receipt`. Read current settings after receiving or recovering a receipt because another accepted edit may have followed it.

### Project variables

Set `project_variables` on the model to declare exact nonempty names and finite numeric values. Set an instance's optional `parameter_refs` entries to map its declared parameter names to variable names. A parameter uses one instance-level source. A reference requires a declared variable and prohibits a literal override of the same parameter. Empty maps are omitted on save. Any variable use requires version 2, with the sorted `required_features` list containing `project_variables`. A file using disabled placements as well lists `["block_disable", "project_variables"]`.

The controller writes an exact `name`, finite `value`, and the current `generation` to `POST /project-variable`. Running or stale-generation requests return HTTP 409. Unknown names, a recipient held by freeze, an active compile-fixed recipient, invalid effective parameters, and numerical evaluation failures return HTTP 422. A dormant recipient inside a frozen ancestor still counts as held. The update uses all the proposed values together. Failed requests leave current values, accepted samples and histories intact. A member with a reference cannot be written through `POST /parameter`. Runtime edits survive Restart. `GET /model` continues to return the uploaded configuration.

Observations include `project_variables` with confirmed values and `project_variable_blockers` keyed by variable name. A blocker has a `kind` of `frozen` or `compile_fixed`, an exact `instance` path and a `member`. A frozen blocker also includes the `frozen_by` path. Completed batch receipts retain these fields at their captured boundary. The observer credential can read them.

### Exposed subsystem parameters

A subsystem definition's `parameters` map declares its finite defaults. `bindings.parameters` maps those names to direct-child target lists such as `[{"instance":"proportional","member":"gain"}]`. Targets may be exposed parameters on child subsystems. Each child target must name a declared member and have a single explicit source. A parent binding replaces the child's default and cannot coexist with an instance literal or project variable reference for that member. Removing the binding restores the child declaration's default. Any saved subsystem with these declarations or bindings requires `subsystem_parameters` in the sorted version 2 feature list.

Use `POST /parameter` to edit a paused owner by exact instance path and member. A missing generation on an exposed write returns HTTP 422. A stale generation or running mode returns HTTP 409. Bound recipients, disabled owners, frozen recipients or ancestors, active compile-fixed recipients, and invalid effective values return HTTP 422. A frozen ancestor can block the edit through a dormant recipient. Rejected edits preserve the previous live values and history. Confirmed edits survive Restart, and `GET /model` continues to return the uploaded configuration.

Observations and completed batch receipts include a `parameters` array for exposed and bound fields. Each entry has `instance`, `member`, `value`, `exposed`, `active` and an `owner`. A project owner is `{"kind":"project_variable","name":"gain"}`. A subsystem owner is `{"kind":"subsystem_parameter","instance":["controller"],"member":"gain"}`. A blocked owner carries the same optional `blocker` shape as a project variable. Snapshots give current confirmed values. A completed receipt retains its original parameter readings.

### Disabled placements in the model

An instance can set `disabled` to `"zero"` or `"bypass"`. Omit the field to enable the instance. A document with any disabled placement must set `"version": 2` and include `block_disable` in `required_features`. This includes placements in unused subsystem definitions. Version 1 has neither field extension. Invalid modes, missing or inconsistent declarations and unsupported feature identifiers are rejected during model validation. The same rules apply to **Check diagram**, run creation and export.

Zero mode supplies zero at the boundary. Bypass requires a wired input and one output of the same concrete shape. Bypass participates in instantaneous cycle detection. Names within a disabled subtree remain available. Internal output values are zero and continuous states retain their configured initial values. A paused parameter edit or a freeze directed at a disabled placement or its descendant returns HTTP 422.

### Freeze a block

Choose an exact executable instance or a subsystem containing executable blocks. Freezing a subsystem applies to every executable block inside that occurrence. The observation lists the subsystem once. The request must match the current trace generation. A stale generation returns HTTP 409. Unknown paths, Scope-only targets, overlapping ancestor or descendant holds, and a numerical error during thaw return HTTP 422. A repeat matching the current direct freeze state succeeds without changing the boundary.

Freeze and unfreeze leave the batch budget, generation, and accepted samples intact. Unfreezing resumes each leaf's local clock and computes live outputs from the current inputs without recording a sample. If this evaluation fails, the old freeze and readings stay in place. A paused parameter edit inside a held subtree returns HTTP 422. An edit elsewhere uses the usual paused parameter rules and can change active outputs while frozen outputs remain held.

### Track a batch

Poll `GET /batches/{batch_id}?run_scope=SCOPE` using both values from the start acknowledgement. The run scope identifies the issuing run across server processes and stays the same across transports. The request also requires the run's bearer credential. After authenticating the request, the server returns HTTP 409 if the supplied scope belongs to another run.

The receipt contains `batch_id`, `status`, `endpoint`, and `failure`. A batch is `active` while the server advances it or charges its last interval. A `completed` batch carries an immutable `endpoint` observation captured at acceptance. A step error marks the batch `failed` and supplies its error in `failure`. Other statuses use null for those two fields.

Pause before completion marks the batch `interrupted` and adds `interrupted_at` with its `generation`, accepted `index` and `time` at interruption. This is the batch's own boundary, including when it had already recorded its target and was still pacing. Its `endpoint` and `failure` remain null. Other statuses omit `interrupted_at`.

The server retains only the latest receipt for the run. Starting a newer batch or successfully restarting the run makes earlier IDs report `superseded`. Paused parameter edits and failed restarts preserve the latest receipt. An ID that the run has never issued returns HTTP 404.

### Run to a target

When paused, start a bounded run with one stop target and the current trace generation. The request still has a `steps` budget of 1 to 10,000 accepted steps.

```json
{"steps": 10, "generation": 0, "until": {"time": 0.625}}
```

Choose a scalar output or one named vector lane using the same exact path and member as a signal projection.

```json
{"steps": 10, "generation": 0, "until": {"condition": {"signal": {"instance": ["integrator"], "member": "y"}, "relation": "ge", "threshold": 0.75, "locate": false}}}
```

The relations are `ge` (≥) and `le` (≤). Omit `locate` to check only accepted samples after admission. With `locate: true`, the run must have been created with `events: true`. It can shorten a step to a bracketed crossing and completes only on a satisfying settled row. A frozen output or the effective output on a disabled block's boundary can be selected. Outputs inside a disabled placement are ineligible.

The absolute target time must be finite and at least the current time. Mutually exclusive target shapes, missing generation, and invalid signals or conditions return HTTP 422. An active batch or stale generation returns HTTP 409. The owner receives the usual HTTP 202 acknowledgement and reads the receipt through the batch endpoint.

A completed target batch adds `stop_reason` with `kind` of `time_reached`, `condition_met` or `step_limit`. Its `basis` is `live` for a target already satisfied at admission, or `accepted` for a newly accepted sample. A live completion records no new sample. Later edits do not change the receipt. A target reached on the last allowed step takes precedence over the budget.

## Save and restore checkpoints

Use the source run's controller credential for each checkpoint request. These paths are relative to `/v1/runs/{id}`.

| Request | Result |
| --- | --- |
| `POST /checkpoints` | Send `{"label":"Before tuning","generation":0,"index":24}` using the exact accepted boundary of the paused run. HTTP 201 returns a descriptor with `checkpoint_id`, `source_run_id`, `source_generation`, `index`, `time`, and `label`. |
| `GET /checkpoints` | HTTP 200 returns `{"checkpoints":[...]}` in capture order, including earlier generations of the source. |
| `POST /checkpoints/{checkpoint_id}/restore` | Send `{"attempt_id":"before-tuning-01"}`. HTTP 201 returns `run_id`, `controller`, `observer`, and `origin` for the new branch. |
| `DELETE /checkpoints/{checkpoint_id}` | HTTP 200 returns `{"deleted":true}`. Previously restored branches remain available. |

Each source can hold eight checkpoints. The server has a shared 64 MiB archive budget. Checkpoints last until deletion or the server process stops. Labels must be nonblank and at most 160 UTF-8 bytes. Saving at a changed boundary, from a running batch, or without archive capacity returns HTTP 409. Deleting or restoring an unknown checkpoint returns HTTP 404.

Use 1 to 64 ASCII letters, digits, underscores or hyphens for `attempt_id`. Repeat the same ID after an uncertain restore to recover the same run and credentials, including when the first request is still in progress. Each checkpoint allows eight distinct successful restore attempts. A new attempt beyond that limit returns HTTP 409. Deleting a checkpoint removes its retry receipts.

A branch begins paused at local generation 0 and index 0. Its first accepted row is the saved row. Its Live observation includes any paused edits made before capture. The branch inherits its numerical histories, frozen blocks, schedule progress and state recording choice. Its journal starts with the saved alarm and control baseline. Future events and schedule positions use the new run's indices. An ordinary Restart begins a new generation at zero with the configured initial state.

Branch observations and completed endpoints carry `origin` with the source descriptor and an optional `source_schedule` containing `run_id`, `generation`, `index`, `time`, and `group_index` for the last applied group in the source lineage. A branch created from another branch can inherit that earlier ancestor's position. `experiment.latest` reports groups applied locally. The optional `trace_start_time` gives the first trace time when it differs from zero. Origin remains available after a branch restarts.

To read current ordinary leaf settings, send `POST /parameters/query` with the controller credential and `{"generation":0,"parameters":[{"instance":["reference"],"member":"value"}]}` for a placed Constant named `reference`. HTTP 200 returns the generation and a `parameters` array of exact selectors with their current `value`. The request is limited to 128 KiB and 512 selectors. Unknown names and members resolved through an owner binding return HTTP 400. A stale generation returns HTTP 409 with the current generation.

## Read accepted samples

Use `GET /samples?generation=G&index=I&limit=N`. Start with index zero. The default page limit is 128 and the maximum is 512. Each response gives `generation`, `reset`, `next_index`, and `samples`. Each sample has its zero-based `index`, accepted `time`, and `signals` with the same fields as the live observation.

Use the returned generation and next index on the next request. A request at the current end returns an empty page and the same index. A cursor from a different generation returns `reset: true` and a page beginning at index zero in the current generation. Replace the previous trace when this happens.

Once the 3,000-step batch has finished, retrieve step 3,000 directly. Its simulation time is approximately 3 s and its integrator output is approximately 6.

```sh
curl -fsS "$base/v1/runs/$run_id/samples?generation=0&index=3000&limit=1" \
  -H "Authorization: Bearer $observer"
```

Use `POST /samples/query` to retrieve the same accepted times and indices with selected outputs. Either run credential can issue this read. Send the optional `generation`, `index`, and `limit` fields in a JSON body with a required `signals` array.

```sh
curl -fsS "$base/v1/runs/$run_id/samples/query" \
  -H "Authorization: Bearer $observer" -H 'Content-Type: application/json' \
  -d '{"generation":0,"index":3000,"limit":1,"signals":[{"instance":["integral"],"member":"y"}]}'
```

Each selector gives the exact instance path segments and output name. A literal dot or slash belongs to its segment. An exposed subsystem output and its internal source are distinct names. Duplicates collapse and signals keep the full page's qualified-name order. An empty selection returns only the timeline, with an empty `signals` array on every sample. An unknown output returns HTTP 400, including at the end of the trace. Changing the selection applies to any requested page, including samples accepted before the selection was made.

### Read a recorded frame

Send `POST /samples/frame` with either bearer credential. Supply the current `generation` and exactly one of a zero-based `index` or a finite model `time` in seconds. A time selects the latest accepted row at or before it. Times outside the extent select its first or last row. Requests at an exact accepted timestamp select that row, including when event boundaries differ by one representable increment.

```sh
curl -fsS "$base/v1/runs/$run_id/samples/frame" \
  -H "Authorization: Bearer $observer" -H 'Content-Type: application/json' \
  -d '{"generation":0,"time":0.125,"signals":[{"instance":["integral"],"member":"y"}],"states":[{"instance":["integral"],"member":"x"}]}'
```

The creation example uses the default output-only mode, so the state in this request reports `state_not_recorded`. Include `"record_states": true` at creation to read the numeric state.

The result includes `generation`, `index`, `time`, `first_index`, `first_time`, `last_index`, `last_time`, and `record_states`. The extent and both projections come from the same accepted trace at read time. The optional `signals` and `states` arrays use exact `instance` and `member` selectors. Vector members use the same one-based lane notation as sample pages. Each result array is deduplicated and sorted by qualified name. Omitted or empty arrays return no readings in that namespace.

Each reading has `instance`, `member`, and `value`. An unavailable reading returns `value: null` and an `unavailable` reason. `inactive` applies to outputs inside disabled placements and continuous states at or inside those placements. An outermost disabled boundary reports its effective zero or bypass output. `state_not_recorded` applies to otherwise active states when capture is off. Frozen blocks retain numeric readings from the selected row. Paused edits and freeze or thaw commands leave those recorded readings intact.

An unknown name or out-of-range index returns HTTP 400. A stale generation returns HTTP 409 with the current `generation` and an `error` string. An invalid credential returns HTTP 401. Malformed JSON returns HTTP 400 and invalid fields or selector shapes return HTTP 422. The combined arrays may contain up to 512 entries before deduplication. Exceeding that count returns HTTP 400. Exceeding 128 KiB of request JSON or 256 KiB of response JSON returns HTTP 413. Split large projections into smaller requests.

## Read the event journal

Send `GET /v1/runs/{run_id}/journal?generation=G&sequence=S&limit=N` with either run credential. The optional generation requests a specific journal generation. The defaults are sequence 0 and a limit of 128 records. Limits from 1 to 128 are accepted. Reads leave the simulation and panel revision unchanged.

The object contains `generation`, `reset`, `oldest_sequence`, `next_sequence`, `head_sequence`, `gap`, `records` and `alarms`. Use `next_sequence` for the next request, including after a page shortened by the byte cap. If the requested generation differs from the current one, `reset` is true and reading starts at the oldest available record in the current generation. `head_sequence` is the next sequence the server would assign. An eviction gap is a half-open range `{"start": S, "end": E}`. `gap` is null when that range is empty. An ahead-of-head cursor returns an empty page at the head.

Each record has `sequence`, `index`, `time`, `basis`, `kind`, `label` and `targets`. Sequences start at zero and are independent of accepted indices. The basis is `startup`, `accepted`, `live` or `failure`. Exact targets use `instance` and include `member` for a known output. Setting targets in a group retain their typed owner and parameter member. Use the path array directly.

| Kind | Additional fields |
| --- | --- |
| `schedule_applied` | `group` holds the committed schedule stamp. One record covers every setting at that time. |
| `control_transition` | `operation`, `previous` and `current`. Each mode is `off`, `armed` or `on`. Armed mode includes a local `deadline`. |
| `alarm_raised`, `alarm_cleared` | `alarm` is the declared name. |
| `batch_failed` | `batch_id`, `error` and `attempted_time` when known. Its index and time refer to the last accepted boundary. |

A transaction publishes its schedule group, discrete control changes in exact path order, then alarm changes in declaration order. The current `alarms` array contains `name` and `state` (`active`, `inactive` or `unavailable`). A missing or dormant internal output, or a value other than 0 or 1, makes the alarm unavailable without resetting its last valid Boolean.

The journal retains at most 512 records and 1 MiB of encoded records per run. A record over 64 KiB keeps its sequence with `omitted_details: true` and an `omitted_targets` count, and the response stays within 256 KiB. Restart discards the previous generation's journal and starts the sequence at zero.

### Read recorded alarm states

Send `GET /v1/runs/{run_id}/journal/alarms?generation=G&index=I` with either run credential. The response contains `generation`, `index`, the exact accepted `time`, and `alarms` in declaration order. Each alarm includes its exact `name`, qualified `signal` selector and `state`.

The server reads the compiled alarm slots from that accepted row. Values 1 and 0 mean `active` and `inactive`, respectively. Unresolved or dormant sources and other values mean `unavailable`. These readings remain available when event edges are evicted. A paused edit changes current alarm readings without changing the recorded status at that index.

The response allows at most 128 alarms and 512 KiB of encoded JSON. An invalid index returns HTTP 400. A stale generation returns HTTP 409 with the current `generation` and no alarm readings.

## Errors

API errors return a JSON object with an `error` string. HTTP 400 identifies invalid JSON syntax or query fields, an unknown selected output, or an out-of-range step count, limit, or index. HTTP 401 identifies a missing or invalid run credential. HTTP 403 identifies an observer attempting a controller command. HTTP 409 identifies a run-scope mismatch or an active batch when a second start or a parameter edit was requested. HTTP 422 covers JSON request shapes and field types, invalid models, solver configuration, parameter edits, and restart evaluations. A request body can also return HTTP 413 for exceeding the body size limit or HTTP 415 for the content type. Failed commands leave the run's prior accepted boundary and trace available.
