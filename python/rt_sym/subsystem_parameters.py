"""Model checks for exact direct-child subsystem parameter bindings."""

import math


def check_default(name, value):
    if not isinstance(name, str):
        raise ValueError("subsystem parameter names must be strings")
    try:
        name.encode("utf-8")
        if type(value) in (int, float) and math.isfinite(value):
            return
    except (OverflowError, UnicodeEncodeError):
        pass
    raise ValueError(f"subsystem parameter {name!r} needs a finite binary64 value and a valid Unicode name")


def parameter_map(definition):
    defaults = definition.get("parameters", {})
    if not isinstance(defaults, dict):
        raise ValueError("subsystem parameters must be an object")
    for name, value in defaults.items():
        check_default(name, value)
    bindings = definition.get("bindings")
    if not isinstance(bindings, dict):
        if defaults or isinstance(bindings, (list, tuple)):
            raise ValueError("subsystem parameter bindings require named fields")
        return {}
    parameters = bindings.get("parameters", {})
    if not isinstance(parameters, dict):
        raise ValueError("subsystem parameter bindings must be an object")
    for name, targets in parameters.items():
        if not isinstance(name, str) or not isinstance(targets, list):
            raise ValueError("subsystem parameter bindings must map names to target lists")
        for target in targets:
            if (not isinstance(target, dict) or set(target) != {"instance", "member"}
                    or any(not isinstance(value, str) for value in target.values())):
                raise ValueError(f"invalid target for subsystem parameter {name!r}")
            try:
                for value in target.values():
                    value.encode("utf-8")
            except UnicodeEncodeError as error:
                raise ValueError(f"invalid Unicode target for subsystem parameter {name!r}") from error
    return parameters


def incoming_parameter(bindings, child, member):
    for name, targets in bindings.get("parameters", {}).items():
        if any(target["instance"] == child and target["member"] == member for target in targets):
            return name
    return None


def check_parameter_bindings(name, definition, definitions):
    bindings = parameter_map(definition)
    if not bindings:
        return
    context = f"subsystem {name!r}"
    graph = definition.get("graph")
    if not isinstance(graph, dict) or not isinstance(graph.get("instances"), dict):
        raise ValueError(f"{context}: parameter bindings require a graph with named children")
    children = graph["instances"]
    seen = set()
    for member, targets in bindings.items():
        if member not in definition["parameters"]:
            raise ValueError(f"{context}: undeclared exposed parameter {member!r}")
        for target in targets:
            child, key = target["instance"], target["member"]
            instance = children.get(child)
            placed = definitions.get(instance.get("definition")) if isinstance(instance, dict) else None
            if not isinstance(placed, dict) or key not in placed.get("parameters", {}):
                raise ValueError(f"{context}: undeclared parameter target {child!r}.{key!r}")
            if (child, key) in seen:
                raise ValueError(f"{context}: target {child!r}.{key!r} already has a parent binding")
            if key in instance["parameters"] or key in instance.get("parameter_refs", {}):
                raise ValueError(f"{context}: target {child!r}.{key!r} already has a literal override or project variable reference")
            seen.add((child, key))
