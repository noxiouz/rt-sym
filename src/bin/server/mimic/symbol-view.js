import { symbolGeometry } from "./model.js";

const namespace = "http://www.w3.org/2000/svg";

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
