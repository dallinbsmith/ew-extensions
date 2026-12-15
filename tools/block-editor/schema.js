import { normalizeBlockName } from './fields.js';

// required/min/max/severity are validation rules; they stay absent until a valid cell sets them.
const SETTINGS = [
  'type', 'help', 'placeholder', 'default', 'options', 'show-when', 'token', 'optional', 'required', 'min', 'max', 'severity',
  'marks', 'styles', 'section',
];
// `select` and `radio` only choose how a field with an option list is shown.
// `number` only switches validation to numeric syntax and range; it does not change the control.
const TYPES = new Set(['text', 'textarea', 'select', 'radio', 'boolean', 'number', 'richtext', 'video']);
const SCALARS = new Set(['string', 'number', 'boolean']);
const FLAGS = new Map([
  ...['true', 'yes', 'y', '1', 'x'].map((value) => [value, true]),
  ...['false', 'no', 'n', '0'].map((value) => [value, false]),
]);
const SEVERITIES = new Set(['error', 'warning']);
// Plain signed decimals only: Number() alone would also accept hex, binary, octal and exponents.
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function parseDecimal(text) {
  const number = typeof text === 'string' && DECIMAL.test(text) ? Number(text) : NaN;
  return Number.isFinite(number) ? number : null;
}

export const splitTokens = (text) => (typeof text === 'string'
  ? text.split(',').map((token) => token.trim()).filter(Boolean) : []);

// A comma or closing parenthesis cannot round-trip through `Name (a, b)`.
const writable = (token) => !token.includes(',') && !token.includes(')');
const usableToken = (token) => !!normalizeBlockName(token) && writable(token);

// toString() writes very small or large numbers with an exponent, which DECIMAL would later reject.
const readNumber = (value) => {
  const normalized = parseDecimal(value)?.toString() ?? '';
  return !normalized || DECIMAL.test(normalized) ? normalized : value;
};
// Rich text `marks`/`styles` are unique lowercase tokens; unknown ones are reported by the editor.
// A cell of only commas is an empty list: it clears an inherited restriction, allowing everything.
const readList = (value) => (value.trim() ? [...new Set(splitTokens(value.toLowerCase()))] : '');
const READERS = {
  type: (value) => (TYPES.has(value.toLowerCase()) ? value.toLowerCase() : ''),
  token: (value) => (usableToken(value) ? value : ''),
  optional: (value) => FLAGS.get(value.toLowerCase()) ?? '',
  required: (value) => FLAGS.get(value.toLowerCase()) ?? '',
  min: readNumber,
  max: readNumber,
  severity: (value) => (SEVERITIES.has(value.toLowerCase()) ? value.toLowerCase() : ''),
  marks: readList,
  styles: readList,
};

export const labelKey = (value) => `${value ?? ''}`.trim().toLowerCase().replace(/\s+/g, ' ');

const tokens = (value) => [...new Set(splitTokens(value).map(normalizeBlockName).filter(Boolean))];

// A token that normalizes to empty (e.g. `-`) keeps its exact spelling as an opaque identity;
// the leading space can never occur in a normalized name.
const identity = (token) => normalizeBlockName(token) || ` ${token}`;

export const tokenKeys = (variant) => [...new Set(splitTokens(variant).map(identity))];

export function hasToken(variant, token) {
  const key = typeof token === 'string' && normalizeBlockName(token);
  return !!key && tokenKeys(variant).includes(key);
}

export function sameTokens(a, b) {
  const left = new Set(tokenKeys(a));
  const right = tokenKeys(b);
  return left.size === right.length && right.every((key) => left.has(key));
}

/** Added tokens take the place of the first removed one, else go at the end. */
export function replaceTokens(variant, remove = [], add = []) {
  const removed = new Set(remove.map(normalizeBlockName));
  const kept = new Map();
  let anchor;
  for (const token of splitTokens(variant)) {
    const key = identity(token);
    if (removed.has(key)) anchor ??= kept.size;
    else if (!kept.has(key)) kept.set(key, token);
  }
  const added = new Map();
  for (const token of add.map((value) => value.trim())) {
    const key = normalizeBlockName(token);
    if (key && !kept.has(key) && !added.has(key)) added.set(key, token);
  }
  return [...kept.values()].toSpliced(anchor ?? kept.size, 0, ...added.values()).join(', ');
}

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
  if (required.length ? variants && !required.every((token) => variants.includes(token)) : variant) return null;
  return {
    cells, index, label, required, rank: required.length ? [2, required.length, named] : [named, 0, 0],
  };
}

