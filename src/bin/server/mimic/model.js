const encoder = new TextEncoder();
const limit = 256 * 1024;
const geometry = ["id", "name", "kind", "x", "y", "width", "height"];
const shapes = {
  tank: ["minimum", "maximum"], pump: ["threshold"], valve: ["minimum", "maximum"],
  pipe: ["points"], reading: [], gauge: ["minimum", "maximum"], lamp: ["mode"],
};

function record(value, keys, name, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !keys.every(key => Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key))) {
    throw new Error(`Invalid ${name} fields.`);
  }
}

function decimal(value, name) {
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

function processItem(item, shape, where) {
  const { kind, width, height } = shape;
  const fields = shapes[kind];
  const required = kind === "lamp" && item.mode === "threshold" ? [...fields, "threshold"] : fields;
  record(item, [...geometry, ...required], where, ["source", "unit"]);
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
  record(scene, ["version", "artboard", "items"], "Mimic");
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
  const seen = new Set();
  const items = Array.from(scene.items, (item, index) => {
    const where = `Item ${index + 1}`;
    const kind = choice(item?.kind, ["label", "rectangle", "separator", ...Object.keys(shapes)], `${where} kind`);
    const process = Object.hasOwn(shapes, kind);
    if (!process) record(item, [...geometry, ...(kind === "label" ? ["text", "color", "font_size", "alignment", "weight"] : ["fill"])], where);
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
    if (process) return processItem(item, shape, where);
    return kind === "label" ? {
      ...shape,
      text: text(item.text, 1024, `${where} label`, false),
      color: color(item.color, `${where} color`),
      font_size: whole(item.font_size, 10, 96, `${where} font size`),
      alignment: choice(item.alignment, ["left", "center", "right"], `${where} alignment`),
      weight: choice(item.weight, ["normal", "semibold"], `${where} weight`),
    } : { ...shape, fill: color(item.fill, `${where} fill`) };
  });
  const normalized = { version: 1, artboard, items };
  if (encoder.encode(JSON.stringify(normalized)).length > limit) {
    throw new Error("Mimic must fit in 256 KiB of compact UTF-8 JSON.");
  }
  return normalized;
}
