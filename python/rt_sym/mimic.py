"""Validate and detach version 1 Mimic presentation metadata."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from .subsystem_parameters import incoming_parameter

_GEOMETRY = ("id", "name", "kind", "x", "y", "width", "height")
_LABEL = ("text", "color", "font_size", "alignment", "weight")
_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
_DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_LIMIT = 256 * 1024
_SHAPES = {
    "tank": ("minimum", "maximum"), "pump": ("threshold",), "valve": ("minimum", "maximum"),
    "pipe": ("points",), "reading": (), "gauge": ("minimum", "maximum"), "lamp": ("mode",),
}
_COMMANDS = ("button", "switch")
_DETAIL_KINDS = ("tank", "pump", "valve", "symbol")
SYMBOL_BYTE_LIMIT = 32 * 1024
SYMBOL_GEOMETRY = {
    "line": ("x1", "y1", "x2", "y2"), "rect": ("x", "y", "width", "height"),
    "circle": ("cx", "cy", "r"), "ellipse": ("cx", "cy", "rx", "ry"),
    "path": ("commands",), "polygon": ("points",), "polyline": ("points",),
}
PATH_ARITY = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "S": 4, "Q": 4, "T": 2, "A": 7, "Z": 0}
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


def _symbol_number(token: object, name: str, minimum: float = -16384, maximum: float = 16384,
                   *, strict: bool = False) -> str:
    value = _decimal(token, name)
    if (value <= minimum if strict else value < minimum) or value > maximum:
        raise ValueError(f"{name} must be {'above' if strict else 'at least'} {minimum} and at most {maximum}.")
    return token


def _symbol_command(command: object, name: str) -> list:
    letter = command[0] if isinstance(command, list) and command else None
    if (not isinstance(letter, str) or not re.fullmatch(r"[A-Za-z]", letter)
            or letter.upper() not in PATH_ARITY or len(command) != PATH_ARITY[letter.upper()] + 1):
        raise ValueError(f"{name} has an invalid letter or operand count.")
    arc = letter.upper() == "A"
    operands = []
    for index, token in enumerate(command[1:]):
        if arc and index in (3, 4):
            operands.append(_choice(token, ("0", "1"), f"{name} arc flag"))
        else:
            operands.append(_symbol_number(token, name, 0 if arc and index < 2 else -16384))
    return [letter, *operands]


def _symbol_shape(raw: object, name: str) -> dict:
    kind = _choice(raw.get("kind") if isinstance(raw, Mapping) else None, tuple(SYMBOL_GEOMETRY), f"{name} kind")
    fields = SYMBOL_GEOMETRY[kind]
    corners = ("rx", "ry") if kind == "rect" else ()
    _record(raw, ("kind", "fill", "stroke", "stroke_width", "fill_rule", *fields), name, corners)
    leaf = {"kind": kind}
    for key in ("fill", "stroke"):
        paint = raw[key]
        leaf[key] = paint if paint in ("none", "currentColor") else _color(paint, f"{name} {key}").upper()
    leaf["stroke_width"] = _symbol_number(raw["stroke_width"], f"{name} stroke width", 0, 64)
    leaf["fill_rule"] = _choice(raw["fill_rule"], ("nonzero", "evenodd"), f"{name} fill rule")
    if kind == "path":
        commands = raw["commands"]
        if (not isinstance(commands, list) or not 1 <= len(commands) <= 128 or not isinstance(commands[0], list)
                or not commands[0] or commands[0][0] not in ("M", "m")):
            raise ValueError(f"{name} needs a move followed by at most 127 more path commands.")
        leaf["commands"] = [_symbol_command(command, f"{name} path command {index}")
                            for index, command in enumerate(commands, 1)]
    elif kind in ("polygon", "polyline"):
        minimum = 3 if kind == "polygon" else 2
        if not isinstance(raw["points"], list) or not minimum <= len(raw["points"]) <= 128:
            raise ValueError(f"{name} needs {minimum} to 128 point pairs.")
        leaf["points"] = []
        for point in raw["points"]:
            if not isinstance(point, list) or len(point) != 2:
                raise ValueError(f"{name} needs point pairs.")
            leaf["points"].append([_symbol_number(token, f"{name} point") for token in point])
    else:
        for key in (*fields, *corners):
            if key in raw:
                size = key in ("width", "height", "r", "rx", "ry")
                leaf[key] = _symbol_number(raw[key], f"{name} {key}", 0 if size else -16384,
                                           strict=size and key not in corners)
    return leaf


def normalize_mimic_symbol(raw: object, name: str = "Symbol") -> dict:
    _record(raw, ("id", "name", "view_box", "shapes"), name)
    if not isinstance(raw["view_box"], list) or len(raw["view_box"]) != 4:
        raise ValueError(f"{name} viewBox needs four coordinates.")
    if not isinstance(raw["shapes"], list) or not 1 <= len(raw["shapes"]) <= 64:
        raise ValueError(f"{name} needs 1 to 64 drawable shapes.")
    symbol = {
        "id": _text(raw["id"], 96, f"{name} ID"), "name": _text(raw["name"], 96, f"{name} name"),
        "view_box": [_symbol_number(token, f"{name} viewBox", -16384 if index < 2 else .001)
                     for index, token in enumerate(raw["view_box"])],
        "shapes": [_symbol_shape(shape, f"{name} shape {index}") for index, shape in enumerate(raw["shapes"], 1)],
    }
    if len(json.dumps(symbol, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > SYMBOL_BYTE_LIMIT:
        raise ValueError(f"{name} must fit in 32 KiB of compact UTF-8 JSON.")
    return symbol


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


def _target(value: object, name: str) -> dict:
    kind = _choice(value.get("kind") if isinstance(value, Mapping) else None,
                   ("project_variable", "parameter"), f"{name} kind")
    if kind == "project_variable":
        _record(value, ("kind", "name"), name)
        return {"kind": kind, "name": _text(value["name"], _LIMIT, name, nonblank=False)}
    _record(value, ("kind", "path", "member"), name)
    if not isinstance(value["path"], list) or not value["path"]:
        raise ValueError(f"{name} needs an instance path.")
    return {"kind": kind, "path": [_text(part, _LIMIT, name, nonblank=False) for part in value["path"]],
            "member": _text(value["member"], _LIMIT, name, nonblank=False)}


def _switch_label(value: str) -> str:
    start, end = 0, len(value)
    while start < end and value[start] in _WHITESPACE:
        start += 1
    while end > start and value[end - 1] in _WHITESPACE:
        end -= 1
    return value[start:end]


def _control(raw: object, name: str) -> dict:
    _record(raw, ("card_id", "target", "off", "on"), name)
    control = {"card_id": _text(raw["card_id"], _LIMIT, f"{name} card ID"),
               "target": _target(raw["target"], f"{name} target")}
    for key in ("off", "on"):
        entry = raw[key]
        _record(entry, ("label", "value"), f"{name} {key} position")
        _decimal(entry["value"], f"{name} {key} value")
        control[key] = {"label": _text(entry["label"], _LIMIT, f"{name} {key} label"), "value": entry["value"]}
    off, on = control["off"], control["on"]
    if _switch_label(off["label"]) == _switch_label(on["label"]) or float(off["value"]) == float(on["value"]):
        raise ValueError(f"{name} needs different position labels and values.")
    return control


def _owns_control_target(document: Mapping, target: dict) -> bool:
    if target["kind"] == "project_variable":
        variables = document.get("project_variables", {})
        return isinstance(variables, Mapping) and target["name"] in variables
    graph = document["root"]
    bindings = {}
    for index, name in enumerate(target["path"]):
        placement = graph["instances"].get(name)
        identifier = placement.get("definition") if isinstance(placement, Mapping) else None
        definition = document["definitions"].get(identifier) if isinstance(identifier, str) else None
        if not isinstance(definition, Mapping):
            return False
        if index == len(target["path"]) - 1:
            member = target["member"]
            return (member in definition.get("parameters", {}) and member not in placement.get("parameter_refs", {})
                    and incoming_parameter(bindings, name, member) is None)
        if definition.get("kind") != "subsystem":
            return False
        graph, bindings = definition["graph"], definition["bindings"]
    return False


def _finite_switch_value(value: object) -> float:
    if type(value) not in (int, float):
        raise ValueError("Switch positions need finite numeric values.")
    try:
        number = float(value)
    except OverflowError as error:
        raise ValueError("Switch positions need finite numeric values.") from error
    if not math.isfinite(number):
        raise ValueError("Switch positions need finite numeric values.")
    return number


def _switch_matches(card: Mapping, mirror: Mapping) -> bool:
    if card.get("kind") != "switch" or card.get("target") != mirror["target"]:
        return False
    try:
        _text(card.get("label"), _LIMIT, "Switch label")
        if "units" in card:
            _text(card["units"], _LIMIT, "Switch units", nonblank=False)
        for key in ("off", "on"):
            position = card.get(key)
            if not isinstance(position, Mapping) or position.get("label") != mirror[key]["label"]:
                return False
            value = _finite_switch_value(position.get("value"))
            if value != float(mirror[key]["value"]) or (value == 0 and (
                    math.copysign(1, value) < 0 or mirror[key]["value"].startswith("-"))):
                return False
    except ValueError:
        return False
    return True


def detached_mimic_controls(document: Mapping) -> dict | None:
    """Drop unavailable assignments so reusing an owner or card ID cannot attach them."""
    scene = document.get("mimic")
    if scene is None or not any("control" in item for item in scene["items"]):
        return scene
    panel = document.get("operator_panel")
    raw_cards = panel.get("cards") if isinstance(panel, Mapping) else None
    cards: dict[str, Mapping | None] = {}
    for card in raw_cards if isinstance(raw_cards, list) else ():
        identifier = card.get("id") if isinstance(card, Mapping) else None
        if isinstance(identifier, str):
            cards[identifier] = None if identifier in cards else card
    items = []
    for item in scene["items"]:
        proof = item.get("control")
        if proof is not None:
            card = cards.get(proof["card_id"])
            if card is None or not _switch_matches(card, proof) or not _owns_control_target(document, proof["target"]):
                item = {name: value for name, value in item.items() if name != "control"}
        items.append(item)
    return {**scene, "items": items}


def prepare_mimic_control(document: Mapping, item: Mapping, switch: Mapping) -> tuple[dict, dict]:
    """Prepare both pieces of a saved command without changing the model."""
    scene = detached_mimic_controls(document)
    if scene is None:
        raise ValueError("Create a Mimic artboard before assigning a control.")
    if not isinstance(item, Mapping) or item.get("kind") not in _COMMANDS:
        raise ValueError("Use a Mimic button or switch item.")
    _record(switch, ("id", "kind", "label", "target", "off", "on"), "saved switch", ("units",))
    _choice(switch["kind"], ("switch",), "Saved control kind")
    target = _target(switch["target"], "Switch target")
    if not _owns_control_target(document, target):
        raise ValueError("Choose an existing parameter owner for the saved switch.")
    card = {"id": _text(switch["id"], _LIMIT, "Switch card ID"), "kind": "switch",
            "label": _text(switch["label"], _LIMIT, "Switch label"), "target": target}
    if "units" in switch:
        card["units"] = _text(switch["units"], _LIMIT, "Switch units", nonblank=False)
    mirror = {"card_id": card["id"], "target": target}
    for key in ("off", "on"):
        position = switch[key]
        _record(position, ("label", "value"), f"switch {key} position")
        number = _finite_switch_value(position["value"])
        number = 0.0 if number == 0 else number
        label = _text(position["label"], _LIMIT, f"Switch {key} label")
        card[key] = {"label": label, "value": number}
        mirror[key] = {"label": label, "value": "0" if number == 0 else repr(number)}

    panel = document.get("operator_panel", {"cards": []})
    if not isinstance(panel, Mapping) or not isinstance(panel.get("cards"), list):
        raise ValueError("The saved Operator panel needs a cards array.")
    cards = panel["cards"]
    matches = [saved for saved in cards if isinstance(saved, Mapping) and saved.get("id") == card["id"]]
    if matches:
        if (len(matches) != 1 or not _switch_matches(matches[0], mirror)
                or matches[0].get("label") != card["label"]
                or matches[0].get("units", "") != card.get("units", "")):
            raise ValueError("That panel card ID belongs to a different or duplicate capability.")
    else:
        cards = [*cards, card]
    placement = {**item, "control": mirror}
    items = [old if old["id"] != item.get("id") else placement for old in scene["items"]]
    if not any(old is placement for old in items):
        items.append(placement)
    return normalize_mimic({**scene, "items": items}), {**panel, "cards": cards}


def _bound_value(property_name: str, value: object, name: str):
    if property_name == "color":
        return _color(value, name)
    if property_name == "text":
        return _text(value, 1024, name, nonblank=False)
    if property_name == "visible":
        if type(value) is not bool:
            raise ValueError(f"{name} must be true or false.")
        return value
    return _whole(value, -4096, 4096, name)


def _bands(raw: object, property_name: str, where: str) -> list:
    if not isinstance(raw, list) or not 1 <= len(raw) <= 8:
        raise ValueError(f"{where} needs 1 to 8 range bands.")
    bands = []
    previous = None
    for index, band in enumerate(raw, 1):
        name = f"{where}, band {index}"
        _record(band, ("value",), name, ("from", "to"))
        if "from" not in band and "to" not in band:
            raise ValueError(f"{name} needs a lower or upper endpoint.")
        low = _decimal(band["from"], f"{name} lower endpoint") if "from" in band else -math.inf
        high = _decimal(band["to"], f"{name} upper endpoint") if "to" in band else math.inf
        if not low < high or (previous is not None and low < previous):
            raise ValueError(f"{name} must be ordered and must not overlap another band.")
        previous = high
        bands.append({
            **{key: band[key] for key in ("from", "to") if key in band},
            "value": _bound_value(property_name, band["value"], f"{name} value"),
        })
    return bands


def _bindings(raw: object, kind: str, where: str) -> list:
    if not isinstance(raw, list) or len(raw) > 5:
        raise ValueError(f"{where} supports an array of up to five presentation bindings.")
    properties = ("color", "visible", "offset_x", "offset_y")
    if kind == "label" or kind in _SHAPES:
        properties = ("color", "text", "visible", "offset_x", "offset_y")
    fields = {"ranges": ("bands",), "number": ("precision",), "linear": ("minimum", "maximum", "start", "end")}
    seen = set()
    bindings = []
    for index, rule in enumerate(raw, 1):
        name = f"{where} binding {index}"
        raw_property = rule.get("property") if isinstance(rule, Mapping) else None
        property_name = _choice(raw_property, properties, f"{name} property")
        if property_name in seen:
            raise ValueError(f"{where} repeats the {property_name} binding.")
        seen.add(property_name)
        modes = ("ranges", "number") if property_name == "text" else (
            ("linear",) if property_name.startswith("offset_") else ("ranges",)
        )
        mode = _choice(rule.get("mode"), modes, f"{name} mode")
        optional = ("source", "unit") if mode == "number" else ("source",)
        _record(rule, ("property", "mode", "default") + fields[mode], name, optional)
        binding = {"property": property_name, "mode": mode,
                   "default": _bound_value(property_name, rule["default"], f"{name} default")}
        if "source" in rule:
            binding["source"] = _source(rule["source"], f"{name} source")
        if mode == "number":
            binding["precision"] = _whole(rule["precision"], 0, 9, f"{name} precision")
            if "unit" in rule:
                binding["unit"] = _text(rule["unit"], 48, f"{name} unit", nonblank=False)
        elif mode == "linear":
            low = _decimal(rule["minimum"], f"{name} minimum")
            high = _decimal(rule["maximum"], f"{name} maximum")
            if not low < high:
                raise ValueError(f"{name} minimum must be below its maximum.")
            binding.update(minimum=rule["minimum"], maximum=rule["maximum"],
                           start=_bound_value(property_name, rule["start"], f"{name} start offset"),
                           end=_bound_value(property_name, rule["end"], f"{name} end offset"))
        else:
            binding["bands"] = _bands(rule["bands"], property_name, name)
        bindings.append(binding)
    return bindings


def _process_item(item: Mapping, shape: dict, where: str) -> None:
    kind = shape["kind"]
    fields = _SHAPES[kind]
    required = fields + ("threshold",) if kind == "lamp" and item.get("mode") == "threshold" else fields
    optional = ("source", "unit", "bindings") + (("details",) if kind in _DETAIL_KINDS else ())
    if kind == "pump":
        optional += ("rotation", "diagnostics")
    _record(item, _GEOMETRY + required, where, optional)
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


def _equipment_details(details: object, where: str) -> list[dict]:
    if not isinstance(details, list) or len(details) > 3:
        raise ValueError(f"{where} supports up to 3 supplemental readings.")
    readings = []
    for index, row in enumerate(details, 1):
        name = f"{where} reading {index}"
        _record(row, ("label",), name, ("source", "unit"))
        normalized = {"label": _text(row["label"], 96, f"{name} label")}
        if "source" in row:
            normalized["source"] = _source(row["source"], f"{name} source")
        if "unit" in row:
            normalized["unit"] = _text(row["unit"], 48, f"{name} unit", nonblank=False)
        readings.append(normalized)
    return readings


def _pump_rotation(rotation: object, where: str) -> dict:
    name = f"{where} rotation"
    mode = _choice(rotation.get("mode") if isinstance(rotation, Mapping) else None,
                   ("running", "shaft_turns"), f"{name} mode")
    if mode == "running":
        _record(rotation, ("mode",), name)
        return {"mode": mode}
    _record(rotation, ("mode", "rated_rpm"), name, ("source",))
    rpm = _decimal(rotation["rated_rpm"], f"{name} rated RPM")
    if not 0.01 <= rpm <= 1_000_000:
        raise ValueError(f"{name} rated RPM must be between 0.01 and 1,000,000.")
    result = {"mode": mode, "rated_rpm": rotation["rated_rpm"]}
    if "source" in rotation:
        result["source"] = _source(rotation["source"], f"{name} source")
    return result


def _diagnostic_output(owner: Mapping, key: str, name: str) -> dict:
    if key not in owner:
        return {}
    value = owner[key]
    if not isinstance(value, Mapping) or value.get("kind") != "output":
        raise ValueError(f"{name} must be an output selector.")
    return {key: _source(value, name)}


def _pump_diagnostics(diagnostics: object, where: str) -> dict:
    name = f"{where} diagnostics"
    _record(diagnostics, ("checks",), name, ("command",))
    rows = diagnostics["checks"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5:
        raise ValueError(f"{name} needs 1 to 5 checks.")
    checks = []
    for index, row in enumerate(rows, 1):
        label = f"{name} check {index}"
        _record(row, ("label", "pass_value"), label, ("block_text", "source", "when", "context"))
        check = {"label": _text(row["label"], 96, f"{label} label"),
                 "pass_value": _whole(row["pass_value"], 0, 1, f"{label} pass value"),
                 **_diagnostic_output(row, "source", f"{label} source")}
        if "block_text" in row:
            check["block_text"] = _text(row["block_text"], 160, f"{label} block text")
        if "when" in row:
            when = row["when"]
            _record(when, ("value",), f"{label} prerequisite", ("source",))
            check["when"] = {"value": _whole(when["value"], 0, 1, f"{label} prerequisite value"),
                             **_diagnostic_output(when, "source", f"{label} prerequisite source")}
        if "context" in row:
            context = row["context"]
            _record(context, ("label",), f"{label} context", ("source", "unit"))
            check["context"] = {"label": _text(context["label"], 96, f"{label} context label"),
                                **_diagnostic_output(context, "source", f"{label} context source")}
            if "unit" in context:
                check["context"]["unit"] = _text(context["unit"], 48, f"{label} context unit", nonblank=False)
        checks.append(check)
    return {**_diagnostic_output(diagnostics, "command", f"{name} command"), "checks": checks}


def _valve_travel(travel: object, where: str) -> dict:
    name = f"{where} travel"
    _record(travel, ("minimum", "maximum", "track"), name, ("source",))
    minimum = _decimal(travel["minimum"], f"{name} minimum")
    maximum = _decimal(travel["maximum"], f"{name} maximum")
    if not minimum < maximum:
        raise ValueError(f"{name} minimum must be below its maximum.")
    raw = travel["track"]
    keys = ("x", "closed_y", "open_y")
    _record(raw, keys, f"{name} track")
    track = {key: _whole(raw[key], 5, 95, f"{name} track {key}") for key in keys}
    if track["closed_y"] == track["open_y"]:
        raise ValueError(f"{name} needs different open and closed endpoints.")
    result = {"minimum": travel["minimum"], "maximum": travel["maximum"], "track": track}
    if "source" in travel:
        result["source"] = _source(travel["source"], f"{name} source")
    return result


def normalize_mimic(scene: Mapping) -> dict:
    _record(scene, ("version", "artboard", "items"), "Mimic", ("symbols",))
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
    library = {}
    if "symbols" in scene:
        if not isinstance(scene["symbols"], list) or len(scene["symbols"]) > 32:
            raise ValueError("Mimic supports up to 32 symbols.")
        for index, raw in enumerate(scene["symbols"], 1):
            symbol = normalize_mimic_symbol(raw, f"Symbol {index}")
            identifier = symbol["id"]
            if identifier in library:
                raise ValueError(f"Duplicate Mimic symbol ID {identifier!r}.")
            entries = sum(len(shape.get("commands", shape.get("points", ()))) for shape in symbol["shapes"])
            library[identifier] = (symbol, entries)
    items = []
    seen = set()
    leaves = entries = 0
    for index, item in enumerate(scene["items"], 1):
        where = f"Item {index}"
        kind = _choice(item.get("kind") if isinstance(item, Mapping) else None,
                       ("label", "rectangle", "separator", "symbol", *_COMMANDS, *_SHAPES), f"{where} kind")
        if kind in _COMMANDS:
            _record(item, _GEOMETRY + (("position",) if kind == "button" else ()), where, ("control",))
        elif kind not in _SHAPES:
            fields = _LABEL if kind == "label" else ("symbol_id", "tint") if kind == "symbol" else ("fill",)
            optional = ("bindings", "details", "travel") if kind == "symbol" else ("bindings",)
            _record(item, _GEOMETRY + fields, where, optional)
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
        if kind in _COMMANDS:
            if kind == "button":
                shape["position"] = _choice(item["position"], ("off", "on"), f"{where} position")
            if "control" in item:
                shape["control"] = _control(item["control"], f"{where} control")
        elif kind in _SHAPES:
            _process_item(item, shape, where)
        elif kind == "symbol":
            identifier = _text(item["symbol_id"], 96, f"{where} symbol ID")
            if identifier not in library:
                raise ValueError(f"{where} references a missing Mimic symbol.")
            shape.update(symbol_id=identifier, tint=_color(item["tint"], f"{where} tint"))
            definition, count = library[identifier]
            leaves += len(definition["shapes"])
            entries += count
            if leaves > 4096 or entries > 16384:
                raise ValueError("Mimic placements exceed 4,096 symbol shapes or 16,384 path commands and points.")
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
        if "bindings" in item:
            bindings = _bindings(item["bindings"], kind, where)
            if bindings:
                shape["bindings"] = bindings
        if "details" in item:
            details = _equipment_details(item["details"], where)
            if details:
                shape["details"] = details
        if "rotation" in item:
            shape["rotation"] = _pump_rotation(item["rotation"], where)
        if "travel" in item:
            shape["travel"] = _valve_travel(item["travel"], where)
        if "diagnostics" in item:
            shape["diagnostics"] = _pump_diagnostics(item["diagnostics"], where)
        items.append(shape)
    normalized = {"version": 1, "artboard": artboard, "items": items}
    if library:
        normalized["symbols"] = [symbol for symbol, entries in library.values()]
    encoded = json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > _LIMIT:
        raise ValueError("Mimic must fit in 256 KiB of compact UTF-8 JSON.")
    return normalized
