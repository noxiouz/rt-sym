# 0094 · Replay saved scenarios and check accepted outputs

**Status** Done

**Dependencies** [0072](0072-run-until.md), [0074](0074-experiment-schedule.md), [0077](0077-recorded-frames.md) and [0086](0086-three-reservoir-model.md).

## Description

The [station plans](../docs/three-reservoir-station.md) schedule repeatable faults. Engineers still have to share solver settings separately and write their own trace analysis to find a brief command or a negative water level.

## Goal

Give Python and the [editor](0095-scenario-editor.md) one portable test and one server implementation of the checks. Another engineer can reproduce the same cases, violations and accepted row indices on a fresh server using just the saved file.

## Proposed approach

### File and execution

Use a separate UTF-8 JSON object with `kind` equal to `rt-sym-scenario`, `version` 1, `model`, `settings`, `cases` and `checks`. All cases share the saved diagram including presentation metadata, the settings and the checks. Save one scenario file and one report per solver and end time.

- `settings` contains [creation settings](../docs/http-api.md#create-a-run) `solver`, `step_size`, `events` set to true, `record_states`, all four `adaptive` options for Dopri5 only, positive finite `end_time` in model seconds and integer `max_steps` from 1 to 10,000.
- Each ordered case has a `name` and a complete [version 1 experiment](../docs/experiments.md) in `experiment`. Allow empty writes. Explicit plans keep simultaneous writes and alarms intact and avoid defining a patch language.
- Each ordered check has a `name`, `kind` and the fields below. Use exact `{instance, member}` output selectors, including individual vector lanes.

Require unique nonblank names within each list, at most 160 UTF-8 bytes each. Bound the file and request to 2 MiB, with 1–16 cases, 1–32 checks and existing plan limits. Limit the encoded checks together to 64 KiB so their selectors fit a [frame request](../docs/http-api.md#read-a-recorded-frame). Reject malformed or unknown scenario fields, invalid bounds, unsupported versions and nonfinite numbers. Leave the model and plan formats unchanged.

Use `POST /v1/scenarios/run?case=0` with the scenario as the body and a zero-based case index. Validate the envelope and initialize only the requested case. Factor creation and time-batch setup out of [the server](../src/bin/rt-sym-server.rs). Drive a fresh, private `Execution` at Max through the same `Until::Time` and `drive_step` paths. Yield regularly as in normal batches. Keep the existing state capture limit and cap recorded output payload at 64 MiB per case, checking before accepting a row. Check the trace after the batch. Checks never insert samples, clamp values or stop the solver.

Clients submit one case at a time in file order. Drop each execution after making its report. Regular hosted runs last for the server process, so registering the whole suite would accumulate traces. Only explicit `&inspect=true` also publishes that execution paused and returns ordinary creation credentials separately from the report. Never accept an existing run as input. Paused edits, manual controls, checkpoint branches and Restart cannot reconstruct the saved initial conditions.

### Check semantics

Resolve selectors with `CompactRun::condition_slot` and scan the immutable accepted rows from index zero, including the last. Journal eviction, Live values and display rounding have no effect. Compare binary64 times against `origin.time + seconds` without epsilon or interpolation. Report an unrepresentable threshold as inconclusive. These checks describe recorded samples only.

| Kind and fields | Rule and evidence |
| --- | --- |
| `range`, `signal`, optional `min` and `max` | Require at least one inclusive finite bound and ordered bounds. Count each contiguous excursion once. Show the first out-of-range row and its predecessor when present. |
| `min_high`, `signal`, positive `seconds` | A rise starts a high interval. The first low strictly before the minimum ends a short pulse. Show the rise and first low. A final high still short of the minimum is inconclusive. |
| `response`, `trigger`, `signal`, nonnegative `seconds` | Every trigger rise requires a high response at an accepted row from the rise through the inclusive deadline. A high at the rise qualifies. One high can satisfy multiple outstanding rises. Later triggers never reset earlier deadlines. Report the trigger and the first row at or beyond a missed deadline, even if that first later row is high. An unfinished wait at the horizon is inconclusive. |

For temporal checks require exact 0 or 1. Count an initial high as a rise at row zero. A missing output, disabled descendant, invalid Boolean or gap ends the valid prefix for the affected check. Effective disabled boundary outputs remain readable. A step limit, storage limit or solver failure makes the case incomplete. Preserve proven failures on the valid prefix.

Return the case identity, settings, stop reason, completeness, accepted extent, and per-check identity, selectors, limits, status, activation and violation counts. A proven violation yields `fail`. Otherwise report `inconclusive` for incomplete evidence, `not_exercised` for a temporal check with no rise, or `pass` for a completed check. Include any reason for incomplete coverage even alongside `fail`.

Include the first violation per check and state when further violations are counted only. Identify each evidence row by case and check names, exact output selector, zero-based index and model time. Record the value and any measured duration or deadline. For a missed response, use the trigger selector at the origin and the response selector at the failure. Keep a case report within 1 MiB including a plain-text rendering for both clients to save independently of the scenario. Exclude credentials, server addresses and session IDs.

Expose detached `Scenario.from_dict`, `to_dict`, `load` and `save` using the existing diagram and plan code. `Client.run_scenario(scenario)` runs all cases privately. `Client.inspect_case(scenario, case_index)` explicitly replays just that case with inspection enabled and returns its report and a fresh paused `Controller` for frame and journal reads.

Document the file, HTTP contract and installed `python -m rt_sym.scenario FILE --base-url URL --report result.txt` with the Unix socket alternative. Use an appropriate request timeout for a full case. Print named outcomes. Exit 2 for any error or incomplete coverage. Otherwise exit 1 for any violation, 3 if every check in every case was unexercised, and 0 for the remaining completed evaluations.

## Acceptance criteria

- [x] Compare private and inspected results to ordinary [Run until](../docs/http-api.md#run-to-a-target) traces. Multiple private runs leave the hosted registry unchanged. A single explicit inspection adds one paused run with matching frames and journal. An unrelated paused run and its trace remain unchanged.
- [x] With the [baseline plan](../examples/three_reservoir_station_experiment.json), change only the second write to 0.999, 1 and 1.001 s in three cases. Run to 4 s with 512 steps allowed. For a 0.1 s minimum high on `Station control / standby_run`, both [station solvers](../docs/three-reservoir-station.md#follow-the-process-in-the-editor) report two unexercised cases and one short pulse. Its rise at 1 s and fall at 1.001 s are rows 64 and 65 for RK4 and 8 and 9 for Dopri5.
- [x] With the original plan, RK4 at 1/64 s, 120 s and 10,000 steps, `Source reservoir / h` first violates a zero lower bound at row 6045 near 94.4207477383 s and −0.0001725021 m. Row 6044 is positive and the run reaches 120 s. With a 0.25 s response limit from `Station control / primary_fault` to `standby_run`, the rise at 0.5 s misses the deadline at 0.75 s. A 0.5 s limit passes.
- [x] Test equality, adjacent representable times, initial high, repeated pulses, overlapping triggers, a response first seen after a deadline, incomplete intervals, exact aliases and lanes, disabled boundaries and descendants, unavailable signals, malformed files, limits and numerical failure. Verify prefix failures and no false pass on incomplete coverage.
- [x] From installed Python outside the checkout, replay after restart over TCP and a Unix socket. Inspect a failed case and match its evidence to the fresh frames and retained journal edges. Verify credential-free saves. The pulse suite exits 1 with two unexercised cases and one failure. Running just the two unexercised cases exits 3. Cover the Rust evaluator, HTTP route and Python client with automated tests.

## Verification

An independent review reproduced and verified fixes for invalid nested input, contradictory reports, nonfinite model metadata and the checks size limit. The HTTP limit counts the submitted tokens. Near 64 KiB, re-encoding a number in a different client can change the array size. Both the Python guide and scenario guide document that boundary.

An isolated Python installation replayed the three documented files on fresh TCP and Unix listeners. All 8,566 selected station rows and 32 alarm edges matched ordinary runs from 0093. Inspection reproduced the eight evidence rows and kept only explicitly requested runs. Exit codes 0, 1, 2 and 3 matched the documented outcomes.

Independent enumeration of 256 generated input pairs agreed on status, counts and first indices for 5,888 checks. A real 1,024-output run stopped after 8,192 samples at the 64 MiB output limit, preserved a proven failure and allowed a normal step after inspection. An unrelated run stayed responsive and unchanged.

Locked builds, 282 Rust tests including native and Wasm hosts, 164 JavaScript tests, 105 Python tests, three benchmark validation tests and nine matched CPU and Metal comparisons passed.
