import { linkPair, normalizeBlockName } from './fields.js';
import { getBlockTableHtml } from './library.js';
import { CONDITION_OPERATORS, splitTokens, variantGroup } from './schema.js';
import { safeHref } from './rich-html.js';

const fail = (code, message) => Object.assign(new Error(message), { code });
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
// DA's live HTML carries editor-only markup: prose indexes, ProseMirror widgets and collaborators'
// cursor and selection decorations. None of it is content, so it is dropped before anything reads it.
const cleanLive = (doc) => {
  doc.querySelectorAll('.ProseMirror-yjs-cursor, .ProseMirror-trailingBreak, .ProseMirror-separator')
    .forEach((element) => element.remove());
  doc.querySelectorAll('span.ProseMirror-yjs-selection').forEach((span) => span.replaceWith(...span.childNodes));
  doc.querySelectorAll('.ProseMirror-yjs-selection').forEach((element) => {
    element.removeAttribute('class');
    element.removeAttribute('style');
  });
  doc.querySelectorAll('[data-prose-index]').forEach((element) => element.removeAttribute('data-prose-index'));
  return doc;
};
const parseLive = (html) => cleanLive(parse(html));
const text = (value) => value.replace(/\s+/g, ' ').trim();
const targetFor = (index, extra = {}) => ({ attribute: 'source-block', index, ...extra });
// Marks, only while a write is built, an image this session wrote without alt.
const NO_ALT = 'data-ew-no-alt';
const sourceRows = new WeakMap();
const sourceCells = new WeakMap();
// The DA parser and ProseMirror load only when a rich text cell is written.
const loadRichCodec = async (styles) => {
  const { loadRichCodecs } = await import('./rich/codec.js');
  return (await loadRichCodecs())(styles);
};
export const IMAGE_FILE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};
export const MAX_IMAGE_BYTES = 20_000_000;

function validateImageUrl(src) {
  if (typeof src !== 'string' || !/^(https?:\/\/|\.\/media_)/.test(src)) {
    throw fail('INVALID_IMAGE', 'The image must have an HTTP(S) or media-bus URL.');
  }
  let url;
  try { url = new URL(src, 'https://example.invalid/'); } catch {
    throw fail('INVALID_IMAGE', 'The upload did not return a valid image URL.');
  }
  if (url.username || url.password) throw fail('INVALID_IMAGE', 'Image URLs cannot contain credentials.');
}

function contentFields(cell) {
  if (!cell.children.length) return [cell];
  return [...cell.children].flatMap((element) => (
    element.tagName === 'BLOCKQUOTE' ? [...element.children] : [element]
  ));
}

const dropsText = (cell) => !!cell.children.length && [cell, ...cell.querySelectorAll(':scope > blockquote')]
  .some((node) => [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim()));

function textContainer(element) {
  const child = element.firstElementChild;
  let container = element.matches('li') && element.children.length === 1 && child.matches('p')
    && text(element.textContent) === text(child.textContent) ? child : element;
  while (container.children.length === 1) {
    const formatted = container.firstElementChild;
    if (!formatted.matches('strong, b, em, i, u, s, strike, del, ins, code, sub, sup, mark, small, span')
      || [...container.childNodes].some((node) => node !== formatted && node.textContent.trim())) break;
    container = formatted;
  }
  return container;
}

const DECORATOR_TAGS = 'strong, b, em, i';
// Innermost first: `em strong` is stored as <em><strong><a>.
const BUTTON_WRAPPERS = new Map([['', []], ['strong', ['strong']], ['em', ['em']], ['em strong', ['strong', 'em']]]);
const isBareDecorator = (node) => node?.nodeType === Node.ELEMENT_NODE && node.matches(DECORATOR_TAGS)
  && !node.attributes.length;
const isTextOrBreak = (node) => node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR';
const contentOf = (node) => [...node.childNodes]
  .filter((child) => child.nodeType !== Node.TEXT_NODE || child.textContent.trim());
const onlyChild = (node) => {
  const children = contentOf(node);
  return children.length === 1 ? children[0] : null;
};

// Bare decorators from `node` up to `root`, each the only content of its parent; `null` if anything else is there.
function wrappersOutside(node, root) {
  const parent = node.parentElement;
  if (onlyChild(parent) !== node) return null;
  if (parent === root) return [];
  const rest = isBareDecorator(parent) ? wrappersOutside(parent, root) : null;
  return rest && [parent, ...rest];
}

// Bare decorators nested inside `node` down to its text; `null` if anything else is there.
function wrappersInside(node) {
  if (!node.children.length || contentOf(node).every(isTextOrBreak)) return [];
  const child = onlyChild(node);
  const rest = isBareDecorator(child) ? wrappersInside(child) : null;
  return rest && [child, ...rest];
}

// The bare decorators around a paragraph's only link, outside it or inside it around its text, which make it
// a button. `null` when anything else is in the way.
function linkDecorators(element, link) {
  const outer = element.matches('p') ? wrappersOutside(link, element) : null;
  const inner = outer && wrappersInside(link);
  return inner && [...outer, ...inner];
}

const BUTTON_MARKS = [['em', 'em, i'], ['strong', 'strong, b']];

// A link's href and stored pair, plus its button style when bare decorators make it a button.
function describeLink(element, link, readOnly) {
  const href = link.getAttribute('href') || '';
  const decorators = readOnly ? null : linkDecorators(element, link);
  if (!decorators) return { href, linkValue: linkPair(href) };
  const buttonStyle = BUTTON_MARKS.filter(([, tags]) => decorators.some((node) => node.matches(tags)))
    .map(([mark]) => mark).join(' ');
  return { href, linkValue: linkPair(href, buttonStyle), buttonStyle };
}

function describeField(element, target) {
  const images = element.matches('img') ? [element] : [...element.querySelectorAll('img')];
  if (images.length) {
    return {
      type: 'image',
      tagName: element.tagName,
      value: images[0].getAttribute('src') || '',
      alt: images[0].alt,
      // Source and raw alt, where null is a missing attribute and '' is a decorative image.
      imageAltState: JSON.stringify([images[0].getAttribute('src') || '', images[0].getAttribute('alt')]),
      target,
      readOnly: images.length !== 1 || !!element.textContent.trim(),
    };
  }
  if (element.matches('ul, ol')) {
    return {
      type: 'list',
      tagName: element.tagName,
      target,
      readOnly: [...element.children].some((item) => !item.matches('li')),
      items: [...element.children].map((item, itemIndex) => describeField(item, { ...target, itemIndex })),
    };
  }
  const container = textContainer(element);
  const links = container.matches('a') ? [container] : [...container.querySelectorAll('a')];
  const link = links.length === 1 ? links[0] : null;
  const editable = textContainer(link || container);
  const readOnly = links.length > 1 || [...editable.children].some((child) => child.tagName !== 'BR')
    || (!!link && text(container.textContent) !== text(link.textContent));
  return {
    type: 'text',
    tagName: element.tagName,
    value: [...editable.childNodes].map((node) => (node.nodeName === 'BR' ? '\n' : node.textContent)).join(''),
    ...(link && describeLink(element, link, readOnly)),
    multiline: !!editable.querySelector('br'),
    target,
    readOnly,
  };
}

export function describeBlock({ html, index = 0 }) {
  const doc = parse(html);
  const table = doc.querySelector('table');
  if (!table || !table.rows.length) throw fail('INVALID_BLOCK', 'A block table is required.');
  const header = text(table.rows[0].textContent);
  const match = header.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const name = match?.[1] || header;
  const variant = match?.[2] || '';
  const target = targetFor(index);
  const rows = [...table.rows].slice(1).map((row, rowIndex) => ({
    // Rich cells stay unparsed here: the codec reads `html` only once a rich field needs it.
    cells: [...row.cells].map((cell, cellIndex) => ({
      colspan: cell.colSpan,
      rowspan: cell.rowSpan,
      fields: contentFields(cell).map((element, fieldIndex) => ({
        ...describeField(element, { ...target, rowIndex, cellIndex, fieldIndex }),
        ...(dropsText(cell) ? { partial: true } : {}),
      })),
      html: cell.innerHTML,
      richTarget: { ...target, rowIndex, cellIndex },
    })),
  }));
  rows.forEach((row) => {
    if (row.cells.length !== 2) return;
    const [key, value] = row.cells;
    if (key.fields.length === 1 && value.fields.length === 1
      && key.fields[0].type === 'text' && value.fields[0].type === 'text') {
      value.fields[0].optionKey = key.fields[0].value;
    }
  });
  return { name, variant, target, rows };
}

