"""Read typed event and alarm journal pages from a hosted run."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

from .experiment import ExperimentStamp


@dataclass(frozen=True)
class AlarmStatus:
    name: str
    state: Literal["active", "inactive", "unavailable"]


@dataclass(frozen=True)
class ControlMode:
    mode: Literal["off", "armed", "on"]
    deadline: Optional[float] = None


@dataclass(frozen=True)
class JournalTarget:
    instance: tuple[str, ...]
    member: Optional[str] = None


@dataclass(frozen=True)
class JournalRecord:
    sequence: int
    index: int
    time: float
    basis: Literal["startup", "accepted", "live", "failure"]
    kind: Literal[
        "schedule_applied", "control_transition", "alarm_raised", "alarm_cleared", "batch_failed",
    ]
    label: str
    targets: tuple[JournalTarget, ...]
    group: Optional[ExperimentStamp] = None
    operation: Optional[str] = None
    previous: Optional[ControlMode] = None
    current: Optional[ControlMode] = None
    alarm: Optional[str] = None
    batch_id: Optional[int] = None
    error: Optional[str] = None
    attempted_time: Optional[float] = None
    omitted_details: bool = False
    omitted_targets: int = 0

    @classmethod
    def _parse(cls, data: dict) -> JournalRecord:
        fields = dict(data)
        fields["targets"] = tuple(
            JournalTarget(tuple(target["instance"]), target.get("member"))
            for target in data["targets"]
        )
        if "group" in fields:
            fields["group"] = ExperimentStamp._parse(fields["group"])
        for field in ("previous", "current"):
            if field in fields:
                fields[field] = ControlMode(**fields[field])
        return cls(**fields)


@dataclass(frozen=True)
class JournalGap:
    start: int
    end: int


@dataclass(frozen=True)
class JournalPage:
    generation: int
    reset: bool
    oldest_sequence: int
    next_sequence: int
    head_sequence: int
    gap: Optional[JournalGap]
    records: tuple[JournalRecord, ...]
    alarms: tuple[AlarmStatus, ...]

    @classmethod
    def _parse(cls, data: dict) -> JournalPage:
        return cls(
            data["generation"], data["reset"], data["oldest_sequence"], data["next_sequence"],
            data["head_sequence"], None if data["gap"] is None else JournalGap(**data["gap"]),
            tuple(JournalRecord._parse(record) for record in data["records"]),
            tuple(AlarmStatus(**alarm) for alarm in data["alarms"]),
        )
