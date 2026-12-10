import { expect } from '@esm-bundle/chai';
import {
  cursorMarks, handleRichTextInput, markState, toggleDecorator,
} from '../../../../tools/block-editor/rich/marks.js';
import {
  after, before, codec, context, find, markOn, marksAt, run, schema, state, type, withSelection,
} from '../fixtures/rich/helpers.js';

const ctx = context();
const input = handleRichTextInput(ctx);
const toggle = (name) => toggleDecorator(schema.marks[name], ctx);

const TABLE = [
  ['unmarked text', () => '<p>plain text</p>', 'plain', 'off'],
  ['fully marked text', (m) => `<p><${m}>bold</${m}></p>`, 'bold', 'on'],
  ['partly marked text', (m) => `<p><${m}>bo</${m}>ld</p>`, 'bold', 'mixed'],
  ['marked words with a marked space', (m) => `<p><${m}>a b</${m}></p>`, 'a b', 'on'],
  ['marked words around an unmarked space', (m) => `<p><${m}>a</${m}> <${m}>b</${m}></p>`, 'a b', 'on'],
  ['marked words around an unmarked NBSP', (m) => `<p><${m}>a</${m}>&nbsp;<${m}>b</${m}></p>`, 'a\u00a0b', 'on'],
  ['marked text across a hard break', (m) => `<p><${m}>a</${m}><br><${m}>b</${m}></p>`, 'a\nb', 'on'],
  ['marked text across paragraphs', (m) => `<p><${m}>a</${m}></p><p><${m}>b</${m}></p>`, 'a\u0000b', 'on'],
  ['marked text across a link', (m) => `<p><${m}>a <a href="/x">l</a> b</${m}></p>`, 'a l b', 'on'],
  ['marked link inside unmarked prose', (m) => `<p>a <${m}><a href="/x">l</a></${m}> b</p>`, 'a l b', 'mixed'],
];

['strong', 'em'].forEach((name) => {
  const mark = schema.marks[name];
  const tag = (inner) => `<${name}>${inner}</${name}>`;

  describe(`rich marks: ${name}`, () => {
    TABLE.forEach(([label, html, needle, expected]) => {
      it(`reports ${expected} for ${label} in either direction and toggles to the opposite`, () => {
        const start = state(html(name), { select: needle });
        const { from, to } = find(start.doc, needle);
        const flipped = expected === 'on' ? 'off' : 'on';
        [start, withSelection(start, to, from)].forEach((current) => {
          expect(markState(current, mark, ctx)).to.equal(expected);
          const { handled, state: next } = run(current, toggle(name));
          expect(handled).to.equal(true);
          expect(markState(next, mark, ctx)).to.equal(flipped);
          [...needle.replace(/[\s\u00a0\u0000\n]/g, '')].forEach((char) => {
            expect(markOn(next.doc, char, name), `${char} after toggle`).to.equal(flipped === 'on');
          });
        });
      });
    });

    [['<p>a<br>b</p>', '\n'], ['<p>a b</p>', ' '], ['<p>a&nbsp;b</p>', '\u00a0']].forEach(([html, needle]) => {
      it(`does nothing when only ${JSON.stringify(needle)} is selected`, () => {
        const start = state(html, { select: needle });
        expect(['off', 'unavailable']).to.include(markState(start, mark, ctx));
        const { state: next } = run(start, toggle(name));
        expect(next.doc.eq(start.doc)).to.equal(true);
        expect(next.storedMarks ?? []).to.deep.equal(start.storedMarks ?? []);
      });
    });

    [['<p>ab</p>', 'on', [name]], [`<p>${tag('ab')}</p>`, 'off', []]].forEach(([html, expected, typed]) => {
      it(`turns a collapsed caret in ${html} ${expected} for the next character only`, () => {
        const armed = run(state(html, { at: 2 }), toggle(name)).state;
        expect(armed.doc.eq(state(html).doc)).to.equal(true);
        expect(markState(armed, mark, ctx)).to.equal(expected);
        expect(cursorMarks(armed, ctx).some((m) => m.type.name === name)).to.equal(expected === 'on');
        expect(marksAt(type(armed, input, 'X').doc, 'X')).to.deep.equal(typed);
      });
    });
  });
});

