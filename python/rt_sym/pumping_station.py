"""Replay and check the installed pumping-station example through public APIs."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

from . import Client, ClientError, Controller, Diagram, ExperimentPlan, Sample

STEP_SIZE = 1 / 64
STEP_BUDGET = 512
SIGNALS = (
    ("Reservoir", "h"),
    ("Primary pump", "q"),
    ("Standby pump", "q"),
    ("Outlet valve", "q"),
    ("Outlet valve", "opening"),
    ("Station control", "demand"),
    ("Station control", "primary_run"),
    ("Station control", "standby_run"),
    ("Station control", "primary_fault"),
    ("Primary pump", "running"),
    ("Standby pump", "running"),
)
_LEVELS = {0.5: 1.2914501709, 1.0: 1.0057824044, 2.5: 0.8909928341, 3.5: 1.3566422021}
_EDGES = (
    (0.0, True, False),
    (0.5, False, False),
    (1.0, False, True),
    (1.4582319956, False, False),
    (2.7154493144, True, False),
    (3.2990951393, False, False),
)
_JOURNAL = (
    (0.5, "schedule_applied", None),
    (0.5, "control_transition", ("Standby timer", "armed")),
    (0.5, "alarm_raised", "Primary pump unavailable"),
    (1.0, "control_transition", ("Standby timer", "on")),
    (1.0, "alarm_raised", "Standby pump running"),
    (1.4582319956, "control_transition", ("Demand relay", "off")),
    (1.4582319956, "control_transition", ("Standby timer", "off")),
    (1.4582319956, "alarm_cleared", "Standby pump running"),
    (2.5, "schedule_applied", None),
    (2.5, "alarm_cleared", "Primary pump unavailable"),
    (2.7154493144, "control_transition", ("Demand relay", "on")),
    (3.2990951393, "control_transition", ("Demand relay", "off")),
)


def accepted_trace(run: Controller) -> list[Sample]:
    """Read forward in accepted index order with a bounded signal projection."""
    observer = run.observer()
    count = observer.snapshot().sample_count
    rows = []
    cursor = None
    while len(rows) < count:
        page = observer.samples(cursor, limit=min(128, count - len(rows)), signals=SIGNALS)
        if page.reset or not page.samples:
            raise ValueError(f"trace ended before accepted index {count - 1}")
        for row in page.samples:
            if row.index != len(rows) or (rows and row.time <= rows[-1].time):
                raise ValueError(f"inconsistent trace at index {row.index}")
            rows.append(row)
        cursor = page.cursor
    return rows


def _close(label: str, value: float, expected: float, tolerance: float = 2e-7) -> None:
    if not math.isclose(value, expected, abs_tol=tolerance, rel_tol=0):
        raise ValueError(f"{label} expected {expected}, received {value}")


def _run_to(run: Controller, time: float) -> None:
    stop = run.run_until(time=time, max_steps=STEP_BUDGET)
    if stop.stop_reason.kind != "time_reached" or stop.endpoint.time != time:
        raise ValueError(f"the run did not reach {time} s within {STEP_BUDGET} steps")


def _flow_edges(rows: list[Sample]) -> list[tuple[float, bool, bool]]:
    edges = []
    previous = None
    for row in rows:
        primary = row.signal("Primary pump", "q")
        standby = row.signal("Standby pump", "q")
        if min(primary, standby) < 0 or (primary > 0 and standby > 0):
            raise ValueError(f"invalid pump flow at {row.time} s")
        running = (primary > 0, standby > 0)
        for pump, measured in zip(("Primary pump", "Standby pump"), running):
            if row.signal(pump, "running") != int(measured):
                raise ValueError(f"{pump} indication disagrees with measured flow at {row.time} s")
        if running != previous:
            edges.append((row.time, *running))
        previous = running
    return edges


def _check_journal(run: Controller, rows: list[Sample]) -> None:
    page = run.observer().journal()
    if page.gap or len(page.records) != len(_JOURNAL):
        raise ValueError("unexpected journal record count or gap")
    for sequence, (record, (time, kind, detail)) in enumerate(zip(page.records, _JOURNAL)):
        _close("journal time", record.time, time)
        if record.sequence != sequence or record.kind != kind or record.basis != "accepted":
            raise ValueError(f"unexpected journal record at sequence {sequence}")
        if rows[record.index].time != record.time:
            raise ValueError(f"record {sequence} has the wrong accepted sample")
        if record.kind == "schedule_applied":
            write, = record.group.writes
            if write.target["path"] != ("Station control",) or write.target["member"] != "primary_available":
                raise ValueError(f"record {sequence} changed the wrong owner")
        elif record.kind == "control_transition":
            placement, mode = detail
            if record.targets[0].instance != ("Station control", placement) or record.current.mode != mode:
                raise ValueError(f"unexpected control transition at sequence {sequence}")
            if mode == "armed" and record.current.deadline != 1:
                raise ValueError("standby timer has the wrong deadline")
        elif record.alarm != detail:
            raise ValueError(f"unexpected alarm at sequence {sequence}")


def _baseline(client: Client, diagram: Diagram, plan: ExperimentPlan, solver: str) -> list[Sample]:
    options = {}
    step = STEP_SIZE
    if solver == "dopri5":
        step = 0.125
        options = {"min_step": 1e-6, "max_step": step, "abs_tol": 1e-9, "rel_tol": 1e-9}
    run = client.create_run(diagram, step, solver=solver, events=True, experiment=plan, **options)
    _run_to(run, 1)
    _run_to(run, 3.5)
    rows = accepted_trace(run)
    at_time = {row.time: row for row in rows}
    for time, expected in _LEVELS.items():
        _close(f"level at {time:g} s", at_time[time].signal("Reservoir", "h"), expected)
    edges = _flow_edges(rows)
    if len(edges) != len(_EDGES):
        raise ValueError("the number of pump transitions differs from the reference")
    for (time, primary, standby), (expected, expected_primary, expected_standby) in zip(edges, _EDGES):
        if expected in {0, 0.5, 1} and time != expected:
            raise ValueError(f"pump transition expected exactly at {expected} s, received {time} s")
        _close("pump transition time", time, expected)
        if (primary, standby) != (expected_primary, expected_standby):
            raise ValueError(f"the wrong pump delivered flow at {time} s")
    if any(at_time[2.5].signal("Station control", name)
           for name in ("demand", "primary_fault", "primary_run", "standby_run")):
        raise ValueError("restoration changed the idle demand or a pump command")
    _check_journal(run, rows)
    print(f"{solver} · {len(rows)} accepted rows · 12 journal records")
    for time in _LEVELS:
        row = at_time[time]
        print(f"  {time:>4g} s  {row.signal('Reservoir', 'h'):.10f} m")
    return rows


def _check_short_outage(client: Client, diagram: Diagram, plan: ExperimentPlan) -> None:
    earlier = plan.to_dict()
    for write in earlier["writes"]:
        if write["time"] == 2.5:
            write["time"] = 0.75
    short = ExperimentPlan.from_dict(earlier)
    run = client.create_run(diagram, STEP_SIZE, solver="rk4", events=True, experiment=short)
    _run_to(run, 3.5)
    rows = accepted_trace(run)
    edges = _flow_edges(rows)
    if edges[:3] != [(0, True, False), (0.5, False, False), (0.75, True, False)] or any(
        standby for _, _, standby in edges
    ):
        raise ValueError("the short outage did not restore primary without starting standby")
    restored = next(row for row in rows if row.time == 0.75)
    _close("level at short-outage restoration", restored.signal("Reservoir", "h"), 1.1397007757)
    if restored.signal("Station control", "demand") != 1:
        raise ValueError("the short-outage restoration lost active demand")
    print("Short outage · primary resumed at 0.75 s · standby stayed off")


def _check_valve(client: Client, diagram: Diagram, plan: ExperimentPlan) -> None:
    run = client.create_run(diagram, STEP_SIZE, solver="rk4", events=True, experiment=plan)
    _run_to(run, 1)
    before = run.snapshot()
    index = before.sample_count - 1
    recorded = run.sample(index, generation=before.generation, signals=SIGNALS)
    changed = run.edit_parameter("Outlet valve", "opening", 0.5, generation=before.generation)
    if (changed.time, changed.sample_count) != (before.time, before.sample_count):
        raise ValueError("the valve adjustment changed the accepted boundary")
    _close("opening after edit", changed.signal("Outlet valve", "opening"), 0.5, 0)
    _close("recorded outlet flow", recorded.signal("Outlet valve", "q"), 0.5028912)
    _close("live outlet flow", changed.signal("Outlet valve", "q"), 0.2514456)
    if run.sample(index, generation=before.generation, signals=SIGNALS) != recorded:
        raise ValueError("the valve adjustment rewrote the accepted sample")
    endpoint = run.advance(1)
    _close("next accepted time", endpoint.time, 1 + STEP_SIZE, 0)
    next_level = 2.4 + (1.0057824044 - 2.4) * math.exp(-1.25 * STEP_SIZE)
    _close("next accepted level", endpoint.signal("Reservoir", "h"), next_level)
    _close("restarted opening", run.restart().signal("Outlet valve", "opening"), 0.5, 0)
    print(f"Valve opening 0.5 · accepted outlet {recorded.signal('Outlet valve', 'q'):.7f}"
          f" · live outlet {changed.signal('Outlet valve', 'q'):.7f} m³/s")


def verify_station(client: Client, diagram: Diagram, plan: ExperimentPlan) -> list[Sample]:
    """Verify the reference replay, giving back the fixed accepted trace."""
    fixed = _baseline(client, diagram, plan, "rk4")
    _baseline(client, diagram, plan, "dopri5")
    _check_short_outage(client, diagram, plan)
    _check_valve(client, diagram, plan)
    return fixed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, type=Path, help="pumping-station diagram JSON")
    parser.add_argument("--experiment", required=True, type=Path, help="separate reference fault plan")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080", help="simulation server address")
    args = parser.parse_args()
    try:
        verify_station(Client(base_url=args.base_url), Diagram.load(args.model), ExperimentPlan.load(args.experiment))
    except (ClientError, LookupError, OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
