import { expect } from '@esm-bundle/chai';
import {
  buildBlockFieldDefinitions, resolveBlockFields, isMultiBlockConfigured,
  processBlockOptions, EditorSession, linkPair, sameTarget, blockFieldStructure, resolveFieldOptions,
  richProjection,
} from '../../../tools/block-editor/fields.js';
import {
  matchFieldCount, mapBlockRows, planRowInsertion, planRowRemoval,
} from '../../../tools/block-editor/rows.js';
import { describeBlock } from '../../../tools/block-editor/document.js';

const blockTarget = { attribute: 'data-block-index', index: 10 };
const target = { ...blockTarget, rowIndex: 0, cellIndex: 0, fieldIndex: 0 };
const text = (value = 'Hello', extra = {}) => ({ type: 'text', value, readOnly: false, multiline: false, target, ...extra });
const row = (...fields) => ({ cells: [{ fields, colspan: 1, rowspan: 1 }] });
function metadata(html) {
  const table = document.createElement('table');
  table.innerHTML = html;
  return table;
}
const match = (rows, html) => ({
  template: { name: 'Cards', variant: '', rows },
  item: { fields: metadata(html) },
});
const schema = '<tr><td>Fields</td></tr><tr><td><p>Title</p></td></tr>';
async function richCodec() {
  const { loadDaDeps } = await import('../../../tools/block-editor/rich/da-deps.js');
  const { createRichCodec } = await import('../../../tools/block-editor/rich/codec.js');
  return createRichCodec(await loadDaDeps());
}

describe('block editor metadata and source-faithful sidecars', () => {
  it('maps metadata labels and opaque targets without calculating offsets', () => {
    const definitions = buildBlockFieldDefinitions(match([row(text())], schema));
    const [field] = resolveBlockFields({ rows: [row(text())] }, definitions);
    expect(field.label).to.equal('Title');
    expect(field.target).to.equal(target);
    expect(field.value).to.equal('Hello');
  });
  it('keeps IGNORE positions and allows trailing current-page content', () => {
    const definitions = buildBlockFieldDefinitions(match([row(text('Key'), text('Value'))],
      '<tr><td>Fields</td></tr><tr><td><p>IGNORE</p><p>Value</p></td></tr>'));
    const [field] = resolveBlockFields({ rows: [row(text('Key'), text('Value'), text('Extra'))] }, definitions);
    expect(definitions).to.have.length(1);
    expect(field.fieldIndex).to.equal(1);
    expect(field.value).to.equal('Value');
    expect(field.error).to.equal('');
  });
  it('omits only redundant empty spacer fields around image-only content', () => {
    const image = { type: 'image', value: '/image.png', target, alt: 'Alt' };
    expect(matchFieldCount([text(''), image, text('')], 1)).to.deep.equal([image]);
    expect(matchFieldCount([text(''), text('content')], 1)).to.have.length(2);
  });
  it('rejects malformed metadata headers and label counts', () => {
    expect(() => buildBlockFieldDefinitions(match([row(text())], '<tr><td>Wrong</td></tr>'))).to.throw('Fields header');
    expect(() => buildBlockFieldDefinitions(match([row(text())],
      '<tr><td>Fields</td></tr><tr><td><p>One</p><p>Two</p></td></tr>'))).to.throw('names');
  });
  it('requires all rows for ordinary blocks', () => {
    expect(() => buildBlockFieldDefinitions(match([row(text()), row(text())], schema))).to.throw('rows');
  });
  it('requires exactly one shared schema row for configured multi blocks', () => {
    const definitions = buildBlockFieldDefinitions(match([row(text()), row(text())], schema), { multi: true });
    const secondTarget = { ...target, rowIndex: 1 };
    const [field] = resolveBlockFields({ rows: [row(text()), row(text('Second', { target: secondTarget }))] },
      definitions, { itemIndex: 1 });
    expect(field.value).to.equal('Second');
    expect(field.target).to.equal(secondTarget);
    expect(field.itemIndex).to.equal(1);
    expect(() => buildBlockFieldDefinitions(match([row(text()), row(text())],
      `${schema}<tr><td>Second</td></tr>`), { multi: true })).to.throw('exactly two rows');
  });
  it('disables shape mismatches instead of guessing another target', () => {
    const definitions = buildBlockFieldDefinitions(match([row(text())], schema));
    const [field] = resolveBlockFields({ rows: [row({ ...text(), type: 'image' })] }, definitions);
    expect(field.target).to.equal(null);
    expect(field.readOnly).to.equal(true);
    expect(field.error).to.include('structure');
  });
  it('preserves read-only, link, list item and multiline flags from the host', () => {
    const list = {
      type: 'list', value: 'Item', target, items: [
        text('Item', { readOnly: true, href: '/item', multiline: true }),
      ],
    };
    const definitions = buildBlockFieldDefinitions(match([row(list)], schema));
    const [field] = resolveBlockFields({ rows: [row(list)] }, definitions);
    expect(field.items[0]).to.include({ readOnly: true, href: '/item', multiline: true, label: 'Item 1' });
    expect(field.items[0].target).to.equal(target);
  });
  it('does not infer multi blocks from names or row counts', () => {
    expect(isMultiBlockConfigured([], 'cards')).to.equal(false);
    expect(isMultiBlockConfigured([{ block: 'CARDS', property: ' Multi ' }], 'cards')).to.equal(true);
  });
  it('merges All options without overwriting block-specific choices', () => {
    const options = processBlockOptions([
      { blocks: 'all', key: 'Color', values: 'Red=red|Blue=blue' },
      { blocks: 'cards, hero', key: 'Size', values: 'Large=lg' },
      { blocks: 'cards', key: 'Color', values: 'Green=green' },
    ]);
    expect(options.get('Cards').get('color')).to.deep.equal([{ title: 'Green', value: 'green' }]);
    expect(options.get('hero').get('color')).to.have.length(2);
    expect(options.get('unknown').get('color')).to.have.length(2);
  });
  it('matches selected blocks only by existing attribute and index', () => {
    expect(sameTarget(blockTarget, { ...blockTarget })).to.equal(true);
    expect(sameTarget(blockTarget, { ...blockTarget, index: 11 })).to.equal(false);
    expect(sameTarget(blockTarget, null)).to.equal(false);
  });
});

