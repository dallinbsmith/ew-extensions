export const normalizeBlockName = (name) => (name || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
export const normalizeVariant = (value) => (value || '').split(',').map(normalizeBlockName).sort().join(',');
export const normalizeForSlashMenu = (value) => value?.toLowerCase().trim().replace(/\s+/g, '-');
export const targetKey = (target) => JSON.stringify(target);
export const sameTarget = (a, b) => !!a && !!b && a.attribute === b.attribute && a.index === b.index;

export function matchFieldCount(fields, count) {
  if (fields.length === count) return fields;
  const content = fields.filter((field) => field.type !== 'text' || field.value);
  return content.length === count && content.every((field) => field.type === 'image') ? content : fields;
}

const isIgnoredLabel = (label) => !label || label.toUpperCase() === 'IGNORE';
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

const RICH_UNREADABLE = "This content is read-only: it has formatting or elements the rich text editor can't keep.";
const inspections = new WeakMap();

// Parsing a cell is costly and fields are resolved on every render, so the last results are kept per codec.
function inspectRich(inspectCell, html) {
  if (!inspections.has(inspectCell)) inspections.set(inspectCell, new Map());
  const cache = inspections.get(inspectCell);
  if (!cache.has(html)) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(html, inspectCell(html, { source: 'live' }));
  }
  return cache.get(html);
}

// A rich cell's value is its canonical key; until the codec loads, it is read-only and has no value.
function richValue(cell, rich) {
  if (!rich?.inspectCell) return { value: '', readOnly: true };
  const result = inspectRich(rich.inspectCell, cell.html);
  return result.ok ? { value: result.key, readOnly: false } : { value: '', readOnly: true, reason: RICH_UNREADABLE };
}

const richField = (cell, rich) => ({ type: 'richtext', target: cell.richTarget, ...richValue(cell, rich) });
const isRichTarget = (target) => target?.cellIndex !== undefined && target.fieldIndex === undefined;

const richCellKey = (multi, rowIndex, cellIndex) => `${multi ? '*' : rowIndex}-${cellIndex}`;

export function richProjection(definitions) {
  const rich = definitions.filter((definition) => definition.type === 'richtext');
  return rich.length ? { definitions, cellDefinitions: rich, multi: rich[0].multi } : null;
}

// A rich cell is compared as a single field, so saving it does not look like a structure change.
// Optional rows move a rich row on the page, so each set of rows finds its own bound page row.
function projectRows(rows, rich) {
  if (!rich) return rows;
  const map = mapBlockRows({ rows }, rich.definitions);
  const cells = new Set(rich.cellDefinitions.map(({ multi, rowIndex, cellIndex }) => (
    richCellKey(multi, map ? map.bindings.get(rowIndex) : rowIndex, cellIndex))));
  return rows.map((row, rowIndex) => ({
    ...row,
    cells: row.cells.map((cell, cellIndex) => (
      cells.has(richCellKey(rich.multi, rowIndex, cellIndex)) ? { ...cell, fields: [richField(cell, rich)] } : cell
    )),
  }));
}

function projectSnapshot(snapshot, rich) {
  if (!rich || !snapshot?.blocks) return snapshot;
  return {
    ...snapshot,
    blocks: snapshot.blocks.map((block) => (sameTarget(block.target, snapshot.selectedBlock)
      ? { ...block, rows: projectRows(block.rows, rich) } : block)),
  };
}

export function blockFieldStructure(block, { multi = false, includeRowKeys = false, rich = null } = {}) {
  const projected = projectRows(block?.rows || [], rich);
  const rows = multi ? projected.slice(0, 1) : projected;
  const shape = rows.map((row) => row.cells.map((cell) => {
    const types = cell.fields.map((field) => field.type);
    const images = cell.fields.filter((field) => field.type === 'image').length;
    return [types, images ? matchFieldCount(cell.fields, images).map((field) => field.type) : null];
  }));
  // Row keys are opt-in invalidation cues for optional-row templates, not row identity.
  return JSON.stringify(includeRowKeys ? [shape, rows.map(pageRowKey)] : shape);
}

const layouts = new WeakMap();

