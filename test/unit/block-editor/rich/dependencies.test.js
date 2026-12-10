import { expect } from '@esm-bundle/chai';
import * as wrapper from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import * as parser from 'https://da.live/deps/da-parser/dist/index.js';
import { checkDaDeps, loadDaDeps } from '../../../../tools/block-editor/rich/da-deps.js';

const copy = (namespace, changes = {}) => ({ ...namespace, ...changes });
const without = (namespace, name) => Object.fromEntries(Object.entries(namespace).filter(([key]) => key !== name));
const check = (bundles) => () => checkDaDeps({ wrapper, parser, ...bundles });

describe('rich dependencies: contract check', () => {
  it('accepts the live DA bundles', () => {
    expect(checkDaDeps({ wrapper, parser })).to.deep.equal({ wrapper, parser });
  });

  it('refuses a bundle missing a needed export or with one of the wrong type', () => {
    expect(check({ wrapper: without(wrapper, 'EditorView') })).to.throw();
    expect(check({ parser: copy(parser, { doc2aem: 'nope' }) })).to.throw();
  });

  it('refuses a schema missing a mark the toolbar uses', () => {
    const real = parser.getSchema();
    const schema = new wrapper.Schema({ ...real.spec, marks: real.spec.marks.remove('em') });
    expect(check({ parser: copy(parser, { getSchema: () => schema }) })).to.throw();
  });
});

describe('rich dependencies: loading', () => {
  it('forgets a failed load, so the next call tries again', async () => {
    const failed = await loadDaDeps(() => Promise.reject(new Error('offline'))).catch((error) => error.message);
    expect(failed).to.equal('offline');
    expect(await loadDaDeps(() => Promise.resolve([wrapper, parser]))).to.deep.equal({ wrapper, parser });
  });
});
