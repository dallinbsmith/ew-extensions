import {
  attachRowLayout, isIgnoredLabel, mapBlockRows, matchFieldCount, pageRowKey,
} from './rows.js';

export const normalizeBlockName = (name) => (name || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
export const normalizeVariant = (value) => (value || '').split(',').map(normalizeBlockName).sort().join(',');
export const normalizeForSlashMenu = (value) => value?.toLowerCase().trim().replace(/\s+/g, '-');
export const targetKey = (target) => JSON.stringify(target);
// A link's href and button style are one draft value, so a change to either is a conflict for both.
export const linkPair = (href, buttonStyle) => JSON.stringify([href, buttonStyle ?? null]);
export const readLinkPair = (pair) => {
  const [href, buttonStyle] = JSON.parse(pair);
  return { href, buttonStyle };
};
export const sameTarget = (a, b) => !!a && !!b && a.attribute === b.attribute && a.index === b.index;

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
export function richValue(cell, rich) {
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
  if (!multi && typeof isOptional === 'function') attachRowLayout(definitions, layoutRows, isOptional);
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
      const at = entry.indexOf('=');
      const [title = '', value = ''] = (at < 0 ? [entry] : [entry.slice(0, at), entry.slice(at + 1)])
        .map((part) => part.trim());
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
  const own = edit && targetKey(field.target) === targetKey(edit.target);
  const value = own ? { ...field, [edit.property]: edit.value } : field;
  const pair = own && edit.property === 'linkValue' ? value.linkValue : linkPair(value.href, value.buttonStyle);
  return [fieldLayout(value), value.value, value.href === undefined ? undefined : pair,
    value.items?.map((item) => fieldContent(item, edit))];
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

  /**
   * After this session duplicated row `inserted - 1` of `target`, re-anchors drafts above the copy to the
   * host's exact reply, but only where the reply is the draft's own snapshot plus that one copied row.
   */
  rebaseInserted(reply, target, inserted) {
    const after = projectSnapshot(reply, this.rich);
    const block = after?.blocks?.find((entry) => sameTarget(entry.target, target));
    const copy = block?.rows[inserted];
    const source = block?.rows[inserted - 1];
    if (!copy || !source) return;
    if (JSON.stringify(rowContent(copy)) !== JSON.stringify(rowContent({ ...source, key: copy.key }))) return;
    this.drafts.forEach((draft) => {
      if (!sameTarget(draft.target, target) || draft.target.rowIndex >= inserted) return;
      const before = projectSnapshot(draft.snapshot, this.rich);
      const expected = before?.blocks && {
        ...before,
        blocks: before.blocks.map((entry) => (sameTarget(entry.target, target)
          ? { ...entry, rows: entry.rows.toSpliced(inserted, 0, copy) } : entry)),
      };
      const current = snapshotField(after, draft.target);
      if (expected && current && !current.readOnly && current[draft.property] === draft.base
        && JSON.stringify(fieldLayout(current)) === draft.layout
        && canIdentifyField(expected, after, draft.target)) {
        Object.assign(draft, this.capture(draft.target, reply), { snapshot: reply });
      }
    });
  }

  // Acknowledges a write against the host's exact reply, not the latest live document, so a newer
  // collaborator value stays a conflict for anything still waiting.
  acknowledge(edit, property, value, reply) {
    const draft = this.drafts.get(edit.key);
    if (!draft || draft !== edit.draft) return false;
    const projected = projectSnapshot(reply, this.rich);
    const current = snapshotField(projected, draft.target);
    // Rich text goes through acknowledgeRich. Plain text must come back exactly as sent; anything
    // else is someone else's edit.
    if (!current || current.readOnly || current[property] !== value) return false;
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
