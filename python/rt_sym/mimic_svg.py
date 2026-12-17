"""Import bounded static SVG into normalized Mimic geometry."""

import io
import re
from xml.etree import ElementTree

from .mimic import PATH_ARITY, SYMBOL_BYTE_LIMIT, SYMBOL_GEOMETRY, _decimal, normalize_mimic_symbol

_NAMESPACE = "http://www.w3.org/2000/svg"
_XML_SPACE = " \t\r\n"
_DECLARATION = re.compile(
    r"""<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.0"|'1\.0')"""
    r"""(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?"""
    r"""(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>"""
)
_MARKUP = re.compile(r"<!--|<!|<\?|&")
_NUMBER = re.compile(r"([+-]?)(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[eE]([+-]?)([0-9]+))?")
_TOKENS = re.compile(r"[ \t\r\n]+|,|" + _NUMBER.pattern + "|[A-Za-z]")
_COMMAND = re.compile(r"[A-Za-z]")
_DEFAULTS = {"fill": "#000000", "stroke": "none", "stroke_width": "1", "fill_rule": "nonzero"}
_PAINT = {"fill": "fill", "stroke": "stroke", "stroke-width": "stroke_width", "fill-rule": "fill_rule"}
_ZERO = frozenset(("x", "y", "x1", "y1", "x2", "y2", "cx", "cy"))


def _file_text(source: object) -> str:
    try:
        if isinstance(source, (bytes, str)) and len(source) > SYMBOL_BYTE_LIMIT:
            raise ValueError("SVG file must fit in 32 KiB.")
        encoded = source.encode("utf-8") if isinstance(source, str) else source
        if not isinstance(encoded, bytes):
            raise ValueError("Read SVG as UTF-8 bytes or Unicode text.")
        if len(encoded) > SYMBOL_BYTE_LIMIT:
            raise ValueError("SVG file must fit in 32 KiB.")
        return encoded.decode("utf-8-sig")
    except UnicodeError as exc:
        raise ValueError("Decode SVG as valid UTF-8 text.") from exc


def _check_markup(text: str) -> None:
    if text.startswith("\ufeff") or "\0" in text:
        raise ValueError("SVG requires UTF-8 text with at most one initial BOM.")
    declaration = _DECLARATION.match(text)
    cursor = declaration.end() if declaration else 0
    while match := _MARKUP.search(text, cursor):
        if match[0] != "<!--":
            raise ValueError("SVG declarations, processing instructions and entity references are unsupported.")
        start = match.end()
        end = text.find("-->", start)
        comment = text[start:end]
        if end < 0 or "--" in comment or comment.endswith("-"):
            raise ValueError("Malformed SVG comment.")
        cursor = end + 3


def _number(raw: str, label: str) -> str:
    match = _NUMBER.fullmatch(raw.strip(_XML_SPACE))
    if not match:
        raise ValueError(f"Invalid SVG {label} number.")
    sign, integer, fraction, leading_fraction, exponent_sign, exponent = match.groups()
    digits = fraction or leading_fraction
    value = ("-" if sign == "-" else "") + ((integer or "").lstrip("0") or "0")
    if digits:
        value += "." + digits
    if exponent is not None:
        value += "e" + ("-" if exponent_sign == "-" else "") + (exponent.lstrip("0") or "0")
    _decimal(value, f"SVG {label}")
    return value


def _tokens(value: str, label: str, *, paths: bool = False) -> list[str]:
    result = []
    cursor = 0
    last = ""
    space = comma = False
    while cursor < len(value):
        match = _TOKENS.match(value, cursor)
        if not match:
            raise ValueError(f"Invalid SVG {label} token.")
        token = match[0]
        cursor = match.end()
        if token[0] in _XML_SPACE:
            space = True
            continue
        if token == ",":
            if last != "number" or comma:
                raise ValueError(f"Invalid comma in SVG {label}.")
            comma = True
            continue
        command = bool(_COMMAND.fullmatch(token))
        if (command and (not paths or comma)) or (not command and last == "number" and not (
                space or comma or (paths and token[0] in "+-"))):
            raise ValueError(f"Invalid SVG {label} separator.")
        result.append(token)
        last = "command" if command else "number"
        space = comma = False
    if comma:
        raise ValueError(f"Trailing comma in SVG {label}.")
    return result


def _path(value: str) -> list[list[str]]:
    tokens = _tokens(value, "path", paths=True)
    commands = []
    i = 0
    letter = ""
    while i < len(tokens):
        if _COMMAND.fullmatch(tokens[i]):
            letter = tokens[i]
            i += 1
        upper = letter.upper()
        if upper not in PATH_ARITY:
            raise ValueError("Unsupported or missing SVG path command.")
        arity = PATH_ARITY[upper]
        operands = tokens[i:i + arity]
        if len(operands) != arity or any(_COMMAND.fullmatch(token) for token in operands):
            raise ValueError(f"Incomplete SVG path command {letter}.")
        command = [letter]
        for offset, operand in enumerate(operands):
            if upper == "A" and offset in (3, 4):
                if operand not in ("0", "1"):
                    raise ValueError("SVG arc flags must be separate 0 or 1 tokens.")
                command.append(operand)
            else:
                command.append(_number(operand, "path"))
        commands.append(command)
        if len(commands) > 128:
            raise ValueError("SVG path supports up to 128 commands.")
        i += arity
        if upper == "M":
            letter = "l" if letter == "m" else "L"
        elif arity == 0:
            letter = ""
    return commands


