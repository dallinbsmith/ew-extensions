import { expect } from '@esm-bundle/chai';
import {
  createDocumentActions, describeBlock, MAX_IMAGE_BYTES, modelTokenFields, modelVariantGroups, resolveModelFields,
} from '../../../tools/block-editor/document.js';
import { EditorSession, linkPair } from '../../../tools/block-editor/fields.js';
import { getTokenFields, hasToken, replaceTokens } from '../../../tools/block-editor/schema.js';
import { configureLibrary, loadBlockLibrary, resetBlockLibraryCache } from '../../../tools/block-editor/library.js';

describe('block editor without rich fields', () => {
  it('describes, edits and writes plain fields without loading DA', async () => {
    let live = '<main><div><div class="hero"><div><div><h1>Plain</h1></div></div></div></div></main>';
    const sendHTML = async (html, options) => {
      live = live.replace(/<div class="hero">.*<\/div><\/div><\/div><\/div>/, `${html}</div>`);
      return { ok: true, html: live, selection: { blockIndex: options.expected.blockIndex }, editable: true };
    };
    let snapshot;
    const actions = createDocumentActions({ project: { org: 'org', repo: 'site', path: '/page' }, capabilities: { sendHTMLReplace: 1 }, actions: { sendHTML } }, { onSnapshot: (next) => { snapshot = next; } });
    actions.receiveLiveDocument({ html: live, selection: { blockIndex: 0 }, editable: true });
    const { documentId, revision, liveBlockSignature, selectedBlock } = snapshot;
    await actions.applyChanges({
      documentId, revision, liveBlockSignature, changes: [{ type: 'setText', target: { ...selectedBlock, rowIndex: 0, cellIndex: 0, fieldIndex: 0 }, value: 'Still plain' }],
    });
    actions.dispose();
    expect(live).to.include('Still plain');
    expect(performance.getEntriesByType('resource').map(({ name }) => name).filter((name) => /da-parser|da-y-wrapper|\/block-editor\/rich\//.test(name))).to.deep.equal([]);
  });
});

describe('block editor live HTML replacement adapter', () => {
  const original = `<main><div><p>Keep outside content</p><div class="cards compact">
    <div><div><h3>Unique title</h3><p><a href="/old">Link label</a></p><ul><li>One</li><li>Two</li></ul><picture><img src="/media.png"></picture></div></div>
    <div><div><h3>Second title</h3></div></div></div>
    <div class="metadata"><div><div>Key</div><div>Value</div></div></div></div></main>`;
  let live;
  let sdk;
  let actions;
  let snapshots;
  let calls;
  let sourceReads;
  let resultError;

  beforeEach(() => {
    live = original;
    snapshots = [];
    calls = [];
    sourceReads = [];
    resultError = null;
    sdk = {
      project: { org: 'org', repo: 'site', path: '/page' },
      capabilities: { sendHTMLReplace: 1 },
      actions: {
        daFetch: async (url) => {
          // The saved-page read for dropped empty alts has its own log, so call counts stay about writes.
          if (url.includes('/source/')) {
            sourceReads.push(url);
            return new Response('', { status: 404 });
          }
          calls.push(['daFetch', url]);
          return new Response(JSON.stringify({ library: { data: [] } }));
        },
        sendHTML: async (html, options) => {
          calls.push(['sendHTML', html, options]);
          if (resultError) return { ok: false, error: resultError };
          if (options.expected.html !== live) return { ok: false, error: 'STALE_LIVE' };
          const doc = new DOMParser().parseFromString(live, 'text/html');
          const blocks = [...doc.querySelectorAll('main > div > div[class], main > div > table')]
            .filter((element) => !element.matches('.metadata'));
          const replacement = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild;
          blocks[options.expected.blockIndex].replaceWith(replacement);
          live = doc.querySelector('main').outerHTML;
          return { ok: true, html: live, selection: { blockIndex: options.expected.blockIndex }, editable: true };
        },
      },
    };
    actions = createDocumentActions(sdk, { onSnapshot: (snapshot) => snapshots.push(snapshot) });
  });
  afterEach(() => actions.dispose());
  const latest = () => snapshots[snapshots.length - 1];
  const select = (blockIndex = 0, html = live, editable = true) => (
    actions.receiveLiveDocument({ html, selection: { blockIndex }, editable })
  );
  const apply = (change, snapshot = latest()) => actions.applyChanges({
    documentId: snapshot.documentId, revision: snapshot.revision,
    liveBlockSignature: snapshot.liveBlockSignature, changes: [change],
  });
  const target = (extra = {}) => ({ ...latest().selectedBlock, rowIndex: 0, cellIndex: 0, fieldIndex: 0, ...extra });
  const imageFile = () => new File(['image'], 'photo.png', { type: 'image/png' });
  const imageRequest = () => ({
    documentId: latest().documentId, revision: latest().revision,
    liveBlockSignature: latest().liveBlockSignature, target: target({ fieldIndex: 3 }),
  });
  const serveUpload = (payload = { source: { contentUrl: 'https://content.da.live/org/site/.page/new.png' } }, status = 200) => {
    sdk.actions.daFetch = async (url, options) => {
      calls.push(['daFetch', url, options]);
      return new Response(JSON.stringify(payload), { status });
    };
  };
  const expectError = async (promise, code) => {
    let error;
    try { await promise; } catch (caught) { error = caught; }
    expect(error?.code).to.equal(code);
  };

  it('binds model selectors to source fields in model order, including separate image and link properties', () => {
    select();
    const fields = resolveModelFields(latest(), {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'alt', label: 'Alt', ew: { selector: 'img[alt]' } },
        { component: 'reference', name: 'image', label: 'Image', ew: { selector: 'img[src]' } },
        { component: 'text', name: 'destination', label: 'Destination', ew: { selector: 'a[href]' } },
        { component: 'text', name: 'link-text', label: 'Link text', ew: { selector: 'a' } },
        { component: 'textarea', name: 'title', label: 'Title', ew: { selector: ':scope > div:first-child h3' } },
      ],
    });
    expect(fields.map((entry) => entry.label)).to.deep.equal(['Alt', 'Image', 'Destination', 'Link text', 'Title']);
    expect(fields.every((entry) => !entry.error)).to.equal(true);
    expect(fields.map((entry) => entry.property)).to.deep.equal(['alt', 'value', 'href', 'value', 'value']);
    expect(fields[0].alt).to.equal('');
    expect(fields[0].target).to.deep.equal(target({ fieldIndex: 3 }));
    expect(fields[0].target).to.deep.equal(fields[1].target);
    expect(fields[0].key).not.to.equal(fields[1].key);
    expect(fields[2].href).to.equal('/old');
    expect(fields[3].value).to.equal('Link label');
    expect(fields[4].multiline).to.equal(true);
    expect(latest().revision).to.equal(original);
    expect(calls).to.have.length(0);
  });

  it('uses the same model selectors for table sources and div sources, including blockquotes', () => {
    const model = {
      id: 'hero',
      ew: { version: 1 },
      fields: [{ component: 'text', name: 'title', label: 'Title', ew: { selector: ':scope.hero.compact > div > div > blockquote > h1' } }],
    };
    for (const html of [
      '<div class="hero compact"><div><div><blockquote><h1>Title</h1></blockquote></div></div></div>',
      '<table><tr><td>hero (compact)</td></tr><tr><td><blockquote><h1>Title</h1></blockquote></td></tr></table>',
    ]) {
      select(0, `<main><div>${html}</div></main>`);
      const [field] = resolveModelFields(latest(), model);
      expect(field.value).to.equal('Title');
      expect(field.target).to.deep.equal(target());
      expect(field.error).to.equal('');
    }
  });

  it('disables invalid, ambiguous, conflicting and unsupported model fields without disabling valid ones', () => {
    select();
    const fields = resolveModelFields(latest(), {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'valid', label: 'Valid', ew: { selector: 'a' } },
        { component: 'text', name: 'ambiguous', label: 'Ambiguous', ew: { selector: 'h3' } },
        { component: 'text', name: 'missing', label: 'Missing', ew: { selector: 'h1' } },
        { component: 'text', name: 'invalid', label: 'Invalid', ew: { selector: '???' } },
        { component: 'text', name: 'wrong-component', label: 'Wrong component', ew: { selector: 'img[src]' } },
        { component: 'richtext', name: 'unsupported', label: 'Unsupported', ew: { selector: 'p' } },
        { component: 'text', name: 'conditional', label: 'Conditional', ew: { selector: 'a[href]' }, condition: {} },
        { component: 'text', name: 'alt-1', label: 'Alt 1', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'alt-2', label: 'Alt 2', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'container', label: 'Container', ew: { selector: ':scope > div' } },
      ],
    });
    expect(fields[0].readOnly).to.equal(false);
    expect(fields[0].error).to.equal('');
    expect(fields.slice(1).every((entry) => entry.readOnly && entry.error)).to.equal(true);
    expect(fields[1].error).to.include('found 2');
    expect(fields[2].error).to.include('found 0');
    expect(fields[3].error).to.include('Invalid selector');
    expect(fields[7].error).to.include('same content property');
    expect(fields[8].error).to.include('same content property');
  });

  describe('model optional fields', () => {
    const page = (rows) => `<main><div><div class="hero">${rows}</div></div></main>`;
    const intro = '<div><div><h1>Title</h1><p>Body</p></div></div>';
    const plan = '<div><div>Plan</div><div><p>Pro</p></div></div>';
    const fields = (...extra) => ({
      id: 'hero',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } },
        ...extra,
        { component: 'text', name: 'body', label: 'Body', ew: { selector: ':scope > div:first-child > div > p' } },
      ],
    });
    const eyebrow = (ew) => ({
      component: 'text', name: 'eyebrow', label: 'Eyebrow', ew: { selector: 'h2', optional: true, ...ew },
    });
    const run = (changes) => actions.applyChanges({
      documentId: latest().documentId,
      revision: latest().revision,
      liveBlockSignature: latest().liveBlockSignature,
      changes: changes.map(({
        rowIndex, cellIndex, fieldIndex, ...change
      }) => (change.type === 'setText'
        ? { ...change, target: { ...latest().selectedBlock, rowIndex, cellIndex, fieldIndex } }
        : { ...change, target: latest().selectedBlock, rowIndex, cellIndex })),
    });
    const hero = () => new DOMParser().parseFromString(live, 'text/html').querySelector('.hero').innerHTML;

    it('adds a missing element after the previous matched field with its default, then removes it', async () => {
      live = page(intro);
      select();
      const [, missing] = resolveModelFields(latest(), fields(eyebrow({ template: '<h2>Eyebrow</h2>', default: 'New' })));
      expect(missing).to.include({ missing: true, readOnly: true, label: 'Eyebrow' });
      await run(missing.optional.changes);
      expect(hero()).to.equal('<div><div><h1>Title</h1><h2>New</h2><p>Body</p></div></div>');
      const [, present] = resolveModelFields(latest(), fields(eyebrow({ template: '<h2>Eyebrow</h2>' })));
      expect(present).to.include({ readOnly: false, property: 'value' });
      await run(present.optional.changes);
      expect(hero()).to.equal(intro);
    });

    it('adds and removes whole rows, keeping the last row', async () => {
      const row = {
        component: 'text', name: 'plan', label: 'Plan', ew: { selector: ':scope > div:nth-child(2) > div:nth-child(2) > p', optional: 'row', template: plan },
      };
      live = page(intro);
      select();
      const [, missing] = resolveModelFields(latest(), fields(row));
      await run(missing.optional.changes);
      expect(hero()).to.equal(intro + plan);
      const [, present] = resolveModelFields(latest(), fields(row));
      await run(present.optional.changes);
      expect(hero()).to.equal(intro);
      const [, only] = resolveModelFields(latest(), {
        id: 'hero', ew: { version: 1 }, fields: [fields().fields[0], { ...row, ew: { ...row.ew, selector: 'p' } }],
      });
      expect(only.optional.error).to.equal('The last row cannot be removed.');
    });

    it('refuses unsafe, mismatched or missing templates and settings without optional', () => {
      live = page(intro);
      select();
      const errors = [
        eyebrow({ template: '<h3>Wrong</h3>' }),
        eyebrow({ template: '<h2 onclick="x()">Bad</h2>' }),
        eyebrow({ template: '<h2>Bad<style>h1{}</style></h2>' }),
        eyebrow({ template: '<h2>A</h2><h2>B</h2>' }),
        eyebrow({}),
      ].map((field) => resolveModelFields(latest(), fields(field))[1].optional.error);
      expect(errors).to.deep.equal([
        'The ew.template does not match this field\'s ew.selector.',
        'Model ew.template cannot contain scripts, styles, embeds, forms or event handlers.',
        'Model ew.template cannot contain scripts, styles, embeds, forms or event handlers.',
        'Model ew.template must be exactly one element.',
        'Add needs an ew.template in the model.',
      ]);
      const [, noOptional, badOptional] = resolveModelFields(latest(), fields(
        { ...eyebrow({ template: '<h2>A</h2>' }), ew: { selector: 'h2', template: '<h2>A</h2>' } },
        { ...eyebrow({}), name: 'kicker', ew: { selector: 'h3', optional: 'yes' } },
      ));
      expect([noOptional.error, badOptional.error]).to.deep.equal(['Model ew.template needs ew.optional.', 'Model ew.optional must be true or "row".']);
    });

    it('refuses an add that would change which content another field edits', () => {
      live = page(intro);
      select();
      const [, kicker] = resolveModelFields(latest(), fields({
        component: 'text', name: 'kicker', label: 'Kicker', ew: { selector: 'p.kicker', optional: true, template: '<p class="kicker">K</p>' },
      }));
      expect(kicker.optional.error).to.equal('Adding this would change which content other fields edit.');
    });

    it('refuses a remove that keeps another field\'s match count but moves it to different content', () => {
      live = page('<div><div><h2>Optional</h2><p>First</p><p>Second</p><p>Third</p></div></div>');
      select();
      const [optional] = resolveModelFields(latest(), {
        id: 'hero',
        ew: { version: 1 },
        fields: [
          eyebrow({ template: '<h2>Eyebrow</h2>' }),
          { component: 'text', name: 'body', label: 'Body', ew: { selector: ':scope > div > div > p:nth-child(3)' } },
        ],
      });
      expect(optional.optional.error).to.equal('Removing this would change which content other fields edit.');
    });
  });

  it('turns valid classes fields into variant groups and reports invalid ones once as fields', () => {
    select();
    const options = [{ name: 'Dark', value: 'dark' }, { name: 'Odd', value: 'a,b' }];
    const model = {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        { component: 'select', name: 'classes', label: ' Theme ', options },
        { component: 'multiselect', name: 'classes_size', label: 'Size', options: [{ name: 'S', value: 's' }] },
        { component: 'select', name: 'classes_x', label: 'X', options, ew: { selector: 'a' } },
        { component: 'select', name: 'classes_y', label: 'Y', options: [] },
        { component: 'select', name: 'classic', label: 'Classic', options, ew: { selector: 'a' } },
      ],
    };
    expect(modelVariantGroups(model)).to.deep.equal([
      {
        name: 'Theme', type: 'one', options: [{ value: 'dark', label: 'Dark' }], unusable: [{ value: 'a,b', label: 'Odd' }],
      },
      {
        name: 'Size', type: 'many', options: [{ value: 's', label: 'S' }], unusable: [],
      },
    ]);
    expect(resolveModelFields(latest(), model).map(({ label, error }) => [label, error])).to.deep.equal([
      ['X', 'Unsupported model settings for classes: ew.'],
      ['Y', 'Model options must be a non-empty list of { name, value } text pairs.'],
      ['Classic', ''],
    ]);
  });

  it('turns boolean classes_<token> fields into switches and reports invalid ones as fields', () => {
    select();
    const model = {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        {
          component: 'boolean', name: 'classes_Full-Bleed', label: ' Full bleed ', valueType: 'boolean', description: ' Edge ',
        },
        { component: 'boolean', name: 'classes_glow', label: 'Glow' },
        { component: 'boolean', name: 'classes', label: 'No token' },
        { component: 'boolean', name: 'classes_x', label: 'X', valueType: 'string' },
        { component: 'boolean', name: 'classes_y', label: 'Y', options: [] },
        { component: 'boolean', name: 'classes_z', label: 'Z', description: 1 },
        { component: 'text', name: 'classes_w', label: 'W' },
      ],
    };
    expect(modelTokenFields(model)).to.deep.equal([
      {
        label: 'Full bleed', type: 'boolean', token: 'full-bleed', help: 'Edge',
      },
      {
        label: 'Glow', type: 'boolean', token: 'glow', help: '',
      },
    ]);
    expect(modelVariantGroups(model)).to.deep.equal([]);
    expect(resolveModelFields(latest(), model).map(({ label, error }) => [label, error])).to.deep.equal([
      ['No token', 'A boolean classes field needs a name like classes_<option>.'],
      ['X', 'A boolean classes field\'s valueType must be boolean.'],
      ['Y', 'Unsupported model settings for classes: options.'],
      ['Z', 'Model description and placeholder must be text.'],
      ['W', 'Model classes fields need a select, multiselect or boolean component.'],
    ]);
  });

  it('attaches valid conditions and reports invalid ones, including loops, on the field', () => {
    select();
    const text = (name, selector, condition) => ({
      component: 'text', name, label: name, ew: { selector }, ...(condition === undefined ? {} : { condition }),
    });
    const model = {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        text('a', 'a', { '==': [{ var: 'b' }, 'x'] }),
        text('b', 'a[href]', true),
        { component: 'select', name: 'classes', label: 'Theme', options: [{ name: 'Dark', value: 'dark' }] },
        text('c', 'h2', { '!!': { var: 'classes' } }),
        text('d', 'h2', { '>': [{ var: 'b' }, 1] }),
        text('e', 'h2', { var: ['b', 'fallback'] }),
        text('f', 'h2', { '!!': { var: 'f' } }),
        text('g', 'h2', { '!!': { var: 'h' } }),
        text('h', 'h2', { '!!': { var: 'g' } }),
        text('i', 'h2', 'b'),
        text('j', 'h2', { '!!': { var: 'missing' } }),
        text('k', 'h2', { '!!': [{ var: 'g' }, { a: 1, b: 2 }] }),
      ],
    };
    const fields = resolveModelFields(latest(), model);
    expect(fields.slice(0, 2).map(({ name, condition }) => [name, condition]))
      .to.deep.equal([['a', { '==': [{ var: 'b' }, 'x'] }], ['b', true]]);
    expect(fields.slice(2).map(({ error }) => error)).to.deep.equal([
      'A condition var must name another content field in this model: classes',
      'Unsupported condition operator: >. Supported: var, ==, ===, !=, !==, !, !!, and, or, in.',
      'A condition var must name one field, with no default.',
      'A condition var must name another content field in this model: f',
      'Model conditions cannot depend on each other in a loop.',
      'Model conditions cannot depend on each other in a loop.',
      'Model condition must be a JsonLogic rule or true/false.',
      'A condition var must name another content field in this model: missing',
      'Unsupported condition operator: a, b. Supported: var, ==, ===, !=, !==, !, !!, and, or, in.',
    ]);
  });

  it('maps select and radio-group options and rejects malformed or misplaced options', () => {
    select();
    const field = (name, extra) => ({
      component: 'select', name, label: name, ew: { selector: 'a' }, ...extra,
    });
    const fields = resolveModelFields(latest(), {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        field('inline', { options: [{ name: ' Left ', value: 'left' }, { name: '', value: 'right' }] }),
        field('radios', { component: 'radio-group', ew: { selector: 'img[alt]', options: ' Sizes ' } }),
        field('both', { options: [{ name: 'A', value: 'a' }], ew: { selector: 'a', options: 'Sizes' } }),
        field('neither'),
        field('blank', { options: [{ name: 'A', value: ' ' }] }),
        field('dupes', { options: [{ name: 'A', value: 'a' }, { name: 'B', value: 'a' }] }),
        { component: 'text', name: 'plain', label: 'Plain', options: [{ name: 'A', value: 'a' }], ew: { selector: 'a' } },
        field('href', { options: [{ name: 'A', value: '/a' }], ew: { selector: 'a[href]' } }),
      ],
    });
    expect(fields[0]).to.include({ optionDisplay: 'select', property: 'value', readOnly: false });
    expect(fields[0].values).to.deep.equal([{ title: 'Left', value: 'left' }, { title: 'right', value: 'right' }]);
    expect(fields[1].error).to.equal('The model component and selected content or attribute do not match.');
    expect(fields.slice(2, 4).map(({ error }) => error)).to.deep.equal(Array(2).fill('Choice fields need either options or ew.options, not both.'));
    expect(fields[4].error).to.equal('Model options must be a non-empty list of { name, value } text pairs.');
    expect(fields[5].error).to.equal('Model option values must be unique.');
    expect(fields[6].error).to.equal('Model options need a select or radio-group component.');
    expect(fields[7].error).to.equal('The model component and selected content or attribute do not match.');
    const [radios] = resolveModelFields(latest(), {
      id: 'cards', ew: { version: 1 }, fields: [field('radios', { component: 'radio-group', ew: { selector: 'a', options: ' Sizes ' } })],
    });
    expect(radios).to.include({ optionDisplay: 'radio', optionsKey: 'Sizes', readOnly: false });
  });

  it('binds richtext to a whole cell, owns the fields inside it and rejects settings it cannot honor', () => {
    live = '<main><div><div class="hero"><div><div><h1>Title</h1></div></div><div><div><p>One <strong>two</strong></p><p><a href="/x">Go</a></p></div></div></div></div></main>';
    select();
    const body = ':scope > div:nth-child(2) > div';
    const rich = (extra = {}, ew = {}) => ({
      component: 'richtext', name: 'body', label: 'Body', ...extra, ew: { selector: body, ...ew },
    });
    const [title, field, link] = resolveModelFields(latest(), {
      id: 'hero',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } },
        rich({}, { marks: ['Strong', 'link', 'strong'], styles: ['body'] }),
        { component: 'text', name: 'link', label: 'Link', ew: { selector: 'a[href]' } },
      ],
    });
    expect(title).to.include({ readOnly: false, error: '' });
    expect(field).to.include({
      type: 'richtext', readOnly: true, value: '', html: '<p>One <strong>two</strong></p><p><a href="/x">Go</a></p>',
    });
    expect(field.target).to.deep.equal({ ...latest().selectedBlock, rowIndex: 1, cellIndex: 0 });
    expect(field.schema).to.include({ type: 'richtext' });
    expect([field.schema.marks, field.schema.styles]).to.deep.equal([['strong', 'link'], ['body']]);
    expect(link).to.include({ readOnly: true, error: 'This content is edited by the rich text field Body.' });
    const error = (definition) => resolveModelFields(latest(), { id: 'hero', ew: { version: 1 }, fields: [definition] })[0].error;
    expect([
      rich({}, { selector: `${body} > p:first-child` }),
      rich({}, { selector: `${body} > p > a[href]` }),
      rich({ required: true }, { severity: 'warning' }),
      rich({}, { optional: true }),
      rich({}, { marks: 'strong' }),
      { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1', marks: ['strong'] } },
    ].map(error)).to.deep.equal([
      'A richtext field\'s ew.selector must select a whole cell.',
      'A richtext field\'s ew.selector must select a whole cell.',
      'Unsupported model settings for richtext: required, ew.severity.',
      'Rich text fields can only be optional as a whole row ("row").',
      'Model ew.marks and ew.styles must be lists of names.',
      'Model ew.marks and ew.styles need a richtext component.',
    ]);
  });

  it('flattens containers and tabs into sectioned fields with names unique across the model', () => {
    select();
    const text = (name, selector, extra = {}) => ({ component: 'text', name, label: name, ...extra, ew: { selector } });
    const theme = { component: 'select', name: 'classes', label: 'Theme', options: [{ name: 'Dark', value: 'dark' }] };
    const model = {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        {
          component: 'container', name: 'content', label: ' Content ', description: ' Card text ', collapsible: true,
          fields: [text('link', 'a', { condition: { var: 'alt' } }), theme],
        },
        { component: 'tab', label: 'Media' },
        text('alt', 'img[alt]'),
        { component: 'container', name: 'empty', label: 'Empty', fields: [] },
      ],
    };
    const [link, alt, ...rest] = resolveModelFields(latest(), model);
    expect(rest).to.deep.equal([]);
    expect(link).to.include({ name: 'link', error: '', readOnly: false });
    expect(link.condition).to.deep.equal({ var: 'alt' });
    expect(link.section).to.deep.equal({
      id: 'content', label: 'Content', description: 'Card text', collapsible: true,
    });
    expect(alt.section).to.deep.equal({
      id: 'tab-1', label: 'Media', description: '', collapsible: true,
    });
    expect(modelVariantGroups(model).map(({ name }) => name)).to.deep.equal(['Theme']);
    const errors = (fields) => resolveModelFields(latest(), { id: 'cards', ew: { version: 1 }, fields })
      .map(({ label, error, section }) => [label, error, section?.id ?? null]);
    expect(errors([
      { component: 'container', name: 'box', label: 'Box', ew: { selector: 'a' }, fields: [text('link', 'a')] },
      { component: 'container', name: 'list', label: 'List' },
      { component: 'container', name: 'flag', label: 'Flag', collapsible: 'yes', fields: [] },
      { component: 'container', label: 'Nameless', fields: [] },
      { component: 'container', name: 'outer', label: 'Outer', fields: [{ component: 'tab', label: 'Inner tab' }] },
      { component: 'container', name: 'plain', label: 'Plain', fields: [] },
      { component: 'tab', label: ' ' },
      text('alt', 'img[alt]'),
      { component: 'container', name: 'alt', label: 'Twin', fields: [] },
    ])).to.deep.equal([
      ['Box', 'Unsupported model settings for container: ew.', null],
      ['link', '', null],
      ['List', 'A model container needs a fields list.', null],
      ['Flag', 'Model collapsible must be true or false.', null],
      ['Nameless', 'Model field names must start with a letter and use letters, digits, hyphens and at most one underscore.', null],
      ['Inner tab', 'Model tabs must be top-level fields, not inside a container.', null],
      [' ', 'Model fields need a non-empty label.', null],
      ['alt', 'Model field names must be unique: alt', null],
    ]);
  });

  it('keeps ew.linkTypes on link href fields and rejects it elsewhere', () => {
    select();
    const resolve = (definition) => resolveModelFields(latest(), { id: 'cards', ew: { version: 1 }, fields: [definition] })[0];
    const link = (linkTypes, selector = 'a[href]') => ({
      component: 'text', name: 'destination', label: 'Destination', ew: { selector, linkTypes },
    });
    expect(resolve(link([' internal ', 'internal', 'email']))).to.include({ error: '', property: 'href' });
    expect(resolve(link(['internal'])).linkTypes).to.deep.equal(['internal']);
    expect(resolve(link(['internal', ' internal ', 'email'])).linkTypes).to.deep.equal(['internal', 'email']);
    expect(resolve(link(undefined))).to.not.have.property('linkTypes');
    expect([link(['internal'], 'a'), link([]), link('internal'), link([''])].map((entry) => resolve(entry).error)).to.deep.equal([
      'Model ew.linkTypes needs a selector ending in [href].',
      'Model ew.linkTypes must be a list of link type names.',
      'Model ew.linkTypes must be a list of link type names.',
      'Model ew.linkTypes must be a list of link type names.',
    ]);
  });

  it('marks ew.kind video on a text link href and rejects it elsewhere', () => {
    select();
    const resolve = (definition) => resolveModelFields(latest(), { id: 'cards', ew: { version: 1 }, fields: [definition] })[0];
    const video = (ew, component = 'text') => ({
      component, name: 'clip', label: 'Clip', ew: { selector: 'a[href]', kind: 'video', ...ew },
    });
    expect(resolve(video())).to.include({ error: '', property: 'href', kind: 'video' });
    expect(resolve({ component: 'text', name: 'clip', label: 'Clip', ew: { selector: 'a[href]' } })).to.not.have.property('kind');
    expect([
      video({ kind: 'audio' }), video({ selector: 'a' }), video({}, 'textarea'), video({ linkTypes: ['external'] }),
    ].map((entry) => resolve(entry).error)).to.deep.equal([
      'Model ew.kind must be "video".',
      'Model ew.kind "video" needs a text component and a selector ending in [href].',
      'Model ew.kind "video" needs a text component and a selector ending in [href].',
      'Model ew.kind "video" cannot be combined with ew.linkTypes.',
    ]);
  });

  it('maps required, validation and ew.severity to validation rules and rejects invalid ones', () => {
    select();
    const field = (extra, ew = {}) => ({
      component: 'text', name: `f${Math.random().toString(36).slice(2, 8)}`, label: 'F', ...extra, ew: { selector: 'a', ...ew },
    });
    const one = (extra, ew) => resolveModelFields(latest(), { id: 'cards', ew: { version: 1 }, fields: [field(extra, ew)] })[0];
    expect(one({ required: true, validation: { minLength: 2, maxLength: 60 } }, { severity: 'warning' }).schema).to.deep.equal({
      label: 'F', type: '', help: '', placeholder: '', default: '', required: true, min: '2', max: '60', severity: 'warning',
    });
    expect(one({
      component: 'number', valueType: 'number', validation: { numberMin: -1.5, numberMax: 500 },
    }).schema).to.include({ type: 'number', min: '-1.5', max: '500' });
    expect(one({ required: false }).schema).to.equal(undefined);
    expect([
      one({ required: 'yes' }),
      one({}, { severity: 'info' }),
      one({ validation: { maxLength: 1.5 } }),
      one({ validation: { minLength: 5, maxLength: 2 } }),
      one({ validation: { numberMin: 1 } }),
      one({ validation: { regExp: '^a$' } }),
      one({ validation: [] }),
      one({ valueFormat: 'email' }),
      one({ component: 'number' }, { selector: 'a[href]' }),
      one({ component: 'number', valueType: 'string' }),
    ].map(({ error }) => error)).to.deep.equal([
      'Model required must be true or false.',
      'Model ew.severity must be "error" or "warning".',
      'Model validation.minLength and maxLength must be whole numbers of 0 or more.',
      'Model validation.minLength cannot be greater than maxLength.',
      'Unsupported model settings: validation.numberMin.',
      'Unsupported model settings: validation.regExp.',
      'Model validation must be an object.',
      'Unsupported model settings: valueFormat.',
      'The model component and selected content or attribute do not match.',
      'This model component or valueType is not supported.',
    ]);
  });

  it('maps description, placeholder and ew.default to field settings and rejects non-scalar values', () => {
    select();
    const fields = resolveModelFields(latest(), {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        {
          component: 'text', name: 'cta', label: 'CTA', description: ' Shown under the field ', placeholder: 'Learn more', ew: { selector: 'a', default: 'Explore' },
        },
        { component: 'text', name: 'count', label: 'Count', ew: { selector: 'a[href]', default: 0 } },
        { component: 'text', name: 'plain', label: 'Plain', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'bad-default', label: 'Bad', ew: { selector: 'a', default: ['x'] } },
        { component: 'text', name: 'bad-help', label: 'Bad help', description: 3, ew: { selector: 'a' } },
      ],
    });
    expect(fields[0].schema).to.deep.equal({
      label: 'CTA', type: '', help: 'Shown under the field', placeholder: 'Learn more', default: 'Explore',
    });
    expect(fields[0].readOnly).to.equal(false);
    expect(fields[1].schema.default).to.equal('0');
    expect(fields[2]).not.to.have.property('schema');
    expect(fields[3].error).to.equal('Model ew.default must be text, a number or true/false.');
    expect(fields[4].error).to.equal('Model description and placeholder must be text.');
  });

  it('binds by ew.selector and disables fields with invalid ids, duplicate ids or unknown ew settings', () => {
    select();
    const fields = resolveModelFields(latest(), {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'link_text', label: 'Valid', ew: { selector: 'a' } },
        { component: 'text', name: 'a', label: 'Name is not a selector' },
        { component: 'text', name: 'img[alt]', label: 'Selector as name', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'a_b_c', label: 'Two underscores', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'dup', label: 'Dup 1', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'dup', label: 'Dup 2', ew: { selector: 'a[href]' } },
        { component: 'text', name: 'extra', label: 'Unknown ew', ew: { selector: 'a[href]', future: true } },
        { component: 'text', name: 'array-ew', label: 'Array ew', ew: [] },
      ],
    });
    expect(fields[0]).to.include({ readOnly: false, error: '', name: 'link_text', property: 'value' });
    expect(fields[1].error).to.equal('Model fields need an ew.selector.');
    expect(fields[2].error).to.include('Model field names must start with a letter');
    expect(fields[3].error).to.include('at most one underscore');
    expect(fields[4].error).to.equal('Model field names must be unique: dup');
    expect(fields[5].error).to.equal('Model field names must be unique: dup');
    expect(fields[6].error).to.equal('Unsupported model settings: ew.future.');
    expect(fields[7].error).to.equal('Unsupported model settings: ew.');
    expect(fields.slice(1).every((entry) => entry.readOnly && !entry.target)).to.equal(true);
  });

  it('re-resolves source selectors on updates and retains existing mixed-content protection', () => {
    const model = { id: 'hero', ew: { version: 1 }, fields: [{ component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } }] };
    select(0, '<main><div><div class="hero"><div><div><h1>Title</h1></div></div></div></div></main>');
    expect(resolveModelFields(latest(), model)[0].value).to.equal('Title');
    select(0, latest().html.replace('<h1>Title</h1>', '<h1>Some <em>rich</em> text</h1>'));
    expect(resolveModelFields(latest(), model)[0].readOnly).to.equal(true);
    select(0, latest().html.replaceAll('h1', 'h2'));
    expect(resolveModelFields(latest(), model)[0].error).to.include('found 0');
  });

  it('scopes configured multi-item model selectors to each source row in divs and tables', () => {
    const model = {
      id: 'cards',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'title', label: 'Title', ew: { selector: ':scope > div > h3' } },
        { component: 'text', name: 'alt', label: 'Alt', ew: { selector: 'img[alt]' } },
      ],
    };
    for (const html of [
      '<div class="cards"><div><div><h3>First</h3><img src="/media.png"></div></div><div><div><h3>Second</h3></div></div></div>',
      '<table><tr><td>cards</td></tr><tr><td><h3>First</h3><img src="/media.png"></td></tr><tr><td><h3>Second</h3></td></tr></table>',
    ]) {
      select(0, `<main><div>${html}</div></main>`);
      const fields = resolveModelFields(latest(), model, { multi: true });
      expect(fields.map((entry) => entry.itemIndex)).to.deep.equal([0, 0, 1, 1]);
      expect(fields.filter((entry) => entry.label === 'Title').map((entry) => entry.value))
        .to.deep.equal(['First', 'Second']);
      expect(fields.slice(0, 3).every((entry) => !entry.error && entry.target)).to.equal(true);
      expect(fields[2].target.rowIndex).to.equal(1);
      expect(fields[3].error).to.include('found 0');
      expect(fields[3].target).to.equal(null);
      expect(new Set(fields.map((entry) => entry.key)).size).to.equal(4);
    }
  });

  it('isolates ambiguous model fields to their item and keeps block-scoped matching without multi config', () => {
    const model = { id: 'cards', ew: { version: 1 }, fields: [{ component: 'text', name: 'title', label: 'Title', ew: { selector: 'h3' } }] };
    select(0, '<main><div><div class="cards"><div><div><h3>First</h3><h3>Extra</h3></div></div><div><div><h3>Second</h3></div></div></div></div></main>');
    const fields = resolveModelFields(latest(), model, { multi: true });
    expect(fields[0].error).to.include('found 2');
    expect(fields[1].error).to.equal('');
    expect(fields[1].value).to.equal('Second');
    expect(resolveModelFields(latest(), model)[0].error).to.include('found 3');
  });

  it('writes missing image alt text without changing its source, then preserves it on replacement', async () => {
    select();
    const imageTarget = target({ fieldIndex: 3 });
    await apply({ type: 'setImageAlt', target: imageTarget, value: 'A <beautiful> image' });
    let doc = new DOMParser().parseFromString(live, 'text/html');
    expect(doc.querySelector('img').getAttribute('alt')).to.equal('A <beautiful> image');
    expect(doc.querySelector('img').getAttribute('src')).to.equal('/media.png');
    await apply({ type: 'setImage', target: imageTarget, src: 'https://example.com/new.png' });
    doc = new DOMParser().parseFromString(live, 'text/html');
    expect(doc.querySelector('img').getAttribute('alt')).to.equal('A <beautiful> image');
    expect(doc.querySelector('img').getAttribute('src')).to.equal('https://example.com/new.png');
    expect(doc.querySelector('h3').textContent).to.equal('Unique title');
    expect(doc.querySelector('p').textContent).to.equal('Keep outside content');
  });

  it('guards image-alt writes against stale, wrong-field and read-only requests', async () => {
    select();
    const stale = latest();
    select(0, live.replace('Unique title', 'Changed elsewhere'));
    await expectError(apply({ type: 'setImageAlt', target: target({ fieldIndex: 3 }), value: 'Alt' }, stale), 'STALE_LIVE');
    await expectError(apply({ type: 'setImageAlt', target: target(), value: 'Alt' }), 'INVALID_CHANGE');
    select(0, live, false);
    await expectError(apply({ type: 'setImageAlt', target: target({ fieldIndex: 3 }), value: 'Alt' }), 'READ_ONLY');
  });

  it('uses live selection immediately without waiting for saved source or requiring a saved/live match', () => {
    select();
    expect(calls).to.have.length(0);
    expect(sourceReads, 'only an image without alt asks the saved page what it means').to.deep.equal(['https://admin.da.live/source/org/site/page.html']);
    expect(latest().editable).to.equal(true);
    expect(latest().documentId).to.equal('/org/site/page.html');
    expect(latest().blocks[0].rows[0].cells[0].fields[3].previewSrc)
      .to.equal('https://main--site--org.aem.live/media.png');
    const edited = original.replace('Unique title', 'Unsaved canvas title');
    select(0, edited);
    expect(latest().editable).to.equal(true);
    expect(latest().revision).to.equal(edited);
  });

  it('loads block models through the edited site branch on the CORS-enabled code proxy', () => {
    actions.dispose();
    sdk.context = { ref: 'feature' };
    actions = createDocumentActions(sdk);
    expect(actions.codeOrigin).to.equal('https://feature--site--org.preview.da.live');
    actions.dispose();
    sdk.context = { ref: 'local' };
    actions = createDocumentActions(sdk);
    expect(actions.codeOrigin).to.equal('https://main--site--org.preview.da.live');
  });

  it('reads library configuration through authenticated fetching, not document source', async () => {
    const config = await actions.getEditorConfig();
    expect(config.configs).to.have.length(2);
    expect(calls).to.deep.equal([
      ['daFetch', 'https://admin.hlx.page/ping/org/site'],
      ['daFetch', 'https://admin.da.live/config/org'],
      ['daFetch', 'https://admin.da.live/config/org/site'],
    ]);
  });
  it('loads Helix 6 library templates without requesting legacy org or site configs', async () => {
    const library = [{ title: 'Blocks', path: '/library.json' }];
    sdk.actions.daFetch = async (url) => {
      calls.push(['daFetch', url]);
      if (url === 'https://admin.hlx.page/ping/org/site') {
        return new Response(null, { headers: { 'x-api-upgrade-available': 'true' } });
      }
      if (url === 'https://api.aem.live/org/sites/site/config.json') {
        return Response.json({ editor: { da: { library } } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    actions.dispose();
    actions = createDocumentActions(sdk);
    expect(await actions.getEditorConfig()).to.deep.equal({
      configs: [{ library: { data: library } }], hasAemAssets: false,
    });
    expect(calls).to.deep.equal([
      ['daFetch', 'https://admin.hlx.page/ping/org/site'],
      ['daFetch', 'https://api.aem.live/org/sites/site/config.json'],
    ]);
    const originalFetch = window.fetch;
    window.fetch = async (url, options) => {
      calls.push(['fetch', url, options]);
      if (url === 'https://main--site--org.aem.live/library.json') {
        return Response.json({ data: [{ name: 'Cards', path: 'https://main--site--org.aem.live/library/cards' }] });
      }
      if (url === 'https://main--site--org.aem.live/library/cards.plain.html') {
        return new Response('<main><div><div class="cards compact"><div><div>Template</div></div></div></div></main>');
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    configureLibrary(actions);
    resetBlockLibraryCache();
    try {
      const loaded = await loadBlockLibrary('org', 'site');
      expect(loaded.ext.sources).to.deep.equal(['https://main--site--org.aem.live/library.json']);
      expect(loaded.blocks).to.have.length(1);
      const [variant] = await loaded.blocks[0].loadVariants;
      expect(variant.dom.rows[0].textContent).to.equal('cards (compact)');
      expect(variant.dom.rows[1].textContent).to.equal('Template');
      expect(calls.filter(([action]) => action === 'fetch')).to.deep.equal([
        ['fetch', 'https://main--site--org.aem.live/library.json', { cache: 'no-cache' }],
        ['fetch', 'https://main--site--org.aem.live/library/cards.plain.html', { cache: 'no-cache' }],
      ]);
    } finally {
      window.fetch = originalFetch;
      resetBlockLibraryCache();
    }
  });
  it('uses the context site for Helix 6 detection and config loading', async () => {
    sdk.context = { site: 'helix6' };
    actions.dispose();
    actions = createDocumentActions(sdk);
    sdk.actions.daFetch = async (url) => {
      calls.push(['daFetch', url]);
      if (url === 'https://admin.hlx.page/ping/org/helix6') {
        return new Response(null, { headers: { 'x-api-upgrade-available': 'true' } });
      }
      if (url === 'https://api.aem.live/org/sites/helix6/config.json') {
        return Response.json({ editor: { da: { library: [{ title: 'Blocks', path: '/blocks.json' }] } } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    expect((await actions.getEditorConfig()).configs[0].library.data[0].path).to.equal('/blocks.json');
    expect(calls).to.deep.equal([
      ['daFetch', 'https://admin.hlx.page/ping/org/helix6'],
      ['daFetch', 'https://api.aem.live/org/sites/helix6/config.json'],
    ]);
  });
  it('treats a Helix 6 site without editor library config as an empty library', async () => {
    sdk.actions.daFetch = async (url) => (
      url.startsWith('https://api.aem.live/')
        ? Response.json({ editor: {} })
        : new Response(null, { headers: { 'x-api-upgrade-available': 'true' } })
    );
    expect(await actions.getEditorConfig()).to.deep.equal({
      configs: [{ library: { data: [] } }], hasAemAssets: false,
    });
  });
  it('keeps the legacy org config when the legacy site config is missing', async () => {
    const orgConfig = { library: { data: [{ title: 'Blocks', path: '/org-library.json' }] } };
    sdk.actions.daFetch = async (url) => {
      if (url === 'https://admin.hlx.page/ping/org/site') return new Response(null);
      return url === 'https://admin.da.live/config/org'
        ? Response.json(orgConfig) : new Response(null, { status: 404 });
    };
    expect(await actions.getEditorConfig()).to.deep.equal({ configs: [orgConfig], hasAemAssets: false });
  });
  it('skips a forbidden legacy org config and keeps the site config', async () => {
    const siteConfig = { library: { data: [{ title: 'Blocks', path: '/site-library.json' }] } };
    sdk.actions.daFetch = async (url) => {
      if (url === 'https://admin.hlx.page/ping/org/site') return new Response(null);
      return url === 'https://admin.da.live/config/org/site'
        ? Response.json(siteConfig) : new Response(null, { status: 403 });
    };
    expect(await actions.getEditorConfig()).to.deep.equal({ configs: [siteConfig], hasAemAssets: false });
  });
  it('requires read access to the legacy site config', async () => {
    sdk.actions.daFetch = async (url) => {
      if (url === 'https://admin.hlx.page/ping/org/site') return new Response(null);
      return url === 'https://admin.da.live/config/org'
        ? Response.json({}) : new Response(null, { status: 403 });
    };
    await expectError(actions.getEditorConfig(), 'CONFIG_FAILED');
  });
  it('surfaces missing config, authorization and server errors on Helix 6', async () => {
    for (const status of [401, 403, 404, 500]) {
      sdk.actions.daFetch = async (url) => (
        url === 'https://admin.hlx.page/ping/org/site'
          ? new Response(null, { headers: { 'x-api-upgrade-available': 'true' } })
          : new Response(null, { status })
      );
      await expectError(actions.getEditorConfig(), 'CONFIG_FAILED');
    }
  });
  it('does not treat legacy config failures as evidence of Helix 6', async () => {
    for (const [orgStatus, siteStatus] of [[500, 200], [200, 500], [401, 404]]) {
      calls = [];
      sdk.actions.daFetch = async (url) => {
        calls.push(['daFetch', url]);
        if (url === 'https://admin.hlx.page/ping/org/site') return new Response(null);
        return new Response('{}', { status: url.endsWith('/site') ? siteStatus : orgStatus });
      };
      await expectError(actions.getEditorConfig(), 'CONFIG_FAILED');
      expect(calls.filter(([, url]) => !url.includes('/ping/'))).to.deep.equal([
        ['daFetch', 'https://admin.da.live/config/org'],
        ['daFetch', 'https://admin.da.live/config/org/site'],
      ]);
    }
  });
  it('shares the pending site-type probe across concurrent config loads', async () => {
    await Promise.all([actions.getEditorConfig(), actions.getEditorConfig()]);
    expect(calls.filter(([, url]) => url.includes('/ping/'))).to.have.length(1);
  });
  it('retries failed site-type detection without requesting either config backend', async () => {
    let probeStatus = 500;
    sdk.actions.daFetch = async (url) => {
      calls.push(['daFetch', url]);
      return url === 'https://admin.hlx.page/ping/org/site'
        ? new Response(null, { status: probeStatus }) : Response.json({});
    };
    await expectError(actions.getEditorConfig(), 'CONFIG_FAILED');
    expect(calls).to.deep.equal([['daFetch', 'https://admin.hlx.page/ping/org/site']]);
    probeStatus = 200;
    expect((await actions.getEditorConfig()).configs).to.have.length(2);
    expect(calls.filter(([, url]) => url.includes('/ping/'))).to.have.length(2);
  });
  it('sends only the full changed block with a host-side document and selection precondition', async () => {
    select();
    const signature = latest().liveBlockSignature;
    await apply({ type: 'setText', target: target(), value: '<script>literal</script>\nNext' });
    expect(calls).to.have.length(1);
    const [action, html, options] = calls[0];
    expect(action).to.equal('sendHTML');
    expect(options).to.deep.equal({ replace: true, expected: { html: original, blockIndex: 0 } });
    expect(html).not.to.include('<main>').and.not.to.include('Keep outside content');
    expect(html).to.include('&lt;script&gt;literal&lt;/script&gt;<br>Next');
    expect(live).to.include('Keep outside content').and.include('Key').and.include('/media.png');
    expect(latest().revision).to.equal(live);
    expect(latest().liveBlockSignature).not.to.equal(signature);
    expect(latest().editable).to.equal(true);
  });
  it('supports consecutive text and link edits without source reloads', async () => {
    select();
    await apply({ type: 'setText', target: target({ fieldIndex: 1 }), value: 'New label' });
    await apply({ type: 'setLink', target: target({ fieldIndex: 1 }), href: '/new' });
    expect(live).to.include('<a href="/new">New label</a>');
    await expectError(apply({ type: 'setLink', target: target({ fieldIndex: 1 }), href: 'javascript:alert(1)' }), 'INVALID_CHANGE');
    expect(calls).to.have.length(2);
  });
  it('edits uniformly formatted fields without removing headings or inline wrappers', async () => {
    live = original.replace('<h3>Unique title</h3>',
      '<h3 class="title"> <em><strong>Uniform heading</strong></em> </h3><p><strong>Display feature</strong></p>');
    select();
    const fields = latest().blocks[0].rows[0].cells[0].fields;
    expect(fields.slice(0, 2).map((field) => field.readOnly)).to.deep.equal([false, false]);
    await apply({ type: 'setText', target: target(), value: 'New <heading>\nNext line' });
    await apply({ type: 'setText', target: target({ fieldIndex: 1 }), value: 'New feature' });
    const doc = new DOMParser().parseFromString(live, 'text/html');
    expect(doc.querySelector('h3').outerHTML)
      .to.equal('<h3 class="title"> <em><strong>New &lt;heading&gt;<br>Next line</strong></em> </h3>');
    expect(doc.querySelector('.cards p strong').outerHTML).to.equal('<strong>New feature</strong>');
    expect(latest().blocks[0].rows[0].cells[0].fields[0].value).to.equal('New <heading>\nNext line');
  });
  it('preserves uniform formatting around and inside links and list items', async () => {
    live = original.replace('<h3>Unique title</h3>',
      '<h3><strong><a href="/old"><em>Uniform link</em></a></strong></h3>')
      .replace('<li>One</li>', '<li><p><strong>One</strong></p></li>');
    select();
    expect(latest().blocks[0].rows[0].cells[0].fields[0].readOnly).to.equal(false);
    expect(latest().blocks[0].rows[0].cells[0].fields[2].items[0].readOnly).to.equal(false);
    await apply({ type: 'setText', target: target(), value: 'New link' });
    await apply({ type: 'setLink', target: target(), href: '/new' });
    await apply({ type: 'setText', target: target({ fieldIndex: 2, itemIndex: 0 }), value: 'New item' });
    expect(live).to.include('<h3><strong><a href="/new"><em>New link</em></a></strong></h3>');
    expect(live).to.include('<li><p><strong>New item</strong></p></li>');
  });
  it('keeps partially formatted text and ambiguous links read-only without posting changes', async () => {
    const cases = [
      '<h3>Plain <strong>bold</strong></h3>',
      '<h3><strong>Bold <em>partially italic</em></strong></h3>',
      '<p><strong>$99.99 </strong><s><strong>$349.99</strong></s></p>',
      '<p>Prefix <a href="/old">link</a></p>',
      '<p><a href="/one">One</a><a href="/two">Two</a></p>',
    ];
    for (const html of cases) {
      live = original.replace('<h3>Unique title</h3>', html);
      select();
      expect(latest().blocks[0].rows[0].cells[0].fields[0].readOnly).to.equal(true);
      const before = live;
      await expectError(apply({ type: 'setText', target: target(), value: 'No' }), 'READ_ONLY');
      expect(live).to.equal(before);
    }
    expect(calls).to.have.length(0);
  });
  // A-12: every link field carries one [href, button style] pair; null marks a link that cannot be a button.
  const fieldAt = (fieldIndex = 0) => latest().blocks[0].rows[0].cells[0].fields[fieldIndex];
  const cardHtml = () => new DOMParser().parseFromString(live, 'text/html').querySelector('.cards > div > div');
  it('describes each link with its pair, reading bare decorators around or inside it as the button style', () => {
    [
      ['<p> <a href="/x">L</a> </p>', ''],
      ['<p><b><a href="/x">L</a></b></p>', 'strong'],
      ['<p><i><a href="/x">L</a></i></p>', 'em'],
      ['<p><strong><em><a href="/x">L</a></em></strong></p>', 'em strong'],
      ['<p><strong><a href="/x"><em>L</em></a></strong></p>', 'em strong'],
      ['<p><strong class="x"><a href="/x">L</a></strong></p>', null],
      ['<p><span><a href="/x">L</a></span></p>', null],
      ['<h3><strong><a href="/x">L</a></strong></h3>', null],
    ].forEach(([html, style]) => {
      live = original.replace('<h3>Unique title</h3>', html);
      select();
      expect([fieldAt().readOnly, fieldAt().linkValue], html).to.deep.equal([false, linkPair('/x', style)]);
    });
  });

  it('gives list item links a pair without a button style, and plain text none', () => {
    live = original.replace('<li>One</li>', '<li><a href="/item">One</a></li>');
    select();
    expect(fieldAt(2).items[0].linkValue).to.equal(linkPair('/item', null));
    expect(fieldAt(0)).not.to.have.property('linkValue');
    expect(fieldAt(1).linkValue).to.equal(linkPair('/old', ''));
  });

  it('writes a button style as its wrappers, replacing the old ones and keeping the rest of the block', async () => {
    const link = '<a href="/old" title="T">Link label</a>';
    const written = '<a href="/new" title="T">Link label</a>';
    for (const [before, buttonStyle, after] of [
      [`<p>${link}</p>`, 'em strong', `<p><em><strong>${written}</strong></em></p>`],
      [`<p><em><strong>${link}</strong></em></p>`, '', `<p>${written}</p>`],
      [`<p><strong><em>${link}</em></strong></p>`, 'strong', `<p><strong>${written}</strong></p>`],
      ['<p><a href="/old" title="T"><strong>Link label</strong></a></p>', 'em', `<p><em>${written}</em></p>`],
    ]) {
      live = original.replace('<p><a href="/old">Link label</a></p>', before);
      select();
      await apply({
        type: 'setLink', target: target({ fieldIndex: 1 }), href: '/new', buttonStyle,
      });
      expect(cardHtml().children[1].outerHTML).to.equal(after);
      expect(fieldAt(1).linkValue).to.equal(linkPair('/new', buttonStyle));
    }
    expect(cardHtml().children[0].outerHTML).to.equal('<h3>Unique title</h3>');
    expect(live).to.include('Keep outside content').and.include('<li>One</li>').and.include('/media.png');
    expect(calls).to.have.length(4);
  });

  it('keeps the wrappers as they are on an href-only or same-style write, and an empty fragment on a style-only write', async () => {
    live = original.replace('<p><a href="/old">Link label</a></p>', '<p><b><a href="/old" title="T">Link label</a></b></p>');
    select();
    await apply({ type: 'setLink', target: target({ fieldIndex: 1 }), href: '/new' });
    expect(cardHtml().children[1].outerHTML).to.equal('<p><b><a href="/new" title="T">Link label</a></b></p>');
    await apply({
      type: 'setLink', target: target({ fieldIndex: 1 }), href: '/next', buttonStyle: 'strong',
    });
    expect(cardHtml().children[1].outerHTML).to.equal('<p><b><a href="/next" title="T">Link label</a></b></p>');
    live = original.replace('<p><a href="/old">Link label</a></p>', '<p><a href="/docs#">Link label</a></p>');
    select();
    await apply({
      type: 'setLink', target: target({ fieldIndex: 1 }), href: '/docs#', buttonStyle: 'strong',
    });
    expect(cardHtml().children[1].outerHTML).to.equal('<p><strong><a href="/docs#">Link label</a></strong></p>');
  });

  it('still edits the href of links that cannot be buttons', async () => {
    live = original.replace('<h3>Unique title</h3>', '<h3><strong><a href="/h" title="T">Heading</a></strong></h3>')
      .replace('<li>One</li>', '<li><a href="/item">One</a></li>');
    select();
    await apply({ type: 'setLink', target: target(), href: '/heading' });
    await apply({ type: 'setLink', target: target({ fieldIndex: 2, itemIndex: 0 }), href: '/other' });
    expect(cardHtml().children[0].outerHTML).to.equal('<h3><strong><a href="/heading" title="T">Heading</a></strong></h3>');
    expect(live).to.include('<li><a href="/other">One</a></li>');
  });

  it('refuses unsafe hrefs and impossible styles before changing anything', async () => {
    live = original.replace('<h3>Unique title</h3>', '<h3><a href="/h">Heading</a></h3>')
      .replace('<li>One</li>', '<li><a href="/item">One</a></li>');
    select();
    const before = live;
    const writes = [
      [1, { href: '//evil.test/a' }], [1, { href: 'https://user@example.com/' }], [1, { href: '/a\nb' }],
      [1, { href: 'JAVASCRIPT:x' }], [1, { href: 'data:text/html,x' }], [1, { href: 'vbscript:x' }],
      [1, { href: '/new', buttonStyle: 'underline' }],
      [0, { href: '/new', buttonStyle: 'strong' }], [0, { href: '/new', buttonStyle: '' }],
      [{ fieldIndex: 2, itemIndex: 0 }, { href: '/new', buttonStyle: 'em' }],
    ];
    for (const [where, change] of writes) {
      const at = typeof where === 'number' ? { fieldIndex: where } : where;
      await expectError(apply({ type: 'setLink', target: target(at), ...change }), 'INVALID_CHANGE');
      expect(live, JSON.stringify(change)).to.equal(before);
    }
    expect(calls).to.have.length(0);
  });
  it('rebases a second focused field onto an acknowledged HTML replacement', async () => {
    select();
    const session = new EditorSession();
    session.receive(latest());
    const [title, link] = latest().blocks[0].rows[0].cells[0].fields;
    session.draft(title, 'value', 'New title');
    const first = session.edit(title, 'value', 'New title');
    const saving = apply({ type: 'setText', target: title.target, value: 'New title' }, first.request);
    session.draft(link, 'value', 'New label');
    const { reply } = await saving;
    session.receive(latest());
    expect(session.acknowledge(first, 'value', 'New title', reply)).to.equal(true);
    const second = session.edit(link, 'value', 'New label');
    expect(second.conflict).to.equal(false);
    expect(second.request.revision).to.equal(latest().html);
    expect(second.request.liveBlockSignature).to.equal(latest().liveBlockSignature);
    await apply({ type: 'setText', target: link.target, value: 'New label' }, second.request);
    expect(live).to.include('<h3>New title</h3>').and.include('<a href="/old">New label</a>');
    expect(calls).to.have.length(2);
  });
  it('rebases newer typing in the same field without losing acknowledged intermediate text', async () => {
    select();
    const session = new EditorSession();
    session.receive(latest());
    const title = latest().blocks[0].rows[0].cells[0].fields[0];
    session.draft(title, 'value', 'First edit');
    const first = session.edit(title, 'value', 'First edit');
    const saving = apply({ type: 'setText', target: title.target, value: 'First edit' }, first.request);
    session.draft(title, 'value', 'Second edit');
    const { reply } = await saving;
    session.receive(latest());
    expect(session.acknowledge(first, 'value', 'First edit', reply)).to.equal(true);
    const second = session.edit(title, 'value', 'Second edit');
    expect(second.conflict).to.equal(false);
    const next = await apply({ type: 'setText', target: title.target, value: 'Second edit' }, second.request);
    session.receive(latest());
    expect(session.acknowledge(second, 'value', 'Second edit', next.reply)).to.equal(true);
    expect(live).to.include('<h3>Second edit</h3>');
    expect(session.drafts.size).to.equal(0);
  });
  it('sends the updated table when the host snapshot contains a raw block table', async () => {
    live = '<main><div><table><tr><td>hero</td></tr><tr><td><h1>Original</h1></td></tr></table></div></main>';
    select();
    await apply({ type: 'setText', target: target(), value: 'Updated table' });
    expect(calls[0][1]).to.include('<h1>Updated table</h1>');
    expect(latest().blocks[0].rows[0].cells[0].fields[0].value).to.equal('Updated table');
  });
  it('supports list edits, additions, reordering and deletion', async () => {
    select();
    await apply({ type: 'setText', target: target({ fieldIndex: 2, itemIndex: 0 }), value: 'Updated' });
    await apply({ type: 'changeList', target: target({ fieldIndex: 2 }), from: null, to: null });
    await apply({ type: 'changeList', target: target({ fieldIndex: 2 }), from: 0, to: 2 });
    await apply({ type: 'changeList', target: target({ fieldIndex: 2 }), from: 0, to: null });
    expect(new DOMParser().parseFromString(live, 'text/html').querySelector('ul').textContent).to.equal('New itemUpdated');
  });
  it('adds a list item with the supplied value', async () => {
    select();
    await apply({ type: 'changeList', target: target({ fieldIndex: 2 }), from: null, to: null, value: 'dark' });
    expect([...new DOMParser().parseFromString(live, 'text/html').querySelectorAll('li')].at(-1).textContent).to.equal('dark');
  });
  it('supports variant, append, move and delete operations through live replacement', async () => {
    select();
    await apply({ type: 'setBlockVariant', target: latest().selectedBlock, value: 'wide, dark' });
    await apply({ type: 'appendBlockRow', target: latest().selectedBlock, html: '<tr><td><p>Third</p></td></tr>' });
    await apply({ type: 'moveBlockRow', target: latest().selectedBlock, from: 2, to: 0 });
    await apply({ type: 'deleteBlockRow', target: latest().selectedBlock, rowIndex: 1 });
    expect(latest().blocks[0].variant).to.equal('wide, dark');
    expect(latest().blocks[0].rows).to.have.length(2);
    expect(latest().blocks[0].rows[0].cells[0].fields[0].value).to.equal('Third');
  });
  describe('duplicating an item', () => {
    const writes = () => calls.filter(([action]) => action === 'sendHTML');
    const duplicate = (rowIndex) => apply({ type: 'duplicateBlockRow', target: latest().selectedBlock, rowIndex });
    const rowsOf = (selector) => [...new DOMParser().parseFromString(live, 'text/html').querySelector(selector).children];

    it('inserts an exact copy of a div row, attributes included, below it in one write', async () => {
      live = `<main><div><div class="cards">
        <div class="first" data-id="a"><div class="media" data-align="left"><picture><img src="./media_1.png" alt="Alt"></picture></div><div><h3 id="t1">One</h3><p><strong><a href="/go">Go</a></strong></p></div></div>
        <div><div><p>Media</p></div><div><h3>Two</h3></div></div></div></div></main>`;
      select();
      const [source, second] = rowsOf('.cards').map((row) => row.outerHTML);
      await duplicate(0);
      expect(writes()).to.have.length(1);
      expect(rowsOf('.cards').map((row) => row.outerHTML)).to.deep.equal([source, source, second]);
      expect(latest().blocks[0].rows.map((row) => row.cells[1].fields[0].value)).to.deep.equal(['One', 'One', 'Two']);
    });
    it('copies a table row with its row and cell attributes', async () => {
      live = '<main><div><table><tr><td colspan="2">cards</td></tr><tr data-row="1"><td data-cell="a"><p>One</p></td><td><p>1</p></td></tr><tr><td><p>Two</p></td><td><p>2</p></td></tr></table></div></main>';
      select();
      await duplicate(1);
      const rows = [...new DOMParser().parseFromString(live, 'text/html').querySelectorAll('tr')].map((row) => row.outerHTML);
      expect(writes()).to.have.length(1);
      expect(rows.slice(1)).to.deep.equal([
        '<tr data-row="1"><td data-cell="a"><p>One</p></td><td><p>1</p></td></tr>',
        '<tr><td><p>Two</p></td><td><p>2</p></td></tr>',
        '<tr><td><p>Two</p></td><td><p>2</p></td></tr>',
      ]);
    });
    it('refuses without writing when the copy would lose markup', async () => {
      live = '<main><div><div class="cards"><div>Loose text<div><h3>One</h3></div></div></div></div></main>';
      select();
      await expectError(duplicate(0), 'NOT_LOSSLESS');
      await expectError(duplicate(-1), 'INVALID_CHANGE');
      await expectError(duplicate(4), 'INVALID_CHANGE');
      expect(writes()).to.deep.equal([]);
    });
    it('refuses without writing when another row holds content outside its cells', async () => {
      live = '<main><div><div class="cards"><div><div><p>Copy me</p></div></div><div>KEEP THIS TEXT<div><p>Other row</p></div></div></div></div></main>';
      select();
      await expectError(duplicate(0), 'NOT_LOSSLESS');
      live = '<main><div><div class="cards">Stray<div><div><p>Copy me</p></div></div></div></div></main>';
      select();
      await expectError(duplicate(0), 'NOT_LOSSLESS');
      expect(writes()).to.deep.equal([]);
      expect(live).to.include('Stray');
    });
    it('still duplicates a clean block whose rows are separated by whitespace', async () => {
      live = `<main><div><div class="cards">
        <div><div><p>Copy me</p></div></div>
        <div> <div><p>Other row</p></div> </div>
      </div></div></main>`;
      select();
      await duplicate(0);
      expect(writes()).to.have.length(1);
      expect(rowsOf('.cards').map((row) => row.textContent.trim())).to.deep.equal(['Copy me', 'Copy me', 'Other row']);
    });
  });
  describe('rich cells (v2)', () => {
    const page = (...cells) => `<main><div><p>Keep</p><div class="hero"><div>${cells.map((cell) => `<div>${cell}</div>`).join('')}</div></div></div></main>`;
    const writes = () => calls.filter(([action]) => action === 'sendHTML');
    const cell = (index = 0) => latest().blocks[0].rows[0].cells[index];
    const setCell = (value) => apply({ type: 'setCellHtml', target: cell().richTarget, value });
    const open = (...cells) => {
      live = page(...cells);
      select();
    };

    it('refuses two rich values in one write, writing nothing', async () => {
      open('<p>a</p>', '<p>b</p>');
      const changes = [0, 1].map((index) => ({ type: 'setCellHtml', target: cell(index).richTarget, value: `<p>${index}</p>` }));
      const snapshot = latest();
      const error = await actions.applyChanges({
        documentId: snapshot.documentId, revision: snapshot.revision, liveBlockSignature: snapshot.liveBlockSignature, changes,
      }).catch((caught) => caught);
      expect(error).to.include({ code: 'INVALID_CHANGE', unsent: true });
      expect(writes()).to.have.length(0);
    });

    [
      ['a cell it cannot preserve', '<p><span class="note">a</span></p>', '<p>b</p>', 'READ_ONLY'],
      ['live-only editor markup', '<p>a</p>', '<p data-prose-index="1">b</p>', 'INVALID_CHANGE'],
      ['a script', '<p>a</p>', '<script>parent.richProbe = 1</script><p>b</p>', 'INVALID_CHANGE'],
    ].forEach(([name, current, value, code]) => {
      it(`refuses ${name} without writing`, async () => {
        open(current);
        await expectError(setCell(value), code);
        expect(writes()).to.have.length(0);
      });
    });

    [
      ['the canonical DA form of a valid value', '<p>a</p>', '<p><strong><em>x</em></strong> <b>y</b></p>', '<p><em><strong>x</strong></em> <strong>y</strong></p>'],
      ['a cell that only carries live DA markup, guarded by the raw live HTML',
        '<h2 data-prose-index="4">One<br class="ProseMirror-yjs-selection" style="color: red">two</h2><p>Hi<span class="ProseMirror-yjs-cursor">Ann</span></p>',
        '<h2>One</h2>', '<h2>One</h2>'],
    ].forEach(([name, current, value, written]) => {
      it(`writes ${name}`, async () => {
        open(current);
        const raw = live;
        await setCell(value);
        expect(writes().map(([, , options]) => options.expected.html)).to.deep.equal([raw]);
        expect(new DOMParser().parseFromString(live, 'text/html').querySelector('.hero > div > div').innerHTML).to.equal(written);
      });
    });

    // [name, sent, the host's reply cell, a newer live cell arriving first, expected received]
    [
      ['built from the reply', '<p><em><strong><a href="/g">Go</a></strong></em></p>', null, null,
        { ok: true, key: '<p><em><strong><a href="/g">Go</a></strong></em></p>' }],
      ['reading live DA markup in the reply as the same value', '<p><strong>b</strong></p>', '<p data-prose-index="3"><strong>b</strong></p>', null,
        { ok: true, key: '<p><strong>b</strong></p>' }],
      ['for the exact reply when a newer live document arrived first', '<p>A</p>', '<p>A</p>', '<p>B from someone else</p>', { ok: true, key: '<p>A</p>' }],
      ['marking an unreadable reply cell not ok', '<p>A</p>', '<p><font color="red">A</font></p>', null, { ok: false }],
    ].forEach(([name, sent, replied, newer, received]) => {
      it(`returns an acknowledgement ${name}`, async () => {
        open('<p>a</p>', '<p>other</p>');
        const send = sdk.actions.sendHTML;
        if (replied) {
          sdk.actions.sendHTML = async (html, options) => {
            const reply = await send(html, options);
            if (newer) actions.receiveLiveDocument({ html: page(newer), selection: { blockIndex: 0 }, editable: true });
            return { ...reply, html: reply.html.replace(sent, replied) };
          };
        }
        const { richAck } = await setCell(sent);
        sdk.actions.sendHTML = send;
        expect(richAck.sentKey).to.equal(sent);
        expect(richAck.received).to.deep.include(received);
        if (!received.ok) expect(richAck.received).to.not.have.property('key');
        if (newer) expect(latest().html).to.include('B from someone else');
      });
    });

    it('does not retry or write again after a failed host write', async () => {
      open('<p>a</p>');
      resultError = 'STALE_LIVE';
      await expectError(setCell('<p>b</p>'), 'STALE_LIVE');
      expect(writes()).to.have.length(1);
    });
  });

  describe('optional-row change batches', () => {
    const heroRows = (...rows) => rows.map((cells) => `<div>${cells.map((cell) => `<div>${cell}</div>`).join('')}</div>`).join('');
    const heroDiv = `<main><div><p>Keep</p><div class="hero">${heroRows(['<h1>Headline</h1>'], ['align', 'left'])}</div></div></main>`;
    const heroTable = '<main><div><p>Keep</p><table><tr><td colspan="2">hero</td></tr><tr><td colspan="2"><h1>Headline</h1></td></tr><tr><td>align</td><td>left</td></tr></table></div></main>';
    const batch = (changes, snapshot = latest()) => actions.applyChanges({
      documentId: snapshot.documentId, revision: snapshot.revision, liveBlockSignature: snapshot.liveBlockSignature, changes,
    });
    const rowValues = () => latest().blocks[0].rows.map((row) => row.cells.map((cell) => cell.fields.map((field) => field.value).join('|')));
    const insertScale = (value, html = '<p>1</p>') => [
      { type: 'appendBlockRow', target: latest().selectedBlock, html: `<tr><td>scale</td><td>${html}</td></tr>` },
      { type: 'moveBlockRow', target: latest().selectedBlock, from: 2, to: 1 },
      { type: 'setText', target: { ...latest().selectedBlock, rowIndex: 1, cellIndex: 1, fieldIndex: 0 }, value },
    ];
    const writes = () => calls.filter(([action]) => action === 'sendHTML');

    for (const [name, html, rows] of [['source div', heroDiv, '.hero > div:not(:has(td))'], ['raw table', heroTable, 'tr']]) {
      it(`applies an append, move and setText batch as one escaped write: ${name}`, async () => {
        live = html;
        select();
        await batch(insertScale('<b>1.2</b> & up\nnext'));
        expect(writes()).to.have.length(1);
        expect(writes()[0][1]).to.include('&lt;b&gt;1.2&lt;/b&gt; &amp; up<br>next');
        expect(rowValues()).to.deep.equal([['Headline'], ['scale', '<b>1.2</b> & up\nnext'], ['align', 'left']]);
        expect(live).to.include('Keep');
        expect(new DOMParser().parseFromString(live, 'text/html').querySelectorAll(rows)).to.have.length(rows === 'tr' ? 4 : 3);
      });
    }

    it('keeps multiline text in a bare cell readable and editable', async () => {
      live = heroDiv;
      select();
      await batch(insertScale('first\nsecond', '1'));
      expect(writes()[0][1]).to.include('<p>first<br>second</p>');
      expect(rowValues()[1]).to.deep.equal(['scale', 'first\nsecond']);
      await batch([{ type: 'setText', target: { ...latest().selectedBlock, rowIndex: 1, cellIndex: 1, fieldIndex: 0 }, value: 'Replacement' }]);
      expect(rowValues()[1]).to.deep.equal(['scale', 'Replacement']);
    });

    it('writes nothing when any change in the batch is invalid', async () => {
      live = heroDiv;
      select();
      const before = live;
      const invalidMove = insertScale('2');
      invalidMove[1] = { ...invalidMove[1], to: 99 };
      await expectError(batch(invalidMove), 'INVALID_CHANGE');
      await expectError(batch(insertScale('x', '<p>A <b>rich</b> value</p>')), 'READ_ONLY');
      expect(writes()).to.have.length(0);
      expect(live).to.equal(before);
    });

    it('deletes the actual page row index and keeps the final content row', async () => {
      live = `<main><div><div class="hero">${heroRows(['<h1>Headline</h1>'], ['align', 'left'], ['scale', '2'])}</div></div></main>`;
      select();
      await apply({ type: 'deleteBlockRow', target: latest().selectedBlock, rowIndex: 2 });
      await apply({ type: 'deleteBlockRow', target: latest().selectedBlock, rowIndex: 0 });
      expect(rowValues()).to.deep.equal([['align', 'left']]);
      await expectError(apply({ type: 'deleteBlockRow', target: latest().selectedBlock, rowIndex: 0 }), 'INVALID_CHANGE');
      expect(rowValues()).to.deep.equal([['align', 'left']]);
    });
  });
  it('can safely target an identical block by its live ordinal', async () => {
    const doc = new DOMParser().parseFromString(live, 'text/html');
    const block = doc.querySelector('.cards');
    block.after(block.cloneNode(true));
    live = doc.querySelector('main').outerHTML;
    select(1);
    await apply({ type: 'setText', target: target(), value: 'Only second block' });
    const blocks = new DOMParser().parseFromString(live, 'text/html').querySelectorAll('.cards');
    expect(blocks[0].textContent).to.include('Unique title');
    expect(blocks[1].textContent).to.include('Only second block');
  });
  it('rejects stale drafts and wrong selections before posting', async () => {
    select();
    const captured = latest();
    const change = { type: 'setText', target: target(), value: 'No' };
    select(0, original.replace('Unique title', 'Collaborator edit'));
    await expectError(apply(change, captured), 'STALE_LIVE');
    select();
    select(null);
    await expectError(apply(change, latest()), 'WRONG_SELECTION');
    expect(calls).to.have.length(0);
  });
  it('surfaces host-side stale state, permission, unsupported and timeout failures without clearing the snapshot', async () => {
    select();
    const before = latest();
    for (const error of ['STALE_LIVE', 'READ_ONLY', 'unsupported', 'timeout']) {
      resultError = error;
      await expectError(apply({ type: 'setText', target: target(), value: 'No' }), error);
      expect(latest()).to.equal(before);
    }
  });
  it('keeps read-only live documents non-editable and refuses unsupported SDKs', async () => {
    select(0, live, false);
    expect(latest().editable).to.equal(false);
    await expectError(apply({ type: 'setText', target: target(), value: 'No' }), 'READ_ONLY');
    select();
    delete sdk.capabilities.sendHTMLReplace;
    await expectError(apply({ type: 'setText', target: target(), value: 'No' }), 'UNSUPPORTED');
    expect(calls).to.have.length(0);
  });
  it('does not overwrite a newer live update with an older acknowledgement', async () => {
    select();
    sdk.actions.sendHTML = async () => {
      actions.receiveLiveDocument({ html: original.replace('Unique title', 'Newer edit'), selection: { blockIndex: 0 } });
      return { ok: true, html: original.replace('Unique title', 'Acknowledged edit'), selection: { blockIndex: 0 } };
    };
    await apply({ type: 'setText', target: target(), value: 'Acknowledged edit' });
    expect(latest().html).to.include('Newer edit');
  });
  it('blocks overlapping replacements and ignores late replies after removal', async () => {
    select();
    let release;
    sdk.actions.sendHTML = () => new Promise((resolve) => { release = resolve; });
    const pending = apply({ type: 'setText', target: target(), value: 'Pending' });
    await expectError(apply({ type: 'setText', target: target(), value: 'Overlap' }), 'BUSY');
    actions.dispose();
    release({ ok: true, html: original, selection: { blockIndex: 0 } });
    await expectError(pending, 'WRONG_DOCUMENT');
    expect(actions.receiveLiveDocument({ html: original, selection: { blockIndex: null } })).to.equal(null);
  });
  it('marks only failures that certainly wrote nothing as unsent', async () => {
    const caught = async (promise) => { try { await promise; } catch (error) { return error; } return null; };
    select();
    expect(await caught(apply({ type: 'setText', target: target({ rowIndex: 9 }), value: 'No' })))
      .to.include({ code: 'INVALID_CHANGE', unsent: true });
    resultError = 'REPLACE_FAILED';
    expect(await caught(apply({ type: 'setText', target: target(), value: 'No' })))
      .to.include({ code: 'REPLACE_FAILED', unsent: true });
    resultError = null;
    sdk.actions.sendHTML = async () => ({ ok: true });
    const ambiguous = await caught(apply({ type: 'setText', target: target(), value: 'No' }));
    expect(ambiguous.code).to.equal('INVALID_RESPONSE');
    expect(ambiguous.unsent).to.equal(undefined);
  });
  it('rejects malformed live snapshots and acknowledgements', async () => {
    select();
    sdk.actions.sendHTML = async () => ({ ok: true });
    await expectError(apply({ type: 'setText', target: target(), value: 'No' }), 'INVALID_RESPONSE');
    expect(() => actions.receiveLiveDocument({ html: live, selection: { blockIndex: -1 } })).to.throw('valid live document');
  });
  it('allows single images but keeps partially formatted text and ambiguous image fields read-only', () => {
    const block = describeBlock({ html: '<table><tr><td>Hero (wide)</td></tr><tr><td><p>Partially <strong>rich</strong></p><picture><img src="/image.png"></picture></td></tr></table>' });
    expect(block.name).to.equal('Hero');
    expect(block.variant).to.equal('wide');
    expect(block.rows[0].cells[0].fields.map((field) => field.readOnly)).to.deep.equal([true, false]);
    const ambiguous = describeBlock({ html: '<table><tr><td>Hero</td></tr><tr><td><p>Caption<img src="/one.png"></p><p><img src="/one.png"><img src="/two.png"></p></td></tr></table>' });
    expect(ambiguous.rows[0].cells[0].fields.every((field) => field.readOnly)).to.equal(true);
  });
  it('uploads only the asset with authentication and applies its returned URL through guarded replacement', async () => {
    select();
    serveUpload();
    const request = imageRequest();
    const file = imageFile();
    const { src } = await actions.uploadImage(request, file);
    expect(calls).to.have.length(1);
    const [, url, options] = calls[0];
    expect(url).to.match(/^https:\/\/admin\.da\.live\/source\/org\/site\/\.page\/photo-[\da-f-]+\.png$/);
    expect(options.method).to.equal('POST');
    expect(options.body).to.be.instanceOf(FormData);
    const uploaded = options.body.get('data');
    expect(uploaded.name).to.equal(url.split('/').pop());
    expect(uploaded.type).to.equal('image/png');
    expect(await uploaded.text()).to.equal(await file.text());
    expect(live).to.equal(original);
    await apply({ type: 'setImage', target: request.target, src });
    expect(calls[1][0]).to.equal('sendHTML');
    expect(calls[1][2]).to.deep.equal({ replace: true, expected: { html: original, blockIndex: 0 } });
    expect(latest().blocks[0].rows[0].cells[0].fields[3].value).to.equal(src);
    await apply({ type: 'setText', target: target(), value: 'After image replacement' });
    expect(live).to.include(src).and.include('After image replacement').and.include('Keep outside content');
  });
  it('uses the configured API environment, document folder and unique asset names', async () => {
    sdk.context = { path: '/folder/demo.html' };
    actions.dispose();
    actions = createDocumentActions(sdk, {
      admin: 'https://stage-admin.da.live', onSnapshot: (snapshot) => snapshots.push(snapshot),
    });
    select();
    serveUpload();
    await actions.uploadImage(imageRequest(), imageFile());
    await actions.uploadImage(imageRequest(), imageFile());
    expect(calls[0][1]).to.match(/^https:\/\/stage-admin\.da\.live\/source\/org\/site\/folder\/\.demo\/photo-/);
    expect(calls[0][1]).not.to.equal(calls[1][1]);
  });
  it('preserves alt text, picture structure and enclosing links while replacing all old responsive sources', async () => {
    live = original.replace('<picture><img src="/media.png"></picture>',
      '<a href="/destination"><picture><source srcset="/small.png 1x, /large.png 2x" type="image/png" sizes="50vw" media="(min-width: 600px)"><img src="/media.png" srcset="/large.png 2x" sizes="50vw" width="100" height="50" alt="Keep this alt"></picture></a>');
    select();
    await apply({ type: 'setImage', target: target({ fieldIndex: 3 }), src: 'https://content.da.live/new.jpg' });
    const doc = new DOMParser().parseFromString(live, 'text/html');
    const image = doc.querySelector('img');
    expect(image.getAttribute('src')).to.equal('https://content.da.live/new.jpg');
    expect(image.alt).to.equal('Keep this alt');
    expect(image.closest('a').getAttribute('href')).to.equal('/destination');
    for (const attribute of ['srcset', 'sizes', 'width', 'height']) expect(image.hasAttribute(attribute)).to.equal(false);
    const source = doc.querySelector('source');
    expect(source.getAttribute('srcset')).to.equal('https://content.da.live/new.jpg');
    expect(source.getAttribute('media')).to.equal('(min-width: 600px)');
    expect(source.hasAttribute('type')).to.equal(false);
    expect(source.hasAttribute('sizes')).to.equal(false);
  });
  describe('image alt text (A-09)', () => {
    const plain = '<picture><img src="/media.png"></picture>';
    const responsive = '<a href="/destination"><picture><source srcset="/small.png 1x, /large.png 2x" type="image/png" sizes="50vw" media="(min-width: 600px)"><img src="/media.png" srcset="/large.png 2x" sizes="50vw" width="100" height="50" alt="Old alt"></picture></a>';
    const withImage = (markup) => original.replace(plain, markup);
    const imageField = (snapshot = latest()) => snapshot.blocks[0].rows[0].cells[0].fields[3];
    const parsed = () => new DOMParser().parseFromString(live, 'text/html');
    const sends = () => calls.filter(([action]) => action === 'sendHTML');
    const setAlt = (value, extra = {}) => apply({ type: 'setImageAlt', target: target({ fieldIndex: 3 }), value, ...extra });
    const otherAttributes = (node) => [...node.attributes].filter(({ name }) => name !== 'alt')
      .map(({ name, value }) => [name, value]);

    it('describes absent, empty, whitespace and literal alt as distinct raw states with the source', () => {
      [
        ['<img src="/media.png">', '', null],
        ['<img src="/media.png" alt="">', '', ''],
        ['<img src="/media.png" alt="   ">', '   ', '   '],
        ['<img src="/media.png" alt="A &quot;cat&quot; &amp; &lt;b&gt;dog&lt;/b&gt;">', 'A "cat" & <b>dog</b>', 'A "cat" & <b>dog</b>'],
      ].forEach(([markup, alt, raw]) => {
        live = withImage(`<picture>${markup}</picture>`);
        select();
        expect(imageField()).to.include({
          type: 'image', value: '/media.png', alt, readOnly: false, imageAltState: JSON.stringify(['/media.png', raw]),
        });
      });
    });

    it('describes an editable image without a source with an empty source in its state', () => {
      live = withImage('<picture><img alt="No source"></picture>');
      select();
      expect(imageField()).to.include({
        type: 'image', value: '', readOnly: false, imageAltState: JSON.stringify(['', 'No source']),
      });
    });

    it('writes literal alt text through the guarded replacement, changing nothing but the alt attribute', async () => {
      live = withImage(responsive);
      select();
      const before = parsed();
      const expectedHtml = live;
      const value = '  He said "hi" & <b>bye</b> \'now\'  ';
      const result = await setAlt(value);
      expect(sends()).to.have.length(1);
      expect(sends()[0][2]).to.deep.equal({ replace: true, expected: { html: expectedHtml, blockIndex: 0 } });
      const after = parsed();
      const image = after.querySelector('img');
      expect(image.getAttribute('alt')).to.equal(value);
      expect(after.querySelector('b'), 'alt text is never parsed as markup').to.equal(null);
      expect(otherAttributes(image)).to.deep.equal(otherAttributes(before.querySelector('img')));
      expect(after.querySelector('source').outerHTML).to.equal(before.querySelector('source').outerHTML);
      expect(image.closest('a')?.getAttribute('href')).to.equal('/destination');
      expect(after.querySelectorAll('img, picture, source, a[href="/destination"]')).to.have.length(4);
      expect(live).to.include('Keep outside content').and.include('Unique title');
      const state = JSON.stringify(['/media.png', value]);
      expect(imageField().imageAltState).to.equal(state);
      expect(imageField(result.reply).imageAltState, 'the exact reply carries the stored state').to.equal(state);
    });

    it('writes Decorative as a present empty alt and removes the attribute for null', async () => {
      live = withImage(responsive);
      select();
      const before = parsed();
      await setAlt('');
      let image = parsed().querySelector('img');
      expect([image.hasAttribute('alt'), image.getAttribute('alt')]).to.deep.equal([true, '']);
      expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', '']));
      await setAlt(null);
      image = parsed().querySelector('img');
      expect(image.hasAttribute('alt')).to.equal(false);
      expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', null]));
      expect(imageField().alt).to.equal('');
      expect(otherAttributes(image)).to.deep.equal(otherAttributes(before.querySelector('img')));
      expect(parsed().querySelector('source').outerHTML).to.equal(before.querySelector('source').outerHTML);
      expect(image.closest('a')?.getAttribute('href')).to.equal('/destination');
      expect(sends()).to.have.length(2);
    });

    describe('when the live HTML drops an empty alt', () => {
      const settle = () => new Promise((resolve) => { setTimeout(resolve); });
      const sentImage = (index) => new DOMParser().parseFromString(sends()[index][1], 'text/html').querySelector('img');
      const dropEmptyAlt = () => {
        const send = sdk.actions.sendHTML;
        sdk.actions.sendHTML = async (html, options) => {
          const result = await send(html, options);
          live = live.replaceAll(' alt=""', '');
          return result.ok ? { ...result, html: live } : result;
        };
      };
      const savedPage = (markup) => {
        sdk.actions.daFetch = async (url) => {
          sourceReads.push(url);
          return new Response(withImage(markup));
        };
      };

      it('keeps Decorative, then a cleared alt, as written when the reply omits the empty attribute', async () => {
        dropEmptyAlt();
        select();
        const result = await setAlt('');
        expect([sentImage(0).hasAttribute('alt'), sentImage(0).getAttribute('alt')]).to.deep.equal([true, '']);
        expect(parsed().querySelector('img').hasAttribute('alt'), 'the host omits it').to.equal(false);
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', '']));
        expect(imageField(result.reply).imageAltState).to.equal(JSON.stringify(['/media.png', '']));
        await setAlt(null);
        expect(sentImage(1).hasAttribute('alt')).to.equal(false);
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', null]));
      });

      it('keeps Decorative on the image written, not on another image with the same source', async () => {
        live = original.replace('</main>', `<div><div class="hero"><div><div>${plain}</div></div></div></div></main>`);
        dropEmptyAlt();
        select();
        await setAlt('');
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', '']));
        select(1);
        expect(latest().blocks[1].rows[0].cells[0].fields[0].imageAltState).to.equal(JSON.stringify(['/media.png', null]));
      });

      it('reads a decorative image from the saved page and keeps it through another field write', async () => {
        dropEmptyAlt();
        savedPage('<picture><img src="/media.png" alt=""></picture>');
        select();
        await settle();
        expect(sourceReads).to.deep.equal(['https://admin.da.live/source/org/site/page.html']);
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', '']));
        await apply({ type: 'setText', target: target(), value: 'New title' });
        expect(sentImage(0).getAttribute('alt'), 'an unrelated write does not drop Decorative').to.equal('');
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', '']));
      });

      describe('across row changes', () => {
        const altStates = () => latest().blocks[0].rows
          .map((row) => JSON.parse(row.cells[0].fields.find(({ type }) => type === 'image').imageAltState)[1]);
        beforeEach(() => {
          live = original.replace('<h3>Second title</h3>', `<h3>Second title</h3>${plain}`);
          dropEmptyAlt();
        });

        it('moves what is known about each image with its row', async () => {
          savedPage('<picture><img src="/media.png" alt=""></picture>');
          select();
          await settle();
          expect(altStates(), 'saved alt="" on every copy of the source').to.deep.equal(['', '']);
          await setAlt(null);
          expect(altStates()).to.deep.equal([null, '']);
          await apply({ type: 'moveBlockRow', target: latest().selectedBlock, from: 0, to: 1 });
          expect(altStates()).to.deep.equal(['', null]);
          expect(sends().at(-1)[1]).to.not.include('data-ew-no-alt');
        });

        it('keeps Decorative on the image left after an earlier row is deleted', async () => {
          select();
          await apply({ type: 'setImageAlt', target: target({ rowIndex: 1, fieldIndex: 1 }), value: '' });
          expect(altStates()).to.deep.equal([null, '']);
          await apply({ type: 'deleteBlockRow', target: latest().selectedBlock, rowIndex: 0 });
          expect(altStates()).to.deep.equal(['']);
        });

        it('keeps Decorative on both the image and its copy when the row is duplicated', async () => {
          select();
          await setAlt('');
          await apply({ type: 'duplicateBlockRow', target: latest().selectedBlock, rowIndex: 0 });
          expect(altStates()).to.deep.equal(['', '', null]);
        });
      });

      it('leaves an image without alt in the saved page as missing, and forgets a write the host refused', async () => {
        savedPage('<picture><img src="/media.png"></picture>');
        select();
        await settle();
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', null]));
        resultError = 'REPLACE_FAILED';
        await expectError(setAlt(''), 'REPLACE_FAILED');
        resultError = null;
        select(0, `${live} `);
        expect(imageField().imageAltState).to.equal(JSON.stringify(['/media.png', null]));
        expect(sourceReads, 'the saved page is read once').to.have.length(1);
      });
    });

    it('writes alt on an editable image that has no source', async () => {
      live = withImage('<picture><img></picture>');
      select();
      await setAlt('Described');
      const image = parsed().querySelector('img');
      expect([image.hasAttribute('src'), image.getAttribute('alt')]).to.deep.equal([false, 'Described']);
    });

    it('rejects values other than a string or null without sending HTML', async () => {
      live = withImage(responsive);
      select();
      const before = live;
      for (const value of [undefined, 0, 1, false, true, {}, ['x'], { toString: () => 'x' }]) {
        await expectError(setAlt(value), 'INVALID_CHANGE');
      }
      await expectError(apply({ type: 'setImageAlt', target: target({ fieldIndex: 3 }) }), 'INVALID_CHANGE');
      expect(sends()).to.have.length(0);
      expect(live).to.equal(before);
    });

    it('rejects alt changes on read-only images, non-image fields and stale snapshots without sending HTML', async () => {
      live = `<main><div><div class="cards">
        <div><div><p><img src="/one.png" alt="One"><img src="/two.png"></p></div></div>
        <div><div><p>Caption <img src="/three.png"></p></div></div>
      </div></div></main>`;
      select();
      const fields = latest().blocks[0].rows.map((row) => row.cells[0].fields[0]);
      expect(fields.map(({ type, readOnly }) => [type, readOnly])).to.deep.equal([['image', true], ['image', true]]);
      for (const rowIndex of [0, 1]) {
        await expectError(apply({ type: 'setImageAlt', target: target({ rowIndex }), value: 'No' }), 'READ_ONLY');
      }
      live = original;
      select();
      await expectError(apply({ type: 'setImageAlt', target: target(), value: 'No' }), 'INVALID_CHANGE');
      const stale = latest();
      select(0, original.replace('Unique title', 'Collaborator'));
      await expectError(apply({ type: 'setImageAlt', target: target({ fieldIndex: 3 }), value: 'No' }, stale), 'STALE_LIVE');
      expect(sends()).to.have.length(0);
    });

    it('keeps a decorative empty alt when the image is replaced', async () => {
      live = withImage('<picture><img src="/media.png" alt=""></picture>');
      select();
      await apply({ type: 'setImage', target: target({ fieldIndex: 3 }), src: 'https://content.da.live/new.jpg' });
      const image = parsed().querySelector('img');
      expect([image.getAttribute('src'), image.hasAttribute('alt'), image.getAttribute('alt')])
        .to.deep.equal(['https://content.da.live/new.jpg', true, '']);
      expect(imageField().imageAltState).to.equal(JSON.stringify(['https://content.da.live/new.jpg', '']));
    });
  });
  it('rejects invalid, empty, oversized and unsafe filenames before uploading', async () => {
    select();
    const invalid = [
      null, new File([], 'empty.png', { type: 'image/png' }),
      new File(['x'], 'image.webp', { type: 'image/webp' }),
      new File(['x'], 'image.png', { type: 'text/html' }),
      new File(['x'], '../image.png', { type: 'image/png' }),
      new File(['x'], 'image.constructor'),
    ];
    for (const file of invalid) await expectError(actions.uploadImage(imageRequest(), file), 'INVALID_FILE');
    const file = imageFile();
    Object.defineProperty(file, 'size', { value: MAX_IMAGE_BYTES + 1, configurable: true });
    await expectError(actions.uploadImage(imageRequest(), file), 'IMAGE_TOO_LARGE');
    expect(calls).to.have.length(0);
    Object.defineProperty(file, 'size', { value: MAX_IMAGE_BYTES });
    serveUpload();
    expect((await actions.uploadImage(imageRequest(), file)).src).to.include('https://content.da.live/');
  });
  it('surfaces failed uploads and missing or unsafe URLs without sending editor HTML', async () => {
    select();
    serveUpload({}, 403);
    await expectError(actions.uploadImage(imageRequest(), imageFile()), 'UPLOAD_FAILED');
    for (const payload of [{}, { source: { contentUrl: 'data:image/png;base64,a' } }, { source: { contentUrl: '/broken.png' } }, { source: { contentUrl: 'https://' } }]) {
      serveUpload(payload);
      await expectError(actions.uploadImage(imageRequest(), imageFile()), 'INVALID_IMAGE');
    }
    expect(calls.every(([action]) => action === 'daFetch')).to.equal(true);
    serveUpload();
    expect(await actions.uploadImage(imageRequest(), imageFile())).to.have.property('src');
  });
  it('accepts supported image formats and restores availability after network or malformed response failures', async () => {
    select();
    for (const [name, type] of [
      ['photo.JPG', 'image/jpeg'], ['photo.jpeg', 'image/jpeg'],
      ['photo.gif', 'image/gif'], ['photo.svg', 'image/svg+xml'], ['photo.png', ''],
    ]) {
      serveUpload();
      expect(await actions.uploadImage(imageRequest(), new File(['image'], name, { type }))).to.have.property('src');
      expect(calls[calls.length - 1][2].body.get('data').type).to.equal(type || 'image/png');
    }
    for (const fetch of [
      async () => { throw new Error('Network unavailable'); },
      async () => new Response('not JSON'),
    ]) {
      sdk.actions.daFetch = fetch;
      let error;
      try { await actions.uploadImage(imageRequest(), imageFile()); } catch (caught) { error = caught; }
      expect(error).to.be.instanceOf(Error);
      expect(calls.some(([action]) => action === 'sendHTML')).to.equal(false);
    }
    serveUpload();
    expect(await actions.uploadImage(imageRequest(), imageFile())).to.have.property('src');
  });
  it('refuses stale, read-only and non-image upload targets before fetching', async () => {
    select();
    const captured = imageRequest();
    select(0, original.replace('Unique title', 'Changed'));
    await expectError(actions.uploadImage(captured, imageFile()), 'STALE_LIVE');
    select(0, live, false);
    await expectError(actions.uploadImage(imageRequest(), imageFile()), 'READ_ONLY');
    select();
    await expectError(actions.uploadImage({ ...imageRequest(), target: target() }, imageFile()), 'READ_ONLY');
    expect(calls).to.have.length(0);
  });
  it('blocks overlapping operations and rejects changes to the document or selection during upload', async () => {
    select();
    let release;
    sdk.actions.daFetch = () => new Promise((resolve) => { release = resolve; });
    const pending = actions.uploadImage(imageRequest(), imageFile());
    await expectError(actions.uploadImage(imageRequest(), imageFile()), 'BUSY');
    await expectError(apply({ type: 'setText', target: target(), value: 'Overlap' }), 'BUSY');
    select(null);
    release(new Response(JSON.stringify({ source: { contentUrl: 'https://content.da.live/new.png' } })));
    await expectError(pending, 'WRONG_SELECTION');
    select();
    const stale = actions.uploadImage(imageRequest(), imageFile());
    select(0, original.replace('Unique title', 'Collaborator'));
    release(new Response(JSON.stringify({ source: { contentUrl: 'https://content.da.live/new.png' } })));
    await expectError(stale, 'STALE_LIVE');
    const disposed = actions.uploadImage(imageRequest(), imageFile());
    actions.dispose();
    release(new Response(JSON.stringify({ source: { contentUrl: 'https://content.da.live/new.png' } })));
    await expectError(disposed, 'WRONG_DOCUMENT');
    expect(calls).to.have.length(0);
  });
  describe('variant header writer', () => {
    const parsed = () => new DOMParser().parseFromString(live, 'text/html');
    const setVariant = (value) => apply({ type: 'setBlockVariant', target: latest().selectedBlock, value });

    it('writes Name (a, b) on a table, keeping an opening parenthesis, and Name when cleared', async () => {
      live = `<main><div><table><tbody><tr><td>Hero (dark)</td></tr><tr><td><p>Hero body</p></td></tr></tbody></table>
        <table><tbody><tr><td>Other (x, y)</td></tr><tr><td><p>Other body</p></td></tr></tbody></table></div></main>`;
      select();
      const headers = () => [...parsed().querySelectorAll('table')].map((table) => table.rows[0].textContent);
      await setVariant('a(b, wide');
      expect(headers()).to.deep.equal(['Hero (a(b, wide)', 'Other (x, y)']);
      expect(latest().blocks[0].variant).to.equal('a(b, wide');
      await setVariant('');
      expect(headers()).to.deep.equal(['Hero', 'Other (x, y)']);
      expect(parsed().querySelector('table p').textContent).to.equal('Hero body');
    });

    it('writes one class per token on a div block, hyphenating multi-word tokens like EDS', async () => {
      select();
      const block = () => parsed().querySelector('main > div > div[class]');
      const rows = () => [...block().children].map((row) => row.outerHTML);
      const body = rows();
      await setVariant('compact, Text  Start');
      expect(block().className).to.equal('cards compact Text-Start');
      expect(latest().blocks[0].variant).to.equal('compact, Text-Start');
      await setVariant('');
      expect(block().className).to.equal('cards');
      expect(rows()).to.deep.equal(body);
    });

    it('reads a multi-word switch back on after the div write and turns it off again', async () => {
      select();
      const fields = [{ block: 'cards', field: 'Full bleed', type: 'boolean', token: 'Full Bleed' }];
      const toggle = (on) => {
        const [{ token }] = getTokenFields(fields, 'cards', latest().blocks[0].variant);
        return setVariant(replaceTokens(latest().blocks[0].variant, [token], on ? [token] : []));
      };
      await toggle(true);
      expect(hasToken(latest().blocks[0].variant, 'Full Bleed')).to.equal(true);
      await toggle(false);
      expect(parsed().querySelector('main > div > div[class]').className).to.equal('cards compact');
    });
  });
});