describe('block template matching structure', () => {
  const image = { type: 'image', value: '/image.png', target };
  const list = { type: 'list', items: [text('Item')], target };
  const original = () => ({ rows: [row(text(), image), row(text('Second'))] });

  for (const [name, change] of [
    ['row count', (block) => block.rows.pop()],
    ['cell count', (block) => block.rows[0].cells.push({ fields: [text()] })],
    ['field count', (block) => block.rows[0].cells[0].fields.push(text('Extra'))],
    ['field order', (block) => block.rows[0].cells[0].fields.reverse()],
    ['field type', (block) => { block.rows[0].cells[0].fields[1] = list; }],
  ]) {
    it(`detects changes to ${name}`, () => {
      const before = original();
      const after = structuredClone(before);
      change(after);
      expect(blockFieldStructure(after)).not.to.equal(blockFieldStructure(before));
    });
  }

  it('ignores values, field targets, formatting, links, lists, and read-only state', () => {
    const before = { rows: [row(text(), image, list)] };
    const after = structuredClone(before);
    Object.assign(after.rows[0].cells[0].fields[0], {
      value: '', href: '/new', tagName: 'H2', multiline: true, readOnly: true, target: { index: 99 },
    });
    after.rows[0].cells[0].fields[1].value = '/other.png';
    after.rows[0].cells[0].fields[2].items.push(text('Another item'));
    after.rows[0].cells[0].colspan = 2;
    expect(blockFieldStructure(after)).to.equal(blockFieldStructure(before));
  });

  it('tracks text emptiness only when it changes image-spacer matching', () => {
    const empty = { rows: [row(text(''), image, text(''))] };
    const filled = { rows: [row(text('Caption'), image, text(''))] };
    expect(blockFieldStructure(empty)).not.to.equal(blockFieldStructure(filled));
    expect(blockFieldStructure({ rows: [row(text(''))] }))
      .to.equal(blockFieldStructure({ rows: [row(text('Content'))] }));
    expect(blockFieldStructure({ rows: [row(text(''), image, list)] }))
      .to.equal(blockFieldStructure({ rows: [row(text('Content'), image, list)] }));
  });

  it('tracks only the first item for multi blocks', () => {
    const before = original();
    const after = original();
    after.rows[1] = row(image);
    after.rows.push(row(list));
    expect(blockFieldStructure(after, { multi: true })).to.equal(blockFieldStructure(before, { multi: true }));
    after.rows.reverse();
    expect(blockFieldStructure(after, { multi: true })).not.to.equal(blockFieldStructure(before, { multi: true }));
  });

  it('handles empty blocks and removed selections', () => {
    expect(blockFieldStructure(null)).to.equal(blockFieldStructure({ rows: [] }));
    expect(blockFieldStructure(null)).not.to.equal(blockFieldStructure(original()));
  });
});

