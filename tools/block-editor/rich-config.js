// The site's `richtext` sheet, and the policy a field's `marks` and `styles` get from it.
import { HEADINGS, hasControls, isLinkTypeTarget } from './rich-html.js';
import { DECORATORS } from './rich/annotations.js';

const MARKS = ['strong', 'em', 'link', 'lists', 'buttons'];
const BUILT_IN_STYLES = ['body', ...HEADINGS];
const NAME = /^[a-z][a-z0-9-]*$/;
const PLACEHOLDER = '{text}';
// Author-kit's button variants and names.
const DEFAULT_BUTTONS = [
  { name: 'primary', label: 'Primary', marks: 'strong' },
  { name: 'secondary', label: 'Secondary', marks: 'em' },
  { name: 'accent', label: 'Accent', marks: 'em strong' },
];
const DEFAULT_LABELS = { strong: 'Bold', em: 'Italic' };

const cell = (value) => `${value ?? ''}`.trim();

// A style name is also a `styles` token and a capability, so it cannot reuse a built-in one.
function readStyle({ name, value }) {
  const [prefix, suffix, ...extra] = value.split(PLACEHOLDER);
  if (!NAME.test(name) || [...BUILT_IN_STYLES, ...MARKS].includes(name)) return { problem: `"${name}" cannot be a style name` };
  if (suffix === undefined || extra.length) return { problem: `style "${name}" needs ${PLACEHOLDER} exactly once` };
  // Without text on both sides, a stored paragraph could not be told apart from body text.
  if (!prefix || !suffix) return { problem: `style "${name}" needs text before and after ${PLACEHOLDER}` };
  return { keys: [`style ${name}`], prefix, suffix };
}

function readButton({ name, value }) {
  const tokens = value.split(/\s+/);
  const valid = tokens.every((token) => DECORATORS.includes(token)) && new Set(tokens).size === tokens.length;
  if (!NAME.test(name)) return { problem: `"${name}" cannot be a button name` };
  if (!valid) return { problem: `button "${name}" must be strong, em or em strong` };
  const marks = DECORATORS.filter((mark) => tokens.includes(mark)).join(' ');
  return { keys: [`button ${name}`, `button value ${marks}`], marks };
}

const readMark = ({ name }) => (DECORATORS.includes(name)
  ? { keys: [`mark ${name}`] } : { problem: `only strong and em can be relabelled, not "${name}"` });

// The stylesheet must come from the site that serves the block library, and only over https.
function readPreview({ value }, source) {
  const base = new URL(source, window.location.href);
  const url = URL.parse(value, base);
  if (url?.protocol !== 'https:' || url.origin !== base.origin) {
    return { problem: `the preview stylesheet must be an https URL on ${base.origin}` };
  }
  return { keys: ['preview'], href: url.href };
}

const READERS = new Map([['style', readStyle], ['button', readButton], ['mark', readMark], ['preview', readPreview]]);

function readRow(row) {
  const kind = cell(row.kind).toLowerCase();
  const name = cell(row.name).toLowerCase();
  const entry = { kind, name, label: cell(row.label) || name, value: cell(row.value) };
  const reader = READERS.get(kind);
  return { ...entry, ...(reader ? reader(entry, row.source) : { problem: `unknown kind "${cell(row.kind)}"` }) };
}

const isBlank = (row) => ['kind', 'name', 'label', 'value'].every((key) => !cell(row[key]));

const repeated = (entries) => {
  const keys = entries.flatMap((entry) => entry.keys ?? []);
  return [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))].map((key) => `${key} is set twice`);
};

// An entry that repeats any key of an earlier one is dropped whole, so a duplicate never half-applies.
function firstOfEach(entries) {
  const seen = new Set();
  return entries.filter(({ keys = [] }) => {
    const first = !keys.some((key) => seen.has(key));
    keys.forEach((key) => seen.add(key));
    return first;
  });
}

/** Parses `richtext` rows (`kind`, `name`, `label`, `value`, plus the `source` index URL) into the site's settings. */
export function richConfig(rows = []) {
  // A DA sheet can hold empty rows between real ones.
  const entries = rows.filter((row) => !isBlank(row)).map(readRow);
  const problems = [...entries.map((entry) => entry.problem).filter(Boolean), ...repeated(entries)];
  const kept = firstOfEach(entries);
  const of = (kind) => kept.filter((entry) => entry.kind === kind && !entry.problem);
  const buttons = of('button').map(({ name, label, marks }) => ({ name, label, marks }));
  return {
    styles: of('style').map(({
      name, label, prefix, suffix,
    }) => ({
      name, label, prefix, suffix,
    })),
    buttons: buttons.length ? buttons : DEFAULT_BUTTONS,
    labels: { ...DEFAULT_LABELS, ...Object.fromEntries(of('mark').map(({ name, label }) => [name, label])) },
    preview: of('preview')[0]?.href ?? '',
    error: problems.length ? `Rich text configuration: ${problems.join('; ')}.` : '',
    linkTypes: [],
    linkTypesError: '',
  };
}

