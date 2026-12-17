import { controlTarget, exactControlNumber, instrument, panelCards, switchPositions } from "../panel/model.js";
import { mimicControlTarget, validateMimicControl } from "./model.js";

export function sameControlTarget(left, right) {
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.kind === "project_variable") return left.name === right.name;
  return left.member === right.member && left.path.length === right.path.length
    && left.path.every((part, index) => part === right.path[index]);
}

export function mirrorSwitch(card) {
  if (!instrument(card) || card.kind !== "switch"
      || switchPositions.some(key => Object.is(card[key].value, -0))) return null;
  try {
    const position = key => ({ label: card[key].label, value: exactControlNumber(card[key].value) });
    return validateMimicControl({
      card_id: card.id, target: mimicControlTarget(card.target), off: position("off"), on: position("on"),
    });
  } catch {
    return null;
  }
}

export function mimicCapabilities(document) {
  const counts = new Map();
  const cards = panelCards(document);
  for (const card of cards) counts.set(card?.id, (counts.get(card?.id) ?? 0) + 1);
  const capabilities = new Map();
  for (const card of cards) {
    if (counts.get(card?.id) !== 1 || card?.kind !== "switch") continue;
    const mirror = mirrorSwitch(card);
    if (mirror && controlTarget(document, mirror.target)) capabilities.set(card.id, { card, mirror });
  }
  return capabilities;
}

export function resolveMimicControl(item, capabilities) {
  const proof = item?.control;
  const next = proof && capabilities.get(proof.card_id);
  if (!next || !sameControlTarget(proof.target, next.mirror.target)) return null;
  return switchPositions.every(key => proof[key].label === next.card[key].label
    && Object.is(Number(proof[key].value), next.card[key].value)) ? next : null;
}

export function detachedMimicControls(document) {
  const scene = document.mimic;
  if (!scene?.items.some(item => item.control)) return scene;
  const capabilities = mimicCapabilities(document);
  let changed = false;
  const items = scene.items.map(item => {
    if (!item.control || resolveMimicControl(item, capabilities)) return item;
    const next = { ...item };
    delete next.control;
    changed = true;
    return next;
  });
  return changed ? { ...scene, items } : scene;
}
