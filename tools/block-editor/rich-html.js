const BASES = ['https://example.invalid/', 'https://other.invalid/'];
const SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
export const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
export const TEXT_BLOCKS = ['p', ...HEADINGS];

export function safeHref(value, { allowRelative = true } = {}) {
  if (typeof value !== 'string'
    || [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
  const href = value.trim();
  if (!href) return false;
  try {
    const url = new URL(href, BASES[0]);
    if (url.username || url.password) return false;
    if (href.toLowerCase().startsWith(url.protocol)) return SCHEMES.has(url.protocol);
    return allowRelative && BASES.every((base) => new URL(href, base).origin === new URL(base).origin);
  } catch { return false; }
}

export function inertFragment(input) {
  const template = document.createElement('template');
  if (typeof input === 'string') template.innerHTML = input;
  else [...input.childNodes].forEach((node) => template.content.append(node.cloneNode(true)));
  return template.content;
}

// Widgets ProseMirror and Yjs draw into DA's live editor: tag, its only class, and the attributes it may carry.
const WIDGETS = new Map([
  ['span', ['ProseMirror-yjs-cursor', ['class', 'style']]],
  ['br', ['ProseMirror-trailingBreak', ['class']]],
  ['div', ['ProseMirror-gapcursor', ['class']]],
  ['img', ['ProseMirror-separator', ['class', 'alt']]],
]);
// Index attributes DA's editor adds to blocks. Images and tables carry them too, but the codec refuses those anyway.
const INDEXES = ['data-prose-index', 'data-block-index'];
const INDEXED = new Set([...TEXT_BLOCKS, 'blockquote', 'pre', 'ul', 'ol']);
const SELECTION = 'ProseMirror-yjs-selection';

function isWidget(element) {
  const [name, attributes] = WIDGETS.get(element.localName) ?? [];
  return !!name && element.classList.length === 1 && element.classList.contains(name)
    && [...element.attributes].every((attr) => attributes.includes(attr.name));
}

// A collaborator's selection highlight: drop its class and colour, and unwrap a span left bare.
function clearSelection(element) {
  element.classList.remove(SELECTION);
  if (!element.classList.length) element.removeAttribute('class');
  element.removeAttribute('style');
  if (element.localName === 'span' && !element.attributes.length) element.replaceWith(...element.childNodes);
}

function clean(element) {
  if (INDEXED.has(element.localName)) INDEXES.forEach((name) => element.removeAttribute(name));
  if (element.classList.contains(SELECTION)) clearSelection(element);
}

/** Strips the live editor's widgets, index attributes and collaborator highlights, leaving stored content. */
export function cleanLiveFragment(root) {
  root.querySelectorAll('*').forEach((element) => (isWidget(element) ? element.remove() : clean(element)));
}
