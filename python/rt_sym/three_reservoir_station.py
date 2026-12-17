"""Verify both three-reservoir fault plans against an independent affine solution."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
from pathlib import Path

from . import Client, ClientError, Controller, Diagram, ExperimentPlan, JournalRecord, Sample, Snapshot

RESERVOIRS = ("Source reservoir", "Receiving reservoir", "Service reservoir")
PUMPS = ("Primary pump", "Standby pump")
VALVES = ("Transfer valve", "Discharge valve")
CONTROL = "Station control"
VOLUME = "Discharged volume"
TIMER = (CONTROL, "Standby timer")
HIGH_RELAY = (CONTROL, "Receiver high relay")
FAULT_ALARM = "Primary pump unavailable"
STANDBY_ALARM = "Standby pump running"
HIGH_ALARM = "Receiving reservoir high"
SETTINGS = ((CONTROL, "enable"), (CONTROL, "primary_available"), *((valve, "opening") for valve in VALVES))
SIGNALS = (
    *((tank, member) for tank in RESERVOIRS for member in ("h", "head")),
    *((pump, member) for pump in PUMPS for member in ("q", "running")),
    *((valve, member) for valve in VALVES for member in ("q", "opening")),
    *((CONTROL, member) for member in ("enabled", "primary_fault", "primary_run", "standby_run", "receiver_high")),
    (VOLUME, "volume"),
)
STEP_BUDGET = 512
END_TIME = 4.0
TOLERANCE = 2e-7
INITIAL = (2.5, 1.2, .7, 0., 1.)


@dataclass(frozen=True)
class Replay:
    """Verified accepted samples and journal for one plan and solver."""

    plan: str
    solver: str
    rows: tuple[Sample, ...]
    journal: tuple[JournalRecord, ...]
    reference_trip: float


@dataclass(frozen=True)
class CheckpointReplay:
    """Verified source and half-transfer branch, including the paused Live flow."""

    source: Replay
    branch: Replay
    live_transfer: float


def _matrix(pumping: bool, transfer_opening: float) -> tuple[tuple[float, ...], ...]:
    # Columns are A, B, C, discharged volume and the constant term.
    pump = (1., -1., 0., 0., .5) if pumping else (0.,) * 5
    transfer = tuple(transfer_opening * value for value in (0., .25, -.25, 0., .375))
    discharge = (0., 0., .2, 0., 0.)
    return (
        tuple(-flow / 10 for flow in pump),
        tuple((incoming - outgoing) / 4 for incoming, outgoing in zip(pump, transfer)),
        tuple((incoming - outgoing) / 6 for incoming, outgoing in zip(transfer, discharge)),
        discharge,
        (0.,) * 5,
    )


def _advance(state: tuple[float, ...], elapsed: float, pumping: bool, transfer_opening: float = 1.) -> tuple[float, ...]:
    """Apply the matrix exponential by its Taylor series to one augmented state."""
    matrix = _matrix(pumping, transfer_opening)
    term = total = state
    for order in range(1, 65):
        term = tuple(elapsed / order * math.fsum(a * b for a, b in zip(row, term)) for row in matrix)
        total = tuple(a + b for a, b in zip(total, term))
        if max(map(abs, term)) <= 2e-16 * max(map(abs, total)):
            return total
    raise ValueError("the reference matrix exponential did not converge")


class _Reference:
    """Analytical levels with fault boundaries and a bisection-located high trip."""

    def __init__(self, restore: float, transfer_opening: float = 1.) -> None:
        self.transfer_opening = transfer_opening
        restart = min(1., restore)
        lost = _advance(INITIAL, .5, True)
        restored = _advance(lost, restart - .5, False)
        low, high = restart, END_TIME
        if not restored[1] < 1.70 < _advance(restored, high - restart, True, transfer_opening)[1]:
            raise ValueError("the reference does not bracket the high interlock")
        for _ in range(50):
            middle = (high + low) / 2
            if _advance(restored, middle - restart, True, transfer_opening)[1] < 1.70:
                low = middle
            else:
                high = middle
        self.trip = (low + high) / 2
        tripped = _advance(restored, self.trip - restart, True, transfer_opening)
        self.sections = ((0., INITIAL, True, 1.), (.5, lost, False, 1.),
                         (restart, restored, True, transfer_opening), (self.trip, tripped, False, transfer_opening))

    def at(self, time: float) -> tuple[float, ...]:
        start, state, pumping, opening = next(section for section in reversed(self.sections) if section[0] <= time)
        return _advance(state, time - start, pumping, opening)


def _close(label: str, value: float, expected: float, tolerance: float = TOLERANCE) -> None:
    if not math.isclose(value, expected, abs_tol=tolerance, rel_tol=0):
        raise ValueError(f"{label} expected {expected:.12g}, received {value:.12g}")


def _run_to(run: Controller, time: float) -> Snapshot:
    stop = run.run_until(time=time, max_steps=STEP_BUDGET)
    if stop.stop_reason.kind != "time_reached" or stop.endpoint.time != time:
        raise ValueError(f"the run did not reach {time:g} s within {STEP_BUDGET} accepted advances")
    return stop.endpoint


def _samples(run: Controller, end: Snapshot) -> tuple[Sample, ...]:
    observer = run.observer()
    rows = []
    cursor = None
    while len(rows) < end.sample_count:
        page = observer.samples(cursor, signals=SIGNALS, limit=min(128, end.sample_count - len(rows)))
        if page.reset or not page.samples:
            raise ValueError("the accepted trace was reset or ended early")
        for row in page.samples:
            if row.index != len(rows) or row.generation != end.generation or (rows and row.time <= rows[-1].time):
                raise ValueError(f"inconsistent accepted sample at index {row.index}")
            rows.append(row)
        cursor = page.cursor
    if len(rows) != end.sample_count or rows[0].time != end.trace_start_time or rows[-1].time != END_TIME:
        raise ValueError("the accepted trace does not span the run's origin through 4 s")
    return tuple(rows)


def _expected_journal(restore: float, trip: float) -> list[tuple]:
    events = [
        (.5, "schedule_applied", (CONTROL,), None, 0),
        (.5, "control_transition", TIMER, "y", ("off", "armed", 1.)),
        (.5, "alarm_raised", (CONTROL,), "primary_fault", FAULT_ALARM),
    ]
    if restore > 1:
        events += [(1., "control_transition", TIMER, "y", ("armed", "on", None)),
                   (1., "alarm_raised", (PUMPS[1],), "running", STANDBY_ALARM)]
    events += [
        (restore, "schedule_applied", (CONTROL,), None, 1),
        (restore, "control_transition", TIMER, "y", ("on" if restore > 1 else "armed", "off", None)),
        (restore, "alarm_cleared", (CONTROL,), "primary_fault", FAULT_ALARM),
    ]
    if restore > 1:
        events.append((restore, "alarm_cleared", (PUMPS[1],), "running", STANDBY_ALARM))
    return events + [(trip, "control_transition", HIGH_RELAY, "y", ("off", "on", None)),
                     (trip, "alarm_raised", (CONTROL,), "receiver_high", HIGH_ALARM)]


def _journal(run: Controller, rows: tuple[Sample, ...], restore: float, trip: float) -> tuple[JournalRecord, ...]:
    page = run.observer().journal(generation=rows[0].generation)
    expected = [entry for entry in _expected_journal(restore, trip) if entry[0] > rows[0].time]
    if page.reset or page.gap or len(page.records) != len(expected):
        raise ValueError("unexpected journal record count, reset or gap")
    for sequence, (record, (time, kind, instance, member, detail)) in enumerate(zip(page.records, expected)):
        if (record.sequence, record.kind, record.basis) != (sequence, kind, "accepted"):
            raise ValueError(f"unexpected journal entry at sequence {sequence}")
        _close("journal time", record.time, time, TOLERANCE if time == trip else 0.)
        if not 0 <= record.index < len(rows) or rows[record.index].time != record.time:
            raise ValueError(f"journal entry {sequence} does not identify its accepted row")
        if tuple((target.instance, target.member) for target in record.targets) != ((instance, member),):
            raise ValueError(f"unexpected journal target at sequence {sequence}")
        if kind == "control_transition":
            operation = "hysteresis_relay" if instance == HIGH_RELAY else "on_delay_timer"
            if (record.previous is None or record.current is None or record.operation != operation
                    or (record.previous.mode, record.current.mode, record.current.deadline) != detail):
                raise ValueError(f"unexpected control transition at sequence {sequence}")
        elif kind == "schedule_applied":
            if record.group is None or len(record.group.writes) != 1:
                raise ValueError(f"schedule entry {sequence} has an unexpected write group")
            write, = record.group.writes
            if ((record.group.generation, record.group.group_index, record.group.index, record.group.time)
                    != (rows[0].generation, detail, record.index, record.time)
                    or dict(write.target) != {"kind": "parameter", "path": (CONTROL,), "member": "primary_available"}
                    or write.value != detail):
                raise ValueError(f"schedule entry {sequence} does not match its accepted owner write")
        elif record.alarm != detail:
            raise ValueError(f"unexpected alarm at sequence {sequence}")
    if {alarm.name: alarm.state for alarm in page.alarms} != {
        FAULT_ALARM: "inactive", STANDBY_ALARM: "inactive", HIGH_ALARM: "active",
    }:
        raise ValueError("the final alarm states do not agree with the high interlock")
    return page.records


def _check_rows(rows: tuple[Sample, ...], reference: _Reference, restore: float, trip_index: int) -> None:
    for row in rows:
        label = f"index {row.index} ({row.time:.12g} s)"
        measured = tuple(row.signal(tank, "h") for tank in RESERVOIRS)
        a, b, c = measured
        volume = row.signal(VOLUME, "volume")
        expected = reference.at(row.time)
        for name, bottom, level, want in zip(RESERVOIRS, (0., 2.5, 1.), measured, expected):
            _close(f"{label} {name} level", level, want)
            _close(f"{label} {name} surface head", row.signal(name, "head"), level + bottom)
        _close(f"{label} discharged volume", volume, expected[3])
        _close(f"{label} total volume", 10 * a + 4 * b + 6 * c + volume, 34., 1e-8)
        if not (min(measured) > 0 and 0 < b + 2.5 - a < 3 and b - c + 1.5 > 0):
            raise ValueError(f"{label} is outside the reference model's head and level envelope")
        high = row.index >= trip_index
        fault = .5 <= row.time < restore
        primary = not high and not fault
        standby = not high and fault and row.time >= 1
        for member, value in (("receiver_high", high), ("primary_fault", fault),
                              ("primary_run", primary), ("standby_run", standby), ("enabled", True)):
            if row.signal(CONTROL, member) != int(value):
                raise ValueError(f"{label} has the wrong {member} indication")
        if (high and b <= 1.55) or (not high and b >= 1.70) or (row.index == trip_index and b < 1.70):
            raise ValueError(f"{label} disagrees with the receiver relay thresholds")
        want_a, want_b, want_c, *_ = expected
        for pump, running in zip(PUMPS, (primary, standby)):
            _close(f"{label} {pump} flow", row.signal(pump, "q"),
                   .5 + want_a - want_b if running else 0., TOLERANCE if running else 0.)
            _close(f"{label} {pump} measured running", row.signal(pump, "running"), int(running), 0.)
        transfer_opening = reference.transfer_opening if row.index > 0 else 1.
        for valve, opening, flow in zip(VALVES, (transfer_opening, 1.),
                                       (transfer_opening * (want_b - want_c + 1.5) / 4, want_c / 5)):
            _close(f"{label} {valve} flow", row.signal(valve, "q"), flow)
            _close(f"{label} {valve} opening", row.signal(valve, "opening"), opening, 0.)


def _replay(client: Client, diagram: Diagram, plan: ExperimentPlan, solver: str, restore: float) -> Replay:
    reference = _Reference(restore)
    step, options = 1 / 64, {}
    if solver == "dopri5":
        step = .125
        options = {"min_step": 1e-6, "max_step": step, "abs_tol": 1e-9, "rel_tol": 1e-9}
    run = client.create_run(diagram, step, solver=solver, events=True, experiment=plan, **options)
    rows = _samples(run, _run_to(run, END_TIME))
    if solver == "rk4" and restore == 2.5 and rows[-1].index != 257:
        raise ValueError(f"the fixed baseline ended at index {rows[-1].index} instead of 257")
    journal = _journal(run, rows, restore, reference.trip)
    _check_rows(rows, reference, restore, journal[-1].index)
    return Replay("baseline" if restore == 2.5 else "short outage", solver, rows, journal, reference.trip)


def _check_live_settings(client: Client, diagram: Diagram, baseline: ExperimentPlan) -> None:
    saved = diagram.to_dict()
    run = client.create_run(diagram, 1 / 64, solver="rk4", events=True, experiment=baseline)
    paused = _run_to(run, 1.)
    for path, member in SETTINGS:
        setting = paused.parameter(path, member)
        if (setting.owner.kind, setting.owner.instance, setting.owner.member) != ("subsystem_parameter", (path,), member):
            raise ValueError(f"{path} / {member} does not own its exposed setting")
        expected = 0. if member == "primary_available" else 1.
        if not setting.exposed or not setting.active or setting.blocker or setting.value != expected:
            raise ValueError(f"{path} / {member} has an unexpected setting at 1 s")
    generation, index = paused.generation, paused.sample_count - 1
    accepted = run.sample(index, generation=generation, signals=SIGNALS)
    live = run.edit_parameter(VALVES[0], "opening", .5, generation=generation)
    _close("Live transfer opening", live.signal(VALVES[0], "opening"), .5, 0.)
    _close("accepted transfer opening", accepted.signal(VALVES[0], "opening"), 1., 0.)
    _close("Live transfer flow", live.signal(VALVES[0], "q"), .5 * accepted.signal(VALVES[0], "q"))
    _close("Live discharge opening", live.parameter(VALVES[1], "opening").value, 1., 0.)
    _close("Live discharge flow", live.signal(VALVES[1], "q"), accepted.signal(VALVES[1], "q"), 0.)
    stopped = run.edit_parameter(CONTROL, "enable", 0., generation=generation)
    if any(stopped.signal(pump, "q") for pump in PUMPS) or stopped.signal(CONTROL, "enabled"):
        raise ValueError("the Live disable did not stop the station")
    if stopped.time != paused.time or stopped.sample_count != paused.sample_count:
        raise ValueError("a paused edit moved the accepted boundary")
    if run.sample(index, generation=generation, signals=SIGNALS) != accepted or diagram.to_dict() != saved:
        raise ValueError("a Live edit rewrote the accepted sample or saved diagram")


def verify_station(client: Client, diagram: Diagram, baseline: ExperimentPlan, short_outage: ExperimentPlan) -> tuple[Replay, ...]:
    """Check two solvers for each plan, then verify the paused owner commands."""
    reports = tuple(_replay(client, diagram, plan, solver, restore)
                    for plan, restore in ((baseline, 2.5), (short_outage, .75))
                    for solver in ("rk4", "dopri5"))
    _check_live_settings(client, diagram, baseline)
    return reports


def verify_checkpoint_branch(client: Client, diagram: Diagram, baseline: ExperimentPlan) -> CheckpointReplay:
    """Compare a restored 1 s half-transfer branch with its unchanged source."""
    step = 1 / 64
    source = client.create_run(diagram, step, solver="rk4", events=True, experiment=baseline)
    boundary = _run_to(source, 1.)
    saved = source.save_checkpoint("Standby delivering", generation=boundary.generation, index=boundary.sample_count - 1)
    original = _samples(source, _run_to(source, END_TIME))

    attempt = "half-transfer"
    branch = source.restore_checkpoint(saved.checkpoint_id, attempt_id=attempt)
    recovered = source.restore_checkpoint(saved.checkpoint_id, attempt_id=attempt)
    if recovered.run_id != branch.run_id or branch.run_id == source.run_id or recovered.origin != branch.origin:
        raise ValueError("restoring with one attempt ID did not recover the same independent branch")
    start = branch.snapshot()
    if start.mode != "paused" or (start.time, start.trace_start_time, start.sample_count) != (1., 1., 1):
        raise ValueError("the branch did not restore at its saved paused boundary")
    recorded = branch.sample(0, generation=start.generation, signals=SIGNALS)
    if recorded.signals != original[saved.index].signals:
        raise ValueError("branch index zero differs from the source checkpoint frame")
    live = branch.edit_parameter(VALVES[0], "opening", .5, generation=start.generation)
    delivery = live.signal(VALVES[0], "q")
    _close("Live branch opening", live.signal(VALVES[0], "opening"), .5, 0.)
    _close("Live branch transfer flow", delivery, recorded.signal(VALVES[0], "q") / 2)
    if (live.time, live.sample_count) != (start.time, start.sample_count) or branch.sample(
            0, generation=start.generation, signals=SIGNALS) != recorded:
        raise ValueError("the paused branch command changed its accepted starting row")
    _close("first branch advance time", branch.advance(1).time, 1 + step, 0.)
    branched = _samples(branch, _run_to(branch, END_TIME))
    if _samples(source, source.snapshot()) != original:
        raise ValueError("operating the branch changed the source trace")
    _close("source transfer setting", source.snapshot().parameter(VALVES[0], "opening").value, 1., 0.)

    reports = []
    for run, rows, reference, label in ((source, original, _Reference(2.5), "checkpoint source"),
                                        (branch, branched, _Reference(2.5, .5), "half-transfer branch")):
        journal = _journal(run, rows, 2.5, reference.trip)
        _check_rows(rows, reference, 2.5, journal[-1].index)
        reports.append(Replay(label, "rk4", rows, journal, reference.trip))
    return CheckpointReplay(*reports, delivery)


def _describe(record: JournalRecord) -> str:
    if record.group:
        write = record.group.writes[0]
        return write.label or f"Primary availability {write.value:g}"
    if record.current:
        return f"{record.targets[0].instance[-1]} {record.previous.mode} → {record.current.mode}"
    if record.alarm:
        return f"{record.alarm} {'raised' if record.kind == 'alarm_raised' else 'cleared'}"
    return record.label


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path, help="three-reservoir diagram JSON")
    parser.add_argument("--experiment", required=True, type=Path, help="separate baseline fault plan")
    parser.add_argument("--short-outage", required=True, type=Path, help="separate short fault plan")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080", help="simulation server address")
    args = parser.parse_args()
    try:
        client = Client(base_url=args.base_url)
        diagram, baseline = Diagram.load(args.model), ExperimentPlan.load(args.experiment)
        reports = verify_station(client, diagram, baseline, ExperimentPlan.load(args.short_outage))
        checkpoint = verify_checkpoint_branch(client, diagram, baseline)
    except (ClientError, LookupError, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    for report in (*reports, checkpoint.source, checkpoint.branch):
        print(f"{report.plan} · {report.solver} · {len(report.rows)} accepted rows · trip reference {report.reference_trip:.12f} s")
        for entry in report.journal:
            print(f"  {entry.time:>16.12f} s · index {entry.index:>3} · {_describe(entry)}")
        levels = ", ".join(f"{report.rows[-1].signal(tank, 'h'):.10f}" for tank in RESERVOIRS)
        print(f"  A/B/C at 4 s · {levels} m")
    print("Paused owner edits confirmed. Accepted samples and saved settings kept their original values.")
    initial, first, *_ = checkpoint.branch.rows
    print(f"Transfer at 1 s · recorded {initial.signal(VALVES[0], 'q'):.10f} · Live {checkpoint.live_transfer:.10f} m³/s")
    print(f"First branch advance at {first.time:.6f} s · {first.signal(VALVES[0], 'q'):.10f} m³/s. Restore retry recovered the same branch.")


if __name__ == "__main__":
    main()