const compareRules = (a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]
  || a.index - b.index;

function mergeRules(rules) {
  const schema = new Map();
  for (const { cells, label } of rules) {
    const key = labelKey(label);
    const entry = schema.get(key) ?? schema.set(key, {
      label, type: '', help: '', placeholder: '', default: '', options: '', token: '',
    }).get(key);
    for (const setting of SETTINGS) {
      const value = (READERS[setting] ?? String)(cells.get(setting) ?? '');
      if (value !== '') entry[setting] = value;
    }
  }
  return schema;
}

// Later matching rules override only their non-empty, valid columns;
// an explicit false `optional` clears an inherited true.
export function resolveFieldSchema(rows, name, variant) {
  const block = normalizeBlockName(name);
  if (!block) return new Map();
  const variants = tokens(variant);
  return mergeRules(rows.flatMap((row, index) => toRule(row, index, block, variants) ?? []).sort(compareRules));
}

// A small reduce instead of Map.groupBy (ES2024), which needs Safari 17.4+.
export const groupBy = (items, keyOf) => items.reduce((groups, item) => {
  const key = keyOf(item);
  groups.set(key, [...(groups.get(key) ?? []), item]);
  return groups;
}, new Map());

// Comparisons this grammar does not support: a rule containing one is ignored rather than misread.
const UNSUPPORTED = ['==', '!=', '<=', '>=', '~='];
const IS_SET = ' is set';
const IN = ' in ';

/** A name may contain ` in ` and a value `=`, so the caller keeps the reading whose field exists. */
export function parseShowWhen(value) {
  const text = typeof value === 'string' ? labelKey(value) : '';
  if (UNSUPPORTED.some((op) => text.includes(op))) return [];
  const readings = text.endsWith(IS_SET) ? [[text.slice(0, -IS_SET.length)]] : [];
  // Everything after the first `=` is one literal value, including any `|`, `=` or ` in `.
  const equals = text.indexOf('=');
  if (equals >= 0) readings.push([text.slice(0, equals), [text.slice(equals + 1)]]);
  // Every ` in ` is a possible split, including overlapping ones (`sign in in a|b`).
  for (let at = text.indexOf(IN); at >= 0; at = text.indexOf(IN, at + 1)) {
    readings.push([text.slice(0, at), text.slice(at + IN.length).split('|')]);
  }
  return readings.flatMap(([name, list]) => {
    const field = labelKey(name);
    const values = list?.map(labelKey);
    if (!field || field.includes('=') || field.includes('|') || values?.some((entry) => !entry)) return [];
    return values ? { field, op: 'in', values } : { field, op: 'set' };
  });
}

function findController(field, labels) {
  const known = parseShowWhen(field.schema?.['show-when']).filter((rule) => labels.has(rule.field));
  const [rule] = known;
  const [controller, duplicate] = labels.get(rule?.field) ?? [];
  if (known.length !== 1 || duplicate || controller === field || controller.type !== 'text'
    || !controller.target || controller.error) return null;
  return { controller, rule };
}

// Each field has at most one controller, so following them either ends or comes back around.
function inCycle(field, edges) {
  const seen = new Set();
  for (let current = edges.get(field).controller; edges.has(current) && !seen.has(current);
    current = edges.get(current).controller) {
    if (current === field) return true;
    seen.add(current);
  }
  return false;
}

/** Rules without one valid controller, or in a cycle, fail open. */
export function projectShowWhen(fields, valueOf) {
  if (!fields.some((field) => field.schema?.['show-when'])) {
    return { fields, controllers: new Set(), configured: false };
  }
  const edges = new Map();
  for (const scope of groupBy(fields, (field) => field.itemIndex ?? -1).values()) {
    const labels = groupBy(scope, (field) => labelKey(field.label));
    for (const field of scope) {
      const edge = findController(field, labels);
      if (edge) edges.set(field, edge);
    }
  }
  [...edges.keys()].filter((field) => inCycle(field, edges)).forEach((field) => edges.delete(field));
  const visible = new Map();
  const isVisible = (field) => {
    const edge = edges.get(field);
    if (!edge) return true;
    if (!visible.has(field)) {
      const value = labelKey(valueOf(edge.controller));
      const matches = edge.rule.op === 'set' ? !!value : edge.rule.values.includes(value);
      visible.set(field, matches && isVisible(edge.controller));
    }
    return visible.get(field);
  };
  return {
    fields: fields.map((field) => (isVisible(field) ? field : { ...field, hidden: true })),
    controllers: new Set([...edges.values()].map(({ controller }) => controller.key)),
    configured: true,
  };
}

