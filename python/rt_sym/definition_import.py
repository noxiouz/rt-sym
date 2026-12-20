"""Preflight one saved definition and its dependencies without running a model."""

from __future__ import annotations

import copy
import json
import math
from collections.abc import Mapping
from itertools import zip_longest

from .library import BlockLibrary, _DOCUMENT_SECTION, _TRIM, _section_name
from .model_features import check_header, check_project_value, check_references, omit_empty_refs, saved_graphs
from .subsystem_parameters import check_parameter_bindings

_MISSING = object()
_MODES = ("full", "compact")


def _id_order(name):
    return str(name).encode("utf-16-be", errors="surrogatepass")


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


def _changes(name, old, new, path=()):
    """Compare at browser precision. Missing fields and JSON null stay distinct."""
    if path == ("source",) and isinstance(old, str) and isinstance(new, str):
        old, new = old.split("\n"), new.split("\n")
    if isinstance(old, dict) and isinstance(new, dict):
        for key in sorted(old.keys() | new.keys(), key=_id_order):
            yield from _changes(name, old.get(key, _MISSING), new.get(key, _MISSING), (*path, key))
        return
    if isinstance(old, list) and isinstance(new, list):
        for index, (a, b) in enumerate(zip_longest(old, new, fillvalue=_MISSING)):
            yield from _changes(name, a, b, (*path, index))
        return
    if type(old) in (int, float) and type(new) in (int, float):
        if _number(old) and _number(new) and float(old) == float(new):
            return
    elif type(old) is type(new) and old == new:
        return
    change = {"id": name, "path": path}
    if old is not _MISSING:
        change["old"] = old
    if new is not _MISSING:
        change["new"] = new
    yield change


def check_json_data(label, document):
    try:
        json.dumps(document, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError) as error:
        raise ValueError(f"{label} contains invalid JSON data: {error}") from error
    # Python's JSON encoder permits integers outside the browser's finite range.
    pending = [document]
    while pending:
        value = pending.pop()
        if type(value) in (int, float) and not _number(value):
            raise ValueError(f"{label} contains a number outside the finite binary64 range")
        if isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, (list, tuple)):
            pending.extend(value)


def _comparable(definition, targets=None):
    result = dict(definition)
    if result.get("kind") == "subsystem" and isinstance(result.get("graph"), dict):
        graph = definition["graph"]
        if targets is None:
            result["graph"] = copy.deepcopy(graph)
        else:
            # Read each original reference once, even for A→B, B→C or aliased instances.
            instances = {name: {**placed, "definition": targets[placed["definition"]]}
                         for name, placed in graph["instances"].items()}
            result["graph"] = {**graph, "instances": instances}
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
    for instance_id in _object(_object(graph).get("instances")):
        point = _object(points.get(instance_id))
        x, y = point.get("x"), point.get("y")
        if all(_number(value) and 0 <= value <= 1_000_000 for value in (x, y)):
            result[instance_id] = {"x": x, "y": y}
    return result


def _validated_closure(destination, source, selected):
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
        check_json_data(f"definition {name!r}", {name: definition})
        if definition["kind"] == "subsystem":
            check_parameter_bindings(name, definition, definitions)
            variables = check_references(definition["graph"], definitions, source_variables, f"subsystem {name!r}")
            for variable in sorted(variables):
                if variable not in destination_variables:
                    raise ValueError(f"destination has no project variable {variable!r}")
                check_project_value(variable, destination_variables[variable])
                if float(destination_variables[variable]) != float(source_variables[variable]):
                    raise ValueError(f"project variable value conflicts for {variable!r}")

    return closure


def _references(graph):
    for instance, placed in _object(_object(graph).get("instances")).items():
        target = _object(placed).get("definition")
        if isinstance(instance, str) and isinstance(target, str):
            yield instance, target


def _target_ids(destination, closure, rename):
    targets = {name: name for name, _ in closure}
    if rename is None:
        return targets
    if not isinstance(rename, Mapping):
        raise ValueError("rename must map source IDs to destination IDs")
    for name, target in rename.items():
        if name not in targets:
            raise ValueError(f"unknown rename source {name!r} in selected dependencies")
        if not isinstance(target, str) or not target.strip(_TRIM):
            raise ValueError(f"destination ID for {name!r} must be a nonblank string")
        try:
            target.encode("utf-8")
        except UnicodeEncodeError as error:
            raise ValueError(f"invalid Unicode destination ID for {name!r}") from error
        targets[name] = target
    seen = set()
    for target in targets.values():
        if target in seen:
            raise ValueError(f"duplicate destination ID {target!r}")
        seen.add(target)
    # A side-by-side addition must not silently bind an unresolved placement.
    if any(name != target for name, target in targets.items()):
        additions = seen - destination["definitions"].keys()
        for _, graph in saved_graphs(destination):
            for instance, target in _references(graph):
                if target in additions:
                    raise ValueError(f"destination ID {target!r} already referenced by {instance!r}")
    return targets


