const encoder = new TextEncoder();
const limit = 256 * 1024;
const geometry = ["id", "name", "kind", "x", "y", "width", "height"];
const shapes = {
  tank: ["minimum", "maximum"], pump: ["threshold"], valve: ["minimum", "maximum"],
  pipe: ["points"], reading: [], gauge: ["minimum", "maximum"], lamp: ["mode"],
};
export const symbolGeometry = {
  line: ["x1", "y1", "x2", "y2"], rect: ["x", "y", "width", "height"],
  circle: ["cx", "cy", "r"], ellipse: ["cx", "cy", "rx", "ry"],
  path: ["commands"], polygon: ["points"], polyline: ["points"],
};
export const pathArity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
export const symbolByteLimit = 32 * 1024;
export const isMimicControl = item => item?.kind === "button" || item?.kind === "switch";
export const equipmentDetailLimit = 3;
export const pumpCheckLimit = 5;
export const primaryEquipmentLabels = Object.freeze({ tank: "Level", pump: "Running status", valve: "Opening" });
export const supportsEquipmentDetails = kind => kind === "symbol" || Object.hasOwn(primaryEquipmentLabels, kind);
export const opensEquipmentCard = item => supportsEquipmentDetails(item.kind) &&
  (Boolean(item.details?.length || item.diagnostics) || item.kind !== "symbol" && Boolean(item.source));

export function equipmentReadings(item) {
  const rows = [];
  if (Object.hasOwn(primaryEquipmentLabels, item.kind)) {
    rows.push({ id: "primary", label: primaryEquipmentLabels[item.kind], source: item.source, unit: item.unit });
  }
  for (const [index, row] of (item.details ?? []).entries()) rows.push({ id: `detail-${index}`, ...row });
  return rows;
}

function record(value, keys, name, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !keys.every(key => Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key))) {
    throw new Error(`Invalid ${name} fields.`);
  }
}

