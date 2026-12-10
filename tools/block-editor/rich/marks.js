import {
  DECORATORS, childrenOf, deniedAround, deniedAt, hasMark, isButtonRow, linkOf, nodesWithin, runVariant, sameLink,
} from './annotations.js';
import { buttonAt } from './links.js';

const isText = (node) => !!node?.isText;

const eligible = (doc, from, to) => nodesWithin(doc, from, to)
  .filter(({ node }) => node.isText)
  .map(({ node, pos }) => ({ node, from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize) }))
  .filter((range) => doc.textBetween(range.from, range.to).trim());

// Inside a button, typed text with the button link takes the button's capability for link and decorators.
const allowedMarks = (marks, block, { policy }) => {
  const button = !!runVariant(block, marks);
  const capability = (mark) => (button && (mark.type.name === 'link' || DECORATORS.includes(mark.type.name))
    ? 'buttons' : mark.type.name);
  return marks.filter((mark) => policy.allowed.has(capability(mark)));
};

// A range takes the marks of its first character.
function rangeMarks(state) {
  const first = state.doc.nodeAt(state.selection.$from.pos);
  return isText(first) ? first.marks : state.selection.$from.marks();
}

// At the start of text, typing takes the following text's inclusive marks, but never its link.
function leadingMarks(after) {
  const marks = isText(after) ? after.marks : [];
  return linkOf(marks) ? [] : marks.filter((mark) => mark.type.spec.inclusive !== false);
}

// At the end of a link, typing leaves it, keeping only marks that also run before the link or after the caret.
function marksLeavingLink($from, before, link) {
  const earlier = childrenOf($from.parent).slice(0, $from.index());
  const prior = earlier.findLast((node) => !sameLink(linkOf(node.marks), link));
  const continues = (mark) => [prior, $from.nodeAfter]
    .some((node) => isText(node) && hasMark(node.marks, mark.type.name));
  return before.marks.filter((mark) => mark !== link && continues(mark));
}

function caretMarks({ $from, $to }) {
  const before = $from.nodeBefore;
  if (!isText(before)) return leadingMarks($to.nodeAfter);
  const link = linkOf(before.marks);
  if (!link || sameLink(link, linkOf($to.nodeAfter?.marks))) return before.marks;
  return isButtonRow($from.parent) ? [] : marksLeavingLink($from, before, link);
}

/** The marks the next typed character gets: stored marks first, otherwise the link and button edge rules. */
export function cursorMarks(state, ctx) {
  const { selection } = state;
  const marks = state.storedMarks ?? (selection.empty ? caretMarks(selection) : rangeMarks(state));
  return allowedMarks(marks, selection.$from.parent, ctx);
}

/** True when the policy lets this decorator be added at the selection, not only removed. */
function canAddMark(state, type, ctx) {
  return ctx.policy.allowed.has(buttonAt(state) ? 'buttons' : type.name);
}

const onOff = (on) => (on ? 'on' : 'off');

// A button or caret has one set of marks; a range has none, since each of its text runs can differ.
function pointMarks(state, ctx) {
  const button = buttonAt(state);
  if (button) return state.doc.nodeAt(button.from).marks;
  return state.selection.empty ? cursorMarks(state, ctx) : null;
}

/**
 * 'on', 'off', 'mixed' or 'unavailable' for a decorator at the selection. Selected text that already has
 * a decorator the field does not offer reports 'on' or 'mixed' so it can be removed, never added.
 */
export function markState(state, type, ctx) {
  const grant = canAddMark(state, type, ctx);
  const marks = pointMarks(state, ctx);
  if (marks) return grant ? onOff(hasMark(marks, type.name)) : 'unavailable';
  const ranges = eligible(state.doc, state.selection.from, state.selection.to);
  const marked = ranges.filter(({ node }) => hasMark(node.marks, type.name)).length;
  if (!marked) return grant ? 'off' : 'unavailable';
  return marked === ranges.length ? 'on' : 'mixed';
}

const decorateButton = (tr, { from, to }, type, on) => (on
  ? tr.removeMark(from, to, type) : tr.addMark(from, to, type.create()));

