// Store reversible changes alongside the document. An edit to one layer should
// cost the same whether the workspace contains one page or a hundred.
const limit = 1000;
const isObject = (value) => value !== null && typeof value === 'object';

function differences(before, after, path, edits) {
  if (before === after) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length === after.length) {
      // A drag can shift hundreds of pages. Store their positions, not
      // two full copies of every page or layer that changed index.
      if (before.some((value, i) => value?.id !== after[i]?.id)) {
        const positions = new Map(before.map((value, i) => [value?.id, i]));
        const order = after.map((value) => positions.get(value?.id));
        if (
          !positions.has(undefined) &&
          positions.size === after.length &&
          !order.includes(undefined) &&
          new Set(order).size === order.length &&
          order.every((old, i) => JSON.stringify(before[old]) === JSON.stringify(after[i]))
        ) {
          edits.push({ path, order });
          return;
        }
      }
      before.forEach((value, i) => differences(value, after[i], [...path, i], edits));
      return;
    }
    // Keep just the inserted or removed span, including any simultaneous edits.
    let start = 0,
      a = before.length,
      b = after.length;
    const same = (i, j) => JSON.stringify(before[i]) === JSON.stringify(after[j]);
    while (start < Math.min(a, b) && same(start, start)) start++;
    while (a > start && b > start && same(a - 1, b - 1)) {
      a--;
      b--;
    }
    edits.push({ path, start, before: before.slice(start, a), after: after.slice(start, b) });
    return;
  }
  if (
    isObject(before) &&
    isObject(after) &&
    !Array.isArray(before) &&
    !Array.isArray(after) &&
    before.id === after.id
  ) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      // Navigation is recorded separately so visiting another page never
      // adds an edit or interferes with redo.
      if (key === 'current' || (!path.length && key === 'snap')) continue;
      differences(before[key], after[key], [...path, key], edits);
    }
    return;
  }
  edits.push({ path, before, after });
}

function apply(doc, edit, forward) {
  const { path, start, order } = edit;
  const value = forward ? edit.after : edit.before;
  let target = doc;
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw Error('Invalid edit');
    if (!order && start === undefined && i === path.length - 1) {
      if (value === undefined) delete target[key];
      else target[key] = structuredClone(value);
      return;
    }
    if (!Object.hasOwn(target, key)) throw Error('Missing edit target');
    target = target[key];
  }
  if (order) {
    if (
      !Array.isArray(target) ||
      order.length !== target.length ||
      new Set(order).size !== target.length ||
      !order.every((i) => Number.isInteger(i) && i >= 0 && i < target.length)
    )
      throw Error('Invalid reorder');
    const old = target.slice();
    order.forEach((index, i) => {
      target[forward ? i : index] = old[forward ? index : i];
    });
    return;
  }
  const old = forward ? edit.before : edit.after;
  target.splice(start, old.length, ...structuredClone(value));
}

export class EditHistory {
  constructor(saved) {
    const valid =
      saved?.version === 1 &&
      Array.isArray(saved.entries) &&
      Number.isInteger(saved.cursor) &&
      saved.cursor >= 0 &&
      saved.cursor <= saved.entries.length &&
      saved.entries.length <= limit;
    this.entries = valid ? saved.entries : [];
    this.cursor = valid ? saved.cursor : 0;
  }
  serialize() {
    return { version: 1, cursor: this.cursor, entries: this.entries };
  }
  begin(doc, selection) {
    return { doc: structuredClone(doc), selection, cursor: this.cursor, entries: this.entries };
  }
  // Reuse the starting state during one slider drag, text edit or held arrow.
  // Moving a slider back to its start restores even the previous redo branch.
  record(start, doc, selection, label, location) {
    const edits = [];
    differences(start.doc, doc, [], edits);
    if (!edits.length) {
      const changed = this.entries !== start.entries;
      this.entries = start.entries;
      this.cursor = start.cursor;
      return changed;
    }
    const entries = start.entries.slice(Math.max(0, start.cursor - limit + 1), start.cursor);
    entries.push({
      label,
      location,
      before: start.selection,
      after: selection,
      edits: structuredClone(edits),
    });
    this.entries = entries;
    this.cursor = entries.length;
    return true;
  }
  jump(doc, destination) {
    if (
      !Number.isInteger(destination) ||
      destination < 0 ||
      destination > this.entries.length ||
      destination === this.cursor
    )
      return;
    // Apply to a copy so a failed multi-step jump cannot leave half an edit.
    const next = structuredClone(doc);
    let position = this.cursor,
      selection;
    const forward = destination > position;
    while (position !== destination) {
      const entry = this.entries[forward ? position : position - 1];
      for (const edit of entry.edits) apply(next, edit, forward);
      selection = forward ? entry.after : entry.before;
      // Replaying each selection keeps inactive issues' current page valid
      // when a jump spans page deletions in more than one issue.
      next.current = selection.series;
      const series = next.series[next.current];
      series.current = selection.issue;
      const issue = series.issues[series.current];
      issue.current = selection.page;
      if (!issue.pages[issue.current]) throw Error('Missing history page');
      position += forward ? 1 : -1;
    }
    this.cursor = destination;
    return { doc: next, selection };
  }
}