export const optionalRowLayout = (definitions) => {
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
  const whole = anchors.length && parts.some(({ aligned }) => !aligned.feasible);
  if (!whole) anchors.forEach(({ i, page }) => result.bindings.set(records[i].index, page));
  const used = whole ? [{ records, aligned: alignRows(records, candidates, pageRows) }] : parts;
  used.forEach(({ records: part, aligned: { bindings } }) => part.forEach(({ index }) => {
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

/** Null when inactive (multi, or no optional row). */
export function mapBlockRows(block, definitions) {
  const layout = optionalRowLayout(definitions);
  return layout && block ? computeRowMap(layout, block.rows || []) : null;
}

/** Only the value cell of a fixed-key row receives a default. */
export const rowDefaultValues = (record, defaultFor) => (typeof defaultFor === 'function' ? record.definitions
  .flatMap(({ cellIndex, fieldIndex, label }) => {
    const descriptor = record.cells[cellIndex].fields[fieldIndex];
    const value = defaultFor(label);
    if (descriptor?.type !== 'text' || descriptor.readOnly || (record.key && cellIndex !== 1)
      || value === undefined || value === '') return [];
    return [{ cellIndex, fieldIndex, value }];
  }) : []);

const defaultedRow = (record, defaultFor) => {
  const values = new Map(rowDefaultValues(record, defaultFor)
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
  const map = mapBlockRows(block, definitions);
  if (!map?.absent.has(templateIndex)) return null;
  const record = map.rows[templateIndex];
  const count = block.rows.length;
  const [before, after] = boundNeighbours(map.rows, templateIndex, map.bindings);
  const crossed = before !== undefined && after !== undefined && before >= after;
  if (crossed && !record.key) return null;
  const index = crossed ? count : after ?? (before === undefined ? count : before + 1);
  const rows = block.rows.toSpliced(index, 0, defaultedRow(record, defaultFor));
  const next = computeRowMap(optionalRowLayout(definitions), rows);
  const shift = (page) => (page >= index ? page + 1 : page);
  return next.bindings.get(templateIndex) === index && keepsOthers(map, next, templateIndex, shift, [...map.extras])
    ? { templateIndex, index, append: index === count } : null;
}

/** The removed row must become absent or promote its first duplicate extra with the same key. */
export const planRowRemoval = (block, definitions, templateIndex) => {
  const map = mapBlockRows(block, definitions);
  if (!map?.rows[templateIndex]?.optional || map.invalid.has(templateIndex)
    || !map.bindings.has(templateIndex)) return null;
  const pageIndex = map.bindings.get(templateIndex);
  const rows = block.rows.toSpliced(pageIndex, 1);
  const next = computeRowMap(optionalRowLayout(definitions), rows);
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
};

const fieldLines = (field) => {
  if (field.type === 'image') return [field.alt?.trim() || field.value || ''];
  if (field.type === 'list') return (field.items || []).flatMap(fieldLines).filter(Boolean);
  const value = field.value ?? '';
  return [field.href ? `${value} (${field.href})`.trim() : value];
};

const LINE_TAGS = new Set(['ADDRESS', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'LI', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TD', 'TH', 'TR', 'UL']);
const isLine = (node) => node.nodeType === Node.ELEMENT_NODE && LINE_TAGS.has(node.tagName);

/** Read from the DOM so nothing a field descriptor drops is lost. */
function plainText(nodes) {
  const text = { lines: [], line: '', prefix: '' };
  const flush = () => {
    const value = collapse(text.line);
    if (value) text.lines.push(`${text.prefix}${value}`);
    text.line = '';
  };
  const readElement = (element, depth) => {
    const breaks = LINE_TAGS.has(element.tagName);
    if (breaks) flush();
    const inner = element.tagName === 'UL' || element.tagName === 'OL' ? depth + 1 : depth;
    element.childNodes.forEach((child) => walk(child, inner));
    const href = element.tagName === 'A' && element.getAttribute('href');
    if (href) text.line += ` (${href})`;
    if (breaks) flush();
  };
  const readers = new Map([
    ['BR', flush],
    ['IMG', (image) => { text.line += ` ${image.getAttribute('alt')?.trim() || image.getAttribute('src') || ''} `; }],
    ['LI', (item, depth) => {
      flush();
      const list = item.parentElement;
      const marker = list?.tagName === 'OL'
        ? `${[...list.children].filter((child) => child.tagName === 'LI').indexOf(item) + 1}. ` : '- ';
      const outer = text.prefix;
      text.prefix = `${'  '.repeat(Math.max(0, depth - 1))}${marker}`;
      item.childNodes.forEach((child) => {
        walk(child, depth);
        if (isLine(child)) text.prefix = '  '.repeat(depth);
      });
      flush();
      text.prefix = outer;
    }],
  ]);
  function walk(node, depth) {
    if (node.nodeType === Node.TEXT_NODE) text.line += node.textContent;
    else if (node.nodeType === Node.ELEMENT_NODE) (readers.get(node.tagName) ?? readElement)(node, depth);
  }
  nodes.forEach((node) => walk(node, 0));
  flush();
  return text.lines;
}

// Parsing is inert (no scripts run, nothing loads); the last source is kept so re-renders skip it.
const parsedSource = new Map();

function sourceRowCells(source) {
  if (typeof source !== 'string' || !source) return null;
  if (!parsedSource.has(source)) {
    const element = new DOMParser().parseFromString(source, 'text/html').body.firstElementChild;
    const rows = element?.tagName === 'TABLE' ? [...element.rows].slice(1).map((row) => [...row.cells])
      : [...element?.children ?? []].map((row) => [...row.children]);
    parsedSource.clear();
    parsedSource.set(source, element ? rows : null);
  }
  return parsedSource.get(source);
}

// Mirrors describeBlock, so authored words around links or formatting are kept.
function cellSummaries(cell) {
  const groups = [];
  const run = [];
  const endRun = () => {
    if (run.some((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent.trim())) groups.push([...run]);
    run.length = 0;
  };
  const collect = (parent) => parent.childNodes.forEach((node) => {
    if (!isLine(node)) {
      run.push(node);
      return;
    }
    endRun();
    if (node.tagName !== 'BLOCKQUOTE') groups.push([node]);
    else {
      collect(node);
      endRun();
    }
  });
  collect(cell);
  endRun();
  return (groups.length ? groups : [[cell]]).map(plainText);
}

// Without the live source HTML, or if it does not match the block, the lossy field values are used.
// Nothing here is a write target.
export function describeExtraRows(block, map, source) {
  if (!block || !map) return [];
  const sourceRows = sourceRowCells(source);
  const matches = sourceRows?.length === block.rows.length
    && sourceRows.every((cells, index) => cells.length === block.rows[index].cells.length);
  return [...map.extras].sort((a, b) => a - b).map((pageRowIndex) => {
    const row = block.rows[pageRowIndex];
    const key = pageRowKey(row);
    return {
      pageRowIndex,
      key,
      label: key ? collapse(row.cells[0].fields[0].value) : `Row ${pageRowIndex + 1}`,
      duplicate: map.duplicates.has(pageRowIndex),
      cells: matches
        ? sourceRows[pageRowIndex].map(cellSummaries)
        : row.cells.map((cell) => cell.fields.map(fieldLines)),
    };
  });
}

export function buildBlockFieldDefinitions(match, {
  multi = false, includeIgnored = false, isOptional, rich = () => false,
} = {}) {
  if (!match || !('fields' in match.item)) return [];
  const { item, template } = match;
  const rows = item.fields?.rows;
  if (!rows || rows[0]?.cells.length !== 1 || rows[0].textContent.trim().toLowerCase() !== 'fields') {
    throw new Error('Block fields metadata must be a table with a Fields header.');
  }
  if (rows.length !== (multi ? 2 : template.rows.length + 1) || (multi && !template.rows.length)) {
    throw new Error(multi
      ? `Multi-item block fields metadata rows must contain exactly two rows: a Fields header and one shared first-item row. The library's ${template.rows.length} sample items do not need separate metadata rows, and a first template item must exist.`
      : 'Block fields metadata rows do not match the library template.');
  }
  const definitions = [];
  const layoutRows = [];
  [...rows].slice(1).forEach((row, rowIndex) => {
    const templateRow = template.rows[rowIndex];
    if (row.cells.length !== templateRow.cells.length) {
      throw new Error('Block fields metadata cells do not match the library template.');
    }
    const layoutRow = {
      index: rowIndex, cells: [], definitions: [], template: templateRow,
    };
    layoutRows.push(layoutRow);
    [...row.cells].forEach((cell, cellIndex) => {
      const labels = cell.children.length
        ? [...cell.children].map((el) => el.textContent.trim()) : [cell.textContent.trim()];
      if (labels.some(rich)) {
        if (labels.length !== 1) throw new Error('A rich text field must be the only field in its cell.');
        // A rich cell holds any content, so it fits every page cell when rows are mapped.
        layoutRow.cells.push({ labels, fields: [] });
        layoutRow.definitions.push(definitions.length);
        definitions.push({
          key: `${rowIndex}-${cellIndex}-rich`,
          label: labels[0],
          rowIndex,
          cellIndex,
          type: 'richtext',
          multi,
          rowCount: template.rows.length,
          cellCount: templateRow.cells.length,
        });
        return;
      }
      const fields = matchFieldCount(templateRow.cells[cellIndex].fields, labels.length);
      if (labels.length !== fields.length) throw new Error('Block field names do not match the library template content.');
      layoutRow.cells.push({ labels, fields });
      labels.forEach((label, fieldIndex) => {
        if (!includeIgnored && isIgnoredLabel(label)) return;
        layoutRow.definitions.push(definitions.length);
        definitions.push({
          key: `${rowIndex}-${cellIndex}-${fieldIndex}`,
          label,
          rowIndex,
          cellIndex,
          fieldIndex,
          type: fields[fieldIndex].type,
          multiline: fields[fieldIndex].multiline,
          itemMultiline: fields[fieldIndex].items?.map((entry) => entry.multiline),
          multi,
          rowCount: template.rows.length,
          cellCount: templateRow.cells.length,
          fieldCount: fields.length,
        });
      });
    });
  });
  const layout = !multi && typeof isOptional === 'function' ? buildRowLayout(layoutRows, isOptional) : null;
  if (layout) {
    layout.rows.forEach((record) => {
      record.definitions = record.definitions.map((position) => definitions[position]);
    });
    definitions.forEach((definition) => layouts.set(definition, layout));
  }
  return definitions;
}

const ROW_ERRORS = {
  invalid: 'This row is missing or cannot be told apart from similar rows in the selected block.',
};

const MISMATCH = 'This field does not match the selected block structure.';

const resolveRichField = (definition, cell, matches, fallbackKey, rich) => ({
  ...definition,
  ...(matches ? richValue(cell, rich) : { value: '', readOnly: true }),
  key: matches ? targetKey(cell.richTarget) : fallbackKey,
  target: matches ? cell.richTarget : null,
  items: [],
  error: matches ? '' : MISMATCH,
});

function resolveMappedFields(block, definitions, map, rich) {
  return definitions.flatMap((definition) => {
    if (map.absent.has(definition.rowIndex)) return [];
    const pageRowIndex = map.bindings.has(definition.rowIndex) ? map.bindings.get(definition.rowIndex) : null;
    const row = pageRowIndex === null ? undefined : block.rows[pageRowIndex];
    const cell = row?.cells[definition.cellIndex];
    const rowState = { pageRowIndex, rowStatus: row ? 'present' : 'invalid', itemIndex: undefined };
    if (definition.type === 'richtext') {
      const matches = row?.cells.length === definition.cellCount && !!cell?.richTarget;
      const field = resolveRichField(definition, cell, matches, `row-${definition.key}`, rich);
      return [{ ...field, ...rowState, error: row ? field.error : ROW_ERRORS.invalid }];
    }
    const fields = matchFieldCount(cell?.fields || [], definition.fieldCount);
    const field = fields[definition.fieldIndex];
    const matches = !!row && row.cells.length === definition.cellCount
      && fields.length >= definition.fieldCount && field?.type === definition.type;
    const error = matches || !row ? '' : MISMATCH;
    return [{
      ...definition,
      ...(matches ? field : { value: '', readOnly: true }),
      key: matches && field.target ? targetKey(field.target) : `row-${definition.key}`,
      target: matches ? field.target : null,
      multiline: definition.multiline || field?.multiline,
      items: matches && field.type === 'list' ? (field.items || []).map((entry, index) => ({
        ...entry,
        key: entry.target ? targetKey(entry.target) : `row-${definition.key}-item-${index}`,
        label: `Item ${index + 1}`,
        multiline: entry.multiline || definition.itemMultiline?.[index] || definition.itemMultiline?.[0],
      })) : [],
      ...rowState,
      error: row ? error : ROW_ERRORS.invalid,
    }];
  });
}

export function resolveBlockFields(block, definitions, { itemIndex = 0, rich = null } = {}) {
  if (!block) return [];
  const map = mapBlockRows(block, definitions);
  if (map) return resolveMappedFields(block, definitions, map, rich);
  return definitions.map((definition) => {
    const rowIndex = definition.multi ? itemIndex : definition.rowIndex;
    const row = block.rows[rowIndex];
    const cell = row?.cells[definition.cellIndex];
    if (definition.type === 'richtext') {
      const matches = (definition.multi || block.rows.length === definition.rowCount)
        && row?.cells.length === definition.cellCount && !!cell?.richTarget;
      return {
        ...resolveRichField(definition, cell, matches, `${rowIndex}-${definition.key}`, rich),
        itemIndex: definition.multi ? itemIndex : undefined,
      };
    }
    const fields = matchFieldCount(cell?.fields || [], definition.fieldCount);
    const field = fields[definition.fieldIndex];
    const matches = (definition.multi || block.rows.length === definition.rowCount)
      && row?.cells.length === definition.cellCount && fields.length >= definition.fieldCount
      && field?.type === definition.type;
    return {
      ...definition,
      ...(matches ? field : { value: '', readOnly: true }),
      key: matches && field.target ? targetKey(field.target) : `${rowIndex}-${definition.key}`,
      target: matches ? field.target : null,
      itemIndex: definition.multi ? itemIndex : undefined,
      multiline: definition.multiline || field?.multiline,
      items: matches && field.type === 'list' ? (field.items || []).map((entry, index) => ({
        ...entry,
        key: entry.target ? targetKey(entry.target) : `${rowIndex}-${definition.key}-item-${index}`,
        label: `Item ${index + 1}`,
        multiline: entry.multiline || definition.itemMultiline?.[index] || definition.itemMultiline?.[0],
      })) : [],
      error: matches ? '' : 'This field does not match the selected block structure.',
    };
  });
}

export function isMultiBlockConfigured(rows, name) {
  return (rows || []).some((row) => normalizeBlockName(row.block) === normalizeBlockName(name)
    && row.property?.toLowerCase().trim() === 'multi');
}

// Keyed by the parsed list, so a list's display type always comes from the row that won.
const listDisplay = new WeakMap();
const displayType = (value) => {
  const type = `${value ?? ''}`.trim().toLowerCase();
  return type === 'select' || type === 'radio' ? type : '';
};

export function processBlockOptions(data) {
  const map = new Map();
  (data || []).forEach((row) => {
    if (!row?.blocks || !row.key || !row.values) return;
    const values = row.values.split('|').map((entry) => {
      const [title = '', value = ''] = entry.split('=').map((part) => part.trim());
      return { title: title || value, value: value || title };
    }).filter(({ value }) => value);
    if (!values.length) return;
    const type = displayType(row.type);
    if (type) listDisplay.set(values, type);
    row.blocks.split(',').forEach((name) => {
      const key = normalizeForSlashMenu(name);
      if (!map.has(key)) map.set(key, new Map());
      map.get(key).set(normalizeForSlashMenu(row.key), values);
    });
  });
  map.forEach((options, name) => {
    if (name !== 'all') {
      map.get('all')?.forEach((values, key) => {
        if (!options.has(key)) options.set(key, values);
      });
    }
  });
  const get = map.get.bind(map);
  map.get = (name) => get(normalizeForSlashMenu(name)) || get('all');
  return map;
}

/** The `fields` sheet type overrides the list's own display, except on the fallback from a broken binding. */
export function resolveFieldOptions(options, { binding, optionKey, type } = {}) {
  const lookup = (key) => {
    const values = key?.trim() ? options?.get(normalizeForSlashMenu(key)) : undefined;
    return values?.length ? values : undefined;
  };
  const bound = lookup(binding);
  const values = bound ?? lookup(optionKey);
  if (!values) return { values: undefined, optionDisplay: '' };
  const override = bound || !binding?.trim() ? displayType(type) : '';
  return { values, optionDisplay: override || listDisplay.get(values) || 'select' };
}

const fieldLayout = (field) => [field.type, field.tagName, field.href !== undefined];
const cellLayout = (cell) => [cell.colspan, cell.rowspan, cell.fields.map(fieldLayout)];
const rowLayout = (row) => row.cells.map(cellLayout);
const blockLayout = (block) => [block.name, block.variant, block.rows.map(rowLayout)];

function fieldContent(field, edit) {
  const value = edit && targetKey(field.target) === targetKey(edit.target)
    ? { ...field, [edit.property]: edit.value } : field;
  return [fieldLayout(value), value.value, value.href, value.items?.map((item) => fieldContent(item, edit))];
}
const cellContent = (cell, edit) => cell.fields.map((field) => fieldContent(field, edit));
const rowContent = (row, edit) => [row.key, row.cells.map((cell) => cellContent(cell, edit))];
const blockContent = (block, edit) => [
  blockLayout(block), block.rows.map((row) => rowContent(row, edit)),
];

function samePosition(before, after, index, layout, content, edit) {
  if (before.length !== after.length || !before[index] || !after[index]) return false;
  if (before[index].key !== after[index].key) return false;
  const shape = JSON.stringify(layout(before[index]));
  if (shape !== JSON.stringify(layout(after[index]))) return false;
  const previous = before.map((entry) => JSON.stringify(content(entry, edit)));
  const current = after.map((entry) => JSON.stringify(content(entry)));
  if (previous[index] === current[index]) return true;
  if (previous.some((value, i) => i !== index && value === current[index])
    || current.some((value, i) => i !== index && value === previous[index])) return false;
  // Without stable keys, several changed siblings of the same shape may have been reordered.
  return before[index].key !== undefined || before.filter((entry, i) => (
    JSON.stringify(layout(entry)) === shape && previous[i] !== current[i]
  )).length === 1;
}

function snapshotField(snapshot, target) {
  const block = snapshot?.blocks?.find((entry) => sameTarget(entry.target, target));
  const fields = block?.rows[target.rowIndex]?.cells[target.cellIndex]?.fields || [];
  return fields.flatMap((field) => [field, ...(field.items || [])])
    .find((field) => targetKey(field.target) === targetKey(target));
}

function canIdentifyField(before, after, target, edit) {
  if (!before?.blocks || !after?.blocks || before.documentId !== after.documentId
    || after.editable === false || !sameTarget(before.selectedBlock, target)
    || !sameTarget(after.selectedBlock, target)) return false;
  const index = before.blocks.findIndex((block) => sameTarget(block.target, target));
  if (index !== after.blocks.findIndex((block) => sameTarget(block.target, target))
    || !samePosition(before.blocks, after.blocks, index, blockLayout, blockContent, edit)) return false;
  const previous = before.blocks[index];
  const current = after.blocks[index];
  if (!samePosition(previous.rows, current.rows, target.rowIndex, rowLayout, rowContent, edit)) {
    return false;
  }
  const previousCells = previous.rows[target.rowIndex].cells;
  const currentCells = current.rows[target.rowIndex].cells;
  if (!samePosition(previousCells, currentCells, target.cellIndex, cellLayout, cellContent, edit)) {
    return false;
  }
  if (target.fieldIndex === undefined) return true;
  const previousFields = previousCells[target.cellIndex].fields;
  const currentFields = currentCells[target.cellIndex].fields;
  if (!samePosition(previousFields, currentFields, target.fieldIndex, fieldLayout, fieldContent, edit)) {
    return false;
  }
  return target.itemIndex === undefined || samePosition(
    previousFields[target.fieldIndex].items || [],
currentFields[target.fieldIndex].items || [],
target.itemIndex,
fieldLayout,
fieldContent,
edit,
  );
}

export class EditorSession {
  constructor() {
    this.snapshot = null;
    this.drafts = new Map();
  }

  receive(snapshot) {
    if (this.snapshot?.documentId !== snapshot.documentId) this.drafts.clear();
    this.snapshot = snapshot;
  }

  capture(target, snapshot = this.snapshot) {
    if (!snapshot || !target) return null;
    const { documentId, revision, liveBlockSignature } = snapshot;
    return {
      documentId,
      revision,
      target,
      ...(liveBlockSignature === undefined ? {} : { liveBlockSignature }),
    };
  }

  draft(field, property, value) {
    const key = `${targetKey(field.target)}:${property}`;
    if (!this.drafts.has(key)) {
      this.drafts.set(key, {
        ...this.capture(field.target),
        snapshot: this.snapshot,
        property,
        base: field[property],
        layout: JSON.stringify(fieldLayout(field)),
      });
    }
    this.drafts.get(key).value = value;
    return key;
  }

  value(field, property) {
    return this.drafts.get(`${targetKey(field.target)}:${property}`)?.value ?? field[property];
  }

  _rebase(draft, edit) {
    const snapshot = projectSnapshot(this.snapshot, this.rich);
    const current = snapshotField(snapshot, draft.target);
    const unchanged = current
      ? !current.readOnly && JSON.stringify(fieldLayout(current)) === draft.layout
        && current[draft.property] === draft.base
        && canIdentifyField(projectSnapshot(draft.snapshot, this.rich), snapshot, draft.target, edit)
      : this.snapshot === draft.snapshot && !this.snapshot?.blocks;
    if (unchanged) Object.assign(draft, this.capture(draft.target), { snapshot: this.snapshot });
    return unchanged;
  }

  edit(field, property, value) {
    const key = `${targetKey(field.target)}:${property}`;
    const draft = this.drafts.get(key);
    if (value === (draft?.base ?? field[property])) {
      // A rich draft always saves its latest value, so returning to the base discards it.
      if (!draft || draft.value === value || isRichTarget(draft.target)) this.drafts.delete(key);
      return null;
    }
    if (!draft) return { key, request: this.capture(field.target), snapshot: this.snapshot, conflict: false };
    const unchanged = this._rebase(draft);
    return {
      key,
      draft,
      request: this.capture(draft.target, draft.snapshot),
      snapshot: draft.snapshot,
      conflict: !unchanged,
    };
  }

  // Acknowledges a write against the host's exact reply, not the latest live document, so a newer
  // collaborator value stays a conflict for anything still waiting.
  acknowledge(edit, property, value, reply) {
    const draft = this.drafts.get(edit.key);
    if (!draft || draft !== edit.draft) return false;
    const projected = projectSnapshot(reply, this.rich);
    const current = snapshotField(projected, draft.target);
    if (!current || current.readOnly) return false;
    // DA normalizes markup as it stores it, so its stored value becomes the base, not what was sent.
    const own = { target: draft.target, property, value: current[property] };
    if (!canIdentifyField(projectSnapshot(edit.snapshot, this.rich), projected, draft.target, own)) return false;
    this._settle(edit, draft, reply, own, draft.value === value);
    return true;
  }

  // Acknowledges a rich write against the host's exact reply, not the latest live document: the
  // reply's value becomes the base, and the draft goes unless newer typing is waiting.
  acknowledgeRich(edit, { reply, richAck }) {
    const draft = this.drafts.get(edit.key);
    if (!draft || draft !== edit.draft || !richAck.received.ok) return false;
    const own = { target: draft.target, property: 'value', value: richAck.received.key };
    // The reply must hold this same field: same block, row and cell, with everything else as it was sent.
    const projected = projectSnapshot(reply, this.rich);
    const field = snapshotField(projected, draft.target);
    if (!field || field.readOnly || field.value !== own.value
      || !canIdentifyField(projectSnapshot(edit.snapshot, this.rich), projected, draft.target, own)) return false;
    this._settle(edit, draft, reply, own, draft.value === richAck.sentKey || draft.value === own.value);
    return true;
  }

  _settle(edit, draft, reply, own, done) {
    draft.base = own.value;
    Object.assign(draft, this.capture(draft.target, reply), { snapshot: reply });
    if (done) this.drafts.delete(edit.key);
    this.drafts.forEach((pending) => {
      if (pending === draft) return;
      const ownEdit = pending.revision === edit.request.revision
        && pending.liveBlockSignature === edit.request.liveBlockSignature ? own : undefined;
      this._rebase(pending, ownEdit);
    });
  }
}