function decorateCaret(state, type, on, ctx) {
  const marks = cursorMarks(state, ctx);
  return state.tr.setStoredMarks(on ? type.removeFromSet(marks) : type.create().addToSet(marks));
}

function decorateRange(state, type, on, ctx) {
  const { tr, selection: { from, to } } = state;
  const ranges = eligible(state.doc, from, to);
  if (!ranges.length) return null;
  if (on || !canAddMark(state, type, ctx)) return tr.removeMark(from, to, type);
  ranges.forEach((range) => tr.addMark(range.from, range.to, type.create()));
  return tr;
}

function decorate(state, type, on, ctx) {
  const button = buttonAt(state);
  if (button) return decorateButton(state.tr, button, type, on);
  return state.selection.empty ? decorateCaret(state, type, on, ctx) : decorateRange(state, type, on, ctx);
}

/** Toggles a decorator over the eligible selection, the whole button, or the stored marks at a caret. */
export function toggleDecorator(type, ctx) {
  return (state, dispatch) => {
    const current = markState(state, type, ctx);
    const tr = current !== 'unavailable' && decorate(state, type, current === 'on', ctx);
    if (!tr) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

const shares = (a, b) => a.some((id) => b.includes(id));
const deniedBefore = (doc, pos, policy) => (isText(doc.resolve(pos).nodeBefore) ? deniedAt(doc, pos - 1, policy) : []);
const deniedTextAt = (doc, pos, block, policy) => (isText(doc.nodeAt(pos)) && doc.resolve(pos).parent === block
  ? deniedAt(doc, pos, policy) : []);

/** True when typing at [from, to] would extend content the policy does not grant. */
export function insideDenied(state, from, to, { policy }) {
  const { doc } = state;
  // Typed text lands in the block at `from`; a heading or style the field does not offer is not extended.
  if (deniedAround(doc, from, policy).length) return true;
  const block = doc.resolve(from).parent;
  const left = deniedBefore(doc, from, policy);
  const right = deniedTextAt(doc, to, block, policy);
  if (from === to) return shares(left, right);
  return shares(left, deniedTextAt(doc, from, block, policy)) || shares(right, deniedAt(doc, to - 1, policy));
}

function buttonEdge($pos) {
  if (!isButtonRow($pos.parent)) return null;
  if ($pos.pos === $pos.start()) return $pos.before();
  return $pos.pos === $pos.end() ? $pos.after() : null;
}

// Unlinked text at a button's start or end goes in its own paragraph so the button stays whole.
function typeBesideButton(state, edge, text, marks) {
  const tr = state.tr.insert(edge, state.schema.nodes.paragraph.create(null, state.schema.text(text, marks)));
  return tr.setSelection(state.selection.constructor.near(tr.doc.resolve(edge + 1 + text.length)));
}

function typeText(state, from, to, text, marks) {
  const tr = state.tr.replaceWith(from, to, state.schema.text(text));
  // Where the text landed: replacing a whole-document selection wraps it in a new paragraph.
  const end = tr.mapping.map(to);
  const start = end - text.length;
  tr.removeMark(start, end);
  marks.forEach((mark) => tr.addMark(start, end, mark));
  // A replaced range would otherwise map onto the typed text and keep it selected.
  return tr.setSelection(state.selection.constructor.near(tr.doc.resolve(end)));
}

/** A ProseMirror handleTextInput prop that types with cursorMarks and refuses to extend denied content. */
export function handleRichTextInput(ctx) {
  return (view, from, to, text) => {
    const { state } = view;
    if (insideDenied(state, from, to, ctx)) {
      ctx.notice();
      return true;
    }
    const marks = cursorMarks(state, ctx);
    const edge = from === to && !linkOf(marks) ? buttonEdge(state.doc.resolve(from)) : null;
    const tr = edge === null ? typeText(state, from, to, text, marks) : typeBesideButton(state, edge, text, marks);
    view.dispatch(tr.scrollIntoView());
    return true;
  };
}
