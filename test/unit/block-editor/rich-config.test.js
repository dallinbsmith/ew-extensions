import { expect } from '@esm-bundle/chai';
import {
  readSiteSettings, richCapabilities, richConfig, withPreview, withSiteSettings,
} from '../../../tools/block-editor/rich-config.js';

const SOURCE = 'https://main--site--org.aem.live/docs/library/blocks.json';

describe('rich text site settings', () => {
  it('reads styles, buttons, mark labels and a same-origin preview stylesheet', () => {
    const config = richConfig([
      { kind: ' Style ', name: 'Eyebrow', label: '', value: '[[eyebrow|{text}]]' },
      { kind: 'button', name: 'glass', label: 'Glass', value: 'strong  em' },
      { kind: 'mark', name: 'em', label: 'Accent', value: '' },
      { kind: 'preview', name: '', value: '../../styles/preview.css', source: SOURCE },
    ]);
    expect(config).to.deep.equal({
      styles: [{
        name: 'eyebrow', label: 'eyebrow', prefix: '[[eyebrow|', suffix: ']]',
      }],
      buttons: [{ name: 'glass', label: 'Glass', marks: 'em strong' }],
      labels: { strong: 'Bold', em: 'Accent' },
      preview: 'https://main--site--org.aem.live/styles/preview.css',
      error: '',
      linkTypes: [],
      linkTypesError: '',
    });
  });

  [
    [{ kind: 'colour', name: 'x' }, 'unknown kind "colour"'],
    [{ kind: 'style', name: 'h2', value: '<{text}>' }, '"h2" cannot be a style name'],
    [{ kind: 'style', name: 'buttons', value: '<{text}>' }, '"buttons" cannot be a style name'],
    [{ kind: 'style', name: 'two words', value: '<{text}>' }, '"two words" cannot be a style name'],
    [{ kind: 'style', name: 'tag', value: 'tag' }, 'style "tag" needs {text} exactly once'],
    [{ kind: 'style', name: 'tag', value: '{text}{text}' }, 'style "tag" needs {text} exactly once'],
    [{ kind: 'style', name: 'tag', value: '{text}]' }, 'style "tag" needs text before and after {text}'],
    [{ kind: 'button', name: 'link', value: 'em link' }, 'button "link" must be strong, em or em strong'],
    [{ kind: 'button', name: 'twice', value: 'em em' }, 'button "twice" must be strong, em or em strong'],
    [{ kind: 'mark', name: 'link', label: 'Link' }, 'only strong and em can be relabelled, not "link"'],
    [{ kind: 'preview', value: 'https://elsewhere.test/p.css', source: SOURCE }, 'must be an https URL on https://main--site--org.aem.live'],
    [{ kind: 'preview', value: 'http://main--site--org.aem.live/p.css', source: SOURCE }, 'must be an https URL'],
    [{ kind: 'preview', value: 'p.css', source: 'http://localhost:3000/library.json' }, 'must be an https URL on http://localhost:3000'],
  ].forEach(([row, problem]) => {
    it(`refuses ${JSON.stringify(row)}`, () => {
      const config = richConfig([row]);
      expect(config.error).to.include('Rich text configuration: ').and.include(problem);
      expect([config.styles, config.preview]).to.deep.equal([[], '']);
    });
  });

  it('refuses a name or a button variant set twice, but keeps the first of each', () => {
    const config = richConfig([
      { kind: 'button', name: 'a', value: 'em' },
      { kind: 'button', name: 'b', value: 'em' },
      { kind: 'style', name: 'tag', value: '<{text}>' },
      { kind: 'style', name: 'tag', value: '[{text}]' },
    ]);
    expect(config.error).to.equal('Rich text configuration: button value em is set twice; style tag is set twice.');
    expect([config.buttons, config.styles]).to.deep.equal([
      [{ name: 'a', label: 'a', marks: 'em' }],
      [{
        name: 'tag', label: 'tag', prefix: '<', suffix: '>',
      }],
    ]);
    const marks = richConfig([{ kind: 'mark', name: 'em', label: 'Accent' }, { kind: 'mark', name: 'em', label: 'Slant' }]);
    expect(marks.labels.em).to.equal('Accent');
  });

  it('skips empty rows, but not a row with a missing kind', () => {
    const blank = { kind: ' ', name: '', label: '', value: '', source: SOURCE };
    const config = richConfig([blank, { kind: 'button', name: 'glass', value: 'em strong' }, {}]);
    expect([config.error, config.buttons.length]).to.deep.equal(['', 1]);
    expect(richConfig([{ name: 'glass', value: 'em strong' }]).error).to.include('unknown kind ""');
  });

  it('adds the preview stylesheet as a promise', () => {
    const config = richConfig([{ kind: 'preview', value: '/p.css', source: SOURCE }]);
    const sheet = Promise.resolve(null);
    expect(withPreview(config, (href) => href === 'https://main--site--org.aem.live/p.css' && sheet).sheet).to.equal(sheet);
    expect(withPreview(richConfig(), () => sheet).sheet).to.equal(undefined);
  });

  it('grants a field the site styles and button variants it lists', () => {
    const config = richConfig([
      { kind: 'style', name: 'eyebrow', value: '[[eyebrow|{text}]]' },
      { kind: 'button', name: 'glass', value: 'em strong' },
    ]);
    expect([...richCapabilities(undefined, config).allowed]).to.have.members([
      'strong', 'em', 'link', 'lists', 'buttons', 'buttons em strong', 'body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'eyebrow',
    ]);
    expect([...richCapabilities({ marks: ['em', 'link'], styles: ['eyebrow'] }, config).allowed])
      .to.have.members(['em', 'link', 'eyebrow', 'body']);
    expect(richCapabilities({ marks: ['accent', 'bold'], styles: ['h7', 'eyebrow'] }, richConfig()).error)
      .to.equal('Unknown rich text settings: accent, bold, h7, eyebrow');
    expect(richCapabilities({}, richConfig([{ kind: 'mark', name: 'x' }])).error)
      .to.equal('Rich text configuration: only strong and em can be relabelled, not "x".');
  });
});

