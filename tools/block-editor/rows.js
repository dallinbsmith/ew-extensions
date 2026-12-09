/*
 * Optional rows: which page row is which template row?
 *
 * When a template marks rows optional, page rows can no longer be matched by position, so each
 * template row is bound to at most one page row:
 * 1. Keyed rows (`key | value`, with the key cell labelled blank or IGNORE) bind by their key text.
 *    A missing optional keyed row is `absent`; a missing required one, or a key used twice in the
 *    template, is `invalid`. Later page rows repeating a bound key are `duplicates`.
 * 2. The remaining positional rows fall into windows between bound keyed rows. Inside a window,
 *    template rows are aligned in order with the page rows whose cell and field types fit; optional
 *    rows may be skipped. The alignment binding the most rows wins, but only if it is the only one
 *    that does (a memoised search counts ties, capped at 2). A tie leaves the window `invalid`.
 *    Rows that fit exactly one page row (anchors) split a window first, so a tie stays local.
 * 3. Page rows nothing binds are `extras`: shown read-only and edited in the document.
 *
 * Guarantees: bindings keep page order, an ambiguous match is never guessed (its fields become
 * read-only), and adding or removing a row is offered only when no other row's binding changes.
 */

export function matchFieldCount(fields, count) {
  if (fields.length === count) return fields;
  const content = fields.filter((field) => field.type !== 'text' || field.value);
  return content.length === count && content.every((field) => field.type === 'image') ? content : fields;
}

export const isIgnoredLabel = (label) => !label || label.toUpperCase() === 'IGNORE';
const collapse = (value) => `${value ?? ''}`.replace(/\s+/g, ' ').trim();
const rowKeyText = (value) => collapse(value).toLowerCase();
// A read-only or partial text descriptor holds only part of its cell (e.g. the link in "Do not <a>scale</a>").
const fieldKey = (field) => (field?.type === 'text' && !field.readOnly && !field.partial
  ? rowKeyText(field.value) || null : null);

/** A 2-cell `key | value` row's key; page rows are read without metadata. */
export function pageRowKey(row) {
  const fields = row?.cells?.length === 2 ? row.cells[0].fields : [];
  return fields.length === 1 ? fieldKey(fields[0]) : null;
}

const layouts = new WeakMap();

const optionalRowLayout = (definitions) => {
  const owner = (definitions || []).find((definition) => layouts.has(definition));
  return owner ? layouts.get(owner) : null;
};

// A row has a fixed key only when its first of two cells is one nonempty text field labelled
// blank or IGNORE; an authorable first cell stays positional.
function buildRowLayout(rows, isOptional) {
  const records = rows.map(({ index, cells, definitions, template }) => {
    const labelled = cells.flatMap((cell) => cell.labels).filter((label) => !isIgnoredLabel(label));
    const [first] = cells;
    const key = cells.length === 2 && first.labels.length === 1 && isIgnoredLabel(first.labels[0])
      ? fieldKey(first.fields[0]) : null;
    return {
      index,
      optional: labelled.some((label) => isOptional(label) === true),
      key,
      label: labelled[0] || '',
      cells,
      definitions,
      template,
    };
  });
  return records.some((record) => record.optional) ? { rows: records } : null;
}

/** Ties a layout to the definitions it was built from; `layoutRows` list definition positions. */
export function attachRowLayout(definitions, layoutRows, isOptional) {
  const layout = buildRowLayout(layoutRows, isOptional);
  if (!layout) return;
  layout.rows.forEach((record) => {
    record.definitions = record.definitions.map((position) => definitions[position]);
  });
  definitions.forEach((definition) => layouts.set(definition, layout));
}

function rowFits(record, row) {
  if (!row || row.cells.length !== record.cells.length) return false;
  return record.cells.every((cell, cellIndex) => {
    const fields = matchFieldCount(row.cells[cellIndex].fields, cell.fields.length);
    return fields.length >= cell.fields.length
      && cell.fields.every((field, fieldIndex) => fields[fieldIndex]?.type === field.type);
  });
}

const NO_ALIGNMENT = { bound: -1, count: 0 };

const tally = (best, option) => {
  if (option.bound !== best.bound) return option.bound > best.bound ? option : best;
  return { bound: best.bound, count: Math.min(2, best.count + option.count) };
};

/** Binds only when exactly one alignment covers every required row with the most bound rows. */
function alignRows(records, candidates, pageRows) {
  const memo = new Map();
  const fits = (i, k) => rowFits(records[i], pageRows[candidates[k]]);
  const best = (i, j) => {
    if (i === records.length) return { bound: 0, count: 1 };
    const id = i * (candidates.length + 1) + j;
    if (!memo.has(id)) {
      const bindings = candidates.slice(j).flatMap((_, offset) => {
        const next = fits(i, j + offset) ? best(i + 1, j + offset + 1) : NO_ALIGNMENT;
        return next.bound < 0 ? [] : [{ bound: next.bound + 1, count: next.count }];
      });
      const skip = records[i].optional ? [best(i + 1, j)] : [];
      memo.set(id, [...skip, ...bindings].filter((option) => option.bound >= 0).reduce(tally, NO_ALIGNMENT));
    }
    return memo.get(id);
  };
  const top = best(0, 0);
  if (top.bound < 0) return { feasible: false };
  if (top.count !== 1) return { feasible: true, bindings: null };
  const bindings = new Map();
  records.reduce((j, record, i) => {
    const target = best(i, j).bound;
    if (record.optional && best(i + 1, j).bound === target) return j;
    const k = candidates.findIndex((_, c) => c >= j && fits(i, c) && best(i + 1, c + 1).bound + 1 === target);
    bindings.set(record.index, candidates[k]);
    return k + 1;
  }, 0);
  return { feasible: true, bindings };
}