function sourceBlocks(doc) {
  return [...doc.querySelectorAll('main > div > div[class], main > div > table')]
    .filter((element) => !element.matches('.metadata, .section-metadata, .da-metadata, .library-metadata'));
}

function blockTable(element) {
  if (element.tagName === 'TABLE') return element.cloneNode(true);
  const table = getBlockTableHtml(element);
  [...table.rows].slice(1).forEach((row, index) => {
    const source = element.children[index];
    sourceRows.set(row, source);
    [...row.cells].forEach((cell, cellIndex) => sourceCells.set(cell, source.children[cellIndex]));
  });
  return table;
}

function fieldElement(table, target) {
  const cell = table.rows[target.rowIndex + 1]?.cells[target.cellIndex];
  const field = cell && contentFields(cell)[target.fieldIndex];
  return target.itemIndex === undefined ? field : field?.children[target.itemIndex];
}

// Keys each model field may use. Feature PRs extend these sets as they add support;
// any other key keeps the field read-only rather than silently ignoring it.
export const MODEL_FIELD_KEYS = new Set([
  'component', 'name', 'label', 'valueType', 'description', 'placeholder', 'options', 'required', 'validation', 'ew',
  'condition',
]);
export const MODEL_FIELD_EW_KEYS = new Set([
  'selector', 'default', 'options', 'optional', 'template', 'severity', 'marks', 'styles', 'linkTypes', 'kind',
]);
const MODEL_COMPONENTS = new Set(['text', 'textarea', 'number', 'richtext', 'reference', 'select', 'radio-group']);
const RICH_UNSUPPORTED = ['placeholder', 'required', 'validation'];

// UE `richtext` edits a whole cell. `ew.marks`/`ew.styles` are the sheet's marks/styles lists;
// unknown tokens are reported by the editor, as in the sheet.
function modelRichSettings(definition) {
  const { ew = {} } = definition;
  const rich = definition.component === 'richtext';
  const lists = ['marks', 'styles'].filter((key) => ew[key] !== undefined);
  if (!rich) return lists.length ? { error: 'Model ew.marks and ew.styles need a richtext component.' } : {};
  const unsupported = [
    ...RICH_UNSUPPORTED.filter((key) => definition[key] !== undefined),
    ...(ew.severity === undefined ? [] : ['ew.severity']),
  ];
  if (unsupported.length) return { error: `Unsupported model settings for richtext: ${unsupported.join(', ')}.` };
  if (ew.optional === true) return { error: 'Rich text fields can only be optional as a whole row ("row").' };
  const list = (value) => Array.isArray(value) && value.every((token) => typeof token === 'string' && token.trim());
  if (lists.some((key) => !list(ew[key]))) return { error: 'Model ew.marks and ew.styles must be lists of names.' };
  const read = (key) => [...new Set((ew[key] ?? []).map((token) => token.trim().toLowerCase()))];
  return { rules: { type: 'richtext', marks: read('marks'), styles: read('styles') } };
}
// UE `classes` fields write block variant tokens to the block header instead of content.
const isClassesField = (definition) => /^classes(?:_|$)/.test(definition?.name ?? '');
const CLASSES_KEYS = new Set(['component', 'name', 'label', 'description', 'options']);
const SWITCH_KEYS = new Set(['component', 'name', 'label', 'description', 'valueType']);

// A `classes_<token>` boolean adds or removes `<token>`, as in EDS: the name without the group prefix.
function classesSwitch(definition) {
  const token = definition.name.match(/^classes_(.+)$/)?.[1];
  if (!token) return { error: 'A boolean classes field needs a name like classes_<option>.' };
  const unsupported = Object.keys(definition).filter((key) => !SWITCH_KEYS.has(key));
  if (unsupported.length) return { error: `Unsupported model settings for classes: ${unsupported.join(', ')}.` };
  if (definition.valueType !== undefined && definition.valueType !== 'boolean') {
    return { error: 'A boolean classes field\'s valueType must be boolean.' };
  }
  const { description = '' } = definition;
  if (typeof description !== 'string') return { error: 'Model description and placeholder must be text.' };
  return {
    toggle: {
      label: definition.label.trim(), type: 'boolean', token: token.toLowerCase(), help: description.trim(),
    },
  };
}

function classesGroup(definition) {
  if (definition.component === 'boolean') return classesSwitch(definition);
  if (!['select', 'multiselect'].includes(definition.component)) {
    return { error: 'Model classes fields need a select, multiselect or boolean component.' };
  }
  const unsupported = Object.keys(definition).filter((key) => !CLASSES_KEYS.has(key));
  if (unsupported.length) return { error: `Unsupported model settings for classes: ${unsupported.join(', ')}.` };
  const { options } = definition;
  const valid = Array.isArray(options) && options.length && options.every((option) => (
    typeof option?.name === 'string' && typeof option.value === 'string'));
  if (!valid) return { error: 'Model options must be a non-empty list of { name, value } text pairs.' };
  const type = definition.component === 'multiselect' ? 'many' : 'one';
  const group = variantGroup(definition.label.trim(), type, options.map((option) => ({
    value: option.value.trim(), label: option.name.trim() || option.value.trim(),
  })));
  return group ? { group } : { error: 'Model classes options need at least one value.' };
}

const modelClasses = (model) => flattenModel(model).definitions.filter((definition) => (
  isClassesField(definition) && typeof definition.label === 'string' && definition.label.trim()))
  .map(classesGroup);

/** Variant groups from valid `classes` fields; invalid ones are reported as fields by resolveModelFields. */
export const modelVariantGroups = (model) => modelClasses(model).map(({ group }) => group).filter(Boolean);

/** Switches from valid boolean `classes_<token>` fields, in the shape of the sheet's boolean fields. */
export const modelTokenFields = (model) => modelClasses(model).map(({ toggle }) => toggle).filter(Boolean);
const CHOICE_COMPONENTS = new Set(['select', 'radio-group']);
const DEFAULT_TYPES = new Set(['string', 'number', 'boolean']);
const MODEL_FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9-]*(?:_[a-zA-Z0-9-]+)?$/;
const SECTION = Symbol('section');
const GROUP_ERROR = Symbol('group error');
const GROUP_KEYS = {
  container: new Set(['component', 'name', 'label', 'description', 'collapsible', 'fields']),
  tab: new Set(['component', 'name', 'label']),
};
const flatModels = new WeakMap();

function groupError(definition, top) {
  const { component, name, label } = definition;
  if (component === 'tab' && !top) return 'Model tabs must be top-level fields, not inside a container.';
  const unsupported = Object.keys(definition).filter((key) => !GROUP_KEYS[component].has(key));
  if (unsupported.length) return `Unsupported model settings for ${component}: ${unsupported.join(', ')}.`;
  if (typeof label !== 'string' || !label.trim()) return 'Model fields need a non-empty label.';
  if ((component === 'container' || name !== undefined) && (typeof name !== 'string' || !MODEL_FIELD_NAME.test(name))) {
    return 'Model field names must start with a letter and use letters, digits, hyphens and at most one underscore.';
  }
  if (component === 'container' && !Array.isArray(definition.fields)) return 'A model container needs a fields list.';
  if (definition.collapsible !== undefined && typeof definition.collapsible !== 'boolean') {
    return 'Model collapsible must be true or false.';
  }
  return definition.description === undefined || typeof definition.description === 'string'
    ? '' : 'Model description and placeholder must be text.';
}

