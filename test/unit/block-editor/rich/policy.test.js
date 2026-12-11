import { expect } from '@esm-bundle/chai';
import { Slice } from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import { filterContent, policyPlugin, uses } from '../../../../tools/block-editor/rich/policy.js';
import { handleRichTextInput, markState, toggleDecorator } from '../../../../tools/block-editor/rich/marks.js';
import {
  SITE, after, before, codec, context, doc, find, run, schema, state, type, useNames,
} from '../fixtures/rich/helpers.js';
import { richCapabilities, richConfig } from '../../../../tools/block-editor/rich-config.js';
import { storeCell } from '../fixtures/rich/da-store.js';

// Opens `html` under the field policy with the caret after `at` or the `select` text selected.
const editor = (html, settings, { at, select } = {}) => {
  const ctx = context(settings);
  const plugins = [policyPlugin(ctx.policy, 1)];
  return { ctx, current: state(html, { plugins, select, at: at && after(doc(html), at) }) };
};

const typing = (text) => (s, ctx) => type(s, handleRichTextInput(ctx), text);
const toggling = (...names) => (s, ctx) => names.reduce((next, name) => run(next, toggleDecorator(schema.marks[name], ctx)).state, s);
const tr = (build) => (s) => s.applyTransaction(build(s)).state;
const range = (s, needle) => Object.values(find(s.doc, needle));
const strong = () => schema.marks.strong.create();
const paragraph = (...marks) => schema.nodes.paragraph.create(null, schema.text('New', marks));
const end = (s) => s.doc.content.size;

const glass = '<p>Intro</p><p><em><strong><a href="/g">Go now</a></strong></em></p>';
const primary = '<p>Intro</p><p><strong><a href="/g">Go</a></strong></p>';
const legacyRun = '<p>Say <strong>bold words</strong> here</p>';
const LEGACY = { marks: ['strong', 'em', 'link'] };
const BUTTONS = { marks: ['buttons'] };
const LINK = { marks: ['link'] };
const REJECT = null;
const capabilities = (settings) => richCapabilities(settings, SITE);

