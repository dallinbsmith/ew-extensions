import { EditorState, TextSelection } from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import { loadDaDeps } from '../../../../../tools/block-editor/rich/da-deps.js';
import { createRichCodec } from '../../../../../tools/block-editor/rich/codec.js';
import { richCapabilities, richConfig } from '../../../../../tools/block-editor/rich-config.js';

// A site with one custom style, as Frame.io configures its eyebrow.
export const SITE = richConfig([{
  kind: 'style', name: 'eyebrow', label: 'Eyebrow', value: '[[eyebrow|{text}]]',
}]);
export const deps = await loadDaDeps();
export const codec = createRichCodec(deps, SITE.styles);
export const doc = (html) => codec.inspectCell(html).doc;
export const schema = doc('<p>x</p>').type.schema;
export const context = (settings = {}) => ({
  ...codec.context, policy: richCapabilities(settings, SITE), notice: () => {},
});

// Positions around the first occurrence of `needle`; `\n` matches a hard break, `\u0000` a block boundary.
export const find = (node, needle) => {
  const chars = [];
  node.descendants((child, pos) => {
    if (child.isTextblock && chars.length) chars.push(['\u0000', -1]);
    if (child.isText) [...child.text].forEach((char, index) => chars.push([char, pos + index]));
    else if (child.type.name === 'hard_break') chars.push(['\n', pos]);
  });
  const index = chars.map(([char]) => char).join('').indexOf(needle);
  if (index < 0 || !needle) throw new Error(`Fixture text not found: ${needle}`);
  return { from: chars[index][1], to: chars[index + needle.length - 1][1] + 1 };
};
export const before = (node, needle) => find(node, needle).from;
export const after = (node, needle) => find(node, needle).to;

export const withSelection = (current, anchor, head = anchor) => current.apply(
  current.tr.setSelection(TextSelection.create(current.doc, anchor, head)),
);
export const state = (html, { select, at, plugins = [] } = {}) => {
  const base = EditorState.create({ doc: doc(html), plugins });
  const { from, to } = select ? find(base.doc, select) : { from: at ?? 1, to: at ?? 1 };
  return withSelection(base, from, to);
};

export const admit = (current, tr) => current.applyTransaction(tr).state;
// Runs a command and returns the admitted state (plugins may filter the transaction).
export const run = (current, command) => {
  let next = current;
  const handled = command(current, (tr) => { next = admit(current, tr); });
  return { handled, state: next };
};

export const marksAt = (node, needle) => node.nodeAt(find(node, needle).from).marks.map((mark) => mark.type.name).sort();
export const markOn = (node, needle, name) => {
  const { from, to } = find(node, needle);
  return node.rangeHasMark(from, to, schema.marks[name]);
};

// ProseMirror-style text input: the handler may take it, otherwise the default insertion runs.
export const type = (current, handler, text, { from, to } = current.selection) => {
  const view = { state: current, dispatch: (tr) => { view.state = admit(view.state, tr); } };
  if (!handler(view, from, to, text)) view.dispatch(view.state.tr.insertText(text, from, to));
  return view.state;
};

export const useNames = (uses) => [...new Set(uses.map((use) => use?.capability ?? use?.name ?? use))].sort();
