// One row per distinct codec path: [name, input, DA stored form]. codec.test.js re-checks every expected key
// against storeCell() from ./da-store.js, so a fixture typo cannot pin a wrong form.
export const GOLDEN = [
  ['glass button nested the other way', '<p><strong><em><a href="/g">Go</a></em></strong></p>', '<p><em><strong><a href="/g">Go</a></strong></em></p>'],
  ['primary button with the link outside', '<p><a href="/g"><strong>Go</strong></a></p>', '<p><strong><a href="/g">Go</a></strong></p>'],
  ['secondary button', '<p><em><a href="/g">Go</a></em></p>', '<p><em><a href="/g">Go</a></em></p>'],
  ['titled link', '<p>See <a href="/g" title="T">Go</a></p>', '<p>See <a href="/g" title="T">Go</a></p>'],
  ['b and i aliases in mark rank', '<p><b><i>x</i></b> <b>B</b></p>', '<p><em><strong>x</strong></em> <strong>B</strong></p>'],
  ['mark across a break', '<p><em>a<br>b</em></p>', '<p><em>a</em><br><em>b</em></p>'],
  ['paragraph list item', '<ul><li><p>x</p></li></ul>', '<ul><li>x</li></ul>'],
  ['nested list', '<ul><li>x<ul><li>y</li></ul></li></ul>', '<ul><li><p>x</p><ul><li>y</li></ul></li></ul>'],
  ['two-paragraph list item then paragraph', '<ol><li><p>x</p><p>y</p></li></ol><p>c</p>', '<ol><li><p>x</p><p>y</p></li></ol><p>c</p>'],
  ['headings', '<h1>A</h1><h6>C</h6>', '<h1>A</h1><h6>C</h6>'],
  ['eyebrow with inline formatting', '<p>[[eyebrow|<em>k</em>]]</p>', '<p>[[eyebrow|<em>k</em>]]</p>'],
  ['nbsp', '<p>a&nbsp;b</p>', '<p>a&nbsp;b</p>'],
  ['collapsed whitespace', '<p>  a  b  </p>\n<p>c</p>', '<p>a b</p><p>c</p>'],
  ['spaces around a break', '<p>a <br> b</p>', '<p>a <br> b</p>'],
  ['trailing break', '<p>a<br></p>', '<p>a<br></p>'],
  ['spaces inside a mark', '<p><strong> a </strong></p>', '<p><strong>a</strong></p>'],
  ['empty paragraph between', '<p>a</p><p></p><p>b</p>', '<p>a</p><p>b</p>'],
  ['bare text', 'x', '<p>x</p>'],
  ['adjacent runs merge', '<p><strong>a</strong><strong>b</strong></p>', '<p><strong>ab</strong></p>'],
  ['adjacent distinct links', '<p><a href="/a">a</a><a href="/b">b</a></p>', '<p><a href="/a">a</a><a href="/b">b</a></p>'],
  ['escaping', '<p>T &amp; &lt;J&gt; <a href="/?a=1&amp;b=2">q</a></p>', '<p>T &amp; &lt;J&gt; <a href="/?a=1&amp;b=2">q</a></p>'],
  ['other DA marks', '<p><u>u</u><s>s</s><sup>1</sup><sub>2</sub><code>c</code></p>', '<p><u>u</u><s>s</s><sup>1</sup><sub>2</sub><code>c</code></p>'],
  ['blockquote', '<blockquote><p>q</p></blockquote>', '<blockquote><p>q</p></blockquote>'],
  ['eyebrow followed by a break', '<p>[[eyebrow|a]]<br></p>', '<p>[[eyebrow|a]]<br></p>'],
  ['break inside an eyebrow', '<p>[[eyebrow|a<br>b]]</p>', '<p>[[eyebrow|a<br>b]]</p>'],
  ['empty eyebrow', '<p>[[eyebrow|]]</p>', '<p>[[eyebrow|]]</p>'],
  ['bold eyebrow prefix', '<p><strong>[[eyebrow|</strong>x]]</p>', '<p><strong>[[eyebrow|</strong>x]]</p>'],
  ['whitespace-only mark next to a space', '<p>a <em> </em>b</p>', '<p>a b</p>'],
  ['marked space with no neighbouring space', '<p>a<em> </em>b</p>', '<p>a<em> </em>b</p>'],
  ['leading space of a mark after a space', '<p>a <em> w</em> b</p>', '<p>a <em>w</em> b</p>'],
  ['space after a break before a mark', '<p>a<br> x <strong>b</strong></p>', '<p>a<br>x <strong>b</strong></p>'],
  ['lone space after a break before a link', '<p>a<br> <a href="/x">b</a></p>', '<p>a<br><a href="/x">b</a></p>'],
  ['space after a break with no later element', '<p>a<br> x</p>', '<p>a<br> x</p>'],
];

