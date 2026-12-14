// Route a source and its destinations in diagram CSS coordinates.
const clearance = 8;
const gutter = 4;
const halfGap = 3;
const bendCost = 15;
const scopeCrossingCost = 160;
const maxObstacles = 16;
const maxSearchSteps = 4500;

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function line(a, b) {
  const vertical = a.x === b.x;
  const start = vertical ? a.y : a.x;
  const end = vertical ? b.y : b.x;
  return { vertical, at: vertical ? a.x : a.y, lo: Math.min(start, end), hi: Math.max(start, end) };
}

function point(segment, along) {
  return segment.vertical ? { x: segment.at, y: along } : { x: along, y: segment.at };
}

function lines(points) {
  const segments = [];
  for (let i = 1; i < points.length; i += 1) {
    const segment = line(points[i - 1], points[i]);
    if (segment.lo !== segment.hi) segments.push(segment);
  }
  return segments;
}

function inside(segment, card, margin = 0) {
  const crossMin = segment.vertical ? card.left : card.top;
  const crossMax = segment.vertical ? card.right : card.bottom;
  if (segment.at <= crossMin - margin || segment.at >= crossMax + margin) return 0;
  const min = segment.vertical ? card.top : card.left;
  const max = segment.vertical ? card.bottom : card.right;
  return overlap(segment.lo, segment.hi, min - margin, max + margin);
}

function merge(segments) {
  const ordered = [...segments].sort((a, b) => a.vertical - b.vertical || a.at - b.at || a.lo - b.lo || a.hi - b.hi);
  const result = [];
  for (const segment of ordered) {
    const last = result.at(-1);
    if (last?.vertical === segment.vertical && last.at === segment.at && last.hi >= segment.lo) {
      last.hi = Math.max(last.hi, segment.hi);
    } else {
      result.push({ ...segment });
    }
  }
  return result;
}

function crossing(horizontal, vertical) {
  return vertical.at >= horizontal.lo && vertical.at <= horizontal.hi
    && horizontal.at >= vertical.lo && horizontal.at <= vertical.hi;
}

function blocksApproach(segment, lead) {
  if (segment.vertical === lead.vertical) {
    return segment.at === lead.at && overlap(segment.lo, segment.hi, lead.lo, lead.hi) > 0;
  }
  return lead.lo < segment.at && segment.at < lead.hi && segment.lo <= lead.at && lead.at <= segment.hi;
}

function firstTrack(segments, at) {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].at < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function meetsArrow(segment, arrows, source) {
  for (const vertical of [false, true]) {
    const parallel = vertical === segment.vertical;
    const min = (parallel ? segment.at : segment.lo) - 5;
    const max = (parallel ? segment.at : segment.hi) + 5;
    const tracks = arrows[Number(vertical)];
    for (let i = firstTrack(tracks, min); i < tracks.length && tracks[i].at <= max; i += 1) {
      const arrow = tracks[i];
      if (arrow.source === source) continue;
      if (parallel ? overlap(segment.lo, segment.hi, arrow.lo, arrow.hi) > 0
        : arrow.lo <= segment.at && segment.at <= arrow.hi) return true;
    }
  }
  return false;
}

function crowding(segment, tracks) {
  let cost = 0;
  const axis = Number(segment.vertical);
  const parallel = tracks[axis];
  for (let i = firstTrack(parallel, segment.at - clearance); i < parallel.length && parallel[i].at < segment.at + clearance; i += 1) {
    const other = parallel[i];
    const separation = Math.abs(segment.at - other.at);
    if (separation >= clearance) continue;
    const shared = overlap(segment.lo, segment.hi, other.lo, other.hi);
    const gap = Math.max(segment.lo, other.lo) - Math.min(segment.hi, other.hi);
    const alignedEnds = shared === 0 && gap < clearance
      ? Math.min(segment.hi - segment.lo, clearance - gap) : 0;
    cost += (separation < 2 ? 12 : 4) * shared + (separation < 2 ? 8 : 2) * alignedEnds;
    // Even a short shared stroke can look like a junction between two bends.
    if (separation < 5 && shared > 0) cost += 30;
  }
  const perpendicular = tracks[1 - axis];
  // Half-open intervals count a crossing once across adjacent grid edges.
  for (let i = firstTrack(perpendicular, segment.lo); i < perpendicular.length && perpendicular[i].at < segment.hi; i += 1) {
    const other = perpendicular[i];
    if (other.lo <= segment.at && segment.at <= other.hi) {
      const nearEnd = Math.min(segment.at - other.lo, other.hi - segment.at) < 6;
      cost += nearEnd ? 34 : 9;
    }
  }
  return cost;
}

