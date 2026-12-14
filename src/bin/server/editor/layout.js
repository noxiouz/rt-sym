import { endpointKey, maxLayoutCoordinate, rectanglesOverlap, validPosition } from "./model.js";

const margin = { x: 34, y: 28 };
const columnGap = 42;
const rowGap = 36;
const scopeGap = 29;
const tapGap = 26;
const shelfWidth = 1200;
const packingGap = 12;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fit = (value) => Math.min(maxLayoutCoordinate, Math.max(0, value));

export function insertionFits(position, size, cards) {
  if (!validPosition(position)) return false;
  const { x, y } = position;
  const box = { left: x, top: y, right: x + size.width, bottom: y + size.height };
  return !cards.some(card => rectanglesOverlap(box, card));
}

export function suggestInsertion(receiver, size, cards) {
  const gap = 24;
  const { width, height } = size;
  const middle = (receiver.top + receiver.bottom - height) / 2;
  const options = [];
  for (let ring = 1; ring <= 4; ring++) {
    options.push({ x: receiver.left - ring * (width + gap), y: Math.max(0, middle) },
      { x: receiver.left, y: receiver.bottom + gap + (ring - 1) * (height + gap) },
      { x: receiver.right + gap + (ring - 1) * (width + gap), y: Math.max(0, middle) },
      { x: receiver.left, y: receiver.top - ring * (height + gap) });
  }
  let bottom = 0;
  let right = 0;
  for (const card of cards) {
    bottom = Math.max(bottom, card.bottom);
    right = Math.max(right, card.right);
  }
  options.push({ x: receiver.left, y: bottom + gap }, { x: right + gap, y: receiver.top });
  return options.find(position => insertionFits(position, size, cards)) ?? null;
}

function edgeOrder(a, b) {
  return a.input.order - b.input.order || compare(a.to.id, b.to.id)
    || compare(a.from.id, b.from.id) || compare(a.sourceKey, b.sourceKey)
    || compare(a.destinationKey, b.destinationKey);
}

// Iterative depth-first walk. Ignore taps when identifying directed returns.
function finishOrder(roots, edges, onEdge = () => {}) {
  const active = new Set();
  const visited = new Set();
  const finished = [];
  for (const root of roots) {
    if (visited.has(root)) continue;
    const stack = [];
    function visit(node) {
      visited.add(node);
      active.add(node);
      stack.push({ node, index: 0, edges: edges(node) });
    }
    visit(root);
    while (stack.length) {
      const frame = stack.at(-1);
      const edge = frame.edges[frame.index++];
      if (edge) {
        onEdge(edge, active.has(edge.to));
        if (!visited.has(edge.to)) visit(edge.to);
      } else {
        active.delete(frame.node);
        finished.push(frame.node);
        stack.pop();
      }
    }
  }
  return finished;
}

function rankLayers(nodes) {
  const flow = nodes.filter((node) => !node.scope);
  const outgoing = (node) => node.outgoing.filter((edge) => !edge.to.scope);
  const memberOf = new Map();
  const groups = [];
  // Reverse reachability in finish order identifies the strongly connected sets.
  for (const root of finishOrder(flow, outgoing).reverse()) {
    if (memberOf.has(root)) continue;
    const members = [root];
    memberOf.set(root, members);
    for (const node of members) {
      for (const { from } of node.incoming) {
        if (!from.scope && !memberOf.has(from)) {
          memberOf.set(from, members);
          members.push(from);
        }
      }
    }
    groups.push(members);
  }
  const returns = new Set();
  for (const members of groups) {
    const entries = members.flatMap((node) => node.incoming)
      .filter(({ from }) => memberOf.get(from) !== members).sort(edgeOrder).map(({ to }) => to);
    const roots = entries.concat(members.sort((a, b) => compare(a.id, b.id)));
    finishOrder(roots, (node) => outgoing(node).filter(({ to }) => memberOf.get(to) === members),
      (edge, active) => { if (active) returns.add(edge); });
  }
  const predecessor = new Map();
  for (const node of finishOrder(flow, (card) => outgoing(card).filter((edge) => !returns.has(edge))).reverse()) {
    const forward = node.incoming.filter((edge) => !edge.from.scope && !returns.has(edge))
      .sort((a, b) => b.from.rank - a.from.rank || edgeOrder(a, b));
    const edge = forward[0];
    node.rank = edge ? edge.from.rank + 1 : 0;
    if (edge) predecessor.set(node, edge);
  }
  return predecessor;
}

