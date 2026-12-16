import {
  DECORATORS, childrenOf, contentUsesAt, deniedAt, deniedContentAt, markUses, nodeUse, nodesWithin, runVariant, usesAt,
} from './annotations.js';
import { loadDaDeps } from './da-deps.js';

const { wrapper: { Fragment, Plugin } } = await loadDaDeps();

export const uses = (doc) => nodesWithin(doc).flatMap(({ pos }) => usesAt(doc, pos));

// Content with a use the policy does not grant must map back to old content with that same use:
// legacy content can be kept, trimmed or removed, never extended, copied or forged.
// A run maps back intact to old content that already had every denied use.
function existed({ invert, oldDoc }, from, to, denied) {
  const start = invert.mapResult(from, 1);
  const end = invert.mapResult(to, -1);
  if (start.deleted || end.deleted || end.pos - start.pos !== to - from) return false;
  const old = new Set(contentUsesAt(oldDoc, start.pos).map((use) => use.id));
  return denied.every((id) => old.has(id));
}

// Each old structural node grants at most one new node, so a split or copy cannot multiply it.
function blockExisted({ invert, oldDoc, claimed }, pos, denied) {
  const start = invert.mapResult(pos + 1, 1);
  if (start.deleted) return false;
  const $old = oldDoc.resolve(start.pos);
  const use = nodeUse($old.parent);
  const origin = $old.depth ? $old.before() : -1;
  if (!use || claimed.has(origin) || !denied.every((id) => id === use.id)) return false;
  claimed.add(origin);
  return true;
}

function keeps(origin, node, pos, denied) {
  if (!denied.length) return true;
  if (node.isText) {
    return Array.from({ length: node.nodeSize }, (_, offset) => pos + offset)
      .every((at) => existed(origin, at, at + 1, denied));
  }
  return node.isLeaf ? existed(origin, pos, pos + node.nodeSize, denied) : blockExisted(origin, pos, denied);
}

function provenance(tr, oldDoc, policy) {
  const origin = { invert: tr.mapping.invert(), oldDoc, claimed: new Set() };
  // Inline content carries the denied structure it sits in, so new text cannot extend a legacy heading or style.
  const denied = (node, pos) => (node.isInline ? deniedContentAt : deniedAt)(tr.doc, pos, policy);
  return nodesWithin(tr.doc).every(({ node, pos }) => keeps(origin, node, pos, denied(node, pos)));
}

/** Rejects any transaction that adds a use the policy does not grant. Metadata never grants anything. */
export function policyPlugin(policy) {
  return new Plugin({
    filterTransaction(tr, oldState) {
      if (tr.docChanged) return provenance(tr, oldState.doc, policy);
      const stored = tr.storedMarksSet ? tr.storedMarks ?? [] : [];
      return markUses(stored).every((use) => policy.allowed.has(use.capability));
    },
  });
}

const withMarks = (node, keep) => node.mark(node.marks.filter(keep));

// Pasted text only carries links and decorators. In a button those need `buttons`, though a link can stay a link.
const markAllowed = (allowed, button) => (mark) => (button
  ? allowed.has('buttons') || (mark.type.name === 'link' && allowed.has('link'))
  : allowed.has(mark.type.name));

const plain = (mark) => !DECORATORS.includes(mark.type.name);

// A button of a variant the policy does not grant loses its decorators, leaving a link; any other run
// keeps the marks it may have where it stands.
function allowedRun(block, run, allowed) {
  const variant = runVariant(block, run.marks);
  if (variant && !allowed.has(`buttons ${variant}`)) return withMarks(run, plain);
  return withMarks(run, markAllowed(allowed, !!variant));
}

// Removing marks can turn a button row back into prose, whose marks need their own capabilities, so the
// block is filtered again until nothing changes. Each pass that changes it removes a mark, so it ends.
function settle(block, allowed) {
  const next = block.copy(Fragment.fromArray(childrenOf(block).map((run) => allowedRun(block, run, allowed))));
  return next.eq(block) ? block : settle(next, allowed);
}

// A text block the policy allows: a disallowed heading or style becomes a paragraph, read from its final content.
function textblock(node, allowed, schema) {
  if (node.type === schema.nodes.heading && allowed.has(`h${node.attrs.level}`)) return settle(node, allowed);
  const style = allowed.has(node.attrs.style) ? node.attrs.style : null;
  return settle(schema.nodes.paragraph.create({ style }, node.content), allowed);
}

// Lists stay when allowed; otherwise their items flatten into paragraphs.
function blocks(node, allowed, schema) {
  if (node.isTextblock) return [textblock(node, allowed, schema)];
  const children = childrenOf(node).flatMap((child) => blocks(child, allowed, schema));
  return nodeUse(node)?.capability === 'lists' && allowed.has('lists') ? [node.copy(Fragment.fromArray(children))] : children;
}

/** Pasted or dropped blocks reduced to what the field's policy allows. */
export const filterContent = (content, { policy, schema }) => Fragment.fromArray(
  childrenOf(content).flatMap((node) => blocks(node, policy.allowed, schema)),
);