describe('revision-bound draft lifecycle', () => {
  let session;
  beforeEach(() => {
    session = new EditorSession();
    session.receive({ documentId: 'doc', revision: 1 });
  });

  describe('field-aware draft rebasing', () => {
    const state = (revision = 1, values = [['Title', 'Caption']]) => ({
      documentId: 'doc',
      revision,
      liveBlockSignature: `block-${revision}`,
      editable: true,
      selectedBlock: blockTarget,
      blocks: [{
        name: 'Cards',
        variant: '',
        target: blockTarget,
        rows: values.map((entries, rowIndex) => row(...entries.map((value, fieldIndex) => text(value, {
          tagName: 'P', target: { ...target, rowIndex, fieldIndex },
        })))),
      }],
    });
    const at = (snapshot, rowIndex = 0, fieldIndex = 0) => (
      snapshot.blocks[0].rows[rowIndex].cells[0].fields[fieldIndex]
    );
    let session;
    let original;
    let field;
    beforeEach(() => {
      session = new EditorSession();
      original = state();
      session.receive(original);
      field = at(original);
      session.draft(field, 'value', 'Typing');
    });

    it('rebases an unchanged field onto the latest document and block revision', () => {
      session.receive(state(2, [['Title', 'Remote caption']]));
      const edit = session.edit(field, 'value', 'Typing');
      expect(edit.conflict).to.equal(false);
      expect(edit.request.revision).to.equal(2);
      expect(edit.request.liveBlockSignature).to.equal('block-2');
      expect(edit.request).not.to.have.property('snapshot');
      expect(session.value(field, 'value')).to.equal('Typing');
    });

    it('keeps link and label baselines independent', () => {
      field.href = '/old';
      session.drafts.clear();
      session.draft(field, 'value', 'Typing');
      session.draft(field, 'href', '/mine');
      const next = state(2);
      at(next).href = '/remote';
      session.receive(next);
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(false);
      expect(session.edit(field, 'href', '/mine').conflict).to.equal(true);
    });

    it('does not rebase a genuine same-field conflict', () => {
      session.receive(state(2, [['Remote title', 'Caption']]));
      const edit = session.edit(field, 'value', 'Typing');
      expect(edit.conflict).to.equal(true);
      expect(edit.request.revision).to.equal(1);
      expect(session.value(at(session.snapshot), 'value')).to.equal('Typing');
    });

    it('rejects a stale field descriptor even if its value still matches', () => {
      session.drafts.clear();
      const next = state(2);
      at(next).tagName = 'H2';
      session.receive(next);
      session.draft(field, 'value', 'Typing');
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(true);
    });

    for (const [name, change] of [
      ['removed fields', (next) => next.blocks[0].rows[0].cells[0].fields.shift()],
      ['inserted rows', (next) => next.blocks[0].rows.push(row(text('Added')))],
      ['changed markup', (next) => { at(next).tagName = 'H2'; }],
      ['changed variants', (next) => { next.blocks[0].variant = 'compact'; }],
      ['changed selection', (next) => { next.selectedBlock = null; }],
      ['read-only documents', (next) => { next.editable = false; }],
      ['read-only fields', (next) => { at(next).readOnly = true; }],
      ['changed cell spans', (next) => { next.blocks[0].rows[0].cells[0].colspan = 2; }],
    ]) {
      it(`preserves drafts instead of rebasing across ${name}`, () => {
        const next = state(2);
        change(next);
        session.receive(next);
        expect(session.edit(field, 'value', 'Typing').conflict).to.equal(true);
        expect(session.value(field, 'value')).to.equal('Typing');
      });
    }

    it('rejects reordered rows even when the focused values are identical', () => {
      original = state(1, [['Shared', 'First'], ['Shared', 'Second']]);
      session.receive(original);
      session.drafts.clear();
      field = at(original);
      session.draft(field, 'value', 'Typing');
      session.receive(state(2, [['Shared', 'Second'], ['Shared', 'First']]));
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(true);
    });

    it('rejects swapped links with identical labels', () => {
      original = state(1, [['Shared', 'Shared']]);
      at(original).href = '/first';
      at(original, 0, 1).href = '/second';
      session.receive(original);
      session.drafts.clear();
      field = at(original);
      session.draft(field, 'value', 'Typing');
      const next = state(2, [['Shared', 'Shared']]);
      at(next).href = '/second';
      at(next, 0, 1).href = '/first';
      session.receive(next);
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(true);
    });

    it('rejects ambiguous changes to several unkeyed rows of the same shape', () => {
      original = state(1, [['Shared', 'First'], ['Shared', 'Second']]);
      session.receive(original);
      session.drafts.clear();
      field = at(original);
      session.draft(field, 'value', 'Typing');
      session.receive(state(2, [['Shared', 'Changed first'], ['Shared', 'Changed second']]));
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(true);
    });

    it('preserves newer typing in the same field across its own acknowledgement', () => {
      const edit = session.edit(field, 'value', 'Typing');
      session.draft(field, 'value', 'More typing');
      session.receive(state(2, [['Typing', 'Caption']]));
      expect(session.acknowledge(edit, 'value', 'Typing', session.snapshot)).to.equal(true);
      expect(session.value(at(session.snapshot), 'value')).to.equal('More typing');
      const next = session.edit(field, 'value', 'More typing');
      expect(next.conflict).to.equal(false);
      expect(next.request.revision).to.equal(2);
      session.receive(state(3, [['More typing', 'Caption']]));
      session.acknowledge(next, 'value', 'More typing', session.snapshot);
      expect(session.drafts.size).to.equal(0);
    });

    it('acknowledges a write against its exact reply, so a newer collaborator value is a conflict', () => {
      const edit = session.edit(field, 'value', 'Blue');
      session.draft(field, 'value', 'Green');
      const reply = state(2, [['Blue', 'Caption']]);
      session.receive(state(3, [['Yellow', 'Caption']]));
      expect(session.acknowledge(edit, 'value', 'Blue', reply)).to.equal(true);
      expect(session.edit(field, 'value', 'Green').conflict).to.equal(true);
    });

    it('can restore the original value after an acknowledged intermediate edit', () => {
      const edit = session.edit(field, 'value', 'Typing');
      session.draft(field, 'value', 'Title');
      session.receive(state(2, [['Typing', 'Caption']]));
      session.acknowledge(edit, 'value', 'Typing', session.snapshot);
      expect(session.edit(field, 'value', 'Title').request.revision).to.equal(2);
    });

    it('advances other pending drafts after each own edit, including across several similar rows', () => {
      original = state(1, [['Title', 'Caption'], ['Second title', 'Second caption']]);
      session.receive(original);
      session.drafts.clear();
      const title = at(original);
      const caption = at(original, 0, 1);
      const secondTitle = at(original, 1);
      session.draft(title, 'value', 'New title');
      const first = session.edit(title, 'value', 'New title');
      const captionKey = session.draft(caption, 'value', 'Typing caption');
      session.draft(secondTitle, 'value', 'New second title');
      session.receive(state(2, [['New title', 'Caption'], ['Second title', 'Second caption']]));
      session.acknowledge(first, 'value', 'New title', session.snapshot);
      expect(session.drafts.get(captionKey).revision).to.equal(2);
      const second = session.edit(secondTitle, 'value', 'New second title');
      session.receive(state(3, [['New title', 'Caption'], ['New second title', 'Second caption']]));
      session.acknowledge(second, 'value', 'New second title', session.snapshot);
      expect(session.drafts.get(captionKey).revision).to.equal(3);
      expect(session.edit(caption, 'value', 'Typing caption').conflict).to.equal(false);
    });

    it('uses the known own edit when a label becomes identical to a neighbouring link', () => {
      original = state(1, [['First', 'Second']]);
      at(original).href = '/same';
      at(original, 0, 1).href = '/same';
      session.receive(original);
      session.drafts.clear();
      field = at(original);
      session.draft(field, 'value', 'Second');
      const edit = session.edit(field, 'value', 'Second');
      session.draft(field, 'href', '/new');
      const next = state(2, [['Second', 'Second']]);
      at(next).href = '/same';
      at(next, 0, 1).href = '/same';
      session.receive(next);
      expect(session.acknowledge(edit, 'value', 'Second', session.snapshot)).to.equal(true);
      const link = session.edit(field, 'href', '/new');
      expect(link.conflict).to.equal(false);
      expect(link.request.revision).to.equal(2);
    });

    it('does not treat an unrelated list insertion as a change to a text field', () => {
      const list = {
        type: 'list', tagName: 'UL', target: { ...target, fieldIndex: 1 },
        items: [text('Item', { target: { ...target, fieldIndex: 1, itemIndex: 0 } })],
      };
      original.blocks[0].rows[0].cells[0].fields[1] = list;
      const next = structuredClone(original);
      next.revision = 2;
      next.liveBlockSignature = 'block-2';
      next.blocks[0].rows[0].cells[0].fields[1].items.push(
        text('Added', { target: { ...target, fieldIndex: 1, itemIndex: 1 } }),
      );
      session.receive(next);
      expect(session.edit(field, 'value', 'Typing').conflict).to.equal(false);
    });

    it('treats a plain-text value stored differently from what was sent as a conflict', () => {
      const edit = session.edit(field, 'value', 'Typing ');
      session.draft(field, 'value', 'More typing');
      session.receive(state(2, [['Typing', 'Caption']]));
      expect(session.acknowledge(edit, 'value', 'Typing ', session.snapshot)).to.equal(false);
      expect(session.edit(field, 'value', 'More typing').conflict).to.equal(true);
      expect(session.value(field, 'value')).to.equal('More typing');
    });

    it('does not let an older no-op blur delete newer queued typing', () => {
      expect(session.edit(field, 'value', 'Title')).to.equal(null);
      expect(session.value(field, 'value')).to.equal('Typing');
    });
  });
  it('retains draft value and original revision across incoming transactions', () => {
    const field = text();
    session.draft(field, 'value', 'Typing');
    session.receive({ documentId: 'doc', revision: 2 });
    expect(session.value(text('Remote'), 'value')).to.equal('Typing');
    expect(session.edit(field, 'value', 'Typing').request.revision).to.equal(1);
  });
  it('keeps the original live block identity when the canvas changes during a draft', () => {
    const field = text();
    session.receive({ documentId: 'doc', revision: 1, liveBlockSignature: 'before' });
    session.draft(field, 'value', 'Typing');
    session.receive({ documentId: 'doc', revision: 1, liveBlockSignature: 'after' });
    expect(session.edit(field, 'value', 'Typing').request.liveBlockSignature).to.equal('before');
    expect(session.capture(target).liveBlockSignature).to.equal('after');
  });
  it('preserves typed link drafts independently from text drafts', () => {
    const field = text('Label', { href: '/old' });
    session.draft(field, 'href', '/new');
    expect(session.value(field, 'value')).to.equal('Label');
    expect(session.value(field, 'href')).to.equal('/new');
  });
  it('does not apply serialized identical blur values', () => {
    const field = text();
    session.draft(field, 'value', 'Hello');
    expect(session.edit(field, 'value', 'Hello')).to.equal(null);
    expect(session.drafts.size).to.equal(0);
  });
  it('does not carry targets or drafts into a different document', () => {
    session.draft(text(), 'value', 'Typing');
    session.receive({ documentId: 'other', revision: 1 });
    expect(session.drafts.size).to.equal(0);
    expect(session.capture(target).documentId).to.equal('other');
  });
});

