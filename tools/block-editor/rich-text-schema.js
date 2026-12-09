import {
  DOMParser, DOMSerializer, Schema, Slice, Plugin, addListNodes, baseSchema, toggleMark,
} from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import {
  eyebrowText, inspectRichHtml, isBlock, safeHref,
} from './rich-html.js';

const nodes = addListNodes(baseSchema.spec.nodes
  .remove('blockquote').remove('code_block').remove('horizontal_rule').remove('image')
  .update('paragraph', {
    content: 'inline*',
    group: 'block',
    // bare: inline-only cell or list item content without its own <p>; style: eyebrow.
    attrs: { bare: { default: false }, style: { default: '' } },
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', 0],
  }), 'paragraph block*', 'block');

const tag = (name) => ({ toDOM: () => [name, 0] });
// The same marks in the same rank as DA's schema (em outside strong outside link), so the HTML
// written here is the HTML DA serializes back.
export const richSchema = new Schema({
  nodes,
  marks: {
    em: { ...tag('em'), parseDOM: [{ tag: 'em' }, { tag: 'i' }] },
    strong: { ...tag('strong'), parseDOM: [{ tag: 'strong' }, { tag: 'b' }] },
    link: {
      attrs: { href: {}, title: { default: null } },
      inclusive: false,
      parseDOM: [{
        tag: 'a[href]',
        getAttrs: (dom) => (safeHref(dom.getAttribute('href'))
          ? { href: dom.getAttribute('href'), title: dom.getAttribute('title') } : false),
      }],
      toDOM: ({ attrs }) => ['a', attrs.title === null ? { href: attrs.href } : { href: attrs.href, title: attrs.title }, 0],
    },
  },
});

const { nodes: types, marks } = richSchema;
const serializer = DOMSerializer.fromSchema(richSchema);
const inert = document.implementation.createHTMLDocument('');

const INLINE_MARKS = new Map([
  ['a', (node) => marks.link.create({ href: node.getAttribute('href'), title: node.getAttribute('title') })],
  ['strong', () => marks.strong.create()],
  ['em', () => marks.em.create()],
]);

function inlineNodes(parent, active = []) {
  return [...parent.childNodes].flatMap((node) => {
    if (node.nodeType === Node.TEXT_NODE) return [richSchema.text(node.data, active)];
    if (node.localName === 'br') return [types.hard_break.create(null, null, active)];
    const mark = INLINE_MARKS.get(node.localName);
    if (!mark) throw new Error(`Unexpected inline element ${node.localName}`);
    return inlineNodes(node, mark(node).addToSet(active));
  });
}

function blockNode(element) {
  const { localName } = element;
  if (localName === 'ul' || localName === 'ol') {
    return types[localName === 'ul' ? 'bullet_list' : 'ordered_list'].createChecked(null, [...element.children].map((item) => {
      const children = [...item.childNodes];
      const first = children.findIndex(isBlock);
      const blocks = first < 0 ? [] : children.slice(first).map(blockNode);
      const run = first < 0 ? children : children.slice(0, first);
      const content = run.length || !blocks.length
        ? [types.paragraph.createChecked({ bare: true }, inlineNodes({ childNodes: run }))] : [];
      return types.list_item.createChecked(null, [...content, ...blocks]);
    }));
  }
  if (localName === 'p') {
    const eyebrow = element.childNodes.length === 1 && element.firstChild.nodeType === Node.TEXT_NODE
      ? eyebrowText(element.firstChild.data) : null;
    if (eyebrow !== null) return types.paragraph.createChecked({ style: 'eyebrow' }, eyebrow ? richSchema.text(eyebrow) : null);
    return types.paragraph.createChecked(null, inlineNodes(element));
  }
  return types.heading.createChecked({ level: Number(localName.slice(1)) }, inlineNodes(element));
}

export function richDoc(container) {
  const children = [...container.childNodes];
  return types.doc.createChecked(null, children.some(isBlock)
    ? children.map(blockNode)
    : [types.paragraph.createChecked({ bare: true }, inlineNodes(container))]);
}

const inlineContent = (node) => serializer.serializeFragment(node.content, { document: inert });
const LIST_TAGS = new Map([[types.list_item, 'li'], [types.bullet_list, 'ul'], [types.ordered_list, 'ol']]);

