"""Read and control runs on an rt-sym server."""

from __future__ import annotations

import math
import os
import time
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Literal, Mapping, Optional, Sequence, Union
from urllib.parse import urlencode

from ._scenario import Scenario, case_report
from .experiment import ExperimentPlan, ExperimentProgress
from .journal import JournalPage
from .model import Diagram
from .transport import ClientError, ProtocolError, ServerError, TransportError, _Transport

QualifiedName = tuple[tuple[str, ...], str]
Path = Union[str, Sequence[str]]
SignalSelection = Sequence[tuple[Path, str]]


def _segments(path: Path) -> tuple[str, ...]:
    return (path,) if isinstance(path, str) else tuple(path)


def _lookup(values: Mapping[QualifiedName, float], path: Path, member: str) -> float:
    return values[(_segments(path), member)]


def _named_values(records: list) -> Mapping[QualifiedName, float]:
    return MappingProxyType(
        {(tuple(record["instance"]), record["member"]): record["value"] for record in records}
    )


def _wire_selection(selection: SignalSelection) -> list[dict]:
    return [{"instance": _segments(path), "member": member} for path, member in selection]


def _require_finite(value: Optional[float], name: str) -> None:
    try:
        if type(value) in (int, float) and math.isfinite(value):
            return
    except OverflowError:
        pass
    raise ValueError(f"{name} must be a finite number")


def _decode(decoder, payload):
    try:
        return decoder(payload)
    except (KeyError, TypeError, ValueError) as error:
        raise ProtocolError(f"invalid server response: {error}") from error


class RunFailed(ClientError):
    """The server failed to advance the scheduled batch."""


class BatchInterrupted(ClientError):
    """The controller paused the batch before it completed."""


class BatchSuperseded(ClientError):
    """A new batch or restart replaced the requested result."""


class TraceResetError(ClientError):
    """The requested generation has been replaced by a restart."""

    def __init__(self, requested: int, current: int) -> None:
        self.requested = requested
        self.current = current
        super().__init__(f"trace generation changed from {requested} to {current}")


@dataclass(frozen=True)
class ProjectVariableBlocker:
    """One qualified recipient preventing a project variable edit."""

    kind: str
    instance: tuple[str, ...]
    member: str
    frozen_by: Optional[tuple[str, ...]] = None

    @classmethod
    def _parse(cls, payload: dict) -> ProjectVariableBlocker:
        frozen = payload.get("frozen_by")
        return cls(payload["kind"], tuple(payload["instance"]), payload["member"],
                   None if frozen is None else tuple(frozen))


@dataclass(frozen=True)
class ParameterOwner:
    """Ultimate owning project variable or exposed subsystem parameter."""

    kind: str
    name: Optional[str] = None
    instance: Optional[tuple[str, ...]] = None
    member: Optional[str] = None

    @classmethod
    def _parse(cls, payload: dict) -> ParameterOwner:
        return cls(payload["kind"], payload.get("name"),
                   tuple(payload["instance"]) if "instance" in payload else None,
                   payload.get("member"))


@dataclass(frozen=True)
class ParameterReading:
    """Confirmed setting, ultimate source, and any blocker on that source."""

    value: float
    owner: ParameterOwner
    exposed: bool
    active: bool
    blocker: Optional[ProjectVariableBlocker] = None

    @classmethod
    def _parse(cls, payload: dict) -> ParameterReading:
        blocker = payload.get("blocker")
        return cls(payload["value"], ParameterOwner._parse(payload["owner"]),
                   payload["exposed"], payload["active"],
                   None if blocker is None else ProjectVariableBlocker._parse(blocker))


@dataclass(frozen=True)
class AdaptiveStatus:
    initial_step: float
    min_step: float
    max_step: float
    abs_tol: float
    rel_tol: float
    last_step: Optional[float]
    rejected_steps: int

    @classmethod
    def _parse(cls, payload: dict) -> AdaptiveStatus:
        return cls(payload["initial_step"], payload["min_step"], payload["max_step"],
                   payload["abs_tol"], payload["rel_tol"], payload["last_step"],
                   payload["rejected_steps"])


