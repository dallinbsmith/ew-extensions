// Authored HTML is inspected inertly and the clean copy is built from new nodes.
// Unsupported content is never stripped: anything outside the policy makes the result not ok.

const BASE = 'https://example.invalid/';
const OTHER_BASE = 'https://other.invalid/';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const BLOCKS = new Set(['p', ...HEADINGS, 'ul', 'ol']);
const INLINE = new Map([['strong', 'strong'], ['b', 'strong'], ['em', 'em'], ['i', 'em'], ['a', 'a'], ['br', 'br']]);
const USES = { strong: 'strong', em: 'em', a: 'link' };
const SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const MARKS = new Map([['strong', 'strong'], ['em', 'em'], ['accent', 'em'], ['link', 'link'],
  ['lists', 'lists'], ['buttons', 'buttons']]);
const STYLES = new Set(['body', ...HEADINGS, 'eyebrow']);
const SPACES = new Set(['\t', '\n', '\f', '\r', ' ']);
const EYEBROW = /^\[\[eyebrow\|([^\]]*)\]\]$/;

export const eyebrowText = (data) => EYEBROW.exec(data)?.[1] ?? null;

const isControl = (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127;

function parseUrl(href, base) {
  try { return new URL(href, base); } catch { return null; }
}

/** The value is classified, never rewritten. */
export function safeHref(value) {
  if (typeof value !== 'string' || [...value].some(isControl)) return false;
  const href = value.trim();
  const url = href && parseUrl(href, BASE);
  if (!url || url.username || url.password) return false;
  if (href.toLowerCase().startsWith(url.protocol)) return SCHEMES.has(url.protocol);
  // A relative reference keeps any base's origin; a network-path (//host) one never does both.
  return [BASE, OTHER_BASE].every((base) => new URL(href, base).origin === new URL(base).origin);
}

class Unsupported extends Error {}
const refuse = (reason) => { throw new Unsupported(reason); };
const blank = (node) => node.nodeType === Node.TEXT_NODE && [...node.data].every((character) => SPACES.has(character));
export const isBlock = (node) => node.nodeType === Node.ELEMENT_NODE && node.namespaceURI === HTML_NS
  && BLOCKS.has(node.localName);

function checkElement(element) {
  if (element.namespaceURI !== HTML_NS) refuse(`Unsupported element: ${element.localName}`);
  const allowed = element.localName === 'a' ? ['href', 'title'] : [];
  const extra = [...element.attributes]
    .find((attribute) => attribute.namespaceURI || !allowed.includes(attribute.name));
  if (extra) refuse(`Unsupported attribute: ${extra.name}`);
  if (element.localName === 'a' && !safeHref(element.getAttribute('href'))) refuse('Unsupported link');
}

function textNodes(root) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

/** Where buttons are possible, a run holding only links (and blank text) is a button. */
function classify(parent, uses, buttons) {
  const elements = [...parent.querySelectorAll('*')];
  const has = (name) => elements.some((element) => element.localName === name);
  const linkOnly = buttons && has('a') && !has('br')
    && textNodes(parent).every((node) => blank(node) || node.parentElement.closest('a'));
  elements.filter((element) => element.localName !== 'br').forEach((element) => {
    const button = linkOnly && (element.localName === 'a'
      ? !!element.parentElement.closest('strong, em') : !!element.querySelector('a'));
    uses.add(button ? 'buttons' : USES[element.localName]);
  });
}

function inline(nodes, parent, inLink = false) {
  const doc = parent.ownerDocument;
  nodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data.includes('[[')) refuse('Unsupported text marker');
      parent.append(doc.createTextNode(node.data));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) refuse('Unsupported node');
    checkElement(node);
    const name = INLINE.get(node.localName);
    if (!name || (name === 'a' && inLink)) refuse(`Unsupported element: ${node.localName}`);
    const clean = doc.createElement(name);
    if (name === 'a') {
      clean.setAttribute('href', node.getAttribute('href'));
      if (node.hasAttribute('title')) clean.setAttribute('title', node.getAttribute('title'));
    }
    inline([...node.childNodes], clean, inLink || name === 'a');
    parent.append(clean);
  });
}

