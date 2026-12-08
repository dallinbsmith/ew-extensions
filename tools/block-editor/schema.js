import { normalizeBlockName } from './fields.js';

const SETTINGS = ['type', 'help', 'placeholder', 'default', 'options'];
// `select` and `radio` only choose how a field with an option list is shown.
const TYPES = new Set(['text', 'textarea', 'select', 'radio']);
const SCALARS = new Set(['string', 'number', 'boolean']);

const READERS = {
  type: (value) => (TYPES.has(value.toLowerCase()) ? value.toLowerCase() : ''),
};

export const labelKey = (value) => `${value ?? ''}`.trim().toLowerCase().replace(/\s+/g, ' ');

const tokens = (value) => [...new Set(`${value ?? ''}`.split(',').map(normalizeBlockName).filter(Boolean))];

function readCells(row) {
  const cells = new Map();
  for (const [header, value] of Object.entries(row)) {
    const name = header.trim().toLowerCase();
    if (!cells.has(name)) cells.set(name, SCALARS.has(typeof value) ? `${value}`.trim() : '');
  }
  return cells;
}

// rank orders the merge: unqualified `all` rows, unqualified named rows, then rows whose variant
// tokens are all present (fewer tokens first, `all` before named at the same count).
function toRule(row, index, name, variants) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const cells = readCells(row);
  const blocks = tokens(cells.get('block'));
  const named = blocks.includes(name) ? 1 : 0;
  const label = cells.get('field');
  if (!label || (!named && !blocks.includes('all'))) return null;
  const variant = cells.get('variant');
  const required = tokens(variant);
  if (required.length ? !required.every((token) => variants.includes(token)) : variant) return null;
  return { cells, index, label, rank: required.length ? [2, required.length, named] : [named, 0, 0] };
}

const compareRules = (a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]
  || a.index - b.index;

/** Later matching rules override only their non-empty, valid columns. */
export function resolveFieldSchema(rows, name, variant) {
  const schema = new Map();
  const block = normalizeBlockName(name);
  if (!Array.isArray(rows) || !block) return schema;
  const variants = tokens(variant);
  const rules = rows.flatMap((row, index) => toRule(row, index, block, variants) ?? []).sort(compareRules);
  for (const { cells, label } of rules) {
    const key = labelKey(label);
    const entry = schema.get(key) ?? schema.set(key, {
      label, type: '', help: '', placeholder: '', default: '', options: '',
    }).get(key);
    for (const setting of SETTINGS) {
      const value = (READERS[setting] ?? String)(cells.get(setting) ?? '');
      if (value) entry[setting] = value;
    }
  }
  return schema;
}