@dataclass(frozen=True)
class Checkpoint:
    """A checkpoint saved at an exact accepted boundary."""

    checkpoint_id: int
    source_run_id: int
    source_generation: int
    index: int
    time: float
    label: str

    @classmethod
    def _parse(cls, payload: dict, **fields) -> Checkpoint:
        return cls(payload["checkpoint_id"], payload["source_run_id"], payload["source_generation"],
                   payload["index"], payload["time"], payload["label"], **fields)


@dataclass(frozen=True)
class CheckpointSchedulePosition:
    """The last applied schedule group in its original run and generation."""

    run_id: int
    generation: int
    group_index: int
    index: int
    time: float

    @classmethod
    def _parse(cls, payload: dict) -> CheckpointSchedulePosition:
        return cls(payload["run_id"], payload["generation"], payload["group_index"],
                   payload["index"], payload["time"])


@dataclass(frozen=True)
class CheckpointOrigin(Checkpoint):
    """The saved boundary from which an independent run was restored."""

    source_schedule: Optional[CheckpointSchedulePosition] = None

    @classmethod
    def _parse(cls, payload: dict) -> CheckpointOrigin:
        source = payload.get("source_schedule")
        return super()._parse(
            payload, source_schedule=None if source is None else CheckpointSchedulePosition._parse(source),
        )


@dataclass(frozen=True)
class StepInterval:
    """Target wall time between successive accepted step starts."""

    milliseconds: int

    def __post_init__(self) -> None:
        if type(self.milliseconds) is not int or not 1 <= self.milliseconds <= 60_000:
            raise ValueError("milliseconds must be an integer between 1 and 60000")


_Speed = Union[float, Literal["max"], StepInterval]


def _rate_or_max(value) -> Union[float, Literal["max"]]:
    if type(value) in (int, float) and 0.01 <= value <= 10:
        return value
    if type(value) is str and value == "max":
        return value
    raise ValueError('speed must be a rate between 0.01 and 10, "max" or a StepInterval')


def _parse_speed(value) -> _Speed:
    if type(value) is dict and value.keys() == {"step_interval_ms"}:
        return StepInterval(value["step_interval_ms"])
    return _rate_or_max(value)


@dataclass(frozen=True)
class Snapshot:
    time: float
    mode: str
    generation: int
    sample_count: int
    remaining_steps: int
    failure: Optional[str]
    states: Mapping[QualifiedName, float]
    signals: Mapping[QualifiedName, float]
    solver: str = "euler"
    frozen_paths: tuple[tuple[str, ...], ...] = ()
    disabled_paths: tuple[tuple[tuple[str, ...], str], ...] = ()
    project_variables: Mapping[str, float] = field(default_factory=dict)
    project_variable_blockers: Mapping[str, ProjectVariableBlocker] = field(default_factory=dict)
    parameters: Mapping[QualifiedName, ParameterReading] = field(default_factory=dict)
    adaptive: Optional[AdaptiveStatus] = None
    events: bool = False
    experiment: Optional[ExperimentProgress] = None
    record_states: bool = False
    speed: _Speed = "max"
    pace_pending: bool = False
    trace_start_time: float = 0
    origin: Optional[CheckpointOrigin] = None

    def signal(self, path: Path, member: str) -> float:
        return _lookup(self.signals, path, member)

    def state(self, path: Path, member: str) -> float:
        return _lookup(self.states, path, member)

    def parameter(self, path: Path, member: str) -> ParameterReading:
        """Look up a confirmed exposed or bound parameter by exact path and member."""
        return self.parameters[(_segments(path), member)]

    @classmethod
    def _parse(cls, payload: dict) -> Snapshot:
        adaptive = payload.get("adaptive")
        experiment = payload.get("experiment")
        origin = payload.get("origin")
        pace_pending = payload.get("pace_pending", False)
        if type(pace_pending) is not bool:
            raise ValueError("pace_pending must be a boolean")
        return cls(
            time=payload["time"],
            mode=payload["mode"],
            generation=payload["generation"],
            sample_count=payload["sample_count"],
            remaining_steps=payload["remaining_steps"],
            failure=payload["failure"],
            states=_named_values(payload["state"]),
            signals=_named_values(payload["signals"]),
            solver=payload.get("solver", "euler"),
            frozen_paths=tuple(tuple(path) for path in payload.get("frozen_paths", ())),
            disabled_paths=tuple((tuple(entry["path"]), entry["mode"])
                                 for entry in payload.get("disabled_paths", ())),
            project_variables=MappingProxyType(dict(payload.get("project_variables", {}))),
            project_variable_blockers=MappingProxyType({
                name: ProjectVariableBlocker._parse(blocker)
                for name, blocker in payload.get("project_variable_blockers", {}).items()
            }),
            parameters=MappingProxyType({
                (tuple(record["instance"]), record["member"]): ParameterReading._parse(record)
                for record in payload.get("parameters", ())
            }),
            adaptive=None if adaptive is None else AdaptiveStatus._parse(adaptive),
            events=payload.get("events", False),
            experiment=None if experiment is None else ExperimentProgress._parse(experiment),
            record_states=payload.get("record_states", False),
            speed=_parse_speed(payload.get("speed", "max")),
            pace_pending=pace_pending,
            trace_start_time=payload.get("trace_start_time", 0),
            origin=None if origin is None else CheckpointOrigin._parse(origin),
        )