// UE `container` and `tab` are layout only: their fields resolve as flat model fields, with names unique across
// the whole model, and carry the innermost group as their section. A tab groups the top-level fields after it.
function flattenModel(model) {
  if (!model) return { definitions: [], names: [] };
  if (flatModels.has(model)) return flatModels.get(model);
  const names = [];
  const walk = (definitions, outer, top) => {
    let section = outer;
    return definitions.flatMap((definition, index) => {
      const component = definition?.component;
      if (component !== 'container' && component !== 'tab') {
        names.push(definition?.name);
        return [section ? { ...definition, [SECTION]: section } : definition];
      }
      if (definition.name !== undefined) names.push(definition.name);
      const error = groupError(definition, top);
      const reported = error ? [{ label: definition.label, [GROUP_ERROR]: error }] : [];
      const group = {
        id: definition.name ?? `tab-${index}`,
        label: typeof definition.label === 'string' ? definition.label.trim() : '',
        description: definition.description?.trim?.() ?? '',
        collapsible: component === 'tab' || definition.collapsible === true,
      };
      if (component === 'tab') {
        section = error ? null : group;
        return reported;
      }
      const members = Array.isArray(definition.fields) ? definition.fields : [];
      return [...reported, ...walk(members, error ? section : group, false)];
    });
  };
  const flat = { definitions: walk(model.fields ?? [], null, true), names };
  flatModels.set(model, flat);
  return flat;
}

// UE `validation` keys: lengths for text, numberMin/numberMax for the number component.
function modelValidation(definition) {
  const { required, validation = {} } = definition;
  const severity = definition.ew?.severity;
  const number = definition.component === 'number';
  const [minKey, maxKey] = number ? ['numberMin', 'numberMax'] : ['minLength', 'maxLength'];
  if (required !== undefined && typeof required !== 'boolean') return { error: 'Model required must be true or false.' };
  if (severity !== undefined && !['error', 'warning'].includes(severity)) {
    return { error: 'Model ew.severity must be "error" or "warning".' };
  }
  if (!validation || typeof validation !== 'object' || Array.isArray(validation)) {
    return { error: 'Model validation must be an object.' };
  }
  const unsupported = Object.keys(validation).filter((key) => ![minKey, maxKey].includes(key));
  if (unsupported.length) {
    return { error: `Unsupported model settings: ${unsupported.map((key) => `validation.${key}`).join(', ')}.` };
  }
  const valid = (bound) => bound === undefined || (number
    ? Number.isFinite(bound) : Number.isInteger(bound) && bound >= 0);
  const min = validation[minKey];
  const max = validation[maxKey];
  if (!valid(min) || !valid(max)) {
    return { error: `Model validation.${minKey} and ${maxKey} must be ${number ? 'numbers' : 'whole numbers of 0 or more'}.` };
  }
  if (min !== undefined && max !== undefined && min > max) {
    return { error: `Model validation.${minKey} cannot be greater than ${maxKey}.` };
  }
  return {
    rules: {
      ...(number ? { type: 'number' } : {}),
      ...(required ? { required: true } : {}),
      ...(min === undefined ? {} : { min: `${min}` }),
      ...(max === undefined ? {} : { max: `${max}` }),
      ...(severity ? { severity } : {}),
    },
  };
}

// Maps UE description/placeholder and ew.default onto the field-settings shape the form renders.
function modelFieldSchema(definition) {
  const { description = '', placeholder = '' } = definition;
  const value = definition.ew?.default;
  if (typeof description !== 'string' || typeof placeholder !== 'string') {
    return { error: 'Model description and placeholder must be text.' };
  }
  if (value !== undefined && !DEFAULT_TYPES.has(typeof value)) {
    return { error: 'Model ew.default must be text, a number or true/false.' };
  }
  const rich = modelRichSettings(definition);
  if (rich.error) return rich;
  const { error, rules } = rich.rules ? { rules: rich.rules } : modelValidation(definition);
  if (error) return { error };
  const help = description.trim();
  const hint = placeholder.trim();
  const fallback = value === undefined ? '' : `${value}`.trim();
  if (!help && !hint && !fallback && !Object.keys(rules).length) return {};
  return {
    schema: {
      label: definition.label, type: '', help, placeholder: hint, default: fallback, ...rules,
    },
  };
}

// `ew.linkTypes` limits a link's types to names from the site settings' `links`; the editor reports unknown names.
function modelLinkTypes(definition, href) {
  const names = definition.ew?.linkTypes;
  if (names === undefined) return {};
  if (!href) return { error: 'Model ew.linkTypes needs a selector ending in [href].' };
  const valid = Array.isArray(names) && names.length && names.every((name) => typeof name === 'string' && name.trim());
  if (!valid) return { error: 'Model ew.linkTypes must be a list of link type names.' };
  return { names: [...new Set(names.map((name) => name.trim()))] };
}

// `ew.kind: "video"` edits a link's URL as a video (URL box plus Preview) instead of offering link types.
function modelKind(definition, href) {
  const kind = definition.ew?.kind;
  if (kind === undefined) return {};
  if (kind !== 'video') return { error: 'Model ew.kind must be "video".' };
  if (!href || definition.component !== 'text') {
    return { error: 'Model ew.kind "video" needs a text component and a selector ending in [href].' };
  }
  if (definition.ew.linkTypes !== undefined) return { error: 'Model ew.kind "video" cannot be combined with ew.linkTypes.' };
  return { kind };
}

// UE `options` lists choices inline; `ew.options` names a list in the library options sheet instead.
function modelFieldOptions(definition) {
  const { options } = definition;
  const key = definition.ew?.options;
  const choice = CHOICE_COMPONENTS.has(definition.component);
  if (!choice) {
    return options === undefined && key === undefined
      ? {} : { error: 'Model options need a select or radio-group component.' };
  }
  if ((options === undefined) === (key === undefined)) {
    return { error: 'Choice fields need either options or ew.options, not both.' };
  }
  const optionDisplay = definition.component === 'radio-group' ? 'radio' : 'select';
  if (key !== undefined) {
    return typeof key === 'string' && key.trim()
      ? { optionsKey: key.trim(), optionDisplay } : { error: 'Model ew.options must name an option list.' };
  }
  const values = Array.isArray(options) ? options.map((option) => {
    if (typeof option?.name !== 'string' || typeof option.value !== 'string') return null;
    const value = option.value.trim();
    return value ? { title: option.name.trim() || value, value } : null;
  }) : [];
  if (!values.length || values.includes(null)) {
    return { error: 'Model options must be a non-empty list of { name, value } text pairs.' };
  }
  if (new Set(values.map(({ value }) => value)).size !== values.length) {
    return { error: 'Model option values must be unique.' };
  }
  return { values, optionDisplay };
}

const modelSelector = (located) => located.replace(/\[(src|alt|href)\]$/, '');
const countMatches = (scope, located) => {
  try { return scope.querySelectorAll(modelSelector(located)).length; } catch { return -1; }
};
// Row, cell and top-level cell child holding `node`, within a div-shaped block root.
function locate(root, node) {
  const rowIndex = [...root.children].findIndex((entry) => entry.contains(node));
  const row = root.children[rowIndex];
  const cellIndex = row ? [...row.children].findIndex((entry) => entry.contains(node)) : -1;
  const cell = row?.children[cellIndex];
  const childIndex = cell && cell !== node ? [...cell.children].findIndex((entry) => entry.contains(node)) : -1;
  return {
    row, rowIndex, cell, cellIndex, child: cell?.children[childIndex], childIndex,
  };
}
const UNSAFE_TEMPLATE = 'script, style, iframe, object, embed, link, meta, base, form';
function templateNode(html, row) {
  const { body } = parse(`<body>${html}`);
  const [node, ...rest] = body.children;
  const loose = [...body.childNodes].some((entry) => entry.nodeType === Node.TEXT_NODE && entry.textContent.trim());
  if (!node || rest.length || loose) {
    return { error: 'Model ew.template must be exactly one element.' };
  }
  if (node.matches(UNSAFE_TEMPLATE) || node.querySelector(UNSAFE_TEMPLATE)
    || [node, ...node.querySelectorAll('*')].some((entry) => [...entry.attributes].some(({ name }) => /^on/i.test(name)))) {
    return { error: 'Model ew.template cannot contain scripts, styles, embeds, forms or event handlers.' };
  }
  if (row && (!node.matches('div') || !node.children.length || [...node.children].some((cell) => !cell.matches('div')))) {
    return { error: 'A row ew.template must be a div of cell divs.' };
  }
  return { node };
}

