export const W = 1000,
  H = 1340;
export function uid() {
  // Plain HTTP on a LAN hostname lacks randomUUID. Layer and panel IDs
  // only need to be unique strings, so random bytes work on either origin.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join(
    ''
  );
}
export const copy = (value) => structuredClone(value);
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

const samples = [
  ['rider', 1199, 1312, true],
  ['skyline', 1024, 476],
  ['akira', 510, 540],
  ['throttle', 510, 540],
  ['overdrive', 1024, 512],
  ['downtown'],
  ['caller'],
  ['interceptor'],
  ['pursuit'],
  ['leap'],
  ['cover'],
  ['vrooom', 1536, 623, true],
  ['skrrrt', 1120, 401, true],
];
export const demo = samples.map(([id, width = 507, height = 507, alpha = false]) => ({
  id,
  name: id + '.png',
  width,
  height,
  alpha,
  folder: 'Neon Rush',
  url: '/static/demo/' + id + '.png',
}));

// Every cut owns its two endpoints, expressed as fractions along opposite edges
// of the parent. Adjacent children always inherit exactly the same boundary.
export const panel = () => ({ id: uid(), layers: [] });
export const split = (axis, a = 0.5, b = a, first = panel(), second = panel()) => ({
  axis,
  a,
  b,
  children: [first, second],
});
const row = (...args) => split('y', ...args);
const col = (...args) => split('x', ...args);
function repeats(axis, n, make = panel) {
  return n === 1 ? make() : split(axis, 1 / n, 1 / n, make(), repeats(axis, n - 1, make));
}
export const layouts = {
  action: ['Action', () => row(0.34, 0.34, panel(), row(0.445, 0.445, col(0.59, 0.44)))],
  four: ['Four grid', () => row(0.5, 0.5, col(), col())],
  classic: ['Classic six', () => repeats('y', 3, () => col())],
  nine: ['Nine grid', () => repeats('y', 3, () => repeats('x', 3))],
  strip: ['Three strips', () => repeats('y', 3)],
  establishing: ['Wide intro', () => row(0.52, 0.52, panel(), col())],
  chase: ['Chase', () => row(0.43, 0.3, col(0.4, 0.55), row(0.54, 0.43, panel(), col(0.56, 0.41)))],
  focus: ['Spotlight', () => col(0.62, 0.62, panel(), repeats('y', 3))],
  dual: ['Diagonal', () => row(0.6, 0.38)],
  duo: ['Two rows', () => row()],
  columns: ['Two columns', () => col()],
  full: ['Splash', panel],
};
export function newPage(layout = 'action', cover = false) {
  return {
    id: uid(),
    layout,
    cover,
    tree: layouts[layout][1](),
    margin: cover ? 0 : 32,
    gap: 16,
    stroke: cover ? 0 : 6,
    ink: '#111017',
    paper: '#ffffff',
  };
}
export function leaves(node) {
  return node.children ? node.children.flatMap(leaves) : [node];
}
export function divide(page, index, axis) {
  const before = geometry(page).panels[index];
  const { node } = before;
  const original = { ...node };
  const splitNode = split(axis, 0.5, 0.5, original, panel());
  Object.assign(node, splitNode);
  if (!valid(page)) {
    for (const key of Object.keys(splitNode)) delete node[key];
    return false;
  }
  for (const key of Object.keys(original)) delete node[key];
  splitArtwork(page, node, before);
  page.layout = 'custom';
  return true;
}

function frameOf({ x, y, w, h }) {
  return { x, y, w, h };
}