@dataclass(frozen=True)
class Batch:
    """Acknowledgement of a specific step batch within a run."""

    run_id: int
    batch_id: int
    run_scope: str
    snapshot: Snapshot


@dataclass(frozen=True)
class StopReason:
    """Why a bounded batch stopped and which observation it used."""

    kind: str
    basis: str

    @classmethod
    def _parse(cls, payload: dict) -> StopReason:
        kind, basis = payload["kind"], payload["basis"]
        if kind not in ("time_reached", "condition_met", "step_limit") or basis not in ("live", "accepted"):
            raise ValueError("invalid bounded batch stop reason")
        return cls(kind, basis)


@dataclass(frozen=True)
class RunUntilResult:
    """Immutable endpoint and reason from a completed run-until batch."""

    endpoint: Snapshot
    stop_reason: StopReason


@dataclass(frozen=True)
class Cursor:
    """The index of the next page within one trace generation."""

    generation: int
    index: int


@dataclass(frozen=True)
class Sample:
    index: int
    generation: int
    time: float
    signals: Mapping[QualifiedName, float]

    def signal(self, path: Path, member: str) -> float:
        return _lookup(self.signals, path, member)


@dataclass(frozen=True)
class SamplePage:
    generation: int
    reset: bool
    next_index: int
    samples: tuple[Sample, ...]

    @property
    def cursor(self) -> Cursor:
        return Cursor(self.generation, self.next_index)

    @classmethod
    def _parse(cls, payload: dict) -> SamplePage:
        generation = payload["generation"]
        return cls(
            generation,
            payload["reset"],
            payload["next_index"],
            tuple(
                Sample(
                    record["index"], generation, record["time"],
                    _named_values(record["signals"]),
                )
                for record in payload["samples"]
            ),
        )


@dataclass(frozen=True)
class FrameReading:
    """A recorded number or the reason a known reading is unavailable."""

    value: Optional[float]
    unavailable: Optional[Literal["inactive", "state_not_recorded"]] = None

    @classmethod
    def _parse(cls, record: dict) -> FrameReading:
        value = record["value"]
        unavailable = record.get("unavailable")
        if value is None:
            if unavailable not in ("inactive", "state_not_recorded"):
                raise ValueError("missing or unknown frame unavailability reason")
        else:
            _require_finite(value, "recorded frame value")
            if unavailable is not None:
                raise ValueError("a recorded frame value cannot include an unavailable reason")
        return cls(value, unavailable)


