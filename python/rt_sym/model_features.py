"""Executable model features advertised by saved diagrams."""

import math
from typing import Literal, Optional
from .subsystem_parameters import parameter_map

DisabledMode = Literal["zero", "bypass"]
_BLOCK_DISABLE = "block_disable"
_PROJECT_VARIABLES = "project_variables"
_SUBSYSTEM_PARAMETERS = "subsystem_parameters"


def check_mode(mode: Optional[DisabledMode]) -> None:
    if mode != "zero" and mode != "bypass":
        raise ValueError("disabled mode must be 'zero' or 'bypass'")


def saved_graphs(document: dict):
    yield None, document.get("root")
    definitions = document.get("definitions")
    if isinstance(definitions, dict):
        for name, definition in definitions.items():
            if isinstance(definition, dict) and definition.get("kind") == "subsystem":
                yield name, definition.get("graph")


def check_name(name: str) -> None:
    if not isinstance(name, str) or not name:
        raise ValueError("project variable names must be nonempty strings")
    try:
        name.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError("project variable names must be valid Unicode") from error


def check_project_value(name: str, value: float) -> None:
    check_name(name)
    try:
        if type(value) in (int, float) and math.isfinite(value):
            return
    except OverflowError:
        pass
    raise ValueError(f"project variable {name!r} requires a finite binary64 value")


def _features(document: dict) -> list[str]:
    variables = document.get("project_variables", {})
    if not isinstance(variables, dict):
        raise ValueError("project_variables must be an object")
    for name, value in variables.items():
        check_project_value(name, value)
    has_disabled = False
    has_variables = bool(variables)
    has_subsystem_parameters = False
    for definition_id, graph in saved_graphs(document):
        if definition_id is not None:
            definition = document["definitions"][definition_id]
            bindings = parameter_map(definition)
            has_subsystem_parameters |= bool(definition.get("parameters") or bindings)
        if isinstance(graph, (list, tuple)):
            raise ValueError("graphs require named instances and connections fields")
        instances = graph.get("instances") if isinstance(graph, dict) else None
        if not isinstance(instances, dict):
            continue
        for name, instance in instances.items():
            if isinstance(instance, (list, tuple)) and len(instance) > 3:
                raise ValueError(f"extended placement {name!r} requires named instance fields")
            if isinstance(instance, dict) and "disabled" in instance:
                try:
                    check_mode(instance["disabled"])
                except ValueError as error:
                    raise ValueError(f"instance {name!r}: {error}") from error
                has_disabled = True
            if isinstance(instance, dict) and "parameter_refs" in instance:
                refs = instance["parameter_refs"]
                if not isinstance(refs, dict) or any(not isinstance(key, str) for key in refs):
                    raise ValueError(f"instance {name!r}: parameter_refs must be an object with parameter names")
                for variable in refs.values():
                    check_name(variable)
                has_variables |= bool(refs)
    return [feature for present, feature in (
        (has_disabled, _BLOCK_DISABLE), (has_variables, _PROJECT_VARIABLES),
        (has_subsystem_parameters, _SUBSYSTEM_PARAMETERS),
    ) if present]


def check_references(graph: dict, definitions: dict, variables: dict, context: str) -> set[str]:
    names = set()
    for instance_name, instance in graph.get("instances", {}).items():
        if not isinstance(instance, dict) or not instance.get("parameter_refs"):
            continue
        where = f"{context}, instance {instance_name!r}"
        definition = definitions.get(instance.get("definition"))
        if not isinstance(definition, dict):
            raise ValueError(f"{where}: project variables require declared parameters")
        for member, name in instance["parameter_refs"].items():
            if member not in definition.get("parameters", {}):
                raise ValueError(f"{where}: undeclared parameter reference {member!r}")
            if member in instance.get("parameters", {}):
                raise ValueError(f"{where}: parameter {member!r} has a literal override and a reference")
            if name not in variables:
                raise ValueError(f"{where}: parameter {member!r} refers to missing project variable {name!r}")
            names.add(name)
    return names


def omit_empty_refs(graph: dict) -> None:
    instances = graph.get("instances", {})
    if isinstance(instances, dict):
        for instance in instances.values():
            if isinstance(instance, dict) and not instance.get("parameter_refs"):
                instance.pop("parameter_refs", None)


def check_header(document: dict) -> None:
    version = document.get("version")
    if type(version) is not int or version not in (1, 2):
        raise ValueError(f"unsupported model format version {version!r}")
    features = _features(document)
    if version == 1 and "required_features" not in document and not features:
        return
    if version == 2 and features and document.get("required_features") == features:
        return
    raise ValueError(f"invalid required_features: model content requires {features!r} in canonical order "
                     "for version 2; version 1 requires no features")


def model_with_features(document: dict) -> dict:
    result = document.copy()
    features = _features(document)
    if features:
        result["version"] = 2
        result["required_features"] = features
    else:
        result["version"] = 1
        result.pop("required_features", None)
    if not result.get("project_variables"):
        result.pop("project_variables", None)
    return result
