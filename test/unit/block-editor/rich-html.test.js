import { expect } from '@esm-bundle/chai';
import { safeHref } from '../../../tools/block-editor/rich-html.js';
import { describeBlock } from '../../../tools/block-editor/document.js';
import { resolveFieldSchema } from '../../../tools/block-editor/schema.js';

const RELATIVE = ['./relative', '../relative', '/relative', '#details', '?mode=short'];
const EXPLICIT = ['http://example.invalid/path', 'https://example.invalid/path', 'mailto:a@example.invalid', 'tel:+12025550100'];

describe('rich text helpers', () => {
  it('allows only web, mail and phone links and same-site relative links', () => {
    [...EXPLICIT, ...RELATIVE].forEach((href) => {
      expect(safeHref(href), href).to.equal(true);
    });
    ['javascript:', 'JavaScript:alert(1)', '/fi\tle', 'data:,marker', 'vbscript:', 'ftp://example.invalid/',
      '//example.invalid/', 'https://writer@example.invalid/', 'https://[', '', ' ', null].forEach((href) => {
      expect(safeHref(href), href).to.equal(false);
    });
  });

  it('reads marks and styles columns as unique lowercase lists', () => {
    const schema = resolveFieldSchema([{
      block: 'Hero', field: 'Body', type: 'RichText', marks: 'Strong, em, STRONG', styles: ' ',
    }], 'Hero', '');
    expect(schema.get('body')).to.include({ type: 'richtext' });
    expect(schema.get('body').marks).to.deep.equal(['strong', 'em']);
    expect(schema.get('body')).not.to.have.property('styles');
  });

  it('lets a more specific comma-only marks cell clear an inherited restriction', () => {
    const schema = resolveFieldSchema([
      { block: 'all', field: 'Body', type: 'RichText', marks: 'strong' },
      { block: 'Hero', field: 'Body', marks: ',' },
    ], 'Hero', '');
    expect(schema.get('body').marks).to.deep.equal([]);
  });

  it('allows relative links in forms but only explicit schemes when relative links are not allowed', () => {
    EXPLICIT.forEach((href) => expect(safeHref(href, { allowRelative: false }), href).to.equal(true));
    RELATIVE.forEach((href) => {
      expect(safeHref(href), href).to.equal(true);
      expect(safeHref(href, { allowRelative: false }), href).to.equal(false);
    });
    ['javascript:', '//example.invalid/', 'https://writer@example.invalid/'].forEach((href) => {
      expect(safeHref(href, { allowRelative: false }), href).to.equal(false);
    });
  });

  it('describes rich cells synchronously without parsing them', () => {
    const { rows } = describeBlock({
      html: '<table><tr><td>Hero</td></tr><tr><td><p><b>Keep</b></p></td><td><p><u>Keep</u></p></td></tr></table>',
      index: 2,
    });
    const [clean, other] = rows[0].cells;
    expect(clean).to.include({ html: '<p><b>Keep</b></p>' });
    expect(clean.richTarget).to.deep.equal({ attribute: 'source-block', index: 2, rowIndex: 0, cellIndex: 0 });
    expect(other).to.include({ html: '<p><u>Keep</u></p>' });
    [clean, other].forEach((cell) => {
      expect(cell).to.not.have.property('richReadOnly');
      expect(cell).to.not.have.property('richUses');
    });
  });
});