// Each new polygon clips the same page-space composition. The pieces share
// the asset, never the editable layer object. An overflow layer only paints once.
function splitArtwork(page, cut, parent, recovering = false) {
  const [left, right] = cut.children;
  const panels = geometry(page).panels;
  const first = panels.find((p) => p.node === left);
  const second = panels.find((p) => p.node === right);
  for (const key of ['ink', 'stroke']) if (left[key] != null && right[key] == null) right[key] = left[key];
  const layers = left.layers;
  left.layers = [];
  cut.pieces = [];
  for (const l of layers) {
    l.frame ??= frameOf(recovering && l.overflow ? first : parent);
    const ids = [l.id];
    if (l.overflow) {
      const center = { x: l.frame.x + l.x * l.frame.w, y: l.frame.y + l.y * l.frame.h };
      const owner = inside(center, second.quad) && !inside(center, first.quad) ? right : left;
      owner.layers.push(l);
    } else {
      left.layers.push(l);
      const other = { ...copy(l), id: uid() };
      right.layers.push(other);
      ids.push(other.id);
    }
    cut.pieces.push(ids);
  }
}

export function canRestoreSplit(page, cut) {
  if (!cut || cut.pieces || page.layout !== 'custom') return false;
  const [a, b] = cut.children;
  return !!a.layers?.some((l) => !l.overflow && !l.frame) && b.layers?.length === 0;
}
export function restoreSplit(page, cut) {
  if (!canRestoreSplit(page, cut)) return false;
  const { quad } = geometry(page).cuts.find((c) => c.node === cut);
  splitArtwork(page, cut, bounds(inset(quad, page.gap / 2)), true);
  return true;
}

export function duplicatePage(source) {
  const page = copy(source);
  page.cover = false;
  page.id = uid();
  const ids = new Map();
  for (const node of leaves(page.tree)) {
    node.id = uid();
    for (const l of node.layers) {
      const next = uid();
      ids.set(l.id, next);
      l.id = next;
    }
  }
  for (const { node } of geometry(page).cuts) {
    if (node.pieces) node.pieces = node.pieces.map((group) => group.map((id) => ids.get(id) ?? id));
  }
  return page;
}
export function pairedCut(node, selected) {
  if (!node.children) return null;
  const [a, b] = node.children;
  if (!a.children && !b.children && node.children.includes(selected)) return node;
  return pairedCut(a, selected) || pairedCut(b, selected);
}
// Keep the local order on each side, using the original split positions
// to insert items that occur on only one side (such as overflow layers).
export function interleave(pieces, a, b) {
  const order = new Map();
  pieces.forEach((ids, i) => ids.forEach((id) => order.set(id, i)));
  const rank = (item) => order.get(item.source) ?? Infinity;
  const stack = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    const item = j === b.length || (i < a.length && rank(a[i]) <= rank(b[j])) ? a[i++] : b[j++];
    item.source = pieces[rank(item)]?.[0] ?? item.source;
    stack.push(item);
  }
  return stack;
}

