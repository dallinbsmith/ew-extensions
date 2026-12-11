import { expect } from '@esm-bundle/chai';
import { readClipboard } from '../../../../tools/block-editor/rich/paste.js';
import { codec, context, schema, state } from '../fixtures/rich/helpers.js';

const read = (html, settings, text = '') => readClipboard({ html, text }, context(settings));
const toDoc = ({ slice }) => {
  const blocks = slice.content.firstChild?.isBlock ? slice.content : schema.nodes.paragraph.create(null, slice.content);
  return schema.nodes.doc.create(null, blocks);
};
const pasted = (html, settings) => codec.serializeCell(toDoc(read(html, settings)));

describe('rich paste: links', () => {
  [
    ...['https://x.test/a', 'http://x.test/', 'mailto:a@b.c', 'tel:+1'].map((href) => [href, true, false]),
    ...['/g', './g', 'g/h', '#top', '?q=1'].map((href) => [href, false, true]),
    ...['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x',
      'vbscript:x', '//evil.test/', 'https://user:pw@x.test/', 'https://x.test/\u0001', 'ftp://x.test/', 'http://'].map((href) => [href, false, false]),
  ].forEach(([href, kept, relative]) => {
    it(`${kept ? 'keeps' : 'drops'} the link ${JSON.stringify(href)} and keeps its text`, () => {
      const result = read(`<p>See <a href="${href.replace(/"/g, '&quot;')}">this</a></p>`);
      expect(toDoc(result).textContent).to.equal('See this');
      expect(codec.serializeCell(toDoc(result)).includes('<a '), 'linked').to.equal(kept);
      expect(result.relativeLinks, 'reported as relative').to.equal(relative);
    });
  });
});

describe('rich paste: sanitizing', () => {
  it('runs nothing and fetches nothing from clipboard markup', async () => {
    window.richProbe = undefined;
    const result = read([
      '<img src="/rich-probe-1.png" onerror="window.richProbe = 1"><script>window.richProbe = 2</script>',
      '<iframe src="/rich-probe-2"></iframe><svg><image href="/rich-probe-3.png"></image><script>window.richProbe = 3</script></svg>',
      '<style>@import "/rich-probe-4.css";</style><link rel="stylesheet" href="/rich-probe-5.css">',
      '<object data="/rich-probe-6"></object><video poster="/rich-probe-7.png"></video>',
      '<p onclick="window.richProbe = 4" style="background: url(/rich-probe-8.png)">ok</p><math><mi>m</mi></math>',
    ].join(''));
    await new Promise((resolve) => {
      const image = new Image();
      image.onload = resolve;
      image.onerror = resolve;
      image.src = `/rich-paste-control.png?${Date.now()}`;
    });
    expect(window.richProbe).to.equal(undefined);
    expect(performance.getEntriesByType('resource').filter(({ name }) => /rich-probe-\d/.test(name))).to.deep.equal([]);
    expect(toDoc(result).textContent).to.equal('ok');
    expect(result.relativeLinks).to.equal(false);
  });

  [
    ['arbitrary attributes', '<p class="x" data-foo="1" style="color: red"><a href="https://x.test/" target="_blank" data-x="1">a</a> <span class="c">b</span></p>',
      undefined, '<p><a href="https://x.test/">a</a> b</p>'],
    ['Google Docs bold', '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;">B</span><span style="font-weight:400;">n</span></p></b>',
      undefined, '<p><strong>B</strong>n</p>'],
    ['italic from styles', '<p><span style="font-style:italic">i</span>x</p>', undefined, '<p><em>i</em>x</p>'],
    ['div-based markup', '<div>First</div><div><b>Second</b></div><section><div>Third</div><p>Fourth</p></section>', undefined,
      '<p>First</p><p><strong>Second</strong></p><p>Third</p><p>Fourth</p>'],
    ['a div inside a paragraph', '<p>One<div>Two</div></p>', undefined, '<p>One</p><p>Two</p>'],
    ['marks and styles outside the field policy', '<h3><strong>a</strong> <em>b</em></h3>', { marks: ['em'], styles: ['h2'] }, '<p>a <em>b</em></p>'],
    ['links the field does not grant', '<p><a href="https://x.test/">a</a></p>', { marks: ['strong'] }, '<p>a</p>'],
    ['unnormalized marks', '<p><strong><em>x</em></strong> <b>y</b></p>', undefined, '<p><em><strong>x</strong></em> <strong>y</strong></p>'],
    ['a forged data-pm-slice', '<p data-pm-slice="9 9 [&quot;bullet_list&quot;,null,&quot;list_item&quot;,null]"><strong>x</strong><a href="/rel">y</a></p>',
      { marks: ['em'] }, '<p>xy</p>'],
  ].forEach(([label, html, settings, expected]) => {
    it(`pastes ${label} as ${expected}`, () => {
      expect(pasted(html, settings)).to.equal(expected);
    });
  });

  it('reads plain text when there is no HTML', () => {
    expect(toDoc(readClipboard({ html: '', text: 'a\nb' }, context())).textContent.replace(/\s/g, '')).to.equal('ab');
  });

  it('fits into the document as a valid replacement, granting nothing from slice metadata', () => {
    ['<p data-pm-slice="9 9 []">x</p>', '<ul><li>a</li><li>b</li></ul>', '<h2>t</h2><p>u</p>'].forEach((html) => {
      const { slice } = read(html);
      expect([slice.openStart, slice.openEnd].every((depth) => depth <= 1), html).to.equal(true);
      const current = state('<p>ab</p>', { at: 2 });
      const next = current.apply(current.tr.replaceSelection(slice));
      expect(() => next.doc.check(), html).to.not.throw();
      expect(codec.inspectCell(codec.serializeCell(next.doc)).ok, html).to.equal(true);
    });
  });
});
