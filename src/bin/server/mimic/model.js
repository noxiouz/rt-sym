const encoder = new TextEncoder();
const limit = 256 * 1024;
const geometry = ["id", "name", "kind", "x", "y", "width", "height"];

function record(value, keys, name) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error(`Invalid ${name} fields.`);
  }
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
    const kind = choice(item?.kind, ["label", "rectangle", "separator"], `${where} kind`);
    record(item, [...geometry, ...(kind === "label" ? ["text", "color", "font_size", "alignment", "weight"] : ["fill"])], where);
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