/**
 * Add/remove plans for an `ew.optional` field, simulated on a copy so a template that misses its
 * selector, or a change that moves another field's match, is refused before anything is written.
 */
function planOptional(root, { definitions, index, itemIndex, present }) {
  const definition = definitions[index];
  const row = definition.ew.optional === 'row';
  const scopeOf = (base) => (itemIndex === undefined ? base : base.children[itemIndex]);
  const located = definitions.map((entry) => entry?.ew?.selector);
  const counts = (scope) => located.map((entry) => (typeof entry === 'string' ? countMatches(scope, entry) : 0));
  const before = counts(scopeOf(root));
  const copy = root.cloneNode(true);
  const scope = scopeOf(copy);
  // Matched elements, not just counts: a positional selector can keep one match yet move to another element.
  const bound = () => located.map((entry) => {
    if (typeof entry !== 'string') return [];
    try { return [...scope.querySelectorAll(modelSelector(entry))]; } catch { return null; }
  });
  const boundBefore = bound();
  const changes = [];
  if (present) {
    const place = locate(copy, scope.querySelector(modelSelector(located[index])));
    if (row) {
      if (copy.children.length <= 1) return { error: 'The last row cannot be removed.' };
      place.row.remove();
      changes.push({ type: 'deleteBlockRow', rowIndex: place.rowIndex });
    } else {
      if (!place.child) return { error: 'Only an element inside a cell can be removed.' };
      place.child.remove();
      changes.push({
        type: 'removeCellContent', rowIndex: place.rowIndex, cellIndex: place.cellIndex, childIndex: place.childIndex,
      });
    }
  } else {
    const { template } = definition.ew;
    if (typeof template !== 'string' || !template.trim()) return { error: 'Add needs an ew.template in the model.' };
    const parsed = templateNode(template, row);
    if (parsed.error) return parsed;
    const nearest = (list) => list.find((other) => before[other] === 1);
    const indices = definitions.map((_, other) => other);
    const previous = nearest(indices.slice(0, index).reverse());
    const next = previous === undefined ? nearest(indices.slice(index + 1)) : undefined;
    const anchor = previous ?? next;
    const place = anchor === undefined ? null : locate(copy, scope.querySelector(modelSelector(located[anchor])));
    if (row) {
      if (!place) scope.append(parsed.node);
      else place.row[previous === undefined ? 'before' : 'after'](parsed.node);
      const rowIndex = [...copy.children].indexOf(parsed.node);
      const cells = [...parsed.node.children].map((cell) => `<td>${cell.innerHTML}</td>`).join('');
      changes.push({ type: 'appendBlockRow', html: `<tr>${cells}</tr>` });
      if (rowIndex !== copy.children.length - 1) {
        changes.push({ type: 'moveBlockRow', from: copy.children.length - 1, to: rowIndex });
      }
    } else {
      if (!place?.child) return { error: 'Add needs another field in the same block, inside a cell, to place the template next to.' };
      place.child[previous === undefined ? 'before' : 'after'](parsed.node);
      changes.push({
        type: 'insertCellContent',
        rowIndex: place.rowIndex,
        cellIndex: place.cellIndex,
        childIndex: [...place.cell.children].indexOf(parsed.node),
        html: parsed.node.outerHTML,
      });
    }
  }
  const after = counts(scope);
  if (!present && after[index] !== 1) return { error: 'The ew.template does not match this field\'s ew.selector.' };
  const boundAfter = bound();
  const rebinds = (other) => {
    const [was, now] = [boundBefore[other], boundAfter[other]];
    if (was === null || now === null) return was !== now;
    return was.length !== now.length || was.some((node, i) => node !== now[i]);
  };
  if (after.some((count, other) => other !== index && (count !== before[other] || rebinds(other)))) {
    return { error: `${present ? 'Removing' : 'Adding'} this would change which content other fields edit.` };
  }
  const value = definition.ew.default;
  if (!present && value !== undefined && !/\[(src|alt|href)\]$/.test(located[index])) {
    const added = scope.querySelector(modelSelector(located[index]));
    const place = locate(copy, added);
    const fieldIndex = place.cell ? contentFields(place.cell).indexOf(added) : -1;
    if (fieldIndex >= 0) {
      changes.push({
        type: 'setText', rowIndex: place.rowIndex, cellIndex: place.cellIndex, fieldIndex, value: `${value}`,
      });
    }
  }
  return { changes };
}

function checkCondition(rule, vars) {
  if (rule === null || ['string', 'number', 'boolean'].includes(typeof rule)) return '';
  if (Array.isArray(rule)) return rule.map((entry) => checkCondition(entry, vars)).find(Boolean) ?? '';
  const keys = typeof rule === 'object' ? Object.keys(rule) : [];
  if (keys.length !== 1 || !CONDITION_OPERATORS.has(keys[0])) {
    return `Unsupported condition operator: ${keys.join(', ') || typeof rule}. Supported: ${[...CONDITION_OPERATORS].join(', ')}.`;
  }
  const [op] = keys;
  if (op !== 'var') return checkCondition(rule[op], vars);
  const [name, ...rest] = [rule.var].flat();
  if (typeof name !== 'string' || rest.length) return 'A condition var must name one field, with no default.';
  vars.push(name);
  return '';
}

// UE `condition` (JsonLogic): validated once per model, before any field resolves. A field whose rule reads
// itself, an unknown or classes field, or a loop of conditions gets an error instead of a rule.
function modelConditions(definitions) {
  const named = new Map(definitions.filter((definition) => typeof definition?.name === 'string')
    .map((definition) => [definition.name, definition]));
  const conditions = new Map();
  named.forEach((definition, name) => {
    const { condition } = definition;
    if (condition === undefined) return;
    if (typeof condition !== 'boolean' && (!condition || typeof condition !== 'object' || Array.isArray(condition))) {
      conditions.set(name, { error: 'Model condition must be a JsonLogic rule or true/false.' });
      return;
    }
    const vars = [];
    const error = checkCondition(condition, vars);
    const unknown = vars.find((other) => other === name || !named.has(other) || isClassesField(named.get(other)));
    conditions.set(name, error || unknown === undefined ? { error, vars }
      : { error: `A condition var must name another content field in this model: ${unknown}` });
  });
  const loops = (name, path) => path.includes(name)
    || (conditions.get(name)?.vars ?? []).some((other) => loops(other, [...path, name]));
  conditions.forEach((entry, name) => {
    if (!entry.error && entry.vars.some((other) => loops(other, [name]))) {
      entry.error = 'Model conditions cannot depend on each other in a loop.';
    }
  });
  return conditions;
}

function unsupportedModelSettings(definition) {
  const unsupported = Object.keys(definition).filter((key) => !MODEL_FIELD_KEYS.has(key));
  const { ew } = definition;
  if (ew === undefined) return unsupported;
  if (!ew || typeof ew !== 'object' || Array.isArray(ew)) return [...unsupported, 'ew'];
  return [...unsupported, ...Object.keys(ew).filter((key) => !MODEL_FIELD_EW_KEYS.has(key))
    .map((key) => `ew.${key}`)];
}

