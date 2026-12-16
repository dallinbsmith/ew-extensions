import { expect } from '@esm-bundle/chai';
import {
  composeLink, parseLink, resolveLink, safeHref,
} from '../../../tools/block-editor/rich-html.js';
import { readLinkTypes } from '../../../tools/block-editor/rich-config.js';
import { ENTRIES, TYPES } from './fixtures/link-types.js';
import { describeBlock } from '../../../tools/block-editor/document.js';
import { resolveFieldSchema } from '../../../tools/block-editor/schema.js';

const RELATIVE = ['./relative', '../relative', '/relative', '#details', '?mode=short'];
const EXPLICIT = ['http://example.invalid/path', 'https://example.invalid/path', 'mailto:a@example.invalid', 'tel:+12025550100'];

describe('rich text helpers', () => {
  it('allows only web, mail and phone links and same-site relative links', () => {
    [...EXPLICIT, ...RELATIVE].forEach((href) => {
      expect(safeHref(href), href).to.equal(true);
    });
    EXPLICIT.forEach((href) => expect(safeHref(href, { allowRelative: false }), href).to.equal(true));
    RELATIVE.forEach((href) => expect(safeHref(href, { allowRelative: false }), href).to.equal(false));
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

  it('describes rich cells synchronously without parsing them', () => {
    const { rows } = describeBlock({
      html: '<table><tr><td>Hero</td></tr><tr><td><p><b>Keep</b></p></td><td><p><u>Keep</u></p></td></tr></table>',
      index: 2,
    });
    const [clean, other] = rows[0].cells;
    expect(clean).to.include({ html: '<p><b>Keep</b></p>' });
    expect(clean.richTarget).to.deep.equal({ attribute: 'source-block', index: 2, rowIndex: 0, cellIndex: 0 });
    expect(other).to.include({ html: '<p><u>Keep</u></p>' });
  });
});

// A-12: link types from the site file. Expected hrefs are written out by hand.
const PAGES = readLinkTypes([{
  name: 'page', label: 'Page', prefix: '/pages/', suffix: '.html', hash: true,
}]).types;
const compose = (type, destination, hash = '', types = TYPES) => composeLink({ type, destination, hash }, types);
// An href when the link composes, else the field the error is shown on.
const outcome = ({ ok, href, field }) => (ok ? href : field);
const read = (href, types = TYPES) => {
  const { type, destination, hash, legacy } = parseLink(href, types);
  return [type, destination, hash, legacy];
};

describe('link types: the site file', () => {
  it('keeps every valid entry in order, with the input label defaulting to Destination', () => {
    const { types, error } = readLinkTypes(ENTRIES);
    expect(error).to.equal('');
    expect(types.map(({ name, input, hash }) => [name, input, hash])).to.deep.equal([
      ['internal', 'Path', true], ['external', 'URL', true], ['email', 'Email address', false],
      ['phone', 'Destination', false], ['download', 'Destination', false]]);
  });

  it('skips each invalid entry and a repeated name, naming all of them in one error', () => {
    const ok = { label: 'X', prefix: '/x/' };
    const invalid = [
      'internal', null, { ...ok, name: 'Bad' }, { ...ok, name: 'internal' }, { name: 'a', prefix: '/a/' },
      { name: 'b', label: ' ', prefix: '/b/' }, { name: 'c', label: 'C' }, { ...ok, name: 'e', prefix: '/a b/' },
      { ...ok, name: 'f', prefix: '/a#' }, { ...ok, name: 'g', prefix: '/{value}/' }, { ...ok, name: 'j', prefix: '/a\u0001' },
      { ...ok, name: 'k', suffix: '#x' }, { ...ok, name: 'l', suffix: 3 }, { ...ok, name: 'm', prefix: 'javascript:' },
      { ...ok, name: 'o', prefix: '//evil/' }, { ...ok, name: 'p', prefix: 'docs/' }, { ...ok, name: 'q', prefix: 'ftp://' },
      { ...ok, name: 'r', prefix: 'https://u:p@x.test/' }, { ...ok, name: 's', hash: 'yes' }, { ...ok, name: 't', input: 5 },
      { ...ok, name: 'u', prefix: 'https:///' },
    ];
    const { types, error } = readLinkTypes([ENTRIES[0], ...invalid, ENTRIES[2]]);
    expect(types.map(({ name }) => name)).to.deep.equal(['internal', 'email']);
    expect(error.split('; ')).to.have.length(invalid.length);
  });
});

describe('link types: composing an href', () => {
  it('adds the prefix, suffix and hash once, keeping the destination bytes', () => {
    [
      ['internal', 'docs', '', '/docs'],
      ['internal', '  /docs  ', '', '/docs'],
      ['internal', '/', '', '/'],
      ['internal', '/a%20b?x=1&y=%2F', '#top', '/a%20b?x=1&y=%2F#top'],
      ['internal', '/docs#top', 'top', '/docs#top'],
      ['internal', '/docs#', 'faq', '/docs#faq'],
      ['internal', '/docs', ' #faq ', '/docs#faq'],
      ['external', 'example.com/a', '', 'https://example.com/a'],
      ['external', 'HTTPS://example.com/a', 'sec', 'https://example.com/a#sec'],
      ['external', 'x.test:8080/a', '', 'https://x.test:8080/a'],
      ['email', 'MAILTO:a@example.com', 'top', 'mailto:a@example.com'],
      ['download', '/files/guide.pdf', '', '/files/guide.pdf'],
      ['page', 'a', 'top', '/pages/a.html#top', PAGES],
    ].forEach(([type, destination, hash, href, types]) => {
      expect(compose(type, destination, hash, types), href).to.deep.equal({ ok: true, href });
    });
  });

  it('refuses a destination, hash or type it cannot store, on the field at fault', () => {
    [
      ['internal', '   ', '', 'href'], ['internal', '/a b', '', 'href'], ['internal', '/a\\b', '', 'href'],
      ['internal', '//example.com/docs', '', 'href'], ['internal', 'https://example.com/docs', '', 'href'],
      ['external', 'https://', '', 'href'], ['external', 'https://u:p@example.com/', '', 'href'],
      ['external', 'http://x', '', 'href'], ['external', 'ftp://example.com/', '', 'href'],
      ['external', '/docs', '', 'href'], ['external', ':8080/docs', '', 'href'], ['email', 'a@example.com#x', '', 'href'],
      ['email', 'tel:a@example.com', '', 'href'], ['phone', 'vbscript:1', '', 'href'],
      ['internal', '/docs', 'top#more', 'hash'], ['external', 'https://example.com/', 'a b', 'hash'],
      ['internal', '/docs#one', 'two', 'hash'], ['internal', '/docs#a b', '', 'href'], ['', '/docs', '', 'link-type'],
    ].forEach(([type, destination, hash, field]) => {
      expect(outcome(compose(type, destination, hash)), JSON.stringify([type, destination, hash])).to.equal(field);
    });
  });

  it('refuses every unsafe destination and raw control character as every type and in plain mode', () => {
    const UNSAFE = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)',
      'data:text/html,x', 'vbscript:msgbox(1)', 'https://user@example.com/', '//evil.example/a', '/a\u0000b',
      'https://example.com/\r', '\t/docs'];
    [...TYPES.map(({ name }) => [name, TYPES]), ['', []]].forEach(([type, types]) => {
      UNSAFE.forEach((destination) => {
        expect(compose(type, destination, '', types).ok, `${type} ${JSON.stringify(destination)}`).to.equal(false);
      });
    });
    expect(compose('internal', '/docs', 'top\n').ok).to.equal(false);
  });
});

