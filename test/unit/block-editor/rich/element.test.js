import { expect } from '@esm-bundle/chai';
import { executeServerCommand, sendKeys } from '@web/test-runner-commands';
import { storeCell } from '../fixtures/rich/da-store.js';
import { TYPES } from '../fixtures/link-types.js';

const MOD = navigator.platform.includes('Mac') ? 'Meta' : 'Control';
let frame;
let boot;

// A tick is a timer, not requestAnimationFrame: Chromium pauses rAF in background pages, and WTR runs test
// files in parallel pages. Puppeteer disables background timer throttling, so timers keep pace.
const frameTick = (count = 2) => new Promise((resolve) => { frame.contentWindow.setTimeout(resolve, count * 16); });

// Puppeteer presses one key at a time, so a chord holds the others down and always releases them.
const inOrder = (keys, step) => keys.reduce((done, key) => done.then(() => sendKeys({ [step]: key })), Promise.resolve());
const chord = async (keys) => {
  const held = keys.split('+');
  const press = held.pop();
  try {
    await inOrder(held, 'down');
    await sendKeys({ press });
  } finally {
    await inOrder(held.reverse(), 'up');
  }
};

const until = async (check, label, frames = 60) => {
  const value = check();
  if (value) return value;
  if (!frames) throw new Error(`Timed out waiting for ${label}`);
  await frameTick(1);
  return until(check, label, frames - 1);
};

const surface = (el) => el.shadowRoot.querySelector('.ProseMirror');
const tool = (el, label) => el.shadowRoot.querySelector(`[role=toolbar] [aria-label="${label}"]`);
const status = (el) => el.shadowRoot.querySelector('[role=status]')?.textContent.trim() ?? '';
const button = (el, text) => [...el.shadowRoot.querySelectorAll('button')].find((item) => item.textContent.trim() === text);
const unavailable = (el, label) => !tool(el, label) || tool(el, label).disabled;
const form = (el) => until(() => el.shadowRoot.querySelector('form'), 'the form');
const remote = (el, value) => { el.value = value; };

const mount = async (value, { settings = {}, target = 'cell-1', site = boot.site } = {}) => {
  const el = frame.contentDocument.createElement('ew-rich-text');
  const codec = boot.codecFor(site.styles);
  const key = codec.inspectCell(value).key ?? value;
  el.config = {
    codec, target, policy: boot.capabilities(settings, site), label: 'Body', description: [], site,
  };
  el.value = key;
  el.events = [];
  el.addEventListener('ew-rich-text-change', (event) => el.events.push(event.detail));
  frame.contentDocument.body.append(el);
  await el.updateComplete;
  await until(() => surface(el), 'the editor view');
  return el;
};

const textNode = (el, needle) => {
  const walker = frame.contentDocument.createTreeWalker(surface(el), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.data.includes(needle)) return { node, index: node.data.indexOf(needle) };
  }
  throw new Error(`Editor text not found: ${needle}`);
};

const select = async (el, needle, { collapse } = {}) => {
  frame.focus();
  el.focusEditor();
  const { node, index } = textNode(el, needle);
  const start = collapse ? index + needle.length : index;
  frame.contentWindow.getSelection().setBaseAndExtent(node, start, node, collapse ? start : index + needle.length);
  await frameTick();
  await el.updateComplete;
};
const caretAfter = (el, needle) => select(el, needle, { collapse: true });

const control = async (el, name) => (await form(el)).elements.namedItem(name);
const enter = async (el, name, value) => {
  const target = await control(el, name);
  target.value = value;
  expect(target.value, `${name} offers ${JSON.stringify(value)}`).to.equal(value);
  const { Event } = frame.contentWindow;
  target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  target.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  await el.updateComplete;
};
// The link type goes first because it decides which other controls apply.
const submit = async (el, values) => {
  const names = Object.keys(values).sort((a, b) => (b === 'link-type') - (a === 'link-type'));
  await names.reduce((done, name) => done.then(() => enter(el, name, values[name])), Promise.resolve());
  const target = await form(el);
  return target.requestSubmit() ?? el.updateComplete;
};

const click = (el, label) => tool(el, label).click() ?? el.updateComplete;

const removeLinkAt = async (el, needle) => {
  await caretAfter(el, needle);
  await click(el, 'Link');
  (await until(() => button(el, 'Remove link'), 'Remove link')).click();
  await el.updateComplete;
};

const transfer = (html, text) => {
  const data = new DataTransfer();
  if (html) data.setData('text/html', html);
  data.setData('text/plain', text);
  return data;
};

const paste = (el, html, text = '') => surface(el).dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer(html, text), bubbles: true, cancelable: true }));

const drop = (el, html, text, needle, offset) => {
  frame.focus();
  el.focusEditor();
  const { node, index } = textNode(el, needle);
  const range = frame.contentDocument.createRange();
  range.setStart(node, index + offset);
  const rect = range.getBoundingClientRect();
  const event = new DragEvent('drop', {
    dataTransfer: transfer(html, text), clientX: rect.left, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true,
  });
  surface(el).dispatchEvent(event);
  return event;
};

