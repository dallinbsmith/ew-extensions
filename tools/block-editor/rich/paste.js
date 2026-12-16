import { TEXT_BLOCKS, inertFragment, safeHref } from '../rich-html.js';
import { normalize, parseStorage } from './normalize.js';
import { filterContent } from './policy.js';
import { loadDaDeps } from './da-deps.js';

const { wrapper: { Slice } } = await loadDaDeps();

const BLOCKS = [...TEXT_BLOCKS, 'ul', 'ol', 'li'];
// Other block containers still end a line: one holding only inline content becomes a paragraph.
const CONTAINERS = ['div', 'section', 'article', 'blockquote', 'header', 'footer', 'main', 'aside', 'nav',
  'figure', 'figcaption', 'address', 'pre', 'td', 'th', 'dd', 'dt'];
const BLOCK_SELECTOR = [...BLOCKS, ...CONTAINERS].join(',');
// Elements whose text is not content. Empty elements need no entry: they have no text to drop.
const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'video', 'audio', 'svg', 'math', 'noscript', 'canvas',
  'picture', 'title', 'select', 'textarea', 'button', 'option']);

function weight(element, inherited) {
  const value = element.style.fontWeight;
  if (value) return value === 'bold' || value === 'bolder' || Number(value) >= 600;
  return inherited || ['b', 'strong'].includes(element.localName);
}

function italic(element, inherited) {
  const value = element.style.fontStyle;
  if (value) return value === 'italic' || value === 'oblique';
  return inherited || ['i', 'em'].includes(element.localName);
}

const walkable = (node) => node.nodeType === Node.TEXT_NODE
  || (node.nodeType === Node.ELEMENT_NODE && !DROPPED.has(node.localName));

function textLeaf(out, data, { href, bold, italic: slanted }) {
  const marks = [href && ['a', { href }], bold && ['strong'], slanted && ['em']].filter(Boolean);
  return marks.reduce((leaf, [tag, props]) => {
    const element = Object.assign(out.createElement(tag), props);
    element.append(leaf);
    return element;
  }, out.createTextNode(data));
}

// The link an element passes to its text. An unsafe or relative link is dropped; a relative one is reported.
function linkHref(node, href, found) {
  if (node.localName !== 'a' || !node.hasAttribute('href')) return href;
  const value = node.getAttribute('href');
  if (safeHref(value, { allowRelative: false })) return value.trim();
  if (safeHref(value)) found.relativeLinks = true;
  return href;
}

// Where an element's children go. Inside a text block a container becomes a line break; elsewhere a
// supported block, or a container holding only inline content (as a paragraph), starts a new block.
function blockFor(node, parent) {
  const out = parent.ownerDocument;
  const container = CONTAINERS.includes(node.localName);
  if (TEXT_BLOCKS.includes(parent.localName)) {
    if (container && parent.hasChildNodes()) parent.append(out.createElement('br'));
    return parent;
  }
  const tag = container && !node.querySelector(BLOCK_SELECTOR) ? 'p' : node.localName;
  return BLOCKS.includes(tag) ? parent.appendChild(out.createElement(tag)) : parent;
}

// Rebuilds clipboard markup from text, a few block elements and bold/italic/link state, so nothing
// from the source (attributes, slice metadata, resources) survives.
function rebuild(node, parent, state, found) {
  const out = parent.ownerDocument;
  if (node.nodeType === Node.TEXT_NODE) return parent.append(textLeaf(out, node.data, state));
  if (node.localName === 'br') return parent.append(out.createElement('br'));
  const next = {
    bold: weight(node, state.bold), italic: italic(node, state.italic), href: linkHref(node, state.href, found),
  };
  const into = blockFor(node, parent);
  return [...node.childNodes].filter(walkable).forEach((child) => rebuild(child, into, next, found));
}

function fromHtml(html, root, found) {
  [...inertFragment(html).childNodes].filter(walkable).forEach((node) => rebuild(node, root, {}, found));
}

function fromText(text, root) {
  text.split(/\r?\n/).forEach((line) => {
    root.append(Object.assign(root.ownerDocument.createElement('p'), { textContent: line }));
  });
}

const openDepth = (node) => (node.isTextblock && !node.attrs.style ? 1 : 0);

/**
 * Reads clipboard HTML or text into a slice the field's policy allows. `relativeLinks` is true when
 * relative links were dropped, which the author must agree to first.
 */
export function readClipboard({ html = '', text = '' }, ctx) {
  const found = { relativeLinks: false };
  const root = document.implementation.createHTMLDocument('').body;
  if (html) fromHtml(html, root, found);
  else fromText(text, root);
  const content = filterContent(parseStorage(root, ctx).content, ctx);
  if (!content.size) return { slice: Slice.empty, ...found };
  const doc = normalize(ctx.schema.nodes.doc.create(null, content), ctx);
  return { slice: new Slice(doc.content, openDepth(doc.firstChild), openDepth(doc.lastChild)), ...found };
}