@dataclass(frozen=True)
class RecordedFrame:
    """A projected accepted boundary and its generation's extent at read time."""

    generation: int
    index: int
    time: float
    first_index: int
    first_time: float
    last_index: int
    last_time: float
    record_states: bool
    signals: Mapping[QualifiedName, FrameReading]
    states: Mapping[QualifiedName, FrameReading]

    def signal(self, path: Path, member: str) -> FrameReading:
        return self.signals[(_segments(path), member)]

    def state(self, path: Path, member: str) -> FrameReading:
        return self.states[(_segments(path), member)]

    @classmethod
    def _parse(cls, payload: dict) -> RecordedFrame:
        def readings(records: list) -> Mapping[QualifiedName, FrameReading]:
            return MappingProxyType({
                (tuple(record["instance"]), record["member"]): FrameReading._parse(record)
                for record in records
            })

        return cls(
            payload["generation"], payload["index"], payload["time"],
            payload["first_index"], payload["first_time"], payload["last_index"],
            payload["last_time"], payload["record_states"],
            readings(payload["signals"]), readings(payload["states"]),
        )


class Client:
    """A connection to an HTTP/JSON server over TCP or a local Unix socket."""

    def __init__(
        self,
        *,
        base_url: Optional[str] = None,
        socket_path: Optional[Union[str, os.PathLike]] = None,
        timeout: Optional[float] = None,
    ) -> None:
        self._transport = _Transport(base_url, socket_path, 5.0 if timeout is None else timeout)
        self._case_timeout = 120.0 if timeout is None else timeout

    def create_run(
        self, diagram: Diagram, step_size: float, *, solver: Optional[str] = None,
        min_step: Optional[float] = None, max_step: Optional[float] = None,
        abs_tol: Optional[float] = None, rel_tol: Optional[float] = None,
        events: bool = False, experiment: Optional[ExperimentPlan] = None,
        record_states: bool = False,
    ) -> Controller:
        """Create a fixed or adaptive run, optionally locating switching events."""
        if type(events) is not bool:
            raise ValueError("events must be a bool")
        if type(record_states) is not bool:
            raise ValueError("record_states must be a bool")
        data = {"model": diagram.to_dict(), "step_size": step_size}
        if record_states:
            data["record_states"] = True
        if experiment is not None:
            if not isinstance(experiment, ExperimentPlan):
                raise ValueError("experiment must be an ExperimentPlan")
            if not events:
                raise ValueError("experiment requires events=True")
            data["experiment"] = experiment.to_dict()
        if events:
            data["events"] = True
        if solver is not None:
            data["solver"] = solver
        adaptive = {name: value for name, value in (
            ("min_step", min_step), ("max_step", max_step), ("abs_tol", abs_tol), ("rel_tol", rel_tol),
        ) if value is not None}
        if adaptive:
            data["adaptive"] = adaptive
        if experiment is not None:
            result = self._transport.request("POST", "/v1/runs", data=data, compact_json=True)
        else:
            result = self._transport.request("POST", "/v1/runs", data=data)
        return self._created(result)

    def _created(self, result: dict) -> Controller:
        return _decode(
            lambda data: Controller(
                self._transport, data["run_id"], data["controller"], data["observer"]
            ),
            result,
        )

    def run_scenario(self, scenario: Scenario) -> tuple[dict, ...]:
        """Run each case privately and return its report in file order."""
        if not isinstance(scenario, Scenario):
            raise ValueError("scenario must be a Scenario")
        data = scenario.to_dict()
        return tuple(self._run_case(data, index) for index in range(len(data["cases"])))

    def inspect_case(self, scenario: Scenario, case_index: int) -> tuple[dict, Controller]:
        """Replay one case and keep its paused run for frame and journal reads."""
        if not isinstance(scenario, Scenario):
            raise ValueError("scenario must be a Scenario")
        data = scenario.to_dict()
        if type(case_index) is not int or not 0 <= case_index < len(data["cases"]):
            raise ValueError("case_index must be a zero-based case index in this scenario")
        return self._run_case(data, case_index, inspect=True)

    def _run_case(self, data: dict, index: int, *, inspect: bool = False):
        path = f"/v1/scenarios/run?case={index}" + ("&inspect=true" if inspect else "")
        payload = self._transport.request(
            "POST", path, data=data, compact_json=True, timeout=self._case_timeout,
        )
        report = _decode(lambda response: case_report(response, data, index), payload)
        if inspect:
            return report, self._created(payload.get("created"))
        return report

    def observer(self, run_id: int, credential: str) -> Observer:
        """Attach using an observer handle obtained when the run was created."""
        return Observer(self._transport, run_id, credential)

    def controller(self, run_id: int, credential: str) -> Controller:
        """Attach using an existing controller handle."""
        return Controller(self._transport, run_id, credential)