beforeEach(async () => {
  frame = document.createElement('iframe');
  frame.style.cssText = 'width: 800px; height: 600px';
  const loaded = new Promise((resolve) => { frame.addEventListener('load', resolve, { once: true }); });
  frame.src = '/test/unit/block-editor/fixtures/rich/editor.html';
  document.body.append(frame);
  await loaded;
  boot = await frame.contentWindow.ready;
});

afterEach(() => frame.remove());

describe('ew-rich-text v2: editing', () => {
  it('mounts the canonical value, renders em in italic and emits one string per keystroke', async () => {
    const el = await mount('<p><b>Hello</b> <a href="/g">there</a> <em>now</em></p>');
    expect(el.value).to.equal('<p><strong>Hello</strong> <a href="/g">there</a> <em>now</em></p>');
    expect(surface(el).querySelector('a[href]')).to.equal(null);
    expect(frame.contentWindow.getComputedStyle(surface(el).querySelector('em')).fontStyle).to.equal('italic');
    await caretAfter(el, 'Hello');
    await sendKeys({ type: 'XY' });
    const typed = (text) => `<p><strong>Hello${text}</strong> <a href="/g">there</a> <em>now</em></p>`;
    expect(el.events).to.deep.equal([typed('X'), typed('XY')]);
  });

  it('replaces a selection with the typed text and leaves the caret after it', async () => {
    const el = await mount('<p>Old answer text</p>');
    await select(el, 'Old answer text');
    await sendKeys({ type: 'New' });
    expect(el.events.at(-1)).to.equal('<p>New</p>');
    expect(el.shadowRoot.getSelection?.().isCollapsed ?? frame.contentWindow.getSelection().isCollapsed).to.equal(true);
  });

  it('replaces everything after select all with the typed text', async () => {
    const el = await mount('<p>Old</p><p>answer</p>');
    await caretAfter(el, 'Old');
    await chord(`${MOD}+a`);
    await sendKeys({ type: 'New' });
    expect(el.events.at(-1)).to.equal('<p>New</p>');
  });

  it('shows an eyebrow without its markup and keeps the stored form', async () => {
    const el = await mount('<h2>T</h2><p>[[eyebrow|Kick]]</p>');
    expect(surface(el).textContent).to.equal('TKick');
    await caretAfter(el, 'Kick');
    await sendKeys({ type: 'er' });
    expect(el.events.at(-1)).to.equal('<h2>T</h2><p>[[eyebrow|Kicker]]</p>');
  });

  [
    ['<p>ab</p>', 'a', 'Shift+Enter', '', '<p>a<br>b</p>'],
    ['<p>ab</p>', 'a', 'Enter', '', '<p>a</p><p>b</p>'],
    ['<p>See <a href="/x">link</a></p>', 'link', 'Shift+Enter', 'X', '<p>See <a href="/x">link</a><br>X</p>'],
    ['<p>See <a href="/x">link</a></p>', 'link', 'Enter', 'X', '<p>See <a href="/x">link</a></p><p>X</p>'],
    ['<p><strong><a href="/g">Go</a></strong></p>', 'Go', 'Enter', 'X', '<p><strong><a href="/g">Go</a></strong></p><p>X</p>'],
    ['<p>See <a href="/x">link</a> now</p>', 'li', 'Shift+Enter', '', '<p>See <a href="/x">li</a><br><a href="/x">nk</a> now</p>'],
  ].forEach(([html, needle, keys, typed, expected]) => {
    it(`${keys} after "${needle}" in ${html} gives ${expected}`, async () => {
      const el = await mount(html);
      await caretAfter(el, needle);
      await chord(keys);
      if (typed) await sendKeys({ type: typed });
      expect(el.events.at(-1)).to.equal(expected);
    });
  });

  [
    ['keeps the link on text committed by an input method inside it', '<p>See <a href="/x">link</a> now</p>', 'li', '<p>See <a href="/x">liénk</a> now</p>'],
    ['does not link text committed by an input method after a link', '<p>See <a href="/x">link</a> now</p>', 'link', '<p>See <a href="/x">link</a>é now</p>'],
    ['keeps a glass button whole when an input method commits inside it', '<p><em><strong><a href="/g">Go</a></strong></em></p>', 'G', '<p><em><strong><a href="/g">Géo</a></strong></em></p>'],
  ].forEach(([name, html, needle, expected]) => {
    it(name, async () => {
      const el = await mount(html);
      await caretAfter(el, needle);
      await executeServerCommand('ime-commit', { text: 'é' });
      await until(() => el.events.length, 'the composed edit');
      await frameTick();
      expect(el.events.at(-1)).to.equal(expected);
    });
  });

  [
    ['a legacy glass button', '<p>Intro</p><p><em><strong><a href="/g">Go now</a></strong></em></p>', ['strong', 'em', 'link'], 'now'],
    ['a legacy disallowed decorator run', '<p>Say <strong>bold words</strong> here</p>', ['link'], 'bold'],
  ].forEach(([name, html, marks, needle]) => {
    it(`refuses typing over a selection inside ${name}, with a notice that does not echo it`, async () => {
      const el = await mount(html, { settings: { marks } });
      const notice = status(el);
      expect(notice).to.not.equal('');
      await select(el, needle);
      const markup = surface(el).innerHTML;
      await sendKeys({ type: 'X' });
      await frameTick();
      expect(frame.contentWindow.getSelection().toString()).to.equal(needle);
      expect(surface(el).innerHTML).to.equal(markup);
      expect([el.value, el.events]).to.deep.equal([html, []]);
      expect(status(el)).to.not.equal(notice).and.not.include('/g');
    });
  });
});

