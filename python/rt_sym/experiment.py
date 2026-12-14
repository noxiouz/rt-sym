"""Author an exact-time experiment plan without a server."""

from __future__ import annotations

import json
import math
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Mapping, Optional, Union

_MAX_BYTES = 256 * 1024
_MAX_WRITES = 1024
_MAX_ALARMS = 128
_MAX_LABEL = 160


def _text(value: object, field: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a string")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError(f"{field} must be well-formed UTF-8 text") from error
    return value


def _number(value: object, field: str) -> Union[int, float]:
    if type(value) in (int, float):
        try:
            result = float(value)
            if math.isfinite(result):
                if result.is_integer() and abs(result) < 10 ** 16 and not (result == 0 and math.copysign(1, result) < 0):
                    return int(result)
                return result
        except OverflowError:
            pass
    raise ValueError(f"{field} must be a finite number")


def _object_pairs(pairs: list) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate experiment JSON field {key!r}")
        result[key] = value
    return result


class ExperimentPlan:
    """A validated version-1 schedule independent of the executable diagram."""

    def __init__(self, data: dict) -> None:
        self._data = self._validated(data)

    @classmethod
    def from_dict(cls, data: dict) -> ExperimentPlan:
        """Validate and copy a plan with exact owner names and stable time order."""
        return cls(data)

    def to_dict(self) -> dict:
        """Return a detached JSON-compatible plan."""
        return deepcopy(self._data)

    @classmethod
    def load(cls, path) -> ExperimentPlan:
        """Read a local UTF-8 plan file of at most 256 KiB."""
        with Path(path).open("rb") as handle:
            content = handle.read(_MAX_BYTES + 1)
        if len(content) > _MAX_BYTES:
            raise ValueError("experiment plan exceeds 256 KiB")
        try:
            data = json.loads(content.decode("utf-8-sig"), object_pairs_hook=_object_pairs)
        except UnicodeDecodeError as error:
            raise ValueError("experiment plan must be UTF-8") from error
        return cls.from_dict(data)

    def save(self, path) -> None:
        """Save a detached plan as UTF-8 JSON."""
        text = json.dumps(self._data, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
        if len(text.encode("utf-8")) > _MAX_BYTES:
            text = json.dumps(self._data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        Path(path).write_text(text, encoding="utf-8")

    @staticmethod
    def _validated(data: dict) -> dict:
        if not isinstance(data, dict) or data.keys() - {"alarms"} != {"kind", "version", "writes"}:
            raise ValueError("experiment plan requires kind, version and writes")
        if data["kind"] != "rt-sym-experiment" or type(data["version"]) is not int or data["version"] != 1:
            raise ValueError("expected a version-1 rt-sym-experiment plan")
        rows = data["writes"]
        if not isinstance(rows, list) or len(rows) > _MAX_WRITES:
            raise ValueError("experiment writes must be an array of at most 1024 rows")
        writes, seen = [], set()
        for row in rows:
            if not isinstance(row, dict) or row.keys() - {"label"} != {"time", "target", "value"}:
                raise ValueError("experiment write requires time, target and value, with an optional label")
            time = _number(row["time"], "write time")
            if time < 0:
                raise ValueError("write time must be nonnegative")
            time = time or 0
            value = _number(row["value"], "write value") or 0
            target = row["target"]
            if not isinstance(target, dict):
                raise ValueError("expected a named experiment target")
            kind = target.get("kind")
            if kind == "project_variable" and target.keys() == {"kind", "name"}:
                name = _text(target["name"], "project variable")
                owner = kind, name
                normalized = {"kind": kind, "name": name}
            elif kind == "parameter" and target.keys() == {"kind", "path", "member"}:
                path = target["path"]
                if not isinstance(path, list) or not path:
                    raise ValueError("parameter path must be a nonempty array")
                parts = [_text(part, "path segment") for part in path]
                member = _text(target["member"], "parameter member")
                owner = kind, tuple(parts), member
                normalized = {"kind": kind, "path": parts, "member": member}
            else:
                raise ValueError("expected an exact project variable or qualified parameter target")
            key = (time, owner)
            if key in seen:
                raise ValueError(f"duplicate experiment write at {time} s for {owner!r}")
            seen.add(key)
            write = {"time": time, "target": normalized, "value": value}
            if "label" in row:
                text = _text(row["label"], "write label")
                if len(text.encode("utf-8")) > _MAX_LABEL:
                    raise ValueError("write label exceeds 160 UTF-8 bytes")
                write["label"] = text
            writes.append(write)
        writes.sort(key=lambda write: write["time"])
        result = {"kind": "rt-sym-experiment", "version": 1, "writes": writes}
        if "alarms" in data:
            declared = data["alarms"]
            if not isinstance(declared, list) or len(declared) > _MAX_ALARMS:
                raise ValueError("experiment alarms must be an array of at most 128 declarations")
            alarms, names = [], set()
            for alarm in declared:
                if not isinstance(alarm, dict) or alarm.keys() != {"name", "signal"}:
                    raise ValueError("experiment alarm requires a name and a signal")
                name = _text(alarm["name"], "alarm name")
                if not name or len(name.encode("utf-8")) > _MAX_LABEL:
                    raise ValueError("alarm name must contain between 1 and 160 UTF-8 bytes")
                if name in names:
                    raise ValueError(f"duplicate alarm name {name!r}")
                names.add(name)
                signal = alarm["signal"]
                if not isinstance(signal, dict) or signal.keys() != {"instance", "member"}:
                    raise ValueError("alarm signal requires an exact instance path and member")
                path = signal["instance"]
                if not isinstance(path, list) or not path:
                    raise ValueError("alarm signal needs a nonempty instance path")
                alarms.append({"name": name, "signal": {
                    "instance": [_text(part, "path segment") for part in path],
                    "member": _text(signal["member"], "signal member"),
                }})
            result["alarms"] = alarms
        if len(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")) > _MAX_BYTES:
            raise ValueError("experiment plan exceeds 256 KiB")
        return result


@dataclass(frozen=True)
class AppliedExperimentWrite:
    target: Mapping[str, Union[str, tuple[str, ...]]]
    previous: float
    value: float
    label: Optional[str]


@dataclass(frozen=True)
class ExperimentStamp:
    generation: int
    group_index: int
    index: int
    time: float
    writes: tuple[AppliedExperimentWrite, ...]

    @classmethod
    def _parse(cls, data: dict) -> ExperimentStamp:
        writes = []
        for write in data["writes"]:
            target = dict(write["target"])
            if "path" in target:
                target["path"] = tuple(target["path"])
            writes.append(AppliedExperimentWrite(
                MappingProxyType(target), write["previous"], write["value"], write.get("label"),
            ))
        return cls(data["generation"], data["group_index"], data["index"], data["time"], tuple(writes))


@dataclass(frozen=True)
class ExperimentProgress:
    total_writes: int
    applied_writes: int
    applied_groups: int
    next_time: Optional[float]
    latest: Optional[ExperimentStamp]

    @classmethod
    def _parse(cls, data: dict) -> ExperimentProgress:
        stamp = data["latest"]
        return cls(data["total_writes"], data["applied_writes"], data["applied_groups"], data["next_time"],
                   None if stamp is None else ExperimentStamp._parse(stamp))
