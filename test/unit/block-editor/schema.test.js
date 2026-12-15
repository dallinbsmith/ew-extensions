import { expect } from '@esm-bundle/chai';
import {
  resolveFieldSchema, splitTokens, tokenKeys, hasToken, sameTokens, replaceTokens, isVariantGroupRow, getVariantGroups,
  validateValue, getTokenFields, parseShowWhen, projectShowWhen, evaluateCondition, projectModelConditions,
} from '../../../tools/block-editor/schema.js';

const settings = (overrides = {}) => ({
  label: 'Title', type: '', help: '', placeholder: '', default: '', options: '', token: '', ...overrides,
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
      { block: 'Hero', field: 'Title', type: 'bool', help: 'Still applies' },
    ], 'Hero', '').get('title')).to.deep.equal(settings({ type: 'textarea', help: 'Still applies' }));
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Title', type: 'date' }], 'Hero', '').get('title').type)
      .to.equal('');
  });

  it('accepts the video type in any case', () => {
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Clip', type: ' Video ' }], 'Hero', '').get('clip').type)
      .to.equal('video');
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

describe('block editor field sections', () => {
  const section = (rows, name = 'Hero', variant = '', label = 'title') => (
    resolveFieldSchema(rows, name, variant).get(label)?.section);

  it('reads a trimmed section from a case-insensitive header, keeping its inner spelling', () => {
    expect(section([{ block: 'Hero', field: 'Title', ' SeCtion ': '  Main   Content  ' }])).to.equal('Main   Content');
    expect(section([{ block: 'Hero', field: 'Title', SECTION: 2 }])).to.equal('2');
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Title', section: 'Content', help: 'Help' }], 'Hero', '')
      .get('title')).to.deep.equal(settings({ help: 'Help', section: 'Content' }));
  });

  it('resolves section with the same block, variant, label and sheet-order precedence as other settings', () => {
    const cases = [
      [[{ block: 'all', section: 'All' }, { block: 'Hero', section: 'Named' }], '', 'Named'],
      [[{ block: 'Hero', section: 'Named' }, { block: 'all', section: 'All' }], '', 'Named'],
      [[{ block: 'all', variant: 'dark', section: 'All dark' }, { block: 'Hero', section: 'Named' }], 'dark', 'All dark'],
      [[{ block: 'Hero', variant: 'dark', section: 'Named dark' }, { block: 'all', variant: 'dark', section: 'All dark' }],
        'dark', 'Named dark'],
      [[{ block: 'all', variant: 'dark, large', section: 'Two' }, { block: 'Hero', variant: 'dark', section: 'One' }],
        'Large, DARK', 'Two'],
      [[{ block: 'Hero', section: 'First' }, { block: 'hero', section: 'Second' }], '', 'Second'],
      [[{ block: 'Hero', variant: 'dark', section: 'Dark' }], '', undefined],
      [[{ block: 'Cards', section: 'Cards' }], '', undefined],
    ];
    cases.forEach(([rows, variant, expected]) => {
      expect(section(rows.map((row) => ({ ...row, field: 'Title' })), 'Hero', variant), expected).to.equal(expected);
    });
    expect(section([{ block: 'Hero', field: '  TITLE ', section: 'Label' }, { block: 'Hero', field: 'Body', section: 'Other' }]))
      .to.equal('Label');
  });

  it('treats blank and non-scalar cells as no assignment, so they inherit and never clear', () => {
    expect(section([
      { block: 'all', field: 'Title', section: 'Base' },
      { block: 'Hero', field: 'Title', section: '   ' },
      { block: 'Hero', variant: 'dark', field: 'Title', section: { text: 'object' } },
      { block: 'Hero', variant: 'dark', field: 'Title', section: '' },
      { block: 'Hero', variant: 'dark', field: 'Title', section: null },
    ], 'Hero', 'dark')).to.equal('Base');
  });

  it('leaves the property off every entry that no row assigns a section', () => {
    const schema = resolveFieldSchema([
      { block: 'Hero', field: 'Title', help: 'Help', section: ' ' },
      { block: 'Hero', field: 'Body', section: 'Main' },
      { block: 'Hero', field: 'Note', section: ['Array'] },
    ], 'Hero', '');
    expect(schema.get('title')).to.deep.equal(settings({ help: 'Help' }));
    expect(['title', 'note'].map((key) => Object.hasOwn(schema.get(key), 'section'))).to.deep.equal([false, false]);
    expect(schema.get('body').section).to.equal('Main');
  });
});

describe('block editor show-when', () => {
  it('reads show-when as trimmed raw text, present only when a cell sets it', () => {
    const rule = (rows) => resolveFieldSchema(rows, 'Hero', '').get('title')['show-when'];
    expect(rule([{ block: 'Hero', field: 'Title', ' Show-When ': '  Type   =  x ' }])).to.equal('Type   =  x');
    expect(rule([{ block: 'all', field: 'Title', 'show-when': 'Type != x' }, { block: 'Hero', field: 'Title' }]))
      .to.equal('Type != x');
    expect(Object.hasOwn(resolveFieldSchema([{ block: 'Hero', field: 'Title', 'show-when': ' ' }], 'Hero', '')
      .get('title'), 'show-when')).to.equal(false);
  });

  it('parses every reading of the three forms, normalized like labels', () => {
    const among = (field, ...values) => ({ field, op: 'in', values });
    [
      [' Call  To Action IS SET ', [{ field: 'call to action', op: 'set' }]],
      ['Type=Big  One', [among('type', 'big one')]],
      ['TYPE IN a | Big  B |c', [among('type', 'a', 'big b', 'c')]],
      ['Type = a|b in c=d', [among('type', 'a|b in c=d')]],
      ['Status in open|is set', [among('status', 'open', 'is set')]],
      ['Param in a=1|b=2', [among('param in a', '1|b=2'), among('param', 'a=1', 'b=2')]],
      ['Sign in in a|b', [among('sign', 'in a', 'b'), among('sign in', 'a', 'b')]],
    ].forEach(([text, readings]) => expect(parseShowWhen(text), text).to.deep.equal(readings));
    [undefined, 42, '', 'Type', 'is set', '= x', 'Type =', 'Type in a||b', 'Type in a|', 'a|b = c', 'a|b is set',
      'Type == x', 'Type != x', 'Count <= 3', 'Count >= 3', 'Type ~= x', 'Type = a!=b']
      .forEach((text) => expect(parseShowWhen(text), text).to.deep.equal([]));
  });

  const text = (label, value = '', rule = undefined, extra = {}) => ({
    key: label, label, type: 'text', target: {}, value, ...(rule && { schema: { 'show-when': rule } }), ...extra,
  });
  const hidden = (fields) => projectShowWhen(fields, (field) => field.value).fields
    .filter((field) => field.hidden).map((field) => field.label);

  it('hides a field until its controller matches, cascading and per repeating item', () => {
    const fields = [text('Type', 'x'), text('Details', '', 'type = Y'), text('More', '', 'Details is set')];
    const result = projectShowWhen(fields, (field) => field.value);
    expect(result.fields.map((field) => field.hidden ?? false)).to.deep.equal([false, true, true]);
    expect([result.fields[0], [...result.controllers], result.configured]).to.deep.equal([fields[0], ['Type', 'Details'], true]);
    expect(hidden([text('Type', ' Y  '), text('Details', 'kept', 'Type in x|y'), text('More', '', 'Details is set')]))
      .to.deep.equal([]);
    expect(hidden([text('Type', 'y', null, { itemIndex: 0 }), text('Details', '', 'Type = y', { itemIndex: 0 }),
      text('Type', 'n', null, { itemIndex: 1 }), text('Details', '', 'Type = y', { itemIndex: 1 })]))
      .to.deep.equal(['Details']);
    const plain = [text('Type')];
    expect(projectShowWhen(plain, () => '')).to.deep.equal({ fields: plain, controllers: new Set(), configured: false });
  });

  it('fails open for unknown, duplicate, non-text, unusable, ambiguous, self and cyclic controllers', () => {
    [
      [text('Ghost', 'y'), text('Details', '', 'Type = y')],
      [text('Type'), text('Type'), text('Details', '', 'Type = y')],
      [text('Type', '', null, { type: 'list' }), text('Details', '', 'Type is set')],
      [text('Type', '', null, { target: null }), text('Details', '', 'Type is set')],
      [text('Type', '', null, { error: 'Broken' }), text('Details', '', 'Type is set')],
      [text('Sign'), text('Sign in link'), text('Details', '', 'Sign in link in a|b')],
      [text('Details', '', 'Details is set')],
      [text('A', '', 'B is set'), text('B', '', 'A is set')],
    ].forEach((fields) => expect(hidden(fields), fields.map(({ label }) => label).join()).to.deep.equal([]));
    expect(hidden([text('A', '', 'B is set'), text('B', '', 'A is set'), text('C', '', 'A = y')])).to.deep.equal(['C']);
  });
});

describe('block editor model conditions', () => {
  const read = (values) => (name) => values[name] ?? '';

  it('evaluates the supported JsonLogic operators as json-logic-js does', () => {
    const values = read({ plan: 'team', count: '2', empty: '' });
    expect([
      { '==': [{ var: 'plan' }, 'team'] },
      { '==': [{ var: 'count' }, 2] },
      { '===': [{ var: 'count' }, 2] },
      { '!=': [{ var: 'plan' }, 'solo'] },
      { '!==': [{ var: 'count' }, '2'] },
      { '!': { var: 'empty' } },
      { '!!': [{ var: 'plan' }] },
      { in: [{ var: 'plan' }, ['solo', 'team']] },
      { in: ['ea', { var: 'plan' }] },
      { and: [{ var: 'plan' }, { var: 'empty' }, 'never'] },
      { or: [{ var: 'empty' }, { var: 'count' }] },
      { '!!': [[]] },
    ].map((rule) => evaluateCondition(rule, values))).to.deep.equal([
      true, true, false, true, false, true, true, true, true, '', '2', false,
    ]);
  });

  it('reads vars within the same item, hides dependents of hidden fields and lists controllers', () => {
    const field = (name, value, condition, itemIndex) => ({
      key: `${name}-${itemIndex}`, name, value, condition, itemIndex,
    });
    const fields = [
      field('plan', 'team', undefined, 0), field('seats', '', { '==': [{ var: 'plan' }, 'team'] }, 0),
      field('note', '', { '!!': { var: 'seats' } }, 0), field('always', '', { '!': { var: 'seats' } }, 0),
      field('plan', 'solo', undefined, 1), field('seats', '5', { '==': [{ var: 'plan' }, 'team'] }, 1),
      field('note', '', { '!!': { var: 'seats' } }, 1), field('always', '', { '!': { var: 'seats' } }, 1),
      field('off', '', false, 1),
    ];
    const result = projectModelConditions(fields, ({ value }) => ` ${value} `);
    expect(result.fields.filter(({ hidden }) => hidden).map(({ key }) => key))
      .to.deep.equal(['note-0', 'seats-1', 'note-1', 'off-1']);
    expect([...result.controllers].sort()).to.deep.equal(['plan-0', 'plan-1', 'seats-0', 'seats-1']);
    const plain = [field('plan', 'x')];
    expect(projectModelConditions(plain, () => '')).to.deep.equal({ fields: plain, controllers: new Set(), configured: false });
  });
});

describe('block editor switch fields', () => {
  const bindings = (rows, variant = '', name = 'Hero') => getTokenFields(rows, name, variant)
    .map(({ label, token }) => [label, token]);

  it('reads boolean types and usable tokens, never letting an unusable token erase a valid one', () => {
    expect(resolveFieldSchema([
      { block: 'all', field: 'Title', type: 'Boolean', token: ' Full Bleed ' },
      ...['a,b', 'a)b', ' - ', '', { token: 'x' }].map((token) => ({ block: 'Hero', field: 'Title', token })),
    ], 'Hero', '').get('title')).to.deep.equal(settings({ type: 'boolean', token: 'Full Bleed' }));
    expect(bindings([
      { block: 'Hero', field: 'No token', type: 'boolean' },
      { block: 'Hero', field: 'Comma', type: 'boolean', token: 'a,b' },
      { block: 'Hero', field: 'Text', type: 'text', token: 'text' },
      { block: 'Cards', field: 'Cards only', type: 'boolean', token: 'cards' },
      { block: 'all', field: 'Glow', type: 'boolean', token: 'glow', help: 'Shown' },
      { block: 'Hero', field: 'Bleed', type: 'boolean', token: 'bleed' },
      { block: 'Hero', field: 'Full bleed', type: 'boolean', token: 'BLEED' },
    ])).to.deep.equal([['Glow', 'glow'], ['Bleed', 'bleed'], ['Full bleed', 'BLEED']]);
  });

  it('resolves a switch with its own token added, keeping real prerequisites and content settings strict', () => {
    const rows = [
      { block: 'Hero', variant: 'bleed', field: 'Bleed', type: 'boolean', token: 'bleed' },
      { block: 'Hero', variant: 'dark', field: 'Bleed', help: 'Dark help' },
      { block: 'Hero', variant: 'dark', field: 'Edge', type: 'boolean', token: 'edge' },
      { block: 'Hero', field: 'Split' },
      { block: 'Hero', field: 'Split', type: 'boolean' },
      { block: 'Hero', variant: 'split', field: 'Split', token: 'split' },
    ];
    expect(bindings(rows)).to.deep.equal([['Split', 'split'], ['Bleed', 'bleed']]);
    expect(bindings(rows, 'Bleed, split')).to.deep.equal([['Split', 'split'], ['Bleed', 'bleed']]);
    expect(getTokenFields(rows, 'Hero', 'dark').map(({ label, help: note }) => [label, note]))
      .to.deep.equal([['Split', ''], ['Bleed', 'Dark help'], ['Edge', '']]);
    expect([...resolveFieldSchema(rows, 'Hero', '').keys()]).to.deep.equal(['split']);
  });

  it('gives no switch to a label whose rows name more than one token', () => {
    const rows = [
      { block: 'Hero', field: 'Bleed', type: 'boolean', token: 'first' },
      { block: 'Hero', field: 'Bleed', token: 'second' },
      { block: 'all', field: 'Glow', type: 'boolean', token: 'glow' },
      { block: 'Hero', variant: 'dark', field: 'Glow', help: 'Dark glow' },
    ];
    expect(bindings(rows, '')).to.deep.equal([['Glow', 'glow']]);
    expect(bindings(rows, 'dark')).to.deep.equal([['Glow', 'glow']]);
  });
});

describe('block editor variant tokens', () => {
  it('splits, identifies and compares authored tokens like block names', () => {
    expect(splitTokens(' Dark , ,Text_Start,  dark ,')).to.deep.equal(['Dark', 'Text_Start', 'dark']);
    expect(splitTokens(undefined)).to.deep.equal([]);
    expect(tokenKeys('Dark, LARGE , dark, Text_Start, text start')).to.deep.equal(['dark', 'large', 'text start']);
    expect(hasToken('Dark, Text_Start', ' TEXT-start ')).to.equal(true);
    expect(hasToken('dark-blue', 'dark')).to.equal(false);
    expect(sameTokens('Text_Start, wide', 'wide, text-start, WIDE')).to.equal(true);
    expect(sameTokens('dark', 'dark, wide')).to.equal(false);
  });

  it('keeps normalized-empty tokens as opaque identities that never match', () => {
    expect(hasToken('-, dark', '-')).to.equal(false);
    expect(sameTokens('-, top', 'top')).to.equal(false);
    expect(sameTokens('-, top', 'top, -')).to.equal(true);
    expect(sameTokens('-', '_')).to.equal(false);
  });

  it('replaces tokens in place, keeping the rest in authored spelling and order', () => {
    [
      ['dark, wide, custom', ['dark', 'light'], ['light'], 'light, wide, custom'],
      ['a, dark, b, light, c', ['dark', 'light'], ['dark'], 'a, dark, b, c'],
      ['x, dark, y', ['dark'], ['p', 'q'], 'x, p, q, y'],
      ['custom, dark', ['tall'], ['tall'], 'custom, dark, tall'],
      [undefined, ['dark'], ['tall'], 'tall'],
      ['Dark, WIDE', ['dark', 'wide'], [], ''],
      ['Zeta-Custom, DARK, Text_Start', ['text start'], [], 'Zeta-Custom, DARK'],
      ['-, top, _, glow', ['top', '-'], ['bottom'], '-, bottom, _, glow'],
      ['custom, top, tail', ['top'], ['CUSTOM'], 'custom, tail'],
      ['a', [], [' b ', 'B', '', '-'], 'a, b'],
      ['Dark, wide, DARK', ['wide'], [], 'Dark'],
    ].forEach(([variant, remove, add, expected]) => {
      expect(replaceTokens(variant, remove, add), `${variant} - ${remove} + ${add}`).to.equal(expected);
    });
  });
});

describe('block editor variant groups', () => {
  const row = (overrides = {}) => ({
    blocks: 'Hero', key: 'variant: Theme', values: 'Dark=dark|Light=light', ...overrides,
  });
  const theme = {
    name: 'Theme',
    type: 'one',
    options: [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
    unusable: [],
  };

  it('reserves every key starting with variant:', () => {
    [
      [{ ' KEY ': '  Variant : Theme ' }, true],
      [{ key: 'variant:' }, true],
      [{ key: 'variants: Theme' }, false],
      [{ key: 'my variant: Theme' }, false],
      [{ key: 'Color' }, false],
      ['variant: Theme', false],
    ].forEach(([value, expected]) => expect(isVariantGroupRow(value), JSON.stringify(value)).to.equal(expected));
  });

  it('parses trimmed, case-insensitive headers for blocks listed by name, with all no wildcard', () => {
    expect(getVariantGroups([{
      ' Blocks ': ' Hero-Banner, cards ', KEY: ' Variant :  Theme ', Values: ' Dark = dark | Light=light ', TYPE: ' one ',
    }], 'hero banner')).to.deep.equal([theme]);
    expect(getVariantGroups([row({ blocks: 'all' }), row({ blocks: 'heroes' })], 'Hero')).to.deep.equal([]);
  });

  it('parses labels, types and duplicates, skipping empty and normalized-empty tokens', () => {
    const [group] = getVariantGroups([row({ values: 'dark| =wide|A=b=c|Darker=DARK|Empty=||-', type: ' MANY ' })], 'Hero');
    expect(group.type).to.equal('many');
    expect(group.options).to.deep.equal([
      { value: 'dark', label: 'dark' }, { value: 'wide', label: 'wide' }, { value: 'b=c', label: 'A' },
    ]);
    expect(getVariantGroups([row({ type: 'radio' })], 'Hero')[0].type).to.equal('one');
  });

  it('lets a later valid row replace a group in its first position and ignores malformed rows', () => {
    const result = getVariantGroups([
      null,
      row({ values: 'Dark=dark' }),
      row({ key: 'variant: Size', values: 'S=s' }),
      row({ key: 'Variant:  THEME ', values: 'Dark=dark|Light=light' }),
      row({ key: 'variant:' }),
      row({ values: 'Empty=' }),
    ], 'Hero');
    expect(result.map(({ name }) => name)).to.deep.equal(['THEME', 'Size']);
    expect(result[0].options).to.deep.equal(theme.options);
  });

  it('keeps comma and closing-parenthesis tokens display-only', () => {
    const [group] = getVariantGroups([row({ values: 'a,b|Payload=<img onerror=alert(1)>|Open=a(b' })], 'Hero');
    expect(group.options).to.deep.equal([{ value: 'a(b', label: 'Open' }]);
    expect(group.unusable).to.deep.equal([
      { value: 'a,b', label: 'a,b' }, { value: '<img onerror=alert(1)>', label: 'Payload' },
    ]);
  });
});

describe('block editor field settings: optional', () => {
  const optional = (rows, variant = '') => resolveFieldSchema(rows, 'Hero', variant).get('scale');

  it('reads recognized flags case-insensitively and omits the setting for anything else', () => {
    const flags = [[' Yes ', true], ['Y', true], ['1', true], [' x ', true], [true, true], [1, true],
      ['FALSE', false], ['no', false], [' n ', false], [0, false], [false, false]];
    flags.forEach(([value, expected]) => expect(optional([{ ' OPTIONAL ': value, block: 'hero', field: 'Scale' }])
      .optional, `${value}`).to.equal(expected));
    ['', 'maybe', '2', null, ['yes']].forEach((value) => expect(optional([
      { block: 'hero', field: 'Scale', help: 'Size', optional: value },
    ]), `${value}`).to.deep.equal(settings({ label: 'Scale', help: 'Size' })));
  });

  it('inherits through unrecognized values, lets false clear true and keeps rule precedence', () => {
    const rows = (...values) => values.map(([block, optionalValue, variant]) => ({
      block, variant, field: 'Scale', optional: optionalValue,
    }));
    expect(optional(rows(['all', 'yes'], ['hero', ''], ['hero', 'perhaps'])).optional).to.equal(true);
    expect(optional(rows(['all', 'yes'], ['hero', 'no'])).optional).to.equal(false);
    expect(optional(rows(['hero', 'no'], ['hero', 'x', 'dark']), 'dark').optional).to.equal(true);
    expect(optional(rows(['hero', 'no'], ['all', 'yes'])).optional).to.equal(false);
    expect(optional(rows(['hero', 'no'], ['all', 'yes', 'dark']), 'dark').optional).to.equal(true);
  });
});

describe('block editor field validation', () => {
  const rules = (rows) => {
    const entry = resolveFieldSchema(rows, 'Hero', 'dark').get('title');
    return Object.fromEntries(['required', 'min', 'max', 'severity'].filter((key) => key in entry)
      .map((key) => [key, entry[key]]));
  };

  it('reads rule columns, keeping valid values and inheriting through blank or invalid cells', () => {
    expect(rules([{ block: 'Hero', field: 'Title' }])).to.deep.equal({});
    expect(rules([
      {
        block: 'all', field: 'Title', Required: ' Yes ', MIN: '+05', max: 7, severity: ' Warning ',
      },
      {
        block: 'Hero', field: 'Title', required: 'maybe', min: '1e3', max: '0x10', severity: 'fatal',
      },
    ])).to.deep.equal({
      required: true, min: '5', max: '7', severity: 'warning',
    });
    expect(rules([
      { block: 'all', field: 'Title', required: 'x', max: '9' },
      {
        block: 'Hero', variant: 'dark', field: 'Title', required: 'no', min: '-.5', max: '0',
      },
    ])).to.deep.equal({ required: false, min: '-0.5', max: '0' });
    expect(resolveFieldSchema([{ block: 'Hero', field: 'Title', type: 'Number' }], 'Hero', '').get('title').type)
      .to.equal('number');
  });

  it('keeps tiny and huge decimal bounds enforceable', () => {
    const settings = resolveFieldSchema([
      { block: 'Hero', field: 'Count', type: 'number', min: '0.0000001', max: '1000000000000000000000' },
    ], 'Hero', '').get('count');
    expect(settings).to.include({ min: '0.0000001', max: '1000000000000000000000' });
    expect(validateValue('0', settings).map(({ message }) => message))
      .to.deep.equal(['Use a number greater than or equal to 0.0000001.']);
    expect(validateValue('2000000000000000000000', settings)).to.have.length(1);
  });

  it('validates required, length and numeric rules in order with the configured severity', () => {
    const cases = [
      ['', {}, []],
      ['  ', { required: true }, ['Required']],
      ['', { required: false, min: '3' }, []],
      ['ab', { min: '3', max: '5' }, ['Use at least 3 characters.']],
      ['😀', { min: '1', max: '1' }, []],
      ['abcdef', { max: '1' }, ['Use 1 character or fewer.']],
      ['abc', { min: '1.5', max: '-1' }, []],
      ['abc', { min: '5', max: '2' }, []],
      ['12', { min: '5' }, ['Use at least 5 characters.']],
      [' 12 ', { type: 'number', min: '5' }, []],
      ['4.5', { type: 'number', min: '5', max: '-1' }, []],
      ['-3', { type: 'number', min: '-2.5' }, ['Use a number greater than or equal to -2.5.']],
      ['11', { type: 'number', max: '10' }, ['Use a number less than or equal to 10.']],
      ...['1e3', '0x10', 'Infinity', 'abc', ' '].map((value) => [value, { type: 'number', min: '0' }, ['Enter a number.']]),
    ];
    for (const [value, config, messages] of cases) {
      expect(validateValue(value, config).map(({ message }) => message), JSON.stringify([value, config]))
        .to.deep.equal(messages);
    }
    expect(validateValue('', { required: true, severity: 'warning' }))
      .to.deep.equal([{ severity: 'warning', message: 'Required' }]);
  });
});