def _paint(value: str) -> str:
    token = value.strip(_XML_SPACE)
    if re.fullmatch(r"#[0-9A-Fa-f]{3}", token):
        return "#" + "".join(char * 2 for char in token[1:].upper())
    if re.fullmatch(r"#[0-9A-Fa-f]{6}", token):
        return token.upper()
    if token in ("none", "currentColor"):
        return token
    raise ValueError("SVG fill and stroke require hex colors, none or currentColor.")


def _parse(text: str):
    namespace = ""
    depth = elements = 0
    try:
        parsing = ElementTree.iterparse(io.StringIO(text), events=("start", "end", "start-ns"))
        for event, value in parsing:
            if event == "start-ns":
                prefix, uri = value
                if prefix or uri != _NAMESPACE or elements or namespace:
                    raise ValueError("Only the root SVG default namespace is supported.")
                namespace = "{" + _NAMESPACE + "}"
            elif event == "start":
                elements += 1
                if elements > 128 or depth > 6:
                    raise ValueError("SVG supports up to 128 elements and six levels below the root.")
                depth += 1
            else:
                depth -= 1
    except ElementTree.ParseError as exc:
        raise ValueError("Malformed SVG XML.") from exc
    return parsing.root, namespace


def import_mimic_svg(source: object, symbol_id: str, name: str) -> dict:
    text = _file_text(source)
    _check_markup(text)
    root, namespace = _parse(text)
    if root.tag != namespace + "svg":
        raise ValueError("SVG needs an unprefixed svg root with the SVG namespace or no namespace.")
    shapes = []

    def visit(node, inherited, depth):
        kind = node.tag.removeprefix(namespace) if namespace else node.tag
        container = not depth or kind == "g"
        if node.tag != namespace + kind or (not container and kind not in SYMBOL_GEOMETRY):
            raise ValueError(f"Unsupported SVG element {node.tag}.")
        geometry = {"path": ("d",), "rect": (*SYMBOL_GEOMETRY["rect"], "rx", "ry")}.get(
            kind, SYMBOL_GEOMETRY.get(kind, ()))
        allowed = ("viewBox", "width", "height") if not depth else geometry
        attributes = {}
        effective = dict(inherited)
        for key, value in node.attrib.items():
            if key in ("fill", "stroke"):
                effective[key] = _paint(value)
            elif key == "stroke-width":
                normalized = _number(value, "stroke width")
                if not 0 <= float(normalized) <= 64:
                    raise ValueError("SVG stroke width must be from 0 to 64.")
                effective[_PAINT[key]] = normalized
            elif key == "fill-rule":
                effective[_PAINT[key]] = value.strip(_XML_SPACE)
                if effective[_PAINT[key]] not in ("nonzero", "evenodd"):
                    raise ValueError("Unsupported SVG fill rule.")
            elif key in allowed:
                attributes[key] = value
            else:
                raise ValueError(f"Unsupported SVG attribute {key}.")
        if any((value or "").strip(_XML_SPACE) for value in (node.text, *(child.tail for child in node))):
            raise ValueError("SVG permits drawing elements, whitespace and comments only.")
        if not depth:
            if "viewBox" not in attributes:
                raise ValueError("SVG needs a viewBox.")
            for field in ("width", "height"):
                if field in attributes:
                    raw = attributes[field].strip(_XML_SPACE).removesuffix("px")
                    if raw != raw.strip(_XML_SPACE) or float(_number(raw, field)) <= 0:
                        raise ValueError(f"SVG {field} must be positive and unitless or in pixels.")
        if container:
            for child in node:
                visit(child, effective, depth + 1)
            return attributes
        if len(node):
            raise ValueError("SVG drawing shapes cannot contain elements.")
        leaf = {"kind": kind, **effective}
        if kind == "path":
            leaf["commands"] = _path(attributes.get("d", ""))
        elif kind in ("polyline", "polygon"):
            coordinates = [_number(token, "point") for token in _tokens(attributes.get("points", ""), "points")]
            leaf["points"] = [coordinates[i:i + 2] for i in range(0, len(coordinates), 2)]
        else:
            for field in geometry:
                if field in attributes:
                    leaf[field] = _number(attributes[field], field)
                elif field in _ZERO:
                    leaf[field] = "0"
                elif field in SYMBOL_GEOMETRY[kind]:
                    raise ValueError(f"SVG {kind} needs {field}.")
        shapes.append(leaf)
        if len(shapes) > 64:
            raise ValueError("SVG supports up to 64 drawable shapes.")
        return attributes

    attributes = visit(root, _DEFAULTS, 0)
    view_box = [_number(token, "viewBox") for token in _tokens(attributes["viewBox"], "viewBox")]
    return normalize_mimic_symbol({"id": symbol_id, "name": name, "view_box": view_box, "shapes": shapes})