describe('ew-rich-text v2: toolbar', () => {
  [
    ['Bold', '<p>Hello world</p>', 'Hello', null, 'false', '<p><strong>Hello</strong> world</p>'],
    ['Italic', '<p>Hello world</p>', 'world', `${MOD}+i`, 'false', '<p>Hello <em>world</em></p>'],
  ].forEach(([label, html, needle, keys, pressed, expected]) => {
    it(`toggles ${label} ${keys ? 'with the keyboard' : 'from the toolbar'} and reflects its state`, async () => {
      const el = await mount(html);
      await select(el, needle);
      expect(tool(el, label).getAttribute('aria-pressed')).to.equal(pressed);
      if (keys) await chord(keys); else await click(el, label);
      await el.updateComplete;
      expect(el.events.at(-1)).to.equal(expected);
      expect(tool(el, label).getAttribute('aria-pressed')).to.equal('true');
    });
  });

  it('moves focus through the toolbar with arrows, Home and End', async () => {
    const el = await mount('<p>Hello</p>');
    const items = () => [...el.shadowRoot.querySelectorAll('[role=toolbar] button, [role=toolbar] select')].filter((item) => !item.disabled);
    items()[0].focus();
    const steps = [['ArrowRight', 1], ['End', -1], ['ArrowRight', 0], ['ArrowLeft', -1], ['Home', 0]];
    for (const [press, index] of steps) {
      await sendKeys({ press });
      expect(el.shadowRoot.activeElement, press).to.equal(items().at(index));
    }
    await el.updateComplete;
    expect(items().filter((item) => item.tabIndex === 0)).to.deep.equal([items()[0]]);
  });

  it('closes the link panel with Escape, returns focus to Link and keeps Escape inside', async () => {
    const el = await mount('<p>Hello</p>');
    const escapes = [];
    el.addEventListener('keydown', (event) => { if (event.key === 'Escape') escapes.push(event); });
    await select(el, 'Hello');
    await click(el, 'Link');
    (await form(el)).querySelector('input').focus();
    await sendKeys({ press: 'Escape' });
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('form')).to.equal(null);
    expect(el.shadowRoot.activeElement).to.equal(tool(el, 'Link'));
    expect([escapes, el.events]).to.deep.equal([[], []]);
  });

  it('closes an open link form when the field turns read-only, so it cannot edit', async () => {
    const el = await mount('<p><strong><a href="/g">Go</a></strong></p>');
    await caretAfter(el, 'G');
    await click(el, 'Link');
    const open = await form(el);
    open.elements.namedItem('href').value = '/changed';
    el.disabled = true;
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('form')).to.equal(null);
    open.requestSubmit();
    expect(tool(el, 'Bold').disabled).to.equal(true);
    expect(surface(el).getAttribute('contenteditable')).to.equal('false');
    surface(el).focus();
    await sendKeys({ type: 'X' });
    expect(el.events).to.deep.equal([]);
  });

  it('offers only granted styles, lists and buttons', async () => {
    const el = await mount('<p>Hello</p>', { settings: { marks: ['strong', 'em', 'link'], styles: ['h2'] } });
    await caretAfter(el, 'Hello');
    const options = [...el.shadowRoot.querySelectorAll('select[aria-label="Text style"] option')].filter((o) => !o.disabled);
    expect(options.map((option) => option.value)).to.have.members(['body', 'h2']);
    expect(['Bulleted list', 'Numbered list', 'Add button'].filter((label) => !unavailable(el, label))).to.deep.equal([]);
  });

  it('sets heading, eyebrow and body styles and toggles both lists', async () => {
    const el = await mount('<p>Hello</p>');
    await caretAfter(el, 'Hel');
    const style = el.shadowRoot.querySelector('select[aria-label="Text style"]');
    for (const [value, expected] of [['h2', '<h2>Hello</h2>'], ['eyebrow', '<p>[[eyebrow|Hello]]</p>'], ['body', '<p>Hello</p>']]) {
      style.value = value;
      style.dispatchEvent(new Event('change', { bubbles: true }));
      await el.updateComplete;
      expect(el.events.at(-1)).to.equal(expected);
    }
    for (const [label, tag] of [['Bulleted list', 'ul'], ['Numbered list', 'ol']]) {
      await click(el, label);
      expect(el.events.at(-1)).to.equal(storeCell(`<${tag}><li>Hello</li></${tag}>`));
      await click(el, label);
      expect(el.events.at(-1)).to.equal('<p>Hello</p>');
    }
  });
});

