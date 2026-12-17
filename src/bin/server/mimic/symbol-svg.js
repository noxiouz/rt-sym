import { decimal, pathArity, symbolByteLimit, symbolGeometry, validateMimicSymbol } from "./model.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const xmlDeclaration = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.0"|'1\.0')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/u;
const trim = value => value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, "");
const number = /([+-]?)(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[eE]([+-]?)([0-9]+))?/u;
const defaults = { fill: "#000000", stroke: "none", stroke_width: "1", fill_rule: "nonzero" };
const paintKeys = { fill: "fill", stroke: "stroke", "stroke-width": "stroke_width", "fill-rule": "fill_rule" };
const zeroCoordinates = new Set(["x", "y", "x1", "y1", "x2", "y2", "cx", "cy"]);

function fileText(source) {
  if (typeof source === "string") {
    if (/[\uD800-\uDFFF]/u.test(source)) throw new Error("Decode SVG as valid UTF-8 text.");
    if (source.length > symbolByteLimit || new TextEncoder().encode(source).length > symbolByteLimit) {
      throw new Error("SVG file must fit in 32 KiB.");
    }
    return source.replace(/^\uFEFF/u, "");
  }
  if (!(source instanceof Uint8Array || source instanceof ArrayBuffer)) throw new Error("Read SVG as UTF-8 text or bytes.");
  if (source.byteLength > symbolByteLimit) throw new Error("SVG file must fit in 32 KiB.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(source);
  } catch {
    throw new Error("Decode SVG as valid UTF-8 text.");
  }
}

function checkMarkup(text) {
  if (text.startsWith("\uFEFF") || text.includes("\u0000")) throw new Error("SVG requires UTF-8 text with at most one initial BOM.");
  const syntax = /<!--|<!|<\?|&|[ \t\r\n]xmlns:/gu;
  syntax.lastIndex = text.match(xmlDeclaration)?.[0].length ?? 0;
  for (let match = syntax.exec(text); match; match = syntax.exec(text)) {
    if (match[0].endsWith("xmlns:")) throw new Error("SVG namespace prefixes are unsupported.");
    if (match[0] !== "<!--") throw new Error("SVG declarations, processing instructions and entity references are unsupported.");
    const start = syntax.lastIndex;
    const end = text.indexOf("-->", start);
    const body = text.slice(start, end);
    if (end < 0 || body.includes("--") || body.endsWith("-")) throw new Error("Malformed SVG comment.");
    syntax.lastIndex = end + 3;
  }
}

function normalizedNumber(raw, label) {
  const token = trim(raw);
  const match = number.exec(token);
  if (!match || match[0] !== token) throw new Error(`Invalid SVG ${label} number.`);
  const [, sign, integer, fraction, leadingFraction, exponentSign, exponent] = match;
  const digits = fraction || leadingFraction;
  const normalized = (sign === "-" ? "-" : "") + (integer?.replace(/^0+(?=[0-9])/u, "") ?? "0")
    + (digits ? "." + digits : "") + (exponent === undefined ? ""
      : "e" + (exponentSign === "-" ? "-" : "") + exponent.replace(/^0+(?=[0-9])/u, ""));
  decimal(normalized, `SVG ${label}`);
  return normalized;
}

function tokens(value, label, paths = false) {
  const pattern = new RegExp(`[ \\t\\r\\n]+|,|${number.source}|[A-Za-z]`, "yu");
  const result = [];
  let last = "";
  let space = false;
  let comma = false;
  while (pattern.lastIndex < value.length) {
    const match = pattern.exec(value)?.[0];
    if (!match) throw new Error(`Invalid SVG ${label} token.`);
    if (/^[ \t\r\n]/u.test(match)) {
      space = true;
      continue;
    }
    if (match === ",") {
      if (last !== "number" || comma) throw new Error(`Invalid comma in SVG ${label}.`);
      comma = true;
      continue;
    }
    const command = /^[A-Za-z]$/u.test(match);
    if (command ? !paths || comma : last === "number" && !space && !comma && !(paths && /^[+-]/u.test(match))) {
      throw new Error(`Invalid SVG ${label} separator.`);
    }
    result.push(match);
    last = command ? "command" : "number";
    space = comma = false;
  }
  if (comma) throw new Error(`Trailing comma in SVG ${label}.`);
  return result;
}

function parsePath(value) {
  const input = tokens(value, "path", true);
  const commands = [];
  let letter;
  for (let i = 0; i < input.length;) {
    if (/^[A-Za-z]$/u.test(input[i])) letter = input[i++];
    const upper = letter?.toUpperCase();
    if (!Object.hasOwn(pathArity, upper)) throw new Error("Unsupported or missing SVG path command.");
    const arity = pathArity[upper];
    const operands = input.slice(i, i + arity);
    if (operands.length !== arity || operands.some(token => /^[A-Za-z]$/u.test(token))) {
      throw new Error(`Incomplete SVG path command ${letter}.`);
    }
    commands.push([letter, ...operands.map((raw, index) => {
      if (upper === "A" && (index === 3 || index === 4)) {
        if (!["0", "1"].includes(raw)) throw new Error("SVG arc flags must be separate 0 or 1 tokens.");
        return raw;
      }
      return normalizedNumber(raw, "path");
    })]);
    if (commands.length > 128) throw new Error("SVG path supports up to 128 commands.");
    i += arity;
    if (upper === "M") letter = letter === "m" ? "l" : "L";
    else if (!arity) letter = undefined;
  }
  return commands;
}

