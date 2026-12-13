const zoomSteps = [.25, .33, .5, .67, .75, 1, 1.25, 1.5, 1.75, 2];

export function stepZoom(scale, direction) {
  if (direction > 0) return zoomSteps.find((step) => step > scale) ?? zoomSteps.at(-1);
  return zoomSteps.findLast((step) => step < scale) ?? zoomSteps[0];
}

export function fitZoom(bounds, width, height) {
  if (!bounds) return 1;
  const scale = Math.min(width / (bounds.right - bounds.left), height / (bounds.bottom - bounds.top));
  return Math.max(zoomSteps[0], Math.min(1, Math.floor(scale * 100) / 100));
}

export function centeredScroll({ x, y }, scale, width, height) {
  return { left: x * scale - width / 2, top: y * scale - height / 2 };
}

export function focusPadding({ left, top }, width, height, contentWidth, contentHeight) {
  return {
    left: Math.ceil(Math.max(0, -left)),
    top: Math.ceil(Math.max(0, -top)),
    right: Math.ceil(Math.max(0, left + width - contentWidth)),
    bottom: Math.ceil(Math.max(0, top + height - contentHeight)),
  };
}

export function boundsCenter({ left, top, right, bottom }) {
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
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