export function mergePair(page, cut, selected = cut.children[0]) {
  const [a, b] = cut.children;
  const sibling = selected === a ? b : a;
  const pieces = cut.pieces || [];
  const original = new Map(pieces.flatMap((pair) => pair.map((id) => [id, pair])));
  const chosen = new Map(selected.layers.map((layer) => [layer.id, layer]));
  const shared = new Set(selected.layers.filter((l) => l.kind === 'image').map((l) => l.asset));
  const selectedSources = new Set(
    selected.layers.filter((l) => original.has(l.id) && l.kind === 'image').map((l) => l.asset)
  );
  function retain(layer) {
    const group = original.get(layer.id);
    const match = group?.map((id) => chosen.get(id)).find(Boolean);
    if (match) {
      if (layer.kind === 'image' && match.asset === layer.asset) return false;
      return JSON.stringify({ ...layer, id: match.id }) !== JSON.stringify(match);
    }
    // A single original may be used for both a background and a cutout.
    // They were different layers before splitting, not two halves of a copy.
    if (group && selectedSources.has(layer.asset)) return true;
    return layer.kind !== 'image' || !shared.has(layer.asset);
  }
  const { panels } = geometry(page);
  function stack(node) {
    const frame = frameOf(panels.find((p) => p.node === node));
    return node.layers
      .filter((l) => node === selected || retain(l))
      .map((layer) => {
        // Backgrounds fill the merged panel. Preserve the absolute placement
        // of captions, cutouts and other overlays added after the split.
        if (layer.overflow || layer.kind !== 'image') layer.frame ??= frame;
        return { source: layer.id, layer };
      });
  }
  const items = interleave(pieces, stack(a), stack(b));
  const ids = new Set(items.map((item) => item.layer.id));
  const merged = items.map(({ source, layer }) => {
    // Reuse the parent's original ID for nested splits, unless an independently
    // edited piece with that ID is also being kept.
    if (!ids.has(source)) layer.id = source;
    return layer;
  });
  if (sibling.files) fileImages(selected, sibling.files);
  for (const key of Object.keys(cut)) delete cut[key];
  Object.assign(cut, selected, { layers: merged });
  page.layout = 'custom';
  const index = leaves(page.tree).indexOf(cut);
  const parent = geometry(page).panels[index];
  for (const l of cut.layers) {
    if (l.frame && ['x', 'y', 'w', 'h'].every((key) => l.frame[key] === parent[key])) delete l.frame;
  }
  return index;
}
export function applyLayout(page, key, selected = null) {
  const replacement = layouts[key][1]();
  const next = leaves(replacement);
  // Collapse only sibling crops that will end up in the same destination.
  // Work from the deepest cut so that nested split images are reunited once.
  for (const { node } of geometry(page).cuts.reverse()) {
    if (!node.pieces || node.children.some((n) => n.children)) continue;
    if (leaves(page.tree).indexOf(node.children[0]) < next.length - 1) continue;
    const keep = node.children.includes(selected);
    mergePair(page, node, keep ? selected : node.children[0]);
    if (keep) selected = node;
  }
  const previous = leaves(page.tree);
  page.layout = key;
  page.tree = replacement;
  // Keep every layer, including those whose original panel has disappeared.
  previous.forEach((p, i) => {
    const to = next[Math.min(i, next.length - 1)];
    // Applying a template explicitly reframes the art in its new panel.
    for (const layer of p.layers) delete layer.frame;
    to.layers.push(...p.layers);
    if (p.files) fileImages(to, p.files);
    if (i < next.length) Object.assign(to, { ink: p.ink, stroke: p.stroke });
  });
}
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
export function project(p, [a, b]) {
  return ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length(a, b) ** 2;
}
const radians = Math.PI / 180;
export const angleOf = (a, b) => Math.atan2(b.y - a.y, b.x - a.x) / radians;
export function snapAngle(degrees, tolerance = 4) {
  // Reflect the same stops into each quadrant, including negative rotations.
  const quadrant = 90 * Math.floor(degrees / 90);
  for (const stop of [0, 30, 45, 60, 90]) {
    if (Math.abs(degrees - (quadrant + stop)) <= tolerance) return quadrant + stop;
  }
  return null;
}

export function snapTravel(dx, dy, scale) {
  const distance = Math.hypot(dx, dy) * scale;
  if (distance < 6) return null;
  const angle = snapAngle(Math.atan2(dy, dx) / radians, distance < 24 ? 6 : 4);
  if (angle === null) return null;
  if (angle % 180 === 0) return { dx, dy: 0, angle: 0 };
  if (angle % 90 === 0) return { dx: 0, dy, angle: 90 };
  const x = Math.cos(angle * radians),
    y = Math.sin(angle * radians);
  if (Math.abs(dx * y - dy * x) * scale > 9) return null;
  const projection = dx * x + dy * y;
  return { dx: projection * x, dy: projection * y, angle };
}