export function resolveModelFields(snapshot, model, { multi = false } = {}) {
  const block = snapshot?.blocks.find((entry) => (
    entry.target.index === snapshot.selectedBlock?.index
    && entry.target.attribute === snapshot.selectedBlock?.attribute
  ));
  if (!block) return [];
  const source = sourceBlocks(parse(snapshot.html))[block.target.index];
  if (!source) return [];
  const table = blockTable(source);
  const root = document.createElement('div');
  root.className = source.tagName === 'TABLE'
    ? [block.name, ...block.variant.split(',')]
      .map((value) => normalizeBlockName(value).replaceAll(' ', '-')).filter(Boolean).join(' ')
    : source.className;
  const candidates = [];
  [...table.rows].slice(1).forEach((row, rowIndex) => {
    const rowElement = root.appendChild(document.createElement('div'));
    [...row.cells].forEach((cell, cellIndex) => {
      const column = rowElement.appendChild(document.createElement('div'));
      column.innerHTML = cell.innerHTML;
      contentFields(column).forEach((element, fieldIndex) => {
        const field = block.rows[rowIndex]?.cells[cellIndex]?.fields[fieldIndex];
        if (field) candidates.push({ element, field });
      });
    });
  });
  const { definitions, names } = flattenModel(model);
  const conditions = modelConditions(definitions);
  const scopes = multi ? [...root.children] : [root];
  const resolveDefinition = (scope, itemIndex, definition, index) => {
    const invalid = (error) => ({
      key: `model-${model.id}-${multi ? `${itemIndex}-` : ''}${index}`,
      label: typeof definition?.label === 'string' ? definition.label : `Field ${index + 1}`,
      type: 'text',
      value: '',
      readOnly: true,
      target: null,
      itemIndex: multi ? itemIndex : undefined,
      error,
    });
    if (definition?.[GROUP_ERROR]) return invalid(definition[GROUP_ERROR]);
    if (!definition || typeof definition.label !== 'string' || !definition.label.trim()) {
      return invalid('Model fields need a non-empty label.');
    }
    if (typeof definition.name !== 'string' || !MODEL_FIELD_NAME.test(definition.name)) {
      return invalid('Model field names must start with a letter and use letters, digits, hyphens and at most one underscore.');
    }
    if (names.indexOf(definition.name) !== names.lastIndexOf(definition.name)) {
      return invalid(`Model field names must be unique: ${definition.name}`);
    }
    if (isClassesField(definition)) {
      const { error } = classesGroup(definition);
      return error && !itemIndex ? invalid(error) : [];
    }
    const conditionError = conditions.get(definition.name)?.error;
    if (conditionError) return invalid(conditionError);
    const valueType = definition.component === 'number' ? 'number' : 'string';
    if (!MODEL_COMPONENTS.has(definition.component)
      || (definition.valueType !== undefined && definition.valueType !== valueType)) {
      return invalid('This model component or valueType is not supported.');
    }
    const unsupported = unsupportedModelSettings(definition);
    if (unsupported.length) return invalid(`Unsupported model settings: ${unsupported.join(', ')}.`);
    const settings = modelFieldSchema(definition);
    if (settings.error) return invalid(settings.error);
    const { optional } = definition.ew ?? {};
    if (optional !== undefined && optional !== true && optional !== 'row') {
      return invalid('Model ew.optional must be true or "row".');
    }
    if (optional === 'row' && multi) return invalid('ew.optional "row" is not supported in repeating blocks.');
    if (definition.ew?.template !== undefined && !optional) return invalid('Model ew.template needs ew.optional.');
    const choices = modelFieldOptions(definition);
    if (choices.error) return invalid(choices.error);
    const located = definition.ew?.selector;
    if (typeof located !== 'string' || !located.trim()) return invalid('Model fields need an ew.selector.');
    const attribute = located.match(/\[(src|alt|href)\]$/)?.[1];
    const selector = attribute ? located.slice(0, -attribute.length - 2) : located;
    let matches;
    try { matches = [...scope.querySelectorAll(selector)]; } catch {
      return invalid(`Invalid selector: ${located}`);
    }
    const plan = (present) => planOptional(root, {
      definitions, index, itemIndex: multi ? itemIndex : undefined, present,
    });
    if (!matches.length && optional) {
      return {
        ...invalid(''), label: definition.label, name: definition.name, modelField: true, missing: true, optional: plan(false),
      };
    }
    if (matches.length !== 1) return invalid(`Selector must match exactly one element; found ${matches.length}: ${located}`);
    const selected = matches[0];
    if (definition.component === 'richtext') {
      const place = locate(root, selected);
      const cell = place.cell === selected && !attribute && (!multi || place.row === scope)
        ? block.rows[place.rowIndex]?.cells[place.cellIndex] : null;
      if (!cell?.richTarget) return invalid('A richtext field\'s ew.selector must select a whole cell.');
      return {
        type: 'richtext',
        key: `model-${model.id}-${definition.name}-${JSON.stringify(cell.richTarget)}`,
        name: definition.name,
        label: definition.label,
        target: cell.richTarget,
        // The editor reads `html` through the rich text codec (fields.js richValue) for the value.
        html: cell.html,
        value: '',
        readOnly: true,
        items: [],
        schema: settings.schema,
        ...(optional ? { optional: plan(true) } : {}),
        modelField: true,
        itemIndex: multi ? itemIndex : undefined,
        property: 'value',
        error: '',
      };
    }
    const candidate = candidates.find(({ element, field }) => (
      element === selected
      || (field.type === 'image' && element.querySelector('img') === selected)
      || (field.href !== undefined && element.querySelector('a') === selected)
    ));
    if (!candidate) return invalid('The selector does not identify a supported content field.');
    const { field } = candidate;
    const image = field.type === 'image' && selected.matches('img');
    const link = field.href !== undefined && selected.matches('a');
    const plainText = !attribute && field.type === 'text';
    const compatible = { reference: image && attribute === 'src', number: plainText }[definition.component]
      ?? ((!choices.optionDisplay && ((image && attribute === 'alt') || (link && attribute === 'href')))
        || plainText);
    if (!compatible) return invalid('The model component and selected content or attribute do not match.');
    const linkTypes = modelLinkTypes(definition, link && attribute === 'href');
    if (linkTypes.error) return invalid(linkTypes.error);
    const kind = modelKind(definition, link && attribute === 'href');
    if (kind.error) return invalid(kind.error);
    const property = { alt: 'alt', href: 'href' }[attribute] || 'value';
    return {
      ...field,
      key: `model-${model.id}-${definition.name}-${JSON.stringify(field.target)}`,
      name: definition.name,
      ...(settings.schema ? { schema: settings.schema } : {}),
      ...choices,
      ...(optional ? { optional: plan(true) } : {}),
      label: definition.label,
      modelField: true,
      itemIndex: multi ? itemIndex : undefined,
      property,
      multiline: definition.component === 'textarea' || field.multiline,
      ...(linkTypes.names ? { linkTypes: linkTypes.names } : {}),
      ...(kind.kind ? { kind: kind.kind } : {}),
      error: field.readOnly ? 'This content cannot be edited safely with the current controls.' : '',
    };
  };
  const fields = scopes.flatMap((scope, itemIndex) => definitions.flatMap((definition, index) => (
    [resolveDefinition(scope, itemIndex, definition, index)].flat()
      .map((field) => (definition?.[SECTION] ? { ...field, section: definition[SECTION] } : field)))));
  fields.forEach((field) => {
    const condition = field.name && definitions.find((definition) => definition?.name === field.name)?.condition;
    if (condition !== undefined) field.condition = condition;
  });
  const richCells = fields.filter((field) => field.type === 'richtext' && field.target);
  fields.forEach((field) => {
    if (!field.target) return;
    const owner = field.type !== 'richtext' && richCells.find(({ target }) => (
      target.rowIndex === field.target.rowIndex && target.cellIndex === field.target.cellIndex));
    if (owner) {
      field.readOnly = true;
      field.error = `This content is edited by the rich text field ${owner.label}.`;
      return;
    }
    const duplicates = fields.filter((other) => (
      other.target && JSON.stringify(other.target) === JSON.stringify(field.target)
      && other.property === field.property
    ));
    if (duplicates.length > 1) {
      duplicates.forEach((other) => {
        other.readOnly = true;
        other.error = 'Multiple model fields target the same content property.';
      });
    }
  });
  return fields;
}

function replaceText(element, value) {
  const written = String(value);
  // A bare cell holding a <br> would read back as only the <br>, so multiline text gets its own paragraph.
  const container = element.matches('td, th') && written.includes('\n') ? document.createElement('p') : element;
  container.replaceChildren();
  written.split('\n').forEach((line, index) => {
    if (index) container.append(document.createElement('br'));
    container.append(document.createTextNode(line));
  });
  if (container !== element) element.replaceChildren(container);
}

