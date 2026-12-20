"""Build and persist model documents."""

from __future__ import annotations

import copy
import json
import math
import os
import stat
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Iterable, Mapping, Optional, Union

from .definition_import import import_saved_definition, preview_saved_definition
from .library import BlockLibrary, _starter_definition
from .mimic import detached_mimic_controls, normalize_mimic, prepare_mimic_control
from .mimic_svg import import_mimic_svg
from .model_features import (
    DisabledMode, check_header, check_mode, check_project_value, check_references,
    model_with_features, omit_empty_refs, saved_graphs,
)
from .subsystem_parameters import check_default, check_parameter_bindings, incoming_parameter

Endpoint = tuple[str, str]
ParameterTarget = tuple[str, str]


def _insert(table: dict, name: str, value: dict) -> None:
    if name in table:
        raise ValueError(f"duplicate identifier {name!r}")
    table[name] = value


def _endpoint(endpoint: Endpoint) -> dict:
    instance, port = endpoint
    return {"instance": instance, "port": port}


def _parameter_target(target: ParameterTarget) -> dict:
    if (not isinstance(target, (tuple, list)) or len(target) != 2
            or any(not isinstance(part, str) for part in target)):
        raise ValueError("a parameter target requires the exact child and member names")
    instance, member = target
    return {"instance": instance, "member": member}


def _lane_ports(prefix: str, width: int) -> list[str]:
    if not isinstance(width, int) or isinstance(width, bool) or not 1 <= width <= 1000:
        raise ValueError("width must be an integer from 1 to 1000")
    return [f"{prefix}{lane}" for lane in range(1, width + 1)]


def _validate_routing_ports(name: str, definition: dict) -> None:
    if (not isinstance(definition, dict) or definition.get("kind") != "built_in"
            or definition.get("operation") not in ("mux", "demux")):
        return
    for field, side in (("inputs", "input"), ("outputs", "output")):
        ports = definition.get(field)
        if not isinstance(ports, list) or any(not isinstance(port, str) for port in ports):
            raise ValueError(f"definition {name!r} requires a list of {side} port names")
        seen = set()
        for port in ports:
            if port in seen:
                raise ValueError(f"definition {name!r} repeats {side} port {port!r}")
            seen.add(port)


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


def _definition_source(source: Union[Diagram, str, Path]) -> dict:
    if isinstance(source, Diagram):
        return model_with_features(source._data)
    return json.loads(Path(source).read_text(encoding="utf-8-sig"),
                      parse_constant=_finite_decimal, object_pairs_hook=_unique_object)


class Graph:
    """A root or subsystem graph with instance-local overrides and connections."""

    def __init__(self) -> None:
        self._data = {"instances": {}, "connections": []}
        self._bindings: dict = {}

    def add_instance(
        self,
        name: str,
        definition: str,
        *,
        parameters: Optional[Mapping[str, float]] = None,
        initial_state: Optional[Mapping[str, float]] = None,
        disabled: Optional[DisabledMode] = None,
    ) -> None:
        if disabled is not None:
            check_mode(disabled)
        _insert(
            self._data["instances"],
            name,
            {
                "definition": definition,
                "parameters": dict(parameters or {}),
                "initial_state": dict(initial_state or {}),
                **({"disabled": disabled} if disabled is not None else {}),
            },
        )

    def connect(self, source: Endpoint, destination: Endpoint) -> None:
        self._data["connections"].append(
            {"source": _endpoint(source), "destination": _endpoint(destination)}
        )

    def set_parameter(self, instance: str, name: str, value: float) -> None:
        placement = self._data["instances"][instance]
        self._require_unbound_parent(instance, name)
        if name in placement.get("parameter_refs", {}):
            owner = placement["parameter_refs"][name]
            raise ValueError(f"parameter {name!r} is bound to project variable {owner!r}")
        placement["parameters"][name] = value

    def clear_parameter(self, instance: str, name: str) -> None:
        """Remove the literal override and restore the definition default."""
        placement = self._data["instances"][instance]
        self._require_unbound_parent(instance, name)
        if name in placement.get("parameter_refs", {}):
            raise ValueError(f"parameter {name!r} is bound to project variable {placement['parameter_refs'][name]!r}")
        placement["parameters"].pop(name, None)

    def _require_unbound_parent(self, instance: str, member: str) -> None:
        owner = incoming_parameter(self._bindings, instance, member)
        if owner is not None:
            raise ValueError(f"parameter {member!r} is bound to enclosing subsystem parameter {owner!r}")

    def set_initial_state(self, instance: str, name: str, value: float) -> None:
        self._data["instances"][instance]["initial_state"][name] = value

    def set_disabled(self, instance: str, mode: Optional[DisabledMode] = "zero") -> None:
        """Set a placement's disabled mode, or pass None to enable it."""
        placement = self._data["instances"][instance]
        if mode is None:
            placement.pop("disabled", None)
        else:
            check_mode(mode)
            placement["disabled"] = mode

    @classmethod
    def _view(cls, data: dict, bindings: Optional[dict] = None) -> Graph:
        graph = cls()
        graph._data = data
        if bindings is not None:
            graph._bindings = bindings
        return graph