// A cut's endpoints each slide along a different outer edge. Intersect the
// desired line with those edges in page coordinates, even for slanted parents.
function lineFraction([a, b], through, degrees) {
  const sin = Math.sin(degrees * radians),
    cos = Math.cos(degrees * radians);
  const offset = (pt) => (pt.y - through.y) * cos - (pt.x - through.x) * sin;
  const aDist = offset(a),
    delta = offset(b) - aDist;
  return Math.abs(delta) < 1e-8 ? NaN : -aDist / delta;
}
export function moveCut(page, drag, at, snapping) {
  const {
    cut: { node, rails, p, q },
    start,
    end,
  } = drag;
  const previous = [node.a, node.b];
  const apply = (a, b) => {
    if (![a, b].every((t) => t >= 0.06 - 1e-9 && t <= 0.94 + 1e-9)) return false;
    node.a = a;
    node.b = b;
    if (valid(page)) return true;
    [node.a, node.b] = previous;
    return false;
  };
  if (!end) {
    // Translating a divider should preserve its slope.
    const angle = angleOf(p, q);
    const through = { x: p.x + at.x - start.x, y: p.y + at.y - start.y };
    const fractions = rails.map((rail) => lineFraction(rail, through, angle));
    const before = [drag.a, drag.b];
    let amount = 1;
    fractions.forEach((t, i) => {
      if (t < 0.06 || t > 0.94)
        amount = Math.min(amount, (clamp(t, 0.06, 0.94) - before[i]) / (t - before[i]));
    });
    apply(...fractions.map((t, i) => before[i] + amount * (t - before[i])));
    return null;
  }
  const first = end === 'a',
    fixed = first ? q : p,
    rail = rails[first ? 0 : 1];
  const fraction = clamp(drag[end] + project(at, rail) - project(start, rail), 0.06, 0.94);
  const moved = mix(...rail, fraction);
  const angle = snapAngle(angleOf(fixed, moved));
  const set = (t) => (first ? apply(t, drag.b) : apply(drag.a, t));
  if (snapping && angle !== null && set(lineFraction(rail, fixed, angle))) return angle;
  set(fraction);
  return null;
}
export function bounds(points) {
  const xx = points.map((p) => p.x),
    yy = points.map((p) => p.y);
  const x = Math.min(...xx),
    y = Math.min(...yy);
  const w = Math.max(...xx) - x,
    h = Math.max(...yy) - y;
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
}
export function inside(point, points) {
  return points.every((p, i) => {
    const q = points[(i + 1) % points.length];
    return (q.x - p.x) * (point.y - p.y) - (q.y - p.y) * (point.x - p.x) >= -0.01;
  });
}
export function inset(points, gap) {
  // Intersect adjacent offset lines. Unit normals keep diagonal gutters even.
  const normals = points.map((p, i) => {
    const q = points[(i + 1) % 4],
      size = length(p, q);
    return { x: (p.y - q.y) / size, y: (q.x - p.x) / size };
  });
  return points.map((p, i) => {
    const a = normals[(i + 3) % 4],
      b = normals[i];
    const k = gap / (1 + a.x * b.x + a.y * b.y);
    return { x: p.x + (a.x + b.x) * k, y: p.y + (a.y + b.y) * k };
  });
}
export function geometry(page) {
  const panels = [],
    cuts = [];
  function visit(node, quad) {
    if (!node.children) {
      const points = inset(quad, page.gap / 2);
      panels.push({ node, points, quad, ...bounds(points) });
      return;
    }
    const [tl, tr, br, bl] = quad,
      vertical = node.axis === 'x';
    const rails = vertical
      ? [
          [tl, tr],
          [bl, br],
        ]
      : [
          [tl, bl],
          [tr, br],
        ];
    const p = mix(...rails[0], node.a),
      q = mix(...rails[1], node.b);
    cuts.push({ node, p, q, rails, quad });
    visit(node.children[0], vertical ? [tl, p, q, bl] : [tl, tr, q, p]);
    visit(node.children[1], vertical ? [p, tr, br, q] : [p, q, br, bl]);
  }
  const m = page.margin - page.gap / 2;
  visit(page.tree, [
    { x: m, y: m },
    { x: W - m, y: m },
    { x: W - m, y: H - m },
    { x: m, y: H - m },
  ]);
  return { panels, cuts };
}
export function valid(page) {
  return geometry(page).panels.every(({ points, quad }) =>
    points.every((p, i) => inside(p, quad) && inside(p, points) && length(p, points[(i + 1) % 4]) >= 58)
  );
}