const normals = new Map([
  ["left", { x: -1, y: 0 }], ["right", { x: 1, y: 0 }],
  ["top", { x: 0, y: -1 }], ["bottom", { x: 0, y: 1 }],
]);

function terminal(port, output, cards, bounds) {
  const edge = port.edge ?? (output ? "right" : "left");
  const normal = normals.get(edge);
  const vertical = normal.x === 0;
  const axis = vertical ? "y" : "x";
  const near = vertical ? "top" : "left";
  const far = vertical ? "bottom" : "right";
  const across = vertical ? "x" : "y";
  const direction = normal[axis];
  const tip = { x: port.x, y: port.y, [axis]: port.card[edge] };
  let room = (bounds[direction > 0 ? far : near] - tip[axis]) * direction;
  for (const card of cards) {
    if (card === port.card || tip[across] <= card[vertical ? "left" : "top"]
        || tip[across] >= card[vertical ? "right" : "bottom"]) continue;
    const gap = (card[direction > 0 ? near : far] - tip[axis]) * direction;
    if (gap > 0) room = Math.min(room, gap);
  }
  const lead = Math.min(6, Math.max(0, room / 2));
  return { tip, approach: offset(tip, normal, lead), normal, lead };
}

function offset(point, normal, length) {
  return { x: point.x + normal.x * length, y: point.y + normal.y * length };
}

export function arrowPoints({ tip, normal, lead }, vector = false) {
  const base = offset(tip, normal, Math.max(1, lead));
  const side = normal.x ? { x: 0, y: 1 } : { x: 1, y: 0 };
  const half = vector ? 4 : 3.25;
  return [tip, offset(base, side, -half), offset(base, side, half)];
}

function directRoute(from, to, source, target, cards, blocksArrow) {
  const dx = target.tip.x - source.tip.x;
  const dy = target.tip.y - source.tip.y;
  const { x, y } = source.normal;
  if (target.normal.x !== -x || target.normal.y !== -y
      || (x ? dy !== 0 || dx * x <= 0 : dx !== 0 || dy * y <= 0)) return false;
  const segment = line(source.tip, target.tip);
  return !blocksArrow(segment)
    && !cards.some((card) => card !== from.card && card !== to.card && inside(segment, card));
}

function nearby(cards, start, target) {
  if (cards.length <= maxObstacles) return cards;
  const gap = (axis) => (card) => axis === "x"
    ? Math.max(0, Math.min(start.x, target.x) - card.right, card.left - Math.max(start.x, target.x))
    : Math.max(0, Math.min(start.y, target.y) - card.bottom, card.top - Math.max(start.y, target.y));
  const xGap = gap("x");
  const yGap = gap("y");
  return cards.map((card) => [card, xGap(card) + yGap(card)])
    .sort((a, b) => a[1] - b[1]).slice(0, maxObstacles).map(([card]) => card);
}

function nearestOn(segment, from) {
  return point(segment, clamp(segment.vertical ? from.y : from.x, segment.lo, segment.hi));
}

function tracks(start, target, tree, bodies, bounds) {
  const { left, right, top, bottom } = bounds;
  const xs = new Set([left + gutter, right - gutter, start.x, target.x]);
  const ys = new Set([top + gutter, bottom - gutter, start.y, target.y]);
  for (const card of bodies) {
    for (const padding of [4, 12, 20]) {
      xs.add(clamp(card.left - padding, left + gutter, right - gutter));
      xs.add(clamp(card.right + padding, left + gutter, right - gutter));
      ys.add(clamp(card.top - padding, top + gutter, bottom - gutter));
      ys.add(clamp(card.bottom + padding, top + gutter, bottom - gutter));
    }
  }
  for (const segment of tree) {
    const along = segment.vertical ? ys : xs;
    along.add(segment.lo);
    along.add(segment.hi);
    (segment.vertical ? xs : ys).add(segment.at);
  }
  return [[...xs].sort((a, b) => a - b), [...ys].sort((a, b) => a - b)];
}

class Queue {
  items = [];

  add(entry) {
    const items = this.items;
    let pos = items.length;
    items.push(entry);
    while (pos && items[(pos - 1) >> 1].score > entry.score) {
      const parent = (pos - 1) >> 1;
      items[pos] = items[parent];
      pos = parent;
    }
    items[pos] = entry;
  }

