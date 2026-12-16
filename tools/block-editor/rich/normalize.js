import { inertFragment } from '../rich-html.js';
import { childrenOf } from './annotations.js';

// A custom style is stored as its pattern around the text, e.g. `[[eyebrow|Text]]`; the editor keeps
// it as the paragraph's `style` attribute.
// The size check rejects text where an overlapping prefix and suffix (`**` and `**`) share characters.
const isStyled = ({ firstChild, lastChild, content }, { prefix, suffix }) => firstChild?.isText && lastChild.isText
  && !firstChild.marks.length && !lastChild.marks.length && content.size >= prefix.length + suffix.length
  && firstChild.text.startsWith(prefix) && lastChild.text.endsWith(suffix);

function wrapStyle(node, content, { prefix, suffix }, { schema, deps: { wrapper: { Fragment } } }) {
  const wrapped = Fragment.from(schema.text(prefix)).append(content).append(Fragment.from(schema.text(suffix)));
  return node.type.create({ ...node.attrs, style: null }, wrapped, node.marks);
}

const unwrapStyle = (node, content, { name, prefix, suffix }) => node.type.create(
  { ...node.attrs, style: name },
  content.cut(prefix.length, content.size - suffix.length),
  node.marks,
);

const styleOf = (node, { styles }, storage) => {
  if (storage) return styles.find((style) => style.name === node.attrs.style);
  return node.attrs.style ? undefined : styles.find((style) => isStyled(node, style));
};

function mapBlock(node, content, context, storage) {
  const style = node.type === context.schema.nodes.paragraph && styleOf(node, context, storage);
  if (!style) return node.type.create(node.attrs, content, node.marks);
  return storage ? wrapStyle(node, content, style, context) : unwrapStyle(node, content, style);
}

function mapDocument(node, context, storage = false) {
  if (node.isText) return node;
  if (node.type.name === 'hard_break') return node.mark([]);
  const children = childrenOf(node).map((child) => mapDocument(child, context, storage));
  return mapBlock(node, context.deps.wrapper.Fragment.fromArray(children), context, storage);
}

export function storageFragment(doc, context) {
  const storage = mapDocument(doc, context, true);
  return context.deps.wrapper.DOMSerializer.fromSchema(context.schema).serializeFragment(storage.content);
}

/** Copies blocks in storage form, so a custom style travels as its marker and pastes back as that style. */
export function storageClipboard(context) {
  const serializer = context.deps.wrapper.DOMSerializer.fromSchema(context.schema);
  return {
    serializeFragment(content, options, target) {
      if (!content.firstChild?.isBlock) return serializer.serializeFragment(content, options, target);
      const doc = mapDocument(context.schema.topNodeType.create(null, content), context, true);
      return serializer.serializeFragment(doc.content, options, target);
    },
  };
}

export function parseStorage(root, context) {
  return mapDocument(context.deps.wrapper.DOMParser.fromSchema(context.schema)
    .parse(root, { preserveWhitespace: true }), context);
}

export function storeHtml(fragment, { deps }) {
  const { wrapper, parser } = deps;
  const cell = document.createElement('template');
  cell.content.append(fragment);
  const ydoc = new wrapper.Y.Doc();
  try {
    parser.aem2doc(`<body><header></header><main><div><div class="rich-codec"><div><div>${cell.innerHTML}</div></div></div></div></main><footer></footer></body>`, ydoc);
    const stored = inertFragment(parser.doc2aem(ydoc));
    const target = stored.querySelector('.rich-codec > div > div');
    if (!target) throw new Error('Rich text storage conversion failed.');
    return target.innerHTML;
  } finally { ydoc.destroy(); }
}

function viaYjs(doc, { deps: { wrapper }, schema }) {
  const ydoc = new wrapper.Y.Doc();
  try {
    wrapper.prosemirrorToYXmlFragment(doc, ydoc.getXmlFragment('prosemirror'));
    return wrapper.yDocToProsemirror(schema, ydoc);
  } finally { ydoc.destroy(); }
}

export function normalize(doc, context) {
  const parsed = parseStorage(storageFragment(mapDocument(doc, context), context), context);
  return parseStorage(inertFragment(storeHtml(storageFragment(viaYjs(parsed, context), context), context)), context);
}