export function decimal(value, name) {
  const syntax = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/u;
  if (typeof value !== "string" || value.length > 32 || value.match(syntax)?.[0] !== value) {
    throw new Error(`${name} must be an ASCII decimal string of at most 32 bytes.`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || (number === 0 && /[1-9]/.test(value.split(/[eE]/u, 1)[0]))) {
    throw new Error(`${name} is outside the finite binary64 range.`);
  }
  return number;
}

function symbolNumber(token, name, minimum = -16384, maximum = 16384, strict = false) {
  const value = decimal(token, name);
  if ((strict ? value <= minimum : value < minimum) || value > maximum) {
    throw new Error(`${name} must be ${strict ? "above" : "at least"} ${minimum} and at most ${maximum}.`);
  }
  return token;
}

function symbolPaint(value, name) {
  return value === "none" || value === "currentColor" ? value : color(value, name).toUpperCase();
}

function symbolShape(raw, where) {
  const kind = choice(raw?.kind, Object.keys(symbolGeometry), `${where} kind`);
  const geometry = symbolGeometry[kind];
  const corners = kind === "rect" ? ["rx", "ry"] : [];
  record(raw, ["kind", "fill", "stroke", "stroke_width", "fill_rule", ...geometry], where, corners);
  const leaf = {
    kind, fill: symbolPaint(raw.fill, `${where} fill`), stroke: symbolPaint(raw.stroke, `${where} stroke`),
    stroke_width: symbolNumber(raw.stroke_width, `${where} stroke width`, 0, 64),
    fill_rule: choice(raw.fill_rule, ["nonzero", "evenodd"], `${where} fill rule`),
  };
  if (kind === "path") {
    const first = raw.commands?.[0]?.[0];
    if (!Array.isArray(raw.commands) || raw.commands.length > 128 || !["M", "m"].includes(first)) {
      throw new Error(`${where} needs a move followed by at most 127 more path commands.`);
    }
    leaf.commands = Array.from(raw.commands, (command, index) => {
      const name = `${where} path command ${index + 1}`;
      const letter = command?.[0];
      const upper = typeof letter === "string" && letter.toUpperCase();
      if (!Array.isArray(command) || !/^[A-Za-z]$/u.test(letter) || !Object.hasOwn(pathArity, upper)
          || command.length !== 1 + pathArity[upper]) throw new Error(`${name} has an invalid letter or operand count.`);
      return Array.from(command, (token, offset) => {
        if (!offset) return letter;
        if (upper === "A" && (offset === 4 || offset === 5)) return choice(token, ["0", "1"], `${name} arc flag`);
        return symbolNumber(token, name, upper === "A" && offset <= 2 ? 0 : -16384);
      });
    });
  } else if (kind === "polygon" || kind === "polyline") {
    const minimum = kind === "polygon" ? 3 : 2;
    if (!Array.isArray(raw.points) || raw.points.length < minimum || raw.points.length > 128) {
      throw new Error(`${where} needs ${minimum} to 128 point pairs.`);
    }
    leaf.points = Array.from(raw.points, point => {
      if (!Array.isArray(point) || point.length !== 2) throw new Error(`${where} needs point pairs.`);
      return Array.from(point, coordinate => symbolNumber(coordinate, `${where} point`));
    });
  } else {
    for (const key of [...geometry, ...corners]) {
      if (!Object.hasOwn(raw, key)) continue;
      const size = ["width", "height", "r", "rx", "ry"].includes(key);
      leaf[key] = symbolNumber(raw[key], `${where} ${key}`, size ? 0 : -16384, 16384, size && !corners.includes(key));
    }
  }
  return leaf;
}

export function validateMimicSymbol(raw, where = "Symbol") {
  record(raw, ["id", "name", "view_box", "shapes"], where);
  if (!Array.isArray(raw.view_box) || raw.view_box.length !== 4) throw new Error(`${where} viewBox needs four coordinates.`);
  if (!Array.isArray(raw.shapes) || !raw.shapes.length || raw.shapes.length > 64) {
    throw new Error(`${where} needs 1 to 64 drawable shapes.`);
  }
  const symbol = {
    id: text(raw.id, 96, `${where} ID`), name: text(raw.name, 96, `${where} name`),
    view_box: Array.from(raw.view_box, (token, index) => symbolNumber(token, `${where} viewBox`, index < 2 ? -16384 : .001)),
    shapes: Array.from(raw.shapes, (shape, index) => symbolShape(shape, `${where} shape ${index + 1}`)),
  };
  if (encoder.encode(JSON.stringify(symbol)).length > symbolByteLimit) {
    throw new Error(`${where} must fit in 32 KiB of compact UTF-8 JSON.`);
  }
  return symbol;
}

export function mimicProperties(kind) {
  if (isMimicControl({ kind })) return [];
  const properties = ["color", "visible", "offset_x", "offset_y"];
  if (kind === "label" || Object.hasOwn(shapes, kind)) properties.splice(1, 0, "text");
  return properties;
}

export function mimicControlTarget(target, name = "Control target") {
  const kind = choice(target?.kind, ["project_variable", "parameter"], `${name} kind`);
  if (kind === "project_variable") {
    record(target, ["kind", "name"], name);
    return { kind, name: text(target.name, limit, name, false) };
  }
  record(target, ["kind", "path", "member"], name);
  if (!Array.isArray(target.path) || !target.path.length) throw new Error(`${name} needs an instance path.`);
  return { kind, path: Array.from(target.path, part => text(part, limit, name, false)),
    member: text(target.member, limit, name, false) };
}

export function validateMimicControl(control, name = "Mimic control") {
  record(control, ["card_id", "target", "off", "on"], name);
  const card_id = text(control.card_id, limit, `${name} card ID`);
  const target = mimicControlTarget(control.target, `${name} target`);
  function position(key) {
    const entry = control[key];
    record(entry, ["label", "value"], `${name} ${key} position`);
    decimal(entry.value, `${name} ${key} value`);
    return { label: text(entry.label, limit, `${name} ${key} label`), value: entry.value };
  }
  const off = position("off");
  const on = position("on");
  const trim = label => label.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  if (trim(off.label) === trim(on.label) || Number(off.value) === Number(on.value)) {
    throw new Error(`${name} needs different position labels and values.`);
  }
  return { card_id, target, off, on };
}

function boundValue(property, value, name) {
  if (property === "color") return color(value, name);
  if (property === "text") return text(value, 1024, name, false);
  if (property === "visible") {
    if (typeof value !== "boolean") throw new Error(`${name} must be true or false.`);
    return value;
  }
  return whole(value, -4096, 4096, name);
}

export function validateMimicBinding(binding, kind, where = "Presentation binding") {
  const property = choice(binding?.property, mimicProperties(kind), `${where} property`);
  const modes = property === "text" ? ["ranges", "number"] : property.startsWith("offset_") ? ["linear"] : ["ranges"];
  const mode = choice(binding.mode, modes, `${where} mode`);
  const fields = { ranges: ["bands"], number: ["precision"], linear: ["minimum", "maximum", "start", "end"] };
  record(binding, ["property", "mode", "default", ...fields[mode]], where, mode === "number" ? ["source", "unit"] : ["source"]);
  const rule = { property, mode, default: boundValue(property, binding.default, `${where} default`) };
  if (Object.hasOwn(binding, "source")) rule.source = source(binding.source, `${where} source`);
  if (mode === "number") {
    rule.precision = whole(binding.precision, 0, 9, `${where} precision`);
    if (Object.hasOwn(binding, "unit")) rule.unit = text(binding.unit, 48, `${where} unit`, false);
  } else if (mode === "linear") {
    const low = decimal(binding.minimum, `${where} minimum`);
    const high = decimal(binding.maximum, `${where} maximum`);
    if (!(low < high)) throw new Error(`${where} minimum must be below its maximum.`);
    rule.minimum = binding.minimum;
    rule.maximum = binding.maximum;
    rule.start = boundValue(property, binding.start, `${where} start offset`);
    rule.end = boundValue(property, binding.end, `${where} end offset`);
  } else {
    if (!Array.isArray(binding.bands) || binding.bands.length < 1 || binding.bands.length > 8) {
      throw new Error(`${where} needs 1 to 8 range bands.`);
    }
    let previous;
    rule.bands = Array.from(binding.bands, (band, index) => {
      const name = `${where}, band ${index + 1}`;
      record(band, ["value"], name, ["from", "to"]);
      const hasFrom = Object.hasOwn(band, "from");
      const hasTo = Object.hasOwn(band, "to");
      if (!hasFrom && !hasTo) throw new Error(`${name} needs a lower or upper endpoint.`);
      const from = hasFrom ? decimal(band.from, `${name} lower endpoint`) : -Infinity;
      const to = hasTo ? decimal(band.to, `${name} upper endpoint`) : Infinity;
      if (!(from < to) || (previous !== undefined && from < previous)) {
        throw new Error(`${name} must be ordered and must not overlap another band.`);
      }
      previous = to;
      return { ...(hasFrom ? { from: band.from } : {}), ...(hasTo ? { to: band.to } : {}),
        value: boundValue(property, band.value, `${name} value`) };
    });
  }
  return rule;
}

function itemBindings(item, where) {
  if (!Array.isArray(item.bindings) || item.bindings.length > 5) {
    throw new Error(`${where} supports an array of up to five presentation bindings.`);
  }
  const properties = new Set();
  return Array.from(item.bindings, (raw, index) => {
    const rule = validateMimicBinding(raw, item.kind, `${where} binding ${index + 1}`);
    if (properties.has(rule.property)) throw new Error(`${where} repeats the ${rule.property} binding.`);
    properties.add(rule.property);
    return rule;
  });
}

function source(value, name) {
  const kind = choice(value?.kind, ["output", "state"], `${name} kind`);
  const output = kind === "output";
  const field = output ? "port" : "member";
  record(value, ["kind", "path", field], name, output ? ["lane"] : []);
  if (!Array.isArray(value.path) || !value.path.length) throw new Error(`${name} needs an instance path.`);
  const normalized = { kind, path: Array.from(value.path, component => text(component, limit, name, false)),
    [field]: text(value[field], limit, name, false) };
  if (Object.hasOwn(value, "lane")) normalized.lane = whole(value.lane, 1, Number.MAX_SAFE_INTEGER, `${name} lane`);
  return normalized;
}

function diagnosticOutput(value, name) {
  if (value?.kind !== "output") throw new Error(`${name} must be an output selector.`);
  return source(value, name);
}

function pumpDiagnostics(diagnostics, where) {
  const name = `${where} diagnostics`;
  record(diagnostics, ["checks"], name, ["command"]);
  const output = (object, key, label) => Object.hasOwn(object, key)
    ? { [key]: diagnosticOutput(object[key], label) } : {};
  if (!Array.isArray(diagnostics.checks) || diagnostics.checks.length < 1 || diagnostics.checks.length > pumpCheckLimit) {
    throw new Error(`${name} needs 1 to ${pumpCheckLimit} checks.`);
  }
  const checks = Array.from(diagnostics.checks, (row, index) => {
    const label = `${name} check ${index + 1}`;
    record(row, ["label", "pass_value"], label, ["block_text", "source", "when", "context"]);
    const check = { label: text(row.label, 96, `${label} label`),
      pass_value: whole(row.pass_value, 0, 1, `${label} pass value`), ...output(row, "source", `${label} source`) };
    if (Object.hasOwn(row, "block_text")) check.block_text = text(row.block_text, 160, `${label} block text`);
    if (Object.hasOwn(row, "when")) {
      const { when } = row;
      record(when, ["value"], `${label} prerequisite`, ["source"]);
      check.when = { value: whole(when.value, 0, 1, `${label} prerequisite value`), ...output(when, "source", `${label} prerequisite source`) };
    }
    if (Object.hasOwn(row, "context")) {
      const { context } = row;
      record(context, ["label"], `${label} context`, ["source", "unit"]);
      check.context = { label: text(context.label, 96, `${label} context label`), ...output(context, "source", `${label} context source`) };
      if (Object.hasOwn(context, "unit")) check.context.unit = text(context.unit, 48, `${label} context unit`, false);
    }
    return check;
  });
  return { ...output(diagnostics, "command", `${name} command`), checks };
}

function equipmentDetails(details, where) {
  if (!Array.isArray(details) || details.length > equipmentDetailLimit) {
    throw new Error(`${where} supports up to ${equipmentDetailLimit} supplemental readings.`);
  }
  return Array.from(details, (row, index) => {
    const name = `${where} reading ${index + 1}`;
    record(row, ["label"], name, ["source", "unit"]);
    const result = { label: text(row.label, 96, `${name} label`) };
    if (Object.hasOwn(row, "source")) result.source = source(row.source, `${name} source`);
    if (Object.hasOwn(row, "unit")) result.unit = text(row.unit, 48, `${name} unit`, false);
    return result;
  });
}

function pumpRotation(rotation, where) {
  const name = `${where} rotation`;
  const mode = choice(rotation?.mode, ["running", "shaft_turns"], `${name} mode`);
  if (mode === "running") {
    record(rotation, ["mode"], name);
    return { mode };
  }
  record(rotation, ["mode", "rated_rpm"], name, ["source"]);
  const rpm = decimal(rotation.rated_rpm, `${name} rated RPM`);
  if (rpm < 0.01 || rpm > 1000000) throw new Error(`${name} rated RPM must be between 0.01 and 1,000,000.`);
  return { mode, rated_rpm: rotation.rated_rpm,
    ...(Object.hasOwn(rotation, "source") ? { source: source(rotation.source, `${name} source`) } : {}) };
}

function valveTravel(travel, where) {
  const name = `${where} travel`;
  record(travel, ["minimum", "maximum", "track"], name, ["source"]);
  const minimum = decimal(travel.minimum, `${name} minimum`);
  const maximum = decimal(travel.maximum, `${name} maximum`);
  if (!(minimum < maximum)) throw new Error(`${name} minimum must be below its maximum.`);
  record(travel.track, ["x", "closed_y", "open_y"], `${name} track`);
  const track = Object.fromEntries(["x", "closed_y", "open_y"].map(key =>
    [key, whole(travel.track[key], 5, 95, `${name} track ${key}`)]));
  if (track.closed_y === track.open_y) throw new Error(`${name} needs different open and closed endpoints.`);
  return { minimum: travel.minimum, maximum: travel.maximum, track,
    ...(Object.hasOwn(travel, "source") ? { source: source(travel.source, `${name} source`) } : {}) };
}

function processItem(item, shape, where) {
  const { kind, width, height } = shape;
  const fields = shapes[kind];
  const required = kind === "lamp" && item.mode === "threshold" ? [...fields, "threshold"] : fields;
  record(item, [...geometry, ...required], where, ["source", "unit", "bindings",
    ...(supportsEquipmentDetails(kind) ? ["details"] : []), ...(kind === "pump" ? ["rotation", "diagnostics"] : [])]);
  if (Object.hasOwn(item, "source")) shape.source = source(item.source, `${where} source`);
  if (Object.hasOwn(item, "unit")) shape.unit = text(item.unit, 48, `${where} unit`, false);
  if (fields.includes("minimum")) {
    const minimum = decimal(item.minimum, `${where} minimum`);
    const maximum = decimal(item.maximum, `${where} maximum`);
    if (!(minimum < maximum)) throw new Error(`${where} minimum must be below its maximum.`);
    shape.minimum = item.minimum;
    shape.maximum = item.maximum;
  }
  if (kind === "lamp") shape.mode = choice(item.mode, ["boolean", "threshold"], `${where} mode`);
  if (required.includes("threshold")) {
    decimal(item.threshold, `${where} threshold`);
    shape.threshold = item.threshold;
  }
  if (kind === "pipe") {
    if (!Array.isArray(item.points) || item.points.length < 2 || item.points.length > 64) {
      throw new Error(`${where} needs 2 to 64 waypoints.`);
    }
    shape.points = Array.from(item.points, (point, index) => {
      const name = `${where} waypoint ${index + 1}`;
      record(point, ["x", "y"], name);
      return { x: whole(point.x, 0, width, `${name} X`), y: whole(point.y, 0, height, `${name} Y`) };
    });
    if (shape.points.some((point, index) => index > 0
          && point.x === shape.points[index - 1].x && point.y === shape.points[index - 1].y)) {
      throw new Error(`${where} has consecutive waypoints at the same position.`);
    }
  }
  return shape;
}

function whole(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value === 0 ? 0 : value;
}

function color(value, name) {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/u.test(value) || value.length !== 7) {
    throw new Error(`${name} must be a six-digit hex color.`);
  }
  return value;
}

