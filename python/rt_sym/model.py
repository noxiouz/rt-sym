"""Build and persist version-1 model documents."""

from __future__ import annotations

import copy
import json
import math
import os
import stat
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Iterable, Mapping, Optional, Union

Endpoint = tuple[str, str]


def _insert(table: dict, name: str, value: dict) -> None:
    if name in table:
        raise ValueError(f"duplicate identifier {name!r}")
    table[name] = value


def _endpoint(endpoint: Endpoint) -> dict:
    instance, port = endpoint
    return {"instance": instance, "port": port}


def _finite_decimal(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(f"non-finite JSON number {value!r}")
    return number


def _unique_object(pairs: list) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON field {key!r}")
        result[key] = value
    return result


class Graph:
    """A root or subsystem graph with instance-local overrides and connections."""

    def __init__(self) -> None:
        self._data = {"instances": {}, "connections": []}

    def add_instance(
        self,
        name: str,
        definition: str,
        *,
        parameters: Optional[Mapping[str, float]] = None,
        initial_state: Optional[Mapping[str, float]] = None,
    ) -> None:
        _insert(
            self._data["instances"],
            name,
            {
                "definition": definition,
                "parameters": dict(parameters or {}),
                "initial_state": dict(initial_state or {}),
            },
        )

    def connect(self, source: Endpoint, destination: Endpoint) -> None:
        self._data["connections"].append(
            {"source": _endpoint(source), "destination": _endpoint(destination)}
        )

    def set_parameter(self, instance: str, name: str, value: float) -> None:
        self._data["instances"][instance]["parameters"][name] = value

    def set_initial_state(self, instance: str, name: str, value: float) -> None:
        self._data["instances"][instance]["initial_state"][name] = value

    @classmethod
    def _view(cls, data: dict) -> Graph:
        graph = cls()
        graph._data = data
        return graph


class Diagram:
    """A complete saved model. The server checks references and executable semantics."""

    def __init__(self) -> None:
        self.root = Graph()
        self._data = {"version": 1, "definitions": {}, "root": self.root._data}

    def add_builtin(
        self,
        name: str,
        operation: str,
        *,
        inputs: Iterable[str] = (),
        outputs: Iterable[str] = ("y",),
        parameters: Optional[Mapping[str, float]] = None,
        initial_state: Optional[Mapping[str, float]] = None,
    ) -> None:
        self._add_definition(
            name,
            inputs,
            outputs,
            parameters,
            initial_state,
            {"kind": "built_in", "operation": operation},
        )

    def add_equation(
        self,
        name: str,
        source: str,
        *,
        inputs: Iterable[str] = (),
        outputs: Iterable[str] = (),
        parameters: Optional[Mapping[str, float]] = None,
        initial_state: Optional[Mapping[str, float]] = None,
    ) -> None:
        self._add_definition(
            name,
            inputs,
            outputs,
            parameters,
            initial_state,
            {"kind": "equation", "source": source},
        )

    def add_subsystem(
        self,
        name: str,
        graph: Graph,
        *,
        inputs: Mapping[str, Iterable[Endpoint]],
        outputs: Mapping[str, Endpoint],
    ) -> None:
        """Store a copy of the graph and expose its input and output bindings."""
        self._add_definition(
            name,
            inputs,
            outputs,
            None,
            None,
            {
                "kind": "subsystem",
                "graph": copy.deepcopy(graph._data),
                "bindings": {
                    "inputs": {
                        port: [_endpoint(target) for target in targets]
                        for port, targets in inputs.items()
                    },
                    "outputs": {
                        port: _endpoint(source) for port, source in outputs.items()
                    },
                },
            },
        )

    def subsystem_graph(self, name: str) -> Graph:
        """Return an editable view of a saved subsystem's graph."""
        definition = self._data["definitions"][name]
        if definition["kind"] != "subsystem":
            raise ValueError(f"definition {name!r} is not a subsystem")
        return Graph._view(definition["graph"])

    def _add_definition(
        self, name, inputs, outputs, parameters, initial_state, kind
    ) -> None:
        _insert(
            self._data["definitions"],
            name,
            {
                "inputs": list(inputs),
                "outputs": list(outputs),
                "parameters": dict(parameters or {}),
                "initial_state": dict(initial_state or {}),
                **kind,
            },
        )

    def to_dict(self) -> dict:
        """Return a detached version-1 object suitable for interchange."""
        return copy.deepcopy(self._data)

    @classmethod
    def from_dict(cls, data: dict) -> Diagram:
        if not isinstance(data, dict):
            raise ValueError("model must be a JSON object")
        version = data.get("version")
        if type(version) is not int or version != 1:
            raise ValueError(f"unsupported model format version {version!r}")
        graph = data.get("root")
        if (
            not isinstance(data.get("definitions"), dict)
            or not isinstance(graph, dict)
            or not isinstance(graph.get("instances"), dict)
            or not isinstance(graph.get("connections"), list)
        ):
            raise ValueError("model requires definitions and a root graph")
        diagram = cls()
        diagram._data = copy.deepcopy(data)
        diagram.root = Graph._view(diagram._data["root"])
        return diagram

    def save(self, path: Union[str, Path]) -> None:
        """Atomically replace a saved model after writing its complete UTF-8 encoding."""
        contents = json.dumps(self._data, indent=2, ensure_ascii=False, allow_nan=False)
        encoded = (contents + "\n").encode("utf-8")
        destination = Path(path).resolve()
        try:
            existing_mode = stat.S_IMODE(destination.stat().st_mode)
        except FileNotFoundError:
            existing_mode = None
        temporary = None
        try:
            with NamedTemporaryFile(
                mode="wb", dir=destination.parent, prefix=".rt-sym-", delete=False
            ) as output:
                temporary = Path(output.name)
                output.write(encoded)
            if existing_mode is not None:
                temporary.chmod(existing_mode)
            os.replace(temporary, destination)
            temporary = None
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    @classmethod
    def load(cls, path: Union[str, Path]) -> Diagram:
        data = json.loads(
            Path(path).read_text(encoding="utf-8"),
            parse_float=_finite_decimal,
            parse_constant=_finite_decimal,
            object_pairs_hook=_unique_object,
        )
        return cls.from_dict(data)
