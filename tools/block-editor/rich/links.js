import { DECORATORS, buttonVariant, linkOf } from './annotations.js';

const covers = (range, { from, to }) => range.from <= from && to <= range.to;

function markExtent($pos, mark) {
  const runs = [];
  $pos.parent.forEach((child, offset) => {
    if (!mark.isInSet(child.marks)) return;
    const from = $pos.start() + offset;
    const last = runs.at(-1);
    if (last?.to === from) last.to += child.nodeSize;
    else runs.push({ from, to: from + child.nodeSize });
  });
  return runs.find((range) => covers(range, { from: $pos.pos, to: $pos.pos }));
}

/** The link at the caret or selection start: its mark, the marks it carries and its whole extent. */
export function linkAt(state) {
  const { $from } = state.selection;
  const node = [$from.nodeAfter, $from.nodeBefore].find((entry) => linkOf(entry?.marks));
  const link = node && linkOf(node.marks);
  return link ? { link, marks: node.marks, range: markExtent($from, link) } : null;
}

/** The button paragraph around the selection: its range, label, link and marks. */
export function buttonAt(state) {
  const { $from, $to } = state.selection;
  const block = $from.parent;
  const variant = buttonVariant(block);
  if (block !== $to.parent || !variant) return null;
  const { marks } = block.firstChild;
  return {
    from: $from.start(), to: $from.end(), label: block.textContent, link: linkOf(marks), marks, variant,
  };
}

const linkMark = (schema, href, title = null) => schema.marks.link.create({ href, title });

function linkScope(state) {
  const { selection } = state;
  const button = buttonAt(state);
  if (button) return { from: button.from, to: button.to, link: button.link, button: true };
  const current = linkAt(state);
  if (current && covers(current.range, selection)) return { ...current.range, link: current.link };
  return selection.empty ? null : { from: selection.from, to: selection.to, link: null };
}

/** Links the selection, or relinks the whole link or button around it, keeping its title. */
export function setLink(state, href) {
  const { selection, tr, schema } = state;
  const scope = linkScope(state);
  if (!scope) {
    return tr.insertText(href).addMark(selection.from, selection.from + href.length, linkMark(schema, href));
  }
  return tr.removeMark(scope.from, scope.to, schema.marks.link)
    .addMark(scope.from, scope.to, linkMark(schema, href, scope.link?.attrs.title ?? null));
}

/**
 * Removes the whole link or button link around the selection, or the links in it, keeping the text.
 * A button's decorators go with its link when the field does not allow them as plain formatting.
 */
export function removeLink(state, allows) {
  const scope = linkScope(state);
  if (!scope) return null;
  const { schema } = state;
  const tr = state.tr.removeMark(scope.from, scope.to, schema.marks.link);
  if (scope.button) {
    DECORATORS.filter((name) => !allows(name))
      .forEach((name) => tr.removeMark(scope.from, scope.to, schema.marks[name]));
  }
  return tr;
}

const variantMarks = (schema, variant) => variant.split(' ').map((name) => schema.marks[name].create());

/** Adds a button of the given variant (`strong`, `em` or `em strong`) after the current block. */
export function addButton(state, label, href, variant) {
  const { tr, schema, selection: { $from } } = state;
  const at = $from.depth ? $from.after($from.depth) : tr.doc.content.size;
  return tr.insert(at, schema.nodes.paragraph.create(null, schema.text(
    label,
    [...variantMarks(schema, variant), linkMark(schema, href)],
  )));
}

/** Changes a button's label, link and variant, keeping its title and any other marks. */
export function editButton(state, label, href, variant) {
  const button = buttonAt(state);
  if (!button) return null;
  const { schema } = state;
  const { from, to } = button;
  const replaced = [schema.marks.link, ...DECORATORS.map((name) => schema.marks[name])];
  const added = [...variantMarks(schema, variant), linkMark(schema, href, button.link.attrs.title)];
  if (label !== button.label) {
    const kept = button.marks.filter((mark) => !replaced.includes(mark.type));
    return state.tr.replaceWith(from, to, schema.text(label, added.reduce((set, mark) => mark.addToSet(set), kept)));
  }
  const { tr } = state;
  replaced.forEach((type) => tr.removeMark(from, to, type));
  added.forEach((mark) => tr.addMark(from, to, mark));
  return tr;
}