// Equivalent inputs whose exact canonical form DA leaves open; only equality and the store fixpoint are asserted.
export const EQUIVALENT = [['', '<p></p>', '<p>   </p>', '\n'], ['<p>\u00a0</p>', '<p>&nbsp;</p>']];

// Content DA cannot keep. SECRET marks authored values that must not leak into a reason.
export const LOSSY = [
  ['unknown link attribute', '<p><a href="/g" data-campaign="SECRET">x</a></p>'],
  ['inline style', '<p style="color: SECRET">x</p>'],
  ['comment', '<p>x<!-- SECRET --></p>'],
  ['unknown element', '<p><font color="red">SECRET</font></p>'],
  ['script', '<script>window.SECRET = 1</script><p>x</p>'],
  ['foreign namespace', '<svg><title>SECRET</title></svg>'],
];

export const LIVE = [
  ['prose and block indexes', '<h2 data-prose-index="4">One</h2><p data-prose-index="9" data-block-index="2">Two</p>', '<h2>One</h2><p>Two</p>'],
  ['remote cursor', '<p>Hi<span class="ProseMirror-yjs-cursor">Ann</span></p>', '<p>Hi</p>'],
  ['separator and trailing break', '<p>a<img class="ProseMirror-separator" alt=""><br class="ProseMirror-trailingBreak"></p>', '<p>a</p>'],
  ['selection break with collaborator colour', '<h2>One<br class="ProseMirror-yjs-selection" style="color: red">two</h2>', '<h2>One<br>two</h2>'],
  ['selection on a mark', '<p>a<strong class="ProseMirror-yjs-selection" style="background-color: #0af">b</strong></p>', '<p>a<strong>b</strong></p>'],
];

// Live cleanup must not erase what it cannot explain.
export const LIVE_LOSSY = [
  ['unrelated class beside a selection class', '<p>a<strong class="ProseMirror-yjs-selection keep-me" style="color: red">b</strong></p>'],
  ['unknown attribute beside an index', '<p data-prose-index="1" data-campaign="x">a</p>'],
];

const random = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const WORDS = ['alpha', 'Beta', 'ep', '42', 'x&amp;y', 'a&lt;b'];
const HREFS = ['/a', '#top', 'https://example.com/x', 'mailto:a@example.com'];

// Deterministic, schema-valid cells built from the supported authoring surface.
export const generateCells = (count, seed = 20261210) => {
  const next = random(seed);
  const pick = (items) => items[Math.floor(next() * items.length)];
  const times = (max, fn) => Array.from({ length: 1 + Math.floor(next() * max) }, fn);
  const words = (max = 3) => times(max, () => pick(WORDS)).join(' ');
  const wrap = (text) => {
    const link = next() < 0.3 ? `<a href="${pick(HREFS)}"${next() < 0.2 ? ' title="T"' : ''}>${text}</a>` : text;
    const strong = next() < 0.3 ? `<strong>${link}</strong>` : link;
    return next() < 0.3 ? `<em>${strong}</em>` : strong;
  };
  const inline = () => times(4, (_, i) => `${i ? pick([' ', ' ', '<br>']) : ''}${wrap(words())}`).join('');
  const list = (depth = 0) => {
    const tag = pick(['ul', 'ol']);
    const items = times(3, () => `<li>${depth < 1 && next() < 0.25 ? `<p>${inline()}</p>${list(depth + 1)}` : inline()}</li>`);
    return `<${tag}>${items.join('')}</${tag}>`;
  };
  const level = () => 1 + Math.floor(next() * 6);
  const button = () => `<a href="${pick(HREFS)}">${words(2)}</a>`;
  const blocks = [
    [0.45, () => `<p>${inline()}</p>`],
    [0.6, () => { const h = level(); return `<h${h}>${inline()}</h${h}>`; }],
    [0.75, list],
    [0.85, () => `<p>${pick([`<strong>${button()}</strong>`, `<em>${button()}</em>`, `<em><strong>${button()}</strong></em>`])}</p>`],
    [1, () => `<p>[[eyebrow|${words(2)}]]</p>`],
  ];
  const block = () => { const roll = next(); return blocks.find(([limit]) => roll < limit)[1](); };
  return Array.from({ length: count }, () => times(3, block).join(''));
};