// [label, html, settings, caret, action, expected key or REJECT]
const CASES = [
  ['typing inside a legacy glass button', glass, LEGACY, { at: 'Go' }, typing('X'), REJECT],
  ['a raw insertion inside a legacy glass button', glass, LEGACY, { at: 'Go' }, tr((s) => s.tr.insertText('X')), REJECT],
  ['typing in prose beside a legacy button', glass, LEGACY, { at: 'Intro' }, typing('!'), glass.replace('Intro', 'Intro!')],
  ['deleting the legacy button text', glass, LEGACY, {}, tr((s) => s.tr.delete(...range(s, 'Go now'))), storeCell('<p>Intro</p><p></p>')],
  ['removing the link that makes it a button, then a forged raw restore', glass, LEGACY, {}, (s) => {
    const removed = tr((t) => t.tr.removeMark(...range(t, 'Go now'), schema.marks.link))(s);
    return tr((t) => t.tr.replaceWith(0, end(t), s.doc.content))(removed);
  }, '<p>Intro</p><p><em><strong>Go now</strong></em></p>'],
  ['typing inside the button when buttons are granted', glass, { marks: [...LEGACY.marks, 'buttons'] }, { at: 'Go' }, typing('X'),
    glass.replace('Go now', 'GoX now')],
  ['typing inside a button in a buttons-only field', primary, BUTTONS, { at: 'G' }, typing('X'), primary.replace('Go', 'GXo')],
  ['switching the variant of the whole button', primary, BUTTONS, { at: 'G' }, toggling('em', 'strong'), '<p>Intro</p><p><em><a href="/g">Go</a></em></p>'],
  ['adding a link to prose in a buttons-only field', primary, BUTTONS, {}, tr((s) => s.tr.addMark(...range(s, 'Intro'), schema.marks.link.create({ href: '/x' }))), REJECT],
  ['toggling strong on prose in a buttons-only field', primary, BUTTONS, { select: 'Intro' }, toggling('strong'), REJECT],
  ['inserting a new button paragraph', primary, BUTTONS, {},
    tr((s) => s.tr.insert(end(s), paragraph(strong(), schema.marks.link.create({ href: '/n' })))),
    `${primary}<p><strong><a href="/n">New</a></strong></p>`],
  ['inserting a decorated non-button paragraph', primary, BUTTONS, {}, tr((s) => s.tr.insert(end(s), paragraph(strong()))), REJECT],
  ['inserting a button without the buttons grant', primary, LEGACY, {},
    tr((s) => s.tr.insert(end(s), paragraph(schema.marks.em.create(), strong(), schema.marks.link.create({ href: '/n' })))), REJECT],
  ['typing inside a legacy disallowed run', legacyRun, LINK, { at: 'bold' }, typing('X'), REJECT],
  ['typing right after the run, without extending it', legacyRun, LINK, { at: 'words' }, typing('X'), legacyRun.replace('</strong>', '</strong>X')],
  ['toggling the disallowed mark', legacyRun, LINK, { select: 'Say' }, toggling('strong'), REJECT],
  ['removing the legacy mark', legacyRun, LINK, {}, tr((s) => s.tr.removeMark(...range(s, 'bold words'), schema.marks.strong)), '<p>Say bold words here</p>'],
  ['deleting inside the run', legacyRun, LINK, {}, tr((s) => s.tr.delete(...range(s, 'bold '))), '<p>Say <strong>words</strong> here</p>'],
  ['splitting the paragraph inside the run', legacyRun, LINK, {}, tr((s) => s.tr.split(after(s.doc, 'bold'))),
    '<p>Say <strong>bold</strong></p><p><strong>words</strong> here</p>'],
  ['adding the disallowed mark elsewhere', legacyRun, LINK, {}, tr((s) => s.tr.addMark(...range(s, 'Say'), strong())), REJECT],
  ['typing with stored disallowed marks', legacyRun, LINK, {}, tr((s) => s.tr.setStoredMarks([strong()]).insertText('X', after(s.doc, 'Say'))), REJECT],
  ['inserting marked text', legacyRun, LINK, {}, tr((s) => s.tr.insert(after(s.doc, 'here'), schema.text('X', [strong()]))), REJECT],
  ['cloning the run', legacyRun, LINK, {}, tr((s) => s.tr.replace(after(s.doc, 'here'), after(s.doc, 'here'), s.doc.slice(...range(s, 'bold')))), REJECT],
  ['moving the run', legacyRun, LINK, {}, tr((s) => {
    const slice = s.doc.slice(...range(s, 'bold words'));
    const t = s.tr.delete(...range(s, 'bold words'));
    const at = t.mapping.map(before(s.doc, 'Say'));
    return t.replace(at, at, slice);
  }), REJECT],
  ['a forged policy meta', legacyRun, LINK, {}, tr((s) => s.tr.setMeta(s.plugins[0], { grant: true, allowed: ['strong'] })
    .setMeta('richPolicy', 'allow').addMark(...range(s, 'Say'), strong())), REJECT],
  ['changing the href of a legacy link without the link grant', '<p><a href="/a">x</a> y</p>', { marks: ['strong'] }, {},
    tr((s) => s.tr.removeMark(...range(s, 'x'), schema.marks.link).addMark(...range(s, 'x'), schema.marks.link.create({ href: '/b' }))), REJECT],
  ['a disallowed heading', '<p>x</p>', { styles: ['h2'] }, {}, tr((s) => s.tr.setBlockType(1, 2, schema.nodes.heading, { level: 3 })), REJECT],
  ['an allowed heading', '<p>x</p>', { styles: ['h2'] }, {}, tr((s) => s.tr.setBlockType(1, 2, schema.nodes.heading, { level: 2 })), '<h2>x</h2>'],
  ['a list without the lists grant', '<p>x</p>', { marks: ['strong'] }, {}, tr((s) => s.tr.insert(end(s), schema.nodes.bullet_list.create(null,
    schema.nodes.list_item.create(null, schema.nodes.paragraph.create(null, schema.text('y')))))), REJECT],
];

describe('rich policy: transactions', () => {
  CASES.forEach(([label, html, settings, caret, action, expected]) => {
    it(`${expected === REJECT ? 'rejects' : 'admits'} ${label}`, () => {
      const { ctx, current } = editor(html, settings, caret);
      const next = action(current, ctx);
      if (expected !== REJECT) {
        expect(codec.serializeCell(next.doc)).to.equal(expected);
        return;
      }
      expect(next.doc.eq(current.doc), 'document').to.equal(true);
      expect(next.selection.eq(current.selection), 'selection').to.equal(true);
      expect((next.storedMarks ?? []).map((m) => m.type.name)).to.not.include('strong');
    });
  });

  it('offers decorators only where the field allows them', () => {
    [[primary, BUTTONS, { at: 'G' }, 'em', true], [primary, BUTTONS, { at: 'Intro' }, 'strong', false],
      [legacyRun, LINK, { select: 'Say' }, 'strong', false]].forEach(([html, settings, caret, name, offered]) => {
      const { ctx, current } = editor(html, settings, caret);
      expect(markState(current, schema.marks[name], ctx) !== 'unavailable', `${name} at ${JSON.stringify(caret)}`).to.equal(offered);
    });
  });
});

