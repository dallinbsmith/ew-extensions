import { expect } from '@esm-bundle/chai';
import { resolveFieldSchema } from '../../../tools/block-editor/schema.js';

const settings = (overrides = {}) => ({
  label: 'Title', type: '', help: '', placeholder: '', default: '', options: '', ...overrides,
});
const help = (rows, name = 'Hero', variant = '') => resolveFieldSchema(rows, name, variant).get('title')?.help;

describe('block editor field settings', () => {
  it('reads trimmed, case-insensitive headers and cells into settings keyed by label', () => {
    const schema = resolveFieldSchema([null, 'Hero,Title', ['Hero'], {
      ' Block ': ' Hero ', FIELD: '  Call   TO action ', 'Type ': ' TextArea ', Help: ' Help ', help: 'Ignored',
      PlaceHolder: 0, DEFAULT: { text: 'object cells are empty' },
    }], 'Hero', '');
    expect([...schema]).to.deep.equal([['call to action', settings({
      label: 'Call   TO action', type: 'textarea', help: 'Help', placeholder: '0',
    })]]);
  });

  it('matches block names like block matching and skips rows that do not apply', () => {
    const rows = [{ block: ' Hero-Banner , cards ', field: 'Title', help: 'Listed' }];
    ['hero banner', 'Hero_Banner', 'Cards'].forEach((name) => expect(help(rows, name), name).to.equal('Listed'));
    expect(help(rows, 'hero')).to.equal(undefined);
    expect(help([{ block: ' ALL ', field: 'Title', help: 'Everywhere' }], 'Columns')).to.equal('Everywhere');
    expect(resolveFieldSchema([
      { blocks: 'Hero', field: 'Title' }, { block: ' , ', field: 'Title' }, { block: 'Hero', field: ' ' },
    ], 'Hero', '').size).to.equal(0);
    expect(resolveFieldSchema([{ block: 'all', field: 'Title' }], ' - ', '').size).to.equal(0);
  });

  it('keeps only supported types and never lets an unsupported type reset a valid one', () => {
    expect(resolveFieldSchema([
      { block: 'all', field: 'Title', type: 'textarea' },
      { block: 'Hero', field: 'Title', type: 'boolean', help: 'Still applies' },
    ], 'Hero', '').get('title')).to.deep.equal(settings({ type: 'textarea', help: 'Still applies' }));
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Title', type: 'number' }], 'Hero', '').get('title').type)
      .to.equal('');
  });

  it('applies a variant row only when all of its tokens are present', () => {
    const rows = [{ block: 'Hero', variant: 'Dark, Text-Start, dark', field: 'Title', help: 'Variant' }];
    expect(help(rows, 'Hero', 'text_start, wide, DARK')).to.equal('Variant');
    expect(help(rows, 'Hero', 'dark')).to.equal(undefined);
    expect(help([{ block: 'Hero', variant: ' , ', field: 'Title', help: 'No tokens' }])).to.equal(undefined);
    expect(help([{ block: 'Hero', variant: '  ', field: 'Title', help: 'Base' }], 'Hero', 'dark')).to.equal('Base');
  });

  it('ranks rows by scope and variant specificity, then sheet order', () => {
    const cases = [
      [[{ block: 'Hero', help: 'Named' }, { block: 'all', help: 'All' }], '', 'Named'],
      [[{ block: 'all', variant: 'dark', help: 'All dark' }, { block: 'Hero', help: 'Named' }], 'dark', 'All dark'],
      [[{ block: 'Hero', variant: 'dark', help: 'Named dark' }, { block: 'all', variant: 'dark', help: 'All dark' }],
        'dark', 'Named dark'],
      [[{ block: 'all', variant: 'dark, large', help: 'Two' }, { block: 'Hero', variant: 'dark', help: 'One' }],
        'dark, large', 'Two'],
      [[{ block: 'Hero', help: 'First' }, { block: 'hero', help: 'Second' }], '', 'Second'],
      [[{ block: 'Hero', help: 'Named' }, { block: 'all, Hero', help: 'Both' }], '', 'Both'],
    ];
    cases.forEach(([rows, variant, expected]) => {
      expect(help(rows.map((row) => ({ ...row, field: 'Title' })), 'Hero', variant), expected).to.equal(expected);
    });
  });

  it('overrides column by column so blank later cells inherit earlier values', () => {
    const schema = resolveFieldSchema([
      { block: 'Hero', variant: 'dark', field: 'Title', default: 'Dark', placeholder: ' ' },
      { block: 'all', field: 'Title', type: 'textarea', help: 'All', placeholder: 'All', default: 'All' },
      { block: 'Hero', field: 'TITLE', help: 'Named', default: '' },
    ], 'Hero', 'dark');
    expect(schema.get('title')).to.deep.equal(settings({
      type: 'textarea', help: 'Named', placeholder: 'All', default: 'Dark',
    }));
  });

  it('reads the options binding and the select and radio display types', () => {
    expect(resolveFieldSchema([
      { block: 'all', field: 'Title', ' Options ': ' Shirt  Size ', type: 'textarea' },
      { block: 'Hero', field: 'Title', type: ' RADIO ', options: ' ' },
    ], 'Hero', '').get('title')).to.deep.equal(settings({ type: 'radio', options: 'Shirt  Size' }));
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Title', type: 'Select' }], 'Hero', '').get('title').type)
      .to.equal('select');
  });
});