def _compare(destination, name, definition, positions):
    if name not in destination["definitions"]:
        return "add", []
    current = destination["definitions"][name]
    old = _comparable(current) if isinstance(current, dict) else current
    changes = list(_changes(name, old, definition))
    status = "definition conflict" if changes else "reuse"
    graph = _object(current).get("graph") if _object(current).get("kind") == "subsystem" else None
    for mode in _MODES:
        points = _layout_points(destination, name, graph, mode)
        changes.extend(_changes(name, points, positions.get(mode, {}), ("layout", mode)))
        if changes and status == "reuse":
            status = f"{mode} layout conflict"
    return status, changes


def _import_plan(destination, source, selected, rename):
    closure = _validated_closure(destination, source, selected)
    targets = _target_ids(destination, closure, rename)
    incoming = {name: _comparable(definition, targets) for name, definition in closure}
    sections = BlockLibrary(destination["definitions"])._named_sections()
    plan = []
    # Preserve the editor's order for section spellings and returned IDs.
    for name in sorted(incoming, key=_id_order):
        target = targets[name]
        definition = incoming[name]
        positions = {}
        if definition["kind"] == "subsystem":
            positions = {mode: _layout_points(source, name, definition["graph"], mode) for mode in _MODES}
        status, changes = _compare(destination, target, definition, positions)
        if target != name and name in destination["definitions"]:
            _, prior_changes = _compare(destination, name, definition, positions)
            changes = prior_changes + changes
        if "library_section" in definition:
            section = _section_name(source["definitions"][name]["library_section"])
            definition["library_section"] = sections.setdefault(definition["library_section"], section)
        plan.append({"source_id": name, "id": target, "status": status, "changes": changes,
                     "definition": definition, "positions": positions})
    return plan


def _existing_uses(document, names):
    result = {name: {"uses": [], "unplaced": [], "truncated": False} for name in names}
    graphs = {owner: sorted(_references(graph), key=lambda item: _id_order(item[0]))
              for owner, graph in saved_graphs(document)}
    # Determine unused graphs independently of the limits on expanded paths.
    reachable = set()
    pending = [None]
    while pending:
        owner = pending.pop()
        if owner not in reachable:
            reachable.add(owner)
            pending.extend(target for _, target in graphs.get(owner, ()))
    for owner in sorted(graphs.keys() - reachable, key=_id_order):
        for instance, target in graphs[owner]:
            if target in result:
                result[target]["unplaced"].append((owner, instance))

    # Match the editor's sorted, depth-first walk, without Python recursion.
    active = set()
    path = []
    stack = [(None, iter(graphs[None]))]
    visited = 0
    while stack:
        owner, children = stack[-1]
        child = next(children, None)
        if child is None:
            stack.pop()
            if owner is not None:
                active.remove(owner)
                path.pop()
            continue
        visited += 1
        if visited > 20_000:
            for name in result.keys() & reachable:
                result[name]["truncated"] = True
            break
        instance, target = child
        if target in result:
            entry = result[target]
            if len(entry["uses"]) == 512:
                entry["truncated"] = True
            else:
                entry["uses"].append((*path, instance))
        if target in graphs and target not in active:
            path.append(instance)
            active.add(target)
            stack.append((target, iter(graphs[target])))
    return result


def preview_saved_definition(destination, source, selected, rename):
    plan = _import_plan(destination, source, selected, rename)
    names = {row[key] for row in plan for key in ("source_id", "id")}
    uses = _existing_uses(destination, names)
    for row in plan:
        del row["definition"], row["positions"]
        row.update(uses[row["source_id"]])
        if row["id"] != row["source_id"] and row["id"] in destination["definitions"]:
            row["target_uses"] = uses[row["id"]]
    return tuple(copy.deepcopy(row) for row in plan)


def import_saved_definition(destination, source, selected, rename=None):
    plan = _import_plan(destination, source, selected, rename)
    for row in plan:
        if row["status"] not in ("add", "reuse"):
            raise ValueError(f"{row['status']} for {row['id']!r}")
    additions = {row["id"]: copy.deepcopy(row["definition"]) for row in plan if row["status"] == "add"}
    if not additions:
        return ()
    layout = dict(_object(destination.get("layout")))
    for mode in _MODES:
        positions = {row["id"]: row["positions"][mode] for row in plan
                     if row["id"] in additions and mode in row["positions"]}
        presentation = dict(_object(layout.get("compact"))) if mode == "compact" else layout
        prior = _object(presentation.get("subsystems"))
        if not any(points or name in prior for name, points in positions.items()):
            continue
        merged = {name: points for name, points in prior.items() if name not in positions}
        merged.update((name, points) for name, points in positions.items() if points)
        presentation["subsystems"] = merged
        if mode == "compact":
            layout["compact"] = presentation
    if layout:
        destination["layout"] = layout
    destination["definitions"].update(additions)
    return tuple(additions)
