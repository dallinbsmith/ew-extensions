import { expect } from '@esm-bundle/chai';
import {
  richCapabilities, richConfig, withPreview,
} from '../../../tools/block-editor/rich-config.js';

const SOURCE = 'https://main--site--org.aem.live/docs/library/blocks.json';

describe('rich text site settings', () => {
  it('defaults to no custom styles, author-kit button variants and Bold and Italic', () => {
    expect(richConfig()).to.deep.equal({
      styles: [],
      buttons: [
        { name: 'primary', label: 'Primary', marks: 'strong' },
        { name: 'secondary', label: 'Secondary', marks: 'em' },
        { name: 'accent', label: 'Accent', marks: 'em strong' },
      ],
      labels: { strong: 'Bold', em: 'Italic' },
      preview: '',
      error: '',
    });
  });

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
