"""Validate and detach version 1 Mimic presentation metadata."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping

_GEOMETRY = ("id", "name", "kind", "x", "y", "width", "height")
_LABEL = ("text", "color", "font_size", "alignment", "weight")
_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
_DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_LIMIT = 256 * 1024
_SHAPES = {
    "tank": ("minimum", "maximum"), "pump": ("threshold",), "valve": ("minimum", "maximum"),
    "pipe": ("points",), "reading": (), "gauge": ("minimum", "maximum"), "lamp": ("mode",),
}
# Unicode White_Space, matching the browser's property escape.
_WHITESPACE = frozenset(
    "\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003"
    "\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
)


def _record(value: object, keys: tuple[str, ...], name: str, optional: tuple[str, ...] = ()) -> None:
    if not isinstance(value, Mapping) or not set(keys) <= set(value) <= set(keys + optional):
        raise ValueError(f"Invalid {name} fields.")


def _whole(value: object, minimum: int, maximum: int, name: str) -> int:
    numeric = type(value) is int or (type(value) is float and math.isfinite(value) and value.is_integer())
    if not numeric or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be a whole number from {minimum} to {maximum}.")
    return int(value)


def _color(value: object, name: str) -> str:
    if not isinstance(value, str) or not _COLOR.fullmatch(value):
        raise ValueError(f"{name} must be a six-digit hex color.")
    return value


def _text(value: object, limit: int, name: str, *, nonblank: bool = True) -> str:
    error = f"{name} must be {'nonblank ' if nonblank else ''}Unicode text of at most {limit} UTF-8 bytes."
    if not isinstance(value, str) or (nonblank and all(char in _WHITESPACE for char in value)):
        raise ValueError(error)
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise ValueError(error) from exc
    if size > limit:
        raise ValueError(error)
    return value


def _choice(value: object, choices: tuple[str, ...], name: str) -> str:
    if not isinstance(value, str) or value not in choices:
        raise ValueError(f"{name} must be {', '.join(choices)}.")
    return value


def _decimal(value: object, name: str) -> float:
    if not isinstance(value, str) or len(value) > 32 or not _DECIMAL.fullmatch(value):
        raise ValueError(f"{name} must be an ASCII decimal string of at most 32 bytes.")
    number = float(value)
    significand = re.split("[eE]", value, maxsplit=1)[0]
    if not math.isfinite(number) or (number == 0 and re.search("[1-9]", significand)):
        raise ValueError(f"{name} is outside the finite binary64 range.")
    return number


def _source(value: object, name: str) -> dict:
    raw_kind = value.get("kind") if isinstance(value, Mapping) else None
    kind = _choice(raw_kind, ("output", "state"), f"{name} kind")
    output = kind == "output"
    field = "port" if output else "member"
    _record(value, ("kind", "path", field), name, ("lane",) if output else ())
    if not isinstance(value["path"], list) or not value["path"]:
        raise ValueError(f"{name} needs an instance path.")
    normalized = {
        "kind": kind,
        "path": [_text(part, _LIMIT, name, nonblank=False) for part in value["path"]],
        field: _text(value[field], _LIMIT, name, nonblank=False),
    }
    if "lane" in value:
        normalized["lane"] = _whole(value["lane"], 1, 2 ** 53 - 1, f"{name} lane")
    return normalized


def _process_item(item: Mapping, shape: dict, where: str) -> None:
    kind = shape["kind"]
    fields = _SHAPES[kind]
    required = fields + ("threshold",) if kind == "lamp" and item.get("mode") == "threshold" else fields
    _record(item, _GEOMETRY + required, where, ("source", "unit"))
    if "source" in item:
        shape["source"] = _source(item["source"], f"{where} source")
    if "unit" in item:
        shape["unit"] = _text(item["unit"], 48, f"{where} unit", nonblank=False)
    if "minimum" in fields:
        minimum = _decimal(item["minimum"], f"{where} minimum")
        maximum = _decimal(item["maximum"], f"{where} maximum")
        if not minimum < maximum:
            raise ValueError(f"{where} minimum must be below its maximum.")
        shape.update(minimum=item["minimum"], maximum=item["maximum"])
    if kind == "lamp":
        shape["mode"] = _choice(item["mode"], ("boolean", "threshold"), f"{where} mode")
    if "threshold" in required:
        _decimal(item["threshold"], f"{where} threshold")
        shape["threshold"] = item["threshold"]
    if kind == "pipe":
        if not isinstance(item["points"], list) or not 2 <= len(item["points"]) <= 64:
            raise ValueError(f"{where} needs 2 to 64 waypoints.")
        points = []
        for index, raw in enumerate(item["points"], 1):
            name = f"{where} waypoint {index}"
            _record(raw, ("x", "y"), name)
            point = {
                "x": _whole(raw["x"], 0, shape["width"], f"{name} X"),
                "y": _whole(raw["y"], 0, shape["height"], f"{name} Y"),
            }
            if points and point == points[-1]:
                raise ValueError(f"{where} has consecutive waypoints at the same position.")
            points.append(point)
        shape["points"] = points


def normalize_mimic(scene: Mapping) -> dict:
    _record(scene, ("version", "artboard", "items"), "Mimic")
    _whole(scene["version"], 1, 1, "Mimic version")
    board = scene["artboard"]
    _record(board, ("width", "height", "background"), "artboard")
    artboard = {
        "width": _whole(board["width"], 320, 4096, "Artboard width"),
        "height": _whole(board["height"], 240, 4096, "Artboard height"),
        "background": _color(board["background"], "Background"),
    }
    if not isinstance(scene["items"], list) or len(scene["items"]) > 256:
        raise ValueError("Mimic must have an array of at most 256 items.")
    items = []
    seen = set()
    for index, item in enumerate(scene["items"], 1):
        where = f"Item {index}"
        kind = _choice(item.get("kind") if isinstance(item, Mapping) else None,
                       ("label", "rectangle", "separator", *_SHAPES), f"{where} kind")
        if kind not in _SHAPES:
            _record(item, _GEOMETRY + (_LABEL if kind == "label" else ("fill",)), where)
        elif not set(_GEOMETRY) <= set(item):
            raise ValueError(f"Invalid {where} fields.")
        item_id = _text(item["id"], 96, f"{where} ID")
        if item_id in seen:
            raise ValueError(f"Duplicate Mimic item ID {item_id!r}.")
        seen.add(item_id)
        x = _whole(item["x"], 0, artboard["width"] - 1, f"{where} X")
        y = _whole(item["y"], 0, artboard["height"] - 1, f"{where} Y")
        shape = {
            "id": item_id, "name": _text(item["name"], 96, f"{where} name"), "kind": kind, "x": x, "y": y,
            "width": _whole(item["width"], 1, artboard["width"] - x, f"{where} width"),
            "height": _whole(item["height"], 1, artboard["height"] - y, f"{where} height"),
        }
        if kind in _SHAPES:
            _process_item(item, shape, where)
        elif kind == "label":
            shape.update(
                text=_text(item["text"], 1024, f"{where} label", nonblank=False),
                color=_color(item["color"], f"{where} color"),
                font_size=_whole(item["font_size"], 10, 96, f"{where} font size"),
                alignment=_choice(item["alignment"], ("left", "center", "right"), f"{where} alignment"),
                weight=_choice(item["weight"], ("normal", "semibold"), f"{where} weight"),
            )
        else:
            shape["fill"] = _color(item["fill"], f"{where} fill")
        items.append(shape)
    normalized = {"version": 1, "artboard": artboard, "items": items}
    encoded = json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > _LIMIT:
        raise ValueError("Mimic must fit in 256 KiB of compact UTF-8 JSON.")
    return normalized
