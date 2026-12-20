import { layoutMargin, rectanglesOverlap, validPosition } from "./model.js";

const zoomSteps = [.25, .33, .5, .67, .75, 1, 1.25, 1.5, 1.75, 2];
export const fitMargin = { x: 36, y: layoutMargin.y };

export function stepZoom(scale, direction) {
  if (direction > 0) return zoomSteps.find((step) => step > scale) ?? zoomSteps.at(-1);
  return zoomSteps.findLast((step) => step < scale) ?? zoomSteps[0];
}

// A resize can clamp the native scroll position before ResizeObserver runs.
// Only a changed position at the fitted size indicates manual navigation.
export function fitChange(fitted, viewport) {
  if (!fitted || !viewport.clientWidth || !viewport.clientHeight) return null;
  if (fitted.width !== viewport.clientWidth || fitted.height !== viewport.clientHeight) return "resize";
  if (fitted.left !== viewport.scrollLeft || fitted.top !== viewport.scrollTop) return "scroll";
  return null;
}

// The router can use the outer edge of the surface. While fitted, the
// padding before the origin already fills part of the available width.
export function fitRoutingWidth(width, cards, scale, fittedPadding = 0) {
  if (!fittedPadding) return width;
  let right = width - fittedPadding / scale;
  for (const card of cards) right = Math.max(right, card.right + fitMargin.x);
  return Math.min(width, right);
}

export function fitZoom(bounds, width, height, margin = { x: 0, y: 0 }, overlays = []) {
  if (!bounds) return 1;
  const scale = Math.min(1, width / (bounds.right - bounds.left + 2 * margin.x),
    height / (bounds.bottom - bounds.top + 2 * margin.y));
  const center = boundsCenter(bounds);
  const cards = bounds.cards ?? [bounds];
  // Test the actual cards at each available percentage. Blank corners of
  // the graph can sit under the tools without reducing the whole diagram.
  for (let percent = Math.floor(scale * 100); percent > zoomSteps[0] * 100; percent--) {
    const zoom = percent / 100;
    const offset = centeredScroll(center, zoom, width, height);
    const covered = overlays.some(({ left, top, right, bottom }) => {
      const area = {
        left: (left + offset.left) / zoom, top: (top + offset.top) / zoom,
        right: (right + offset.left) / zoom, bottom: (bottom + offset.top) / zoom,
      };
      return cards.some(card => rectanglesOverlap(card, area));
    });
    if (!covered) return zoom;
  }
  return zoomSteps[0];
}

export function centeredScroll({ x, y }, scale, width, height) {
  return { left: x * scale - width / 2, top: y * scale - height / 2 };
}

export function focusPadding({ left, top }, width, height, contentWidth, contentHeight, previous) {
  return {
    left: Math.ceil(Math.max(previous?.left ?? 0, -left)),
    top: Math.ceil(Math.max(previous?.top ?? 0, -top)),
    right: Math.ceil(Math.max(previous?.right ?? 0, left + width - contentWidth)),
    bottom: Math.ceil(Math.max(previous?.bottom ?? 0, top + height - contentHeight)),
  };
}

export function boundsCenter({ left, top, right, bottom }) {
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

// Fit and Focus can expose space before the saved layout origin. Move the
// origin only when placing there, and only if every position can still be saved.
export function planPlacement({ x, y }, layout) {
  const shift = { x: Math.max(0, -x), y: Math.max(0, -y) };
  const position = { x: x + shift.x, y: y + shift.y };
  if (!validPosition(position)) return null;
  if (!shift.x && !shift.y) return { position, layout };
  const shifted = new Map();
  for (const [id, point] of layout) {
    const next = { x: point.x + shift.x, y: point.y + shift.y };
    if (!validPosition(next)) return null;
    shifted.set(id, next);
  }
  return { position, layout: shifted, shift };
}

export function diagramPoint({ x, y }, { left, top, width, height }, scale, clip = false) {
  const dx = x - left;
  const dy = y - top;
  return {
    x: (clip ? Math.min(width, Math.max(0, dx)) : dx) / scale.x,
    y: (clip ? Math.min(height, Math.max(0, dy)) : dy) / scale.y,
  };
}

export function panScroll(start, { x, y }, scale) {
  return { left: start.left - (x - start.x) / scale.x, top: start.top - (y - start.y) / scale.y };
}