describe('rich marks: button scope', () => {
  [
    ['<p><strong><a href="/g">Go now</a></strong></p>', { select: 'now' }, 'em', '<p><em><strong><a href="/g">Go now</a></strong></em></p>'],
    ['<p><strong><a href="/g">Go now</a></strong></p>', { select: 'now' }, 'strong', '<p><a href="/g">Go now</a></p>'],
    ['<p><em><strong><a href="/g">Go now</a></strong></em></p>', { at: 3 }, 'em', '<p><strong><a href="/g">Go now</a></strong></p>'],
    ['<p>See <strong><a href="/g">Go</a></strong> now</p>', { select: 'G' }, 'em', '<p>See <em><strong><a href="/g">G</a></strong></em><strong><a href="/g">o</a></strong> now</p>'],
  ].forEach(([html, caret, name, expected]) => {
    it(`toggles ${name} at ${JSON.stringify(caret)} in ${html} as ${expected}`, () => {
      expect(codec.serializeCell(run(state(html, caret), toggle(name)).state.doc)).to.equal(expected);
    });
  });
});

describe('rich marks: typing at link and button edges', () => {
  const prose = '<p>See <a href="/x">link</a> now</p>';
  const titled = '<p><a href="/a" title="1">aa</a><a href="/a" title="2">bb</a></p>';
  const buttons = [
    ['primary', ['strong'], '<p><strong><a href="/g">Go</a></strong></p>'],
    ['secondary', ['em'], '<p><em><a href="/g">Go</a></em></p>'],
    ['glass', ['em', 'strong'], '<p><em><strong><a href="/g">Go</a></strong></em></p>'],
  ];
  // [label, html, caret position or selected text, expected key, marks on X]
  const CASES = [
    ['inside a link', prose, (d) => before(d, 'nk'), '<p>See <a href="/x">liXnk</a> now</p>', ['link']],
    ['after a link', prose, (d) => after(d, 'link'), '<p>See <a href="/x">link</a>X now</p>', []],
    ['before a link', prose, (d) => before(d, 'link'), '<p>See X<a href="/x">link</a> now</p>', []],
    ['after a link ending the paragraph', '<p>See <a href="/x">link</a></p>', (d) => after(d, 'link'), '<p>See <a href="/x">link</a>X</p>', []],
    ['over part of a link', prose, 'in', '<p>See <a href="/x">lXk</a> now</p>', ['link']],
    ['inside the first of two links', '<p><a href="/a">aa</a><a href="/b">bb</a></p>', (d) => after(d, 'a'),
      '<p><a href="/a">aXa</a><a href="/b">bb</a></p>', ['link']],
    ['between two links', '<p><a href="/a">aa</a><a href="/b">bb</a></p>', (d) => after(d, 'aa'), '<p><a href="/a">aa</a>X<a href="/b">bb</a></p>', []],
    ['inside a titled link', titled, (d) => after(d, 'a'), titled.replace('aa', 'aXa'), ['link']],
    ['between equal links with different titles', titled, (d) => after(d, 'aa'), titled.replace('</a><a', '</a>X<a'), []],
    ['after a link inside bold, before a break', '<p><strong>See <a href="/x">link</a></strong><br><strong>now</strong></p>', (d) => after(d, 'link'),
      '<p><strong>See <a href="/x">link</a>X</strong><br><strong>now</strong></p>', ['strong']],
    ...['strong', 'em'].map((m) => [`after a link inside ${m}`, `<p><${m}>See <a href="/x">link</a> now</${m}></p>`, (d) => after(d, 'link'),
      `<p><${m}>See <a href="/x">link</a>X now</${m}></p>`, [m]]),
    ...buttons.flatMap(([variant, marks, html]) => [
      [`inside a ${variant} button`, html, (d) => before(d, 'o'), html.replace('Go', 'GXo'), [...marks, 'link'].sort()],
      [`after a ${variant} button`, html, (d) => after(d, 'Go'), null, []],
      [`before a ${variant} button`, html, () => 1, null, []],
    ]),
  ];

  CASES.forEach(([label, html, caret, expected, marks]) => {
    it(`types ${label} with ${marks.join('+') || 'no marks'}`, () => {
      const start = typeof caret === 'string' ? state(html, { select: caret }) : state(html, { at: caret(state(html).doc) });
      const typed = type(start, input, 'X');
      if (expected) expect(codec.serializeCell(typed.doc)).to.equal(expected);
      expect(marksAt(typed.doc, 'X')).to.deep.equal(marks);
      if (html.includes('title')) {
        const link = typed.doc.nodeAt(find(typed.doc, 'X').from).marks.find((m) => m.type.name === 'link');
        expect(link?.attrs.title ?? '1').to.equal('1');
      }
    });
  });

  it('lets an explicit stored decorator win over the edge rule', () => {
    const current = run(state(prose, { at: after(state(prose).doc, 'link') }), toggle('strong')).state;
    expect(marksAt(type(current, input, 'X').doc, 'X')).to.deep.equal(['strong']);
  });
});
