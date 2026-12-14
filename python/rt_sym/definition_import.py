"""Preflight one saved definition and its dependencies without running a model."""

from __future__ import annotations

import copy
import json
import math

from .library import BlockLibrary, _DOCUMENT_SECTION, _section_name
from .model_features import check_header, check_project_value, check_references, omit_empty_refs
from .subsystem_parameters import check_parameter_bindings


def _object(value):
    return value if isinstance(value, dict) else {}


def _number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _closure(definitions, selected):
    """Return children before parents, including a shared child only once."""
    visiting = set()
    visited = set()
    result = []
    pending = [(selected, None, False)]
    while pending:
        name, parent, leave = pending.pop()
        if leave:
            visiting.remove(name)
            visited.add(name)
            result.append((name, definitions[name]))
            continue
        if name in visited:
            continue
        if name in visiting:
            raise ValueError(f"recursive dependency {name!r}")
        if name not in definitions:
            detail = f" referenced by {parent!r}" if parent is not None else ""
            raise ValueError(f"missing definition {name!r}{detail}")
        definition = definitions[name]
        if not isinstance(definition, dict):
            raise ValueError(f"invalid definition {name!r}")
        visiting.add(name)
        pending.append((name, None, True))
        if definition.get("kind") != "subsystem":
            continue
        instances = _object(definition.get("graph")).get("instances")
        if not isinstance(instances, dict):
            raise ValueError(f"{name!r} requires a subsystem graph")
        for instance_id, instance in instances.items():
            reference = _object(instance).get("definition")
            if not isinstance(instance_id, str) or not isinstance(reference, str):
                raise ValueError(f"invalid block {instance_id!r} in {name!r}")
            pending.append((reference, name, False))
    return result


def _check_declaration(name, definition):
    for field in ("inputs", "outputs"):
        ports = definition.get(field)
        if not isinstance(ports, list) or any(not isinstance(port, str) for port in ports):
            raise ValueError(f"definition {name!r} requires a list of {field}")
    for field in ("parameters", "initial_state"):
        values = definition.get(field)
        if (not isinstance(values, dict)
                or any(not isinstance(key, str) or not _number(value) for key, value in values.items())):
            raise ValueError(f"definition {name!r} requires finite {field}")
    kind = definition.get("kind")
    if kind == "built_in" and isinstance(definition.get("operation"), str):
        _check_builtin_ports(name, definition)
    elif kind != "subsystem" and not (kind == "equation" and isinstance(definition.get("source"), str)):
        raise ValueError(f"invalid kind or source for definition {name!r}")


def _check_builtin_ports(name, definition):
    operation = definition["operation"]
    inputs, outputs = definition["inputs"], definition["outputs"]
    parameters, states = definition["parameters"], definition["initial_state"]
    if operation in ("mux", "demux"):
        mux = operation == "mux"
        lanes = inputs if mux else outputs
        single = outputs if mux else inputs
        prefix = "u" if mux else "y"
        if (single != (["y"] if mux else ["u"]) or parameters or states or not lanes
                or set(lanes) != {f"{prefix}{n}" for n in range(1, len(lanes) + 1)}):
            raise ValueError(f"invalid routing ports for definition {name!r}")
    elif operation == "transfer_function":
        count_a = sum(key.startswith("a") for key in parameters)
        count_b = len(parameters) - count_a
        expected = {f"{prefix}{n}" for prefix, count in (("a", count_a), ("b", count_b))
                    for n in range(count)}
        if (inputs != ["u"] or outputs != ["y"] or not count_a or not count_b
                or parameters.keys() != expected or states.keys() != {f"x{n}" for n in range(count_a - 1)}):
            raise ValueError(f"invalid Transfer Function declarations for {name!r}")
    elif operation == "sampled_signal":
        count, extra = divmod(len(parameters) - 1, 2)
        expected = {"interpolation"} | {f"{prefix}{n}" for prefix in ("t", "v") for n in range(count)}
        if inputs or outputs != ["y"] or states or count <= 0 or extra or parameters.keys() != expected:
            raise ValueError(f"invalid Sampled Signal declarations for {name!r}")