// UE `condition` is JsonLogic. EW evaluates this subset, with json-logic-js's meaning for each operator.
export const CONDITION_OPERATORS = new Set(['var', '==', '===', '!=', '!==', '!', '!!', 'and', 'or', 'in']);
const truthy = (value) => (Array.isArray(value) ? value.length > 0 : !!value);
const argsOf = (rule, op) => [rule[op]].flat();

/** The field names a condition reads; document.js has already rejected anything outside the subset. */
export function conditionVars(rule) {
  if (Array.isArray(rule)) return rule.flatMap(conditionVars);
  if (!rule || typeof rule !== 'object') return [];
  const [op] = Object.keys(rule);
  return op === 'var' ? [argsOf(rule, op)[0]] : argsOf(rule, op).flatMap(conditionVars);
}

/* eslint-disable eqeqeq -- JsonLogic `==` and `!=` are JavaScript's loose comparisons. */
const COMPARE = {
  '==': (a, b) => a == b,
  '===': (a, b) => a === b,
  '!=': (a, b) => a != b,
  '!==': (a, b) => a !== b,
};
/* eslint-enable eqeqeq */

export function evaluateCondition(rule, read) {
  if (Array.isArray(rule)) return rule.map((entry) => evaluateCondition(entry, read));
  if (!rule || typeof rule !== 'object') return rule;
  const [op] = Object.keys(rule);
  const args = argsOf(rule, op);
  if (op === 'var') return read(args[0]);
  const values = args.map((arg) => evaluateCondition(arg, read));
  if (COMPARE[op]) return COMPARE[op](values[0], values[1]);
  if (op === '!') return !truthy(values[0]);
  if (op === '!!') return truthy(values[0]);
  if (op === 'in') return typeof values[1]?.includes === 'function' && values[1].includes(values[0]);
  // `and` returns the first falsy value or the last one; `or` the first truthy value or the last one.
  const stop = values.findIndex((value) => truthy(value) === (op === 'or'));
  return values[stop === -1 ? values.length - 1 : stop];
}

/**
 * Model fields with a `condition` show when it is true. A `var` reads the field with that name in the
 * same item; a hidden field reads as empty, so its dependents hide with it unless the rule says otherwise.
 */
export function projectModelConditions(fields, valueOf) {
  if (!fields.some((field) => field.condition !== undefined)) {
    return { fields, controllers: new Set(), configured: false };
  }
  const scopes = groupBy(fields, (field) => field.itemIndex ?? -1);
  const named = (field, name) => scopes.get(field.itemIndex ?? -1).find((other) => other.name === name);
  const visible = new Map();
  const isVisible = (field, path = new Set()) => {
    if (field.condition === undefined || path.has(field)) return true;
    if (!visible.has(field)) {
      const read = (name) => {
        const other = named(field, name);
        return other && isVisible(other, new Set([...path, field])) ? String(valueOf(other) ?? '').trim() : '';
      };
      visible.set(field, truthy(evaluateCondition(field.condition, read)));
    }
    return visible.get(field);
  };
  const controllers = fields.flatMap((field) => (field.condition === undefined ? [] : conditionVars(field.condition)
    .map((name) => named(field, name)?.key).filter(Boolean)));
  return {
    fields: fields.map((field) => (isVisible(field) ? field : { ...field, hidden: true })),
    controllers: new Set(controllers),
    configured: true,
  };
}

/**
 * Each label resolves with its own token added, so a switch stays available when off.
 * A label whose rows name more than one token is ambiguous and gets no switch.
 */