function weakGroups(nodes) {
  const seen = new Set();
  const groups = [];
  for (const root of nodes) {
    if (seen.has(root)) continue;
    const group = [root];
    seen.add(root);
    for (const node of group) {
      for (const neighbor of node.outgoing.map(({ to }) => to).concat(node.incoming.map(({ from }) => from))) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        group.push(neighbor);
      }
    }
    groups.push(group.sort((a, b) => compare(a.id, b.id)));
  }
  // Give connected diagrams the first space on the shelf.
  return groups.sort((a, b) => b.length - a.length || compare(a[0].id, b[0].id));
}

function arrangeGroup(nodes) {
  const parents = rankLayers(nodes);
  const primary = new Map();
  const secondary = [];
  const scopes = [];
  const consumers = new Map();
  const signature = (node) => JSON.stringify(node.incoming.map(({ sourceKey }) => sourceKey).sort());
  for (const node of nodes) {
    if (node.scope) {
      scopes.push(node);
      continue;
    }
    if (node.incoming.length) {
      const pair = signature(node);
      if (!consumers.has(pair)) consumers.set(pair, node);
    }
    const destinations = new Set(node.outgoing.map(({ to }) => to).filter((to) => !to.scope));
    // Pull a single-consumer auxiliary source towards the consumer's primary chain.
    if (!node.incoming.length && destinations.size === 1) {
      const destination = destinations.values().next().value;
      if (destination.rank > 1) {
        node.rank = destination.rank - 1;
        secondary.push(node);
        continue;
      }
    }
    if (!primary.has(node.rank)) primary.set(node.rank, []);
    primary.get(node.rank).push(node);
  }
  const lastRank = Math.max(0, ...primary.keys());
  const terminalScopes = [];
  for (const node of scopes) {
    const consumer = node.incoming.length ? consumers.get(signature(node)) : null;
    const edge = consumer ? null : node.incoming.filter(({ from }) =>
      from.rank === lastRank && from.outgoing.every(({ to }) => to.scope)).sort(edgeOrder)[0];
    if (edge) {
      node.rank = lastRank + 1;
      terminalScopes.push(node);
      parents.set(node, edge);
    } else {
      node.rank = consumer?.rank ?? node.incoming.reduce((rank, { from }) => Math.max(rank, from.rank), 0);
    }
  }
  const widths = new Map();
  for (const node of nodes) widths.set(node.rank, Math.max(widths.get(node.rank) ?? 0, node.width));
  const columns = new Map();
  let width = 0;
  for (const [rank, measure] of [...widths].sort(([a], [b]) => a - b)) {
    columns.set(rank, width);
    width += measure + columnGap;
  }

  const positions = new Map();
  let top = 0;
  let bottom = 0;
  function place(node, y) {
    positions.set(node.id, { x: columns.get(node.rank), y });
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + node.height);
  }
  const desiredY = (node) => {
    const edge = parents.get(node);
    const parent = edge && positions.get(edge.from.id);
    return parent ? parent.y + ((edge.output.edge ?? "right") === "right"
      && (edge.input.edge ?? "left") === "left" ? edge.output.y - edge.input.y : 0) : 0;
  };
  for (const [, layer] of [...primary].sort(([a], [b]) => a - b)) {
    let next = -Infinity;
    for (const node of layer.sort((a, b) => desiredY(a) - desiredY(b) || compare(a.id, b.id))) {
      place(node, Math.max(next, desiredY(node)));
      next = positions.get(node.id).y + node.height + rowGap;
    }
  }
  const observationRow = primary.size ? bottom + scopeGap : 0;
  const next = new Map();
  for (const node of scopes.filter((scope) => scope.rank <= lastRank).concat(secondary)) {
    const y = next.get(node.rank) ?? observationRow;
    place(node, y);
    next.set(node.rank, y + node.height + tapGap);
  }
  let terminalY = -Infinity;
  for (const node of terminalScopes.sort((a, b) => desiredY(a) - desiredY(b) || compare(a.id, b.id))) {
    place(node, Math.max(terminalY, desiredY(node)));
    terminalY = positions.get(node.id).y + node.height + tapGap;
  }
  for (const position of positions.values()) position.y -= top;
  return { positions, width: width - columnGap, height: bottom - top };
}