def _leaf_shapes(definition):
    operation = definition.get("operation") if definition["kind"] == "built_in" else None
    in_shape = len(definition["outputs"]) if operation == "demux" else "scalar"
    out_shape = len(definition["inputs"]) if operation == "mux" else "scalar"
    if operation == "scope":
        in_shape = out_shape = None
    return ({port: in_shape for port in definition["inputs"]},
            {port: out_shape for port in definition["outputs"]})


def _subsystem_shapes(name, definition, definitions, shapes):
    graph = definition["graph"]
    instances, connections = graph["instances"], graph.get("connections")
    bindings = _object(definition.get("bindings"))
    inlets, outlets = bindings.get("inputs"), bindings.get("outputs")
    if (not isinstance(connections, list) or not isinstance(inlets, dict)
            or not isinstance(outlets, dict)):
        raise ValueError(f"invalid graph or bindings in subsystem {name!r}")
    if not inlets.keys() <= set(definition["inputs"]) or outlets.keys() != set(definition["outputs"]):
        raise ValueError(f"invalid exposed port bindings in subsystem {name!r}")
    for instance_id, instance in instances.items():
        declared = definitions[instance["definition"]]
        for field in ("parameters", "initial_state"):
            overrides = instance.get(field)
            if not isinstance(overrides, dict) or any(not _number(value) for value in overrides.values()):
                raise ValueError(f"invalid {field} in block {instance_id!r} of {name!r}")
            if not overrides.keys() <= declared[field].keys():
                undeclared = next(iter(overrides.keys() - declared[field].keys()))
                raise ValueError(f"undeclared {field} override {undeclared!r} in block {instance_id!r} of {name!r}")

    def endpoint(raw, side):
        instance, port = _object(raw).get("instance"), _object(raw).get("port")
        if isinstance(instance, str) and instance in instances and isinstance(port, str):
            ports = shapes[instances[instance]["definition"]][side]
            if port in ports:
                return (instance, port), ports[port]
        raise ValueError(f"unknown {'input' if side == 0 else 'output'} {instance!r} / {port!r} in {name!r}")

    driven = set()

    def claim(raw):
        target, shape = endpoint(raw, 0)
        if target in driven:
            raise ValueError(f"input {target[0]!r} / {target[1]!r} in {name!r} has more than one driver")
        driven.add(target)
        return target, shape

    for connection in connections:
        source, given = endpoint(_object(connection).get("source"), 1)
        target, expected = claim(_object(connection).get("destination"))
        if expected is not None and given != expected:
            raise ValueError(f"shape mismatch connecting {source!r} to {target!r} in {name!r}")
    inputs = dict.fromkeys(definition["inputs"])
    for port, targets in inlets.items():
        if not isinstance(targets, list):
            raise ValueError(f"invalid targets for inlet {port!r} in {name!r}")
        for target in targets:
            _, shape = claim(target)
            if shape is not None:
                if inputs[port] is not None and shape != inputs[port]:
                    raise ValueError(f"input {port!r} in {name!r} has conflicting binding shapes")
                inputs[port] = shape
    return inputs, {port: endpoint(source, 1)[1] for port, source in outlets.items()}


def _equal_json(left, right):
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(_equal_json(value, right[key]) for key, value in left.items())
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(_equal_json(a, b) for a, b in zip(left, right))
    if type(left) in (int, float) and type(right) in (int, float):
        return _number(left) and _number(right) and float(left) == float(right)
    return type(left) is type(right) and left == right


def _check_json_data(name, definition):
    try:
        json.dumps({name: definition}, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError) as error:
        raise ValueError(f"definition {name!r} contains invalid JSON data: {error}") from error
    # Python's JSON encoder permits integers outside the browser's finite range.
    pending = [definition]
    while pending:
        value = pending.pop()
        if type(value) in (int, float) and not _number(value):
            raise ValueError(f"definition {name!r} contains a number outside the finite binary64 range")
        if isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, (list, tuple)):
            pending.extend(value)


def _comparable(definition):
    result = dict(definition)
    if result.get("kind") == "subsystem" and isinstance(result.get("graph"), dict):
        result["graph"] = copy.deepcopy(result["graph"])
        omit_empty_refs(result["graph"])
        if isinstance(result.get("bindings"), dict) and not result["bindings"].get("parameters"):
            result["bindings"] = {key: value for key, value in result["bindings"].items() if key != "parameters"}
    section = _section_name(result.pop("library_section", None))
    if section and section.lower() != _DOCUMENT_SECTION.lower():
        result["library_section"] = section.lower()
    return result