describe('ew-rich-text v2: links and buttons', () => {
  it('refuses an unsafe link, then creates, updates and removes a link as a whole', async () => {
    const el = await mount('<p>Hello world</p>', { site: { ...boot.site, linkTypes: TYPES } });
    await select(el, 'world');
    await click(el, 'Link');
    await submit(el, { href: 'javascript:alert(1)' });
    expect(el.shadowRoot.querySelector('[role=alert]')?.textContent.trim()).to.not.equal('');
    expect(el.events).to.deep.equal([]);
    await submit(el, { 'link-type': 'external', href: 'https://x.test/' });
    await caretAfter(el, 'wo');
    await click(el, 'Link');
    expect((await form(el)).elements.namedItem('href').value).to.equal('x.test/');
    await submit(el, { 'link-type': 'internal', href: '/y' });
    await removeLinkAt(el, 'wo');
    expect(el.events).to.deep.equal(['<p>Hello <a href="https://x.test/">world</a></p>', '<p>Hello <a href="/y">world</a></p>', '<p>Hello world</p>']);
  });

  [
    [undefined, '<p>Intro</p><p><strong><a href="/g">Go</a></strong></p>'],
    ['em', '<p>Intro</p><p><em><a href="/g">Go</a></em></p>'],
    ['em strong', '<p>Intro</p><p><em><strong><a href="/g">Go</a></strong></em></p>'],
  ].forEach(([variant, html]) => {
    it(`adds a ${variant ?? 'default'} button after the current block`, async () => {
      const el = await mount('<p>Intro</p>');
      await caretAfter(el, 'Intro');
      await click(el, 'Add button');
      await submit(el, { label: 'Go', href: '/g', ...(variant && { variant }) });
      expect(el.events).to.deep.equal([html]);
    });
  });

  [
    ['primary', 'strong', '<p><strong><a href="/g" title="T">Go now</a></strong></p>', { label: 'Start', href: '/s' }],
    ['secondary', 'em', '<p><em><a href="/g" title="T">Go now</a></em></p>', { label: 'Start', href: '/s' }],
    ['glass', 'em strong', '<p><em><strong><a href="/g" title="T">Go now</a></strong></em></p>', { label: 'Start', href: '/s' }],
    ['primary', 'strong', '<p><strong><a href="/g" title="T">Go now</a></strong></p>', { variant: 'em' }],
  ].forEach(([variant, value, html, change]) => {
    it(`edits the whole ${variant} button with ${JSON.stringify(change)} and keeps the rest and its title`, async () => {
      const el = await mount(html);
      await caretAfter(el, 'Go');
      await click(el, 'Edit button');
      const { elements } = await form(el);
      expect(['variant', 'label', 'href'].map((name) => elements.namedItem(name).value)).to.deep.equal([value, 'Go now', '/g']);
      await submit(el, change);
      const expected = change.variant
        ? '<p><em><a href="/g" title="T">Go now</a></em></p>' : html.replace('/g', '/s').replace('Go now', 'Start');
      expect(el.events).to.deep.equal([expected]);
    });
  });

  it('shows every emphasised link in a buttons-only paragraph as a button, and no others', async () => {
    const el = await mount('<p><strong><a href="/a">A</a></strong> <em><a href="/b">B</a></em></p>'
      + '<p>See <strong><a href="/c">C</a></strong></p><p><a href="/d">D</a></p>');
    const rows = [...el.shadowRoot.querySelectorAll('.ew-rich-text-input p')];
    expect(rows.map((row) => row.hasAttribute('data-buttons'))).to.deep.equal([true, false, false]);
    const named = [...el.shadowRoot.querySelectorAll('[data-button]')].map((run) => [run.textContent, run.dataset.button]);
    expect(named).to.deep.equal([['A', 'primary'], ['B', 'secondary']]);
  });

  it('follows the site settings for labels, button variants, style hooks and its preview stylesheet', async () => {
    const preview = new frame.contentWindow.CSSStyleSheet();
    const site = {
      ...boot.richConfig([
        { kind: 'style', name: 'kicker', label: 'Kicker', value: '<<{text}>>' },
        { kind: 'mark', name: 'em', label: 'Accent' },
        { kind: 'button', name: 'glass', label: 'Glass', value: 'strong em' },
      ]),
      sheet: Promise.resolve(preview),
    };
    const el = await mount('<p>&lt;&lt;Kick&gt;&gt;</p><p><em><strong><a href="/g">G</a></strong></em></p>'
      + '<p><strong><a href="/h">H</a></strong></p>', { site });
    const runs = [...el.shadowRoot.querySelectorAll('[data-button]')].map((run) => run.dataset.button);
    expect([surface(el).querySelector('p').dataset.style, runs, !tool(el, 'Italic'), !!tool(el, 'Accent')])
      .to.deep.equal(['kicker', ['glass', ''], true, true]);
    await until(() => el.shadowRoot.adoptedStyleSheets.length === 2, 'the preview stylesheet');
    expect(el.shadowRoot.adoptedStyleSheets.at(-1)).to.equal(preview);
    const variants = async (needle, opener) => {
      await caretAfter(el, needle);
      await click(el, opener);
      return [...(await control(el, 'variant')).options].map((option) => [option.value, option.textContent.trim()]);
    };
    const added = await variants('G', 'Add button');
    expect(added.map(([value]) => value)).to.have.members(['', 'em strong']);
    expect(added).to.deep.include.members([['', 'Text link'], ['em strong', 'Glass']]);
    button(el, 'Cancel').click();
    await el.updateComplete;
    const edited = await variants('H', 'Edit button');
    expect(edited.map(([value]) => value)).to.have.members(['', 'em strong', 'strong']);
    expect((await control(el, 'variant')).value).to.equal('strong');
  });

  [
    [['buttons'], '<p><strong><a href="/g">Go</a></strong></p>', '<p>Go</p>'],
    [['link'], '<p><em><strong><a href="/g">Go</a></strong></em></p>', '<p>Go</p>'],
    [['link', 'em'], '<p><em><strong><a href="/g">Go</a></strong></em></p>', '<p><em>Go</em></p>'],
    [['link', 'lists'], '<ul><li><strong><a href="/g">Go</a></strong></li></ul>', '<ul><li>Go</li></ul>'],
  ].forEach(([marks, html, expected]) => {
    it(`removes a button's link in a ${marks.join('+')} field, dropping decorators it does not allow`, async () => {
      const el = await mount(html, { settings: { marks } });
      await removeLinkAt(el, 'G');
      expect(el.events).to.deep.equal([expected]);
    });
  });
});

