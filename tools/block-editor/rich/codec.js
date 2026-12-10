import {
  TEXT_BLOCKS, cleanLiveFragment, inertFragment, safeHref,
} from '../rich-html.js';
import { createRichSchema } from './schema.js';
import { normalize, parseStorage, storageFragment, storeHtml } from './normalize.js';
import { loadDaDeps } from './da-deps.js';

const INLINE = new Set(['code', 'br', 'a', 'em', 'i', 'strong', 'b', 's', 'u', 'sub', 'sup', 'span']);
const TAGS = new Set([...TEXT_BLOCKS, 'blockquote', 'pre', 'ul', 'ol', 'li', ...INLINE]);
const refuse = () => { throw new Error('Rich text cannot be preserved.'); };

const isKnown = (node) => node.nodeType === Node.ELEMENT_NODE
  && node.namespaceURI === 'http://www.w3.org/1999/xhtml' && TAGS.has(node.localName);
const attributesAllowed = (node) => [...node.attributes]
  .every((attr) => !attr.namespaceURI && node.localName === 'a' && ['href', 'title'].includes(attr.name));
const isBlank = (node) => node.nodeType === Node.TEXT_NODE && !/[^ \t\r\n\f]/.test(node.data);
const inlineOnly = (node) => [...node.children].every((child) => INLINE.has(child.localName));

function contentAllowed(node) {
  switch (node.localName) {
    case 'a': return safeHref(node.getAttribute('href')) && !!node.textContent && inlineOnly(node);
    case 'pre': return [...node.querySelectorAll('*')].every((child) => child.localName === 'code');
    case 'ul':
    case 'ol': return [...node.childNodes].every((child) => child.localName === 'li' || isBlank(child));
    default: return !(INLINE.has(node.localName) || TEXT_BLOCKS.includes(node.localName)) || inlineOnly(node);
  }
}

function audit(root) {
  [...root.childNodes].forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) return;
    if (!isKnown(node) || !attributesAllowed(node) || !contentAllowed(node)) refuse();
    audit(node);
  });
}

// Browsers drop a space at the start of a line or after another space, so the shape does too.
const startsSpaced = (previous) => (previous?.type === 'text'
  ? previous.text.endsWith(' ') : !previous || previous.type === 'hard_break');
const sameMarks = (a, b) => JSON.stringify(a.marks) === JSON.stringify(b.marks);

function addText(inline, child) {
  const previous = inline.at(-1);
  const text = startsSpaced(previous) ? child.text.replace(/^ /, '') : child.text;
  if (previous?.type === 'text' && sameMarks(previous, child)) previous.text += text;
  else if (text) inline.push({ ...child, text });
}

// A text block's inline content as rendered: same-mark runs joined, no leading or trailing space.
function renderedInline(content) {
  const inline = [];
  content.forEach((child) => (child.type === 'text' ? addText(inline, child) : inline.push(child)));
  const last = inline.at(-1);
  if (last?.type === 'text') last.text = last.text.replace(/ +$/, '');
  return inline;
}

const kept = (node) => (node.type === 'text'
  ? node.text !== '' : node.type !== 'paragraph' || !!node.content || !!node.attrs?.style);

function prune(node) {
  if (node.type === 'text') return { ...node, text: node.text.replace(/[ \t\r\n\f]+/g, ' ') };
  if (!node.content) return node;
  const children = node.content.map(prune);
  const content = (['paragraph', 'heading'].includes(node.type) ? renderedInline(children) : children).filter(kept);
  node.content = content;
  if (!content.length) delete node.content;
  return node;
}

const semanticShape = (doc) => JSON.stringify(prune(doc.toJSON()));

/** A codec for the site's custom paragraph styles (see rich-config.js). */
export function createRichCodec(deps, styles = []) {
  const schema = createRichSchema(deps);
  const context = { deps, schema, styles };
  // Normalizing runs the value through DA's own store; anything that store would change in meaning is refused.
  const canonical = (doc) => {
    const source = storageFragment(doc, context);
    const once = normalize(doc, context);
    if (semanticShape(parseStorage(source, context)) !== semanticShape(once)) refuse();
    return { doc: once, key: storeHtml(storageFragment(once, context), context) };
  };
  const inspectCell = (input, { source = 'stored' } = {}) => {
    try {
      const root = inertFragment(input);
      if (source === 'live') cleanLiveFragment(root);
      audit(root);
      const value = canonical(parseStorage(root, context));
      return { ok: true, ...value };
    } catch {
      return { ok: false };
    }
  };
  const serializeCell = (doc) => canonical(doc).key;
  const fragment = (doc, ownerDocument) => ownerDocument.importNode(inertFragment(serializeCell(doc)), true);
  return {
    inspectCell, serializeCell, fragment, context,
  };
}

const codecs = new Map();
const codecFor = (deps, styles) => {
  const key = JSON.stringify(styles);
  if (!codecs.has(key)) codecs.set(key, createRichCodec(deps, styles));
  return codecs.get(key);
};

// Shared by the sidebar and its document actions, so both read a cell with the same schema and styles.
export const loadRichCodecs = () => loadDaDeps().then((deps) => (styles) => codecFor(deps, styles));