function applyChange(table, change, codec, richValue) {
  const { target } = change;
  const row = table.rows[change.rowIndex + 1];
  if (change.type === 'setBlockVariant') {
    const { name } = describeBlock({ html: table.outerHTML });
    table.rows[0].cells[0].textContent = change.value ? `${name} (${change.value})` : name;
    return;
  }
  if (change.type === 'appendBlockRow') {
    const template = parse(`<table>${change.html}</table>`).querySelector('tr');
    if (!template) throw fail('INVALID_CHANGE', 'Missing template row.');
    table.tBodies[0].append(template);
    return;
  }
  if (change.type === 'deleteBlockRow') {
    if (!row || table.rows.length <= 2) throw fail('INVALID_CHANGE', 'At least one block item must remain.');
    row.remove();
    return;
  }
  if (change.type === 'insertCellContent' || change.type === 'removeCellContent') {
    const cell = row?.cells[change.cellIndex];
    const child = cell?.children[change.childIndex];
    if (!cell || (change.type === 'removeCellContent' && !child)) {
      throw fail('INVALID_CHANGE', 'The cell content is no longer available.');
    }
    if (change.type === 'removeCellContent') child.remove();
    else cell.insertBefore(parse(`<body>${change.html}`).body.firstElementChild, child ?? null);
    return;
  }
  if (change.type === 'duplicateBlockRow') {
    if (!Number.isSafeInteger(change.rowIndex) || change.rowIndex < 0 || !row) {
      throw fail('INVALID_CHANGE', 'The item is no longer available.');
    }
    const copy = row.cloneNode(true);
    // A div block is rebuilt from its source rows, so the copy reuses the original's row and cell elements.
    if (sourceRows.has(row)) sourceRows.set(copy, sourceRows.get(row));
    [...row.cells].forEach((cell, cellIndex) => {
      if (sourceCells.has(cell)) sourceCells.set(copy.cells[cellIndex], sourceCells.get(cell));
    });
    row.after(copy);
    return;
  }
  if (change.type === 'moveBlockRow') {
    const rows = [...table.rows].slice(1);
    const moved = rows.splice(change.from, 1)[0];
    if (!moved || change.to < 0 || change.to > rows.length) throw fail('INVALID_CHANGE', 'Invalid row destination.');
    rows.splice(change.to, 0, moved);
    rows.forEach((entry) => table.tBodies[0].append(entry));
    return;
  }
  if (change.type === 'setCellHtml') {
    // The cell itself was audited from the host's raw HTML before this write began.
    const cell = table.rows[target.rowIndex + 1].cells[target.cellIndex];
    if (!richValue.ok) throw fail('INVALID_CHANGE', 'The rich text value is not one this field can store.');
    cell.replaceChildren(codec.fragment(richValue.doc, cell.ownerDocument));
    return;
  }
  const element = fieldElement(table, target);
  if (!element) throw fail('INVALID_CHANGE', 'The field is no longer available.');
  const descriptor = describeField(element, target);
  if (descriptor.readOnly) throw fail('READ_ONLY', 'This rich or unsupported field cannot be edited safely.');
  if (change.type === 'setImage' && descriptor.type === 'image') {
    validateImageUrl(change.src);
    const image = element.matches('img') ? element : element.querySelector('img');
    image.setAttribute('src', change.src);
    ['srcset', 'sizes', 'width', 'height'].forEach((attribute) => image.removeAttribute(attribute));
    image.closest('picture')?.querySelectorAll('source').forEach((source) => {
      source.setAttribute('srcset', change.src);
      source.removeAttribute('sizes');
      source.removeAttribute('type');
    });
  } else if (change.type === 'setImageAlt' && descriptor.type === 'image') {
    const { value } = change;
    if (value !== null && typeof value !== 'string') throw fail('INVALID_CHANGE', 'Alt text must be a string or null.');
    const image = element.matches('img') ? element : element.querySelector('img');
    if (value === null) image.removeAttribute('alt');
    else image.setAttribute('alt', value);
  } else if (change.type === 'setText' && descriptor.type === 'text') {
    replaceText(textContainer(element.matches('a') ? element : element.querySelector('a') || element), change.value);
  } else if (change.type === 'setLink' && descriptor.href !== undefined) {
    const { buttonStyle } = change;
    if (!safeHref(change.href) || (buttonStyle !== undefined
      && (descriptor.buttonStyle === undefined || !BUTTON_WRAPPERS.has(buttonStyle)))) {
      throw fail('INVALID_CHANGE', 'Unsupported link destination or button style.');
    }
    const link = element.matches('a') ? element : element.querySelector('a');
    link.setAttribute('href', change.href);
    if (buttonStyle !== undefined && buttonStyle !== descriptor.buttonStyle) {
      linkDecorators(element, link).forEach((node) => node.replaceWith(...node.childNodes));
      const slot = link.ownerDocument.createTextNode('');
      link.replaceWith(BUTTON_WRAPPERS.get(buttonStyle).reduce((inner, tag) => {
        const wrapper = link.ownerDocument.createElement(tag);
        wrapper.append(inner);
        return wrapper;
      }, slot));
      slot.replaceWith(link);
    }
  } else if (change.type === 'changeList' && descriptor.type === 'list') {
    const items = [...element.children];
    if (change.from === null) {
      const item = document.createElement('li');
      item.textContent = typeof change.value === 'string' && change.value.trim() ? change.value : 'New item';
      element.append(item);
    } else {
      const moved = items.splice(change.from, 1)[0];
      if (!moved || (change.to === null && !items.length)) throw fail('INVALID_CHANGE', 'Invalid list change.');
      if (change.to !== null) {
        if (change.to < 0 || change.to > items.length) throw fail('INVALID_CHANGE', 'Invalid list destination.');
        items.splice(change.to, 0, moved);
      }
      element.replaceChildren(...items);
    }
  } else throw fail('INVALID_CHANGE', `Unsupported change: ${change.type}`);
}

function writeTable(element, table, change) {
  if (element.tagName === 'TABLE') {
    element.replaceWith(table);
    return table;
  }
  if (change.type === 'setCellHtml') {
    // Patch only the source cell so the rest of the block keeps its markup and whitespace.
    const cell = table.rows[change.target.rowIndex + 1].cells[change.target.cellIndex];
    const nodes = [...cell.childNodes].map((node) => element.ownerDocument.importNode(node, true));
    sourceCells.get(cell).replaceChildren(...nodes);
    return element;
  }
  if (change.type === 'setBlockVariant') {
    const { name, variant } = describeBlock({ html: table.outerHTML });
    element.className = [
      normalizeBlockName(name).replaceAll(' ', '-'),
      // One class per token with inner spaces hyphenated, like EDS: `Columns (fullsize center)` → `fullsize-center`.
      ...splitTokens(variant).map((token) => token.replace(/\s+/g, '-')),
    ].join(' ');
  }
  element.replaceChildren(...[...table.rows].slice(1).map((row) => {
    const div = sourceRows.get(row)?.cloneNode(false) || document.createElement('div');
    [...row.cells].forEach((cell) => {
      const column = sourceCells.get(cell)?.cloneNode(false) || document.createElement('div');
      column.innerHTML = cell.innerHTML;
      div.append(column);
    });
    return div;
  }));
  return element;
}

const itemRow = (element, rowIndex) => (element.tagName === 'TABLE' ? element.rows[rowIndex + 1] : element.children[rowIndex]);
const dropBlankText = (node) => [...(node?.childNodes ?? [])]
  .filter((child) => child.nodeType === Node.TEXT_NODE && !child.textContent.trim())
  .forEach((child) => child.remove());
// Whitespace between a row's cells is formatting, not content; everything else, attributes included, must match.
const rowContent = (row) => {
  const copy = row?.cloneNode(true);
  dropBlankText(copy);
  return copy;
};
// A div block is rebuilt from its cells, so anything else in it, in any row, must survive for the write to be exact.
const blockContent = (element) => {
  const copy = element.cloneNode(true);
  dropBlankText(copy);
  [...copy.children].forEach(dropBlankText);
  return copy;
};
const assertExactCopy = (source, copy) => {
  if (!source || !copy?.isEqualNode(source)) {
    throw fail('NOT_LOSSLESS', 'This item has markup the sidebar cannot copy exactly. Copy it in the document instead.');
  }
};
const assertExactBlock = (before, rowIndex, after) => {
  if (!before) return;
  before.children[rowIndex].after(before.children[rowIndex].cloneNode(true));
  if (!blockContent(after).isEqualNode(before)) {
    throw fail('NOT_LOSSLESS', 'This block has markup the sidebar cannot keep exactly. Copy the item in the document instead.');
  }
};