/** Splitting on these anchors keeps an ambiguity on one side from locking rows on the other. */
function positionalAnchors(records, candidates, pageRows) {
  const anchors = records.flatMap((record, i) => {
    const hits = record.optional ? [] : candidates.filter((page) => rowFits(record, pageRows[page]));
    return hits.length === 1 && !records.some((other, o) => o !== i && rowFits(other, pageRows[hits[0]]))
      ? [{ i, page: hits[0] }] : [];
  });
  return anchors.every((anchor, a) => !a || anchor.page > anchors[a - 1].page) ? anchors : [];
}

function alignWindow(records, candidates, pageRows, result) {
  const anchors = positionalAnchors(records, candidates, pageRows);
  const bounds = [{ i: -1, page: -1 }, ...anchors, { i: records.length, page: Infinity }];
  const parts = bounds.slice(1).map((end, a) => {
    const part = records.slice(bounds[a].i + 1, end.i);
    const within = candidates.filter((page) => page > bounds[a].page && page < end.page);
    return { records: part, aligned: alignRows(part, within, pageRows) };
  });
  // An anchor binds to the only page it fits, so if any part cannot be aligned, neither can the window.
  if (parts.some(({ aligned }) => !aligned.feasible)) {
    records.forEach(({ index }) => result.invalid.add(index));
    return;
  }
  anchors.forEach(({ i, page }) => result.bindings.set(records[i].index, page));
  parts.forEach(({ records: part, aligned: { bindings } }) => part.forEach(({ index }) => {
    if (bindings?.has(index)) result.bindings.set(index, bindings.get(index));
    else result[bindings ? 'absent' : 'invalid'].add(index);
  }));
}

const boundNeighbours = (rows, i, bindings) => {
  const bound = (row) => bindings.has(row.index);
  return [rows.slice(0, i).findLast(bound), rows.slice(i + 1).find(bound)]
    .map((row) => row && bindings.get(row.index));
};

function computeRowMap(layout, pageRows) {
  const result = {
    rows: layout.rows,
    bindings: new Map(),
    absent: new Set(),
    invalid: new Set(),
    extras: new Set(),
    duplicates: new Set(),
  };
  const keyCounts = new Map();
  layout.rows.forEach(({ key }) => { if (key) keyCounts.set(key, (keyCounts.get(key) || 0) + 1); });
  const reserved = new Set();
  const firstPage = new Map();
  pageRows.map(pageRowKey).forEach((key, page) => {
    if (!keyCounts.has(key)) return;
    reserved.add(page);
    if (keyCounts.get(key) > 1) return;
    if (firstPage.has(key)) result.duplicates.add(page);
    else firstPage.set(key, page);
  });
  layout.rows.forEach(({ index, key, optional }) => {
    if (!key) return;
    const unique = keyCounts.get(key) === 1;
    if (unique && firstPage.has(key)) result.bindings.set(index, firstPage.get(key));
    else result[optional && unique ? 'absent' : 'invalid'].add(index);
  });
  // Only keyed rows are bound so far, so the neighbours of a positional row are keyed rows.
  const windows = [];
  layout.rows.forEach((record, i) => {
    if (record.key) return;
    const [lo = -1, hi = pageRows.length] = boundNeighbours(layout.rows, i, result.bindings);
    const last = windows.at(-1);
    if (last && last.lo === lo && last.hi === hi
      && layout.rows.slice(last.end + 1, i).every((row) => !result.bindings.has(row.index))) {
      last.records.push(record);
      last.end = i;
    } else windows.push({ lo, hi, records: [record], end: i });
  });
  const pages = [...pageRows.keys()];
  windows.forEach((entry, w) => {
    const crossed = entry.lo >= entry.hi;
    const overlaps = windows.some((other, o) => o !== w && other.lo < other.hi
      && Math.max(entry.lo, other.lo) + 1 < Math.min(entry.hi, other.hi));
    if (crossed || overlaps) {
      entry.records.forEach(({ index }) => result.invalid.add(index));
      return;
    }
    const candidates = pages.filter((page) => page > entry.lo && page < entry.hi && !reserved.has(page));
    alignWindow(entry.records, candidates, pageRows, result);
  });
  const bound = new Set(result.bindings.values());
  result.extras = new Set(pages.filter((page) => !bound.has(page)));
  return result;
}

