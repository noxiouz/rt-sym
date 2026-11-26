"""Build, check, and observe the closed-loop position-controller pilot."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

from . import Client, ClientError, Controller, Diagram, Graph, Snapshot

STEP_SIZE = 0.001
REFERENCE_POSITION = 1 - 1.5 / math.exp(1)
PROPORTIONAL_GAIN = ("controller", "proportional")


def _define_pi(diagram: Diagram, kp: float, ki: float) -> None:
    diagram.add_builtin("gain", "gain", inputs=["u"], parameters={"gain": 1})
    diagram.add_builtin("integrator", "integrator", inputs=["u"], initial_state={"x": 0})
    diagram.add_builtin(
        "sum", "signed_sum", inputs=["a", "b"], parameters={"a": 1, "b": 1}
    )
    internal = Graph()
    internal.add_instance("proportional", "gain", parameters={"gain": kp})
    internal.add_instance("integral", "integrator")
    internal.add_instance("integral_gain", "gain", parameters={"gain": ki})
    internal.add_instance("command", "sum")
    internal.connect(("integral", "y"), ("integral_gain", "u"))
    internal.connect(("proportional", "y"), ("command", "a"))
    internal.connect(("integral_gain", "y"), ("command", "b"))
    diagram.add_subsystem(
        "pi",
        internal,
        inputs={"error": [("proportional", "u"), ("integral", "u")]},
        outputs={"command": ("command", "y")},
    )


def build_pilot(
    *, reference: float = 1, disturbance: float = 0, kp: float = 2, ki: float = 1
) -> Diagram:
    """Build the pilot diagram with reference and disturbance steps at time zero."""
    diagram = Diagram()
    _define_pi(diagram, kp, ki)
    diagram.add_builtin(
        "step", "step", parameters={"before": 0, "after": 1, "time": 0}
    )
    diagram.add_builtin(
        "difference", "signed_sum", inputs=["r", "q"], parameters={"r": 1, "q": -1}
    )
    diagram.add_equation(
        "plant",
        "q' = v\nv' = (F - b*v - k*q) / m\nq = q\nv = v",
        inputs=["F"],
        outputs=["q", "v"],
        parameters={"m": 1, "b": 3, "k": 1},
        initial_state={"q": 0, "v": 0},
    )

    root = diagram.root
    root.add_instance("reference", "step", parameters={"after": reference})
    root.add_instance("disturbance", "step", parameters={"after": disturbance})
    root.add_instance("error", "difference")
    root.add_instance("controller", "pi")
    root.add_instance("force", "sum")
    root.add_instance("plant", "plant")
    root.connect(("reference", "y"), ("error", "r"))
    root.connect(("plant", "q"), ("error", "q"))
    root.connect(("error", "y"), ("controller", "error"))
    root.connect(("controller", "command"), ("force", "a"))
    root.connect(("disturbance", "y"), ("force", "b"))
    root.connect(("force", "y"), ("plant", "F"))
    return diagram


def _build_isolation_case() -> Diagram:
    diagram = Diagram()
    _define_pi(diagram, kp=2, ki=1)
    diagram.add_builtin("constant", "constant", parameters={"value": 0})
    root = diagram.root
    root.add_instance("one", "constant", parameters={"value": 1})
    root.add_instance("zero", "constant")
    root.add_instance("driven", "pi")
    root.add_instance("undriven", "pi")
    root.connect(("one", "y"), ("driven", "error"))
    root.connect(("zero", "y"), ("undriven", "error"))
    return diagram


def _expect_close(label: str, actual: float, expected: float, tolerance: float) -> None:
    if not math.isclose(actual, expected, abs_tol=tolerance, rel_tol=0):
        raise ValueError(f"{label}: expected {expected}, received {actual}")


def _compare_traces(left: Controller, right: Controller, count: int) -> None:
    cursors = [None, None]
    checked = 0
    while checked < count:
        left_page, right_page = (
            run.samples(cursor, limit=min(256, count - checked))
            for run, cursor in zip((left, right), cursors)
        )
        if (
            left_page.reset or right_page.reset or not left_page.samples
            or len(left_page.samples) != len(right_page.samples)
        ):
            raise ValueError("the expected accepted trace is incomplete")
        for earlier, later in zip(left_page.samples, right_page.samples):
            if (earlier.index, earlier.time, earlier.signals) != (
                later.index, later.time, later.signals
            ):
                raise ValueError(f"accepted samples differ at index {earlier.index}")
        checked += len(left_page.samples)
        cursors = [left_page.cursor, right_page.cursor]


def _verify_pause_edit_restart(client: Client, run: Controller) -> None:
    paused = run.pause()
    recorded = run.sample(paused.sample_count - 1, generation=paused.generation)
    edited = run.edit_parameter(PROPORTIONAL_GAIN, "gain", 3)
    if (edited.time, edited.states, edited.sample_count, edited.generation) != (
        paused.time, paused.states, paused.sample_count, paused.generation
    ) or run.sample(recorded.index, generation=paused.generation) != recorded:
        raise ValueError("editing the gain changed the accepted boundary or trace")
    _expect_close(
        "edited live force",
        edited.signal("force", "y"),
        (3 * edited.signal("error", "y")) + edited.state(("controller", "integral"), "x"),
        1e-12,
    )
    continued = run.advance(100)
    if (
        continued.generation != paused.generation
        or continued.sample_count != paused.sample_count + 100
    ):
        raise ValueError("continuation did not extend the same trace")
    _expect_close("continued time", continued.time, paused.time + 0.1, 1e-12)
    first = run.sample(recorded.index + 1, generation=paused.generation)
    q, v = paused.state("plant", "q"), paused.state("plant", "v")
    force = edited.signal("force", "y")
    _expect_close("first continued position", first.signal("plant", "q"), q + STEP_SIZE * v, 1e-12)
    _expect_close(
        "first continued velocity", first.signal("plant", "v"),
        v + STEP_SIZE * (force - 3 * v - q), 1e-12,
    )
    if run.sample(recorded.index, generation=paused.generation) != recorded:
        raise ValueError("continuation changed an earlier sample")

    restarted = run.restart()
    if (
        restarted.generation != paused.generation + 1
        or restarted.time != 0
        or restarted.sample_count != 1
        or any(restarted.states.values())
    ):
        raise ValueError("restart did not accept a fresh zero-state trace")
    _expect_close("restart initial force", restarted.signal("force", "y"), 3, 1e-12)
    fresh = client.create_run(build_pilot(kp=3), STEP_SIZE)
    run.advance(1000)
    fresh.advance(1000)
    _compare_traces(run, fresh, 1001)


def verify_pilot(client: Client, model_path: Path) -> None:
    """Run the finite numerical and lifecycle checks through the server."""
    original = build_pilot()
    original.save(model_path)
    baseline = client.create_run(original, STEP_SIZE)
    reloaded = client.create_run(Diagram.load(model_path), STEP_SIZE)
    initial = baseline.sample(0)
    _expect_close("initial force", initial.signal("force", "y"), 2, 1e-12)
    baseline.advance(1000)
    reloaded.advance(1000)
    accepted = baseline.sample_at_time(1, tolerance=1e-12)
    if accepted.index != 1000:
        raise ValueError(f"unexpected accepted index {accepted.index} at one second")
    position = accepted.signal("plant", "q")
    _expect_close("position at one second", position, REFERENCE_POSITION, 0.001)
    _compare_traces(baseline, reloaded, 1001)
    print(
        f"Initial force {initial.signal('force', 'y'):.9f} N. "
        f"Position at {accepted.time:.9f} s is {position:.9f} m "
        f"(analytic {REFERENCE_POSITION:.9f} m)."
    )
    print("Saved and reloaded model matched all 1,001 accepted samples.")

    disturbed = client.create_run(build_pilot(reference=0, disturbance=1), STEP_SIZE)
    _expect_close("disturbance initial force", disturbed.sample(0).signal("force", "y"), 1, 1e-12)
    disturbed.advance(1)
    kick = disturbed.sample(1)
    _expect_close("disturbance sample time", kick.time, STEP_SIZE, 1e-12)
    velocity = kick.signal("plant", "v")
    _expect_close("disturbance velocity", velocity, 0.001, 0.000001)
    print(f"Disturbance velocity after one step {velocity:.9f} m/s.")

    isolated = client.create_run(_build_isolation_case(), STEP_SIZE)
    endpoint = isolated.advance(1000)
    driven = endpoint.state(("driven", "integral"), "x")
    undriven = endpoint.state(("undriven", "integral"), "x")
    _expect_close("driven PI integral", driven, 1, 1e-12)
    _expect_close("undriven PI integral", undriven, 0, 0)
    print(f"Independent PI integrals {driven:.9f} and {undriven:.9f}.")

    _verify_pause_edit_restart(client, baseline)
    print("Pause and gain edit preserved the boundary. Restart matched a fresh tuned run.")


def _describe(snapshot: Snapshot) -> None:
    print(
        f"{snapshot.mode} at t={snapshot.time:.9f} s, "
        f"generation {snapshot.generation}, {snapshot.sample_count} samples. "
        f"q={snapshot.state('plant', 'q'):.9f}, v={snapshot.state('plant', 'v'):.9f}, "
        f"z={snapshot.state(('controller', 'integral'), 'x'):.9f}.",
        flush=True,
    )


def _observe(client: Client, base_url: str, model_path: Path) -> None:
    build_pilot().save(model_path)
    run = client.create_run(Diagram.load(model_path), STEP_SIZE)
    observer = run.observer()
    print(f"Open {base_url.rstrip('/')}/observer")
    print(f"Run ID {observer.run_id}")
    print(f"Observer credential {observer.credential}")
    print(
        "Commands: start [steps], pause, gain VALUE, continue [steps], "
        "sample INDEX, restart, status, quit."
    )
    one_argument = {"gain", "sample"}
    no_arguments = {"pause", "restart", "status", "quit"}
    batch_commands = {"start", "continue"}
    try:
        while True:
            try:
                parts = input("pilot> ").split()
            except (EOFError, KeyboardInterrupt):
                break
            if not parts:
                continue
            command, *arguments = parts
            try:
                if command in batch_commands and len(arguments) <= 1:
                    steps = int(arguments[0]) if arguments else 10000
                    _describe(run.start(steps).snapshot)
                elif command in no_arguments and not arguments:
                    if command == "quit":
                        break
                    if command == "pause":
                        _describe(run.pause())
                    elif command == "restart":
                        _describe(run.restart())
                    else:
                        _describe(run.snapshot())
                elif command in one_argument and len(arguments) == 1:
                    if command == "gain":
                        _describe(
                            run.edit_parameter(PROPORTIONAL_GAIN, "gain", float(arguments[0]))
                        )
                    else:
                        sample = run.sample(int(arguments[0]))
                        print(
                            f"Generation {sample.generation}, sample {sample.index}, "
                            f"t={sample.time:.9f} s, "
                            f"reference={sample.signal('reference', 'y'):.9f}, "
                            f"position={sample.signal('plant', 'q'):.9f} m.",
                            flush=True,
                        )
                else:
                    print("Enter a command with the indicated arguments.")
            except (ClientError, ValueError, LookupError) as error:
                print(error)
    finally:
        run.pause()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    endpoint = parser.add_mutually_exclusive_group(required=True)
    endpoint.add_argument("--base-url", help="HTTP server origin")
    endpoint.add_argument("--socket-path", help="Unix-domain socket for headless checks")
    parser.add_argument(
        "--model", type=Path, required=True, help="path for the saved pilot diagram"
    )
    parser.add_argument("--observe", action="store_true", help="open an interactive controller")
    arguments = parser.parse_args()
    if arguments.observe and arguments.base_url is None:
        parser.error("--observe requires --base-url for the browser's TCP listener")
    try:
        client = Client(base_url=arguments.base_url, socket_path=arguments.socket_path)
        if arguments.observe:
            _observe(client, arguments.base_url, arguments.model)
        else:
            verify_pilot(client, arguments.model)
    except (ClientError, ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