export function createDocumentActions(sdk, { admin = 'https://admin.da.live', onSnapshot } = {}) {
  const {
    org, site, repo, path, ref = 'main',
  } = { ...sdk.project, ...sdk.context };
  const siteName = site || repo;
  if (!org || !siteName || !path) throw fail('NO_DOCUMENT', 'The SDK did not supply org, site and document path.');
  const pathname = `/${path.replace(/^\/+/, '')}`;
  if (!pathname.endsWith('.html') && /\.[^/]+$/.test(pathname)) throw fail('NO_DOCUMENT', 'Only HTML documents can be edited.');
  const documentId = `/${org}/${siteName}${pathname.endsWith('.html') ? pathname : `${pathname}.html`}`;
  const previewOrigin = `https://${ref === 'local' ? 'main' : ref}--${siteName}--${org}.aem.live`;
  let live;
  let busy = false;
  let disposed = false;
  let siteType;
  const isHlx6 = () => {
    siteType ??= sdk.actions.daFetch(`https://admin.hlx.page/ping/${org}/${siteName}`)
      .then((response) => {
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to detect site type: ${response.status}`);
        return response.headers.has('x-api-upgrade-available');
      }).catch((error) => { siteType = undefined; throw error; });
    return siteType;
  };
  const base = `${previewOrigin}${pathname}`;
  // DA stores a decorative alt="" but leaves the empty attribute out of the live HTML it shares, so an image
  // without alt is either. This session's own image writes, then the saved page, say which, by source.
  const keptAlt = new Map();
  let savedAlt = null;
  let savedLoad = null;
  const savedAltFor = (src, count, index) => {
    const alts = savedAlt?.get(src);
    if (!alts) return null;
    if (alts.length === count) return alts[index];
    return alts.every((alt) => alt === '') ? '' : null;
  };
  // An image write is remembered for that image only: its source and its place among images with that source.
  const sourceOf = (image) => image.getAttribute('src') || '';
  const occurrence = (src, index) => JSON.stringify([src, index]);
  const restoreAlt = (doc) => {
    const images = [...doc.querySelectorAll('main img')];
    if (images.every((image) => image.hasAttribute('alt'))) return doc;
    loadSavedAlt();
    Map.groupBy(images, sourceOf).forEach((group, src) => {
      group.forEach((image, index) => {
        if (image.hasAttribute('alt')) return;
        const key = occurrence(src, index);
        const alt = keptAlt.has(key) ? keptAlt.get(key) : savedAltFor(src, group.length, index);
        if (alt === '') image.setAttribute('alt', '');
      });
    });
    return doc;
  };
  const altGroups = (root) => Map.groupBy([...root.querySelectorAll('main img')], sourceOf);
  // Marks images this session wrote without alt, so a row move, copy or delete carries that to their new place.
  const markNoAlt = (doc) => {
    altGroups(doc).forEach((group, src) => group.forEach((image, index) => {
      if (!image.hasAttribute('alt') && keptAlt.get(occurrence(src, index)) === null) image.setAttribute(NO_ALT, '');
    }));
    return doc;
  };
  // Re-keys what is known about every image from the document about to be sent, since a row change shifts
  // each image's place among those with its source, and records image writes; the returned function undoes it.
  const keepAlt = (element, changes) => {
    const before = new Map(keptAlt);
    const written = new Set();
    changes.filter(({ type }) => type === 'setImageAlt' || type === 'setImage').forEach((change) => {
      const table = blockTable(element);
      const field = fieldElement(table, change.target);
      const image = field?.matches('img') ? field : field?.querySelector('img');
      if (!image || image.hasAttribute('alt')) return;
      const src = sourceOf(image);
      const same = (root) => [...root.querySelectorAll('img')].filter((other) => sourceOf(other) === src);
      // Fields read a table copy of the block, so count the images with this source before the block too.
      const all = same(element.ownerDocument.querySelector('main') ?? element.ownerDocument);
      const first = all.findIndex((other) => element.contains(other));
      const earlier = first === -1 ? all.length : first;
      written.add(occurrence(src, earlier + same(table).indexOf(image)));
    });
    keptAlt.clear();
    altGroups(element.ownerDocument).forEach((group, src) => group.forEach((image, index) => {
      const key = occurrence(src, index);
      if (image.getAttribute('alt') === '') keptAlt.set(key, '');
      else if (!image.hasAttribute('alt') && (written.has(key) || image.hasAttribute(NO_ALT))) keptAlt.set(key, null);
      image.removeAttribute(NO_ALT);
    }));
    return () => {
      keptAlt.clear();
      before.forEach((alt, key) => keptAlt.set(key, alt));
    };
  };
  // Fields read the cleaned document; rich cells keep the host's raw cell HTML for the codec to clean.
  const describeLive = (html) => {
    const rawDoc = restoreAlt(parse(html));
    const doc = cleanLive(rawDoc.cloneNode(true));
    if (!doc.querySelector('main')) throw fail('INVALID_LIVE', 'The live document has no main content.');
    const elements = sourceBlocks(doc);
    const raw = sourceBlocks(rawDoc);
    const blocks = elements.map((element, blockIndex) => {
      const block = describeBlock({ html: blockTable(element).outerHTML, index: blockIndex });
      const rawRows = [...blockTable(raw[blockIndex]).rows].slice(1);
      block.rows.forEach((row, rowIndex) => row.cells.forEach((cell, cellIndex) => {
        cell.html = rawRows[rowIndex]?.cells[cellIndex]?.innerHTML ?? cell.html;
        cell.fields.forEach((field) => {
          if (field.type === 'image' && field.value) {
            const src = field.value.startsWith('./media') ? field.value.slice(1) : field.value;
            field.previewSrc = new URL(src, base).href;
          }
        });
      }));
      return block;
    });
    return {
      html, blocks, raw, signatures: elements.map((element) => element.outerHTML),
    };
  };
  const snapshotOf = (state) => ({
    documentId,
    revision: state.html,
    html: state.html,
    liveBlockSignature: state.signatures[state.index] ?? null,
    editable: state.editable,
    blocks: state.blocks,
    selectedBlock: state.blocks[state.index] ? targetFor(state.index) : null,
  });
  const publish = () => {
    if (disposed || !live) return null;
    const snapshot = snapshotOf(live);
    onSnapshot?.(snapshot);
    return snapshot;
  };
  // Read once, and only when the live HTML has an image without alt; a failed read restores nothing.
  function loadSavedAlt() {
    if (savedLoad || typeof sdk.actions.daFetch !== 'function') return;
    savedLoad = sdk.actions.daFetch(`${admin}/source${documentId}`)
      .then((response) => (response.ok ? response.text() : ''))
      .catch(() => '')
      .then((html) => {
        const images = parse(html).querySelectorAll('main img');
        savedAlt = new Map([...Map.groupBy(images, (image) => image.getAttribute('src') || '')]
          .map(([src, group]) => [src, group.map((image) => image.getAttribute('alt'))]));
        if (disposed || !live || !savedAlt.size) return;
        const { index, editable } = live;
        live = { ...describeLive(live.html), index, editable };
        publish();
      });
  }
  const rawCell = (state, { rowIndex, cellIndex }) => {
    const block = state.raw[state.index];
    return block && blockTable(block).rows[rowIndex + 1]?.cells[cellIndex];
  };
  // What the host returned for a rich write, read from that exact reply rather than the latest live document.
  const richAck = (codec, change, sent, reply) => {
    const cell = rawCell(reply, change.target);
    return { sentKey: sent.key, received: cell ? codec.inspectCell(cell, { source: 'live' }) : { ok: false } };
  };
  // The document-wide cleanup above drops every class and style on a selection host, so the rich cell is
  // first audited from the host's raw HTML with the codec's own, narrower live cleanup.
  const auditRawCell = (codec, change) => {
    const cell = rawCell(live, change.target);
    if (!cell) throw fail('INVALID_CHANGE', 'The field is no longer available.');
    if (!codec.inspectCell(cell, { source: 'live' }).ok) {
      throw fail('READ_ONLY', 'This cell has content the rich text editor cannot preserve.');
    }
  };
  const assertLiveTarget = (request) => {
    if (!live || live.index === null || !live.blocks[live.index]
      || !request.changes?.length || request.changes.some((change) => (
        change.target?.attribute !== 'source-block' || change.target.index !== live.index
      ))) throw fail('WRONG_SELECTION', 'The selected canvas block changed. Select the intended block again.');
    if (!request.liveBlockSignature || request.liveBlockSignature !== live.signatures[live.index]) {
      throw fail('STALE_LIVE', 'The live block changed while editing. Review your draft before saving.');
    }
  };
  const assertRequest = (request) => {
    if (disposed || request.documentId !== documentId) throw fail('WRONG_DOCUMENT', 'The document changed.');
    if (!live || request.revision !== live.html) throw fail('STALE_LIVE', 'The live document changed. Review your draft before saving.');
    if (!live.editable) throw fail('READ_ONLY', 'The editor is read-only.');
    if (sdk.capabilities?.sendHTMLReplace !== 1 || typeof sdk.actions.sendHTML !== 'function') {
      throw fail('UNSUPPORTED', 'The host does not support live HTML replacement.');
    }
    assertLiveTarget(request);
  };
  return {
    ...sdk.actions,
    codeOrigin: `https://${ref === 'local' ? 'main' : ref}--${siteName}--${org}.preview.da.live`,
    dispose() { disposed = true; },
    describeBlock: async (request) => describeBlock(request),
    getEditorConfig: async () => {
      if (await isHlx6()) {
        const response = await sdk.actions.daFetch(`https://api.aem.live/${org}/sites/${siteName}/config.json`);
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to load library configuration: ${response.status}`);
        const siteConfig = await response.json();
        const editorConfig = siteConfig.editor?.da || {};
        const config = { ...editorConfig, library: { data: editorConfig.library || [] } };
        return { configs: [config], hasAemAssets: false };
      }
      const configs = await Promise.all([`/${org}`, `/${org}/${siteName}`].map(async (configPath) => {
        const response = await sdk.actions.daFetch(`${admin}/config${configPath}`);
        if (response.status === 404 || (response.status === 403 && configPath === `/${org}`)) return null;
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to load library configuration: ${response.status}`);
        return response.json();
      }));
      return { configs: configs.filter(Boolean), hasAemAssets: false };
    },
    receiveLiveDocument({ html, selection, editable = true }, described = null) {
      if (disposed) return null;
      const index = selection?.blockIndex;
      if (typeof html !== 'string' || typeof editable !== 'boolean'
        || (index !== null && (!Number.isSafeInteger(index) || index < 0))) {
        throw fail('INVALID_LIVE', 'The host did not provide a valid live document and block selection.');
      }
      // A write's own description wins even for identical HTML: what an image without alt means can change.
      if (described || !live || live.html !== html) live = described ?? describeLive(html);
      live.index = index;
      live.editable = editable;
      return publish();
    },
    async uploadImage(request, file) {
      if (busy) throw fail('BUSY', 'Wait for the current document operation.');
      const change = { type: 'setImage', target: request.target };
      const guarded = { ...request, changes: [change] };
      assertRequest(guarded);
      const element = sourceBlocks(parseLive(live.html))[live.index];
      const field = fieldElement(blockTable(element), request.target);
      const descriptor = field && describeField(field, request.target);
      if (descriptor?.type !== 'image' || descriptor.readOnly) {
        throw fail('READ_ONLY', 'Select a single image field before uploading.');
      }
      if (!(file instanceof File) || !file.size) throw fail('INVALID_FILE', 'Choose a non-empty image file.');
      const extension = file.name.split('.').pop();
      const type = IMAGE_FILE_TYPES[extension.toLowerCase()];
      if (typeof type !== 'string' || (file.type && file.type !== type) || /[/\\]/.test(file.name)
        || [...file.name].some((character) => character.charCodeAt(0) < 32)) {
        throw fail('INVALID_FILE', 'Choose a PNG, JPEG, GIF or SVG image.');
      }
      if (file.size > MAX_IMAGE_BYTES) throw fail('IMAGE_TOO_LARGE', 'Max image size allowed is 20 MB.');
      const folder = pathname.slice(0, pathname.lastIndexOf('/'));
      const name = pathname.slice(pathname.lastIndexOf('/') + 1).replace(/\.html$/, '');
      // A replacement must not overwrite an asset still used by other images.
      const filename = `${file.name.slice(0, -extension.length - 1)}-${crypto.randomUUID()}.${extension}`;
      const url = `${admin}/source/${org}/${siteName}${folder}/.${name}/${encodeURIComponent(filename)}`;
      const body = new FormData();
      body.append('data', new Blob([file], { type }), filename);
      busy = true;
      try {
        const response = await sdk.actions.daFetch(url, { method: 'POST', body });
        if (!response.ok) throw fail('UPLOAD_FAILED', `Unable to upload image: ${response.status}`);
        const result = await response.json();
        assertRequest(guarded);
        const src = result?.source?.contentUrl;
        validateImageUrl(src);
        return { src };
      } finally { busy = false; }
    },
    async applyChanges(request) {
      if (busy) throw fail('BUSY', 'Wait for the current document operation.');
      // Errors before sendHTML, and an explicit host rejection, certainly wrote nothing.
      let sending = false;
      try {
        assertRequest(request);
        // One rich value per write: each is audited and acknowledged on its own.
        if (request.changes.filter((change) => change.type === 'setCellHtml').length > 1) {
          throw fail('INVALID_CHANGE', 'Save one rich text field at a time.');
        }
      } catch (error) { throw Object.assign(error, { unsent: true }); }
      busy = true;
      try {
        const rich = request.changes.find((change) => change.type === 'setCellHtml');
        const codec = rich ? await loadRichCodec(rich.styles ?? []) : null;
        if (codec) assertRequest(request);
        const expected = { html: live.html, blockIndex: live.index };
        if (rich) auditRawCell(codec, rich);
        const sent = rich && codec.inspectCell(rich.value);
        const doc = markNoAlt(restoreAlt(parseLive(live.html)));
        const elements = sourceBlocks(doc);
        let element = elements[live.index];
        request.changes.forEach((change) => {
          const table = blockTable(element);
          const duplicate = change.type === 'duplicateBlockRow';
          const source = duplicate ? rowContent(itemRow(element, change.rowIndex)) : null;
          const block = duplicate && element.tagName !== 'TABLE' ? blockContent(element) : null;
          applyChange(table, change, codec, sent);
          element = writeTable(element, table, change);
          if (!duplicate) return;
          assertExactCopy(source, rowContent(itemRow(element, change.rowIndex + 1)));
          assertExactBlock(block, change.rowIndex, element);
        });
        const forget = keepAlt(element, request.changes);
        let result;
        sending = true;
        try {
          result = await sdk.actions.sendHTML(element.outerHTML, { replace: true, expected });
        } catch (error) {
          forget();
          throw error;
        }
        if (disposed) throw fail('WRONG_DOCUMENT', 'The extension was closed.');
        if (!result?.ok) {
          forget();
          const message = result?.message || 'Unable to replace the live block.';
          throw Object.assign(fail(result?.error || 'REPLACE_FAILED', message), { unsent: true });
        }
        if (typeof result.html !== 'string' || !result.selection) {
          throw fail('INVALID_RESPONSE', 'The host did not return the updated live document.');
        }
        const described = describeLive(result.html);
        // What the host stored for this write, which a newer live document may already have replaced.
        const reply = { ...described, index: result.selection.blockIndex, editable: result.editable ?? true };
        const ack = rich && richAck(codec, rich, sent, reply);
        if (live.html === expected.html || live.html === result.html) {
          this.receiveLiveDocument(result, described);
        }
        const snapshot = { ...publish(), reply: snapshotOf(reply) };
        return ack ? { ...snapshot, richAck: ack } : snapshot;
      } catch (error) {
        if (!sending) error.unsent = true;
        throw error;
      } finally { busy = false; }
    },
  };
}
