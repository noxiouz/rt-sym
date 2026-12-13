"""Build and verify the cascaded DC motor demonstration."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

from . import Client, ClientError, Controller, Diagram, Graph, Sample

STEP_SIZE = 1 / 1024
STEPS = 3072
CHECKPOINTS = (384, 1600, STEPS)
POSITION_PID = ("Position Loop", "PID")

_SIGNALS = (
    ("Command", "y"),
    ("DC Motor", "angle"),
    ("Position Loop", "speed ref"),
    ("DC Motor", "speed"),
    ("Speed Loop", "amps ref"),
    ("DC Motor", "current"),
    ("Current Loop", "voltage"),
    ("Load Step", "y"),
)
_RK4 = (
    (0.3759335184, 3.1203324081, 2.8987432365, 0.3623003697, 0.3591607532, 1.0133647243),
    (0.9525357336, 0.2373213321, -0.8833411966, 0.4959164332, 0.4800591724, 0.9323126994),
    (0.9999385831, 0.0003070843, 0.0003789532, 0.5000134634, 0.5000145348, 1.0000651684),
)


def _add_loop(
    diagram: Diagram, name: str, reference: str, measured: str, output: str,
    *, kp: float, ki: float,
) -> None:
    graph = Graph()
    graph.add_instance("Error", "Difference")
    graph.add_instance("PID", "PID", parameters={"kp": kp, "ki": ki})
    graph.connect(("Error", "y"), ("PID", "u"))
    diagram.add_subsystem(
        name, graph,
        inputs={reference: [("Error", "ref")], measured: [("Error", "meas")]},
        outputs={output: ("PID", "y")},
    )


def build_dc_motor(*, position_kp: float = 5) -> Diagram:
    """Build a fresh, arranged motor diagram with the chosen position gain."""
    diagram = Diagram()
    diagram.add_sampled_signal("Move profile", [(0, 0), (0.125, 0), (0.375, 1), (3, 1)])
    diagram.add_builtin("Shaft load", "step", parameters={"before": 0, "after": 0.05, "time": 1.5})
    diagram.add_builtin(
        "Difference", "signed_sum", inputs=("ref", "meas"), parameters={"ref": 1, "meas": -1},
    )
    diagram.add_builtin(
        "PID", "pid", inputs=("u",),
        parameters={"kp": 1, "ki": 0, "kd": 0, "tau": 0.1},
        initial_state={"integral": 0, "filter": 0},
    )
    _add_loop(diagram, "Position control", "angle ref", "angle", "speed ref", kp=position_kp, ki=0)
    _add_loop(diagram, "Speed control", "speed ref", "speed", "amps ref", kp=0.3, ki=3)
    _add_loop(diagram, "Current control", "amps ref", "current", "voltage", kp=4, ki=400)
    diagram.add_equation(
        "Motor dynamics",
        "angle' = speed\nspeed' = (kt*current - b*speed - load)/j\n"
        "current' = (v - r*current - ke*speed)/l\nangle = angle\nspeed = speed\ncurrent = current",
        inputs=("v", "load"), outputs=("angle", "speed", "current"),
        parameters={"r": 2, "l": 0.02, "j": 0.001, "b": 0.01, "kt": 0.1, "ke": 0.1},
        initial_state={"angle": 0, "speed": 0, "current": 0},
    )
    diagram.add_builtin("Scope pair", "scope", inputs=("Setpoint", "Measured"), outputs=())

    root = diagram.root
    for instance, definition in (
        ("Command", "Move profile"),
        ("Position Loop", "Position control"),
        ("Speed Loop", "Speed control"),
        ("Current Loop", "Current control"),
        ("DC Motor", "Motor dynamics"),
        ("Load Step", "Shaft load"),
        ("Position Scope (rad)", "Scope pair"),
        ("Speed Scope (rad per s)", "Scope pair"),
        ("Current Scope (A)", "Scope pair"),
    ):
        root.add_instance(instance, definition)
    command, angle, speed_ref, speed, current_ref, current, voltage, load = _SIGNALS
    # The editor routes these in order to keep the setpoint and feedback paths apart.
    for source, destination in (
        (command, ("Position Loop", "angle ref")),
        (speed_ref, ("Speed Loop", "speed ref")),
        (current_ref, ("Current Scope (A)", "Setpoint")),
        (voltage, ("DC Motor", "v")),
        (angle, ("Position Loop", "angle")),
        (speed, ("Speed Loop", "speed")),
        (current, ("Current Loop", "current")),
        (command, ("Position Scope (rad)", "Setpoint")),
        (load, ("DC Motor", "load")),
        (current, ("Current Scope (A)", "Measured")),
        (speed, ("Speed Scope (rad per s)", "Measured")),
        (current_ref, ("Current Loop", "amps ref")),
        (speed_ref, ("Speed Scope (rad per s)", "Setpoint")),
        (angle, ("Position Scope (rad)", "Measured")),
    ):
        root.connect(source, destination)

    model = diagram.to_dict()
    model["layout"] = {
        "root": {
            "Command": {"x": 28, "y": 10.46875},
            "Position Loop": {"x": 238, "y": 16},
            "Speed Loop": {"x": 452, "y": 16},
            "Current Loop": {"x": 666, "y": 16},
            "DC Motor": {"x": 678, "y": 183},
            "Load Step": {"x": 468, "y": 325},
            "Position Scope (rad)": {"x": 42, "y": 177},
            "Speed Scope (rad per s)": {"x": 256, "y": 177},
            "Current Scope (A)": {"x": 468, "y": 183},
        },
        "subsystems": {
            name: {"Error": {"x": 205, "y": 85}, "PID": {"x": 495, "y": 85}}
            for name in ("Position control", "Speed control", "Current control")
        },
    }
    return Diagram.from_dict(model)


def _trace(run: Controller) -> list[Sample]:
    samples = []
    cursor = None
    while len(samples) < STEPS + 1:
        page = run.samples(cursor, limit=min(256, STEPS + 1 - len(samples)), signals=_SIGNALS)
        if page.reset or not page.samples:
            raise ValueError(f"trace ended after {len(samples)} accepted samples")
        samples.extend(page.samples)
        cursor = page.cursor
    for index, sample in enumerate(samples):
        if sample.index != index or sample.time != index * STEP_SIZE:
            raise ValueError(f"unexpected accepted sample {sample.index} at time {sample.time}")
    return samples


def _expect_close(label: str, actual: float, expected: float, tolerance: float = 1e-8) -> None:
    if not math.isclose(actual, expected, abs_tol=tolerance, rel_tol=0):
        raise ValueError(f"{label}: expected {expected}, received {actual}")


def _check_baseline(solver: str, samples: list[Sample]) -> None:
    if any(samples[0].signals.values()):
        raise ValueError("expected initial rest with zero setpoints and load")
    for sample in samples:
        expected = min(1.0, max(0.0, 4 * (sample.time - 0.125)))
        if sample.signal(*_SIGNALS[0]) != expected:
            raise ValueError(f"unexpected position command at index {sample.index}")
        if sample.signal(*_SIGNALS[-1]) != (0 if sample.index < 1536 else 0.05):
            raise ValueError(f"unexpected load at index {sample.index}")
    names = ("angle", "speed setpoint", "speed", "current setpoint", "current", "voltage")
    print(f"{solver}: index time_s angle_rad speed_ref_rad_s speed_rad_s current_ref_A current_A voltage_V")
    for checkpoint, index in enumerate(CHECKPOINTS):
        sample = samples[index]
        values = [sample.signal(*signal) for signal in _SIGNALS[1:-1]]
        if solver == "rk4":
            for label, actual, expected in zip(names, values, _RK4[checkpoint]):
                _expect_close(f"{solver} {label} at {index}", actual, expected)
        else:
            _expect_close(f"{solver} angle at {index}", values[0],
                          (0.3750861990, 0.9524796669, 0.9999402185)[checkpoint])
        print(f"{index} {sample.time:.9f} " + " ".join(f"{value:.10f}" for value in values))
    sag_index, sag, edge_speed = ((1710, 0.9085643190, -0.0043737653) if solver == "rk4"
                                 else (1709, 0.9081261122, 0.0036903661))
    minimum = min(samples[1536:], key=lambda sample: sample.signal("DC Motor", "angle"))
    if minimum.index != sag_index:
        raise ValueError(f"{solver} position minimum index {minimum.index}, expected {sag_index}")
    _expect_close(f"{solver} position minimum", minimum.signal("DC Motor", "angle"), sag)
    _expect_close(f"{solver} speed at load onset", samples[1536].signal("DC Motor", "speed"), edge_speed)
    _expect_close(f"{solver} loaded current", samples[-1].signal("DC Motor", "current"), 0.5, 0.001)
    _expect_close(f"{solver} loaded voltage", samples[-1].signal("Current Loop", "voltage"), 1, 0.001)
    print(f"{solver}: load at {samples[1536].time:g} s, position minimum {sag:.10f} rad at index {sag_index}")


def _check_tuning(client: Client, run: Controller, original: list[Sample]) -> None:
    run.restart()
    run.advance(CHECKPOINTS[0])
    paused = run.pause()
    recorded = run.sample(CHECKPOINTS[0], generation=paused.generation, signals=_SIGNALS)
    edited = run.edit_parameter(POSITION_PID, "kp", 3)
    if (edited.time, edited.states, edited.sample_count, edited.generation) != (
        paused.time, paused.states, paused.sample_count, paused.generation
    ) or run.sample(recorded.index, generation=paused.generation, signals=_SIGNALS) != recorded:
        raise ValueError("editing the position gain changed the state or accepted trace")
    _expect_close("recorded speed command", recorded.signal("Position Loop", "speed ref"), 3.1203324081)
    _expect_close("live speed command", edited.signal("Position Loop", "speed ref"), 1.8721994448)
    run.restart()
    run.advance(STEPS)
    fresh = client.create_run(build_dc_motor(position_kp=3), STEP_SIZE, solver="rk4")
    fresh.advance(STEPS)
    tuned = _trace(run)
    for restarted, reference in zip(tuned, _trace(fresh)):
        if restarted.signals != reference.signals:
            raise ValueError(f"tuned restart differs from a fresh run at index {restarted.index}")
    _expect_close("tuned angle at index 384", tuned[384].signal("DC Motor", "angle"), 0.2475616121)
    _expect_close("tuned final angle", tuned[-1].signal("DC Motor", "angle"), 0.9978761276)
    original_peak, tuned_peak = (
        max(row.signal("DC Motor", "current") for row in rows[:1536])
        for rows in (original, tuned)
    )
    _expect_close("original pre-load peak current", original_peak, 0.359, 0.001)
    _expect_close("tuned pre-load peak current", tuned_peak, 0.270, 0.001)
    print("Tuning preserved the accepted boundary. Restart matched a fresh run with Kp = 3.")
    print(f"Pre-load peak current changed from {original_peak:.6f} A to {tuned_peak:.6f} A.")


def verify_dc_motor(client: Client, diagram: Diagram) -> None:
    """Check both solvers and paused gain editing through the public client API."""
    generated = build_dc_motor()
    for solver in ("euler", "rk4"):
        loaded, fresh = (client.create_run(model, STEP_SIZE, solver=solver) for model in (diagram, generated))
        for run in (loaded, fresh):
            end = run.advance(STEPS)
            if end.sample_count != STEPS + 1:
                raise ValueError(f"{solver} accepted {end.sample_count} samples, expected {STEPS + 1}")
        samples = _trace(loaded)
        _check_baseline(solver, samples)
        if samples != _trace(fresh):
            raise ValueError(f"{solver} saved model and builder returned different traces")
        if solver == "rk4":
            _check_tuning(client, loaded, samples)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    endpoint = parser.add_mutually_exclusive_group()
    endpoint.add_argument("--base-url", help="HTTP server origin")
    endpoint.add_argument("--socket-path", help="Unix-domain socket path")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--model", type=Path, help="check a saved diagram without modifying it")
    mode.add_argument("--write-model", type=Path, help="write the arranged diagram and exit")
    args = parser.parse_args()
    try:
        if args.write_model is not None:
            build_dc_motor().save(args.write_model)
        else:
            if args.base_url is None and args.socket_path is None:
                parser.error("--model requires --base-url or --socket-path")
            client = Client(base_url=args.base_url, socket_path=args.socket_path)
            verify_dc_motor(client, Diagram.load(args.model))
    except (ClientError, OSError, ValueError, LookupError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