function text(value, bytes, name, nonblank = true) {
  if (typeof value !== "string" || /[\uD800-\uDFFF]/u.test(value) ||
      (nonblank && !/[^\p{White_Space}]/u.test(value)) || encoder.encode(value).length > bytes) {
    throw new Error(`${name} must be ${nonblank ? "nonblank " : ""}Unicode text of at most ${bytes} UTF-8 bytes.`);
  }
  return value;
}

function choice(value, choices, name) {
  if (!choices.includes(value)) throw new Error(`${name} must be ${choices.join(", ")}.`);
  return value;
}

export function validateMimic(scene) {
  record(scene, ["version", "artboard", "items"], "Mimic", ["symbols"]);
  whole(scene.version, 1, 1, "Mimic version");
  record(scene.artboard, ["width", "height", "background"], "artboard");
  const artboard = {
    width: whole(scene.artboard.width, 320, 4096, "Artboard width"),
    height: whole(scene.artboard.height, 240, 4096, "Artboard height"),
    background: color(scene.artboard.background, "Background"),
  };
  if (!Array.isArray(scene.items) || scene.items.length > 256) {
    throw new Error("Mimic must have an array of at most 256 items.");
  }
  const library = new Map();
  if (Object.hasOwn(scene, "symbols")) {
    if (!Array.isArray(scene.symbols) || scene.symbols.length > 32) throw new Error("Mimic supports up to 32 symbols.");
    for (const [index, raw] of scene.symbols.entries()) {
      const symbol = validateMimicSymbol(raw, `Symbol ${index + 1}`);
      if (library.has(symbol.id)) throw new Error(`Duplicate Mimic symbol ID ${JSON.stringify(symbol.id)}.`);
      const entries = symbol.shapes.reduce((total, leaf) => total + (leaf.commands?.length ?? leaf.points?.length ?? 0), 0);
      library.set(symbol.id, { symbol, entries });
    }
  }
  const seen = new Set();
  let leaves = 0;
  let entries = 0;
  const items = Array.from(scene.items, (item, index) => {
    const where = `Item ${index + 1}`;
    const kind = choice(item?.kind, ["label", "rectangle", "separator", "button", "switch", "symbol", ...Object.keys(shapes)], `${where} kind`);
    const process = Object.hasOwn(shapes, kind);
    const command = isMimicControl(item);
    if (command) record(item, kind === "button" ? [...geometry, "position"] : geometry, where, ["control"]);
    else if (!process) {
      const fields = kind === "label" ? ["text", "color", "font_size", "alignment", "weight"]
        : kind === "symbol" ? ["symbol_id", "tint"] : ["fill"];
      record(item, [...geometry, ...fields], where, kind === "symbol" ? ["bindings", "details", "travel"] : ["bindings"]);
    }
    const id = text(item.id, 96, `${where} ID`);
    if (seen.has(id)) throw new Error(`Duplicate Mimic item ID ${JSON.stringify(id)}.`);
    seen.add(id);
    const x = whole(item.x, 0, artboard.width - 1, `${where} X`);
    const y = whole(item.y, 0, artboard.height - 1, `${where} Y`);
    const shape = {
      id, name: text(item.name, 96, `${where} name`), kind, x, y,
      width: whole(item.width, 1, artboard.width - x, `${where} width`),
      height: whole(item.height, 1, artboard.height - y, `${where} height`),
    };
    if (command) {
      if (kind === "button") shape.position = choice(item.position, ["off", "on"], `${where} position`);
      if (Object.hasOwn(item, "control")) shape.control = validateMimicControl(item.control, `${where} control`);
      return shape;
    }
    if (kind === "symbol") {
      shape.symbol_id = text(item.symbol_id, 96, `${where} symbol ID`);
      shape.tint = color(item.tint, `${where} tint`);
      const drawing = library.get(shape.symbol_id);
      if (!drawing) throw new Error(`${where} references a missing Mimic symbol.`);
      leaves += drawing.symbol.shapes.length;
      entries += drawing.entries;
      if (leaves > 4096 || entries > 16384) throw new Error("Mimic placements exceed 4,096 symbol shapes or 16,384 path commands and points.");
    }
    const normalized = process ? processItem(item, shape, where) : kind === "label" ? {
      ...shape,
      text: text(item.text, 1024, `${where} label`, false),
      color: color(item.color, `${where} color`),
      font_size: whole(item.font_size, 10, 96, `${where} font size`),
      alignment: choice(item.alignment, ["left", "center", "right"], `${where} alignment`),
      weight: choice(item.weight, ["normal", "semibold"], `${where} weight`),
    } : kind === "symbol" ? shape : { ...shape, fill: color(item.fill, `${where} fill`) };
    if (Object.hasOwn(item, "bindings")) {
      const bindings = itemBindings(item, where);
      if (bindings.length) normalized.bindings = bindings;
    }
    if (Object.hasOwn(item, "details")) {
      const details = equipmentDetails(item.details, where);
      if (details.length) normalized.details = details;
    }
    if (Object.hasOwn(item, "rotation")) normalized.rotation = pumpRotation(item.rotation, where);
    if (Object.hasOwn(item, "travel")) normalized.travel = valveTravel(item.travel, where);
    if (Object.hasOwn(item, "diagnostics")) normalized.diagnostics = pumpDiagnostics(item.diagnostics, where);
    return normalized;
  });
  const normalized = { version: 1, artboard, items };
  if (library.size) normalized.symbols = Array.from(library.values(), ({ symbol }) => symbol);
  if (encoder.encode(JSON.stringify(normalized)).length > limit) {
    throw new Error("Mimic must fit in 256 KiB of compact UTF-8 JSON.");
  }
  return normalized;
}