// A-12: the `links` key of the site's Block Editor settings file. Any problem with it leaves links in plain mode
// with its own diagnostic, never the rich text error.
describe('rich text site settings: the Block Editor settings file', () => {
  const FILE = 'https://main--site--org.aem.live/tools/block-editor/settings.json';
  const TYPES = [{ name: 'internal', label: 'Internal', prefix: '/' }];
  const STYLE = { kind: 'style', name: 'eyebrow', value: '[[eyebrow|{text}]]' };

  it('reads link types from links, ignoring keys it does not know, and names skipped entries', async () => {
    const load = async (href) => href === FILE && { future: { anything: 1 }, links: [...TYPES, { name: 'Bad' }] };
    const loaded = await withSiteSettings(richConfig([STYLE]), FILE, load);
    expect([loaded.linkTypes.map(({ name }) => name), loaded.styles.length, loaded.error]).to.deep.equal([['internal'], 1, '']);
    expect(loaded.linkTypesError).to.include('entry 2');
  });

  it('uses plain links without an error when there is no file, no URL or no links', async () => {
    let loads = 0;
    const load = async () => { loads += 1; return undefined; };
    expect(await withSiteSettings(richConfig(), FILE, load)).to.deep.equal(richConfig());
    expect(await withSiteSettings(richConfig(), '', load)).to.deep.equal(richConfig());
    expect(loads).to.equal(1);
  });

  it('uses plain links with an error for a malformed file or one that cannot be read', async () => {
    [[TYPES, 'object'], [null, 'object'], [{ links: TYPES[0] }, 'list']].forEach(([json, problem]) => {
      const { linkTypes, linkTypesError } = readSiteSettings(json);
      expect([linkTypes, linkTypesError.includes(problem)], JSON.stringify(json)).to.deep.equal([[], true]);
    });
    const nullBody = await withSiteSettings(richConfig(), FILE, async () => null);
    expect([nullBody.linkTypes, nullBody.linkTypesError.includes('object')]).to.deep.equal([[], true]);
    const failed = await withSiteSettings(richConfig(), FILE, async () => { throw new SyntaxError('Unexpected token'); });
    expect([failed.linkTypes, failed.linkTypesError.includes(FILE), failed.error]).to.deep.equal([[], true, '']);
  });
});
