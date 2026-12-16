import { expect } from '@esm-bundle/chai';
import {
  parseVariants, getBlockTableHtml, getBlockFieldTemplate, getBlockVariantOptions,
  getBlockVariantChoices, configureLibrary, loadBlockLibrary, loadSiteSettings, loadStylesheet, resetBlockLibraryCache,
  siteSettingsUrl, getMultiBlockTemplateRow,
} from '../../../tools/block-editor/library.js';
import {
  getConfig, validateBase, isLocalHost, setAdminEnvironment, ADMIN_URLS,
} from '../../../tools/block-editor/config.js';
import { describeBlock } from '../../../tools/block-editor/document.js';
import { buildBlockFieldDefinitions, resolveBlockFields } from '../../../tools/block-editor/fields.js';

describe('block editor library authentication', () => {
  const da = { name: 'DA', base: 'https://content.da.live/org/site', authenticated: true };
  const aem = { name: 'AEM', base: 'https://main--site--org.aem.page', authenticated: false };
  let originalFetch;

  beforeEach(() => {
    originalFetch = window.fetch;
    resetBlockLibraryCache();
  });
  afterEach(() => {
    window.fetch = originalFetch;
    configureLibrary(undefined);
    resetBlockLibraryCache();
  });

  [
    [da, da], [aem, aem], [da, aem], [aem, da],
  ].forEach(([index, template]) => {
    it(`loads ${index.name} indexes and ${template.name} templates with destination-specific authentication`, async () => {
      const indexUrl = `${index.base}/library/blocks.json`;
      const templatePath = `${template.base}/library/cards`;
      const templateUrl = `${templatePath}${template === aem ? '.plain.html' : ''}`;
      const sdkCalls = [];
      const requests = [];
      window.fetch = async (url, options) => {
        const authorization = new Headers(options?.headers).get('Authorization');
        requests.push({ url, authorization, cache: options?.cache });
        const authenticated = url === indexUrl ? index.authenticated : template.authenticated;
        if (authenticated && authorization !== 'Bearer test-token') return new Response('', { status: 401 });
        if (!authenticated && authorization) throw new Error('Public libraries must not receive Authorization.');
        expect([indexUrl, templateUrl]).to.include(url);
        return new Response(url === indexUrl
          ? JSON.stringify({ data: [{ name: 'Cards', path: templatePath }] })
          : '<main><div><div class="cards"><div><div>Card</div></div></div></div></main>');
      };
      configureLibrary({
        getEditorConfig: async () => ({ configs: [{ library: { data: [{ title: 'Blocks', path: indexUrl }] } }] }),
        daFetch: (url, options) => {
          sdkCalls.push({ url, options });
          return window.fetch(url, { ...options, headers: { Authorization: 'Bearer test-token' } });
        },
      });

      const loaded = await loadBlockLibrary('org', 'site');
      expect(loaded.blocks).to.have.length(1);
      expect(loaded.warnings).to.deep.equal([]);
      expect(requests).to.deep.equal([
        { url: indexUrl, authorization: index.authenticated ? 'Bearer test-token' : null, cache: 'no-cache' },
        { url: templateUrl, authorization: template.authenticated ? 'Bearer test-token' : null, cache: 'no-cache' },
      ]);
      expect(sdkCalls).to.deep.equal([
        ...(index.authenticated ? [{ url: indexUrl, options: { noRedirect: true, cache: 'no-cache' } }] : []),
        ...(template.authenticated ? [{ url: templateUrl, options: { noRedirect: true, cache: 'no-cache' } }] : []),
      ]);
    });
  });

  it('does not authenticate other origins or DA lookalikes', async () => {
    const origins = [
      'https://content.da.live.example.com', 'https://other.content.da.live',
      'http://content.da.live', 'https://content.da.live:8443', 'https://library.example.com',
      'https://main--site--org.aem.live', 'https://main--site--org.hlx.page',
      'https://main--site--org.hlx.live', window.location.origin,
    ];
    const sources = origins.map((origin) => `${origin}/library/blocks.json`);
    const requests = [];
    window.fetch = async (url, options) => {
      requests.push(url);
      expect(new Headers(options?.headers).has('Authorization')).to.equal(false);
      return new Response(JSON.stringify({ data: [] }));
    };
    configureLibrary({
      getEditorConfig: async () => ({
        configs: [{ library: { data: [{ title: 'Blocks', path: sources.join(',') }] } }],
      }),
      daFetch: () => { throw new Error('Only the trusted DA content origin may receive Authorization.'); },
    });

    await loadBlockLibrary('org', 'site');
    expect(requests).to.deep.equal(sources);
  });
});