// A-12: the link dialog and the button dialog share the site's link types with the sidebar.
describe('ew-rich-text v2: link types, hash and button style', () => {
  const typed = (extra = {}) => ({ ...boot.site, linkTypes: TYPES, ...extra });
  const mountTyped = (html, options = {}) => mount(html, { site: typed(), ...options });
  const selectable = async (el) => [...(await control(el, 'variant'))?.options ?? []]
    .filter((option) => !option.disabled && option.value).map((option) => option.value);
  const alerts = (el) => [...el.shadowRoot.querySelectorAll('[role=alert]')];
  const expectErrorOn = async (el, name) => {
    const invalid = await control(el, name);
    const [alert, ...more] = alerts(el);
    expect([invalid.getAttribute('aria-invalid'), more.length, alert.textContent.trim() !== ''], name)
      .to.deep.equal(['true', 0, true]);
    if (name !== 'label') expect(invalid.getAttribute('aria-describedby')).to.include(alert.id);
  };
  const openLink = async (el, needle) => {
    await select(el, needle);
    await click(el, 'Link');
    return form(el);
  };

  it('stores the URL as typed when the site sets no link types', async () => {
    const el = await mount('<p>Hello <a href="/old#top">world</a></p>');
    await openLink(el, 'world');
    await submit(el, { href: 'mailto:a@example.com' });
    expect(el.events).to.deep.equal(['<p>Hello <a href="mailto:a@example.com">world</a></p>']);
  });

  it('replaces a link no type matches once the destination changes', async () => {
    const el = await mountTyped('<p>Hello <a href="http://x.test/old">world</a></p>');
    await openLink(el, 'world');
    await submit(el, { 'link-type': 'external', href: 'x.test/new' });
    expect(el.events).to.deep.equal(['<p>Hello <a href="https://x.test/new">world</a></p>']);
  });

  it('opens a stored link as its type, destination and hash', async () => {
    const el = await mountTyped('<p><a href="/docs?x=1#top">Link</a></p>');
    await caretAfter(el, 'Li');
    await click(el, 'Link');
    const read = [(await control(el, 'link-type')).value, (await control(el, 'href')).value, (await control(el, 'hash')).value];
    expect(read).to.deep.equal(['internal', 'docs?x=1', 'top']);
  });

  it('applies a link type, destination and hash as one href', async () => {
    const el = await mountTyped('<p>Hello world</p>');
    await openLink(el, 'world');
    await submit(el, { 'link-type': 'external', href: 'https://x.test/a', hash: 'sec' });
    expect(el.events).to.deep.equal(['<p>Hello <a href="https://x.test/a#sec">world</a></p>']);
  });

  it('applies /docs#top typed into the destination one character per input event', async () => {
    const el = await mountTyped('<p>Hello world</p>');
    await openLink(el, 'world');
    await enter(el, 'link-type', 'internal');
    const { Event } = frame.contentWindow;
    const destination = await control(el, 'href');
    for (const key of '/docs#top') {
      destination.value += key;
      destination.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await el.updateComplete;
      expect(alerts(el), `after typing ${destination.value}`).to.have.length(0);
    }
    expect((await control(el, 'href')).value).to.equal('/docs#top');
    await (await form(el)).requestSubmit();
    await el.updateComplete;
    expect([alerts(el).length, el.events]).to.deep.equal([0, ['<p>Hello <a href="/docs#top">world</a></p>']]);
  });

  it('refuses unsafe or invalid destinations, keeping the draft and linking the error to it', async () => {
    const el = await mountTyped('<p>Hello world</p>');
    await openLink(el, 'world');
    for (const [type, href] of [['internal', 'javascript:alert(1)'], ['internal', 'a b']]) {
      await submit(el, { 'link-type': type, href });
      await expectErrorOn(el, 'href');
      expect([(await control(el, 'link-type')).value, (await control(el, 'href')).value]).to.deep.equal([type, href]);
    }
    expect(el.events).to.deep.equal([]);
  });

  it('puts a hash error on the hash and clears it once corrected', async () => {
    const el = await mountTyped('<p>Hello world</p>');
    await openLink(el, 'world');
    await submit(el, { 'link-type': 'internal', href: '/docs', hash: 'a b' });
    await expectErrorOn(el, 'hash');
    await submit(el, { href: '/docs#one', hash: 'two' });
    await expectErrorOn(el, 'hash');
    expect(el.events).to.deep.equal([]);
    await submit(el, { href: '/docs', hash: 'two' });
    expect(alerts(el)).to.have.length(0);
    expect(el.events).to.deep.equal(['<p>Hello <a href="/docs#two">world</a></p>']);
  });

  it('gives a missing button label its own error and keeps the rest of the draft', async () => {
    const el = await mountTyped('<p>Intro</p>');
    await caretAfter(el, 'Intro');
    await click(el, 'Add button');
    await submit(el, { 'link-type': 'internal', label: '', href: '/g' });
    await expectErrorOn(el, 'label');
    expect((await control(el, 'href')).value).to.equal('/g');
    expect(el.events).to.deep.equal([]);
    await submit(el, { label: 'Go' });
    expect([el.events.length, alerts(el).length]).to.deep.equal([1, 0]);
  });

  it('refuses an unsafe destination from Add button and Edit button with a valid label, keeping the draft', async () => {
    for (const [opener, html, needle, label] of [
      ['Add button', '<p>Intro</p>', 'Intro', 'Go'],
      ['Edit button', '<p><strong><a href="/g" title="T">Go now</a></strong></p>', 'Go', 'Start'],
    ]) {
      const el = await mountTyped(html);
      await caretAfter(el, needle);
      await click(el, opener);
      await submit(el, { label, 'link-type': 'external', href: 'javascript:alert(1)' });
      await expectErrorOn(el, 'href');
      expect([(await control(el, 'href')).value, (await control(el, 'label')).value]).to.deep.equal(['javascript:alert(1)', label]);
      expect(el.events).to.deep.equal([]);
      await submit(el, { 'link-type': 'internal', href: '/ok' });
      expect(el.events[0], opener).to.include('href="/ok"');
    }
  });

  it('refuses unsafe hrefs in every link helper, at write time', async () => {
    const links = await import('../../../../tools/block-editor/rich/links.js');
    const rich = await import('../fixtures/rich/helpers.js');
    const hrefs = (tr) => {
      const found = [];
      tr.doc.descendants((node) => node.marks.forEach((mark) => { if (mark.type.name === 'link') found.push(mark.attrs.href); }));
      return found;
    };
    const helpers = [
      ['setLink on a selection', () => rich.state('<p>Hello world</p>', { select: 'world' }), (s, href) => links.setLink(s, href)],
      ['setLink on a link', () => rich.state('<p><a href="/old">Go</a></p>', { select: 'Go' }), (s, href) => links.setLink(s, href)],
      ['addButton', () => rich.state('<p>Intro</p>', { select: 'Intro' }), (s, href) => links.addButton(s, 'Go', href, 'strong')],
      ['editButton', () => rich.state('<p><strong><a href="/g">Go</a></strong></p>', { select: 'Go' }),
        (s, href) => links.editButton(s, 'Go', href, 'strong')],
    ];
    helpers.forEach(([name, make, apply]) => {
      expect(hrefs(apply(make(), '/ok')), name).to.include('/ok');
      ['JaVaScRiPt:alert(1)', 'data:text/html,x', 'https://u@x.test/', '/a\u007fb'].forEach((href) => {
        const tr = apply(make(), href);
        expect(!tr || !hrefs(tr).includes(href), `${name} ${JSON.stringify(href)}`).to.equal(true);
      });
    });
  });

  it('turns a sole plain link into a button from the Link dialog in one undo step', async () => {
    const before = '<p>Intro</p><p><a href="/g" title="T">Go</a></p>';
    const el = await mountTyped(before);
    await openLink(el, 'Go');
    expect((await control(el, 'variant')).value).to.equal('');
    await submit(el, { variant: 'em strong' });
    expect(el.events).to.deep.equal(['<p>Intro</p><p><em><strong><a href="/g" title="T">Go</a></strong></em></p>']);
    await click(el, 'Undo');
    expect(el.events).to.deep.equal([el.events[0], before]);
  });

  it('turns a button back into a text link from Link or Edit button, keeping the link and its title', async () => {
    for (const opener of ['Link', 'Edit button']) {
      const el = await mountTyped('<p><strong><a href="/g" title="T">Go now</a></strong></p>');
      await caretAfter(el, 'Go');
      await click(el, opener);
      expect((await control(el, 'variant')).value).to.equal('strong');
      await submit(el, { variant: '' });
      expect(el.events, opener).to.deep.equal(['<p><a href="/g" title="T">Go now</a></p>']);
    }
  });

  it('offers no new button style for a link that is not a whole paragraph or without the buttons capability', async () => {
    for (const [html, options] of [
      ['<p>See <a href="/c">Cee</a> now</p>', {}],
      ['<p>See <strong><a href="/c">Cee</a></strong> now</p>', {}],
      ['<ul><li><a href="/c">Cee</a></li></ul>', {}],
      ['<p><a href="/c">Cee</a></p>', { settings: { marks: ['link'] } }],
    ]) {
      const el = await mountTyped(html, options);
      await openLink(el, 'Cee');
      expect(await selectable(el), html).to.deep.equal([]);
      await submit(el, { 'link-type': 'internal', href: '/d' });
      expect(el.events, html).to.deep.equal([html.replace('/c', '/d')]);
    }
  });

  it('shows the style of one run in a row of buttons, changes only that run and does not offer Text link there', async () => {
    const el = await mountTyped('<p><strong><a href="/a">Ay</a></strong> <em><a href="/b">Bee</a></em></p>');
    await openLink(el, 'Bee');
    const variant = await control(el, 'variant');
    expect(variant.value).to.equal('em');
    expect([...variant.options].find((option) => option.value === '')?.disabled).to.equal(true);
    expect(await selectable(el)).to.include('strong');
    await submit(el, { variant: 'strong' });
    expect(el.events).to.deep.equal(['<p><strong><a href="/a">Ay</a></strong> <strong><a href="/b">Bee</a></strong></p>']);
  });

  it('can be used from the keyboard: Tab moves between controls and Enter applies', async () => {
    const el = await mountTyped('<p>Hello world</p>');
    await openLink(el, 'world');
    (await control(el, 'link-type')).focus();
    await sendKeys({ press: 'Tab' });
    expect((await form(el)).contains(el.shadowRoot.activeElement)).to.equal(true);
    expect(el.shadowRoot.activeElement).to.not.equal(await control(el, 'link-type'));
    (await control(el, 'href')).focus();
    await sendKeys({ type: '/k' });
    await sendKeys({ press: 'Enter' });
    await el.updateComplete;
    expect(el.events).to.deep.equal(['<p>Hello <a href="/k">world</a></p>']);
  });
});