  next() {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (!items.length) return first;
    let pos = 0;
    while (2 * pos + 1 < items.length) {
      let child = 2 * pos + 1;
      if (items[child + 1]?.score < items[child].score) child += 1;
      if (items[child].score >= last.score) break;
      items[pos] = items[child];
      pos = child;
    }
    items[pos] = last;
    return first;
  }
}

// Search neighboring geometry tracks, charging bends in addition to length.
// Coordinates stay sparse even when a saved canvas spans a million pixels.
function search(start, target, tree, blocksLead, bodies, others, bounds, budget, keepClear, axisStart) {
  const [xs, ys] = tracks(start, target, tree, bodies, bounds);
  const columns = xs.length;
  const rows = ys.length;
  const count = columns * rows;
  if (count > 20000) return null;
  const occupiedTracks = [[], []];
  for (const line of others) occupiedTracks[Number(line.vertical)].push(line);
  for (const axis of occupiedTracks) axis.sort((a, b) => a.at - b.at);
  const cost = new Float64Array(count * 2).fill(Infinity);
  const previous = new Int32Array(count * 2).fill(-1);
  const edges = new Float64Array(count * 2).fill(-1);
  const goals = new Uint8Array(count);
  goals[ys.indexOf(target.y) * columns + xs.indexOf(target.x)] = 1;
  for (const segment of tree) {
    if (segment.vertical) {
      const col = xs.indexOf(segment.at);
      ys.forEach((y, row) => { if (y >= segment.lo && y <= segment.hi) goals[row * columns + col] = 1; });
    } else {
      const row = ys.indexOf(segment.at);
      xs.forEach((x, col) => { if (x >= segment.lo && x <= segment.hi) goals[row * columns + col] = 1; });
    }
  }
  const queue = new Queue();
  const startState = (ys.indexOf(start.y) * columns + xs.indexOf(start.x)) * 2 + axisStart;
  cost[startState] = 0;
  queue.add({ state: startState, cost: 0, score: 0 });
  let steps = Math.min(budget.remaining, maxSearchSteps);
  while (queue.items.length && steps > 0) {
    const entry = queue.next();
    if (entry.cost !== cost[entry.state]) continue;
    steps -= 1;
    budget.remaining -= 1;
    const node = entry.state >> 1;
    const row = Math.floor(node / columns);
    const col = node % columns;
    const here = { x: xs[col], y: ys[row] };
    if (goals[node]) {
      const result = [];
      for (let state = entry.state; state >= 0; state = previous[state]) {
        const point = state >> 1;
        result.push({ x: xs[point % columns], y: ys[Math.floor(point / columns)] });
      }
      return result.reverse();
    }
    const visit = (x, y, axis) => {
      if (x < 0 || y < 0 || x >= columns || y >= rows) return;
      const nextNode = y * columns + x;
      const next = { x: xs[x], y: ys[y] };
      const edge = Math.min(node, nextNode) * 2 + axis;
      let edgeCost = edges[edge];
      if (edgeCost < 0) {
        const segment = line(here, next);
        const scopeCrossing = keepClear.some((track) => track.vertical !== segment.vertical
          && track.lo < segment.at && segment.at < track.hi && segment.lo <= track.at && track.at < segment.hi);
        edgeCost = bodies.some((card) => inside(segment, card, 2)) || blocksLead(segment)
          ? Infinity : segment.hi - segment.lo + crowding(segment, occupiedTracks)
            + (scopeCrossing ? scopeCrossingCost : 0);
        edges[edge] = edgeCost;
      }
      const state = nextNode * 2 + axis;
      const nextCost = entry.cost + edgeCost + (axis === (entry.state & 1) ? 0 : bendCost);
      if (nextCost >= cost[state]) return;
      cost[state] = nextCost;
      previous[state] = entry.state;
      let lowerBound = distance(next, target);
      for (const segment of tree) lowerBound = Math.min(lowerBound, distance(next, nearestOn(segment, next)));
      queue.add({ state, cost: nextCost, score: nextCost + lowerBound });
    };
    visit(col + 1, row, 0);
    visit(col - 1, row, 0);
    visit(col, row + 1, 1);
    visit(col, row - 1, 1);
  }
  return null;
}