describe('block editor library fields sheet', () => {
  const origin = 'https://library.example';
  let originalFetch;

  beforeEach(() => {
    originalFetch = window.fetch;
    resetBlockLibraryCache();
  });
  afterEach(() => {
    window.fetch = originalFetch;
    configureLibrary(undefined);
    resetBlockLibraryCache();
  });

  const serveIndexes = (responses) => {
    window.fetch = async (url) => Response.json(responses.get(url));
    configureLibrary({
      getEditorConfig: async () => ({
        configs: [{ library: { data: [{ title: 'Blocks', path: [...responses.keys()].join(',') }] } }],
      }),
      daFetch: () => { throw new Error('Unexpected authenticated fetch.'); },
    });
  };

  it('concatenates fields rows from every index in source order and skips malformed sheets', async () => {
    const indexes = [
      { data: [], fields: { data: [{ block: 'all', field: 'B' }] } },
      { data: [], fields: [{ block: 'all', field: 'Bare array' }] },
      { data: [], fields: { data: 'Title' } },
      { data: [] },
      { data: [], fields: { data: [{ block: 'all', field: 'A' }] } },
    ];
    const responses = new Map(indexes.map((index, position) => [`${origin}/${position}.json`, index]));
    serveIndexes(responses);
    expect((await loadBlockLibrary('org', 'site')).fields.map((row) => row.field)).to.deep.equal(['B', 'A']);
    expect((await loadBlockLibrary('', 'site')).fields).to.deep.equal([]);
  });

  it('keeps each richtext row with the index it came from', async () => {
    const responses = new Map([
      [`${origin}/a.json`, { data: [], richtext: { data: [{ kind: 'style', name: 'eyebrow' }] } }],
      [`${origin}/b.json`, { data: [] }],
      [`${origin}/c.json`, { data: [], richtext: { data: [{ kind: 'preview', value: '/p.css' }] } }],
    ]);
    serveIndexes(responses);
    expect((await loadBlockLibrary('org', 'site')).richtext).to.deep.equal([
      { kind: 'style', name: 'eyebrow', source: `${origin}/a.json` },
      { kind: 'preview', value: '/p.css', source: `${origin}/c.json` },
    ]);
  });

  [
    [loadStylesheet, 'styles/preview.css', 'p { color: red; }', 401, (sheet) => sheet.cssRules[0].cssText],
    [loadSiteSettings, 'tools/block-editor/settings.json', '{"links":[]}', 500, JSON.stringify],
  ].forEach(([load, path, body, failStatus, read]) => {
    it(`${load.name} fetches once per URL, with DA authentication on DA content, and keeps a failure until reset`, async () => {
      const href = `https://content.da.live/org/site/${path}`;
      const calls = [];
      let status = failStatus;
      configureLibrary({
        daFetch: async (url, options) => {
          calls.push([url, options]);
          return new Response(body, { status });
        },
      });
      const failure = async () => load(href).then(() => '', (error) => error.message);
      expect(await failure()).to.equal(`Unable to fetch ${href}: ${failStatus}`);
      status = 200;
      expect(await failure()).to.equal(`Unable to fetch ${href}: ${failStatus}`);
      resetBlockLibraryCache();
      const [first, second] = await Promise.all([load(href), load(href)]);
      expect([first === second, read(first)]).to.deep.equal([true, body]);
      expect(calls).to.deep.equal([[href, { noRedirect: true, cache: 'no-cache' }], [href, { noRedirect: true, cache: 'no-cache' }]]);
    });
  });

  it('finds the settings file at a fixed path on the site code origin, over https only', () => {
    const path = '/tools/block-editor/settings.json';
    expect(siteSettingsUrl('org', 'site', { ref: 'main', live: 'https://da.live' }))
      .to.equal(`https://main--site--org.aem.live${path}`);
    expect(siteSettingsUrl('org', 'site', { ref: 'feature-1' })).to.equal(`https://feature-1--site--org.aem.live${path}`);
    expect(siteSettingsUrl('org', 'site', { ref: 'local', live: 'https://local.test:3000' }))
      .to.equal(`https://local.test:3000${path}`);
    expect(siteSettingsUrl('org', 'site', { ref: 'local', live: 'http://localhost:3000' })).to.equal('');
    ['x.evil.test/', 'a@b', 'a/b', '', undefined].forEach((ref) => {
      expect(siteSettingsUrl('org', 'site', { ref }), String(ref)).to.equal('');
      expect(siteSettingsUrl(ref, 'site', { ref: 'main' }), String(ref)).to.equal('');
    });
  });

  it('reads a 404 or a settings request the browser blocks as no file, but keeps other errors', async () => {
    const href = 'https://content.da.live/org/site/tools/block-editor/settings.json';
    configureLibrary({ daFetch: async () => new Response('', { status: 404 }) });
    expect(await loadSiteSettings(href)).to.equal(undefined);
    resetBlockLibraryCache();
    let error = new TypeError('Failed to fetch');
    configureLibrary({ daFetch: async () => { throw error; } });
    expect(await loadSiteSettings(href)).to.equal(undefined);
    resetBlockLibraryCache();
    error = new Error('Signed out');
    expect(await loadSiteSettings(href).then(() => '', (failed) => failed.message)).to.equal('Signed out');
  });

  it('leaves no unhandled rejection when nobody waits for a failed stylesheet', async () => {
    const unhandled = [];
    const record = (event) => { unhandled.push(event.reason); event.preventDefault(); };
    window.addEventListener('unhandledrejection', record);
    configureLibrary({ daFetch: async () => new Response('', { status: 500 }) });
    try {
      loadStylesheet('https://content.da.live/org/site/styles/unwatched.css');
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(unhandled).to.deep.equal([]);
    } finally {
      window.removeEventListener('unhandledrejection', record);
    }
  });
});

