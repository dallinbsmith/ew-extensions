import { expect } from '@esm-bundle/chai';
import * as wrapper from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import * as parser from 'https://da.live/deps/da-parser/dist/index.js';
import { checkDaDeps } from '../../../../tools/block-editor/rich/da-deps.js';

const WRAPPER_NEEDS = ['Schema', 'Fragment', 'Slice', 'DOMParser', 'DOMSerializer', 'EditorState', 'EditorView',
  'TextSelection', 'Plugin', 'Decoration', 'DecorationSet', 'keymap', 'baseKeymap', 'splitListItem', 'liftListItem', 'sinkListItem', 'wrapInList',
  'Y', 'prosemirrorToYXmlFragment', 'yDocToProsemirror'];
const PARSER_NEEDS = ['getSchema', 'aem2doc', 'doc2aem'];

const copy = (namespace, changes = {}) => ({ ...namespace, ...changes });
const without = (namespace, name) => Object.fromEntries(Object.entries(namespace).filter(([key]) => key !== name));
const check = (bundles) => () => checkDaDeps({ wrapper, parser, ...bundles });

describe('rich dependencies: contract check', () => {
  it('accepts the live DA bundles', () => {
    expect(checkDaDeps({ wrapper, parser })).to.deep.equal({ wrapper, parser });
  });

  [['wrapper', wrapper, WRAPPER_NEEDS], ['parser', parser, PARSER_NEEDS]].forEach(([bundle, namespace, needs]) => {
    it(`refuses a ${bundle} missing any needed export or with the wrong type`, () => {
      needs.forEach((name) => {
        expect(check({ [bundle]: without(namespace, name) }), name).to.throw();
        expect(check({ [bundle]: copy(namespace, { [name]: 'nope' }) }), name).to.throw();
      });
    });
  });

  it('refuses a schema missing a mark the toolbar uses', () => {
    const real = parser.getSchema();
    const schema = new wrapper.Schema({ ...real.spec, marks: real.spec.marks.remove('em') });
    expect(check({ parser: copy(parser, { getSchema: () => schema }) })).to.throw();
  });
});