function fallback(start, target, tree, blocksLead, cards, { left, right, top, bottom }) {
  let goal = target;
  for (const segment of tree) {
    const nearest = nearestOn(segment, start);
    if (distance(start, nearest) < distance(start, goal)) goal = nearest;
  }
  let best;
  const consider = (points) => {
    const segments = lines(points);
    const blocked = segments.reduce((sum, segment) =>
      sum + (blocksLead(segment) ? 50 : 0)
        + cards.reduce((total, card) => total + inside(segment, card), 0), 0);
    const length = segments.reduce((sum, segment) => sum + segment.hi - segment.lo, 0);
    if (!best || blocked < best.blocked || (blocked === best.blocked && length < best.length)) {
      best = { segments, blocked, length };
    }
  };
  const outerX = [left + gutter, right - gutter];
  const outerY = [top + gutter, bottom - gutter];
  for (const y of [start.y, goal.y, ...outerY]) {
    consider([start, { x: start.x, y }, { x: goal.x, y }, goal]);
  }
  // If a terminal column is blocked, try the outside tracks before crossing a body.
  if (best.blocked) {
    for (const x of outerX) {
      consider([start, { x, y: start.y }, { x, y: goal.y }, goal]);
      for (const y of outerY) {
        consider([start, { x, y: start.y }, { x, y }, { x: goal.x, y }, goal]);
        consider([start, { x: start.x, y }, { x, y }, { x, y: goal.y }, goal]);
      }
    }
  }
  return best.segments;
}

function route(start, target, tree, blocksLead, cards, occupied, bounds, budget, normal, keepClear = []) {
  if (budget.remaining > 0 && tree.length < 96) {
    const bodies = nearby(cards, start, target);
    const points = search(start, target, tree, blocksLead, bodies, occupied(), bounds, budget, keepClear, Number(normal.y !== 0));
    if (points) {
      const segments = lines(points);
      if (!segments.some((segment) => cards.some((card) => inside(segment, card)))) return segments;
    }
  }
  return fallback(start, target, tree, blocksLead, cards, bounds);
}

function annotate(nets) {
  const horizontal = [];
  const vertical = [];
  for (const net of nets) {
    for (const segment of net.segments) segment.gaps = [];
    const horizontals = net.segments.filter((segment) => !segment.vertical);
    const verticals = net.segments.filter((segment) => segment.vertical);
    for (const h of horizontals) {
      for (const v of verticals) {
        if (!crossing(h, v)) continue;
        const arms = Number(v.at > h.lo) + Number(v.at < h.hi)
          + Number(h.at > v.lo) + Number(h.at < v.hi);
        if (arms >= 3) net.junctions.push({ x: v.at, y: h.at });
      }
    }
    for (const segment of horizontals) horizontal.push({ segment, net });
    for (const segment of verticals) vertical.push({ segment, net });
  }
  horizontal.sort((a, b) => a.segment.at - b.segment.at);
  const canGap = ({ segment, net }, at) => segment.lo + 5 < at && at < segment.hi - 5
    && !net.junctions.some((joint) => (segment.vertical ? joint.x : joint.y) === segment.at
      && Math.abs((segment.vertical ? joint.y : joint.x) - at) <= 6);
  const distanceToGap = (wire, at) => canGap(wire, at)
    ? wire.segment.gaps.reduce((closest, gap) => Math.min(closest, Math.abs(gap - at)), Infinity)
    : -1;
  for (const v of vertical) {
    let first = 0;
    let last = horizontal.length;
    while (first < last) {
      const mid = (first + last) >> 1;
      if (horizontal[mid].segment.at < v.segment.lo) first = mid + 1;
      else last = mid;
    }
    for (let i = first; i < horizontal.length && horizontal[i].segment.at <= v.segment.hi; i += 1) {
      const h = horizontal[i];
      if (h.net === v.net || !crossing(h.segment, v.segment)) continue;
      const verticalRoom = distanceToGap(v, h.segment.at);
      const horizontalRoom = distanceToGap(h, v.segment.at);
      if (verticalRoom >= 12 || (verticalRoom >= 0 && verticalRoom >= horizontalRoom)) {
        v.segment.gaps.push(h.segment.at);
      } else if (horizontalRoom >= 0) {
        h.segment.gaps.push(v.segment.at);
      }
    }
  }
}

