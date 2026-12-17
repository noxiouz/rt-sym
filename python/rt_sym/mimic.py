"""Validate and detach version 1 Mimic presentation metadata."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping

_GEOMETRY = ("id", "name", "kind", "x", "y", "width", "height")
_LABEL = ("text", "color", "font_size", "alignment", "weight")
_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
# Unicode White_Space, matching the browser's property escape.
_WHITESPACE = frozenset(
    "\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003"
    "\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
)


def _record(value: object, keys: tuple[str, ...], name: str) -> None:
    if not isinstance(value, Mapping) or set(value) != set(keys):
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
                       ("label", "rectangle", "separator"), f"{where} kind")
        _record(item, _GEOMETRY + (_LABEL if kind == "label" else ("fill",)), where)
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
        if kind == "label":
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
    if len(encoded) > 256 * 1024:
        raise ValueError("Mimic must fit in 256 KiB of compact UTF-8 JSON.")
    return normalized