describe('ew-rich-text v2: lifecycle, remote values and history', () => {
  it('shows the read-only notice when its first value cannot be preserved', async () => {
    const el = frame.contentDocument.createElement('ew-rich-text');
    const { site } = boot;
    el.config = {
      codec: boot.codecFor(site.styles), target: 'cell-1', policy: boot.capabilities({}, site), label: 'Body', description: [], site,
    };
    el.value = '<p style="color: red">x</p>';
    frame.contentDocument.body.append(el);
    await until(() => status(el).includes('read-only'), 'the read-only notice');
    expect(!!surface(el)).to.equal(false);
    el.remove();
  });

  it('drops the old view on removal and emits once per keystroke after re-append', async () => {
    const el = await mount('<p>Hello</p>');
    el.remove();
    frame.contentDocument.body.append(el);
    await until(() => surface(el), 'the remounted view');
    expect(el.shadowRoot.querySelectorAll('.ProseMirror')).to.have.length(1);
    await caretAfter(el, 'Hello');
    await sendKeys({ type: 'X' });
    expect(el.events).to.deep.equal(['<p>HelloX</p>']);
  });

  it('ignores an equivalent value, then adopts a clean remote value without an edit, clamps the caret and keeps focus', async () => {
    const el = await mount('<p><strong>Hello</strong> world</p>');
    await caretAfter(el, 'world');
    const paragraph = surface(el).querySelector('p');
    el.value = '<p><b>Hello</b> world</p>';
    await frameTick();
    expect(surface(el).querySelector('p')).to.equal(paragraph);
    remote(el, '<p>Hi</p>');
    await until(() => surface(el).textContent === 'Hi', 'the remote text');
    expect(el.events).to.deep.equal([]);
    expect(el.shadowRoot.activeElement).to.equal(surface(el));
    await sendKeys({ type: 'X' });
    expect(el.events).to.deep.equal(['<p>HiX</p>']);
  });

  it('postpones remote adoption while composing', async () => {
    const el = await mount('<p>Hello</p>');
    await caretAfter(el, 'Hello');
    surface(el).dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    remote(el, '<p>Remote</p>');
    await frameTick();
    expect(surface(el).textContent).to.equal('Hello');
    surface(el).dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    await until(() => surface(el).textContent === 'Remote', 'adoption after composition');
    expect(el.events).to.deep.equal([]);
  });

  it('reports the older base of text composed while a remote value waits, and keeps that text', async () => {
    const el = await mount('<p>Hello</p>');
    const bases = [];
    el.addEventListener('ew-rich-text-change', (event) => bases.push(event.target.pendingBase));
    await caretAfter(el, 'Hello');
    surface(el).dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    remote(el, '<p>Remote</p>');
    await sendKeys({ type: 'X' });
    await until(() => el.events.length, 'the composed edit');
    surface(el).dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    await frameTick();
    expect(el.events).to.deep.equal(['<p>HelloX</p>']);
    expect(bases).to.deep.equal(['<p>Hello</p>']);
    expect(surface(el).textContent).to.equal('HelloX');
  });

  const glass = '<p>Intro</p><p><em><strong><a href="/g">Go now</a></strong></em></p>';
  const unlinked = '<p>Intro</p><p><em><strong>Go now</strong></em></p>';
  [
    ['nothing', () => {}, [unlinked, glass, unlinked, glass, unlinked]],
    ['a policy change', (el) => { el.config = { ...el.config, policy: boot.capabilities({ marks: ['strong', 'em', 'link', 'lists'] }) }; }],
    ['a target change', (el) => { el.config = { ...el.config, target: 'cell-2' }; }],
    ['adopting a remote base', (el) => remote(el, '<p>Remote</p>')],
  ].forEach(([name, change, kept]) => {
    it(`undoes a removed legacy button from the toolbar and keyboard, and ${kept ? 'keeps' : 'drops'} history after ${name}`, async () => {
      const el = await mount(glass, { settings: { marks: ['strong', 'em', 'link'] } });
      expect(tool(el, 'Undo').disabled).to.equal(true);
      await removeLinkAt(el, 'Go');
      await click(el, 'Undo');
      await click(el, 'Redo');
      change(el);
      await el.updateComplete;
      await frameTick();
      expect([tool(el, 'Undo').disabled, tool(el, 'Redo').disabled]).to.deep.equal([!kept, true]);
      el.focusEditor();
      await chord(`${MOD}+z`);
      await chord(`Shift+${MOD}+z`);
      expect(el.events).to.deep.equal(kept ?? [unlinked, glass, unlinked]);
    });
  });
});