function blockElement(node) {
  const listTag = LIST_TAGS.get(node.type);
  if (listTag) {
    const list = inert.createElement(listTag);
    // Like DA, an item whose only child is a paragraph holds that paragraph's content directly.
    if (listTag === 'li' && node.childCount === 1 && node.firstChild.type === types.paragraph) {
      list.append(inlineContent(node.firstChild));
    } else node.forEach((child) => list.append(blockElement(child)));
    return list;
  }
  const element = inert.createElement(node.type === types.heading ? `h${node.attrs.level}` : 'p');
  if (node.attrs.style === 'eyebrow') element.append('[[eyebrow|', inlineContent(node), ']]');
  else element.append(inlineContent(node));
  return element;
}

function appendBlock(parent, node, bare) {
  parent.append(node.type === types.paragraph && node.attrs.bare && bare ? inlineContent(node) : blockElement(node));
}

export function serializeRich(doc) {
  const container = inert.createElement('div');
  doc.forEach((child) => appendBlock(container, child, doc.childCount === 1));
  return container.innerHTML;
}

function tryRichDoc(container) {
  try { return richDoc(container); } catch { return null; }
}

/** Only content that serializes back to its clean key is editable or writable. */
export function checkRichHtml(source) {
  const inspected = inspectRichHtml(source);
  if (!inspected.ok) return inspected;
  const doc = tryRichDoc(inspected.container);
  if (!doc) return { ok: false, reason: 'The editor cannot represent this structure.' };
  if (serializeRich(doc) !== inspected.key) return { ok: false, reason: 'The editor cannot preserve this content.' };
  return { ...inspected, doc };
}

/** Copy and paste use the cell codec (button wrappers, eyebrow encoding), not the schema's DOM rules. */
export const richClipboard = {
  serializeFragment(content, options) {
    if (!content.firstChild.isBlock) return serializer.serializeFragment(content, options);
    const container = options.document.createElement('div');
    content.forEach((child) => appendBlock(container, child, false));
    const fragment = options.document.createDocumentFragment();
    fragment.append(...container.childNodes);
    return fragment;
  },
  parseSlice(dom, options) {
    const checked = checkRichHtml(dom);
    // Unsupported markup reaches here only as plain text; the editor's transaction check still applies.
    if (checked.ok) return new Slice(checked.doc.content, 0, 0);
    return DOMParser.fromSchema(richSchema).parseSlice(dom, options);
  },
};

// Compares documents without the bare flag, which the HTML does not always show.
const comparable = (doc) => JSON.stringify(doc.toJSON(), (key, value) => (key === 'bare' ? undefined : value));

export function acceptsDoc(doc, allowed) {
  const html = serializeRich(doc);
  const checked = checkRichHtml(html);
  return checked.ok && checked.key === html && checked.uses.every((use) => allowed.has(use))
    && comparable(checked.doc) === comparable(doc);
}

// Like a document editor: a mark counts as on only when the whole selection has it.
export function markActive(state, type) {
  const { $cursor, ranges } = state.selection;
  if ($cursor) return !!type.isInSet(state.storedMarks || $cursor.marks());
  const texts = [];
  ranges.forEach(({ $from, $to }) => state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
    // toggleMark ignores selected text that is only whitespace, so this must too.
    if (node.isText && /\S/.test(node.text.slice(Math.max(0, $from.pos - pos), $to.pos - pos))) texts.push(node);
  }));
  return texts.length > 0 && texts.every((node) => type.isInSet(node.marks));
}

export const toggleWholeMark = (type) => (state, dispatch) => (
  toggleMark(type, null, { removeWhenPresent: markActive(state, type) })(state, dispatch));

// Text typed right after a link (not inside it) does not continue its button styling.
export function typeAfterLink(view, from, to, text) {
  const { state } = view;
  const $pos = state.doc.resolve(from);
  const link = $pos.nodeBefore && marks.link.isInSet($pos.nodeBefore.marks);
  if (state.storedMarks || from !== to || !link || link.isInSet($pos.nodeAfter?.marks ?? [])) return false;
  const tr = state.tr.insertText(text, from, to);
  [marks.strong, marks.em].forEach((type) => tr.removeMark(from, from + text.length, type));
  view.dispatch(tr);
  return true;
}

// DA stores a line break without marks (<em>a</em><br><em>b</em>), so the editor never marks one.
export const unmarkedBreaks = new Plugin({
  appendTransaction(transactions, old, state) {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const { tr } = state;
    state.doc.descendants((node, pos) => {
      node.marks.forEach((mark) => node.type === richSchema.nodes.hard_break && tr.removeMark(pos, pos + 1, mark));
    });
    return tr.docChanged ? tr : null;
  },
});