class Observer:
    """Read current observations and accepted samples from a run."""

    def __init__(self, transport: _Transport, run_id: int, credential: str) -> None:
        if type(run_id) is not int or run_id < 1:
            raise ValueError("run_id must be a positive integer")
        if not isinstance(credential, str) or len(credential) == 0 or any(
            not (33 <= ord(char) <= 126) for char in credential
        ):
            raise ValueError("credential must be a nonempty printable ASCII token")
        self._transport = transport
        self.run_id = run_id
        self.credential = credential

    def _request(self, method: str, resource: str, **kwargs) -> dict:
        return self._transport.request(
            method, f"/v1/runs/{self.run_id}/{resource}",
            credential=self.credential, **kwargs,
        )

    def model(self) -> Diagram:
        """Retrieve the uploaded model, including its saved initial configuration."""
        return _decode(Diagram.from_dict, self._request("GET", "model"))

    def snapshot(self) -> Snapshot:
        return _decode(Snapshot._parse, self._request("GET", "snapshot"))

    def journal(
        self, *, generation: Optional[int] = None, sequence: int = 0, limit: int = 128,
    ) -> JournalPage:
        """Read committed transition records and current alarm states without reading the trace."""
        if generation is not None and (type(generation) is not int or generation < 0):
            raise ValueError("journal generation must be a nonnegative integer")
        if type(sequence) is not int or sequence < 0:
            raise ValueError("journal sequence must be a nonnegative integer")
        if type(limit) is not int or not 1 <= limit <= 128:
            raise ValueError("journal limit must be an integer between 1 and 128")
        query = {"sequence": sequence, "limit": limit}
        if generation is not None:
            query["generation"] = generation
        return _decode(JournalPage._parse, self._request("GET", f"journal?{urlencode(query)}"))

    def samples(
        self,
        cursor: Optional[Cursor] = None,
        *,
        limit: int = 128,
        signals: Optional[SignalSelection] = None,
    ) -> SamplePage:
        """Read one page, optionally selecting outputs by (path, member)."""
        generation = cursor.generation if cursor else None
        index = cursor.index if cursor else 0
        return self._page(index, generation, limit, signals)

    def _page(
        self, index: int, generation: Optional[int], limit: int,
        signals: Optional[SignalSelection],
    ) -> SamplePage:
        query = {"index": index, "limit": limit}
        if generation is not None:
            query["generation"] = generation
        if signals is None:
            payload = self._request("GET", f"samples?{urlencode(query)}")
        else:
            payload = self._request(
                "POST", "samples/query", data={**query, "signals": _wire_selection(signals)}
            )
        return _decode(SamplePage._parse, payload)

    def sample(
        self,
        index: int,
        *,
        generation: Optional[int] = None,
        signals: Optional[SignalSelection] = None,
    ) -> Sample:
        """Read one accepted sample by its index in the requested generation."""
        page = self._page(index, generation, 1, signals)
        if page.reset:
            raise TraceResetError(generation, page.generation)
        if not page.samples:
            raise IndexError(f"accepted sample {index} is not available")
        return page.samples[0]

    def frame(
        self, *, generation: int, index: Optional[int] = None, time: Optional[float] = None,
        signals: SignalSelection = (), states: SignalSelection = (),
    ) -> RecordedFrame:
        """Read one accepted frame by index or at or before a clamped model time."""
        if type(generation) is not int or generation < 0:
            raise ValueError("frame generation must be a nonnegative integer")
        if (index is None) == (time is None):
            raise ValueError("provide exactly one frame index or time")
        data = {"generation": generation}
        if index is not None:
            if type(index) is not int or index < 0:
                raise ValueError("frame index must be a nonnegative integer")
            data["index"] = index
        else:
            _require_finite(time, "frame time")
            data["time"] = time
        if signals:
            data["signals"] = _wire_selection(signals)
        if states:
            data["states"] = _wire_selection(states)
        try:
            payload = self._request("POST", "samples/frame", data=data, compact_json=True)
        except ServerError as error:
            if error.status == 409 and error.generation is not None:
                raise TraceResetError(generation, error.generation) from error
            raise
        return _decode(RecordedFrame._parse, payload)

    def sample_at_time(
        self,
        model_time: float,
        *,
        tolerance: float,
        generation: Optional[int] = None,
        signals: Optional[SignalSelection] = None,
    ) -> Sample:
        """Return the nearest accepted sample within the given absolute tolerance."""
        if not math.isfinite(model_time) or not math.isfinite(tolerance) or tolerance < 0:
            raise ValueError("model_time and nonnegative tolerance must be finite")
        snapshot = self.snapshot()
        if generation is not None and snapshot.generation != generation:
            raise TraceResetError(generation, snapshot.generation)
        low, high = 0, snapshot.sample_count
        nearest = None
        distance = math.inf
        while low < high:
            index = (low + high) // 2
            sample = self.sample(index, generation=snapshot.generation, signals=signals)
            difference = abs(sample.time - model_time)
            if nearest is None or (difference, sample.index) < (distance, nearest.index):
                nearest, distance = sample, difference
            if sample.time < model_time:
                low = index + 1
            elif sample.time > model_time:
                high = index
            else:
                break
        if nearest is None or distance > tolerance:
            raise LookupError(f"no accepted sample within {tolerance} of time {model_time}")
        return nearest


