import { W, H, geometry, interleave, inset, layerBox, isFX, hasTail, clamp } from './model.js';

export const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export const points = (path) => path.map((p) => p.x + ',' + p.y).join(' ');
export const icon = (name, size = 18) =>
  `<svg aria-hidden="true" class="icon" width="${size}" height="${size}"><use href="/static/icons.svg#${name}"/></svg>`;
export const source = (asset) => asset.url || '/media/' + asset.id;
export const thumb = (asset) => source(asset) + (asset.url ? '' : '?thumb');
const pen = document.createElement('canvas').getContext('2d');

function words(layer, w, h) {
  if (!layer.text) return '';
  const fx = isFX(layer);
  const font = layer.font;
  let size = layer.size;
  const lines = layer.text.split('\n');
  pen.font = size + 'px ' + font;
  const desired = Math.max(...lines.map((s) => pen.measureText(s).width), 1);
  const width =
    w *
    (layer.kind === 'shout'
      ? 0.55
      : hasTail(layer)
        ? 0.73
        : layer.kind === 'pow' || layer.kind === 'bam'
          ? 0.61
          : 0.88);
  const height = h * (fx ? 0.75 : 0.77);
  size *= Math.min(1, width / desired, height / (lines.length * 1.07));
  const outline = fx
    ? `stroke="${layer.line}" stroke-width="${size * 0.106}" stroke-linejoin="round" paint-order="stroke fill"`
    : '';
  const text = lines
    .map(
      (line, i) =>
        `<text x="${w / 2}" y="${h / 2 + (i - (lines.length - 1) / 2) * size * 1.07 + size * (font === 'Bangers' ? 0.36 : 0.33)}">${esc(line)}</text>`
    )
    .join('');
  return `<g font-family="${font},sans-serif" font-size="${size}" text-anchor="middle" fill="${layer.color}" ${outline}>
    ${fx ? `<g transform="translate(-3 5)" fill="${layer.line}">${text}</g>` : ''}${text}</g>`;
}
function ray(t, rx, ry, cx, cy) {
  return { x: cx + Math.cos(t) * rx, y: cy + Math.sin(t) * ry };
}
export function vector(layer) {
  const { kind, w, h, spikes: n } = layer,
    cx = w / 2;
  const tall = hasTail(layer) ? h * 0.78 : h,
    cy = tall / 2,
    tx = layer.tail * w;
  let shape = '';
  if (kind === 'speed') {
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n;
      const factor = 0.48 + 0.22 * Math.sin(i * 5.2);
      shape += `<polygon stroke="none" points="${points([ray(a - 0.029, cx, cy, cx, cy), ray(a, cx * factor, cy * factor, cx, cy), ray(a + 0.029, cx, cy, cx, cy)])}"/>`;
    }
  } else if (['pow', 'bam', 'shout'].includes(kind)) {
    const outer = Array.from({ length: n * 2 }, (_, i) => {
      const factor = i % 2 ? 0.63 + 0.05 * Math.sin(i * 3.8) : 0.93 + 0.07 * Math.cos(i * 7);
      return ray(
        ((i - (kind === 'bam' ? 0.5 : 0)) * Math.PI) / n,
        (cx - 6) * factor,
        (cy - 6) * factor,
        cx,
        cy
      );
    });
    const polygon = `<polygon points="${points(outer)}"/>`;
    shape = `<g fill="${layer.line}" transform="translate(-3 4)">${polygon}</g>${polygon}`;
  } else if (kind === 'thought') {
    const pos = (i) => ray((i * Math.PI) / 7, cx - 22, cy - 18, cx, cy);
    const start = pos(0);
    let d = `M${start.x} ${start.y}`;
    for (let i = 0; i < 14; i++) {
      const a = ray(((i + 0.5) * Math.PI) / 7, cx + 9, cy + 12, cx, cy),
        b = pos(i + 1);
      d += ` Q${a.x} ${a.y} ${b.x} ${b.y}`;
    }
    shape = `<path d="${d}Z"/><circle cx="${tx * 0.75 + cx * 0.25}" cy="${h * 0.835}" r="12"/><circle cx="${tx}" cy="${h - 10}" r="7"/>`;
  } else if (hasTail(layer)) {
    const base = clamp((tx + cx) / 2, w * 0.33, w * 0.67);
    if (kind === 'round') {
      shape = `<path d="M26 4 H${w - 26} q22 0 22 22 V${tall - 26} q0 22 -22 22 H${base + 20} L${tx} ${h - 5} L${base - 20} ${tall - 4} H26 q-22 0 -22 -22 V26 q0 -22 22 -22Z"/>`;
    } else {
      const angle = Math.acos((base - cx) / (cx - 4));
      const a = ray(angle + 0.16, cx - 4, cy - 4, cx, cy),
        b = ray(angle - 0.16, cx - 4, cy - 4, cx, cy);
      shape = `<path ${kind === 'whisper' ? 'stroke-dasharray="10 7"' : ''} d="M${a.x} ${a.y} A${cx - 4} ${cy - 4} 0 1 1 ${b.x} ${b.y} L${tx} ${h - 5}Z"/>`;
    }
  } else if (kind === 'narrator') {
    shape = `<rect x="4" y="4" width="${w - 8}" height="${h - 8}"/>`;
  }
  return `<g fill="${kind === 'speed' ? layer.color : layer.fill}" stroke="${layer.line}" stroke-width="5" stroke-linejoin="round">${shape}</g>${words(layer, w, tall)}`;
}
export function vectorSVG(layer) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layer.w} ${layer.h}">${vector(layer)}</svg>`;
}
function renderLayer(l, p, assets, small, crops) {
  const b = layerBox(l, p, assets);
  let art;
  if (l.kind === 'image') {
    const crop = crops?.get(l.id);
    if (crops && !crop) return '';
    const { x, y, w, h } = crop?.placement ?? { x: 0, y: 0, w: b.w, h: b.h };
    const url = crop?.url ?? (small ? thumb : source)(assets.get(l.asset));
    art = `<image href="${url}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none"/>`;
  } else art = `<g transform="scale(${l.scale})">${vector(l)}</g>`;
  return `<g data-layer="${l.id}" opacity="${l.opacity}" transform="translate(${b.cx} ${b.cy}) rotate(${l.rotation}) scale(${l.flipX ? -1 : 1} ${l.flipY ? -1 : 1}) translate(${-b.w / 2} ${-b.h / 2})">${art}</g>`;
}

