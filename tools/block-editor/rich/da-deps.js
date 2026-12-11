const FUNCTIONS = [
  'Schema', 'Fragment', 'Slice', 'DOMParser', 'DOMSerializer', 'EditorState', 'EditorView', 'TextSelection',
  'Plugin', 'Decoration', 'DecorationSet', 'keymap', 'splitListItem', 'liftListItem', 'sinkListItem', 'wrapInList', 'setBlockType',
  'prosemirrorToYXmlFragment', 'yDocToProsemirror',
];
const NODES = ['paragraph', 'heading', 'hard_break', 'bullet_list', 'ordered_list', 'list_item'];
const MARKS = ['strong', 'em', 'link'];

// da.live serves these bundles unversioned, so a change there must leave rich text read-only, not broken.
export function checkDaDeps({ wrapper, parser }) {
  const schema = typeof parser?.getSchema === 'function' ? parser.getSchema() : null;
  if (!schema || FUNCTIONS.some((name) => typeof wrapper?.[name] !== 'function')
    || typeof wrapper.baseKeymap !== 'object' || typeof wrapper.Y?.Doc !== 'function'
    || ['aem2doc', 'doc2aem'].some((name) => typeof parser[name] !== 'function')
    || NODES.some((name) => !schema.nodes[name]) || MARKS.some((name) => !schema.marks[name])) {
    throw new Error('DA\'s editor modules changed.');
  }
  return { wrapper, parser };
}

let deps;
export const loadDaDeps = () => {
  deps ??= Promise.all([
    import('https://da.live/deps/da-y-wrapper/dist/index.js'),
    import('https://da.live/deps/da-parser/dist/index.js'),
  ]).then(([wrapper, parser]) => checkDaDeps({ wrapper, parser }));
  return deps;
};
