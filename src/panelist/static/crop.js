import { W, H, geometry, layerBox, bounds, clamp, inset, inside } from './model.js';

export const outputScale = 2;
const pageCorners = [
  { x: 0, y: 0 },
  { x: W, y: 0 },
  { x: W, y: H },
  { x: 0, y: H },
];

// Clip a convex polygon to one half-plane in the source image.
function clip(points, axis, boundary, sign) {
  const result = [];
  let previous = points.at(-1);
  for (const point of points) {
    const a = (previous[axis] - boundary) * sign;
    const b = (point[axis] - boundary) * sign;
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      result.push({ x: previous.x + t * (point.x - previous.x), y: previous.y + t * (point.y - previous.y) });
    }
    if (b >= 0) result.push(point);
    previous = point;
  }
  return result;
}

export function cropPlan(layer, panel, page, assets) {
  if (layer.hidden || layer.opacity === 0 || layer.kind !== 'image') return null;
  const b = layerBox(layer, panel, assets);
  const { width, height } = assets.get(layer.asset);
  const radians = (layer.rotation * Math.PI) / 180;
  const cos = Math.cos(radians),
    sin = Math.sin(radians);
  const border = panel.node.stroke ?? page.stroke;
  let polygon = pageCorners;
  if (!layer.overflow) {
    // The outline covers the inside edge. Fall back to the outer polygon
    // for very thick borders on narrow, angled panels.
    const inner = inset(panel.points, border);
    polygon = inner.every((p) => inside(p, inner) && inside(p, panel.points)) ? inner : panel.points;
  }
  // Undo the exact transform used by renderLayer. A repeated asset can have
  // a different visible polygon in every panel, including split panels.
  let points = polygon.map((point) => {
    const x = point.x - b.cx,
      y = point.y - b.cy;
    return {
      x: (0.5 + ((layer.flipX ? -1 : 1) * (cos * x + sin * y)) / b.w) * width,
      y: (0.5 + ((layer.flipY ? -1 : 1) * (cos * y - sin * x)) / b.h) * height,
    };
  });
  for (const [axis, limit] of [
    ['x', width],
    ['y', height],
  ]) {
    points = clip(clip(points, axis, 0, 1), axis, limit, -1);
  }
  if (points.length < 3) return null;
  const box = bounds(points);
  if (box.w < 1e-7 || box.h < 1e-7) return null;
  const x0 = Math.floor(Math.max(0, box.x)),
    y0 = Math.floor(Math.max(0, box.y));
  const x1 = Math.ceil(Math.min(width, box.x + box.w)),
    y1 = Math.ceil(Math.min(height, box.y + box.h));
  const w = x1 - x0,
    h = y1 - y0;
  const placement = {
    x: (x0 * b.w) / width,
    y: (y0 * b.h) / height,
    w: (w * b.w) / width,
    h: (h * b.h) / height,
  };
  const size = [
    Math.min(w, Math.ceil(placement.w * outputScale)),
    Math.min(h, Math.ceil(placement.h * outputScale)),
  ];
  const mask = points.map((p) => [clamp((p.x - x0) / w, 0, 1), clamp((p.y - y0) / h, 0, 1)]);
  let area = 0;
  for (let i = 0; i < mask.length; i++) {
    const [x, y] = mask[i],
      [u, v] = mask[(i + 1) % mask.length];
    area += x * v - y * u;
  }
  if (Math.abs(area) < 1e-10) return null;
  // A rectangular crop only needs the source box, including fractional edges.
  const rectangular =
    points.every(
      (p) =>
        (Math.abs(p.x - box.x) < 1e-6 || Math.abs(p.x - box.x - box.w) < 1e-6) &&
        (Math.abs(p.y - box.y) < 1e-6 || Math.abs(p.y - box.y - box.h) < 1e-6)
    ) && points.length === 4;
  const spec = { box: [x0, y0, x1, y1], size };
  if (!rectangular) spec.mask = mask;
  const whole = rectangular && size[0] === width && size[1] === height;
  return { placement, spec, whole };
}

export function pageCrops(page, assets) {
  const crops = new Map();
  for (const panel of geometry(page).panels) {
    for (const layer of panel.node.layers) {
      const plan = cropPlan(layer, panel, page, assets);
      if (plan) crops.set(layer.id, { ...plan, asset: assets.get(layer.asset) });
    }
  }
  return crops;
}
