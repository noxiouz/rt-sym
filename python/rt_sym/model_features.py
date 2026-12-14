"""Executable model features advertised by saved diagrams."""

from typing import Literal, Optional

DisabledMode = Literal["zero", "bypass"]
_BLOCK_DISABLE = "block_disable"


def check_mode(mode: Optional[DisabledMode]) -> None:
    if mode != "zero" and mode != "bypass":
        raise ValueError("disabled mode must be 'zero' or 'bypass'")


def _features(document: dict) -> list[str]:
    definitions = document.get("definitions")
    graphs = [document.get("root")]
    if isinstance(definitions, dict):
        graphs.extend(definition.get("graph") for definition in definitions.values()
                      if isinstance(definition, dict) and definition.get("kind") == "subsystem")
    has_disabled = False
    for graph in graphs:
        if isinstance(graph, (list, tuple)):
            raise ValueError("graphs require named instances and connections fields")
        instances = graph.get("instances") if isinstance(graph, dict) else None
        if not isinstance(instances, dict):
            continue
        for name, instance in instances.items():
            if isinstance(instance, (list, tuple)) and len(instance) > 3:
                raise ValueError(f"disabled placement {name!r} requires named instance fields")
            if isinstance(instance, dict) and "disabled" in instance:
                try:
                    check_mode(instance["disabled"])
                except ValueError as error:
                    raise ValueError(f"instance {name!r}: {error}") from error
                has_disabled = True
    return [_BLOCK_DISABLE] if has_disabled else []


def check_header(document: dict) -> None:
    version = document.get("version")
    if type(version) is not int or version not in (1, 2):
        raise ValueError(f"unsupported model format version {version!r}")
    features = _features(document)
    if version == 1 and "required_features" not in document and not features:
        return
    if version == 2 and features and document.get("required_features") == features:
        return
    raise ValueError('invalid required_features: version 2 requires exactly ["block_disable"] '
                     "and at least one disabled placement; version 1 permits neither")


def model_with_features(document: dict) -> dict:
    result = document.copy()
    features = _features(document)
    if features:
        result["version"] = 2
        result["required_features"] = features
    else:
        result["version"] = 1
        result.pop("required_features", None)
    return result
