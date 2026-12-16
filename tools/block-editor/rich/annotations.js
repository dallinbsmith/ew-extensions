// What each piece of rich text uses, and the capability that use needs. A link carrying strong and/or em
// in a paragraph of only such links and spaces is a button: its link and decorators need its variant's
// capability, `buttons <variant>` (see rich-config.js). The editor's decorations, paste filter, provenance
// and legacy notice all read buttons through `runVariant`, so they agree with how sites render them.
export const DECORATORS = ['em', 'strong'];

export const linkOf = (marks) => marks?.find((mark) => mark.type.name === 'link') ?? null;
const linkIdentity = (mark) => JSON.stringify([mark.attrs.href, mark.attrs.title ?? null]);
export const sameLink = (a, b) => !!a && !!b && linkIdentity(a) === linkIdentity(b);
export const hasMark = (marks, name) => marks.some((mark) => mark.type.name === name);
export const childrenOf = (node) => Array.from({ length: node.childCount }, (_, index) => node.child(index));

export function nodesWithin(doc, from = 0, to = doc.content.size) {
  const nodes = [];
  doc.nodesBetween(from, to, (node, pos) => { nodes.push({ node, pos }); });
  return nodes;
}

const isButtonRun = (run) => !!linkOf(run.marks) && DECORATORS.some((name) => hasMark(run.marks, name));
const isSpace = (run) => run.isText && !run.marks.length && !run.text.trim();
const variantOf = (marks) => DECORATORS.filter((name) => hasMark(marks, name)).join(' ');

const rows = new WeakMap();

/** Whether sites render each emphasised link in this block as a button: it holds only such links and spaces. */
export function isButtonRow(block) {
  if (block.type.name !== 'paragraph') return false;
  if (rows.has(block)) return rows.get(block);
  const runs = childrenOf(block);
  const row = runs.some(isButtonRun) && runs.every((run) => isButtonRun(run) || isSpace(run));
  rows.set(block, row);
  return row;
}

/** The variant (`em`, `strong` or `em strong`) of text with these marks if it is a button in this block, or ''. */
export const runVariant = (block, marks) => (isButtonRun({ marks }) && isButtonRow(block) ? variantOf(marks) : '');

/** The variant of a paragraph that is one button, or '' (a row of several buttons is not one). */
export function buttonVariant(block) {
  if (!isButtonRow(block)) return '';
  const children = childrenOf(block);
  const link = linkOf(children[0].marks);
  if (!children.every((child) => sameLink(linkOf(child.marks), link))) return '';
  return DECORATORS.filter((name) => children.every((child) => hasMark(child.marks, name))).join(' ');
}

/** The uses of a text run with these marks, given its button variant ('' when it is not a button). */
export function markUses(marks, variant = '') {
  const link = linkOf(marks);
  const button = !!variant && !!link;
  const uses = button ? [{ capability: `buttons ${variant}`, id: `buttons ${variant} ${linkIdentity(link)}` }] : [];
  marks.forEach((mark) => {
    const { name } = mark.type;
    if (button && (name === 'link' || DECORATORS.includes(name))) return;
    uses.push({ capability: name, id: name === 'link' ? `link ${linkIdentity(mark)}` : name });
  });
  return uses;
}

/** The use of a non-text node, or null for plain structure (doc, body paragraphs, breaks). */
export function nodeUse(node) {
  const { name } = node.type;
  switch (name) {
    case 'heading': return { capability: `h${node.attrs.level}`, id: `h${node.attrs.level}` };
    case 'paragraph': return node.attrs.style ? { capability: node.attrs.style, id: node.attrs.style } : null;
    case 'bullet_list':
    case 'ordered_list':
    case 'list_item': return { capability: 'lists', id: name };
    case 'doc':
    case 'hard_break': return null;
    default: return { capability: name, id: `${name} ${JSON.stringify(node.attrs)}` };
  }
}

/** The uses of the character or leaf at `pos`, read in its own block. */
export function usesAt(doc, pos) {
  const node = doc.nodeAt(pos);
  if (!node) return [];
  if (node.isText) return markUses(node.marks, runVariant(doc.resolve(pos).parent, node.marks));
  const use = nodeUse(node);
  return use ? [use] : [];
}

/** The uses of the blocks around pos (heading, custom style, list) that text there belongs to. */
export function structureAt(doc, pos) {
  const $pos = doc.resolve(pos);
  return Array.from({ length: $pos.depth }, (_, index) => nodeUse($pos.node(index + 1))).filter(Boolean);
}

/** The uses of the character or leaf at pos together with the structure it sits in. */
export const contentUsesAt = (doc, pos) => [...usesAt(doc, pos), ...structureAt(doc, pos)];

const deniedIds = (list, policy) => list.filter((use) => !policy.allowed.has(use.capability)).map((use) => use.id);

/** Ids of the structure around pos that the policy does not grant, which new text there would extend. */
export const deniedAround = (doc, pos, policy) => deniedIds(structureAt(doc, pos), policy);

/** Ids of the uses at pos that the policy does not grant. */
export const deniedAt = (doc, pos, policy) => deniedIds(usesAt(doc, pos), policy);

/** Ids of the uses of inline content at pos, with its structure, that the policy does not grant. */
export const deniedContentAt = (doc, pos, policy) => deniedIds(contentUsesAt(doc, pos), policy);