// Snapshot blocks are never mutated, so each block's map and plans are computed once per layout
// and reused by every render until the document changes.
const states = new WeakMap();

function rowState(block, definitions) {
  const layout = optionalRowLayout(definitions);
  if (!layout || !block) return null;
  const byLayout = states.get(block) ?? new Map();
  states.set(block, byLayout);
  if (!byLayout.has(layout)) {
    byLayout.set(layout, { layout, map: computeRowMap(layout, block.rows || []), plans: new Map() });
  }
  return byLayout.get(layout);
}

const memo = (plans, key, compute) => {
  if (!plans.has(key)) plans.set(key, compute());
  return plans.get(key);
};

/** Null when inactive (multi, or no optional row). */
export const mapBlockRows = (block, definitions) => rowState(block, definitions)?.map ?? null;

/** Only the value cell of a fixed-key row receives a default. */
export const rowDefaultValues = (record, defaultFor = () => undefined) => record.definitions
  .flatMap(({ cellIndex, fieldIndex, label }) => {
    const descriptor = record.cells[cellIndex].fields[fieldIndex];
    const value = defaultFor(label);
    if (descriptor?.type !== 'text' || descriptor.readOnly || (record.key && cellIndex !== 1)
      || value === undefined || value === '') return [];
    return [{ cellIndex, fieldIndex, value }];
  });

const defaultedRow = (record, defaults) => {
  const values = new Map(defaults
    .map(({ cellIndex, fieldIndex, value }) => [record.cells[cellIndex].fields[fieldIndex], value]));
  return values.size ? {
    ...record.template,
    cells: record.template.cells.map((cell) => ({
      ...cell,
      fields: cell.fields.map((field) => (values.has(field) ? { ...field, value: values.get(field) } : field)),
    })),
  } : record.template;
};

const keepsOthers = (map, next, templateIndex, shift, extras) => map.rows.every(({ index }) => index === templateIndex
  || (map.bindings.has(index) ? shift(map.bindings.get(index)) : undefined) === next.bindings.get(index))
  && next.extras.size === extras.length && extras.every((page) => next.extras.has(shift(page)));

/** Null unless the row can be inserted without changing any other binding. */
export function planRowInsertion(block, definitions, templateIndex, { defaultFor } = {}) {
  const state = rowState(block, definitions);
  if (!state?.map.absent.has(templateIndex)) return null;
  const { layout, map, plans } = state;
  const record = map.rows[templateIndex];
  const defaults = rowDefaultValues(record, defaultFor);
  return memo(plans, JSON.stringify(['add', templateIndex, defaults]), () => {
    const count = block.rows.length;
    const [before, after] = boundNeighbours(map.rows, templateIndex, map.bindings);
    const crossed = before !== undefined && after !== undefined && before >= after;
    if (crossed && !record.key) return null;
    const index = crossed ? count : after ?? (before === undefined ? count : before + 1);
    const next = computeRowMap(layout, block.rows.toSpliced(index, 0, defaultedRow(record, defaults)));
    const shift = (page) => (page >= index ? page + 1 : page);
    return next.bindings.get(templateIndex) === index && keepsOthers(map, next, templateIndex, shift, [...map.extras])
      ? { templateIndex, index, append: index === count } : null;
  });
}

/** The removed row must become absent or promote its first duplicate extra with the same key. */
export function planRowRemoval(block, definitions, templateIndex) {
  const state = rowState(block, definitions);
  const map = state?.map;
  if (!map?.rows[templateIndex]?.optional || map.invalid.has(templateIndex)
    || !map.bindings.has(templateIndex)) return null;
  return memo(state.plans, JSON.stringify(['remove', templateIndex]), () => {
    const pageIndex = map.bindings.get(templateIndex);
    const next = computeRowMap(state.layout, block.rows.toSpliced(pageIndex, 1));
    const shift = (page) => (page > pageIndex ? page - 1 : page);
    const { key } = map.rows[templateIndex];
    const duplicate = [...map.duplicates].find((page) => key && map.extras.has(page)
      && pageRowKey(block.rows[page]) === key);
    const promoted = next.bindings.has(templateIndex);
    if (!next.absent.has(templateIndex) && (!promoted || duplicate === undefined
      || next.bindings.get(templateIndex) !== shift(duplicate))) return null;
    const extras = [...map.extras].filter((page) => !promoted || page !== duplicate);
    return keepsOthers(map, next, templateIndex, shift, extras)
      && [...next.invalid].every((other) => map.invalid.has(other)) ? pageIndex : null;
  });
}

/** Page rows no template row claims, listed so the author knows to edit them in the document. */
export const describeExtraRows = (block, map) => [...map.extras].sort((a, b) => a - b)
  .map((pageRowIndex) => {
    const key = pageRowKey(block.rows[pageRowIndex]);
    const label = key ? collapse(block.rows[pageRowIndex].cells[0].fields[0].value) : '';
    return {
      pageRowIndex,
      label: key ? `${label}, row ${pageRowIndex + 1}` : `Row ${pageRowIndex + 1}`,
      duplicate: map.duplicates.has(pageRowIndex),
    };
  });
