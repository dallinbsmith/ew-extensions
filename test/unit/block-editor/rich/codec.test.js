import { expect } from '@esm-bundle/chai';
import * as wrapper from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import * as parser from 'https://da.live/deps/da-parser/dist/index.js';
import { createRichCodec } from '../../../../tools/block-editor/rich/codec.js';
import {
  codec, deps, find, schema,
} from '../fixtures/rich/helpers.js';
import { storeCell } from '../fixtures/rich/da-store.js';
import {
  EQUIVALENT, GOLDEN, LIVE, LIVE_LOSSY, LOSSY,
} from '../fixtures/rich/corpus.js';

const element = (html) => Object.assign(document.createElement('div'), { innerHTML: html });

describe('rich codec: DA round-trip corpus', () => {
  GOLDEN.forEach(([name, input, expected]) => {
    it(`keys ${name} as DA stores it and stays a fixpoint in every source`, () => {
      expect(storeCell(input), 'DA store oracle').to.equal(expected);
      const result = codec.inspectCell(input);
      expect(result.ok).to.equal(true);
      expect(result.key).to.equal(expected);
      expect(codec.serializeCell(result.doc)).to.equal(expected);
      expect(codec.inspectCell(storeCell(result.key)).key).to.equal(expected);
      expect(codec.inspectCell(input, { source: 'live' }).key, 'live').to.equal(expected);
    });
  });

  EQUIVALENT.forEach((group) => {
    it(`gives one schema-valid key to the equivalent inputs ${JSON.stringify(group)}`, () => {
      const results = group.map((input) => codec.inspectCell(input));
      expect(new Set(results.map(({ key }) => key)).size).to.equal(1);
      expect(() => results[0].doc.check()).to.not.throw();
      expect(codec.inspectCell(storeCell(results[0].key)).key).to.equal(results[0].key);
    });
  });

  it('keeps the NBSP as a character and accepts a detached element', () => {
    const { doc } = codec.inspectCell('<p>a&nbsp;b</p>');
    expect([...doc.textContent].map((char) => char.charCodeAt(0))).to.deep.equal([97, 160, 98]);
    expect(codec.inspectCell(element('<p><b>B</b></p>')).key).to.equal('<p><strong>B</strong></p>');
  });

  it('builds the outgoing fragment in DA mark rank in the requested document', () => {
    const target = document.implementation.createHTMLDocument('');
    const { doc } = codec.inspectCell('<p><a href="/g"><strong><em>x</em></strong></a> <a href="/g" title="T">l</a></p>');
    const cell = target.createElement('div');
    cell.append(codec.fragment(doc, target));
    expect(cell.innerHTML).to.equal('<p><em><strong><a href="/g">x</a></strong></em> <a href="/g" title="T">l</a></p>');
  });

  // Plain ProseMirror transactions: what Backspace and Shift+Enter leave before any plugin runs.
  const editing = (html) => deps.wrapper.EditorState.create({ doc: codec.inspectCell(html).doc }).tr;
  [
    ['em', () => schema.marks.em.create(), '<em>w </em>', '<em>bold</em>'],
    ['strong', () => schema.marks.strong.create(), '<strong>w </strong>', '<strong>bold</strong>'],
    ['link', () => schema.marks.link.create({ href: '/x' }), '<a href="/x">w </a>', '<a href="/x">bold</a>'],
  ].forEach(([name, mark, word, bold]) => {
    it(`serializes ${name} edits as DA stores them: deleting a word with a trailing space, a space after a break`, () => {
      const deleting = editing(`<p>a ${word}b</p>`);
      const { from, to } = find(deleting.doc, 'w');
      deleting.delete(from, to);
      expect(codec.serializeCell(deleting.doc)).to.equal(storeCell(`<p>a ${word.replace('w ', ' ')}b</p>`)).and.equal('<p>a b</p>');

      const typed = ' Second ';
      const breaking = editing('<p>One</p>');
      const end = find(breaking.doc, 'One').to;
      breaking.insert(end, schema.nodes.hard_break.create()).insertText(typed, end + 1)
        .insert(end + 1 + typed.length, schema.text('bold', [mark()]));
      const out = codec.serializeCell(breaking.doc);
      expect(out).to.equal(storeCell(`<p>One<br>${typed}${bold}</p>`)).and.equal(`<p>One<br>Second ${bold}</p>`);
      expect(codec.inspectCell(out).ok).to.equal(true);
    });
  });
});

describe('rich codec: loss boundary', () => {
  LOSSY.forEach(([name, input]) => {
    it(`refuses ${name} without echoing authored content`, () => {
      const result = codec.inspectCell(input);
      expect(result).to.deep.equal({ ok: false });
    });
  });

  it('refuses every cell when DA\'s conversion changes content', () => {
    let calls = 0;
    const grow = (convert) => (...args) => {
      const out = convert(...args);
      calls += 1;
      const extra = out.type.schema.nodes.paragraph.create(null, out.type.schema.text(`drift ${calls}`));
      return out.copy(out.content.append(wrapper.Fragment.from(extra)));
    };
    const unstable = {
      ...deps,
      wrapper: { ...deps.wrapper, yDocToProsemirror: grow(wrapper.yDocToProsemirror) },
      parser: { ...deps.parser, yDocToProsemirror: grow(parser.yDocToProsemirror) },
    };
    const result = createRichCodec(unstable).inspectCell('<p>a</p>');
    expect(calls, 'normalization runs the DA Y round trip').to.be.greaterThan(0);
    expect(result.ok).to.equal(false);
  });
});

describe('rich codec: live and stored sources', () => {
  LIVE.forEach(([name, input, expected]) => {
    it(`cleans ${name} only for live input`, () => {
      expect(codec.inspectCell(input, { source: 'live' })).to.include({ ok: true, key: expected });
      expect(codec.inspectCell(input).ok, 'stored is the default').to.equal(false);
    });
  });

  LIVE_LOSSY.forEach(([name, input]) => {
    it(`keeps ${name} for the audit instead of erasing it`, () => {
      expect(codec.inspectCell(input, { source: 'live' }).ok).to.equal(false);
    });
  });

  it('cleans a live element without mutating it, including DA image instrumentation', () => {
    const source = element(LIVE[0][1]);
    expect(codec.inspectCell(source, { source: 'live' }).key).to.equal(LIVE[0][2]);
    expect(source.innerHTML).to.equal(LIVE[0][1]);
    const plain = codec.inspectCell('<p><img src="/m.png" alt="A"></p>', { source: 'live' });
    const live = codec.inspectCell('<p><img src="/m.png" alt="A" data-image-index="5" data-image-version="3"></p>', { source: 'live' });
    expect({ ok: live.ok, key: live.key }).to.deep.equal({ ok: plain.ok, key: plain.key });
  });
});