describe('ew-rich-text v2: clipboard and drop', () => {
  afterEach(() => { delete window.richProbe; });

  it('asks before pasting relative links, can cancel, and can paste without them', async () => {
    const el = await mount('<p>ab</p>');
    await caretAfter(el, 'a');
    paste(el, '<p>See <a href="/g">this</a></p>');
    (await until(() => button(el, 'Cancel'), 'the paste choice')).click();
    await el.updateComplete;
    expect([el.events, surface(el).textContent]).to.deep.equal([[], 'ab']);
    paste(el, '<p>See <a href="/g">this</a></p>');
    (await until(() => button(el, 'Paste without links'), 'the paste choice')).click();
    await el.updateComplete;
    expect(el.events).to.deep.equal(['<p>aSee thisb</p>']);
  });

  it('keeps an eyebrow pasted into an empty paragraph', async () => {
    const el = await mount('<p>a</p>');
    await caretAfter(el, 'a');
    await sendKeys({ press: 'Enter' });
    paste(el, '<p>[[eyebrow|K]]</p>', '[[eyebrow|K]]');
    await el.updateComplete;
    expect(el.events.at(-1)).to.equal('<p>a</p><p>[[eyebrow|K]]</p>');
  });

  it('copies a custom-style paragraph in storage form, so pasting it keeps the style', async () => {
    const el = await mount('<p>[[eyebrow|Kick]]</p><p>a</p>');
    await select(el, 'Kick');
    const data = new DataTransfer();
    surface(el).dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    expect(data.getData('text/html')).to.include('[[eyebrow|Kick]]');
    const target = await mount('<p>a</p>');
    await caretAfter(target, 'a');
    await sendKeys({ press: 'Enter' });
    surface(target).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    await target.updateComplete;
    expect(target.events.at(-1)).to.equal('<p>a</p><p>[[eyebrow|Kick]]</p>');
  });

  it('drops only safe links and granted text, runs nothing and loads nothing', async () => {
    const el = await mount('<p>ab</p>', { settings: { marks: ['link', 'strong'] } });
    const html = [
      '<meta charset="utf-8"><p data-pm-slice="1 1 []">safe <a href="javascript:parent.richProbe=1">bad</a>',
      ' <a href="//evil.test/p">proto</a> <a href="https://user:pw@x.test/">cred</a>',
      ' <a href="https://x.test/" onclick="parent.richProbe=2">ok</a></p>',
      '<img src="/rich-probe-3.png" onerror="parent.richProbe=3"><script>parent.richProbe=4</script>',
      '<iframe src="/rich-probe-5.html" onload="parent.richProbe=5"></iframe>',
      '<video src="/rich-probe-6.mp4" poster="/rich-probe-7.png"></video>',
      '<p><em><strong><a href="https://x.test/b">Btn</a></strong></em></p>',
    ].join('');
    expect(drop(el, html, 'safe bad proto cred ok Btn', 'ab', 1).defaultPrevented).to.equal(true);
    await until(() => el.events.length, 'the drop edit');
    await frameTick(6);
    expect(window.richProbe).to.equal(undefined);
    expect(frame.contentWindow.performance.getEntriesByType('resource').filter(({ name }) => /rich-probe-\d/.test(name)))
      .to.deep.equal([]);
    expect(el.events).to.have.length(1);
    const [value] = el.events;
    ['safe', 'bad', 'proto', 'cred', 'Btn', '<a href="https://x.test/">ok</a>'].forEach((part) => expect(value).to.include(part));
    expect(value).to.not.match(/javascript|evil\.test|user:pw|onclick|<img|<script|<iframe|<video|<em>|data-pm-slice/);
  });
});
