import { isButtonRow, nodesWithin, runVariant } from './annotations.js';

export function createRichSchema({ wrapper, parser }) {
  const base = parser.getSchema();
  const paragraph = base.spec.nodes.get('paragraph');
  return new wrapper.Schema({
    nodes: base.spec.nodes.update('paragraph', {
      ...paragraph,
      attrs: { ...paragraph.attrs, style: { default: null } },
    }),
    marks: base.spec.marks,
  });
}

function blockHooks(node, pos, { Decoration }) {
  const to = pos + node.nodeSize;
  return [
    node.attrs.style && Decoration.node(pos, to, { 'data-style': node.attrs.style }),
    isButtonRow(node) && Decoration.node(pos, to, { 'data-buttons': '' }),
  ].filter(Boolean);
}

function buttonHooks(doc, node, pos, names, { Decoration }) {
  const variant = runVariant(doc.resolve(pos).parent, node.marks);
  if (!variant) return [];
  return [Decoration.inline(pos, pos + node.nodeSize, { 'data-button': names.get(variant) ?? '' })];
}

/**
 * View props for the editing surface. A site's preview stylesheet can target `data-style` (a custom style's
 * name) on a paragraph, `data-buttons` on a button row and `data-button` (the variant's name, or empty for a
 * variant the site does not list) on each button's text.
 */
export function editorViewProps({ wrapper, buttons }) {
  const names = new Map(buttons.map((button) => [button.marks, button.name]));
  const sets = new WeakMap();
  const hooks = (doc) => nodesWithin(doc).flatMap(({ node, pos }) => (node.isText
    ? buttonHooks(doc, node, pos, names, wrapper) : blockHooks(node, pos, wrapper)));
  const decorations = (doc) => {
    if (!sets.has(doc)) sets.set(doc, wrapper.DecorationSet.create(doc, hooks(doc)));
    return sets.get(doc);
  };
  return {
    markViews: {
      link: () => {
        const dom = document.createElement('span');
        dom.className = 'rich-link';
        return { dom, contentDOM: dom };
      },
    },
    decorations: ({ doc }) => decorations(doc),
  };
}