export function getTokenFields(rows, name, variant) {
  const block = normalizeBlockName(name);
  if (!block) return [];
  const rules = rows.flatMap((row, index) => toRule(row, index, block) ?? []).sort(compareRules);
  const present = tokens(variant);
  return [...groupBy(rules, (rule) => labelKey(rule.label))].flatMap(([key, labelRules]) => {
    const named = new Set(labelRules.map(({ cells }) => cells.get('token')).filter(usableToken).map(normalizeBlockName));
    if (named.size !== 1) return [];
    const [token] = named;
    const applicable = labelRules.filter(({ required }) => required.every((t) => t === token || present.includes(t)));
    const entry = mergeRules(applicable).get(key);
    return entry?.type === 'boolean' && normalizeBlockName(entry.token) === token ? [{ entry, first: applicable[0] }] : [];
  }).sort((a, b) => compareRules(a.first, b.first)).map(({ entry }) => entry);
}

// `variant: <group>` keys reserve the namespace; anything else is a regular option list.
function groupName(key = '') {
  const colon = key.indexOf(':');
  return colon >= 0 && key.slice(0, colon).trimEnd().toLowerCase() === 'variant' ? key.slice(colon + 1).trim() : null;
}

const isRow = (row) => !!row && typeof row === 'object' && !Array.isArray(row);

export const isVariantGroupRow = (row) => isRow(row) && groupName(readCells(row).get('key')) !== null;

function toChoice(entry) {
  const equals = entry.indexOf('=');
  const value = entry.slice(equals + 1).trim();
  return { value, label: (equals < 0 ? '' : entry.slice(0, equals).trim()) || value };
}

/** Builds a variant group from `{ label, value }` choices, as read from the options sheet or a model. */
export function variantGroup(name, type, list) {
  const choices = new Map();
  for (const choice of list) {
    const key = normalizeBlockName(choice.value);
    if (key && !choices.has(key)) choices.set(key, choice);
  }
  if (!choices.size) return null;
  const all = [...choices.values()];
  return {
    name,
    type,
    options: all.filter(({ value }) => writable(value)),
    unusable: all.filter(({ value }) => !writable(value)),
  };
}

function toGroup(cells, block) {
  const name = groupName(cells.get('key'));
  if (!name || !tokens(cells.get('blocks')).includes(block)) return null;
  const type = cells.get('type')?.toLowerCase() === 'many' ? 'many' : 'one';
  return variantGroup(name, type, (cells.get('values') ?? '').split('|').map(toChoice));
}

/** `all` is no wildcard here, and a later row replaces a group. */
export function getVariantGroups(rows, name) {
  const block = normalizeBlockName(name);
  if (!block) return [];
  const groups = new Map();
  for (const row of rows.filter(isRow)) {
    const group = toGroup(readCells(row), block);
    if (group) groups.set(labelKey(group.name), group);
  }
  return [...groups.values()];
}

const characters = (n) => `${n} character${n === 1 ? '' : 's'}`;

// Text measures length in code points against whole, non-negative bounds; numbers compare values.
const MEASURES = {
  text: {
    read: (text) => [...text].length,
    bound: (n) => (Number.isInteger(n) && n >= 0 ? n : null),
    min: (n) => `Use at least ${characters(n)}.`,
    max: (n) => `Use ${characters(n)} or fewer.`,
  },
  number: {
    read: (text) => parseDecimal(text.trim()),
    bound: (n) => n,
    min: (n, text) => `Use a number greater than or equal to ${text}.`,
    max: (n, text) => `Use a number less than or equal to ${text}.`,
  },
};

/** Bounds with min > max are ignored. Messages never include the value or its length. */
export function validateValue(value, config) {
  const issue = (message) => ({ severity: config.severity === 'warning' ? 'warning' : 'error', message });
  const text = String(value ?? '');
  if (config.required === true && !text.trim()) return [issue('Required')];
  if (!text) return [];
  const measure = config.type === 'number' ? MEASURES.number : MEASURES.text;
  const size = measure.read(text);
  if (size === null) return [issue('Enter a number.')];
  const min = measure.bound(parseDecimal(config.min));
  const max = measure.bound(parseDecimal(config.max));
  if (min !== null && max !== null && min > max) return [];
  return [
    min !== null && size < min && issue(measure.min(min, config.min)),
    max !== null && size > max && issue(measure.max(max, config.max)),
  ].filter(Boolean);
}
