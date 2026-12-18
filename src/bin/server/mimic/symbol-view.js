import { symbolGeometry } from "./model.js";
import { formatMimicNumber } from "./equipment.js";
import { motionQuality, travelPosition, travelTrack } from "./motion.js";

const namespace = "http://www.w3.org/2000/svg";
const travelPaints = new WeakMap();

// The model validator supplies the shape kinds and operands. Attribute names come from this renderer.
export function drawMimicSymbol(symbol) {
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", symbol.view_box.join(" "));
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("mimic-symbol-drawing");
  for (const drawing of symbol.shapes) {
    const shape = document.createElementNS(namespace, drawing.kind);
    if (drawing.kind === "path") {
      shape.setAttribute("d", drawing.commands.map(command => command.join(" ")).join(" "));
    } else if (drawing.points) {
      shape.setAttribute("points", drawing.points.map(point => point.join(",")).join(" "));
    } else {
      const fields = drawing.kind === "rect" ? [...symbolGeometry.rect, "rx", "ry"] : symbolGeometry[drawing.kind];
      for (const field of fields) {
        if (Object.hasOwn(drawing, field)) shape.setAttribute(field, drawing[field]);
      }
    }
    shape.setAttribute("fill", drawing.fill);
    shape.setAttribute("stroke", drawing.stroke);
    shape.setAttribute("stroke-width", drawing.stroke_width);
    shape.setAttribute("fill-rule", drawing.fill_rule);
    svg.append(shape);
  }
  return svg;
}

function travelOverlay(drawing) {
  const overlay = document.createElementNS(namespace, "g");
  overlay.classList.add("mimic-travel");
  const guide = document.createElementNS(namespace, "line");
  guide.classList.add("mimic-travel-guide");
  const marker = document.createElementNS(namespace, "circle");
  marker.classList.add("mimic-travel-marker");
  overlay.append(guide, marker);
  drawing.append(overlay);
  return overlay;
}

export function showSymbolTravel(node, travel, reading) {
  const previous = travelPaints.get(node);
  if (!travel && !previous) return;
  const drawing = node.querySelector(".mimic-symbol-drawing");
  if (!drawing) return;
  let overlay = drawing.querySelector(".mimic-travel");
  if (!travel) {
    overlay?.remove();
    node.removeAttribute("title");
    node.removeAttribute("aria-description");
    delete node.dataset.travelFraction;
    delete node.dataset.motionStatus;
    travelPaints.delete(node);
    return;
  }
  if (previous?.drawing === drawing && previous.travel === travel && previous.status === reading?.status
      && Object.is(previous.value, reading?.value)) return;
  travelPaints.set(node, { drawing, travel, status: reading?.status, value: reading?.value });
  overlay ??= travelOverlay(drawing);
  const { fraction, status, value, cue } = travelPosition(travel, reading);
  const { x, y, closed, open, size } = travelTrack(drawing.viewBox.baseVal, travel.track, fraction);
  const [guide, marker] = overlay.children;
  guide.setAttribute("x1", x);
  guide.setAttribute("x2", x);
  guide.setAttribute("y1", closed);
  guide.setAttribute("y2", open);
  guide.setAttribute("stroke-width", size * 0.038);
  marker.setAttribute("cx", x);
  marker.setAttribute("r", size * 0.055);
  marker.setAttribute("stroke-width", size * 0.027);
  marker.toggleAttribute("hidden", fraction === null);
  overlay.toggleAttribute("data-position-known", fraction !== null);
  node.dataset.motionStatus = status;
  if (fraction === null) {
    marker.removeAttribute("cy");
    delete node.dataset.travelFraction;
  } else {
    marker.setAttribute("cy", y);
    node.dataset.travelFraction = String(fraction);
  }
  const description = fraction === null ? `Opening · ${motionQuality(status)}` : `Opening ${formatMimicNumber(value)} · ${cue}`;
  node.title = description;
  node.setAttribute("aria-description", description);
}