class Controller(Observer):
    """Read a run and issue controller commands."""

    def __init__(
        self,
        transport: _Transport,
        run_id: int,
        credential: str,
        observer_credential: Optional[str] = None,
        origin: Optional[CheckpointOrigin] = None,
    ) -> None:
        super().__init__(transport, run_id, credential)
        self._observer_credential = observer_credential
        self.origin = origin

    def observer(self) -> Observer:
        if self._observer_credential is None:
            raise ValueError("use the observer credential returned when creating the run")
        return Observer(self._transport, self.run_id, self._observer_credential)

    def _control(self, command: str, data: Optional[dict] = None) -> Snapshot:
        return _decode(Snapshot._parse, self._request("POST", command, data=data))

    def start(self, steps: int) -> Batch:
        """Schedule a bounded batch, either at creation or after a pause."""
        return self._start_batch({"steps": steps})

    def _start_batch(self, request: dict) -> Batch:
        payload = self._request("POST", "start", data=request)
        return _decode(
            lambda data: Batch(
                self.run_id, data["batch_id"], data["run_scope"], Snapshot._parse(data)
            ),
            payload,
        )

    def pause(self) -> Snapshot:
        return self._control("pause")

    def set_speed(
        self, speed: _Speed, *, generation: Optional[int] = None,
    ) -> Snapshot:
        """Set the server's simulation speed at a confirmed run generation."""
        if isinstance(speed, StepInterval):
            setting = {"step_interval_ms": speed.milliseconds}
        else:
            setting = _rate_or_max(speed)
        if generation is None:
            generation = self.snapshot().generation
        if type(generation) is not int or generation < 0:
            raise ValueError("generation must be a nonnegative integer")
        return self._control("speed", {"speed": setting, "generation": generation})

    def edit_parameter(self, path: Path, member: str, value: float,
                       *, generation: Optional[int] = None) -> Snapshot:
        """Tune a paused parameter. Supply the confirmed generation for subsystem members."""
        data = {"instance": _segments(path), "member": member, "value": value}
        if generation is not None:
            data["generation"] = generation
        return self._control("parameter", data)

    def edit_project_variable(self, name: str, value: float, *, generation: int) -> Snapshot:
        """Atomically adjust a project variable and all its active recipients while paused."""
        return self._control("project-variable", {"name": name, "value": value, "generation": generation})

    def set_frozen(self, path: Path, frozen: bool, *, generation: int) -> Snapshot:
        """Freeze or release one placed block at the current accepted boundary."""
        return self._control(
            "freeze", {"instance": _segments(path), "frozen": frozen, "generation": generation}
        )

    def restart(self) -> Snapshot:
        return self._control("restart")

    def checkpoints(self) -> tuple[Checkpoint, ...]:
        """List the saved checkpoints for this source run in capture order."""
        return _decode(
            lambda payload: tuple(Checkpoint._parse(item) for item in payload["checkpoints"]),
            self._request("GET", "checkpoints"),
        )

    def save_checkpoint(self, label: str, *, generation: int, index: int) -> Checkpoint:
        """Save the current paused boundary if its generation and index still match."""
        if not isinstance(label, str) or not label.strip() or len(label.encode("utf-8")) > 160:
            raise ValueError("checkpoint label must be nonblank and at most 160 UTF-8 bytes")
        if type(generation) is not int or generation < 0 or type(index) is not int or index < 0:
            raise ValueError("checkpoint generation and index must be nonnegative integers")
        return _decode(Checkpoint._parse, self._request("POST", "checkpoints", data={
            "label": label, "generation": generation, "index": index,
        }))

    def delete_checkpoint(self, checkpoint_id: int) -> None:
        """Delete saved checkpoint data while leaving any restored runs available."""
        if type(checkpoint_id) is not int or checkpoint_id < 1:
            raise ValueError("checkpoint_id must be a positive integer")
        self._request("DELETE", f"checkpoints/{checkpoint_id}")

    def restore_checkpoint(self, checkpoint_id: int, *, attempt_id: str) -> Controller:
        """Restore a paused branch. Reuse attempt_id after an uncertain result."""
        if type(checkpoint_id) is not int or checkpoint_id < 1:
            raise ValueError("checkpoint_id must be a positive integer")
        if (not isinstance(attempt_id, str) or not 1 <= len(attempt_id) <= 64
                or not attempt_id.isascii()
                or not all(char.isalnum() or char in "_-" for char in attempt_id)):
            raise ValueError("attempt_id must contain 1 to 64 ASCII letters, digits, underscores or hyphens")
        return _decode(
            lambda data: Controller(self._transport, data["run_id"], data["controller"],
                                    data["observer"], CheckpointOrigin._parse(data["origin"])),
            self._request("POST", f"checkpoints/{checkpoint_id}/restore", data={"attempt_id": attempt_id}),
        )

    def advance(
        self, steps: int, *, timeout: float = 10.0, poll_interval: float = 0.01
    ) -> Snapshot:
        """Start a batch and wait for its accepted endpoint."""
        self._validate_wait(timeout, poll_interval)
        return self.wait(self.start(steps), timeout=timeout, poll_interval=poll_interval)

    def run_until(
        self, *, time: Optional[float] = None, signal: Optional[tuple[Path, str]] = None,
        threshold: Optional[float] = None, relation: str = "ge", locate: bool = False,
        max_steps: int = 10_000, generation: Optional[int] = None,
        timeout: float = 10.0, poll_interval: float = 0.01,
    ) -> RunUntilResult:
        """Advance to one absolute time or scalar threshold within an accepted-step budget."""
        self._validate_wait(timeout, poll_interval)
        if type(max_steps) is not int or not 1 <= max_steps <= 10_000:
            raise ValueError("max_steps must be an integer from 1 to 10000")
        if type(locate) is not bool:
            raise ValueError("locate must be a bool")
        if (time is None) == (signal is None):
            raise ValueError("choose exactly one time or signal stop target")
        if time is not None:
            if threshold is not None or relation != "ge" or locate:
                raise ValueError("threshold, relation and locate require a signal target")
            _require_finite(time, "target time")
            until = {"time": time}
        else:
            _require_finite(threshold, "signal threshold")
            if relation not in ("ge", "le"):
                raise ValueError("relation must be ge or le")
            if not isinstance(signal, (tuple, list)) or len(signal) != 2:
                raise ValueError("signal must be a (path, member) pair")
            path, member = signal
            if not isinstance(path, (str, tuple, list)):
                raise ValueError("signal path must be a name or an ordered path of names")
            if not isinstance(member, str):
                raise ValueError("signal member must be a string")
            segments = _segments(path)
            if not segments or not all(isinstance(part, str) for part in segments):
                raise ValueError("signal path must contain instance names")
            until = {"condition": {
                "signal": {"instance": segments, "member": member},
                "relation": relation, "threshold": threshold, "locate": locate,
            }}
        if generation is None:
            generation = self.snapshot().generation
        if type(generation) is not int or generation < 0:
            raise ValueError("generation must be a nonnegative integer")
        started = self._start_batch({"steps": max_steps, "generation": generation, "until": until})
        endpoint, reason = self._wait_endpoint(started, timeout, poll_interval)
        if reason is None:
            raise ProtocolError("completed bounded batch has no stop reason")
        return RunUntilResult(endpoint, reason)

    def wait(
        self, started: Batch, *, timeout: float = 10.0, poll_interval: float = 0.01
    ) -> Snapshot:
        """Wait for the endpoint of a batch acknowledged by start()."""
        self._validate_wait(timeout, poll_interval)
        endpoint, _ = self._wait_endpoint(started, timeout, poll_interval)
        return endpoint

    def _wait_endpoint(
        self, started: Batch, timeout: float, poll_interval: float,
    ) -> tuple[Snapshot, Optional[StopReason]]:
        if started.run_id != self.run_id:
            raise ValueError("the batch was issued for a different run")
        description = f"batch {started.batch_id}"
        timeout_message = f"{description} did not finish in time"
        deadline = time.monotonic() + timeout
        query = urlencode({"run_scope": started.run_scope})
        resource = f"batches/{started.batch_id}?{query}"
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(timeout_message)
            try:
                receipt = self._request("GET", resource, deadline=deadline)
            except (TimeoutError, TransportError) as error:
                if time.monotonic() >= deadline:
                    raise TimeoutError(timeout_message) from error
                raise
            if time.monotonic() >= deadline:
                raise TimeoutError(timeout_message)
            if receipt.get("batch_id") != started.batch_id:
                raise ProtocolError("server returned a receipt for a different batch")
            status = receipt.get("status")
            if status == "completed":
                snapshot = _decode(Snapshot._parse, receipt.get("endpoint"))
                if time.monotonic() >= deadline:
                    raise TimeoutError(timeout_message)
                reason = receipt.get("stop_reason")
                return snapshot, None if reason is None else _decode(StopReason._parse, reason)
            if status == "interrupted":
                raise BatchInterrupted(f"{description} was paused before it completed")
            if status == "superseded":
                raise BatchSuperseded(f"{description} was superseded")
            if status == "failed":
                raise RunFailed(receipt.get("failure") or f"{description} failed")
            if status != "active":
                raise ProtocolError("server returned an unknown batch status")
            time.sleep(min(poll_interval, max(0, deadline - time.monotonic())))

    @staticmethod
    def _validate_wait(timeout: float, poll_interval: float) -> None:
        if not all(math.isfinite(value) and value > 0 for value in (timeout, poll_interval)):
            raise ValueError("wait timeout and poll interval must be finite and positive")