class Diagram:
    """A complete saved model. The server checks references and executable semantics."""

    def __init__(self) -> None:
        self.root = Graph()
        self._data = {"version": 1, "definitions": {}, "root": self.root._data}

    @property
    def library(self) -> BlockLibrary:
        """Discover the shared starters and definitions in this diagram."""
        return BlockLibrary(self._data["definitions"])

    @property
    def mimic(self) -> Optional[dict]:
        """Return a detached Mimic artboard, if the model has one."""
        return copy.deepcopy(self._data.get("mimic"))

    def set_mimic(self, scene: Optional[Mapping]) -> None:
        """Replace the saved artboard with a validated copy, or remove it with None."""
        if scene is None:
            self._data.pop("mimic", None)
        else:
            self._data["mimic"] = normalize_mimic(scene)

    def set_mimic_control(self, item: Mapping, *, switch: Mapping) -> None:
        """Save a Mimic command and create or reuse its exact saved panel switch."""
        scene, panel = prepare_mimic_control(self._data, item, switch)
        self._data.update(mimic=scene, operator_panel=panel)

    def import_mimic_svg(self, svg: Union[bytes, str], *, symbol_id: str, name: str) -> None:
        """Append one static SVG symbol to an existing Mimic artboard."""
        scene = self._data.get("mimic")
        if scene is None:
            raise ValueError("Create a Mimic artboard before importing a symbol.")
        symbol = import_mimic_svg(svg, symbol_id, name)
        self.set_mimic({**scene, "symbols": [*scene.get("symbols", ()), symbol]})

    def _detach_unavailable_mimic_controls(self) -> None:
        if "mimic" in self._data:
            self._data["mimic"] = detached_mimic_controls(self._data)

    @property
    def project_variables(self) -> Mapping[str, float]:
        """Return a detached mapping of the saved project variables."""
        return dict(self._data.get("project_variables", {}))

    def set_project_variable(self, name: str, value: float) -> None:
        """Declare or update a finite project variable under its exact name."""
        check_project_value(name, value)
        self._data.setdefault("project_variables", {})[name] = value

    def remove_project_variable(self, name: str) -> None:
        """Remove a variable after all placements have released their references."""
        values = self._data.get("project_variables", {})
        if name not in values:
            raise KeyError(name)
        for owner, graph in saved_graphs(self._data):
            for instance, placement in graph["instances"].items():
                if name in placement.get("parameter_refs", {}).values():
                    where = "root graph" if owner is None else f"subsystem {owner!r}"
                    raise ValueError(f"project variable {name!r} is referenced by {where}, instance {instance!r}")
        del values[name]
        self._detach_unavailable_mimic_controls()

    def bind_parameter(self, instance: str, member: str, variable: str, *, subsystem: Optional[str] = None) -> None:
        """Bind a declared parameter in the root or saved graph, replacing its literal."""
        graph = self.root if subsystem is None else self.subsystem_graph(subsystem)
        placement = graph._data["instances"][instance]
        graph._require_unbound_parent(instance, member)
        definition = self._data["definitions"][placement["definition"]]
        if member not in definition["parameters"]:
            raise ValueError(f"instance {instance!r} has no declared parameter {member!r}")
        if variable not in self._data.get("project_variables", {}):
            raise ValueError(f"unknown project variable {variable!r}")
        placement.setdefault("parameter_refs", {})[member] = variable
        placement["parameters"].pop(member, None)
        self._detach_unavailable_mimic_controls()

    def detach_parameter(self, instance: str, member: str, *, subsystem: Optional[str] = None) -> None:
        """Replace a binding with the variable's currently saved value."""
        placement = (self.root if subsystem is None else self.subsystem_graph(subsystem))._data["instances"][instance]
        refs = placement.get("parameter_refs", {})
        if member in refs:
            placement["parameters"][member] = self._data["project_variables"][refs.pop(member)]
            if not refs:
                placement.pop("parameter_refs", None)

    def add_starter(
        self,
        name: str,
        id: str,
        *,
        parameters: Optional[Mapping[str, float]] = None,
        initial_state: Optional[Mapping[str, float]] = None,
        **counts: int,
    ) -> None:
        """Add a fresh starter definition, with optional defaults and count."""
        if not isinstance(name, str):
            raise ValueError("definition identifier must be a string")
        definition = _starter_definition(id, parameters, initial_state, counts)
        _insert(self._data["definitions"], name, definition)

    def preview_definition_import(
        self, source: Union[Diagram, str, Path], id: str, *, rename: Optional[Mapping[str, str]] = None
    ) -> tuple[dict, ...]:
        """Compare incoming definitions and list current uses without changing either diagram."""
        return preview_saved_definition(self._data, _definition_source(source), id, rename)

    def import_definition(
        self, source: Union[Diagram, str, Path], id: str, *, rename: Optional[Mapping[str, str]] = None
    ) -> tuple[str, ...]:
        """Import a definition and its dependencies under exact target IDs, returning the additions."""
        return import_saved_definition(self._data, _definition_source(source), id, rename)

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

    def add_mux(self, name: str, *, width: int = 2) -> None:
        """Combine numbered scalar inputs into the vector output y."""
        self.add_builtin(name, "mux", inputs=_lane_ports("u", width))

    def add_demux(self, name: str, *, width: int = 2) -> None:
        """Split the vector input u into numbered scalar outputs."""
        self.add_builtin(name, "demux", inputs=["u"], outputs=_lane_ports("y", width))

    def add_sampled_signal(
        self,
        name: str,
        points: Iterable[tuple[float, float]],
        *,
        interpolation: str = "linear",
    ) -> None:
        """Add an ordered time/value source with linear or hold interpolation."""
        if interpolation not in ("linear", "hold"):
            raise ValueError("interpolation must be 'linear' or 'hold'")
        parameters = {"interpolation": 0 if interpolation == "linear" else 1}
        previous = None
        for index, point in enumerate(points):
            row = index + 1
            try:
                time, value = point
            except (TypeError, ValueError) as error:
                raise ValueError(f"row {row} requires one time/value pair") from error
            pair = []
            for field, number in (("time", time), ("value", value)):
                if not isinstance(number, (int, float)) or isinstance(number, bool):
                    raise ValueError(f"row {row} {field} must be a finite number")
                try:
                    number = float(number)
                except OverflowError:
                    number = math.inf
                if not math.isfinite(number):
                    raise ValueError(f"row {row} {field} must be a finite number")
                pair.append(number)
            time, value = pair
            if previous is not None and time <= previous:
                raise ValueError(f"row {row} must have a strictly increasing time")
            parameters[f"t{index}"] = time
            parameters[f"v{index}"] = value
            previous = time
        if previous is None:
            raise ValueError("enter at least one time/value pair")
        self.add_builtin(name, "sampled_signal", parameters=parameters)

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

    def add_transfer_function(
        self,
        name: str,
        *,
        numerator: Iterable[float],
        denominator: Iterable[float],
        initial_state: Optional[Mapping[str, float]] = None,
    ) -> None:
        """Add a scalar transfer function with coefficients in descending powers of s."""
        def coefficients(label: str, values: Iterable[float]) -> list[float]:
            values = list(values)
            if not values:
                raise ValueError(f"{label} must contain coefficients")
            for index, number in enumerate(values):
                try:
                    finite = (isinstance(number, (int, float)) and not isinstance(number, bool)
                              and math.isfinite(number))
                except OverflowError:
                    finite = False
                if not finite:
                    raise ValueError(f"{label} coefficient {index + 1} must be a finite number")
            return values

        a = coefficients("denominator", denominator)
        b = coefficients("numerator", numerator)
        if a[0] == 0:
            raise ValueError("leading denominator coefficient must be nonzero")
        order = len(a) - 1
        if any(b[:max(0, len(b) - len(a))]):
            raise ValueError("numerator degree exceeds denominator degree")
        defaults = {f"x{index}": 0 for index in range(order)}
        for state, value in (initial_state or {}).items():
            if state not in defaults:
                raise ValueError(f"undeclared initial state {state!r}")
            coefficients(f"initial state {state!r}", [value])
            defaults[state] = value
        parameters = {f"a{index}": value for index, value in enumerate(reversed(a))}
        parameters.update((f"b{index}", value) for index, value in enumerate(reversed(b)))
        self.add_builtin(name, "transfer_function", inputs=("u",), parameters=parameters,
                         initial_state=defaults)

    def add_subsystem(
        self,
        name: str,
        graph: Graph,
        *,
        inputs: Mapping[str, Iterable[Endpoint]],
        outputs: Mapping[str, Endpoint],
        parameters: Optional[Mapping[str, float]] = None,
        parameter_bindings: Optional[Mapping[str, Iterable[ParameterTarget]]] = None,
    ) -> None:
        """Store a copy of the graph and expose its input and output bindings."""
        check_references(graph._data, self._data["definitions"], self._data.get("project_variables", {}),
                         f"subsystem {name!r}")
        bindings = {
            "inputs": {port: [_endpoint(target) for target in targets] for port, targets in inputs.items()},
            "outputs": {port: _endpoint(source) for port, source in outputs.items()},
        }
        if parameter_bindings:
            bindings["parameters"] = {
                member: [_parameter_target(target) for target in targets]
                for member, targets in parameter_bindings.items()
            }
        definition = {
            "inputs": list(inputs),
            "outputs": list(outputs),
            "parameters": dict(parameters or {}),
            "initial_state": {},
            "kind": "subsystem",
            "graph": copy.deepcopy(graph._data),
            "bindings": bindings,
        }
        check_parameter_bindings(name, definition, self._data["definitions"])
        _insert(self._data["definitions"], name, definition)

    def _subsystem(self, name: str) -> dict:
        definition = self._data["definitions"][name]
        if definition["kind"] != "subsystem":
            raise ValueError(f"definition {name!r} is not a subsystem")
        return definition

    def subsystem_graph(self, name: str) -> Graph:
        """Return an editable view of a saved subsystem's graph."""
        definition = self._subsystem(name)
        return Graph._view(definition["graph"], definition["bindings"])

    def set_subsystem_parameter(self, definition: str, name: str, value: float) -> None:
        """Declare or change a shared subsystem parameter default."""
        check_default(name, value)
        self._subsystem(definition)["parameters"][name] = value

    def remove_subsystem_parameter(self, definition: str, name: str) -> None:
        """Remove a parameter whose child targets and placement uses were detached."""
        subsystem = self._subsystem(definition)
        outgoing = subsystem["bindings"].get("parameters", {})
        if name not in subsystem["parameters"]:
            raise KeyError(name)
        if outgoing.get(name):
            raise ValueError(f"subsystem parameter {name!r} still has child targets")
        for owner, graph in saved_graphs(self._data):
            parent = self._subsystem(owner)["bindings"] if owner is not None else {}
            for child, instance in graph["instances"].items():
                if instance["definition"] == definition and (
                    name in instance["parameters"] or name in instance.get("parameter_refs", {})
                    or incoming_parameter(parent, child, name) is not None
                ):
                    where = "root graph" if owner is None else f"subsystem {owner!r}"
                    raise ValueError(f"subsystem parameter {name!r} is used by {where}, instance {child!r}")
        del subsystem["parameters"][name]
        outgoing.pop(name, None)
        if not outgoing:
            subsystem["bindings"].pop("parameters", None)
        self._detach_unavailable_mimic_controls()

    def bind_subsystem_parameter(self, definition: str, name: str, child: str, member: str,
                                 *, replace_existing: bool = False) -> None:
        """Bind one direct child, optionally replacing its literal or project source."""
        subsystem = self._subsystem(definition)
        if name not in subsystem["parameters"]:
            raise ValueError(f"undeclared exposed parameter {name!r}")
        target = subsystem["graph"]["instances"][child]
        if member not in self._data["definitions"][target["definition"]]["parameters"]:
            raise ValueError(f"undeclared parameter target {child!r}.{member!r}")
        owner = incoming_parameter(subsystem["bindings"], child, member)
        if owner is not None:
            if owner == name:
                return
            raise ValueError(f"parameter target {child!r}.{member!r} is already bound to {owner!r}")
        refs = target.get("parameter_refs", {})
        if not replace_existing and (member in target["parameters"] or member in refs):
            raise ValueError(f"parameter target {child!r}.{member!r} has an existing literal or project source")
        target["parameters"].pop(member, None)
        refs.pop(member, None)
        if not refs:
            target.pop("parameter_refs", None)
        subsystem["bindings"].setdefault("parameters", {}).setdefault(name, []).append(
            {"instance": child, "member": member}
        )
        self._detach_unavailable_mimic_controls()

    def detach_subsystem_parameter(self, definition: str, name: str, child: str, member: str) -> None:
        """Detach one target so its declaration default applies in every occurrence."""
        bindings = self._subsystem(definition)["bindings"]
        parameters = bindings.get("parameters", {})
        if name not in parameters:
            return
        target = {"instance": child, "member": member}
        remaining = [entry for entry in parameters[name] if entry != target]
        if remaining:
            parameters[name] = remaining
        else:
            parameters.pop(name)
        if not parameters:
            bindings.pop("parameters", None)

    def _add_definition(
        self, name, inputs, outputs, parameters, initial_state, kind
    ) -> None:
        definition = {
            "inputs": list(inputs),
            "outputs": list(outputs),
            "parameters": dict(parameters or {}),
            "initial_state": dict(initial_state or {}),
            **kind,
        }
        _validate_routing_ports(name, definition)
        _insert(self._data["definitions"], name, definition)

    def to_dict(self) -> dict:
        """Return a detached, versioned object suitable for interchange."""
        return copy.deepcopy(model_with_features(self._data))

    @classmethod
    def from_dict(cls, data: dict) -> Diagram:
        if not isinstance(data, dict):
            raise ValueError("model must be a JSON object")
        check_header(data)
        graph = data.get("root")
        if (
            not isinstance(data.get("definitions"), dict)
            or not isinstance(graph, dict)
            or not isinstance(graph.get("instances"), dict)
            or not isinstance(graph.get("connections"), list)
        ):
            raise ValueError("model requires definitions and a root graph")
        for name, definition in data["definitions"].items():
            _validate_routing_ports(name, definition)
        mimic = normalize_mimic(data["mimic"]) if "mimic" in data else None
        diagram = cls()
        document = {key: value for key, value in data.items() if key != "mimic"}
        # A Python caller may have reused one empty dict for definitions and instances.
        document["definitions"] = dict(data["definitions"])
        diagram._data = copy.deepcopy(document)
        if mimic is not None:
            diagram._data["mimic"] = mimic
        for owner, graph in saved_graphs(diagram._data):
            if isinstance(graph, dict) and isinstance(graph.get("instances"), dict):
                context = "root graph" if owner is None else f"subsystem {owner!r}"
                check_references(graph, data["definitions"], data.get("project_variables", {}), context)
                omit_empty_refs(graph)
            if owner is not None:
                definition = diagram._data["definitions"][owner]
                check_parameter_bindings(owner, definition, diagram._data["definitions"])
                bindings = definition.get("bindings")
                if isinstance(bindings, dict) and not bindings.get("parameters"):
                    bindings.pop("parameters", None)
        diagram.root = Graph._view(diagram._data["root"])
        diagram._detach_unavailable_mimic_controls()
        return diagram

    def save(self, path: Union[str, Path]) -> None:
        """Atomically replace a saved model after writing its complete UTF-8 encoding."""
        contents = json.dumps(model_with_features(self._data), indent=2, ensure_ascii=False, allow_nan=False)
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