// Both crops of a foreground layer must still paint above any overflow art
// behind them. Interleave sibling stacks without reordering either child's edits.
function paintStacks(node) {
  if (!node.children)
    return [node.layers.filter((l) => !l.hidden).map((layer) => ({ layer, source: layer.id }))];
  const stacks = node.children.flatMap(paintStacks);
  if (!node.pieces) return stacks;
  const [a, b] = stacks;
  return [interleave(node.pieces, a, b)];
}

export function art(page, assets, prefix, small = false, editor = false, crops) {
  let under = '';
  const over = new Map();
  for (const stack of paintStacks(page.tree)) {
    let aboveBorder = false;
    for (const { layer } of stack) {
      if (layer.overflow) aboveBorder = true;
      if (aboveBorder) over.set(layer.id, '');
    }
  }
  const { panels } = geometry(page);
  for (const [index, p] of panels.entries()) {
    const id = prefix + index;
    const polygon = `<polygon points="${points(p.points)}" `;
    const stroke = p.node.stroke ?? page.stroke;
    const layers = p.node.layers.filter((l) => !l.hidden);
    const first = layers.findIndex((l) => over.has(l.id));
    const boundary = first === -1 ? layers.length : first;
    under += `<defs><clipPath id="${id}">${polygon}/></clipPath></defs>
      <g clip-path="url(#${id})" data-panel="${index}">${polygon}fill="${page.paper}"/>
      ${layers
        .slice(0, boundary)
        .map((l) => renderLayer(l, p, assets, small, crops))
        .join('')}
      ${polygon}fill="none" stroke="${p.node.ink || page.ink}" stroke-width="${stroke * 2}"/></g>`;
    if (editor && !p.node.layers.length) {
      under += `<g transform="translate(${p.cx} ${p.cy})" pointer-events="none" fill="none" stroke="#abaaba" stroke-width="4">
        <rect x="-26" y="-22" width="52" height="44" rx="7"/><circle cx="-10" cy="-8" r="4"/><path d="M-22 20 L6 -6 L25 13"/></g>`;
    }
    // Preserve stack order even if a clipped layer sits above an overflow layer.
    if (first !== -1) {
      under += `<defs><clipPath id="${id}i"><polygon points="${points(inset(p.points, stroke))}"/></clipPath></defs>`;
      for (const l of layers.slice(boundary)) {
        const content = renderLayer(l, p, assets, small, crops);
        over.set(l.id, l.overflow ? content : `<g clip-path="url(#${id}i)">${content}</g>`);
      }
    }
  }
  return `<rect width="${W}" height="${H}" fill="${page.paper}"/>${under}${[...over.values()].join('')}`;
}
export function pageSVG(page, assets, prefix, small = false, crops) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${art(page, assets, prefix, small, false, crops)}</svg>`;
}
export function layoutSVG(page) {
  return `<svg viewBox="0 0 ${W} ${H}">${geometry(page)
    .panels.map(
      (p) =>
        `<polygon points="${points(p.points)}" stroke="currentColor" stroke-width="30" fill="currentColor" fill-opacity=".1"/>`
    )
    .join('')}</svg>`;
}