const SETTINGS = 'Block Editor settings';
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';

// Why a `links` entry is skipped, or '' when it is valid. Each check relies on the ones before it.
function linkTypeProblem(entry, at, seen) {
  if (!isObject(entry)) return `${at} is not an object`;
  const {
    name, label, prefix, suffix = '', input, hash,
  } = entry;
  if (typeof name !== 'string' || !NAME.test(name)) return `${at} needs a name of lowercase letters, digits and hyphens`;
  if (seen.has(name)) return `${at} repeats the name "${name}"`;
  if (!isText(label)) return `"${name}" needs a label`;
  if (!isText(prefix) || typeof suffix !== 'string') return `"${name}" needs a prefix, and a suffix must be text`;
  if (/[\s#{}\\]/.test(prefix + suffix) || hasControls(prefix + suffix)) {
    return `"${name}" cannot have whitespace, #, {, } or \\ in its prefix or suffix`;
  }
  if (!isLinkTypeTarget(`${prefix}x${suffix}`)) {
    return `"${name}" must make a path starting with / or an http, https, mailto or tel URL`;
  }
  if (input !== undefined && typeof input !== 'string') return `"${name}" needs its input label as text`;
  if (hash !== undefined && typeof hash !== 'boolean') return `"${name}" needs hash as true or false`;
  return '';
}

/** The site's link types (`links` in its settings file): valid entries in order, and one error naming the rest. */
export function readLinkTypes(json) {
  if (!Array.isArray(json)) return { types: [], error: 'Link types: links must be a list of link types.' };
  const seen = new Set();
  const problems = [];
  const types = json.flatMap((entry, index) => {
    const problem = linkTypeProblem(entry, `entry ${index + 1}`, seen);
    if (problem) {
      problems.push(problem);
      return [];
    }
    const {
      name, label, prefix, suffix = '', input, hash,
    } = entry;
    seen.add(name);
    return [{
      name, label: label.trim(), prefix, suffix, input: input?.trim() || 'Destination', hash: hash === true,
    }];
  });
  return { types, error: problems.length ? `Link types: skipped ${problems.join('; ')}.` : '' };
}

/** Reads the site's Block Editor settings file. Only `links` is read; unknown keys are ignored. */
export function readSiteSettings(json) {
  if (!isObject(json)) {
    return { linkTypes: [], linkTypesError: `${SETTINGS}: the file must hold an object, so links use a plain URL.` };
  }
  const { types, error } = json.links === undefined ? { types: [], error: '' } : readLinkTypes(json.links);
  return { linkTypes: types, linkTypesError: error };
}

/**
 * Adds the settings file at `href`, fetched by `load(href)`. A missing file (`undefined`) changes nothing; one that
 * cannot be loaded or read leaves plain links and says why in `linkTypesError`.
 */
export async function withSiteSettings(config, href, load) {
  if (!href) return config;
  try {
    const json = await load(href);
    return json === undefined ? config : { ...config, ...readSiteSettings(json) };
  } catch {
    return { ...config, linkTypesError: `${SETTINGS}: ${href} could not be loaded, so links use a plain URL.` };
  }
}

/** Adds `sheet`, the preview stylesheet as `load(href)` promises it, so nothing waits for it to arrive. */
export const withPreview = (config, load) => (config.preview ? { ...config, sheet: load(config.preview) } : config);

/** The warning shown when the preview stylesheet failed to load. It only styles the surface, so editing goes on. */
export const previewWarning = (config) => `The preview stylesheet ${config.preview} could not be loaded, so this editor does not show the site's styling.`;

/**
 * What a field may use, from its `marks` and `styles` and the site's settings. A button needs both `buttons`
 * and its variant's capability, `buttons <marks>`, so a variant the site does not list is kept, never added.
 */
export function richCapabilities(settings, config) {
  const { marks = [], styles = [] } = settings ?? {};
  const known = [...BUILT_IN_STYLES, ...config.styles.map(({ name }) => name)];
  const unknown = [
    ...marks.filter((token) => !MARKS.includes(token)), ...styles.filter((token) => !known.includes(token)),
  ];
  const granted = marks.length ? marks.filter((token) => MARKS.includes(token)) : MARKS;
  const variants = granted.includes('buttons') ? config.buttons.map((button) => `buttons ${button.marks}`) : [];
  const allowed = new Set([
    ...granted, ...variants, ...(styles.length ? styles.filter((token) => known.includes(token)) : known), 'body',
  ]);
  const errors = [config.error, unknown.length ? `Unknown rich text settings: ${unknown.join(', ')}` : ''];
  return { allowed, error: errors.filter(Boolean).join(' ') };
}
