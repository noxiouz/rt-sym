"""Portable scenario documents and the reports for their individual cases."""

from __future__ import annotations

import json
from pathlib import Path

from .definition_import import check_json_data
from .experiment import ExperimentPlan, _number
from .model import Diagram, _finite_decimal, _unique_object

_MAX_BYTES = 2 * 1024 * 1024


def _compact(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _integer(text: str) -> int:
    # Reject out-of-range literals before constructing an arbitrary-precision integer.
    _finite_decimal(text)
    return int(text)


def _fields(value, required, label, optional=()):
    if not isinstance(value, dict) or value.keys() - optional != required:
        raise ValueError(f"invalid {label} fields, expected {', '.join(sorted(required))}")


def _named(items, label, limit):
    if not isinstance(items, list) or not 1 <= len(items) <= limit:
        raise ValueError(f"expected 1 to {limit} {label}s")
    names = set()
    for item in items:
        name = item.get("name") if isinstance(item, dict) else None
        if not isinstance(name, str) or not name.strip() or len(name.encode("utf-8")) > 160:
            raise ValueError(f"{label} name must be nonblank and fit in 160 UTF-8 bytes")
        if name in names:
            raise ValueError(f"duplicate {label} name {name!r}")
        names.add(name)
        yield item


def _settings(value) -> dict:
    required = {"solver", "step_size", "events", "record_states", "end_time", "max_steps"}
    _fields(value, required, "settings", {"adaptive"})
    solver = value["solver"]
    if solver not in ("euler", "rk4", "dopri5"):
        raise ValueError("expected an euler, rk4 or dopri5 solver")
    if value["events"] is not True or type(value["record_states"]) is not bool:
        raise ValueError("events must be true and record_states must be a Boolean")
    if type(value["max_steps"]) is not int or not 1 <= value["max_steps"] <= 10_000:
        raise ValueError("max_steps must be an integer from 1 to 10000")
    settings = value.copy()
    for key in ("step_size", "end_time"):
        settings[key] = _number(value[key], key)
        if settings[key] <= 0:
            raise ValueError(f"{key} must be positive")
    if solver == "dopri5":
        adaptive = value.get("adaptive")
        _fields(adaptive, {"abs_tol", "rel_tol", "min_step", "max_step"}, "adaptive")
        options = {key: _number(number, key) for key, number in adaptive.items()}
        if not 0 < options["min_step"] <= settings["step_size"] <= options["max_step"]:
            raise ValueError("expected 0 < min_step <= step_size <= max_step")
        if options["abs_tol"] <= 0 or options["rel_tol"] < 0:
            raise ValueError("abs_tol must be positive and rel_tol nonnegative")
        settings["adaptive"] = options
    elif "adaptive" in value:
        raise ValueError("adaptive settings require dopri5")
    return settings


def _signal(value, label):
    _fields(value, {"instance", "member"}, label)
    path = value["instance"]
    if not isinstance(path, list) or not path or not all(isinstance(part, str) for part in path):
        raise ValueError(f"{label} requires a nonempty instance path of strings")
    if not isinstance(value["member"], str):
        raise ValueError(f"{label} member must be a string")


def _check(value) -> dict:
    required = {"name", "kind", "signal"}
    check = value.copy()
    kind = check.get("kind")
    if kind == "range":
        _fields(check, required, "range", {"min", "max"})
        bounds = check.keys() & {"min", "max"}
        for key in bounds:
            check[key] = _number(check[key], key)
        if not bounds or (len(bounds) == 2 and check["min"] > check["max"]):
            raise ValueError("range needs at least one bound and min <= max")
    elif kind in ("min_high", "response"):
        required.add("seconds")
        if kind == "response":
            required.add("trigger")
        _fields(check, required, kind)
        if kind == "response":
            _signal(check["trigger"], "trigger")
        seconds = _number(check["seconds"], "seconds")
        if seconds < 0 or (kind == "min_high" and seconds == 0):
            raise ValueError("seconds must be positive for min_high and nonnegative for response")
        check["seconds"] = seconds
    else:
        raise ValueError("expected a range, min_high or response check")
    _signal(check["signal"], "signal")
    return check


class Scenario:
    """A validated version-1 scenario independent of the server and its runs."""

    def __init__(self, data: dict) -> None:
        _fields(data, {"kind", "version", "model", "settings", "cases", "checks"}, "scenario")
        if data["kind"] != "rt-sym-scenario" or type(data["version"]) is not int or data["version"] != 1:
            raise ValueError("expected a version-1 rt-sym-scenario")
        settings = _settings(data["settings"])
        cases = []
        for case in _named(data["cases"], "case", 16):
            _fields(case, {"name", "experiment"}, "case")
            plan = ExperimentPlan.from_dict(case["experiment"])
            cases.append({"name": case["name"], "experiment": plan.to_dict()})
        checks = [_check(check) for check in _named(data["checks"], "check", 32)]
        if len(_compact(checks)) > 64 * 1024:
            raise ValueError("scenario checks exceed 64 KiB")
        check_json_data("scenario model", data["model"])
        try:
            model = Diagram.from_dict(data["model"]).to_dict()
        except (TypeError, LookupError, AttributeError, RecursionError) as error:
            # Malformed nested placements can fail during binding lookup or normalization.
            raise ValueError(f"invalid scenario model structure ({error})") from error
        self._encoded = _compact({**data, "model": model, "settings": settings,
                                  "cases": cases, "checks": checks})
        if len(self._encoded) > _MAX_BYTES:
            raise ValueError("scenario exceeds 2 MiB")

    @classmethod
    def from_dict(cls, data: dict) -> Scenario:
        """Validate and copy a scenario, including the diagram and each complete plan."""
        return cls(data)

    def to_dict(self) -> dict:
        """Return a detached JSON-compatible scenario."""
        return json.loads(self._encoded)

    @classmethod
    def load(cls, path) -> Scenario:
        """Read a local UTF-8 scenario file of at most 2 MiB."""
        with Path(path).open("rb") as handle:
            content = handle.read(_MAX_BYTES + 1)
        if len(content) > _MAX_BYTES:
            raise ValueError("scenario exceeds 2 MiB")
        data = json.loads(content.decode("utf-8-sig"), object_pairs_hook=_unique_object,
                          parse_int=_integer, parse_float=_finite_decimal, parse_constant=_finite_decimal)
        return cls.from_dict(data)

    def save(self, path) -> None:
        """Save this scenario as compact UTF-8 JSON."""
        Path(path).write_bytes(self._encoded)


def _has_reason(record) -> bool:
    if "reason" not in record:
        return False
    if not isinstance(record["reason"], str) or not record["reason"].strip():
        raise ValueError("expected a reason for incomplete coverage")
    return True


def _evidence(evidence, report, check):
    kind = check["kind"]
    if kind == "range":
        _fields(evidence, {"failure"}, "range violation", {"origin"})
    else:
        measure = "duration" if kind == "min_high" else "deadline"
        _fields(evidence, {"origin", "failure", measure}, "temporal violation")
        _number(evidence[measure], measure)
    for key in ("origin", "failure"):
        if key not in evidence:
            continue
        row = evidence[key]
        _fields(row, {"case", "check", "signal", "index", "time", "value"}, "evidence")
        signal = check["trigger"] if key == "origin" and kind == "response" else check["signal"]
        time = _number(row["time"], "evidence time")
        _number(row["value"], "evidence value")
        if (row["case"] != report["name"] or row["check"] != check["name"] or row["signal"] != signal
                or type(row["index"]) is not int or not 0 <= row["index"] < report["sample_count"]
                or not 0 <= time <= report["end_time"] or (row["index"] == 0) != (time == 0)):
            raise ValueError("evidence does not match the scenario check")


def _result(result, report, check):
    _fields(result, {"check", "status", "activations", "violations"}, "check result",
            {"reason", "first_violation"})
    activations, violations = result["activations"], result["violations"]
    incomplete = _has_reason(result)
    if (result["check"] != check or type(activations) is not int or type(violations) is not int
            or not 0 <= violations <= activations <= report["sample_count"]
            or (not report["complete"] and not incomplete)
            or (check["kind"] == "range" and not incomplete and activations != report["sample_count"])):
        raise ValueError("invalid scenario check coverage")
    if violations:
        expected = "fail"
    elif incomplete:
        expected = "inconclusive"
    else:
        expected = "pass" if activations else "not_exercised"
    if result["status"] != expected or ("first_violation" in result) != bool(violations):
        raise ValueError("scenario check outcome contradicts its counts or coverage")
    if violations:
        _evidence(result["first_violation"], report, check)


def case_report(payload: dict, scenario: dict, index: int) -> dict:
    """Check that the server returned the requested case and all the expected checks."""
    report = payload["report"]
    _fields(report, {"case_index", "name", "settings", "stop_reason", "complete", "sample_count",
                     "end_time", "checks", "text"}, "case report", {"reason"})
    settings = scenario["settings"]
    if (type(report["case_index"]) is not int or report["case_index"] != index
            or report["name"] != scenario["cases"][index]["name"] or report["settings"] != settings):
        raise ValueError("report for a different scenario case")
    count, limit = report["sample_count"], settings["max_steps"] + 1
    end = _number(report["end_time"], "case end_time")
    stop = report["stop_reason"]
    if (type(count) is not int or not 1 <= count <= limit or (count == 1) != (end == 0)
            or not 0 <= end <= settings["end_time"] or (stop == "step_limit" and count != limit)):
        raise ValueError("invalid scenario sample extent")
    if stop == "time_reached":
        if report["complete"] is not True or end != settings["end_time"] or "reason" in report:
            raise ValueError("invalid completed scenario outcome")
    elif (stop not in ("step_limit", "failed") or report["complete"] is not False
          or end >= settings["end_time"] or not _has_reason(report)):
        raise ValueError("invalid incomplete scenario outcome")
    if not isinstance(report["text"], str) or not report["text"].endswith("\n"):
        raise ValueError("invalid scenario report text")
    results = report["checks"]
    if not isinstance(results, list) or len(results) != len(scenario["checks"]):
        raise ValueError("unexpected number of check results")
    for result, check in zip(results, scenario["checks"]):
        _result(result, report, check)
    return report