export function wireSegments(segment, showGaps = true) {
  if (!showGaps) return [[point(segment, segment.lo), point(segment, segment.hi)]];
  const segments = [];
  let start = segment.lo;
  for (const center of [...segment.gaps].sort((a, b) => a - b)) {
    const end = center - halfGap;
    if (end > start) segments.push([point(segment, start), point(segment, end)]);
    start = Math.max(start, center + halfGap);
  }
  if (start < segment.hi) segments.push([point(segment, start), point(segment, segment.hi)]);
  return segments;
}

// Connections carry exact endpoint keys, card geometry and Scope tap intent.
// Reserve aligned forward edges first, then build the other trunks and attach taps.
export function routeNets(connections, cards, width, height, {
  preview = false, reserved = [], left = 0, top = 0,
} = {}) {
  const bounds = { left, right: width, top, bottom: height };
  const groups = new Map();
  for (const { source, destination, from, to, tap, vector } of connections) {
    if (!groups.has(source)) groups.set(source, { source, from, vector, targets: [], segments: [], tree: [], junctions: [] });
    const connected = groups.get(source);
    connected.targets.push({
      destination, to, tap, ...terminal(to, false, cards, bounds),
    });
  }
  const nets = [...groups.values()];
  // Reserve every input arrow before routing. Turns and collinear returns must
  // leave room for a different signal to enter each destination independently.
  const arrows = [[], []];
  for (const net of [...nets, ...reserved]) {
    for (const { tip, lead, normal } of net.targets) {
      const segment = line(tip, offset(tip, normal, Math.max(1, lead) + 4));
      arrows[Number(segment.vertical)].push({ ...segment, source: net.source });
    }
  }
  for (const tracks of arrows) tracks.sort((a, b) => a.at - b.at);
  const blocksArrow = (net, segment) => meetsArrow(segment, arrows, net.source);
  const blocksLead = (net) => (segment) => blocksArrow(net, segment)
    || net.approaches.some((lead) => blocksApproach(segment, lead));
  for (const net of nets) {
    net.terminal = terminal(net.from, true, cards, bounds);
    for (const target of net.targets) {
      target.direct = directRoute(net.from, target.to, net.terminal, target, cards,
        (segment) => blocksArrow(net, segment));
    }
    net.targets.sort((a, b) => Number(a.tap) - Number(b.tap) || Number(b.direct) - Number(a.direct)
      || distance(net.from, a.to) - distance(net.from, b.to) || compare(a.destination, b.destination));
  }
  nets.sort((a, b) => Number(b.targets[0].direct) - Number(a.targets[0].direct)
    || Number(a.from.x > a.targets[0].to.x) - Number(b.from.x > b.targets[0].to.x)
    || distance(b.from, b.targets[0].to) - distance(a.from, a.targets[0].to) || compare(a.source, b.source));
  const budget = { remaining: preview ? 6000 : 45000 };
  const fixed = reserved.flatMap((net) => net.segments);
  const occupied = (self) => () => fixed.concat(nets.filter((net) => net !== self).flatMap((net) => net.segments));
  const directScopeInputs = new Map();
  for (const net of nets) {
    const source = net.terminal;
    const destination = net.targets[0];
    // Reserve this net's future input leads too, so they cannot cut its trunk.
    net.approaches = [source, ...net.targets].flatMap(({ approach, tip }) => lines([tip, approach]));
    const middle = destination.direct ? lines([source.approach, destination.approach])
      : route(source.approach, destination.approach, [], blocksLead(net), cards, occupied(net), bounds, budget, source.normal);
    net.tree = merge(middle);
    net.segments = merge([...net.approaches, ...net.tree]);
    if (destination.tap && destination.direct) {
      const card = destination.to.card;
      if (!directScopeInputs.has(card)) directScopeInputs.set(card, []);
      directScopeInputs.get(card).push({ source: net.source, segment: line(source.tip, destination.tip) });
    }
  }
  for (const net of nets) {
    for (const destination of net.targets.slice(1)) {
      // A detour can keep neighboring channels easy to follow into the same Scope.
      const siblings = destination.tap ? directScopeInputs.get(destination.to.card) : null;
      const keepClear = siblings?.filter(({ source }) => source !== net.source).map(({ segment }) => segment);
      const branch = route(destination.approach, net.terminal.approach, net.tree, blocksLead(net),
        cards, occupied(net), bounds, budget, destination.normal, keepClear);
      net.tree = merge([...net.tree, ...branch]);
      net.segments = merge([...net.tree, ...net.approaches]);
    }
  }
  annotate(nets);
  return nets;
}