describe('link types: reading a stored href', () => {
  it('reads the type with the longest prefix, its destination and hash', () => {
    [
      ['/', 'internal', '/', ''],
      ['/a%20b?x=1&y=%2F#c%20d', 'internal', 'a%20b?x=1&y=%2F', 'c%20d'],
      ['https://example.com/a?b=%20c#sec', 'external', 'example.com/a?b=%20c', 'sec'],
      ['MAILTO:a@example.com', 'email', 'a@example.com', ''],
      ['/files/a%20b.pdf', 'download', 'a%20b.pdf', ''],
      // Download has no hash, so a fragment leaves it to the next longest prefix.
      ['/files/a.pdf#page=2', 'internal', 'files/a.pdf', 'page=2'],
      ['/pages/a.html#top', 'page', 'a', 'top', PAGES],
    ].forEach(([href, type, destination, hash, types]) => {
      expect(read(href, types), href).to.deep.equal([type, destination, hash, false]);
    });
    const tie = readLinkTypes([
      { name: 'any', label: 'Any', prefix: '/' }, { name: 'same', label: 'Same', prefix: '/' },
    ]).types;
    expect(parseLink('/docs', tie).type).to.equal('any');
  });

  it('opens an href no type matches unchanged as an existing link', () => {
    ['../docs', 'docs', '#top', 'http://example.com/', 'javascript:alert(1)', 'data:,x', 'vbscript:x',
      'https://user:pw@example.com/', '//example.com/a'].forEach((href) => {
      expect(read(href), href).to.deep.equal(['', href, '', true]);
    });
    expect(read('/pages/a.htm', PAGES)).to.deep.equal(['', '/pages/a.htm', '', true]);
  });
});

describe('link types: plain mode, without link types', () => {
  it('reads the href as the destination and stores the trimmed destination when it is safe', () => {
    expect(read('/docs#top', [])).to.deep.equal(['', '/docs#top', '', false]);
    [[' /docs#top ', '/docs#top'], ['tel:+1', 'tel:+1'], ['/a b', 'href'], ['ftp://x.test/', 'href']]
      .forEach(([destination, expected]) => expect(outcome(compose('', destination, '', []))).to.equal(expected));
  });

  it('refuses a URL with an empty host, which URL parsing would otherwise give one', () => {
    ['https:///docs', 'https://', 'http://:8080/x'].forEach((destination) => {
      expect(outcome(compose('', destination, '', [])), destination).to.equal('href');
    });
  });
});

describe('link types: resolving the href to store', () => {
  it('keeps an unchanged safe original and refuses an unchanged unsafe or empty one', () => {
    const resolve = (href) => {
      const value = parseLink(href, []);
      return resolveLink(value, value, []);
    };
    expect(resolve('/docs#top')).to.deep.equal({ ok: true, href: '/docs#top' });
    expect(resolve('javascript:alert(1)')).to.deep.equal({ ok: false, field: 'href', message: 'Enter a safe destination.' });
    expect(resolve('')).to.deep.equal({ ok: false, field: 'href', message: 'Enter a destination.' });
  });
});
