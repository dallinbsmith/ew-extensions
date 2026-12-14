const BASES = ['https://example.invalid/', 'https://other.invalid/'];
const SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
export const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
export const TEXT_BLOCKS = ['p', ...HEADINGS];

export const hasControls = (value) => [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);

export function safeHref(value, { allowRelative = true } = {}) {
  if (typeof value !== 'string' || hasControls(value)) return false;
  const href = value.trim();
  if (!href) return false;
  try {
    const url = new URL(href, BASES[0]);
    if (url.username || url.password) return false;
    if (href.toLowerCase().startsWith(url.protocol)) return SCHEMES.has(url.protocol);
    return allowRelative && BASES.every((base) => new URL(href, base).origin === new URL(base).origin);
  } catch { return false; }
}

const failure = (field, message) => ({ ok: false, field, message });
const rooted = (value) => value.startsWith('/') && !value.startsWith('//');
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const LINK_PARTS = ['type', 'destination', 'hash'];

// URL parsing reads `https:///docs` as the host `docs`, so a `//` with no host after it is refused.
function emptyHost(href) {
  const url = URL.parse(href);
  return !!url && href.toLowerCase().startsWith(`${url.protocol}//`)
    && '/?#:'.includes(href[url.protocol.length + 2] ?? '/');
}

// A scheme matches in any case, so `MAILTO:` is read as `mailto:`; the rest of the prefix matches exactly.
function startsWithPrefix(value, prefix) {
  const scheme = [...SCHEMES].find((name) => prefix.toLowerCase().startsWith(name)) ?? '';
  return value.toLowerCase().startsWith(scheme) && value.startsWith(prefix.slice(scheme.length), scheme.length);
}

/** Whether a link type's prefix and suffix make a rooted path or a safe absolute URL with a host. */
export const isLinkTypeTarget = (href) => !emptyHost(href) && safeHref(href, { allowRelative: rooted(href) });

const hostProblem = (href) => (emptyHost(href)
  ? failure('href', 'Enter the destination starting with its host name.') : null);
const spaceProblem = (value) => (/[\s\\]/.test(value)
  ? failure('href', 'The destination cannot contain whitespace or backslashes.') : null);
const safe = (href, message) => (safeHref(href) ? { ok: true, href } : failure('href', message));

// The destination cannot start another URL: no `//` host, and no scheme of its own unless it is the host part
// after a prefix such as `https://`, where `host:port` is allowed but another `scheme://` is not.
function typedProblem(value, prefix) {
  if (value.startsWith('//')) return failure('href', 'Enter the destination without a leading //.');
  if (SCHEME.test(value) && (!prefix.endsWith('//') || value.startsWith('//', value.indexOf(':') + 1))) {
    return failure('href', 'Enter the destination without its scheme, or choose its link type.');
  }
  return spaceProblem(value);
}

const badFragment = (value) => /[#\s]/.test(value);

// The Hash input and a `#fragment` in the destination are one value: either may hold it, and when both do they
// must agree. It is split off so it can follow the suffix.
function splitFragment(value, hash, { label, hash: allowed }) {
  const index = value.indexOf('#');
  const base = index === -1 ? value : value.slice(0, index);
  const pasted = index === -1 ? '' : value.slice(index + 1);
  const typed = hash.trim().startsWith('#') ? hash.trim().slice(1) : hash.trim();
  if (!allowed) return index === -1 ? { ok: true, base, fragment: '' } : failure('href', `${label} links cannot have a #fragment.`);
  if (badFragment(pasted)) return failure('href', 'The destination can have one #, with no whitespace after it.');
  if (badFragment(typed)) return failure('hash', 'Enter a hash without whitespace or another #.');
  if (typed && pasted && typed !== pasted) return failure('hash', 'The destination fragment and Hash must match.');
  return { ok: true, base, fragment: typed || pasted };
}

const controlProblem = (value, field, name) => (typeof value !== 'string' || hasControls(value)
  ? failure(field, `The ${name} cannot contain control characters.`) : null);

function composeTyped(destination, hash, linkType) {
  const { prefix, suffix } = linkType;
  const typed = startsWithPrefix(destination, prefix) ? destination.slice(prefix.length) : destination;
  const split = splitFragment(typed, hash, linkType);
  if (!split.ok) return split;
  const href = `${prefix}${split.base}${suffix}${split.fragment ? `#${split.fragment}` : ''}`;
  return typedProblem(split.base, prefix) ?? hostProblem(href) ?? safe(href, 'Enter a safe destination.');
}

/**
 * The href for a link type, a destination and a hash: prefix, destination, suffix, then `#hash` for a type
 * with `hash`. Without link types the destination is the href.
 */
export function composeLink({ type, destination = '', hash = '' }, types = []) {
  const problem = controlProblem(destination, 'href', 'destination') ?? controlProblem(hash, 'hash', 'hash')
    ?? (destination.trim() ? null : failure('href', 'Enter a destination.'));
  if (problem) return problem;
  const trimmed = destination.trim();
  if (!types.length) return hostProblem(trimmed) ?? spaceProblem(trimmed) ?? safe(trimmed, 'Enter a safe URL.');
  const linkType = types.find(({ name }) => name === type);
  return linkType ? composeTyped(trimmed, hash, linkType) : failure('link-type', 'Choose a link type.');
}

function matchType(href, linkType, types) {
  const { prefix, suffix } = linkType;
  const index = linkType.hash ? href.indexOf('#') : -1;
  const base = index === -1 ? href : href.slice(0, index);
  const fits = base.length >= prefix.length + suffix.length && startsWithPrefix(base, prefix) && base.endsWith(suffix);
  if (!fits) return null;
  const middle = base.slice(prefix.length, base.length - suffix.length);
  // Composing drops a repeated prefix, so such an href would not be stored the same way again.
  if (startsWithPrefix(middle, prefix)) return null;
  // An href that is only the prefix, such as `/`, shows the prefix so the destination is never empty.
  const link = { type: linkType.name, destination: middle || prefix, hash: index === -1 ? '' : href.slice(index + 1) };
  return composeLink(link, types).ok ? link : null;
}

/**
 * Reads a stored href back into a link type, destination and hash. The longest matching prefix wins, the first
 * on a tie; an href no type matches is `legacy` and is kept as it is until it is edited.
 */
export function parseLink(href, types = []) {
  const result = {
    type: types[0]?.name ?? '', destination: href, hash: '', originalHref: href, legacy: false,
  };
  if (!href || !types.length) return result;
  const best = types.reduce((found, linkType) => {
    if (found && found.length >= linkType.prefix.length) return found;
    const link = matchType(href, linkType, types);
    return link ? { link, length: linkType.prefix.length } : found;
  }, null);
  return best ? { ...result, ...best.link } : { ...result, type: '', legacy: true };
}

export const sameDestination = (a, b) => LINK_PARTS.every((part) => a[part] === b[part]);

/** Sets one part of a link draft; a type without a hash clears the hash. */
export function changeLink(value, part, next, types) {
  const changed = { ...value, [part]: next };
  if (part === 'type' && !types.find(({ name }) => name === next)?.hash) changed.hash = '';
  return changed;
}

/** The href to store: the original bytes while type, destination and hash are unchanged, else a composed one. */
export function resolveLink(value, initial, types) {
  if (!value.originalHref || !sameDestination(value, initial)) return composeLink(value, types);
  return safe(value.originalHref, 'Enter a safe destination.');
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