describe('option lists for any field', () => {
  const choice = (title, value = title) => ({ title, value });
  const pick = (data, request) => resolveFieldOptions(processBlockOptions(data).get('Cards'), request);

  it('parses choices, skipping empty ones and rows with none so they never mask a usable list', () => {
    const options = processBlockOptions([
      { blocks: 'all', key: 'Size', values: 'S=s', type: 'radio' },
      { blocks: ' cards ', key: ' Color ', values: '  Red = r | | =xl |  Only= | = | Ratio=16=9' },
      { blocks: 'cards', key: 'Size', values: ' | = |' },
      { blocks: 'cards', key: 'Color', values: ' | ' },
      null,
    ]).get('cards');
    expect(options.get('color')).to.deep.equal([choice('Red', 'r'), choice('xl'), choice('Only'), choice('Ratio', '16=9')]);
    expect(resolveFieldOptions(options, { binding: 'Size' })).to.deep.equal({ values: [choice('S', 's')], optionDisplay: 'radio' });
  });

  it('takes values and display from the same winning row', () => {
    const rows = [
      { blocks: 'all', key: 'Size', values: 'A=a', type: 'radio' },
      { blocks: 'cards', key: 'Size', values: 'B=b', type: ' RADIO ' },
    ];
    expect(pick(rows, { binding: 'size' })).to.deep.equal({ values: [choice('B', 'b')], optionDisplay: 'radio' });
    expect(pick([...rows, { blocks: 'cards', key: 'Size', values: 'C=c', type: 'radios' }], { binding: 'size' }))
      .to.deep.equal({ values: [choice('C', 'c')], optionDisplay: 'select' });
  });

  it('binds by normalized key ahead of the 2-cell key and falls back when the binding has no choices', () => {
    const rows = [
      { blocks: 'cards', key: 'Shirt Size', values: 'S=s' },
      { blocks: 'cards', key: 'Color', values: 'Red=red', type: 'radio' },
    ];
    const cases = [
      [{ binding: ' shirt  SIZE ', optionKey: 'Color' }, 's', 'select'],
      [{ binding: 'shirt-size', type: 'radio' }, 's', 'radio'],
      [{ binding: ' ', optionKey: 'Color', type: 'select' }, 'red', 'select'],
      [{ binding: 'Nope', optionKey: 'Color', type: 'select' }, 'red', 'radio'],
    ];
    cases.forEach(([request, value, optionDisplay]) => {
      const { values, optionDisplay: display } = pick(rows, request);
      expect([values[0].value, display], JSON.stringify(request)).to.deep.equal([value, optionDisplay]);
    });
    const none = { values: undefined, optionDisplay: '' };
    expect(pick(rows, { binding: 'Nope' })).to.deep.equal(none);
    expect(resolveFieldOptions(undefined, { optionKey: 'Color' })).to.deep.equal(none);
    expect(resolveFieldOptions(new Map([['color', []]]), { optionKey: 'Color' })).to.deep.equal(none);
  });
});