function freeY(x, y, card, occupied) {
  const intervals = [];
  for (const other of occupied) {
    if (x >= other.right + packingGap || x + card.width + packingGap <= other.left) continue;
    intervals.push([other.top - card.height - packingGap, other.bottom + packingGap]);
  }
  intervals.sort(([a], [b]) => a - b);
  let start = 0;
  let closest = null;
  function consider(end) {
    if (start > end) return;
    const candidate = Math.min(end, Math.max(start, y));
    if (closest === null || Math.abs(candidate - y) < Math.abs(closest - y)) closest = candidate;
  }
  for (const [lo, hi] of intervals) {
    consider(Math.min(lo, maxLayoutCoordinate));
    if (closest === y) return y;
    start = Math.max(start, hi);
  }
  consider(maxLayoutCoordinate);
  return closest;
}

function avoidAnchors(plan, nodes, anchors) {
  const placed = new Map();
  const occupied = [];
  function add(id, position) {
    const { width, height } = nodes.get(id);
    const { x, y } = position;
    occupied.push({ left: x, right: x + width, top: y, bottom: y + height });
    placed.set(id, position);
  }
  for (const [id, position] of anchors) {
    if (nodes.has(id) && validPosition(position)) add(id, { ...position });
  }
  for (const [id, desired] of plan) {
    if (placed.has(id)) continue;
    const card = nodes.get(id);
    let x = fit(desired.x);
    const firstY = fit(desired.y);
    let y = freeY(x, firstY, card, occupied);
    if (y === null) {
      const candidates = [0, ...occupied.map(({ right }) => fit(right + packingGap))];
      for (const candidate of candidates) {
        y = freeY(candidate, firstY, card, occupied);
        if (y !== null) {
          x = candidate;
          break;
        }
      }
    }
    if (y === null) throw new Error("There is no free position within the diagram limits.");
    add(id, { x, y });
  }
  return placed;
}

// Geometry uses rendered card sizes and exact local port offsets, independent
// of the current scroll or inspector. Supplied anchors are existing positions.
export function arrangeGraph(graph, geometry, anchors = new Map()) {
  const ids = [...geometry.keys()].sort(compare);
  const nodes = new Map(ids.map((id) => [id, { id, ...geometry.get(id), rank: 0, incoming: [], outgoing: [] }]));
  for (const { source, destination } of graph.connections) {
    const from = nodes.get(source.instance);
    const to = nodes.get(destination.instance);
    const output = from?.outputs.get(source.port);
    const input = to?.inputs.get(destination.port);
    if (!output || !input) continue;
    const edge = { from, to, output, input, sourceKey: endpointKey(source), destinationKey: endpointKey(destination) };
    from.outgoing.push(edge);
    to.incoming.push(edge);
  }
  for (const node of nodes.values()) node.outgoing.sort(edgeOrder);

  const plan = new Map();
  let x = margin.x;
  let y = margin.y;
  let height = 0;
  for (const component of weakGroups(nodes.values())) {
    const layout = arrangeGroup(component);
    if (x > margin.x && x - margin.x + layout.width > shelfWidth) {
      x = margin.x;
      y += height + columnGap;
      height = 0;
    }
    for (const [id, point] of layout.positions) plan.set(id, { x: x + point.x, y: y + point.y });
    x += layout.width + columnGap;
    height = Math.max(height, layout.height);
  }
  if (!anchors.size && [...plan.values()].every(validPosition)) return plan;
  return avoidAnchors(plan, nodes, anchors);
}
