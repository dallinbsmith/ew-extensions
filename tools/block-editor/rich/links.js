import {
  DECORATORS, buttonVariant, childrenOf, hasMark, isButtonRow, linkOf, runVariant,
} from './annotations.js';
import { safeHref } from '../rich-html.js';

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

function uniformVariant(doc, from, to, block) {
  const variants = new Set();
  doc.nodesBetween(from, to, (node) => {
    if (node.isText) variants.add(runVariant(block, node.marks));
  });
  return variants.size === 1 ? [...variants][0] : '';
}

/** The link at the caret or selection start: its mark, the marks it carries and its whole extent. */
export function linkAt(state) {
  const { $from } = state.selection;
  const node = [$from.nodeAfter, $from.nodeBefore].find((entry) => linkOf(entry?.marks));
  const link = node && linkOf(node.marks);
  if (!link) return null;
  const range = markExtent($from, link);
  return {
    link,
    marks: node.marks,
    range,
    variant: uniformVariant(state.doc, range.from, range.to, $from.parent),
  };
}

/** The button paragraph around the selection: its range, label, link and marks. */
export function buttonAt(state) {
  const { $from, $to } = state.selection;
  const block = $from.parent;
  const variant = buttonVariant(block);
  if (block !== $to.parent || $from.depth !== 1 || !variant) return null;
  const { marks } = block.firstChild;
  return {
    from: $from.start(), to: $from.end(), label: block.textContent, link: linkOf(marks), marks, variant,
  };
}

const linkMark = (schema, href, title = null) => schema.marks.link.create({ href, title });
const variantMarks = (schema, variant = '') => DECORATORS.filter((name) => variant.includes(name))
  .map((name) => schema.marks[name].create());
const undecorated = (node) => !DECORATORS.some((name) => hasMark(node.marks, name));
const wholeParagraph = ($from, { from, to }, plain) => from === $from.start() && to === $from.end()
  && childrenOf($from.parent).every(plain);

export function linkScope(state) {
  const { selection } = state;
  const { $from, $to } = selection;
  const block = $from.parent;
  const topParagraph = block === $to.parent && $from.depth === 1 && block.type.name === 'paragraph';
  const button = buttonAt(state);
  if (button) {
    return {
      from: button.from, to: button.to, link: button.link, button: true, variant: button.variant, canStyle: true,
    };
  }
  const current = linkAt(state);
  if (current && covers(current.range, selection)) {
    const inRow = topParagraph && !!current.variant && isButtonRow(block);
    const whole = topParagraph && wholeParagraph($from, current.range, (child) => child.isText && undecorated(child));
    return {
      ...current.range,
      link: current.link,
      variant: topParagraph ? current.variant : '',
      canStyle: whole || inRow,
      // A button inside a list item: its style controls stay closed, but removing its link still unstyles it.
      buttonRun: !topParagraph && !!current.variant,
      textLinkBlocked: inRow ? 'Use Remove link or Edit button to turn a row of buttons into text links.' : '',
    };
  }
  if (selection.empty) return null;
  const whole = topParagraph
    && wholeParagraph($from, selection, (child) => child.isText && undecorated(child) && !linkOf(child.marks));
  return {
    from: selection.from, to: selection.to, link: null, variant: '', canStyle: whole,
  };
}

/** Links the selection, or relinks the whole link or button around it, keeping its title. */
export function setLink(state, href, style) {
  if (!safeHref(href)) return null;
  const { selection, tr, schema } = state;
  const scope = linkScope(state);
  if (!scope) {
    const marks = [...(style ? variantMarks(schema, style) : []), linkMark(schema, href)];
    return marks.reduce(
      (next, mark) => next.addMark(selection.from, selection.from + href.length, mark),
      tr.insertText(href),
    );
  }
  tr.removeMark(scope.from, scope.to, schema.marks.link)
    .addMark(scope.from, scope.to, linkMark(schema, href, scope.link?.attrs.title ?? null));
  if (style !== undefined && scope.canStyle && !(style === '' && scope.textLinkBlocked)) {
    DECORATORS.forEach((name) => tr.removeMark(scope.from, scope.to, schema.marks[name]));
    variantMarks(schema, style).forEach((mark) => tr.addMark(scope.from, scope.to, mark));
  }
  return tr;
}

/**
 * Removes the whole link or button link around the selection, or the links in it, keeping the text.
 * A button's decorators go with its link when the field does not allow them as plain formatting.
 */
export function removeLink(state, allows) {
  const scope = linkScope(state);
  const { schema } = state;
  const tr = state.tr.removeMark(scope.from, scope.to, schema.marks.link);
  if (scope.button || scope.buttonRun) {
    DECORATORS.filter((name) => !allows(name))
      .forEach((name) => tr.removeMark(scope.from, scope.to, schema.marks[name]));
  }
  return tr;
}

/** Adds a button of the given variant (`''`, `strong`, `em` or `em strong`) after the current block. */
export function addButton(state, label, href, variant = '') {
  if (!label || !safeHref(href)) return null;
  const { tr, schema, selection: { $from } } = state;
  const at = $from.depth ? $from.after($from.depth) : tr.doc.content.size;
  return tr.insert(at, schema.nodes.paragraph.create(null, schema.text(
    label,
    [...variantMarks(schema, variant), linkMark(schema, href)],
  )));
}

/** Changes a button's label, link and variant, keeping its title and any other marks. */
export function editButton(state, label, href, variant = '') {
  if (!label || !safeHref(href)) return null;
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