function paint(value) {
  const token = trim(value);
  if (/^#[0-9a-f]{3}$/iu.test(token)) return "#" + [...token.slice(1).toUpperCase()].map(c => c + c).join("");
  if (/^#[0-9a-f]{6}$/iu.test(token)) return token.toUpperCase();
  if (token === "none" || token === "currentColor") return token;
  throw new Error("SVG fill and stroke require hex colors, none or currentColor.");
}

export function importMimicSvg(source, { id, name }) {
  const text = fileText(source);
  checkMarkup(text);
  const root = new DOMParser().parseFromString(text, "application/xml").documentElement;
  if (!root || root.localName === "parsererror" || root.querySelector("parsererror")) throw new Error("Malformed SVG XML.");
  if (root.tagName !== "svg" || ![null, svgNamespace].includes(root.namespaceURI)) {
    throw new Error("SVG needs an unprefixed svg root with the SVG namespace or no namespace.");
  }
  const namespace = root.namespaceURI;
  const shapes = [];
  let view_box;
  let elements = 0;
  function visit(element, inherited, depth) {
    if (++elements > 128 || depth > 6) throw new Error("SVG supports up to 128 elements and six levels below the root.");
    const kind = element.tagName;
    const container = !depth || kind === "g";
    if (element.namespaceURI !== namespace || (!container && !Object.hasOwn(symbolGeometry, kind))) {
      throw new Error(`Unsupported SVG element ${kind}.`);
    }
    const geometry = kind === "path" ? ["d"] : kind === "rect" ? [...symbolGeometry.rect, "rx", "ry"] : symbolGeometry[kind] ?? [];
    const attributes = new Map();
    const effective = { ...inherited };
    for (const attribute of element.attributes) {
      const { name, value } = attribute;
      if (!depth && name === "xmlns" && value === svgNamespace) continue;
      if (attribute.namespaceURI) throw new Error(`Unsupported SVG attribute ${name}.`);
      if (Object.hasOwn(paintKeys, name)) {
        effective[paintKeys[name]] = name === "fill" || name === "stroke" ? paint(value)
          : name === "stroke-width" ? normalizedNumber(value, "stroke width") : trim(value);
        if (name === "fill-rule" && !["nonzero", "evenodd"].includes(effective.fill_rule)) throw new Error("Unsupported SVG fill rule.");
        if (name === "stroke-width" && (+effective.stroke_width < 0 || +effective.stroke_width > 64)) throw new Error("SVG stroke width must be from 0 to 64.");
      } else if (!depth ? ["viewBox", "width", "height"].includes(name) : geometry.includes(name)) {
        attributes.set(name, value);
      } else throw new Error(`Unsupported SVG attribute ${name}.`);
    }
    for (const node of element.childNodes) {
      if (node.nodeType === 8 || node.nodeType === 1 || (node.nodeType === 3 && !trim(node.data))) continue;
      throw new Error("SVG permits drawing elements, whitespace and comments only.");
    }
    if (!depth) {
      if (!attributes.has("viewBox")) throw new Error("SVG needs a viewBox.");
      view_box = tokens(attributes.get("viewBox"), "viewBox").map(raw => normalizedNumber(raw, "viewBox"));
      for (const field of ["width", "height"]) {
        if (attributes.has(field)) {
          const raw = trim(attributes.get(field)).replace(/px$/u, "");
          if (raw !== trim(raw) || +normalizedNumber(raw, field) <= 0) throw new Error(`SVG ${field} must be positive and unitless or in pixels.`);
        }
      }
    }
    if (container) {
      for (const child of element.children) visit(child, effective, depth + 1);
      return;
    }
    if (element.children.length) throw new Error("SVG drawing shapes cannot contain elements.");
    const leaf = { kind, ...effective };
    if (kind === "path") leaf.commands = parsePath(attributes.get("d") ?? "");
    else if (kind === "polygon" || kind === "polyline") {
      const coordinates = tokens(attributes.get("points") ?? "", "points").map(raw => normalizedNumber(raw, "point"));
      leaf.points = [];
      for (let i = 0; i < coordinates.length; i += 2) leaf.points.push(coordinates.slice(i, i + 2));
    } else {
      for (const field of geometry) {
        if (attributes.has(field)) leaf[field] = normalizedNumber(attributes.get(field), field);
        else if (zeroCoordinates.has(field)) leaf[field] = "0";
        else if (symbolGeometry[kind].includes(field)) throw new Error(`SVG ${kind} needs ${field}.`);
      }
    }
    shapes.push(leaf);
    if (shapes.length > 64) throw new Error("SVG supports up to 64 drawable shapes.");
  }
  visit(root, defaults, 0);
  return validateMimicSymbol({ id, name, view_box, shapes });
}