describe('block editor optional rows', () => {
  const cells = (entry) => (Array.isArray(entry) ? entry : [entry]);
  const trs = (rows) => rows.map((entry) => `<tr>${cells(entry).map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('');
  const tableHtml = (rows, name = 'hero') => `<table><tr><td>${name}</td></tr>${trs(rows)}</table>`;
  const page = (rows, name) => describeBlock({ html: tableHtml(rows, name) });
  const define = (templateRows, labels, optional, name) => buildBlockFieldDefinitions({
    template: page(templateRows, name),
    item: { fields: metadata(`<tr><td>Fields</td></tr>${trs(labels)}`) },
  }, { isOptional: (label) => optional.includes(label.toLowerCase()) });
  const sorted = (set) => [...set].sort((a, b) => a - b);
  const rowMap = (rows, definitions = hero()) => {
    const map = mapBlockRows(page(rows), definitions);
    return [Object.fromEntries(map.bindings), sorted(map.absent), sorted(map.invalid), sorted(map.extras)];
  };
  const picture = '<picture><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></picture>';
  const lossy = 'Do not <a href="/scale">scale</a> images';
  const HERO = ['<h1>Headline</h1>', ['scale', '1'], ['theme color', 'dark'], ['align', 'left']];
  const HERO_FIELDS = ['Headline', ['IGNORE', 'Scale'], ['', 'Theme'], ['IGNORE', 'Align']];
  const hero = () => define(HERO, HERO_FIELDS, ['scale', 'theme']);

  it('maps keyed and positional template rows to page rows', () => {
    const cases = [
      ['complete', ['<h1>H</h1>', ['scale', '2'], ['theme color', 'x'], ['align', 'c']], [{ 0: 0, 1: 1, 2: 2, 3: 3 }, [], [], []]],
      ['reordered keys', ['<h1>H</h1>', ['align', 'c'], ['scale', '2']], [{ 0: 0, 1: 2, 3: 1 }, [2], [], []]],
      ['normalized keys', ['<h1>H</h1>', ['  Theme \n COLOR ', 'x'], ['ALIGN', 'c']], [{ 0: 0, 2: 1, 3: 2 }, [1], [], []]],
      ['punctuated key', ['<h1>H</h1>', ['theme-color', 'x'], ['align', 'c']], [{ 0: 0, 3: 2 }, [1, 2], [], [1]]],
      ['"key: value" line', ['<h1>H</h1>', ['align', 'c'], '<p>scale: 2</p>'], [{ 0: 0, 3: 1 }, [1, 2], [], [2]]],
      ['other shape', ['<h1>H</h1>', ['a', 'b', 'c'], ['align', 'c']], [{ 0: 0, 3: 2 }, [1, 2], [], [1]]],
      ['missing required key', ['<h1>H</h1>', ['scale', '2']], [{ 0: 0, 1: 1 }, [2], [3], []]],
      ['duplicate key', ['<h1>H</h1>', ['scale', '1'], ['Scale', '2'], ['align', 'c']], [{ 0: 0, 1: 1, 3: 3 }, [2], [], [2]]],
      ['malformed first', ['<h1>H</h1>', ['scale', picture], ['scale', '2'], ['align', 'c']],
        [{ 0: 0, 1: 1, 3: 3 }, [2], [], [2]]],
      ['key cell around a link', ['<h1>H</h1>', [lossy, 'x'], ['align', 'c']], [{ 0: 0, 3: 2 }, [1, 2], [], [1]]],
    ];
    cases.forEach(([name, rows, expected]) => expect(rowMap(rows), name).to.deep.equal(expected));
  });

  it('aligns positional rows only when exactly one binding is best, around keyed and required anchors', () => {
    const paragraphs = define(['<p>I</p>', '<p>B</p>', '<p>N</p>'], ['Intro', 'Body', 'Note'], ['intro', 'note']);
    const local = define(['<p>I</p>', '<p>N</p>', ['align', 'l'], '<p>C</p>'],
      ['Intro', 'Note', ['IGNORE', 'Align'], 'Caption'], ['intro', 'note']);
    const anchored = define(['<p>1</p>', '<p>2</p>', ['L', 'V'], picture],
      ['First', 'Second', ['Pair label', 'Pair'], 'Photo'], ['first', 'second']);
    const displacing = define(['<p>A</p>', ['b', 'B'], ['1', '2', '3']], ['A', ['B type', 'B'], ['C1', 'C2', 'C3']], ['b']);
    const skips = define(['<p>A</p>', ['b', 'B']], ['A', ['B type', 'B']], ['a']);
    const authorable = define(['<h1>H</h1>', ['Size', 'L'], ['align', 'l']],
      ['Headline', ['Size label', 'Size'], ['IGNORE', 'Align']], ['size']);
    const templatedLink = define(['<h1>H</h1>', [lossy, '1'], ['align', 'l']],
      ['Headline', ['IGNORE', 'Scale'], ['IGNORE', 'Align']], ['scale']);
    const cases = [
      [paragraphs, ['<p>a</p>', '<p>b</p>'], [{}, [], [0, 1, 2], [0, 1]]],
      [paragraphs, ['<p>only</p>'], [{ 1: 0 }, [0, 2], [], []]],
      [local, ['<p>x</p>', ['align', 'c'], '<p>c</p>'], [{ 2: 1, 3: 2 }, [], [0, 1], [0]]],
      [anchored, ['<p>x</p>', ['N', 'A'], picture], [{ 2: 1, 3: 2 }, [], [0, 1], [0]]],
      [displacing, [['x', 'y'], '<p>a</p>', ['p', 'q', 'r']], [{ 0: 1, 2: 2 }, [1], [], [0]]],
      [skips, [['x', 'y', 'z'], ['c', 'd']], [{ 1: 1 }, [0], [], [0]]],
      [authorable, ['<h1>H</h1>', ['Weight', 'B'], ['align', 'l']], [{ 0: 0, 1: 1, 2: 2 }, [], [], []]],
      [authorable, ['<h1>H</h1>', ['align', 'l'], ['Size', 'L']], [{ 0: 0, 2: 1 }, [1], [], [2]]],
      [templatedLink, ['<h1>H</h1>', [lossy, '2'], ['align', 'l']], [{ 0: 0, 1: 1, 2: 2 }, [], [], []]],
    ];
    cases.forEach(([definitions, rows, expected], index) => expect(rowMap(rows, definitions), `${index}`)
      .to.deep.equal(expected));
  });

  it('isolates duplicate template keys and keeps Form intro and disclaimer slots apart', () => {
    const duplicated = define(['<h1>H</h1>', ['scale', '1'], ['scale', '2'], ['align', 'l']],
      ['Headline', ['IGNORE', 'Scale'], ['IGNORE', 'Scale two'], ['IGNORE', 'Align']], ['scale', 'scale two']);
    expect(rowMap(['<h1>H</h1>', ['scale', '5'], ['align', 'l']], duplicated))
      .to.deep.equal([{ 0: 0, 3: 2 }, [], [1, 2], [1]]);
    const form = define(['<p>Intro</p>', ['text', 'Name', 'req'], ['email', 'Email', 'req'], '<p>Fine</p>'],
      ['Intro', ['Name type', 'Name', 'Name rule'], ['Email type', 'Email', 'Email rule'], 'Disclaimer'],
      ['intro', 'disclaimer'], 'form');
    const [intro, name, email, fine] = ['<p>Hi</p>', ['text', 'N', 'y'], ['email', 'E', 'n'], '<p>F</p>'];
    expect(rowMap([name, email], form)).to.deep.equal([{ 1: 0, 2: 1 }, [0, 3], [], []]);
    expect(rowMap([intro, name, email], form)).to.deep.equal([{ 0: 0, 1: 1, 2: 2 }, [3], [], []]);
    expect(rowMap([name, email, fine], form)).to.deep.equal([{ 1: 0, 2: 1, 3: 2 }, [0], [], []]);
  });

  it('resolves fields to their mapped page rows and marks unmatched rows read-only', () => {
    const fields = resolveBlockFields(page(['<h1>Big</h1>', ['align', 'center'], ['scale', '2']]), hero());
    expect(fields.map(({ label, value, pageRowIndex, rowIndex }) => [label, value, pageRowIndex, rowIndex]))
      .to.deep.equal([['Headline', 'Big', 0, 0], ['Scale', '2', 2, 1], ['Align', 'center', 1, 3]]);
    expect(fields[1].target).to.include({ rowIndex: 2, cellIndex: 1 });
    const [, missing] = resolveBlockFields(page(['<h1>H</h1>', ['scale', '2']]), hero()).filter((f) => f.label !== 'Scale');
    expect(missing).to.include({ label: 'Align', readOnly: true, target: null, rowStatus: 'invalid' });
    expect(missing.error).to.not.equal('');
  });

  it('maps a rich text row next to an optional row and keeps it editable', async () => {
    const { inspectCell } = await richCodec();
    const definitions = buildBlockFieldDefinitions({
      template: page(['<p>Body</p>', '<p>Note</p>']),
      item: { fields: metadata(`<tr><td>Fields</td></tr>${trs(['Body', 'Note'])}`) },
    }, { isOptional: (label) => label === 'Note', rich: (label) => label === 'Body' });
    [[['<p>Long <strong>story</strong></p>', '<p>Small print</p>'], { 0: 0, 1: 1 }, []], [['<p>Only</p>'], { 0: 0 }, [1]]]
      .forEach(([rows, bindings, absent]) => {
        expect(rowMap(rows, definitions)).to.deep.equal([bindings, absent, [], []]);
        const [body] = resolveBlockFields(page(rows), definitions, { rich: { ...richProjection(definitions), inspectCell } });
        expect(body).to.include({ type: 'richtext', readOnly: false, error: '' });
        expect(body.target).to.deep.equal({ attribute: 'source-block', index: 0, rowIndex: 0, cellIndex: 0 });
      });
  });

  it('compares a rich draft on the page row its optional row is bound to', async () => {
    const { inspectCell } = await richCodec();
    const definitions = buildBlockFieldDefinitions({
      template: page([['body', '<p>Text</p>'], ['theme', 'dark']]),
      item: { fields: metadata(`<tr><td>Fields</td></tr>${trs([['IGNORE', 'Body'], ['IGNORE', 'Theme']])}`) },
    }, { isOptional: (label) => label === 'Body', rich: (label) => label === 'Body' });
    const current = page([['theme', 'dark'], ['body', '<p>Text</p>']]);
    const session = new EditorSession();
    session.rich = { ...richProjection(definitions), inspectCell };
    session.receive({
      documentId: 'doc', revision: 1, editable: true, selectedBlock: current.target, blocks: [current],
    });
    const body = resolveBlockFields(current, definitions, { rich: session.rich }).find((field) => field.type === 'richtext');
    expect(body).to.include({ readOnly: false, value: '<p>Text</p>' });
    session.draft(body, 'value', '<p>New</p>');
    expect(session.edit(body, 'value', '<p>New</p>').conflict).to.equal(false);
  });

  it('stays inactive for multi items, IGNORE-only optional labels and non-optional templates', () => {
    const match = { template: page(HERO), item: { fields: metadata(`<tr><td>Fields</td></tr>${trs(HERO_FIELDS)}`) } };
    const legacy = buildBlockFieldDefinitions(match);
    const short = page(['<h1>H</h1>', ['align', 'left']]);
    [() => false, (label) => !label || label === 'IGNORE'].forEach((isOptional) => {
      const definitions = buildBlockFieldDefinitions(match, { isOptional });
      expect(definitions).to.deep.equal(legacy);
      expect(mapBlockRows(short, definitions)).to.equal(null);
      expect(resolveBlockFields(short, definitions)).to.deep.equal(resolveBlockFields(short, legacy));
    });
    const cards = { template: page(['<p>1</p>', '<p>2</p>'], 'cards'), item: { fields: metadata('<tr><td>Fields</td></tr><tr><td>Title</td></tr>') } };
    expect(mapBlockRows(page(['<p>1</p>'], 'cards'), buildBlockFieldDefinitions(cards, { multi: true, isOptional: () => true })))
      .to.equal(null);
  });

  it('plans Remove and Add only when every other binding stays the same', () => {
    const optionalBody = define(['<p>S</p>', '<p>B</p>', '<p>F</p>'], ['Subtitle', 'Body', 'Footer'], ['subtitle', 'body']);
    const ambiguous = page(['<p>s</p>', '<p>b</p>', '<p>f</p>']);
    [0, 1, 2].forEach((index) => expect(planRowRemoval(ambiguous, optionalBody, index), `${index}`).to.equal(null));
    expect(planRowRemoval(page(['<h1>H</h1>', ['align', 'c'], ['scale', '2']]), hero(), 1)).to.equal(2);
    expect(planRowRemoval(page(['<h1>H</h1>', [lossy, 'x'], ['align', 'c']]), hero(), 1)).to.equal(null);
    expect(planRowInsertion(page(['<h1>H</h1>', ['align', 'c']]), hero(), 2))
      .to.deep.equal({ templateIndex: 2, index: 1, append: false });

    const labelled = define([['Custom', 'Example'], ['theme', 'dark']], [['Label', 'Copy'], ['IGNORE', 'Theme']], ['label']);
    const themed = page([['theme', 'existing']]);
    const withDefault = (value) => ({ defaultFor: (label) => (label === 'Label' ? value : undefined) });
    expect(planRowInsertion(themed, labelled, 0, withDefault('Size'))).to.deep.equal({ templateIndex: 0, index: 0, append: false });
    expect(planRowInsertion(themed, labelled, 0, withDefault('Theme ')), 'default would steal a key').to.equal(null);
  });

  it('adds normalized two-cell row keys to the structure only on request', () => {
    const base = page(['<h1>H</h1>', ['scale', '1']]);
    const keyed = (rows) => blockFieldStructure(page(rows), { includeRowKeys: true });
    expect(blockFieldStructure(page(['<h1>H</h1>', ['size', '1']]))).to.equal(blockFieldStructure(base));
    expect(keyed(['<h1>Other</h1>', ['  SCALE ', '2']])).to.equal(keyed(['<h1>H</h1>', ['scale', '1']]));
    expect(keyed(['<h1>H</h1>', ['size', '1']])).to.not.equal(keyed(['<h1>H</h1>', ['scale', '1']]));
  });
});

describe('rich text fields (v2)', () => {
  const tableHtml = (rows) => `<table><tr><td>Hero</td></tr>${rows.map((cell) => `<tr><td>${cell}</td></tr>`).join('')}</table>`;
  const block = (...cells) => describeBlock({ html: tableHtml(cells), index: 0 });
  const definitionsFor = (options = {}) => buildBlockFieldDefinitions({
    template: block('<p>Body</p>', '<p>Note</p>'),
    item: { fields: metadata('<tr><td>Fields</td></tr><tr><td>Body</td></tr><tr><td>Note</td></tr>') },
  }, { rich: (label) => label === 'Body', ...options });
  const sent = '<p><strong>xy</strong></p>';
  const typed = '<p><strong>xyz</strong></p>';
  let codec;
  const richFor = (definitions) => ({ ...richProjection(definitions), inspectCell: codec.inspectCell });
  const body = (definitions, current, rich) => resolveBlockFields(current, definitions, rich ? { rich } : undefined)
    .find((field) => field.type === 'richtext');

  before(async () => { codec = await richCodec(); });

  [['unmapped', {}], ['mapped', { isOptional: (label) => label === 'Note' }]].forEach(([path, options]) => {
    [
      ['an unparsed field read-only, hiding raw HTML', '<p><b>Raw</b></p>', false, { readOnly: true, value: '' }],
      ['a ready field to its canonical key', '<p><strong><em>Long</em></strong> <b>story</b></p>', true,
        { readOnly: false, value: '<p><em><strong>Long</strong></em> <strong>story</strong></p>', error: '' }],
      ['a cell it cannot preserve read-only with a reason', '<p><span class="SECRET">a</span></p>', true, { readOnly: true }],
    ].forEach(([name, html, parsed, expected]) => {
      it(`resolves ${name} (${path})`, () => {
        const definitions = definitionsFor(options);
        const field = body(definitions, block(html, '<p>n</p>'), parsed && richFor(definitions));
        expect(field).to.include(expected);
        expect(field.target).to.include({ rowIndex: 0, cellIndex: 0 });
        if (!parsed) expect(field.value).to.not.equal(html);
        if (expected.readOnly && parsed) expect(field.reason).to.be.a('string').and.not.equal('').and.not.include('SECRET');
      });
    });
  });

  describe('drafts and acknowledgement', () => {
    let definitions;
    let session;
    let field;
    let edit;
    const snapshot = (revision, html, documentId = 'doc') => {
      const current = block(html, '<p>n</p>');
      return {
        documentId, revision, liveBlockSignature: `sig-${revision}`, editable: true, selectedBlock: current.target, blocks: [current],
      };
    };
    const ack = (html) => ({
      reply: snapshot(2, html),
      richAck: { sentKey: sent, received: codec.inspectCell(html, { source: 'live' }) },
    });
    const drafts = () => [...session.drafts.values()].map(({ value, base }) => ({ value, base }));

    beforeEach(() => {
      definitions = definitionsFor();
      session = new EditorSession();
      session.rich = richFor(definitions);
      const first = snapshot(1, '<p><strong>x</strong></p>');
      session.receive(first);
      field = body(definitions, first.blocks[0], session.rich);
      session.draft(field, 'value', sent);
    });

    [
      ['an equivalent remote update', '<p data-prose-index="1"><b>x</b></p>', false],
      ['a real remote change', '<p>someone else</p>', true],
    ].forEach(([name, html, conflict]) => {
      it(`sees ${name} as conflict: ${conflict}`, () => {
        session.receive(snapshot(2, html));
        expect(session.edit(field, 'value', sent).conflict).to.equal(conflict);
      });
    });

    it('clears the draft when the author types back to the base', () => {
      expect(session.edit(field, 'value', '<p><strong>x</strong></p>')).to.equal(null);
      expect(session.drafts.size).to.equal(0);
    });

    // [name, newer typing, live update before the reply, reply, acknowledged, drafts left, conflict on the next edit]
    [
      ['the exact reply', null, null, () => ack(sent), true, []],
      ['DA normalization of the reply', null, '<p data-prose-index="2"><b>xy</b></p>', () => ack('<p data-prose-index="2"><b>xy</b></p>'), true, []],
      ['the reply under newer typing', typed, null, () => ack(sent), true, [{ value: typed, base: sent }]],
      ['the exact A reply after a newer B live update', null, '<p>B from someone else</p>', () => ack(sent), true, [], false],
      ['the exact A reply after B, under newer typing', typed, '<p>B from someone else</p>', () => ack(sent), true, [{ value: typed, base: sent }], true],
      ['the exact A reply after a B that only normalizes it', typed, '<p data-prose-index="7"><b>xy</b></p>', () => ack(sent), true,
        [{ value: typed, base: sent }], false],
      ['an unreadable reply', null, null, () => ack('<p><font>xy</font></p>'), false, [{ value: sent, base: '<p><strong>x</strong></p>' }]],
    ].forEach(([name, newer, live, reply, acknowledged, left, conflict]) => {
      it(`${acknowledged ? 'acknowledges' : 'refuses'} ${name}`, () => {
        edit = session.edit(field, 'value', sent);
        if (newer) session.draft(field, 'value', newer);
        if (live) session.receive(snapshot(3, live));
        expect(session.acknowledgeRich(edit, reply())).to.equal(acknowledged);
        expect(drafts()).to.deep.equal(left);
        if (live) expect(session.snapshot.revision).to.equal(3);
        if (conflict === undefined) return;
        const latest = newer ? field : body(definitions, session.snapshot.blocks[0], session.rich);
        if (!newer) expect(latest).to.include({ value: live, readOnly: false });
        expect(session.edit(latest, 'value', newer ?? live.replace('</p>', '!</p>')).conflict).to.equal(conflict);
      });
    });
  });
});

// A-12: a link's href and button style are one draft value, so drafts tell styled siblings apart and a
// remote change to either is a conflict for a pending link edit.
describe('link pair drafts against real descriptors', () => {
  const snap = (revision, ...fields) => {
    const block = describeBlock({ html: `<table><tr><td>Cards</td></tr><tr><td>${fields.join('')}</td></tr></table>`, index: 10 });
    return {
      documentId: 'doc', revision, liveBlockSignature: `block-${revision}`, editable: true, selectedBlock: block.target, blocks: [block],
    };
  };
  const at = (snapshot, fieldIndex = 0) => snapshot.blocks[0].rows[0].cells[0].fields[fieldIndex];
  const STRONG = '<p><strong><a href="/same">Go</a></strong></p>';
  const EM = '<p><em><a href="/same">Go</a></em></p>';
  const PLAIN = '<p><a href="/same">Go</a></p>';
  let session;
  beforeEach(() => { session = new EditorSession(); });

  it('rebases a label draft only while siblings that differ only in button style stay in place', () => {
    [[[STRONG, EM], false], [[EM, STRONG], true]].forEach(([next, conflict]) => {
      session = new EditorSession();
      const original = snap(1, STRONG, EM);
      session.receive(original);
      session.draft(at(original), 'value', 'Typing');
      session.receive(snap(2, ...next));
      expect(session.edit(at(original), 'value', 'Typing').conflict).to.equal(conflict);
    });
  });

  it('treats a remote style or href change as a conflict for a pending link edit, but not for the label', () => {
    [STRONG, '<p><a href="/moved">Go</a></p>'].forEach((remote) => {
      session = new EditorSession();
      const original = snap(1, PLAIN);
      session.receive(original);
      session.draft(at(original), 'linkValue', linkPair('/same', 'em'));
      session.draft(at(original), 'value', 'Typing');
      session.receive(snap(2, remote));
      expect(session.edit(at(original), 'linkValue', linkPair('/same', 'em')).conflict, remote).to.equal(true);
      expect(session.edit(at(original), 'value', 'Typing').conflict, remote).to.equal(false);
    });
  });

  it('acknowledges its own pair from the exact reply, rebases a look-alike sibling and still sees a later remote change', () => {
    const original = snap(1, PLAIN, PLAIN);
    session.receive(original);
    session.draft(at(original), 'linkValue', linkPair('/same', 'strong'));
    session.draft(at(original, 1), 'linkValue', linkPair('/same', 'em'));
    const edit = session.edit(at(original), 'linkValue', linkPair('/same', 'strong'));
    expect(edit.conflict).to.equal(false);
    const reply = snap(2, STRONG, PLAIN);
    session.receive(reply);
    expect(session.acknowledge(edit, 'linkValue', linkPair('/same', 'strong'), reply)).to.equal(true);
    expect(session.edit(at(reply), 'linkValue', linkPair('/same', 'strong'))).to.equal(null);
    const sibling = session.edit(at(original, 1), 'linkValue', linkPair('/same', 'em'));
    expect([sibling.conflict, sibling.request.revision]).to.deep.equal([false, 2]);
    session.receive(snap(3, STRONG, STRONG));
    expect(session.edit(at(original, 1), 'linkValue', linkPair('/same', 'em')).conflict).to.equal(true);
  });

  it('keeps a link that cannot be a button out of style changes', () => {
    const original = snap(1, '<h3><a href="/same">Go</a></h3>', PLAIN);
    session.receive(original);
    session.draft(at(original), 'linkValue', linkPair('/new', null));
    session.receive(snap(2, '<h3><strong><a href="/same">Go</a></strong></h3>', PLAIN));
    const edit = session.edit(at(original), 'linkValue', linkPair('/new', null));
    expect([edit.conflict, edit.request.revision]).to.deep.equal([false, 2]);
    expect(at(session.snapshot).linkValue).to.equal(linkPair('/same', null));
  });
});
