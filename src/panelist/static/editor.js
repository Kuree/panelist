import {
  W,
  H,
  uid,
  copy,
  clamp,
  layouts,
  geometry,
  valid,
  inside,
  snapAngle,
  snapTravel,
  moveCut,
  angleOf,
  length,
  layerBox,
  snapBox,
  ensureChapters,
  imageIds,
  fileImages,
  demo,
  starter,
  updateSample,
  series,
  issue,
  newPage,
  applyLayout,
  leaves,
  divide,
  duplicatePage,
  canRestoreSplit,
  restoreSplit,
  pairedCut,
  mergePair,
  picture,
  element,
  elements,
  hasTail,
} from './model.js';
import { esc, icon, thumb, points, art, pageSVG, layoutSVG, vectorSVG } from './render.js';
import { chapterForm, organizeImages, removeChapter } from './organizer.js';
import { downloadComic, downloadElement } from './export.js';
import { EditHistory } from './history.js';

const $ = (selector) => document.querySelector(selector);
const view = $('#viewport'),
  paper = $('#paper'),
  drawing = $('#drawing'),
  handles = $('#handles'),
  dialog = $('#dialog'),
  menu = $('#menu'),
  inspector = $('#inspector');
const accent = '#7043ff';
const ramNotice = 'Saved in RAM only. Edits and imported images disappear when the server stops.';
let doc,
  revision,
  assets,
  workspaceId = 'disk',
  memory = false,
  dirty = false,
  saving = false,
  conflict = false,
  saveTimer,
  toastTimer;
let pi = 0,
  li = -1,
  tab = 'Images',
  tool = 'select',
  pageMode = false,
  list = false,
  folder = '',
  scope = 'all',
  query = '',
  zoom = 0,
  scale = 1;
let pan = { x: 0, y: 0 },
  drag,
  guides = [],
  targetPanel = -1,
  space = false,
  payload,
  controlStart,
  previewIndex = -1;
let timeline, nudgeStart;
const book = () => doc.series[doc.current];
const issueNow = () => book().issues[book().current];
const pages = () => issueNow().pages;
const page = () => pages()[issueNow().current];
const currentChapter = () => issueNow().chapters.find((c) => c.id === page().chapter);
const libraryTarget = () => ({ chapter: currentChapter(), page: page(), panel: active().node })[scope];
const organizerContext = () => ({ issue: issueNow(), assets, labelPage, change, modal, resetView });
const panels = () => geometry(page()).panels;
const active = () => panels()[pi];
const layers = () => active().node.layers;
const layer = () => layers()[li];
const labelPage = (i) => (pages()[i].cover ? 'Cover' : 'Page ' + (i + (pages()[0].cover ? 0 : 1)));
const layerName = (l) => (l.kind === 'image' ? assets.get(l.asset).name : elements[l.kind][0]);
const rect = (el) => el.getBoundingClientRect();
const svgButton = (action, name, title, cls = '', size = 18) =>
  `<button class="square ${cls}" data-action="${action}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name, size)}</button>`;
const btn = (action, name, text, cls = 'btn') =>
  `<button class="${cls}" data-action="${action}">${name ? icon(name, 17) : ''}${esc(text)}</button>`;
const line = '<i class="divider"></i>';
const hr = '<hr>';
const on = (condition) => (condition ? ' active' : '');
const msg = (text, ms = 2700) => {
  clearTimeout(toastTimer);
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => ($('#toast').hidden = true), ms);
};