def _layout_points(document, name, graph, mode):
    layout = _object(document.get("layout"))
    if mode == "compact":
        layout = _object(layout.get("compact"))
    points = _object(_object(layout.get("subsystems")).get(name))
    result = {}
    for instance_id in graph["instances"]:
        point = _object(points.get(instance_id))
        x, y = point.get("x"), point.get("y")
        if all(_number(value) and 0 <= value <= 1_000_000 for value in (x, y)):
            result[instance_id] = {"x": x, "y": y}
    return result


def _insert_layout(document, additions, source, mode):
    positions = {name: _layout_points(source, name, definition["graph"], mode)
                 for name, definition in additions.items() if definition["kind"] == "subsystem"}
    if not positions:
        return
    layout = _object(document.get("layout"))
    presentation = _object(layout.get("compact")) if mode == "compact" else layout
    prior = _object(presentation.get("subsystems"))
    if not any(points or name in prior for name, points in positions.items()):
        return
    merged = {name: points for name, points in prior.items() if name not in positions}
    merged.update((name, points) for name, points in positions.items() if points)
    presentation["subsystems"] = merged
    if mode == "compact":
        layout["compact"] = presentation
    document["layout"] = layout


def import_saved_definition(destination, source, selected):
    if not isinstance(selected, str):
        raise ValueError("definition identifier must be a string")
    if not isinstance(source, dict):
        raise ValueError("choose a saved rt-sym diagram")
    check_header(source)
    definitions = source.get("definitions")
    root = _object(source.get("root"))
    if (not isinstance(definitions, dict) or not isinstance(root.get("instances"), dict)
            or not isinstance(root.get("connections"), list)):
        raise ValueError("saved diagram requires definitions and a root graph")
    closure = _closure(definitions, selected)
    shapes = {}
    source_variables = source.get("project_variables", {})
    destination_variables = destination.get("project_variables", {})
    for name, definition in closure:
        _check_declaration(name, definition)
        shapes[name] = (_subsystem_shapes(name, definition, definitions, shapes)
                        if definition["kind"] == "subsystem" else _leaf_shapes(definition))
        _check_json_data(name, definition)
        if definition["kind"] == "subsystem":
            check_parameter_bindings(name, definition, definitions)
            variables = check_references(definition["graph"], definitions, source_variables, f"subsystem {name!r}")
            for variable in sorted(variables):
                if variable not in destination_variables:
                    raise ValueError(f"destination has no project variable {variable!r}")
                check_project_value(variable, destination_variables[variable])
                if float(destination_variables[variable]) != float(source_variables[variable]):
                    raise ValueError(f"project variable value conflicts for {variable!r}")

    existing = destination["definitions"]
    sections = BlockLibrary(existing)._named_sections()
    additions = {}
    # Custom section spellings are chosen in the same order as the editor.
    ordered = sorted(closure, key=lambda entry: entry[0].encode("utf-16-be", errors="surrogatepass"))
    for name, definition in ordered:
        if name in existing:
            if not isinstance(existing[name], dict) or not _equal_json(_comparable(existing[name]), _comparable(definition)):
                raise ValueError(f"definition conflict for {name!r}")
            if definition["kind"] == "subsystem":
                for mode in ("full", "compact"):
                    if not _equal_json(_layout_points(source, name, definition["graph"], mode),
                                       _layout_points(destination, name, existing[name]["graph"], mode)):
                        raise ValueError(f"{mode} layout conflict for {name!r}")
        section = _section_name(definition.get("library_section"))
        if section and section.lower() != _DOCUMENT_SECTION.lower():
            section = sections.setdefault(section.lower(), section)
        else:
            section = None
        if name not in existing:
            copied = copy.deepcopy(definition)
            if copied["kind"] == "subsystem":
                omit_empty_refs(copied["graph"])
                if not copied["bindings"].get("parameters"):
                    copied["bindings"].pop("parameters", None)
            if section:
                copied["library_section"] = section
            else:
                copied.pop("library_section", None)
            additions[name] = copied
    for mode in ("full", "compact"):
        _insert_layout(destination, additions, source, mode)
    existing.update(additions)
    return tuple(additions)