describe('block editor library parsing', () => {
  it('preserves original templates, metadata labels, and variant headers', () => {
    const [item] = parseVariants(`<main><div><h2>Cards Display</h2>
      <div class="cards compact"><div><div><h3>Original</h3><p>Text</p></div></div></div>
      <div class="library-metadata"><div><div>fields</div><div><table>
      <tr><td>Fields</td></tr><tr><td><p>Title</p><p>Body</p></td></tr>
      </table></div></div><div><div>description</div><div>Keep me</div></div></div>
      </div></main>`, 'https://example.com/library');
    expect(item.name).to.equal('Cards Display');
    expect(item.dom.rows[0].textContent).to.equal('cards (compact)');
    expect(item.dom.rows[1].cells[0].innerHTML).to.equal('<h3>Original</h3><p>Text</p>');
    expect(item.fields.rows[1].textContent).to.equal('TitleBody');
    expect(item.description).to.equal('Keep me');
    expect(item.dom.querySelector('.library-metadata')).to.equal(null);
  });
  it('pads only the final cell of a short row', () => {
    const block = document.createElement('div');
    block.className = 'example';
    block.innerHTML = '<div><div>A</div><div>B</div><div>C</div></div><div><div>D</div><div>E</div></div>';
    const table = getBlockTableHtml(block);
    expect(table.rows[2].cells[0].colSpan).to.equal(1);
    expect(table.rows[2].cells[1].colSpan).to.equal(2);
  });
  it('matches host-normalized original table descriptors, not DOM heuristics', async () => {
    const [item] = parseVariants('<main><div><div class="cards compact"><div><div>Text</div></div></div></div></main>', 'https://example.com/library');
    let request;
    const blocks = [{ path: '/library/cards', loadVariants: Promise.resolve([item]) }];
    const matched = await getBlockFieldTemplate(blocks, 'Cards', 'compact', {
      describeBlock: async (args) => { request = args; return { name: 'cards', variant: 'compact', rows: [] }; },
    });
    expect(request.html).to.equal(item.dom.outerHTML);
    expect(matched.path).to.equal('/library/cards');
    expect(await getBlockVariantOptions(blocks, 'cards')).to.deep.equal(['compact']);
  });
  it('resolves fields for a grouped variant without losing its section metadata', async () => {
    const items = parseVariants(`<main><div>
      <div class="columns"><div><div>Default</div></div></div>
      <div class="library-container-start"></div>
      <div class="columns boostmobile"><div><div>
        <h3>Headline</h3><p>Display</p><p>Price</p><p><a href="/shop">Shop</a></p><p>Disclaimer</p>
      </div><div><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div></div></div>
      <div class="library-metadata"><div><div>fields</div><div><table>
        <tr><td colspan="2">Fields</td></tr>
        <tr><td><p>headline</p><p>display feature</p><p>price</p><p>cta link</p><p>disclaimer</p></td>
        <td>product image</td></tr>
      </table></div></div></div>
      <div class="section-metadata"><div><div>background</div><div>orange</div></div></div>
      <div class="library-container-end"></div>
      </div></main>`, 'https://example.com/library');
    const group = items[1];
    const original = group.dom.outerHTML;
    const matched = await getBlockFieldTemplate([{
      path: '/library/columns', loadVariants: Promise.resolve(items),
    }], 'columns', 'boostmobile', { describeBlock: async (args) => describeBlock(args) });
    expect(matched.path).to.equal('/library/columns');
    expect(matched.item.fields).to.equal(group.fields);
    expect(matched.item.dom.rows[0].textContent).to.equal('columns (boostmobile)');
    const fields = resolveBlockFields(matched.template, buildBlockFieldDefinitions(matched));
    expect(fields.map((field) => field.label)).to.deep.equal([
      'headline', 'display feature', 'price', 'cta link', 'disclaimer', 'product image',
    ]);
    expect(fields.every((field) => !field.error && field.target)).to.equal(true);
    expect(group.dom.outerHTML).to.equal(original);
    expect(group.dom.lastElementChild.rows[0].textContent).to.equal('section-metadata');
  });
  it('does not match nested content tables as grouped block templates', async () => {
    const items = parseVariants(`<main><div>
      <div class="library-container-start"></div>
      <div class="columns"><div><div><table>
        <tr><td>cards (compact)</td></tr><tr><td>Nested content</td></tr>
      </table></div></div></div>
      <div class="library-container-end"></div>
      </div></main>`, 'https://example.com/library');
    const matched = await getBlockFieldTemplate([{
      path: '/library/columns', loadVariants: Promise.resolve(items),
    }], 'cards', 'compact', { describeBlock: async (args) => describeBlock(args) });
    expect(matched).to.equal(null);
  });
  const fieldsMetadata = (rows) => `<div class="library-metadata"><div><div>fields</div><div><table>
    <tr><td>Fields</td></tr>${rows.map((row) => `<tr><td>${row}</td></tr>`).join('')}
  </table></div></div></div>`;
  const picture = '<picture><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></picture>';
  const describer = { describeBlock: async (args) => describeBlock(args) };

  it('prefers a duplicate template with fields over an earlier one without fields', async () => {
    const example = parseVariants(`<main><div>
      <div class="library-container-start"></div>
      <div class="accordion"><div><div>Question</div></div></div>
      <div class="cards"><div><div>Example card</div></div></div>
      <div class="library-container-end"></div>
      </div></main>`, 'https://example.com/library/accordion');
    const configured = parseVariants(`<main><div>
      <div class="cards"><div><div>Card title</div></div></div>
      ${fieldsMetadata(['Title'])}
      </div></main>`, 'https://example.com/library/cards');
    const matched = await getBlockFieldTemplate([
      { path: '/library/accordion', loadVariants: Promise.resolve(example) },
      { path: '/library/cards', loadVariants: Promise.resolve(configured) },
    ], 'cards', '', describer);
    expect(matched.path).to.equal('/library/cards');
    expect(buildBlockFieldDefinitions(matched).map((field) => field.label)).to.deep.equal(['Title']);
  });
  it('prefers the duplicate template whose fields fit the selected block', async () => {
    const items = parseVariants(`<main><div>
      <div class="content"><div><div><p>Video title</p><p><a href="https://example.com/v.mp4">Video</a></p></div></div></div>
      ${fieldsMetadata(['<p>Title</p><p>Video</p>'])}
      <div class="content"><div><div><p>Image title</p>${picture}</div></div></div>
      ${fieldsMetadata(['<p>Title</p><p>Image</p>'])}
      </div></main>`, 'https://example.com/library/content');
    const blocks = [{ path: '/library/content', loadVariants: Promise.resolve(items) }];
    const block = describeBlock({
      html: `<table><tr><td>content</td></tr><tr><td><p>Page title</p>${picture}</td></tr></table>`,
    });
    const matched = await getBlockFieldTemplate(blocks, 'content', '', describer, { block });
    const fields = resolveBlockFields(block, buildBlockFieldDefinitions(matched));
    expect(fields.map((field) => field.label)).to.deep.equal(['Title', 'Image']);
    expect(fields.every((field) => !field.error)).to.equal(true);
  });
  for (const partial of [false, true]) {
    it(`checks ${partial ? 'partly' : 'fully'} ignored fields when ranking duplicates`, async () => {
      const title = partial ? '<p>Title</p>' : '';
      const entries = [
        ['example', picture, null],
        ['hidden', `${title}<p>Hidden text</p>`, `${title}<p>IGNORE</p>`],
        ['image', `${title}${picture}`, `${title}<p>Image</p>`],
      ];
      const blocks = entries.map(([path, content, labels]) => ({
        path: `/library/${path}`,
        loadVariants: Promise.resolve(parseVariants(`<main><div>
          <div class="content"><div><div>${content}</div></div></div>
          ${labels ? fieldsMetadata([labels]) : ''}
        </div></main>`, `https://example.com/library/${path}`)),
      }));
      const block = describeBlock({ html: `<table><tr><td>content</td></tr><tr><td>${title}${picture}</td></tr></table>` });
      const selected = await getBlockFieldTemplate(blocks, 'content', '', describer, { block });
      expect(selected.path).to.equal('/library/image');
      expect(buildBlockFieldDefinitions(selected).map((field) => field.label))
        .to.deep.equal(partial ? ['Title', 'Image'] : ['Image']);
      const hidden = describeBlock({ html: `<table><tr><td>content</td></tr><tr><td>${title}<p>Hidden text</p></td></tr></table>` });
      const ignored = await getBlockFieldTemplate(blocks, 'content', '', describer, { block: hidden });
      expect(ignored.path).to.equal('/library/hidden');
      expect(buildBlockFieldDefinitions(ignored)).to.have.length(partial ? 1 : 0);
    });
  }
  it('fits an empty fields table only to a block without content rows', async () => {
    const items = parseVariants(`<main><div>
      <h2>All News</h2>
      <div class="page-grid"></div>
      ${fieldsMetadata([])}
      <div class="page-grid"><div><div><p>Grid title</p></div></div></div>
      ${fieldsMetadata(['Title'])}
      </div></main>`, 'https://example.com/library/page-grid');
    const blocks = [{ path: '/library/page-grid', loadVariants: Promise.resolve(items) }];
    const block = describeBlock({ html: '<table><tr><td>page-grid</td></tr><tr><td><p>Page title</p></td></tr></table>' });
    const filled = await getBlockFieldTemplate(blocks, 'page-grid', '', describer, { block });
    expect(filled.template.rows).to.have.length(1);
    expect(buildBlockFieldDefinitions(filled).map((field) => field.label)).to.deep.equal(['Title']);
    const empty = describeBlock({ html: '<table><tr><td>page-grid</td></tr></table>' });
    const matched = await getBlockFieldTemplate(blocks, 'page-grid', '', describer, { block: empty });
    expect(matched.template.rows).to.have.length(0);
    expect(buildBlockFieldDefinitions(matched)).to.deep.equal([]);
  });

  describe('optional rows', () => {
    const cellsOf = (entry) => (Array.isArray(entry) ? entry : [entry]);
    const rowsOf = (rows, row, cell) => rows.map((entry) => `<${row}>${cellsOf(entry).map((value) => `<${cell}>${value}</${cell}>`).join('')}</${row}>`).join('');
    const library = (path, rows, labels, className = 'hero') => ({
      path,
      loadVariants: Promise.resolve(parseVariants(`<main><div><div class="${className}">${rowsOf(rows, 'div', 'div')}</div>
        <div class="library-metadata"><div><div>fields</div><div><table><tr><td>Fields</td></tr>${rowsOf(labels, 'tr', 'td')}</table></div></div></div>
      </div></main>`, `https://example.com/library/${path}`)),
    });
    const pageBlock = (rows, header = 'hero') => describeBlock({ html: `<table><tr><td>${header}</td></tr>${rowsOf(rows, 'tr', 'td')}</table>` });
    const select = async (blocks, block, extra = {}) => (await getBlockFieldTemplate(blocks, 'hero', extra.variant || '', describer, {
      block, isOptional: (label) => ['scale', 'size', 'theme'].includes(label.toLowerCase()), ...extra,
    })).path;
    const complete = () => library('complete', ['<h1>H</h1>', ['scale', '1'], ['theme color', 'dark'], ['align', 'left']],
      ['Headline', ['IGNORE', 'Scale'], ['', 'Theme'], ['IGNORE', 'Align']]);
    const shorter = () => library('shorter', ['<h1>H</h1>', ['align', 'left']], ['Headline', ['IGNORE', 'Align']]);
    const covering = () => library('covering', ['<h1>H</h1>', ['scale', '1'], ['align', 'left']],
      ['Headline', ['IGNORE', 'Scale'], ['IGNORE', 'Align']]);
    const larger = () => library('larger', ['<h1>H</h1>', ['size', '1'], ['theme color', 'dark'], ['align', 'left']],
      ['Headline', ['IGNORE', 'Size'], ['', 'Theme'], ['IGNORE', 'Align']]);
    const malformed = () => library('malformed', ['<h1>H</h1>', ['scale', '1'], picture], ['Headline', ['IGNORE', 'Scale'], 'Image']);

    it('breaks full-fit ties by page-row coverage, then template size, in either source order', async () => {
      const scaled = pageBlock(['<h1>Big</h1>', ['scale', '2'], ['align', 'center']]);
      const aligned = pageBlock(['<h1>Big</h1>', ['align', 'center']]);
      const extra = pageBlock(['<h1>Big</h1>', ['a', 'b', 'c'], ['scale', '2'], ['align', 'center']]);
      const paragraphs = () => library('paragraphs', ['<h1>H</h1>', '<p>B</p>', '<p>M</p>', '<p>L</p>'], ['H', 'B', 'M', 'L']);
      const cases = [
        [extra, paragraphs, complete, 'complete'],
        [scaled, malformed, complete, 'complete'],
        [aligned, shorter, complete, 'complete'],
        [scaled, shorter, covering, 'covering'],
        [scaled, larger, covering, 'covering'],
      ];
      for (const [block, a, b, expected] of cases) {
        expect(await select([a(), b()], block)).to.equal(expected);
        expect(await select([b(), a()], block)).to.equal(expected);
      }
    });

    it('keeps exact variant matching and source order for legacy and multi-item ties', async () => {
      const dark = library('dark', ['<h1>H</h1>', ['scale', '1'], ['align', 'left']],
        ['Headline', ['IGNORE', 'Scale'], ['IGNORE', 'Align']], 'hero dark');
      const aligned = pageBlock(['<h1>Big</h1>', ['align', 'center']]);
      expect(await select([dark, shorter()], aligned)).to.equal('shorter');
      expect(await select([shorter(), dark], pageBlock(['<h1>Big</h1>', ['align', 'center']], 'hero (dark)'), { variant: 'dark' }))
        .to.equal('dark');
      const titled = () => library('titled', ['<h1>H</h1>', ['align', 'left']], ['Title', ['IGNORE', 'Align']]);
      expect(await select([titled(), shorter()], aligned)).to.equal('titled');
      expect(await select([shorter(), titled()], aligned)).to.equal('shorter');
      const cards = (path) => library(path, ['<p>One</p>', '<p>Two</p>'], ['Scale'], 'cards');
      const multi = async (blocks) => (await getBlockFieldTemplate(blocks, 'cards', '', describer, {
        block: pageBlock(['<p>A</p>', '<p>B</p>'], 'cards'), multi: true, isOptional: () => true,
      })).path;
      expect(await multi([cards('a'), cards('b')])).to.equal('a');
      expect(await multi([cards('b'), cards('a')])).to.equal('b');
    });
  });
  it('ranks rich text templates with the selected rich text settings', async () => {
    const rich = '<h3>Eyebrow</h3><h2>Heading<br>second line</h2><p>Copy with <a href="https://example.com">a link</a></p><p>More copy</p>';
    const blocks = [
      // Rich first: a tie keeps source order, so only a failed rich metadata build loses to plain.
      ['rich', rich, 'Text'],
      ['plain', '<p>Title</p><p>Body</p>', '<p>Title</p><p>Body</p>'],
    ].map(([path, content, labels]) => ({
      path: `/library/${path}`,
      loadVariants: Promise.resolve(parseVariants(`<main><div>
        <div class="intro"><div><div>${content}</div></div></div>
        ${fieldsMetadata([labels])}
      </div></main>`, `https://example.com/library/${path}`)),
    }));
    const block = describeBlock({ html: `<table><tr><td>intro</td></tr><tr><td>${rich}</td></tr></table>` });
    const isRich = (label) => label === 'Text';
    const matched = await getBlockFieldTemplate(blocks, 'intro', '', describer, { block, rich: isRich });
    expect(matched.path).to.equal('/library/rich');
    expect(buildBlockFieldDefinitions(matched, { rich: isRich }).map(({ type }) => type)).to.deep.equal(['richtext']);
  });
  it('keeps the first matching template when no candidate has fields', async () => {
    const items = parseVariants(`<main><div>
      <div class="cards"><div><div>First</div></div></div>
      <div class="cards"><div><div>Second</div></div></div>
      </div></main>`, 'https://example.com/library/cards');
    const matched = await getBlockFieldTemplate([
      { path: '/library/cards', loadVariants: Promise.resolve(items) },
    ], 'cards', '', describer);
    expect(matched.item).to.include({ name: 'cards' });
    expect(matched.template.rows[0].cells[0].fields[0].value).to.equal('First');
  });
  it('associates preceding and nested metadata', () => {
    const source = `<main><div><h2>Display</h2><div class="library-metadata">
      <div><div>description</div><div>Description</div></div></div>
      <div class="cards"><div><div>Text</div></div></div></div></main>`;
    const [item] = parseVariants(source, 'https://example.com/library');
    expect(item.name).to.equal('Display');
    expect(item.description).to.equal('Description');
  });
  it('uses library display labels without writing them as source variants', async () => {
    const items = parseVariants(`<main><div><h2>Hero (Text Start)</h2>
      <div class="hero left"><div><div>Title</div></div></div></div></main>`,
    'https://example.com/library');
    const choices = await getBlockVariantChoices([{ loadVariants: Promise.resolve(items) }], 'hero');
    expect(choices).to.deep.equal([{ value: 'left', label: 'Text Start' }]);
  });
});