export const elements = {
  speech: ['Speech', 'Hey!', 300, 192],
  thought: ['Thought', 'Hmm...', 310, 210],
  shout: ['Shout', 'Wait!', 320, 210],
  whisper: ['Whisper', 'Psst...', 290, 185],
  round: ['Rounded', 'Hello!', 300, 176],
  narrator: ['Narrator', 'Meanwhile...', 340, 94],
  pow: ['Burst', 'POW!', 360, 246],
  bam: ['Impact', 'BAM!', 360, 240],
  speed: ['Speed lines', '', 420, 220],
  sound: ['Sound', 'WHOOSH!', 374, 140],
  text: ['Text', 'Your text', 320, 104],
  title: ['Title', 'TITLE', 480, 158],
};
export const isFX = (l) => ['pow', 'bam', 'speed', 'sound', 'title'].includes(l.kind);
export const hasTail = (l) => ['speech', 'whisper', 'round', 'thought'].includes(l.kind);
function base(kind) {
  return { id: uid(), kind, x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, overflow: kind !== 'image' };
}
export function picture(asset, opts = {}) {
  const cutout = asset === 'rider';
  return { ...base('image'), asset, fit: cutout ? 'fit' : 'fill', overflow: cutout, ...opts };
}
export function element(kind, opts = {}) {
  const [, text, w, h] = elements[kind],
    fx = isFX({ kind });
  return {
    ...base(kind),
    text,
    w,
    h,
    tail: 0.22,
    fill:
      kind === 'narrator' ? '#ffe596' : kind === 'pow' ? '#ffcf24' : kind === 'bam' ? '#ff5138' : '#ffffff',
    color:
      kind === 'pow'
        ? '#ff4032'
        : kind === 'bam'
          ? '#ffed3f'
          : kind === 'sound' || kind === 'title'
            ? '#ffe038'
            : '#15141a',
    line: '#121018',
    font: fx || kind === 'shout' ? 'Bangers' : 'Comic',
    size: fx ? 108 : kind === 'shout' ? 59 : 40,
    spikes: kind === 'speed' ? 25 : 13,
    rotation: fx && kind !== 'speed' && kind !== 'title' ? -9 : 0,
    ...opts,
  };
}
export function layerBox(layer, p, assets) {
  p = layer.frame ?? p;
  let { w, h } = layer;
  if (layer.kind === 'image') {
    const asset = assets.get(layer.asset);
    const ratio = (layer.fit === 'fit' ? Math.min : Math.max)(p.w / asset.width, p.h / asset.height);
    w = asset.width * ratio;
    h = asset.height * ratio;
  }
  w *= layer.scale;
  h *= layer.scale;
  const cx = p.x + p.w * layer.x,
    cy = p.y + p.h * layer.y;
  return { cx, cy, w, h, x: cx - w / 2, y: cy - h / 2 };
}
export function snapBox(box, targets, threshold) {
  const result = { dx: 0, dy: 0, guides: [] };
  for (const [ax, dim] of [
    ['x', 'w'],
    ['y', 'h'],
  ]) {
    let nearest = threshold,
      guide;
    for (const target of targets) {
      for (const a of [0, 0.5, 1])
        for (const b of [0, 0.5, 1]) {
          const pos = target[ax] + target[dim] * b;
          const distance = pos - (box[ax] + box[dim] * a);
          if (Math.abs(distance) < nearest) {
            nearest = Math.abs(distance);
            result['d' + ax] = distance;
            guide = { ax, pos };
          }
        }
    }
    if (guide) result.guides.push(guide);
  }
  return result;
}
export function chapter(name) {
  return { id: uid(), name, files: [] };
}
export function ensureChapters(issue) {
  if (issue.chapters?.length) return false;
  const first = chapter('Chapter 1');
  issue.chapters = [first];
  for (const page of issue.pages) if (!page.cover) page.chapter = first.id;
  return true;
}
export function fileImages(target, ids) {
  target.files = [...new Set([...(target.files || []), ...ids])];
}
// Files are references for planning. Placed artwork is derived from layers
// so moving a page or changing a layer cannot leave a stale usage index.
export function imageIds(issue, target, includeFiled = true) {
  const ids = new Set();
  function visit(item) {
    if (includeFiled) for (const id of item.files || []) ids.add(id);
    if (item.tree) leaves(item.tree).forEach(visit);
    else if (item.layers) {
      for (const l of item.layers) if (l.kind === 'image') ids.add(l.asset);
    } else issue.pages.filter((p) => p.chapter === item.id).forEach(visit);
  }
  visit(target);
  return ids;
}
export function issue(name) {
  const result = { name, pages: [newPage('full', true), newPage()], current: 1 };
  ensureChapters(result);
  return result;
}
export function series(name) {
  return { name, issues: [issue('Issue 01')], current: 0 };
}
function rider() {
  return picture('rider', { scale: 1.08, x: 0.57, y: 0.39 });
}
// Only upgrade the untouched two-panel example. Editing, deleting or moving
// its layers must take precedence, including after the user removes the rider.
export function updateSample(doc) {
  if (doc.sampleVersion || doc.series[0].name !== 'Neon Rush') return false;
  const page = doc.series[0].issues[0]?.pages[4];
  if (page?.layout !== 'dual') return false;
  const original = newPage('dual');
  original.tree.children[0].layers.push(picture('interceptor'));
  original.tree.children[1].layers.push(picture('downtown'));
  const withoutIds = (obj) =>
    JSON.stringify(obj, (key, value) => {
      if (key === 'id' || key === 'chapter') return undefined;
      if (value && typeof value === 'object' && !Array.isArray(value))
        return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
      return value;
    });
  if (withoutIds(page) !== withoutIds(original)) return false;
  page.tree.children[0].layers[0].y = 0.39;
  page.tree.children[1].layers.push(rider());
  doc.sampleVersion = 2;
  return true;
}
export function starter() {
  const pages = [];
  function add(layout, ...items) {
    const page = newPage(layout, !pages.length);
    pages.push(page);
    leaves(page.tree).forEach((node, i) => {
      if (items[i]) node.layers.push(picture(items[i]));
    });
    return leaves(page.tree);
  }
  add('full', 'cover');
  const opening = add('action', 'skyline', 'akira', 'throttle', 'overdrive');
  opening[0].layers.push(
    element('narrator', {
      text: 'NEO TOKYO, 2089.',
      x: 0.205,
      y: 0.145,
      w: 315,
      h: 72,
      size: 34,
      fill: '#fff1bb',
    })
  );
  opening[3].layers.push(picture('vrooom', { scale: 0.39, rotation: -9, x: 0.795, y: 0.14, overflow: true }));
  const next = add('establishing', 'downtown', 'caller', 'interceptor');
  next[1].layers.push(element('speech', { text: "She's here.", x: 0.62, y: 0.79, scale: 0.92 }));
  const chase = add('chase', 'akira', 'caller', 'pursuit', 'throttle', 'leap');
  chase[2].layers.push(picture('skrrrt', { scale: 0.45, rotation: -6, x: 0.24, y: 0.22, overflow: true }));
  const landing = add('dual', 'interceptor', 'downtown');
  landing[0].layers[0].y = 0.39;
  landing[1].layers.push(rider());
  add('classic');
  const first = { name: 'Issue 01', pages, current: 1 };
  ensureChapters(first);
  return {
    series: [{ name: 'Neon Rush', current: 0, issues: [first] }],
    current: 0,
    sampleVersion: 2,
    snap: true,
  };
}