// parent is always a new, empty element, so classify sees only this run.
function inlineRun(nodes, parent, uses, buttons) {
  inline(nodes, parent);
  classify(parent, uses, buttons);
}

function listItem(node, list, uses) {
  if (node.nodeType !== Node.ELEMENT_NODE || node.localName !== 'li') refuse('Unsupported list content');
  checkElement(node);
  const item = list.ownerDocument.createElement('li');
  list.append(item);
  const children = [...node.childNodes];
  const first = children.findIndex(isBlock);
  const run = first < 0 ? children : children.slice(0, first);
  if (first < 0 || !run.every(blank)) inlineRun(run, item, uses, true);
  if (first >= 0) children.slice(first).filter((entry) => !blank(entry)).forEach((entry) => block(entry, item, uses));
}

function block(node, parent, uses) {
  if (!isBlock(node)) refuse(`Unsupported element: ${node.localName ?? node.nodeName}`);
  checkElement(node);
  const { localName } = node;
  const clean = parent.ownerDocument.createElement(localName);
  parent.append(clean);
  if (localName === 'ul' || localName === 'ol') {
    uses.add('lists');
    [...node.childNodes].filter((child) => !blank(child)).forEach((child) => listItem(child, clean, uses));
    return;
  }
  const [only] = node.childNodes;
  if (localName === 'p' && node.childNodes.length === 1 && only.nodeType === Node.TEXT_NODE
    && eyebrowText(only.data) !== null) {
    uses.add('eyebrow');
    clean.append(parent.ownerDocument.createTextNode(only.data));
    return;
  }
  if (localName !== 'p') uses.add(localName);
  inlineRun([...node.childNodes], clean, uses, localName === 'p');
}

// A template parses inertly: no scripts run and no resources load.
function parseFragment(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

export function inspectRichHtml(source) {
  const root = typeof source === 'string' ? parseFragment(source) : source;
  const container = root.ownerDocument.createElement('div');
  const uses = new Set();
  try {
    const nodes = [...root.childNodes];
    const meaningful = nodes.filter((node) => !blank(node));
    const blocks = meaningful.filter(isBlock);
    if (blocks.length && blocks.length !== meaningful.length) refuse('Mixed inline and block content');
    if (blocks.length) meaningful.forEach((node) => block(node, container, uses));
    else inlineRun(nodes, container, uses, true);
  } catch (error) {
    if (error instanceof Unsupported) return { ok: false, reason: error.message };
    throw error;
  }
  return {
    ok: true, key: container.innerHTML, container, uses: [...uses],
  };
}

/** Clipboard HTML as clean cell HTML, or as its escaped text when it is outside the policy. */
export function pastedHtml(markup) {
  const content = parseFragment(markup);
  // Browsers lead clipboard HTML with a charset <meta>; ProseMirror tags its own copies with data-pm-slice.
  const nodes = [...content.childNodes];
  const first = nodes.findIndex((node) => !blank(node));
  if (nodes[first]?.localName === 'meta') nodes.slice(0, first + 1).forEach((node) => node.remove());
  content.querySelectorAll('[data-pm-slice]').forEach((element) => element.removeAttribute('data-pm-slice'));
  const checked = inspectRichHtml(content);
  if (checked.ok) return checked.key;
  const text = content.ownerDocument.createElement('span');
  text.textContent = content.textContent;
  return text.innerHTML;
}

/** Empty `marks` and `styles` lists allow everything; unknown tokens are an error. */
export function richCapabilities({ marks = [], styles = [] } = {}) {
  const unknown = [...marks.filter((token) => !MARKS.has(token)), ...styles.filter((token) => !STYLES.has(token))];
  const allowed = new Set([
    ...(marks.length ? marks.flatMap((token) => MARKS.get(token) ?? []) : MARKS.values()),
    ...(styles.length ? styles.filter((token) => STYLES.has(token)) : STYLES),
    'body',
  ]);
  return { allowed, error: unknown.length ? `Unknown rich text settings: ${unknown.join(', ')}` : '' };
}
