import { leaves, imageIds, chapter, newPage, fileImages } from './model.js';
import { esc, thumb, icon } from './render.js';

const dialog = document.querySelector('#dialog');
const find = (selector) => dialog.querySelector(selector);
const actions = (
  text
) => `<div class="buttons row"><button type="button" class="btn" data-action="close">Cancel</button>
<button type="submit" class="btn primary">${text}</button></div>`;

export function chapterForm({ issue, modal, change, resetView, labelPage }, existing = null) {
  const name = existing?.name || 'Chapter ' + (issue.chapters.length + 1);
  const choices = issue.pages
    .map((p, i) =>
      p.cover ? '' : `<label><input type="checkbox" name="page" value="${i}">${labelPage(i)}</label>`
    )
    .join('');
  modal(
    existing ? 'Rename chapter' : 'New chapter',
    `<form>
    <label>Chapter name<input type="text" name="name" maxlength="80" required value="${esc(name)}"></label>
    ${
      existing
        ? ''
        : `<h3 class="sectionTitle">Include existing pages</h3><div class="chapterPages">${choices}</div>
      <p class="help">Leave all unchecked to start with a new blank page. Selected pages keep their reading order and artwork.</p>`
    }
    ${actions(existing ? 'Save' : 'Create chapter')}</form>`
  );
  const input = find('input');
  input.focus();
  input.select();
  find('form').onsubmit = (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    const indices = new FormData(e.target).getAll('page').map(Number);
    dialog.close();
    change(existing ? 'Rename chapter' : 'Create chapter', () => {
      if (existing) {
        existing.name = title;
        return;
      }
      const next = chapter(title);
      issue.chapters.push(next);
      if (!indices.length) indices.push(issue.pages.push(newPage('classic')) - 1);
      for (const i of indices) issue.pages[i].chapter = next.id;
      issue.current = indices[0];
      resetView();
    });
  };
}
export function removeChapter({ issue, modal, change }, current) {
  const other = issue.chapters.find((c) => c !== current);
  if (!other) return;
  modal(
    'Remove chapter',
    `<form><p>Move all pages and filed images from <strong>${esc(current.name)}</strong> to <strong>${esc(other.name)}</strong> and remove this chapter?</p>${actions('Move and remove')}</form>`
  );
  find('form').onsubmit = (e) => {
    e.preventDefault();
    dialog.close();
    change('Remove chapter', () => {
      for (const p of issue.pages) if (p.chapter === current.id) p.chapter = other.id;
      fileImages(other, current.files || []);
      issue.chapters = issue.chapters.filter((c) => c !== current);
    });
  };
}

export function organizeImages({ issue, assets, labelPage, change, modal }, scope, panelIndex) {
  const current = issue.pages[issue.current];
  let chapterId = current.chapter ?? 'cover';
  let pageIndex = scope === 'chapter' && !current.cover ? -1 : issue.current;
  let index = scope === 'panel' ? panelIndex : -1;
  const pending = new Map();
  let target, checks;
  const option = (id, label, chosen) =>
    `<option value="${id}" ${id === chosen ? 'selected' : ''}>${esc(label)}</option>`;
  modal(
    'Organize images',
    `<form>
    <p>File images with a chapter, page, or panel. These references stay in the library without adding layers.</p>
    <div class="destinations"><label>Chapter<select id="fileChapter">
    ${issue.chapters.map((c) => option(c.id, c.name, chapterId)).join('')}
    ${issue.pages.some((p) => p.cover) ? option('cover', 'Cover', chapterId) : ''}</select></label>
    <label>Page<select id="filePage"></select></label><label>Panel<select id="filePanel"></select></label></div>
    <div class="search">${icon('search', 16)}<input type="search" aria-label="Search library" placeholder="Search library"></div>
    <div class="between organizerActions"><span id="fileCount"></span><div class="row">
    <button type="button" id="fileAll">Select shown</button><button type="button" id="fileNone">Clear shown</button></div></div>
    <div id="fileImages"></div><p class="help">Placed artwork also appears automatically in its panel, page, and chapter.</p>
    ${actions('Save organization')}</form>`,
    'organizer'
  );
  const chapterSelect = find('#fileChapter'),
    pageSelect = find('#filePage'),
    panelSelect = find('#filePanel'),
    search = find('input[type=search]'),
    grid = find('#fileImages');
  const visible = () =>
    [...assets.values()].filter((a) => a.name.toLowerCase().includes(search.value.toLowerCase()));
  const count = () => (find('#fileCount').textContent = checks.size + ' filed');
  function renderCards() {
    const placed = imageIds(issue, target, false);
    grid.innerHTML =
      visible()
        .map(
          (a) => `<label>
      <span class="thumb ${a.alpha ? 'checker' : ''}"><img src="${thumb(a)}" loading="lazy" alt="">
      <input type="checkbox" value="${a.id}" ${checks.has(a.id) ? 'checked' : ''}>
      ${placed.has(a.id) ? '<span class="badge">Placed</span>' : ''}</span><span class="cut">${esc(a.name)}</span>
    </label>`
        )
        .join('') || '<div class="empty">No matching images</div>';
    count();
  }
  function refresh() {
    const p = issue.pages[pageIndex],
      nodes = p ? leaves(p.tree) : [];
    target = index >= 0 ? nodes[index] : p || issue.chapters.find((c) => c.id === chapterId);
    const chapterPages = issue.pages
      .map((page, i) => ((page.chapter ?? 'cover') === chapterId ? option(i, labelPage(i), pageIndex) : ''))
      .join('');
    pageSelect.innerHTML =
      (chapterId === 'cover' ? '' : option(-1, 'Entire chapter', pageIndex)) + chapterPages;
    panelSelect.disabled = !p;
    panelSelect.innerHTML =
      option(-1, p ? 'Entire page' : 'All panels', index) +
      nodes.map((_, i) => option(i, 'Panel ' + (i + 1), index)).join('');
    if (!pending.has(target)) pending.set(target, new Set(target.files || []));
    checks = pending.get(target);
    renderCards();
  }
  chapterSelect.onchange = () => {
    chapterId = chapterSelect.value;
    pageIndex = chapterId === 'cover' ? 0 : -1;
    index = -1;
    refresh();
  };
  pageSelect.onchange = () => {
    pageIndex = +pageSelect.value;
    index = -1;
    refresh();
  };
  panelSelect.onchange = () => {
    index = +panelSelect.value;
    refresh();
  };
  search.oninput = renderCards;
  grid.onchange = ({ target: t }) => {
    if (t.checked) checks.add(t.value);
    else checks.delete(t.value);
    count();
  };
  find('#fileAll').onclick = () => {
    visible().forEach((a) => checks.add(a.id));
    renderCards();
  };
  find('#fileNone').onclick = () => {
    visible().forEach((a) => checks.delete(a.id));
    renderCards();
  };
  find('form').onsubmit = (e) => {
    e.preventDefault();
    dialog.close();
    const changed = [...pending].filter(
      ([owner, ids]) => JSON.stringify([...ids]) !== JSON.stringify(owner.files || [])
    );
    if (changed.length)
      change('Organize images', () => {
        for (const [owner, ids] of changed) owner.files = [...ids];
      });
  };
  refresh();
}