describe('block editor grouped library templates', () => {
  const source = `<main><div>
    <h2>Slideshow (Dark)</h2>
    <div class="library-container-start"></div>
    <div class="slideshow dark"><div><div>Dark slide</div></div></div>
    <div class="section-metadata"><div><div>style</div><div>dark</div></div></div>
    <div class="library-container-end"></div>
    <h2>Slideshow (Light)</h2>
    <div class="library-container-start"></div>
    <div class="slideshow light"><div><div>Light slide</div></div></div>
    <div class="cards compact"><div><div>Card</div></div></div>
    <div class="library-container-end"></div>
    </div></main>`;
  const items = () => parseVariants(source, 'https://example.com/library/slideshow');

  afterEach(() => {
    configureLibrary(undefined);
    resetBlockLibraryCache();
  });

  it('offers variants of blocks inside container groups', async () => {
    const blocks = [{ loadVariants: Promise.resolve(items()) }];
    expect(await getBlockVariantChoices(blocks, 'slideshow')).to.deep.equal([
      { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' },
    ]);
    expect(await getBlockVariantOptions(blocks, 'slideshow')).to.deep.equal(['dark', 'light']);
    expect(await getBlockVariantChoices(blocks, 'cards')).to.deep.equal([{ value: 'compact', label: 'compact' }]);
    expect(await getBlockVariantOptions(blocks, 'cards')).to.deep.equal(['compact']);
  });

  it('uses the first matching grouped block as the multi-item template row', async () => {
    const index = 'https://content.da.live/org/site/blocks.json';
    const template = 'https://content.da.live/org/site/library/slideshow';
    configureLibrary({
      getEditorConfig: async () => ({ configs: [{ library: { data: [{ title: 'Blocks', path: index }] } }] }),
      daFetch: async (url) => (url === index
        ? Response.json({ data: [{ name: 'Slideshow', path: template }] }) : new Response(source)),
    });
    expect((await getMultiBlockTemplateRow('org', 'site', 'slideshow')).textContent).to.equal('Dark slide');
    expect((await getMultiBlockTemplateRow('org', 'site', 'cards')).textContent).to.equal('Card');
  });
});

describe('block editor configuration', () => {
  it('limits local controls to loopback hostnames', () => {
    ['localhost', '127.0.0.1', '[::1]', '::1'].forEach((hostname) => {
      expect(isLocalHost(hostname)).to.equal(true);
    });
    ['da.live', 'localhost.example.com', 'example.com', 'stage--site.aem.live'].forEach((hostname) => {
      expect(isLocalHost(hostname)).to.equal(false);
    });
  });
  it('reloads the local extension with the chosen admin while preserving its URL state', () => {
    for (const admin of Object.values(ADMIN_URLS)) {
      let assigned;
      const location = {
        href: 'http://localhost:3001/tools/block-editor/block-editor.html?ref=local&library=http%3A%2F%2Flocalhost%3A3001%2Flibrary.json&admin=https%3A%2F%2Fcustom.example#selection',
        assign: (href) => { assigned = new URL(href); },
      };
      setAdminEnvironment(admin, location);
      expect(assigned.origin).to.equal('http://localhost:3001');
      expect(assigned.pathname).to.equal('/tools/block-editor/block-editor.html');
      expect(assigned.searchParams.get('ref')).to.equal('local');
      expect(assigned.searchParams.get('library')).to.equal('http://localhost:3001/library.json');
      expect(assigned.hash).to.equal('#selection');
      expect(getConfig(assigned.search, assigned.hostname).admin).to.equal(admin);
    }
  });
  it('rejects environment switches outside localhost and unsupported admin URLs', () => {
    const location = {
      href: 'https://extension.example/tools/block-editor/block-editor.html',
      assign: () => { throw new Error('Unexpected navigation'); },
    };
    expect(() => setAdminEnvironment(ADMIN_URLS.prod, location)).to.throw('requires a local host');
    location.href = 'http://localhost:3001/tools/block-editor/block-editor.html';
    expect(() => setAdminEnvironment('https://custom.example', location)).to.throw('stage or prod');
  });
  it('defaults to the main library and staging admin on localhost', () => {
    expect(getConfig('', 'localhost')).to.deep.equal({
      live: 'https://da.live', ref: 'main',
      admin: 'https://stage-admin.da.live',
    });
  });
  it('uses staging for loopback hosts and production elsewhere', () => {
    ['localhost', '127.0.0.1', '[::1]', '::1'].forEach((hostname) => {
      expect(getConfig('', hostname).admin).to.equal('https://stage-admin.da.live');
    });
    expect(getConfig('', 'extension.example').admin).to.equal('https://admin.da.live');
  });
  it('lets an explicit admin override take precedence over the hostname default', () => {
    expect(getConfig('?admin=https://admin.da.live', 'localhost').admin).to.equal('https://admin.da.live');
    expect(getConfig('?admin=https://stage-admin.da.live', 'extension.example').admin)
      .to.equal('https://stage-admin.da.live');
    expect(() => getConfig('?admin=javascript:alert(1)', 'localhost')).to.throw();
  });
  it('ignores obsolete NX asset overrides', () => {
    expect(getConfig('?nx=http://localhost:4001&nx2=http://localhost:4002', 'localhost'))
      .to.deep.equal(getConfig('', 'localhost'));
  });
  it('preserves library origin and ref overrides', () => {
    const live = getConfig('?live=http://localhost:4000&ref=local');
    expect(live.live).to.equal('http://localhost:4000');
    expect(live.ref).to.equal('local');
  });
  it('rejects unsafe schemes, credentials, and ambiguous asset URLs', () => {
    ['javascript:alert(1)', 'https://user:pass@example.com', 'https://example.com/?a=b', 'https://example.com/#hash']
      .forEach((value) => expect(() => validateBase(value)).to.throw());
  });
  it('validates explicit local library indexes without production config loading', () => {
    expect(getConfig('?library=http%3A%2F%2Flocalhost%3A3001%2Flibrary.json', 'localhost').library)
      .to.equal('http://localhost:3001/library.json');
    expect(() => getConfig('?library=javascript%3Aalert(1)', 'localhost')).to.throw();
  });
});

describe('block editor closest-example field template', () => {
  const picture = '<picture><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></picture>';
  const describer = { describeBlock: async (args) => describeBlock(args) };
  const meta = (...rows) => `<div class="library-metadata"><div><div>fields</div><div><table>
    <tr><td>Fields</td></tr>${rows.map((entry) => `<tr><td>${entry}</td></tr>`).join('')}</table></div></div></div>`;
  // Field fit for an image block: none 0, broken 1, video 2 (built, does not fit), image 3.
  const METADATA = {
    none: '',
    broken: meta('<p>Title</p><p>Image</p>', '<p>Extra row</p>'),
    video: meta('<p>Title</p><p>Video</p>'),
    image: meta('<p>Title</p><p>Image</p>'),
  };
  const example = (classes, id, kind = 'image') => `<div class="${classes}"><div><div><p>${id}</p>${
    kind === 'video' ? '<p><a href="https://example.com/v.mp4">Video</a></p>' : picture}</div></div></div>${METADATA[kind]}`;
  const library = (path, examples) => ({
    path, loadVariants: Promise.resolve(parseVariants(`<main><div>${examples.join('')}</div></main>`, `https://example.com${path}`)),
  });
  const pick = async (examples, variant, blocks = [library('/library/hero', examples)]) => {
    const block = describeBlock({
      html: `<table><tr><td>${variant ? `hero (${variant})` : 'hero'}</td></tr><tr><td><p>Title</p>${picture}</td></tr></table>`,
    });
    const match = await getBlockFieldTemplate(blocks, 'Hero', variant, describer, { block });
    return match && `${match.template.rows[0].cells[0].fields[0].value}${match.fallback ? ' (fallback)' : ''}`;
  };

  it('prefers the exact token set by field fit, then library order, over any fallback', async () => {
    expect(await pick([example('hero', 'Base'), example('hero top glow', 'Exact', 'video')], 'glow, Top, top'))
      .to.equal('Exact');
    expect(await pick([example('hero dark', 'Video', 'video'), example('hero dark', 'Image')], 'dark')).to.equal('Image');
    expect(await pick([example('hero dark', 'First'), example('hero dark', 'Second')], 'dark')).to.equal('First');
    expect(await pick([example('hero dark', 'Dark'), example('hero', 'Base')], '')).to.equal('Base');
  });

  it('falls back to the example whose tokens are all on the block, by fit 3 > 2 > 0 > 1, then unique tokens', async () => {
    const fits = [example('hero', 'Fit 0', 'none'), example('hero a', 'Fit 1', 'broken'),
      example('hero b', 'Fit 2', 'video'), example('hero c', 'Fit 3')];
    const cases = [
      [fits, 'a, b, c, d', 'Fit 3'],
      [fits.slice(0, 3), 'a, b, c, d', 'Fit 2'],
      [[fits[1], fits[0]], 'a, b, c, d', 'Fit 0'],
      [[fits[1]], 'a, d', 'Fit 1'],
      [[example('hero dark dark Dark', 'Aliases'), example('hero dark wide', 'Two'), example('hero wide', 'One')],
        'dark, wide, tall', 'Two'],
      [[example('hero wide', 'Wide'), example('hero dark', 'Dark')], 'dark, wide, tall', 'Wide'],
      [[example('hero dark glow', 'Glow'), example('hero', 'Base', 'none')], 'dark', 'Base'],
      [[example('hero -', 'Dash')], '-, dark', 'Dash'],
    ];
    const picked = await Promise.all(cases.map(([examples, variant]) => pick(examples, variant)));
    expect(picked).to.deep.equal(cases.map(([, , id]) => `${id} (fallback)`));
  });

  it('returns null when no example of the block qualifies', async () => {
    expect(await pick([example('hero glow', 'Glow')], '')).to.equal(null);
    expect(await pick([example('hero -', 'Dash')], 'dark')).to.equal(null);
    expect(await pick([], 'dark', [library('/library/cards', [example('cards', 'Cards')])])).to.equal(null);
  });
});