function status(text, ic = 'cloud-check') {
  $('#save').innerHTML = (memory ? '<b>RAM</b>' : '') + icon(ic, 17) + '<span>' + esc(text) + '</span>';
  $('#save').classList.toggle('danger', ic === 'circle-alert');
  $('#save').title = conflict
    ? 'The workspace changed. Click for details.'
    : dirty
      ? 'Save now'
      : memory
        ? ramNotice
        : 'All changes saved on this server';
}
function touch() {
  dirty = true;
  if (conflict) return;
  status('Saving…', 'cloud-upload');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 360);
}
async function save() {
  if (conflict) return msg('The server workspace changed. Export your changes before reloading.', 5800);
  if (!dirty || saving) return;
  saving = true;
  dirty = false;
  try {
    // A pending autosave can fire while a new divider is being dragged.
    // Save only the last committed composition with its matching history.
    const committed = drag?.before.doc ?? doc;
    const body = JSON.stringify({ revision, document: { ...committed, editHistory: timeline.serialize() } });
    const res = await fetch('/api/workspace', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Panelist-Workspace': workspaceId },
      body,
      keepalive: body.length < 16000,
    });
    if (res.status === 409) conflict = true;
    if (res.status === 413) {
      dirty = true;
      status('Save too large', 'circle-alert');
      msg('The server could not save this workspace. Undo the last change or export before closing.', 6500);
      return;
    }
    if (!res.ok) throw Error();
    revision = (await res.json()).revision;
    if (!dirty) status('Saved');
  } catch {
    dirty = true;
    status(conflict ? 'Save conflict' : 'Retry save', 'circle-alert');
    if (conflict) msg('The server workspace changed. Export your work before reloading.', 5700);
    else {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 5000);
    }
    return;
  } finally {
    saving = false;
  }
  if (dirty) save();
}
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) save();
});
window.addEventListener('beforeunload', (e) => {
  if (dirty || saving) {
    e.preventDefault();
    e.returnValue = true;
  }
});
const selection = () => ({
  series: doc.current,
  issue: book().current,
  page: issueNow().current,
  pi,
  li,
  pageMode,
});
const snapshot = () => timeline.begin(doc, selection());
function remember(before, label) {
  const location = [book().name, issueNow().name, labelPage(issueNow().current)].join(' · ');
  if (timeline.record(before, doc, selection(), label, location)) touch();
  showHistory();
}
function change(label, fn) {
  const before = snapshot();
  fn();
  remember(before, label);
  render();
}
function jumpHistory(destination) {
  if (drag) return;
  const oldPage = page().id;
  let result;
  try {
    result = timeline.jump(doc, destination);
  } catch {
    msg('This history step could not be restored. Your work is unchanged.');
    return;
  }
  if (!result) return;
  doc = result.doc;
  ({ pi, li, pageMode } = result.selection);
  controlStart = nudgeStart = null;
  if (oldPage !== page().id) {
    zoom = 0;
    pan = { x: 0, y: 0 };
  }
  tool = 'select';
  menu.hidden = true;
  touch();
  render();
}
function showHistory() {
  const { entries, cursor } = timeline;
  for (const [name, entry, keys] of [
    ['Undo', entries[cursor - 1], 'Ctrl/⌘ Z'],
    ['Redo', entries[cursor], 'Ctrl/⌘ Shift Z'],
  ]) {
    const button = $('[data-action=' + name.toLowerCase() + ']');
    button.disabled = !entry;
    button.title = name + (entry ? ' ' + entry.label : '') + ' (' + keys + ')';
  }
  $('[data-action=history]').title =
    'Edit history · ' + cursor + ' to undo · ' + (entries.length - cursor) + ' to redo';
}
function historyMenu(anchor) {
  const { entries, cursor } = timeline;
  // Keep the full scroll range but build only nearby buttons, even at 1,000 edits.
  const count = entries.length + 1,
    rowHeight = 54;
  function row(index) {
    const entry = entries[index - 1] ?? { label: 'Starting point', location: 'Oldest available state' };
    const current = cursor === index,
      future = index > cursor;
    return `<button data-action="jump:${index}" style="top:${(entries.length - index) * rowHeight}px" class="${current ? 'current' : future ? 'future' : ''}" aria-current="${current ? 'step' : 'false'}">
     ${icon(current ? 'check' : future ? 'redo-2' : 'undo-2', 16)}
     <span class="historyLabel"><strong class="cut">${esc(entry.label)}</strong><small class="cut">${esc(entry.location)}</small></span>
     ${current ? '<span class="here">Current</span>' : ''}</button>`;
  }
  menu.innerHTML = `<div class="historyMenu"><div class="between"><h3>Edit history</h3><span class="muted small">${cursor} undo · ${entries.length - cursor} redo</span></div>
      ${entries.length ? `<div class="steps"><div class="historyRows" style="height:${count * rowHeight}px;--row-height:${rowHeight}px"></div></div>` : '<p class="help">Your edits will appear here.</p>'}</div>`;
  placeMenu(rect(anchor));
  if (!entries.length) return;
  const steps = menu.querySelector('.steps'),
    rows = steps.firstElementChild;
  const visible = Math.ceil(steps.clientHeight / rowHeight);
  let start = -1;
  function update() {
    const next = Math.max(0, Math.floor(steps.scrollTop / rowHeight) - 4);
    if (start === next) return;
    start = next;
    const end = Math.min(count, start + visible + 9);
    const focused = rows.contains(document.activeElement);
    rows.innerHTML = Array.from({ length: end - start }, (_, i) => row(entries.length - start - i)).join('');
    if (focused) steps.focus({ preventScroll: true });
  }
  steps.scrollTop = (entries.length - cursor) * rowHeight - (steps.clientHeight - rowHeight) / 2;
  update();
  steps.tabIndex = -1;
  rows.querySelector('.current')?.focus({ preventScroll: true });
  steps.addEventListener('scroll', update);
  steps.addEventListener('keydown', (e) => {
    const offset =
      e.target === steps
        ? Math.floor(steps.scrollTop / rowHeight)
        : entries.length - Number(e.target.dataset.action?.split(':')[1]);
    const next = {
      ArrowDown: offset + 1,
      ArrowUp: offset - 1,
      PageDown: offset + visible,
      PageUp: offset - visible,
      Home: 0,
      End: count - 1,
    }[e.key];
    if (!Number.isFinite(next)) return;
    e.preventDefault();
    e.stopPropagation();
    const index = clamp(next, 0, count - 1);
    const top = index * rowHeight;
    if (top < steps.scrollTop) steps.scrollTop = top;
    else if (top + rowHeight > steps.scrollTop + steps.clientHeight)
      steps.scrollTop = top + rowHeight - steps.clientHeight;
    update();
    rows.querySelector(`[data-action="jump:${entries.length - index}"]`).focus({ preventScroll: true });
  });
}
function header() {
  document.title = book().name + ' · ' + issueNow().name + ' — Panelist' + (memory ? ' (RAM only)' : '');
  $('#breadcrumbs').innerHTML = [
    ['series', book().name],
    ['issues', issueNow().name],
    ['chapters', currentChapter()?.name || 'Chapters'],
  ]
    .map(
      ([key, name]) =>
        `<button data-action="${key}" title="${esc(name)}"><span class="cut">${esc(name)}</span>${icon('chevron-down', 15)}</button>`
    )
    .join('<span class="slash">/</span>');
  $('#actions').innerHTML =
    svgButton('undo', 'undo-2', 'Undo (Ctrl Z)') +
    svgButton('redo', 'redo-2', 'Redo (Ctrl Shift Z)') +
    svgButton('history', 'history', 'Edit history') +
    line +
    btn('preview', 'eye', 'Preview') +
    btn('export', 'download', 'Export', 'btn primary');
  showHistory();
}
function toolbar() {
  const toolBtn = (name, ic, title, cls = '') =>
    svgButton('tool:' + name, ic, title, cls + on(tool === name), 19);
  $('#toolbar').innerHTML =
    '<div class="toolgroup">' +
    toolBtn('select', 'mouse-pointer-2', 'Select and move (V)', 'cursor') +
    toolBtn('hand', 'hand', 'Pan (H or hold Space)') +
    toolBtn('shape', 'vector-square', 'Edit panel shapes (P)') +
    '</div>' +
    line +
    '<div class="toolgroup inserts">' +
    svgButton('add:text', 'type', 'Add text (T)', '', 20) +
    svgButton('bubble', 'message-circle', 'Speech bubbles and narration', '', 19) +
    svgButton('fx', 'zap', 'Comic effects', '', 19) +
    '</div><span class="inserts">' +
    line +
    '</span>' +
    svgButton(
      'snap',
      'magnet',
      doc.snap ? 'Snap to guides and 0°, 30°, 45°, 60°, 90° · Alt to bypass' : 'Enable snapping',
      on(doc.snap),
      18
    ) +
    line +
    '<div class="toolgroup">' +
    svgButton('out', 'minus', 'Zoom out', 'zoomBtn', 16) +
    `<button data-action="zoom" class="zoom" title="Zoom level">${Math.round(scale * 100)}%${icon('chevron-down', 13)}</button>` +
    svgButton('in', 'plus', 'Zoom in', 'zoomBtn', 16) +
    '</div>' +
    svgButton('fit', 'maximize', 'Fit page (0)', 'fit', 17);
  view.classList.toggle('hand', space || tool === 'hand');
}
function fit() {
  const sideTools = landscape.matches;
  const top = sideTools ? 12 : view.clientHeight < 535 ? 65 : 82,
    bottom = sideTools ? 12 : view.clientHeight < 535 ? 14 : 24,
    left = sideTools ? 80 : 23,
    right = sideTools ? 16 : 23;
  scale =
    zoom ||
    Math.max(0.01, Math.min((view.clientWidth - left - right) / W, (view.clientHeight - top - bottom) / H));
  paper.style.width = W * scale + 'px';
  paper.style.height = H * scale + 'px';
  paper.style.left = (view.clientWidth + left - right - W * scale) / 2 + pan.x + 'px';
  paper.style.top = (view.clientHeight + top - bottom - H * scale) / 2 + pan.y + 'px';
}
function showPages() {
  const current = issueNow().current;
  $('#pages').innerHTML =
    svgButton('prev', 'chevron-left', 'Previous page') +
    '<div id="pageList">' +
    pages()
      .map(
        (p, i) =>
          `<button class="pageItem ${i === current ? 'current' : ''}" data-action="page:${i}" aria-label="${labelPage(i)}" title="${esc(issueNow().chapters.find((c) => c.id === p.chapter)?.name || 'Cover')} · ${labelPage(i)} · Right-click for options" draggable="${!p.cover}">
      <span class="sheet">${pageSVG(p, assets, 'mini' + i + '-', true)}</span>${p.cover ? 'Cover' : labelPage(i).slice(5)}</button>`
      )
      .join('') +
    `<button class="pageItem add" data-action="newPage" title="Add page"><span class="sheet">${icon('plus', 20)}</span>Add</button></div>` +
    svgButton('next', 'chevron-right', 'Next page');
  $('[data-action=prev]').disabled = current === 0;
  $('[data-action=next]').disabled = current === pages().length - 1;
  revealPage();
}
function revealPage() {
  const list = $('#pageList');
  if (list.scrollWidth > list.clientWidth || list.scrollHeight > list.clientHeight)
    $('.pageItem.current').scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function library() {
  $('#tabs').innerHTML = [
    ['Images', 'images'],
    ['Layouts', 'layout-template'],
    ['Elements', 'shapes'],
  ]
    .map(
      ([name, ic]) =>
        `<button role="tab" aria-selected="${name === tab}" class="${name === tab ? 'chosen' : ''}" data-action="tab:${name}">${icon(ic, 21)}${name}</button>`
    )
    .join('');
  const content = $('#libraryContent'),
    scroll = content.querySelector('.scroll,#libraryGrid')?.scrollTop || 0;
  if (tab === 'Images') {
    if (scope === 'chapter' && !currentChapter()) scope = 'page';
    content.innerHTML = `<div class="top">
      <div class="between"><div class="row"><h2>Image library</h2><span class="count" id="assetCount"></span></div>
      <div class="row switchView">${svgButton('grid', 'layout-grid', 'Grid view', 'small' + on(!list), 16)}${svgButton('list', 'list', 'List view', 'small' + on(list), 17)}</div></div>
      <div class="row import">${btn('folder', 'folder-plus', 'Import folder', '')}${svgButton('imports', 'chevron-down', 'More import options', '', 16)}</div>
      <div class="search">${icon('search', 16)}<input type="search" id="search" aria-label="Search images" value="${esc(query)}" placeholder="Search images...">${svgButton('filter', 'sliders-horizontal', 'Filter by folder', 'small' + on(folder), 16)}</div>
      ${folder ? `<button class="pill" data-action="clearFilter">${esc(folder)}${icon('x', 12)}</button>` : ''}<div class="scopeRow"><div class="scopes">${['all', 'chapter', 'page', 'panel'].map((key) => `<button data-action="scope:${key}" class="${on(scope === key)}" ${key === 'chapter' && !currentChapter() ? 'disabled' : ''}>${key}</button>`).join('')}</div>
      ${svgButton('organize', 'folder-input', 'Organize images by chapter, page or panel', 'small', 17)}</div>
    </div><div id="libraryGrid"></div>`;
    $('#search').oninput = (e) => {
      query = e.target.value;
      assetGrid();
    };
    assetGrid();
  } else if (tab === 'Layouts') {
    content.innerHTML = `<div class="scroll"><h3 class="sectionTitle">Page layouts</h3><div class="grid">${Object.entries(
      layouts
    )
      .map(
        ([key, [name]]) =>
          `<button class="template${on(page().layout === key)}" data-action="layout:${key}">${layoutSVG({ ...newPage(key), gap: 65, margin: 27 })}${name}</button>`
      )
      .join('')}</div>
      <p class="help">Apply a layout, then use Edit shape to move its shared edges.</p></div>`;
  } else {
    content.innerHTML =
      '<div class="scroll">' +
      [
        ['Speech & narration', ['speech', 'thought', 'shout', 'whisper', 'round', 'narrator']],
        ['Comic effects', ['pow', 'bam', 'speed', 'sound']],
        ['Lettering', ['text', 'title']],
      ]
        .map(
          ([heading, kinds]) =>
            `<h3 class="sectionTitle">${heading}</h3><div class="grid">${kinds
              .map(
                (k) => `<button class="asset element" draggable="true" data-action="add:${k}">
      <span class="thumb">${vectorSVG(element(k))}</span><span class="cut">${elements[k][0]}</span></button>`
              )
              .join('')}</div>`
        )
        .join('') +
      '</div>';
  }
  content.querySelector('.scroll,#libraryGrid').scrollTop = scroll;
  $('#libraryFooter').innerHTML =
    btn('shortcuts', 'keyboard', 'Shortcuts', 'shortcut') +
    svgButton('help', 'circle-help', 'How to use Panelist', 'small', 17);
}
function assetGrid() {
  const target = libraryTarget();
  const ids = target ? imageIds(issueNow(), target) : null;
  const filtered = [...assets.values()].filter(
    (a) =>
      (!ids || ids.has(a.id)) &&
      (!folder || folder === a.folder) &&
      a.name.toLowerCase().includes(query.toLowerCase())
  );
  $('#assetCount').textContent = filtered.length;
  $('#libraryGrid').className = list ? 'list' : 'grid';
  $('#libraryGrid').innerHTML =
    filtered
      .map(
        (
          a
        ) => `<button class="asset" draggable="true" data-action="image:${a.id}" title="${esc(a.name)} · ${a.width} × ${a.height}">
    <span class="thumb ${a.alpha ? 'checker' : ''}"><img loading="lazy" src="${thumb(a)}" alt="">${a.id === 'rider' && !list ? '<span class="badge">Overflow</span>' : ''}</span><span class="cut">${esc(a.name)}</span></button>`
      )
      .join('') ||
    (ids && !folder && !query
      ? '<div class="empty">No images here yet.<br><button class="accent" data-action="organize">Organize images</button></div>'
      : '<p class="empty">No matching images</p>');
}
function draw() {
  drawing.innerHTML = art(page(), assets, 'main', false, true);
  overlay();
}
function angleGuide(a, b, angle) {
  const acute = Math.abs(angle) % 180;
  const label = Math.min(acute, 180 - acute);
  const x = clamp((a.x + b.x) / 2, 24 / scale, W - 24 / scale);
  const y = clamp((a.y + b.y) / 2 - 19 / scale, 14 / scale, H - 14 / scale);
  return `<line x1="${a.x}" x2="${b.x}" y1="${a.y}" y2="${b.y}" stroke="#ee2c9b" stroke-width="${2 / scale}"/>
    <g transform="translate(${x} ${y}) scale(${1 / scale})" data-angle="${label}"><rect x="-19" y="-10" width="38" height="20" rx="5" fill="#b51772"/>
    <text text-anchor="middle" y="4" font-size="12" font-weight="600" fill="#fff">${label}°</text></g>`;
}
function overlay() {
  const { panels: all, cuts } = geometry(page()),
    r = 4.7 / scale,
    sw = 2 / scale;
  const dot = (p, attr = '') =>
    `<circle cx="${p.x}" cy="${p.y}" r="${r}" stroke="${accent}" stroke-width="${sw}" fill="white" ${attr}/>`;
  const poly = (p, color = 'none') =>
    `<polygon points="${points(p.points)}" fill="${color}" stroke="${accent}" stroke-width="${sw}"/>`;
  const p = all[pi],
    l = layer();
  let html = '';
  if (targetPanel >= 0) html = poly(all[targetPanel], '#7144ff40');
  else if (tool === 'shape') {
    html = cuts
      .map(({ p, q, node }, i) => {
        const a = `x1="${p.x}" x2="${q.x}" y1="${p.y}" y2="${q.y}"`;
        return (
          `<line ${a} stroke="${accent}" stroke-width="${sw}"/>
        <line ${a} class="control cut-${node.axis}" data-cut="${i}" stroke="transparent" stroke-width="${16 / scale}"/>` +
          dot(p, `class="control" data-cut="${i}" data-end="a"`) +
          dot(q, `class="control" data-cut="${i}" data-end="b"`)
        );
      })
      .join('');
  } else if (!pageMode && tool === 'select') {
    if (!l || (l.kind === 'image' && !l.overflow) || l.hidden) {
      html = poly(p) + p.points.map((pt) => dot(pt, 'class="control" data-corner="1"')).join('');
    } else {
      const b = layerBox(l, p, assets);
      const corners = [
        { x: b.x, y: b.y },
        { x: b.x + b.w, y: b.y },
        { x: b.x + b.w, y: b.y + b.h },
        { x: b.x, y: b.y + b.h },
      ];
      html = `<g transform="rotate(${l.rotation} ${b.cx} ${b.cy})">
        <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" stroke="${accent}" stroke-width="${sw}" fill="none"/>
        ${corners.map((pt) => dot(pt, 'class="control resize" data-resize="true"')).join('')}
        <g transform="translate(${b.cx} ${b.y}) scale(${1 / scale})" stroke="${accent}" stroke-width="1.8">
          <path d="M0 0 V-16"/><circle class="control" data-rotate="true" cx="0" cy="-24" r="10" fill="white"><title>Rotate · Alt for free rotation</title></circle>
          <path d="M4 -24 A4.5 4.5 0 1 1 2 -28 L3 -31 M2 -28 L-1 -27" stroke-linecap="round" fill="none" pointer-events="none"/>
        </g></g>`;
    }
  }
  for (const { ax, pos } of guides)
    html += `<line x1="${ax === 'x' ? pos : 0}" y1="${ax === 'y' ? pos : 0}" x2="${ax === 'x' ? pos : W}" y2="${ax === 'y' ? pos : H}" stroke="#ee2c9b" stroke-width="${1.3 / scale}" />`;
  if (drag?.angle != null) {
    if (drag.type === 'cut') {
      const cut = cuts.find((c) => c.node === drag.cut.node);
      if (cut) html += angleGuide(cut.p, cut.q, drag.angle);
    } else if (drag.type === 'move') {
      const b = layerBox(l, p, assets);
      html += angleGuide(drag.center, { x: b.cx, y: b.cy }, drag.angle);
    } else if (drag.type === 'rotate') {
      html += angleGuide(drag.center, drag.at, drag.angle);
    }
  }
  handles.innerHTML = html;
}
function render() {
  pi = clamp(pi, 0, panels().length - 1);
  li = clamp(li, -1, layers().length - 1);
  header();
  fit();
  toolbar();
  library();
  draw();
  showPages();
  properties();
}

function range(name, key, value, min, max, unit = '', step = 1) {
  const attrs = `data-prop="${key}" aria-label="${name}" value="${value}" min="${min}" max="${max}" step="${step}"`;
  return `<label class="range"><span>${name}</span><input type="range" ${attrs} style="--pct:${((value - min) * 100) / (max - min)}%"><span class="number"><input type="number" ${attrs}>${unit}</span></label>`;
}
function color(name, key, value) {
  return `<label class="color"><input type="color" value="${value}" data-prop="${key}" aria-label="${name}">${name}</label>`;
}
function section(title, content, right = '') {
  return `<section class="prop"><div class="between"><h3>${title}</h3>${right}</div>${content}</section>`;
}
function toggle(name, key, value, desc) {
  return `<label class="between toggle" title="${desc}"><span>${name}</span><input type="checkbox" data-prop="${key}" ${value ? 'checked' : ''} aria-label="${name}"></label>`;
}
function mini(l) {
  if (l.kind !== 'image') return `<span class="mini">${vectorSVG(l)}</span>`;
  const a = assets.get(l.asset);
  return `<span class="mini ${a.alpha ? 'checker' : ''}"><img src="${thumb(a)}" alt=""></span>`;
}
function layerSection() {
  const rows = layers()
    .map(
      (l, i) => `<div class="layer${on(i === li)}" data-index="${i}" draggable="true">
      ${icon('grip-vertical', 15)}${mini(l)}<span class="cut" title="${esc(layerName(l))}">${esc(layerName(l))}</span>
      ${svgButton('hide:' + i, l.hidden ? 'eye-off' : 'eye', l.hidden ? 'Show layer' : 'Hide layer', 'small', 16)}
      ${svgButton('layerMenu:' + i, 'ellipsis', 'Layer options', 'small', 16)}</div>`
    )
    .reverse()
    .join('');
  return section(
    'Layers',
    `<div id="layerList">${rows || btn('choose', 'plus', 'Add a layer', 'btn wide')}</div>`,
    svgButton('addLayer', 'plus', 'Add layer', 'small', 18)
  );
}
function lettering(l) {
  const options = Object.entries(elements)
    .map(([key, [name]]) => `<option value="${key}" ${key === l.kind ? 'selected' : ''}>${name}</option>`)
    .join('');
  return section(
    'Element',
    `<div class="stack">
      <select data-prop="kind" aria-label="Element shape">${options}</select>
      ${
        l.kind === 'speed'
          ? ''
          : `<textarea data-prop="text" rows="2" aria-label="Lettering" placeholder="Enter text" maxlength="500">${esc(l.text)}</textarea>
      <div class="row"><select data-prop="font" aria-label="Font">${['Comic', 'Bangers', 'Inter'].map((s) => `<option ${l.font === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <input type="number" data-prop="size" min="8" max="500" value="${l.size}" aria-label="Text size"></div>`
      }
      <div class="row swatches">${color(l.kind === 'speed' ? 'Rays' : 'Text', 'color', l.color)}
      ${['text', 'speed', 'sound', 'title'].includes(l.kind) ? '' : color('Fill', 'fill', l.fill)}
      ${['text', 'speed'].includes(l.kind) ? '' : color('Line', 'line', l.line)}</div>
      ${hasTail(l) ? range('Tail', 'tail', Math.round(l.tail * 100), 0, 100, '%') : ''}
      ${['pow', 'bam', 'shout', 'speed'].includes(l.kind) ? range('Points', 'spikes', l.spikes, 6, 48) : ''}
      ${range('Width', 'w', l.w, 60, 1000)}${range('Height', 'h', l.h, 50, 700)}
      </div>`,
    svgButton('exportElement', 'download', 'Download element as SVG', 'small', 16)
  );
}
function transform(l) {
  return section(
    'Transform',
    `<div class="stack">
    ${
      l.kind === 'image'
        ? `<div class="row"><div class="seg"><button data-action="fill" class="${on(!l.frame && l.fit === 'fill')}">Fill</button><button data-action="contain" class="${on(!l.frame && l.fit === 'fit')}">Fit</button></div>
      ${svgButton('flipX', 'flip-horizontal-2', 'Flip horizontal', 'framed' + on(l.flipX))}${svgButton('flipY', 'flip-vertical-2', 'Flip vertical', 'framed' + on(l.flipY))}</div>`
        : ''
    }
    ${l.frame && l.kind === 'image' ? '<p class="help">Original framing kept. Fit or Fill reframes this panel only.</p>' : ''}
    ${range('Scale', 'scale', Math.round(l.scale * 100), 5, 400, '%')}
    ${range('Rotation', 'rotation', l.rotation, -180, 180, '°')}
    <div class="angles" aria-label="Rotation presets">${[0, 30, 45, 60, 90].map((angle) => `<button data-action="angle:${angle}" title="Rotate to ${angle}°" class="${on(l.rotation === angle)}">${angle}°</button>`).join('')}</div>
    ${range('Opacity', 'opacity', Math.round(l.opacity * 100), 0, 100, '%')}
    ${toggle('Allow overflow', 'overflow', l.overflow, 'Draw above panel borders and neighboring panels')}
  </div>`,
    svgButton('reset', 'rotate-ccw', 'Reset transform', 'small', 15)
  );
}
function panelSection(p) {
  const field = p.node.ink || page().ink;
  const pair = pairedCut(page().tree, p.node);
  const other = pair?.children.find((node) => node !== p.node);
  const shared = other?.layers.some(
    (l) => l.kind === 'image' && p.node.layers.some((item) => item.asset === l.asset)
  );
  return section(
    'Panel shape',
    `<div class="stack"><div class="between borderRow">
    <span>Border</span>${color(field.toUpperCase(), 'node.ink', field)}
    <span class="number"><input type="number" aria-label="Border width" data-prop="node.stroke" min="0" max="40" value="${p.node.stroke ?? page().stroke}">px</span></div>
    ${btn('tool:shape', 'vector-square', tool === 'shape' ? 'Done editing' : 'Edit shape', 'btn wide' + on(tool === 'shape'))}
    ${pair ? btn('merge', 'square', 'Merge adjacent pair', 'btn wide') : ''}
    ${shared ? `<p class="help">For images in both panels, Merge keeps Panel ${pi + 1}’s version.</p>` : ''}
    ${tool === 'shape' ? '<p class="help">Drag an endpoint to snap to 0°, 30°, 45°, 60° or 90°. Hold Alt to move freely.</p>' : ''}
    </div>`
  );
}
function properties() {
  controlStart = null;
  const l = layer(),
    p = active();
  const title = pageMode ? labelPage(issueNow().current) : 'Panel ' + (pi + 1);
  let html = `<div class="panelHeader"><div class="propHead between"><button data-action="panelMenu">${icon(pageMode ? 'file' : 'square-dashed', 19)}<h2>${title}</h2>${icon('chevron-down', 15)}</button>
      ${svgButton('pageMenu', 'ellipsis', 'Page options', '', 19)}</div>
      ${
        pageMode
          ? ''
          : `<div class="split" role="group" aria-label="Split panel">
        <span>Split panel</span>
        <button data-action="divide:x" title="Split vertically into two columns" aria-label="Split panel into columns">${icon('columns-2', 16)}Columns</button>
        <button data-action="divide:y" title="Split horizontally into two rows" aria-label="Split panel into rows">${icon('rows-2', 16)}Rows</button>
      </div>`
      }</div>`;
  if (pageMode) {
    html += section(
      'Page settings',
      `<div class="stack">
      ${range('Margin', 'page.margin', page().margin, 0, 148, 'px')}${range('Gutter', 'page.gap', page().gap, 0, 64, 'px')}
      ${range('Border', 'page.stroke', page().stroke, 0, 32, 'px')}
      <div class="row swatches">${color('Paper', 'page.paper', page().paper)}${color('Borders', 'page.ink', page().ink)}</div>
      ${btn('defaults', 'refresh-ccw', 'Apply borders to all panels')}${btn('tab:Layouts', 'layout-template', 'Change layout')}
      ${btn('back', 'square-dashed', 'Edit panel')}</div>`
    );
  } else {
    if (canRestoreSplit(page(), pairedCut(page().tree, p.node)))
      html += section(
        'Earlier split',
        `<p class="help">Rejoin the image across both panels and keep the divider. Overflow layers stay in place.</p>
      ${btn('restoreSplit', 'image', 'Restore split artwork', 'btn wide')}`
      );
    if (tool === 'shape') html += panelSection(p);
    html += layerSection();
    if (l) html += (l.kind === 'image' ? '' : lettering(l)) + transform(l);
    if (tool !== 'shape') html += panelSection(p);
    html += btn('pageSettings', 'settings-2', 'Page settings', 'pageSettings');
  }
  inspector.innerHTML = html;
}
function beginControl(e) {
  if (e.target.dataset.prop && !controlStart) controlStart = snapshot();
}
let altHeld = false;
window.addEventListener('keydown', (e) => (altHeld = e.altKey));
window.addEventListener('keyup', (e) => (altHeld = e.altKey));
window.addEventListener('blur', () => (altHeld = false));
inspector.addEventListener('pointerdown', (e) => {
  altHeld = e.altKey;
});
const controlNames = {
  text: 'Edit lettering',
  kind: 'Change element shape',
  font: 'Change font',
  size: 'Set text size',
  fill: 'Change fill color',
  color: 'Change text or ray color',
  line: 'Change outline color',
  tail: 'Move bubble tail',
  spikes: 'Set effect points',
  w: 'Resize element width',
  h: 'Resize element height',
  scale: 'Scale layer',
  rotation: 'Rotate layer',
  opacity: 'Set layer opacity',
  overflow: 'Change overflow',
  'node.stroke': 'Set panel border width',
  'node.ink': 'Change panel border color',
  'page.stroke': 'Set page border width',
  'page.ink': 'Change page borders',
  'page.paper': 'Change paper color',
  'page.margin': 'Set page margin',
  'page.gap': 'Set gutter width',
};
inspector.addEventListener('input', (e) => {
  const t = e.target,
    k = t.dataset.prop;
  if (!k || (t.type === 'number' && t.value === '')) return;
  beginControl(e);
  const [scope, local] = k.split('.');
  const obj = scope === 'page' ? page() : scope === 'node' ? active().node : layer();
  let val = t.type === 'checkbox' ? t.checked : t.value;
  if (t.type === 'number' || t.type === 'range') {
    val = clamp(Math.round(+t.value), +t.min, +t.max);
    if (k === 'rotation' && t.type === 'range' && doc.snap && !altHeld) {
      val = snapAngle(val) ?? val;
      t.value = val;
    }
    inspector.querySelectorAll('[data-prop="' + k + '"]').forEach((input) => {
      if (input !== t) input.value = val;
      input.style.setProperty('--pct', (100 * (val - t.min)) / (t.max - t.min) + '%');
    });
    if (['scale', 'opacity', 'tail'].includes(k)) val /= 100;
  }
  if (k === 'kind') {
    const next = element(val);
    if (obj.text !== elements[obj.kind][1] && obj.kind !== 'speed') next.text = obj.text;
    Object.assign(obj, next, { id: obj.id, x: obj.x, y: obj.y, scale: obj.scale, overflow: obj.overflow });
  } else {
    const last = obj[local || k];
    obj[local || k] = val;
    if (scope === 'page' && !valid(page())) obj[local] = last;
  }
  draw();
  remember(controlStart, controlNames[k] || 'Edit properties');
});
function commitControl() {
  if (!controlStart) return;
  controlStart = null;
  showPages();
  const t = document.activeElement,
    k = t?.dataset.prop;
  if (k === 'text' || k === 'size') return;
  if (k === 'kind' || t?.type === 'color' || t?.type === 'range' || t?.type === 'number') properties();
}
inspector.addEventListener('change', commitControl);
inspector.addEventListener('focusout', () => {
  controlStart = null;
});
function initialLayer() {
  const foreground = (l) => l.asset === 'rider' && l.overflow && !l.hidden;
  const rider = panels().findIndex((p) => p.node.layers.some(foreground));
  pi = Math.max(rider, 0);
  li = rider >= 0 ? layers().findIndex(foreground) : layers().length - 1;
}
function resetView() {
  initialLayer();
  zoom = 0;
  pan = { x: 0, y: 0 };
  pageMode = false;
  tool = 'select';
  inspector.scrollTop = 0;
}
function go(index) {
  if (index < 0 || index >= pages().length) return;
  issueNow().current = index;
  resetView();
  render();
}
function select(i, j) {
  pi = i;
  li = j ?? layers().length - 1;
  pageMode = false;
  if (tool !== 'shape') tool = 'select';
  inspector.scrollTop = 0;
  toolbar();
  overlay();
  properties();
  if (tab === 'Images' && scope === 'panel') assetGrid();
}
function switchTab(name) {
  if (tab !== name) {
    $('#libraryContent').innerHTML = '';
    $('#library').scrollTop = 0;
  }
  tab = name;
  library();
}
function addItem(action, key, where, alt = false, panelIndex = pi) {
  change(action === 'image' ? 'Add ' + assets.get(key).name : 'Add ' + elements[key][0].toLowerCase(), () => {
    pi = panelIndex;
    const p = active(),
      img = action === 'image';
    const item = img ? picture(key) : element(key);
    if (img && assets.get(key).alpha && layers().length) {
      item.fit = 'fit';
      item.scale = 0.72;
    }
    if (where && (!img || item.overflow || (assets.get(key).alpha && layers().length))) {
      item.x = (where.x - p.x) / p.w;
      item.y = (where.y - p.y) / p.h;
      if (!alt) align(item, p);
      guides = [];
    }
    layers().push(item);
    li = layers().length - 1;
    tool = 'select';
    pageMode = false;
    inspector.scrollTop = 0;
  });
  closeDrawer();
}
function duplicateLayer(i) {
  const l = copy(layers()[i]);
  l.id = uid();
  l.x += 0.035;
  l.y += 0.035;
  layers().splice(i + 1, 0, l);
  li = i + 1;
}
function reorder(i, j) {
  if (i === j || j < 0 || j >= layers().length) return;
  change('Reorder layers', () => {
    layers().splice(j, 0, layers().splice(i, 1)[0]);
    li = j;
  });
}
function setTool(next) {
  tool = tool === next ? 'select' : next;
  pageMode = false;
  inspector.scrollTop = 0;
  toolbar();
  overlay();
  properties();
  if (tool === 'shape')
    msg(
      mobile()
        ? 'Drag dividers or open Properties to split a panel.'
        : 'Drag dividers or their endpoints. Use Split panel to add a new edge.'
    );
}
function setZoom(v) {
  zoom = v ? clamp(v, 0.12, 3) : 0;
  if (!zoom) pan = { x: 0, y: 0 };
  fit();
  toolbar();
  overlay();
}

function coords(e) {
  const box = rect(paper);
  return { x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale };
}
function hit(at) {
  return panels().findIndex((p) => inside(at, p.quad));
}
// SVG hit testing covers the entire PNG rectangle. Sample one source pixel
// on pointer down so a clear part of a cutout exposes the panel beneath it.
const hitCanvas = document.createElement('canvas');
hitCanvas.width = hitCanvas.height = 1;
const hitPixel = hitCanvas.getContext('2d', { willReadFrequently: true });
function artworkAt(x, y) {
  const layersById = new Map(panels().flatMap((p) => p.node.layers.map((l) => [l.id, l])));
  for (const el of document.elementsFromPoint(x, y)) {
    if (!drawing.contains(el)) continue;
    const id = el.closest('[data-layer]')?.dataset.layer;
    const item = layersById.get(id);
    if (!item || item.opacity === 0) continue;
    if (item.kind !== 'image') return id;
    const asset = assets.get(item.asset);
    if (!asset.alpha) return id;
    const pt = new DOMPoint(x, y).matrixTransform(el.getScreenCTM().inverse());
    const sx = Math.floor(((pt.x - el.x.baseVal.value) * asset.width) / el.width.baseVal.value);
    const sy = Math.floor(((pt.y - el.y.baseVal.value) * asset.height) / el.height.baseVal.value);
    try {
      hitPixel.clearRect(0, 0, 1, 1);
      hitPixel.drawImage(el, sx, sy, 1, 1, 0, 0, 1, 1);
      if (hitPixel.getImageData(0, 0, 1, 1).data[3]) return id;
    } catch {
      // Keep a layer selectable if the browser hasn't decoded its pixels yet.
      return id;
    }
  }
}
function align(l, p, freeAxis) {
  guides = [];
  if (!doc.snap || (l.kind === 'image' && !l.overflow)) return;
  const targets = [p, { x: 0, y: 0, w: W, h: H }];
  for (const panel of panels())
    for (const other of panel.node.layers) {
      if (other.kind !== 'image' && !other.hidden && other.id !== l.id)
        targets.push(layerBox(other, panel, assets));
    }
  const box = layerBox(l, p, assets);
  const other = panels().find((q) => q.node.id !== p.node.id && inside({ x: box.cx, y: box.cy }, q.points));
  if (other) targets.push(other);
  const result = snapBox(box, targets, 6 / scale);
  guides = result.guides.filter((g) => !freeAxis || g.ax === freeAxis);
  const frame = l.frame ?? p;
  if (freeAxis !== 'y') l.x += result.dx / frame.w;
  if (freeAxis !== 'x') l.y += result.dy / frame.h;
}
view.addEventListener('pointerdown', (e) => {
  if (drag || !e.isPrimary || e.target.closest('#toolbar') || e.button === 2 || !doc) return;
  menu.hidden = true;
  const at = coords(e),
    index = hit(at);
  const data = e.target.dataset;
  const start = (d) => {
    drag = { ...d, pointerId: e.pointerId, start: at, before: snapshot(), sx: e.clientX, sy: e.clientY };
    view.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  if (tool === 'hand' || space || e.button === 1) {
    start({ type: 'pan', pan: { ...pan } });
    view.classList.add('panning');
    return;
  }
  if (data.rotate) {
    const b = layerBox(layer(), active(), assets);
    start({ type: 'rotate', initial: layer().rotation, center: { x: b.cx, y: b.cy } });
    return;
  }
  if (data.resize) {
    const b = layerBox(layer(), active(), assets);
    start({ type: 'resize', initial: layer().scale, center: { x: b.cx, y: b.cy } });
    return;
  }
  if (data.cut != null || data.corner) {
    const { cuts } = geometry(page());
    let cut = cuts[data.cut],
      end = data.end;
    if (data.corner) {
      setTool('shape');
      const close = cuts
        .flatMap((c) => [
          { cut: c, end: 'a', distance: length(c.p, at) },
          { cut: c, end: 'b', distance: length(c.q, at) },
        ])
        .sort((a, b) => a.distance - b.distance)[0];
      if (!close || close.distance > page().gap + 12 / scale) return;
      ({ cut, end } = close);
    }
    start({ type: 'cut', cut, end, a: cut.node.a, b: cut.node.b });
    return;
  }
  if (tool === 'shape' && index !== -1) {
    select(index);
    return;
  }
  const id = artworkAt(e.clientX, e.clientY);
  const owner = id ? panels().findIndex((p) => p.node.layers.some((l) => l.id === id)) : -1;
  if (index === -1 && owner === -1) {
    tool = 'select';
    pageMode = true;
    properties();
    toolbar();
    overlay();
    return;
  }
  const i = owner < 0 ? index : owner;
  const j = panels()[i].node.layers.findIndex((l) => l.id === id);
  select(i, j);
  if (layer()) {
    const l = layer(),
      p = active(),
      b = layerBox(l, p, assets);
    start({ type: 'move', x: l.x, y: l.y, p, frame: l.frame ?? p, center: { x: b.cx, y: b.cy } });
  }
});
view.addEventListener('pointermove', (e) => {
  if (e.pointerId !== drag?.pointerId) return;
  const at = coords(e),
    d = drag;
  if (d.type === 'pan') {
    pan = { x: d.pan.x + e.clientX - d.sx, y: d.pan.y + e.clientY - d.sy };
    fit();
    return;
  }
  if (!d.moved && length(at, d.start) * scale < 2) return;
  d.moved = true;
  const snapping = doc.snap && !e.altKey;
  if (d.type === 'cut') d.angle = moveCut(page(), d, at, snapping);
  if (d.type === 'rotate') {
    const value = d.initial + angleOf(d.center, at) - angleOf(d.center, d.start);
    const raw = ((Math.round(value) + 540) % 360) - 180;
    d.at = at;
    d.angle = snapping ? snapAngle(raw) : null;
    layer().rotation = d.angle ?? raw;
  }
  if (d.type === 'move') {
    const l = layer();
    const dx = at.x - d.start.x,
      dy = at.y - d.start.y;
    const snap = snapping && (l.kind !== 'image' || l.overflow) ? snapTravel(dx, dy, scale) : null;
    d.angle = snap?.angle;
    l.x = d.x + (snap?.dx ?? dx) / d.frame.w;
    l.y = d.y + (snap?.dy ?? dy) / d.frame.h;
    guides = [];
    if (snapping && !snap) align(l, d.p);
    if (snap && snap.angle % 90 === 0) align(l, d.p, snap.angle === 0 ? 'x' : 'y');
  }
  if (d.type === 'resize')
    layer().scale = clamp((d.initial * length(at, d.center)) / length(d.start, d.center), 0.05, 4);
  draw();
});
function release(e) {
  if (e.pointerId !== drag?.pointerId) return;
  const d = drag;
  drag = null;
  guides = [];
  view.classList.remove('panning');
  if (d.moved) {
    if (e.type === 'pointercancel') doc = d.before.doc;
    else
      remember(
        d.before,
        {
          move: 'Move layer',
          cut: d.end ? 'Angle panel divider' : 'Move panel divider',
          rotate: 'Rotate layer',
          resize: 'Resize layer',
        }[d.type]
      );
    draw();
    showPages();
    properties();
  }
}
view.addEventListener('pointerup', release);
view.addEventListener('pointercancel', release);
view.addEventListener('lostpointercapture', release);
view.addEventListener('dblclick', () => {
  if (!pageMode && layer()?.kind !== 'image' && layer()) editText();
});
function editText() {
  if (mobile()) openDrawer('inspector');
  const t = inspector.querySelector('textarea');
  t?.focus();
  t?.select();
}
view.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    if (!e.ctrlKey && !e.metaKey && zoom) {
      pan.x -= e.deltaX;
      pan.y -= e.deltaY;
      fit();
      return;
    }
    if (!e.ctrlKey && !e.metaKey) return;
    const at = coords(e),
      old = scale;
    setZoom(scale * Math.exp(-e.deltaY * 0.004));
    pan.x += (at.x - W / 2) * (old - scale);
    pan.y += (at.y - H / 2) * (old - scale);
    fit();
  },
  { passive: false }
);

document.addEventListener('dragstart', (e) => {
  const el = e.target.closest('[draggable=true]');
  if (!el) return;
  payload = el.dataset.action || 'reorder:' + el.dataset.index;
  e.dataTransfer.setData('text/plain', payload);
  e.dataTransfer.effectAllowed = /^(page|reorder):/.test(payload) ? 'move' : 'copy';
});
function clearDrag() {
  targetPanel = -1;
  payload = null;
  guides = [];
  $('#library').classList.remove('dragging');
  if (doc) overlay();
}
document.addEventListener('dragend', clearDrag);
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!doc) return;
  const files = e.dataTransfer.types.includes('Files');
  if (files) $('#library').classList.toggle('dragging', !!e.target.closest('#library'));
  if (!files && !/^(image|add):/.test(payload)) return;
  targetPanel = hit(coords(e));
  guides = [];
  if (targetPanel >= 0 && payload?.startsWith('add:') && !e.altKey) {
    const l = element(payload.slice(4)),
      p = panels()[targetPanel],
      at = coords(e);
    l.x = (at.x - p.x) / p.w;
    l.y = (at.y - p.y) / p.h;
    align(l, p);
  }
  overlay();
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) {
    $('#library').classList.remove('dragging');
    targetPanel = -1;
    guides = [];
    overlay();
  }
});
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  const [act, key] = (payload || '').split(':'),
    at = coords(e),
    i = hit(at);
  clearDrag();
  if (!doc) return;
  if (e.dataTransfer.types.includes('Files')) {
    const files = Array.from(e.dataTransfer.files);
    const entries = Array.from(e.dataTransfer.items)
      .map((item) => item.webkitGetAsEntry?.())
      .filter(Boolean);
    try {
      const gathered = entries.length
        ? (await Promise.all(entries.map((entry) => collect(entry)))).flat()
        : files;
      await upload(gathered, i, at);
    } catch {
      msg('The dropped folder could not be opened. Try Import folder.');
    }
  } else if (['image', 'add'].includes(act) && i >= 0) addItem(act, key, at, e.altKey, i);
  else if (act === 'reorder') {
    const dest = e.target.closest('.layer');
    if (dest) reorder(+key, +dest.dataset.index);
  } else if (act === 'page') {
    const dest = e.target.closest('.pageItem:not(.add)');
    if (dest) movePage(+key, +dest.dataset.action.split(':')[1]);
  }
});
async function collect(entry) {
  if (entry.isFile) {
    const file = await new Promise((ok, err) => entry.file(ok, err));
    file.folder = entry.fullPath.split('/').slice(-2, -1)[0];
    return [file];
  }
  const reader = entry.createReader(),
    rows = [];
  while (true) {
    const batch = await new Promise((ok, err) => reader.readEntries(ok, err));
    if (!batch.length) break;
    for (const child of batch) rows.push(...(await collect(child)));
  }
  return rows;
}
async function upload(files, i = -1, at = null) {
  files = Array.from(files).filter((file) => /\.(png|jpe?g|webp)$/i.test(file.name));
  if (!files.length) return msg('Choose PNG, JPEG or WebP images.');
  const added = [],
    destination = page().id;
  const filed = i < 0 && tab === 'Images' ? libraryTarget() : null;
  for (const [n, file] of files.entries()) {
    msg('Importing ' + (n + 1) + ' of ' + files.length + '…', 10000);
    const body = new FormData();
    body.append('file', file);
    body.append('folder', file.folder || file.webkitRelativePath?.split('/').slice(-2, -1)[0] || 'Uploads');
    try {
      const response = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'X-Panelist-Workspace': workspaceId },
        body,
      });
      if (response.status === 409)
        return msg('The server changed workspaces. Reload before importing.', 5500);
      if (response.ok) added.push(await response.json());
    } catch {}
  }
  assets = new Map([...added.map((a) => [a.id, a]), ...assets]);
  query = '';
  folder = '';
  if (added.length && filed && filed === libraryTarget()) {
    change('File imported images', () =>
      fileImages(
        filed,
        added.map((a) => a.id)
      )
    );
  } else if (!filed) scope = 'all';
  switchTab('Images');
  $('#libraryGrid').scrollTop = 0;
  if (added.length === 1 && i >= 0 && page().id === destination && panels()[i])
    addItem('image', added[0].id, at, false, i);
  msg(
    added.length +
      ' image' +
      (added.length === 1 ? '' : 's') +
      ' imported' +
      (added.length < files.length
        ? ' · ' + (files.length - added.length) + ' failed (check format or size)'
        : '')
  );
}
for (const k of ['directory', 'files']) {
  $('#' + k).onchange = (e) => {
    upload(e.target.files);
    e.target.value = '';
  };
}
function movePage(from, to) {
  if (!pages()[to] || from === to || pages()[to].cover || pages()[from].cover) return;
  change('Reorder pages', () => {
    pages().splice(to, 0, pages().splice(from, 1)[0]);
    issueNow().current = to;
    resetView();
  });
}

const landscape = window.matchMedia('(min-width:500px) and (max-height:540px)');
const mobile = () => getComputedStyle($('#mobilebar')).display !== 'none';
function closeDrawer() {
  document.querySelectorAll('aside').forEach((el) => el.classList.remove('open'));
  $('#shade').hidden = true;
}
function openDrawer(name) {
  closeDrawer();
  $('#' + name).classList.add('open');
  $('#shade').hidden = false;
}
$('#shade').onclick = closeDrawer;
window.addEventListener('resize', () => {
  menu.hidden = true;
  if (!mobile()) closeDrawer();
});
function pop(anchor, items, title = '') {
  const r = anchor.getBoundingClientRect ? rect(anchor) : anchor;
  menu.innerHTML =
    (title ? `<div class="menuTitle">${esc(title)}</div>` : '') +
    items
      .filter(Boolean)
      .map((row) => (row === hr ? hr : btn(row[0], row[1], row[2], row[3] || '')))
      .join('');
  placeMenu(r);
}
function placeMenu(r) {
  menu.hidden = false;
  const m = rect(menu);
  menu.style.left = clamp(r.left, 7, innerWidth - m.width - 8) + 'px';
  menu.style.top =
    (r.bottom + m.height + 10 < innerHeight ? r.bottom + 5 : Math.max(6, r.top - 5 - m.height)) + 'px';
}
function modal(title, content, css = '') {
  dialog.className = css;
  dialog.innerHTML = `<div class="between title"><h2>${esc(title)}</h2>${svgButton('close', 'x', 'Close', 'small')}</div>${content}`;
  if (!dialog.open) dialog.showModal();
}
function nameForm(type, rename = false) {
  const isBook = type === 'series',
    noun = isBook ? 'series' : 'issue';
  const entity = isBook ? book() : issueNow();
  modal(
    (rename ? 'Rename ' : 'New ') + noun,
    `<form><label>${isBook ? 'Series' : 'Issue'} name<input type="text" maxlength="85" required name="name" autocomplete="off" value="${rename ? esc(entity.name) : isBook ? '' : 'Issue ' + String(book().issues.length + 1).padStart(2, '0')}"></label>
    <div class="row buttons"><button type="button" class="btn" data-action="close">Cancel</button><button type="submit" class="btn primary">${rename ? 'Save' : 'Create ' + noun}</button></div></form>`
  );
  const input = dialog.querySelector('input');
  input.focus();
  input.select();
  dialog.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    dialog.close();
    change((rename ? 'Rename ' : 'Create ') + noun, () => {
      if (rename) entity.name = name;
      else {
        if (isBook) doc.current = doc.series.push(series(name)) - 1;
        else book().current = book().issues.push(issue(name)) - 1;
        resetView();
      }
    });
  };
}
function preview(index) {
  previewIndex = clamp(index, 0, pages().length - 1);
  dialog.className = 'preview';
  dialog.innerHTML = `<div class="page">${pageSVG(pages()[previewIndex], assets, 'reader')}</div><div class="between">
    ${svgButton('prevPreview', 'chevron-left', 'Previous page')}${labelPage(previewIndex)}${svgButton('nextPreview', 'chevron-right', 'Next page')}${btn('close', null, 'Close')}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('[data-action=prevPreview]').disabled = previewIndex === 0;
  dialog.querySelector('[data-action=nextPreview]').disabled = previewIndex === pages().length - 1;
}
dialog.onclose = () => (previewIndex = -1);
dialog.onclick = (e) => {
  const r = rect(dialog);
  if (
    e.target === dialog &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    dialog.close();
};
function pageMenu(a, i) {
  const idx = i ?? issueNow().current;
  if (idx !== issueNow().current) go(idx);
  pop(
    a,
    [
      ['pageSettings', 'settings-2', 'Page settings'],
      ['chapters', 'book-open', 'Chapters'],
      ['organize', 'folder-input', 'Organize images'],
      ['newPage', 'file-plus', 'Add page'],
      !pages()[0].cover && ['addCover', 'book-open', 'Add cover'],
      ['duplicatePage', 'copy', 'Duplicate page'],
      idx > 0 && !pages()[idx - 1].cover && ['earlier', 'chevron-left', 'Move left'],
      !page().cover && idx < pages().length - 1 && ['later', 'chevron-right', 'Move right'],
      pages().length > 1 && ['removePage', 'trash-2', 'Delete ' + labelPage(idx).toLowerCase(), 'danger'],
    ],
    labelPage(idx)
  );
}
function layerMenu(a, i) {
  pop(a, [
    ['duplicate:' + i, 'copy', 'Duplicate layer'],
    i < layers().length - 1 && ['up:' + i, 'arrow-up', 'Bring forward'],
    i > 0 && ['down:' + i, 'arrow-down', 'Send backward'],
    layers()[i].kind !== 'image' && ['exportElement:' + i, 'download', 'Save element as SVG'],
    hr,
    ['remove:' + i, 'trash-2', 'Delete layer', 'danger'],
  ]);
}
function shortcutHelp() {
  modal(
    'Keyboard shortcuts',
    [
      ['Select', 'V'],
      ['Pan', 'H or hold Space'],
      ['Edit panel edges', 'P'],
      ['Add text', 'T'],
      ['Nudge layer', 'Arrows · Shift for 10 px'],
      ['Bypass snapping', 'Hold Alt'],
      ['Duplicate layer', 'Ctrl / ⌘ D'],
      ['Delete layer', 'Delete'],
      ['Undo', 'Ctrl / ⌘ Z'],
      ['Redo', 'Ctrl / ⌘ Shift Z or Ctrl Y'],
      ['Fit page', '0'],
      ['Zoom', 'Ctrl / ⌘ + wheel'],
      ['Save', 'Ctrl / ⌘ S'],
    ]
      .map(([desc, key]) => `<div class="between"><span>${desc}</span><kbd>${key}</kbd></div>`)
      .join('')
  );
}
async function action(action, a) {
  const [k, v] = action.split(':'),
    i = +v,
    current = issueNow().current;
  const l = layer();
  switch (k) {
    case 'close':
      dialog.close();
      break;
    case 'save':
      if (dirty) save();
      else msg(memory ? ramNotice : 'Saved on this server');
      break;
    case 'undo':
      jumpHistory(timeline.cursor - 1);
      break;
    case 'redo':
      jumpHistory(timeline.cursor + 1);
      break;
    case 'history':
      historyMenu(a);
      break;
    case 'jump':
      jumpHistory(i);
      break;
    case 'chapters': {
      const current = currentChapter();
      pop(
        a,
        [
          ...issueNow().chapters.map((c, j) => {
            const count = pages().filter((p) => p.chapter === c.id).length;
            return [
              'gotoChapter:' + j,
              c === current ? 'check' : 'bookmark',
              c.name + (count ? ' · ' + count + (count === 1 ? ' page' : ' pages') : ' · Add page'),
            ];
          }),
          hr,
          ['newChapter', 'plus', 'New chapter'],
          current && ['renameChapter', 'pencil', 'Rename chapter'],
          current &&
            issueNow().chapters.length > 1 && ['moveChapter', 'folder-input', 'Move page to chapter'],
          current &&
            issueNow().chapters.length > 1 && ['removeChapter', 'trash-2', 'Remove chapter', 'danger'],
          hr,
          ['organize', 'folder', 'Organize images'],
        ],
        'Chapters'
      );
      break;
    }
    case 'newChapter':
      chapterForm(organizerContext());
      break;
    case 'renameChapter':
      chapterForm(organizerContext(), currentChapter());
      break;
    case 'removeChapter':
      removeChapter(organizerContext(), currentChapter());
      break;
    case 'gotoChapter': {
      const id = issueNow().chapters[i].id;
      const j = pages().findIndex((p) => p.chapter === id);
      if (j >= 0) go(j);
      else
        change('Add chapter page', () => {
          const p = newPage('classic');
          p.chapter = id;
          issueNow().current = pages().push(p) - 1;
          resetView();
        });
      break;
    }
    case 'moveChapter':
      pop(
        $('[data-action=chapters]'),
        issueNow().chapters.map((c, j) => [
          'moveTo:' + j,
          c === currentChapter() ? 'check' : 'bookmark',
          c.name,
        ]),
        'Move page to'
      );
      break;
    case 'moveTo':
      change('Move page to chapter', () => (page().chapter = issueNow().chapters[i].id));
      break;
    case 'organize':
      organizeImages(organizerContext(), scope, pi);
      break;
    case 'scope':
      scope = v;
      library();
      $('#libraryGrid').scrollTop = 0;
      break;
    case 'series':
    case 'issues': {
      const s = k === 'series',
        all = s ? doc.series : book().issues;
      pop(
        a,
        [
          ...all.map((b, j) => [
            'switch' + k + ':' + j,
            (s ? doc : book()).current === j ? 'check' : s ? 'library' : 'book-open',
            b.name,
          ]),
          hr,
          ['rename:' + k, 'pencil', 'Rename ' + (s ? 'series' : 'issue')],
          ['new:' + k, 'plus', 'New ' + (s ? 'series' : 'issue')],
        ],
        s ? 'Series' : 'Issues'
      );
      break;
    }
    case 'rename':
    case 'new':
      nameForm(v, k === 'rename');
      break;
    case 'switchseries':
    case 'switchissues':
      scope = 'all';
      (k === 'switchseries' ? doc : book()).current = i;
      resetView();
      render();
      break;
    case 'tab':
      switchTab(v);
      if (mobile()) openDrawer('library');
      break;
    case 'inspector':
      openDrawer('inspector');
      break;
    case 'grid':
    case 'list':
      list = k === 'list';
      library();
      break;
    case 'folder':
      $('#directory').click();
      break;
    case 'files':
      $('#files').click();
      break;
    case 'imports':
      pop(a, [
        ['folder', 'folder-open', 'Import folder'],
        ['files', 'images', 'Import files'],
      ]);
      break;
    case 'filter': {
      const folders = ['', ...new Set(Array.from(assets.values(), (a) => a.folder))];
      pop(
        a,
        folders.map((name, j) => [
          'filterBy:' + j,
          name === folder ? 'check' : 'folder',
          name || 'All folders',
        ]),
        'Filter images'
      );
      break;
    }
    case 'filterBy':
    case 'clearFilter':
      folder = [...new Set(Array.from(assets.values(), (a) => a.folder))][i - 1] || '';
      library();
      break;
    case 'layout':
      change('Apply ' + layouts[v][0] + ' layout', () => {
        applyLayout(page(), v, active().node);
        resetView();
      });
      closeDrawer();
      break;
    case 'add':
    case 'image':
      addItem(k, v);
      if (v === 'text') editText();
      break;
    case 'tool':
      setTool(v);
      if (mobile()) closeDrawer();
      break;
    case 'bubble':
    case 'fx': {
      const kinds =
        k === 'bubble'
          ? ['speech', 'thought', 'shout', 'whisper', 'round', 'narrator']
          : ['pow', 'bam', 'speed', 'sound', 'title'];
      pop(
        a,
        kinds.map((kind) => ['add:' + kind, k === 'bubble' ? 'message-circle' : 'zap', elements[kind][0]]),
        k === 'bubble' ? 'Speech & narration' : 'Comic effects'
      );
      break;
    }
    case 'snap':
      doc.snap = !doc.snap;
      toolbar();
      msg(doc.snap ? 'Snap to guides and 0°, 30°, 45°, 60°, 90°' : 'Snapping off');
      break;
    case 'zoom':
      pop(a, [
        ['fit', 'maximize', 'Fit page'],
        ...[25, 50, 75, 100, 150, 200].map((n) => ['level:' + n, '', n + '%']),
      ]);
      break;
    case 'fit':
      setZoom(0);
      break;
    case 'in':
    case 'out':
      setZoom(scale * (k === 'in' ? 1.2 : 1 / 1.2));
      break;
    case 'level':
      setZoom(i / 100);
      break;
    case 'page':
      if (i === current) pageMenu(a);
      else go(i);
      break;
    case 'pageMenu':
      pageMenu(a);
      break;
    case 'prev':
    case 'next':
      go(current + (k === 'prev' ? -1 : 1));
      break;
    case 'newPage':
    case 'addCover':
    case 'duplicatePage':
      change(k === 'duplicatePage' ? 'Duplicate page' : k === 'addCover' ? 'Add cover' : 'Add page', () => {
        const p =
          k === 'duplicatePage'
            ? duplicatePage(page())
            : k === 'addCover'
              ? newPage('full', true)
              : newPage('classic');
        if (!p.cover) p.chapter = currentChapter()?.id || issueNow().chapters[0].id;
        const j = k === 'addCover' ? 0 : k === 'newPage' ? pages().length : current + 1;
        pages().splice(j, 0, p);
        issueNow().current = j;
        resetView();
      });
      if (k === 'newPage') switchTab('Layouts');
      break;
    case 'earlier':
    case 'later':
      movePage(current, current + (k === 'later' ? 1 : -1));
      break;
    case 'removePage':
      if (pages().length > 1)
        change(page().cover ? 'Delete cover' : 'Delete page', () => {
          pages().splice(current, 1);
          issueNow().current = Math.min(current, pages().length - 1);
          resetView();
        });
      msg('Page deleted · Undo to restore');
      break;
    case 'panelMenu':
      pop(a, [
        ['pageSettings', 'file', 'Page settings'],
        hr,
        ...panels().map((_, j) => ['select:' + j, 'square-dashed', 'Panel ' + (j + 1)]),
      ]);
      break;
    case 'select':
      select(i);
      break;
    case 'pageSettings':
      pageMode = true;
      tool = 'select';
      toolbar();
      properties();
      overlay();
      if (mobile()) openDrawer('inspector');
      break;
    case 'back':
      select(pi);
      break;
    case 'defaults':
      change('Apply borders to all panels', () =>
        leaves(page().tree).forEach((n) => {
          delete n.ink;
          delete n.stroke;
        })
      );
      break;
    case 'choose':
      switchTab('Images');
      if (mobile()) openDrawer('library');
      msg('Click an image or drag it onto a panel');
      break;
    case 'addLayer':
      pop(a, [
        ['choose', 'image', 'Choose image'],
        ['files', 'upload', 'Import files'],
        ['add:text', 'type', 'Add text'],
        ['tab:Elements', 'shapes', 'Browse elements'],
      ]);
      break;
    case 'hide':
      change(
        layers()[i].hidden ? 'Show layer' : 'Hide layer',
        () => (layers()[i].hidden = !layers()[i].hidden)
      );
      break;
    case 'layerMenu':
      layerMenu(a, i);
      break;
    case 'duplicate':
      change('Duplicate layer', () => duplicateLayer(i));
      break;
    case 'remove':
      change('Delete layer', () => {
        layers().splice(i, 1);
        li = Math.min(li, layers().length - 1);
      });
      break;
    case 'up':
    case 'down':
      reorder(i, i + (k === 'up' ? 1 : -1));
      break;
    case 'angle':
      change('Rotate layer', () => (l.rotation = i));
      break;
    case 'reset':
      change('Reset layer transform', () => {
        delete l.frame;
        Object.assign(l, { x: 0.5, y: 0.5, scale: 1, opacity: 1, rotation: 0, flipX: false, flipY: false });
      });
      break;
    case 'flipX':
    case 'flipY':
      change(k === 'flipX' ? 'Flip horizontal' : 'Flip vertical', () => (l[k] = !l[k]));
      break;
    case 'contain':
    case 'fill':
      change(k === 'contain' ? 'Fit image' : 'Fill panel', () => {
        delete l.frame;
        Object.assign(l, { fit: k === 'contain' ? 'fit' : 'fill', scale: 1, x: 0.5, y: 0.5 });
      });
      break;
    case 'restoreSplit':
    case 'divide': {
      const before = snapshot();
      if (k === 'restoreSplit') {
        if (!restoreSplit(page(), pairedCut(page().tree, active().node))) break;
      } else if (!divide(page(), pi, v)) {
        msg('This panel is too small to split.');
        break;
      }
      if (l) {
        pi = leaves(page().tree).findIndex((n) => n.layers.includes(l));
        li = layers().indexOf(l);
      } else li = layers().length - 1;
      if (k === 'divide') {
        tool = 'shape';
        inspector.scrollTop = 0;
        if (mobile()) closeDrawer();
      }
      remember(
        before,
        k === 'restoreSplit'
          ? 'Restore split artwork'
          : v === 'x'
            ? 'Split panel vertically'
            : 'Split panel horizontally'
      );
      render();
      break;
    }
    case 'merge': {
      const cut = pairedCut(page().tree, active().node);
      if (cut)
        change('Merge panels', () => {
          pi = mergePair(page(), cut, active().node);
          li = layers().includes(l) ? layers().indexOf(l) : layers().length - 1;
          if (mobile()) closeDrawer();
        });
      break;
    }
    case 'preview':
      preview(current);
      break;
    case 'prevPreview':
    case 'nextPreview':
      preview(previewIndex + (k === 'prevPreview' ? -1 : 1));
      break;
    case 'export':
      modal(
        'Export comic',
        '<div class="stack">' +
          [
            ['pdf', 'book-open-text', 'Issue as PDF', 'All ' + pages().length + ' pages in reading order'],
            ['pagePdf', 'file-text', 'Page as PDF', labelPage(current) + ' · 300 dpi'],
            ['png', 'image', 'Page as PNG', '2000 × 2680 pixels'],
            ['svg', 'file-image', 'Page as SVG', 'Embedded artwork and lettering'],
            ['cbz', 'book-open', 'Issue as CBZ', 'All ' + pages().length + ' pages in reading order'],
          ]
            .map(
              ([id, ic, title, desc]) =>
                `<button class="exportItem" data-action="download:${id}">${icon(ic, 22)}<span>${title}<br><small>${desc}</small></span></button>`
            )
            .join('') +
          '</div>'
      );
      break;
    case 'exportElement':
      await downloadElement(layers()[v === undefined ? li : i]);
      break;
    case 'download':
      dialog.close();
      msg('Preparing export…', 60000);
      try {
        await downloadComic(copy(issueNow()), assets, book().name, v);
        msg('Export ready');
      } catch (err) {
        console.error(err);
        msg(
          err.message.includes('413')
            ? 'This PDF exceeds 256 MB. Export individual pages.'
            : 'Export failed. Check that all images are available.'
        );
      }
      break;
    case 'shortcuts':
      shortcutHelp();
      break;
    case 'help':
      modal(
        'Working in Panelist',
        `<div class="stack"><p>Choose a series and issue at the top. Import a folder, then drag an image, bubble, or effect onto a panel. Click to add to the selected panel.</p>
        <p>Use the chapter menu to group pages. The Images tab filters by chapter, page, or panel. Use its folder icon to file unused images.</p>
        <p>Drag layers to position them. Use the Layers list to select covered artwork, change the order or hide a layer. Overflow layers appear above the page.</p>
        <p>Select a panel and use Split panel in Properties. Columns adds a vertical divider and Rows adds a horizontal one. Drag the divider or either endpoint to adjust it.</p>
        <p>Double-click lettering to edit it. The magnet snaps to edges, centers, horizontal, vertical and 30°, 45° or 60° diagonals. Hold Alt for free placement.</p>
        <p>Drag thumbnails to reorder pages. Click the current page for options. All edits save to this server.</p></div>`
      );
      break;
  }
}
document.addEventListener('click', (e) => {
  if (drag) return;
  const a = e.target.closest('[data-action]'),
    row = e.target.closest('.layer');
  if (!a?.closest('#menu')) menu.hidden = true;
  if (!doc) return;
  if (a) {
    menu.hidden = true;
    action(a.dataset.action, a);
  } else if (row) select(pi, +row.dataset.index);
});
document.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('.pageItem:not(.add),.layer');
  if (!el) return;
  e.preventDefault();
  const r = { left: e.clientX, top: e.clientY, bottom: e.clientY };
  if (el.classList.contains('layer')) layerMenu(r, +el.dataset.index);
  else pageMenu(r, +el.dataset.action.split(':')[1]);
});
document.addEventListener('keydown', (e) => {
  if (!doc || drag) return;
  if (dialog.open) {
    if (previewIndex >= 0 && ['ArrowRight', 'ArrowLeft'].includes(e.key))
      preview(previewIndex + (e.key === 'ArrowRight' ? 1 : -1));
    return;
  }
  if (e.key === 'Escape') {
    if (!menu.hidden) {
      if (menu.querySelector('.historyMenu')) $('[data-action=history]').focus({ preventScroll: true });
      menu.hidden = true;
      return;
    }
    menu.hidden = true;
    closeDrawer();
    setTool('select');
    document.activeElement.blur();
    return;
  }
  const cmd = e.ctrlKey || e.metaKey,
    k = e.key.toLowerCase();
  if (cmd && k === 's') {
    e.preventDefault();
    save();
    return;
  }
  if (cmd && ['z', 'y'].includes(k)) {
    if (e.target.matches('textarea,input[type=text],input[type=search],input[type=number]')) return;
    e.preventDefault();
    action(e.shiftKey || k === 'y' ? 'redo' : 'undo');
    return;
  }
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
  if (!menu.hidden) return;
  if (layer() && !pageMode) {
    if (cmd && k === 'd') {
      e.preventDefault();
      action('duplicate:' + li);
      return;
    }
    if (k === 'delete' || k === 'backspace') {
      e.preventDefault();
      action('remove:' + li);
      return;
    }
    if (k.startsWith('arrow')) {
      e.preventDefault();
      const n = e.shiftKey ? 10 : 1,
        p = layer().frame ?? active();
      if (!e.repeat || !nudgeStart) nudgeStart = snapshot();
      layer().x += (n * ((k === 'arrowright') - (k === 'arrowleft'))) / p.w;
      layer().y += (n * ((k === 'arrowdown') - (k === 'arrowup'))) / p.h;
      remember(nudgeStart, 'Nudge layer');
      draw();
      showPages();
      return;
    }
  }
  if (cmd || e.altKey) return;
  if (k === ' ') {
    space = true;
    e.preventDefault();
    view.classList.add('hand');
    return;
  }
  const shortcut = {
    v: 'tool:select',
    h: 'tool:hand',
    p: 'tool:shape',
    t: 'add:text',
    0: 'fit',
    '+': 'in',
    '-': 'out',
  }[k];
  if (shortcut && !e.repeat) {
    e.preventDefault();
    action(shortcut);
  }
});
document.addEventListener('keyup', (e) => {
  if (e.key.startsWith('Arrow')) nudgeStart = null;
  if (e.key === ' ') {
    space = false;
    view.classList.toggle('hand', tool === 'hand');
  }
});
async function init() {
  const response = await fetch('/api/workspace');
  if (!response.ok) throw Error('Cannot open workspace');
  const data = await response.json();
  revision = data.revision;
  workspaceId = data.workspaceId ?? 'disk';
  memory = data.storage === 'memory';
  $('#save').classList.toggle('memory', memory);
  if (memory) msg('Temporary workspace. Edits and imports disappear when the server stops.', 5500);
  // Older running servers always shipped the full set of demo files.
  const examples = data.demoFiles ? demo.filter((a) => data.demoFiles.includes(a.name)) : demo;
  const hasSample = examples.length === demo.length;
  doc =
    data.document ||
    (hasSample ? starter() : { series: [series('Untitled series')], current: 0, snap: true });
  timeline = new EditHistory(doc.editHistory);
  delete doc.editHistory;
  let updated = hasSample && updateSample(doc);
  for (const series of doc.series)
    for (const issue of series.issues) if (ensureChapters(issue)) updated = true;
  assets = new Map([...data.assets, ...examples].map((a) => [a.id, a]));
  $('#mobilebar').innerHTML =
    btn('tab:Images', 'images', 'Images', '') +
    btn('tab:Layouts', 'layout-template', 'Layouts', '') +
    btn('tab:Elements', 'shapes', 'Elements', '') +
    btn('inspector', 'sliders-horizontal', 'Properties', '');
  if (leaves(page().tree)[3]?.layers[0]?.asset === 'overdrive') {
    pi = 3;
    li = 0;
  } else initialLayer();
  render();
  if (data.document && !updated) status('Saved');
  else {
    touch();
    save();
  }
  new ResizeObserver(() => {
    fit();
    toolbar();
    overlay();
    revealPage();
  }).observe(view);
  await Promise.all(['Inter', 'Bangers', 'Comic'].map((f) => document.fonts.load('32px ' + f)));
  draw();
  showPages();
}
init().catch((e) => {
  console.error(e);
  status('Could not load', 'circle-alert');
  msg('Could not open this workspace. Reload to try again.', 15000);
});