describe('rich policy: capabilities and slices', () => {
  [
    [undefined, ['strong', 'em', 'link', 'lists', 'buttons', 'buttons strong', 'buttons em', 'buttons em strong', 'h1', 'h6', 'eyebrow', 'body'], ''],
    [{ marks: ['em'], styles: ['h2'] }, ['em', 'h2', 'body'], ''],
    [{ marks: ['accent'], styles: ['h2'] }, ['h2', 'body'], 'accent'],
    [{ marks: ['bold'], styles: ['h7'] }, ['body'], 'bold'],
  ].forEach(([settings, allowed, error]) => {
    it(`grants ${allowed.join(', ')} for ${JSON.stringify(settings)}`, () => {
      const policy = capabilities(settings);
      expect([...policy.allowed]).to.include.members(allowed);
      if (settings) expect(policy.allowed.size).to.equal(allowed.length);
      expect(policy.error).to.include(error);
      if (!error) expect(policy.error).to.equal('');
    });
  });

  it('keeps a button variant the site does not list, but neither extends nor pastes it', () => {
    const site = richConfig([{ kind: 'button', name: 'glass', value: 'em strong' }]);
    const ctx = { ...context(), policy: richCapabilities(BUTTONS, site) };
    const current = state(primary, { plugins: [policyPlugin(ctx.policy, 1)], at: after(doc(primary), 'G') });
    expect(typing('X')(current, ctx).doc.eq(current.doc)).to.equal(true);
    const pasted = (html) => codec.serializeCell(schema.nodes.doc.create(null, filterContent(doc(html).content, ctx)));
    expect([pasted(primary), pasted(glass)]).to.deep.equal(['<p>Intro</p><p>Go</p>', glass]);
  });

  it('reads each button of a multi-button row against its own variant', () => {
    const row = '<p><strong><a href="https://x.test/a">Alpha</a></strong> <strong><a href="https://x.test/b">Beta</a></strong></p>';
    const site = richConfig([{ kind: 'button', name: 'glass', value: 'em strong' }]);
    const ctx = { ...context(), policy: richCapabilities(undefined, site) };
    const current = state(row, { plugins: [policyPlugin(ctx.policy, 1)], at: after(doc(row), 'Al') });
    const pasted = codec.serializeCell(schema.nodes.doc.create(null, filterContent(doc(row).content, ctx)));
    expect(pasted).to.equal('<p><a href="https://x.test/a">Alpha</a> <a href="https://x.test/b">Beta</a></p>');
    expect(typing('X')(current, ctx).doc.eq(current.doc)).to.equal(true);
    expect(useNames(uses(doc(row)))).to.include('buttons strong');
  });

  it('types inside and beside a button of a two-button row like a single button', () => {
    const row = '<p><strong><a href="/a">Alpha</a></strong> <strong><a href="/b">Beta</a></strong></p>';
    const typed = (at) => {
      const { ctx, current } = editor(row, BUTTONS, { at });
      return codec.serializeCell(typing('X')(current, ctx).doc);
    };
    expect([typed('Al'), typed('Beta'), typed('Alpha')]).to.deep.equal([
      row.replace('Alpha', 'AlXpha'), `${row}<p>X</p>`, row,
    ]);
  });

  it('pastes a row with an unlisted variant as prose the field allows', () => {
    const row = '<p><em><strong><a href="https://x.test/a">Alpha</a></strong></em> <strong><a href="https://x.test/b">Beta</a></strong></p>';
    const site = richConfig([{ kind: 'button', name: 'glass', value: 'em strong' }]);
    const ctx = { ...context(), policy: richCapabilities(BUTTONS, site) };
    const current = state('<p>x</p>', { plugins: [policyPlugin(ctx.policy, 1)] });
    const slice = new Slice(filterContent(doc(row).content, ctx), 0, 0);
    const next = current.applyTransaction(current.tr.replace(0, end(current), slice)).state;
    expect(codec.serializeCell(next.doc)).to.equal('<p>Alpha Beta</p>');
  });

  [
    ['<p><strong>a</strong> <em>b</em></p>', { marks: ['em'] }, '<p>a <em>b</em></p>'],
    ['<p><a href="https://x.test/">a</a></p>', { marks: ['strong'] }, '<p>a</p>'],
    ['<p><em><strong><a href="https://x.test/">Go</a></strong></em></p>', LEGACY, null],
    ['<h3>t</h3>', { styles: ['h2'] }, '<p>t</p>'],
  ].forEach(([html, settings, expected]) => {
    it(`filters ${html} for ${JSON.stringify(settings)}`, () => {
      const filtered = schema.nodes.doc.create(null, filterContent(doc(html).content, { policy: capabilities(settings), schema }));
      if (expected) expect(codec.serializeCell(filtered)).to.equal(expected);
      else expect([useNames(uses(filtered)).some((name) => name.startsWith('buttons')), filtered.textContent]).to.deep.equal([false, 'Go']);
    });
  });
});
