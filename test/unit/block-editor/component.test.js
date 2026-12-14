import { expect } from '@esm-bundle/chai';
import { nothing } from 'da-lit';
import { sendKeys } from '@web/test-runner-commands';
import { loadBlockModel, resetBlockModelCache } from '../../../tools/block-editor/models.js';
import { processBlockOptions } from '../../../tools/block-editor/fields.js';
import { getTokenFields } from '../../../tools/block-editor/schema.js';
import {
  previewWarning, richConfig, withPreview,
} from '../../../tools/block-editor/rich-config.js';
import { ENTRIES, TYPES } from './fixtures/link-types.js';

// The da-lit stub keeps templates as { strings, values }. Inline the values, escaped and quoted as Lit
// would bind them, and parse the markup inertly so tests can query it.
const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const toHtml = (value, attribute = false) => {
  if (Array.isArray(value)) return value.map((entry) => toHtml(entry)).join('');
  if (value?.strings) {
    return value.strings.map((text, index) => text + toHtml(value.values[index], text.endsWith('='))).join('');
  }
  const text = value === undefined || value === null || typeof value === 'function' ? '' : escapeHtml(value);
  return attribute ? `"${text}"` : text;
};
const renderDom = (value) => new DOMParser().parseFromString(toHtml(value), 'text/html');
// Direct render calls skip Lit's lifecycle, so run willUpdate as Lit would.
const renderNow = (element) => { element.willUpdate(); return element.render(); };

describe('block editor sidebar workflow', () => {
  let Component;
  let sdk;
  let element;
  let calls;
  let library;
  let originalModelFetch;
  let unsubscribeCount = 0;
  const liveHtml = '<main><div><div class="cards"><div><div><p>Hello</p></div></div></div></div></main>';
  const blockTarget = { attribute: 'data-block-index', index: 10 };
  const fieldTarget = { ...blockTarget, rowIndex: 0, cellIndex: 0, fieldIndex: 0 };
  const field = { type: 'text', value: 'Hello', target: fieldTarget, readOnly: false };
  const block = { target: blockTarget, name: 'Cards', variant: '', rows: [{ cells: [{ fields: [field] }] }] };
  const snapshot = (revision = 1) => ({
    documentId: 'doc', revision, html: '<main>Preview</main>', editable: true, blocks: [block], selectedBlock: blockTarget,
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const showTextFields = (values = ['Hello', 'Second'], revision = 1) => {
    const next = structuredClone(snapshot(revision));
    next.blocks[0].rows[0].cells[0].fields = values.map((value, fieldIndex) => ({
      ...field, value, target: { ...fieldTarget, fieldIndex },
    }));
    sdk.callback(next);
    element._fieldDefinitions = values.map((value, fieldIndex) => ({
      key: `field-${fieldIndex}`, label: `Field ${fieldIndex}`, rowIndex: 0, cellIndex: 0,
      fieldIndex, type: 'text', rowCount: 1, cellCount: 1, fieldCount: values.length,
    }));
    return element._fields;
  };

  before(async () => {
    calls = [];
    sdk = {
      token: 'test-token',
      context: { org: 'org', site: 'site', path: '/page' },
      capabilities: { liveDocument: 1, sendHTMLReplace: 1 },
      listeners: new Set(),
      actions: {
        subscribeLiveDocument: (callback) => {
          sdk.lastSubscriber = callback;
          sdk.listeners.add(callback);
          return () => { sdk.listeners.delete(callback); unsubscribeCount += 1; };
        },
        daFetch: async () => new Response(liveHtml),
        sendHTML: async () => ({ ok: true, html: liveHtml, selection: { blockIndex: 0 }, editable: true }),
        applyChanges: async (request) => {
          calls.push(['applyChanges', request]);
          if (request.changes.every((change) => ['setText', 'setLink'].includes(change.type))) {
            const next = structuredClone(element._session.snapshot);
            next.revision = request.revision + 1;
            request.changes.forEach((change) => {
              const current = next.blocks.find((entry) => entry.target.index === change.target.index)
                .rows[change.target.rowIndex].cells[change.target.cellIndex].fields[change.target.fieldIndex];
              const value = change.target.itemIndex === undefined
                ? current : current.items[change.target.itemIndex];
              value[change.type === 'setText' ? 'value' : 'href'] = change.type === 'setText'
                ? change.value : change.href;
            });
            sdk.callback(next);
            return { ...next, reply: next };
          }
          return { documentId: request.documentId, revision: request.revision + 1 };
        },
        uploadImage: async (request, file) => {
          calls.push(['uploadImage', request, file]);
          return { src: 'https://content.da.live/org/site/.page/uploaded.png' };
        },
        setPrompt: async (...args) => { calls.push(['setPrompt', ...args]); },
        showPanel: (name) => { calls.push(['showPanel', name]); },
      },
    };
    sdk.emit = (value) => [...sdk.listeners].forEach((callback) => callback(value));
    window.blockEditorTestSdk = sdk;
    const url = window.location.href;
    const indexUrl = `${window.location.origin}/fixture/library.json`;
    window.history.replaceState(null, '',
      `?live=${encodeURIComponent(window.location.origin)}&library=${encodeURIComponent(indexUrl)}`);
    const originalFetch = window.fetch;
    window.fetch = (resource, options) => (String(resource).endsWith('.css')
      ? Promise.resolve(new Response('')) : originalFetch(resource, options));
    try {
      ({ EwBlockProperties: Component } = await import('../../../tools/block-editor/block-editor.js'));
      library = await import('../../../tools/block-editor/library.js');
    } finally {
      window.fetch = originalFetch;
      window.history.replaceState(null, '', url);
    }
  });

  beforeEach(async () => {
    originalModelFetch = window.fetch;
    window.fetch = (url, options) => (String(url).endsWith('/model.json')
      ? Promise.resolve(new Response(null, { status: 404 })) : originalModelFetch(url, options));
    calls.length = 0;
    element = new Component();
    element.attachShadow({ mode: 'open' });
    document.body.append(element);
    await flush();
    element._sourceActions = element._actions;
    // Isolate UI workflows from the source adapter, which has its own integration tests.
    element._actions = sdk.actions;
    element._hashState = {};
    sdk.callback = (value) => {
      if (!element.isConnected) return;
      element._session.receive(value);
      element._refresh();
    };
    sdk.callback(snapshot());
    element._fieldDefinitions = [{
      key: 'title', label: 'Title', rowIndex: 0, cellIndex: 0, fieldIndex: 0,
      type: 'text', rowCount: 1, cellCount: 1, fieldCount: 1,
    }];
  });
  afterEach(() => {
    element.remove();
    window.fetch = originalModelFetch;
  });

  it('downloads content image bytes once for fields and repeating-item thumbnails', async () => {
    const fetch = sdk.actions.daFetch;
    const requests = [];
    sdk.actions.daFetch = async (url, options) => {
      requests.push({ url, options });
      return new Response(new Blob(['image bytes'], { type: 'image/jpeg' }));
    };
    const image = {
      type: 'image', label: 'Image', value: 'https://content.da.live/org/site/.page/photo.jpg',
      target: fieldTarget,
    };
    element._itemTable = { rows: [{ cells: [{ fields: [image] }] }] };
    const loaded = new Promise((resolve) => { element.requestUpdate = resolve; });
    try {
      expect(JSON.stringify(element._renderField(image))).not.to.include(image.value);
      expect(JSON.stringify(element._renderItemPreview(0))).not.to.include(image.value);
      await loaded;
      expect(requests).to.have.length(1);
      expect(requests[0].url).to.equal(image.value);
      expect(requests[0].options.credentials).to.equal('omit');
      const preview = element._imagePreviews.get(image.value);
      expect(preview).to.match(/^blob:/);
      expect(JSON.stringify(element._renderField(image))).to.include(preview);
      expect(JSON.stringify(element._renderItemPreview(0))).to.include(preview);
      expect(image.value).to.equal('https://content.da.live/org/site/.page/photo.jpg');
    } finally {
      sdk.actions.daFetch = fetch;
    }
  });

  it('styles global and inline errors as padded pale-red panels', async () => {
    const response = await fetch('/tools/block-editor/block-editor.css');
    expect(response.ok).to.equal(true);
    const sheet = new CSSStyleSheet();
    await sheet.replace(await response.text());
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = `<p class="nx-input-error-msg" role="alert">Preview failed</p>
      <div class="ew-pm-fields"><span class="nx-input-error-msg" role="alert">Invalid field</span></div>`;
    document.body.append(host);
    try {
      const alerts = root.querySelectorAll('[role="alert"]');
      for (const alert of alerts) {
        const style = getComputedStyle(alert);
        expect(style.display).to.equal('block');
        expect(style.backgroundColor).to.equal('rgb(255, 241, 240)');
        expect(style.color).to.equal('rgb(163, 33, 25)');
        expect(style.borderTopWidth).to.equal('1px');
        expect(style.borderRadius).to.equal('8px');
        expect(style.paddingTop).to.equal('12px');
        expect(style.overflowWrap).to.equal('anywhere');
      }
      expect(getComputedStyle(alerts[0]).marginLeft).to.equal('16px');
      expect(getComputedStyle(alerts[1]).marginLeft).to.equal('0px');
    } finally {
      host.remove();
    }
  });

  it('reports image download failures without blocking the editor or falling back', async () => {
    const fetch = sdk.actions.daFetch;
    sdk.actions.daFetch = async () => new Response('', { status: 403 });
    const image = { type: 'image', label: 'Image', value: 'https://content.da.live/org/site/image.jpg' };
    try {
      element._renderField(image);
      await flush();
      expect(element._imagePreviewError).to.include('Image download failed: 403');
      expect(JSON.stringify(renderNow(element))).to.include(element._imagePreviewError);
      expect(JSON.stringify(element._renderField(image))).not.to.include(image.value);
      expect(element._hostError).to.equal('');
    } finally {
      sdk.actions.daFetch = fetch;
    }
  });

  it('ignores late image download callbacks after disconnect', async () => {
    const fetch = sdk.actions.daFetch;
    let finish;
    sdk.actions.daFetch = () => new Promise((resolve) => { finish = resolve; });
    try {
      element._renderField({ type: 'image', value: 'https://content.da.live/org/site/image.jpg' });
      await flush();
      element.remove();
      finish(new Response('', { status: 403 }));
      await flush();
      expect(element._imagePreviewError).to.equal('');
      expect(element._imagePreviews).to.equal(null);
    } finally {
      sdk.actions.daFetch = fetch;
    }
  });

  it('shows the local admin selector above connection and document states', () => {
    for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
      const selector = JSON.stringify(element._renderAdminSelector(hostname));
      expect(selector).to.include('Admin environment');
      expect(selector).to.include('https://stage-admin.da.live');
      expect(selector).to.include('https://admin.da.live');
      expect(selector).to.include('Stage');
      expect(selector).to.include('Prod');
    }
    expect(element._renderAdminSelector('extension.example')).to.equal(nothing);
    element._hostError = 'Connecting to editor…';
    let rendered = JSON.stringify(renderNow(element));
    expect(rendered.indexOf('Admin environment')).to.be.lessThan(rendered.indexOf('Connecting to editor'));
    element._hostError = '';
    element._session.snapshot = null;
    rendered = JSON.stringify(renderNow(element));
    expect(rendered.indexOf('Admin environment')).to.be.lessThan(rendered.indexOf('Waiting for a live canvas'));
  });

  it('receives live caret updates and unsubscribes on removal', async () => {
    element._actions = element._sourceActions;
    sdk.emit({ html: liveHtml, selection: { blockIndex: 0 } });
    await flush();
    expect(element._name).to.equal('cards');
    expect(element._session.snapshot.html).to.equal(liveHtml);
    const selected = element._session.snapshot.liveBlockSignature;
    sdk.emit({ html: liveHtml, selection: { blockIndex: null } });
    expect(element._hasBlock).to.equal(false);
    sdk.emit({ html: liveHtml, selection: { blockIndex: 0 } });
    expect(element._session.snapshot.liveBlockSignature).to.equal(selected);
    const callback = sdk.lastSubscriber;
    const previous = unsubscribeCount;
    element.remove();
    expect(unsubscribeCount).to.equal(previous + 1);
    callback({ html: liveHtml.replace('Hello', 'Late'), selection: { blockIndex: 0 } });
    expect(element._session.snapshot.html).to.equal(liveHtml);
  });
  it('shows the no-selection illustration only when no block is selected', async () => {
    element._actions = element._sourceActions;
    sdk.emit({ html: liveHtml, selection: { blockIndex: null } });
    await flush();
    const rendered = JSON.stringify(renderNow(element));
    const illustration = `${window.location.origin}/tools/block-editor/img/no-block-selected.svg`;
    expect(rendered).to.include('No block selected');
    expect(rendered).to.include(`${illustration}#icon`);
    expect(rendered).not.to.include('Place the caret inside a canvas block');
    const response = await fetch(illustration);
    expect(response.ok).to.equal(true);
    const doc = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).to.equal(null);
    expect(doc.documentElement.getAttribute('width')).to.equal('48');
    expect(doc.documentElement.getAttribute('height')).to.equal('48');
    expect(doc.documentElement.getAttribute('viewBox')).to.equal('0 0 48 48');
    expect(doc.documentElement.id).to.equal('icon');
    expect(doc.querySelector('path').getAttribute('fill')).to.equal('currentColor');
    sdk.emit({ html: liveHtml, selection: { blockIndex: 0 } });
    await flush();
    expect(JSON.stringify(renderNow(element))).not.to.include('No block selected');
    expect(JSON.stringify(renderNow(element))).not.to.include(illustration);
  });
  it('uses extension-local icons for sidebar controls and shared component configuration', async () => {
    const codeBase = `${window.location.origin}/tools/block-editor`;
    expect(window.blockEditorTestNxConfig.codeBase).to.equal(codeBase);
    const markup = (value) => {
      if (Array.isArray(value)) return value.map(markup).join('');
      if (value?.strings) return value.strings.map((text, index) => text + markup(value.values[index])).join('');
      return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    };
    const rendered = markup([
      renderNow(element),
      element._renderListField({
        key: 'items', label: 'Items',
        items: [{ label: 'Item', value: 'Text', key: 'item', target: fieldTarget }],
      }, false),
    ]);
    for (const name of ['switch', 'addcircle', 'delete']) {
      expect(rendered).to.include(`${codeBase}/img/icons/s2-icon-${name}-20-n.svg#icon`);
    }
    for (const icon of ['switch-20', 'addcircle-20', 'delete-20', 'chevronleft-10']) {
      const url = `${codeBase}/img/icons/s2-icon-${icon}-n.svg`;
      const response = await fetch(url);
      expect(response.ok, url).to.equal(true);
      const doc = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
      expect(doc.querySelector('parsererror'), url).to.equal(null);
      expect(doc.querySelector('svg#icon path'), url).not.to.equal(null);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', `${url}#icon`);
      svg.append(use);
      document.body.append(svg);
      try {
        for (let attempt = 0; attempt < 40 && !svg.getBBox().width; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(svg.getBBox().width, url).to.be.greaterThan(0);
        expect(svg.getBBox().height, url).to.be.greaterThan(0);
      } finally {
        svg.remove();
      }
    }
  });
  it('renders an explicit unsupported-host state', async () => {
    element.remove();
    const original = sdk.capabilities.liveDocument;
    delete sdk.capabilities.liveDocument;
    try {
      document.body.append(element);
      await flush();
      expect(element._hostError).to.include('does not support live document subscriptions');
      expect(JSON.stringify(renderNow(element))).to.include('does not support live document subscriptions');
    } finally { sdk.capabilities.liveDocument = original; }
  });
  it('connects via live subscription and displays live values without getSelection', async () => {
    element.remove();
    document.body.append(element);
    await flush();
    sdk.emit({ html: liveHtml, selection: { blockIndex: 0 } });
    await flush();
    expect(element._hostError).to.equal('');
    expect(element._name).to.equal('cards');
    expect(element._session.snapshot.documentId).to.equal('/org/site/page.html');
    expect(element._actions.describeBlock).to.be.a('function');
    expect(element._itemTable.rows[0].cells[0].fields[0].value).to.equal('Hello');
    expect(JSON.stringify(renderNow(element))).not.to.include('Block values follow the live canvas');
    expect(JSON.stringify(renderNow(element))).not.to.include('Sidebar edits save through');
    expect(JSON.stringify(renderNow(element))).not.to.include('Reload saved document / discard drafts');
    expect(JSON.stringify(renderNow(element))).not.to.include('Reload the canvas');
    sdk.emit({ html: liveHtml.replace('Hello', 'Caret update'), selection: { blockIndex: 0 } });
    expect(element._itemTable.rows[0].cells[0].fields[0].value).to.equal('Caret update');
  });
  it('does not carry sidebar state or pending callbacks to a new iframe document', async () => {
    element.remove();
    document.body.append(element);
    await flush();
    sdk.emit({ html: liveHtml, selection: { blockIndex: 0 } });
    await flush();
    const oldCallback = sdk.lastSubscriber;
    element.remove();
    sdk.context.path = '/next';
    try {
      document.body.append(element);
      await flush();
      sdk.emit({ html: liveHtml.replace('Hello', 'Next page'), selection: { blockIndex: 0 } });
      await flush();
      expect(element._session.snapshot.documentId).to.equal('/org/site/next.html');
      expect(element._itemTable.rows[0].cells[0].fields[0].value).to.equal('Next page');
      oldCallback({ html: liveHtml, selection: { blockIndex: 0 } });
      expect(element._session.snapshot.html).to.include('Next page');
    } finally { sdk.context.path = '/page'; }
  });
  it('commits text and link changes using opaque field targets', async () => {
    const linked = structuredClone(snapshot());
    linked.blocks[0].rows[0].cells[0].fields[0].href = '/old';
    sdk.callback(linked);
    const current = element._fields[0];
    await element._commitText(current, 'Updated');
    await element._commitValue({ ...current, href: '/old' }, 'href', '/new', 'setLink');
    expect(calls[0][1].changes[0]).to.deep.equal({ type: 'setText', target: fieldTarget, value: 'Updated' });
    expect(calls[1][1].changes[0]).to.deep.equal({ type: 'setLink', target: fieldTarget, href: '/new' });
    expect(JSON.stringify(renderNow(element))).not.to.include('Saved to DA');
  });
  // A-12: the linked field's URL box becomes one group of typed link controls, rendered with real Lit so the
  // controls update in place as they do in the editor.
  describe('typed link controls', () => {
    const DEFINITION = {
      key: 'cta', label: 'CTA', rowIndex: 0, cellIndex: 0, fieldIndex: 0, type: 'text', rowCount: 1, cellCount: 1, fieldCount: 1,
    };
    let stored;
    let revision;
    let writes;
    let applyChanges;
    let reloadLibrary;
    let describeSource;
    let lit;

    // Loaded only after block-editor.js has read its page parameters in the suite's before hook.
    before(async () => {
      ({ describeBlock: describeSource } = await import('../../../tools/block-editor/document.js'));
      lit = await import('https://da.live/deps/lit/dist/index.js');
    });

    const toLit = (value) => {
      if (Array.isArray(value)) return value.map(toLit);
      if (value === nothing) return lit.nothing;
      if (value?.strings && Array.isArray(value.values)) return lit.html(value.strings, ...value.values.map(toLit));
      return value;
    };
    const paint = () => lit.render(toLit(renderNow(element)), element.shadowRoot, { host: element });
    const group = () => element.shadowRoot.querySelector('[data-field="CTA"]');
    const control = (name) => group()?.querySelector(`[name="${name}"]`) ?? null;
    const focused = () => element.shadowRoot.activeElement;
    const settle = async () => { await flush(); await flush(); await flush(); await element._fieldWriteQueue; await flush(); };
    // A background page (WTR runs files in parallel) moves activeElement on focus() but fires no focus
    // events. Deliver the browser's transition when it did not, so every move has exactly one focusout.
    const moveFocus = (target) => {
      const from = focused();
      let delivered = false;
      const seen = () => { delivered = true; };
      element.shadowRoot.addEventListener('focusout', seen, { capture: true });
      try { target.focus(); } finally { element.shadowRoot.removeEventListener('focusout', seen, { capture: true }); }
      if (delivered || !from || from === target) return;
      const { FocusEvent } = window;
      from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: target }));
      target.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true, relatedTarget: from }));
    };
    const enter = (name, value) => {
      const target = control(name);
      moveFocus(target);
      target.value = value;
      expect(target.value, `${name} offers ${JSON.stringify(value)}`).to.equal(value);
      target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      target.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      paint();
    };
    // The type goes first because it decides which other controls are shown.
    const fill = (values) => Object.entries(values).sort(([a], [b]) => (b === 'link-type') - (a === 'link-type'))
      .forEach(([name, value]) => enter(name, value));
    const leave = async () => {
      moveFocus(element.shadowRoot.querySelector('.ew-block-name'));
      await settle();
      paint();
    };
    const linkWrites = () => writes.flatMap((request) => request.changes).filter((change) => change.type === 'setLink');
    const errorOn = (name) => {
      const described = control(name).getAttribute('aria-describedby') ?? '';
      const alerts = [...element.shadowRoot.querySelectorAll('[role=alert]')].filter((alert) => alert.textContent.trim());
      return [control(name).getAttribute('aria-invalid') === 'true', alerts.length,
        alerts.some((alert) => alert.id && described.includes(alert.id))];
    };

    const describeStored = () => {
      const described = describeSource({ html: `<table><tr><td>Cards</td></tr><tr><td>${stored}</td></tr></table>`, index: 10 });
      const linked = JSON.parse(JSON.stringify(described).replaceAll('"source-block"', '"data-block-index"'));
      return {
        documentId: 'doc', revision, html: '<main>Preview</main>', editable: true, blocks: [linked], selectedBlock: blockTarget,
      };
    };
    const site = (linkTypes = TYPES, linkTypesError = '') => ({ ...richConfig(), linkTypes, linkTypesError });
    const show = (html, types = TYPES, error = '') => {
      stored = html;
      revision += 1;
      sdk.callback(describeStored());
      element._fieldDefinitions = [DEFINITION];
      element._richConfig = site(types, error);
      paint();
    };
    // The host side of setLink for the one-link fixtures below: a new href, and wrappers for a new style.
    const write = ({ href, buttonStyle }) => {
      const doc = new DOMParser().parseFromString(stored, 'text/html');
      const anchor = doc.querySelector('a');
      anchor.setAttribute('href', href);
      const wrapped = ['strong', 'em'].filter((tag) => buttonStyle?.includes(tag))
        .reduce((inner, tag) => `<${tag}>${inner}</${tag}>`, anchor.outerHTML);
      stored = buttonStyle === undefined ? doc.body.innerHTML : `<p>${wrapped}</p>`;
    };

    beforeEach(() => {
      stored = '';
      revision = 0;
      writes = [];
      reloadLibrary = element._reloadLibrary;
      element._reloadLibrary = async () => {};
      applyChanges = sdk.actions.applyChanges;
      sdk.actions.applyChanges = async (request) => {
        writes.push(request);
        calls.push(['applyChanges', request]);
        request.changes.forEach((change) => { if (change.type === 'setLink') write(change); });
        revision = request.revision + 1;
        const next = describeStored();
        sdk.callback(next);
        return { ...next, reply: next };
      };
    });
    afterEach(() => {
      sdk.actions.applyChanges = applyChanges;
      element._reloadLibrary = reloadLibrary;
    });

    it('opens a stored link as its type, destination, hash and button style', () => {
      [
        ['<p><a href="/docs?x=1#top">Go</a></p>', ['internal', 'docs?x=1', 'top', '']],
        ['<p><em><strong><a href="mailto:a@example.com">Go</a></strong></em></p>', ['email', 'a@example.com', undefined, 'em strong']],
      ].forEach(([html, expected]) => {
        show(html);
        expect(['link-type', 'href', 'hash', 'variant'].map((name) => control(name)?.value), html).to.deep.equal(expected);
      });
    });

    it('offers the site link types as labelled native controls, with the declared button styles', () => {
      show('<p><a href="/old">Go</a></p>');
      const label = (name) => control(name).labels[0].textContent.trim();
      expect(['link-type', 'href', 'hash', 'variant'].map(label)).to.deep.equal(['Link type', 'Path', 'Hash (optional)', 'Button style']);
      const options = (name) => [...control(name).options].map((option) => [option.value, option.textContent.trim()]);
      expect(options('link-type')).to.deep.equal([['internal', 'Internal'], ['external', 'External'], ['email', 'Email'],
        ['phone', 'Phone'], ['download', 'Download']]);
      expect(options('variant')).to.have.deep.members([['', 'Text link'], ['strong', 'Primary'], ['em', 'Secondary'], ['em strong', 'Accent']]);
      show('<p><a href="/old">Go</a></p>', TYPES.slice(0, 1), 'Link types: skipped "x" needs a label.');
      expect(group().textContent).to.include('Link types: skipped "x" needs a label.');
    });

    it('re-reads an unedited link against the link types a library refresh loads', () => {
      show('<p><a href="/files/a.pdf">Go</a></p>');
      expect([control('link-type').value, control('href').value]).to.deep.equal(['download', 'a.pdf']);
      element._richConfig = site(TYPES.slice(0, 1));
      paint();
      expect([control('link-type').value, control('href').value]).to.deep.equal(['internal', 'files/a.pdf']);
    });

    it('offers one URL input and no type or hash in plain mode, and stores the URL as typed', async () => {
      show('<p><a href="/old#top">Go</a></p>', []);
      expect([control('link-type'), control('hash'), control('href').value]).to.deep.equal([null, null, '/old#top']);
      expect(control('href').labels[0].textContent.trim()).to.equal('URL');
      fill({ href: ' https://x.test/a#b ' });
      await leave();
      expect(linkWrites()).to.deep.equal([{ type: 'setLink', target: fieldTarget, href: 'https://x.test/a#b' }]);
    });

    it('opens an href no type matches as the current link, and keeps it while only its style changes', async () => {
      show('<p><a href="http://x.test/old">Go</a></p>');
      const current = [...control('link-type').options].find((option) => option.selected);
      expect([current.value, current.textContent.trim(), current.disabled]).to.deep.equal(['', 'Current link', true]);
      expect([control('href').value, control('hash')]).to.deep.equal(['http://x.test/old', null]);
      expect(group().textContent).to.include('Existing link format: kept until you change its type or destination.');
      fill({ variant: 'strong' });
      await leave();
      expect(linkWrites()).to.deep.equal([{
        type: 'setLink', target: fieldTarget, href: 'http://x.test/old', buttonStyle: 'strong',
      }]);
    });

    it('shows no button style for a link that cannot be a button, and still edits its href', async () => {
      show('<h3><a href="/old">Go</a></h3>');
      expect(control('variant')).to.equal(null);
      fill({ href: '/new' });
      await leave();
      expect(linkWrites()).to.deep.equal([{ type: 'setLink', target: fieldTarget, href: '/new' }]);
    });

    it('stores a typed link once the author leaves the group', async () => {
      show('<p><a href="/old">Go</a></p>');
      fill({ 'link-type': 'internal', href: '/docs', hash: 'top' });
      await settle();
      expect(linkWrites(), 'before leaving').to.deep.equal([]);
      await leave();
      expect(linkWrites()).to.deep.equal([{ type: 'setLink', target: fieldTarget, href: '/docs#top' }]);
      expect(stored).to.equal('<p><a href="/docs#top">Go</a></p>');
    });

    it('writes a button style, keeping the href bytes', async () => {
      for (const [before, href, buttonStyle, after] of [
        ['<a href="/docs#">Go</a>', '/docs#', 'em strong', '<em><strong><a href="/docs#">Go</a></strong></em>'],
        ['<b><a href="/old">Go</a></b>', '/old', 'em', '<em><a href="/old">Go</a></em>'],
        ['<strong><a href="/old">Go</a></strong>', '/old', '', '<a href="/old">Go</a>'],
      ]) {
        writes = [];
        show(`<p>${before}</p>`);
        fill({ variant: buttonStyle });
        await leave();
        expect(linkWrites()).to.deep.equal([{
          type: 'setLink', target: fieldTarget, href, buttonStyle,
        }]);
        expect([stored, control('variant').value]).to.deep.equal([`<p>${after}</p>`, buttonStyle]);
      }
    });

    it('commits nothing for an invalid destination, keeps the edit across a repaint and links the error', async () => {
      for (const [type, href] of [['internal', 'https://x.test/a'], ['internal', 'javascript:alert(1)']]) {
        show('<p><a href="/old">Go</a></p>');
        fill({ 'link-type': type, href });
        await leave();
        expect([control('link-type').value, control('href').value, ...errorOn('href')]).to.deep.equal([type, href, true, 1, true]);
        fill({ 'link-type': 'internal', href: 'old' });
        await leave();
        expect(errorOn('href'), href).to.deep.equal([false, 0, false]);
      }
      expect(linkWrites()).to.deep.equal([]);
    });

    it('links a hash error to the hash control', async () => {
      show('<p><a href="/old">Go</a></p>');
      fill({ href: '/docs', hash: 'a b' });
      await leave();
      expect([linkWrites(), errorOn('hash'), errorOn('href')[0]]).to.deep.equal([[], [true, 1, true], false]);
    });

    it('writes nothing while focus moves inside the group, then once on leaving it', async () => {
      show('<p><a href="/old">Go</a></p>');
      fill({ href: '/new' });
      ['hash', 'variant', 'link-type', 'href'].forEach((name) => moveFocus(control(name)));
      await settle();
      expect(linkWrites()).to.deep.equal([]);
      await leave();
      expect(linkWrites()).to.deep.equal([{ type: 'setLink', target: fieldTarget, href: '/new' }]);
    });

    it('writes nothing when the author opens the group and leaves without a change', async () => {
      show('<p><a href="/docs#">Go</a></p>');
      ['href', 'link-type', 'variant'].forEach((name) => moveFocus(control(name)));
      await leave();
      fill({ href: '/other' });
      fill({ href: 'docs' });
      await leave();
      expect([linkWrites(), stored]).to.deep.equal([[], '<p><a href="/docs#">Go</a></p>']);
    });

    it('applies on Enter in the destination or the hash without submitting anything around it, and only once', async () => {
      show('<p><a href="/old">Go</a></p>');
      const pressed = [];
      element.shadowRoot.addEventListener('keydown', (event) => { if (event.key === 'Enter') pressed.push(event); });
      fill({ href: '/new' });
      moveFocus(control('href'));
      await sendKeys({ press: 'Enter' });
      await settle();
      expect(pressed.map((event) => event.defaultPrevented)).to.deep.equal([true]);
      expect(linkWrites()).to.deep.equal([{ type: 'setLink', target: fieldTarget, href: '/new' }]);
      paint();
      fill({ hash: 'top' });
      moveFocus(control('hash'));
      await sendKeys({ press: 'Enter' });
      await leave();
      expect(linkWrites().map(({ href }) => href)).to.deep.equal(['/new', '/new#top']);
    });

    it('does not write over a remote change to the same link', async () => {
      show('<p><a href="/old">Go</a></p>');
      fill({ href: '/mine' });
      stored = '<p><strong><a href="/old">Go</a></strong></p>';
      revision += 1;
      sdk.callback(describeStored());
      await leave();
      expect([linkWrites(), stored]).to.deep.equal([[], '<p><strong><a href="/old">Go</a></strong></p>']);
    });

    it('drops the edit and its error when the drafts are discarded', async () => {
      show('<p><a href="/old">Go</a></p>');
      fill({ href: 'a b' });
      await leave();
      element._discardDrafts();
      paint();
      expect([control('link-type').value, control('href').value, errorOn('href')[1]]).to.deep.equal(['internal', 'old', 0]);
      await leave();
      expect(linkWrites()).to.deep.equal([]);
    });

    it('keeps a newer edit made while the previous link write is pending, then writes it once against the acknowledged revision', async () => {
      show('<p><a href="/old">Go</a></p>');
      const acknowledge = sdk.actions.applyChanges;
      const sent = [];
      const held = [];
      sdk.actions.applyChanges = (request) => {
        sent.push(request);
        return new Promise((resolve) => { held.push(() => resolve(acknowledge(request))); });
      };
      // Leaving the group must not await the write queue here: the host has not replied yet.
      const depart = async () => {
        moveFocus(element.shadowRoot.querySelector('.ew-block-name'));
        await flush(); await flush(); await flush();
      };
      const release = async () => { held.shift()(); await flush(); await flush(); await flush(); };
      fill({ href: '/a' });
      await depart();
      expect(sent.flatMap((request) => request.changes).map((change) => change.href)).to.deep.equal(['/a']);
      fill({ href: '/b' });
      await release();
      paint();
      expect(control('href').value, 'the newer edit survives the older reply').to.equal('/b');
      expect(stored).to.equal('<p><a href="/a">Go</a></p>');
      await depart();
      while (held.length) await release();
      sdk.actions.applyChanges = async (request) => { sent.push(request); return acknowledge(request); };
      await settle();
      const hrefs = sent.flatMap((request) => request.changes).filter((change) => change.type === 'setLink').map((change) => change.href);
      expect(hrefs).to.deep.equal(['/a', '/b']);
      expect(sent[1].revision).to.equal(sent[0].revision + 1);
      expect(stored).to.equal('<p><a href="/b">Go</a></p>');
    });

    it('types /docs#top one key at a time without a hash conflict, and Enter writes it once', async () => {
      show('<p><a href="/old">Go</a></p>');
      moveFocus(control('href'));
      control('href').select();
      for (const key of '/docs#top') {
        await sendKeys({ type: key });
        paint();
        await flush();
        expect(errorOn('href')[1], `after ${control('href').value}`).to.equal(0);
      }
      expect([control('href').value, control('hash').value, focused() === control('href')]).to.deep.equal(['/docs#top', '', true]);
      await sendKeys({ press: 'Enter' });
      await settle();
      expect([linkWrites(), stored]).to.deep.equal([
        [{ type: 'setLink', target: fieldTarget, href: '/docs#top' }], '<p><a href="/docs#top">Go</a></p>']);
    });

    it('works from the keyboard: type change keeps focus, Tab writes nothing, an error is linked and cleared, Enter applies once', async () => {
      show('<p><a href="/old">Go</a></p>');
      const type = control('link-type');
      moveFocus(type);
      await sendKeys({ press: 'p' });
      paint();
      expect([type.value, control('link-type') === type, focused() === type]).to.deep.equal(['phone', true, true]);
      await sendKeys({ press: 'Tab' });
      paint();
      expect(group().contains(focused()), 'Tab stays in the link group').to.equal(true);
      moveFocus(control('href'));
      control('href').select();
      await sendKeys({ type: 'call me' });
      await sendKeys({ press: 'Enter' });
      await settle();
      paint();
      expect([linkWrites(), ...errorOn('href'), focused() === control('href')]).to.deep.equal([[], true, 1, true, true]);
      control('href').select();
      await sendKeys({ type: '+12025550100' });
      await sendKeys({ press: 'Enter' });
      await leave();
      expect([linkWrites(), ...errorOn('href')]).to.deep.equal([
        [{ type: 'setLink', target: fieldTarget, href: 'tel:+12025550100' }], false, 0, false]);
    });
  });

  it('does not render saving text while a document operation is pending', () => {
    element._documentBusy = true;
    expect(JSON.stringify(renderNow(element))).not.to.include('Reading or saving document');
  });
  it('makes identical blur a no-op and read-only fields non-editable', async () => {
    await element._commitText(element._fields[0], 'Hello');
    await element._commitText({ ...element._fields[0], readOnly: true }, 'No');
    expect(calls).to.have.length(0);
  });
  it('queues a second field focused before the first acknowledgement and rebases it', async () => {
    const [first, second] = showTextFields();
    const apply = sdk.actions.applyChanges;
    const started = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => {
      started.push(request);
      if (started.length === 1) await gate;
      return apply(request);
    };
    try {
      const savingFirst = element._commitText(first, 'First edit');
      await flush();
      expect(element._documentBusy).to.equal(true);
      element._session.draft(second, 'value', 'Second');
      const savingSecond = element._commitText(second, 'Second edit');
      await flush();
      expect(started).to.have.length(1);
      release();
      await Promise.all([savingFirst, savingSecond]);
      expect(started.map((request) => request.revision)).to.deep.equal([1, 2]);
      expect(element._fields.map((entry) => entry.value)).to.deep.equal(['First edit', 'Second edit']);
      expect(element._session.drafts.size).to.equal(0);
      expect(element._fieldError).to.equal('');
      expect(element._documentBusy).to.equal(false);
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  it('keeps newer typing in a saving field and commits it against the acknowledged value', async () => {
    const current = element._fields[0];
    const apply = sdk.actions.applyChanges;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => { await gate; return apply(request); };
    try {
      const saving = element._commitText(current, 'First edit');
      await flush();
      element._session.draft(current, 'value', 'More typing');
      release();
      await saving;
      expect(element._session.value(element._fields[0], 'value')).to.equal('More typing');
      await element._commitText(element._fields[0], 'More typing');
      expect(calls.map((call) => call[1].revision)).to.deep.equal([1, 2]);
      expect(element._fields[0].value).to.equal('More typing');
      expect(element._session.drafts.size).to.equal(0);
      expect(element._fieldError).to.equal('');
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  it('queues another blur from the same field without losing its newer value', async () => {
    const current = element._fields[0];
    const apply = sdk.actions.applyChanges;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => { await gate; return apply(request); };
    try {
      const first = element._commitText(current, 'First edit');
      await flush();
      const second = element._commitText(current, 'Second edit');
      release();
      await Promise.all([first, second]);
      expect(calls.map((call) => call[1].revision)).to.deep.equal([1, 2]);
      expect(element._fields[0].value).to.equal('Second edit');
      expect(element._session.drafts.size).to.equal(0);
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  it('does not let a no-op blur cancel a newer queued edit', async () => {
    const current = element._fields[0];
    const first = element._commitText(current, 'Hello');
    const second = element._commitText(current, 'Typed');
    await Promise.all([first, second]);
    expect(calls).to.have.length(1);
    expect(element._fields[0].value).to.equal('Typed');
    expect(element._session.drafts.size).to.equal(0);
  });
  it('rejects real same-field changes before sending and keeps the draft', async () => {
    const [current] = showTextFields();
    element._session.draft(current, 'value', 'Typing');
    const [latest] = showTextFields(['Remote title', 'Second'], 2);
    await element._commitText(latest, 'Typing');
    expect(calls).to.have.length(0);
    expect(element._fieldErrorCode).to.equal('STALE_LIVE');
    expect(element._session.value(latest, 'value')).to.equal('Typing');
    element._discardDrafts();
    expect(element._session.value(latest, 'value')).to.equal('Remote title');
  });
  it('discards queued edits without replaying them after the pending write finishes', async () => {
    const [first, second] = showTextFields();
    const apply = sdk.actions.applyChanges;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => { await gate; return apply(request); };
    try {
      const saving = element._commitText(first, 'First edit');
      await flush();
      const queued = element._commitText(second, 'Second edit');
      element._discardDrafts();
      release();
      await Promise.all([saving, queued]);
      expect(calls).to.have.length(1);
      expect(element._fields.map((entry) => entry.value)).to.deep.equal(['First edit', 'Second']);
      expect(element._session.drafts.size).to.equal(0);
      expect(element._fieldError).to.equal('');
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  it('keeps a failed save visible and stops already queued writes without losing their drafts', async () => {
    const [first, second] = showTextFields();
    const apply = sdk.actions.applyChanges;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => {
      calls.push(['applyChanges', request]);
      await gate;
      throw Object.assign(new Error('Denied'), { code: 'PERMISSION_DENIED' });
    };
    try {
      const saving = element._commitText(first, 'First edit');
      await flush();
      const queued = element._commitText(second, 'Second edit');
      release();
      await Promise.all([saving, queued]);
      expect(calls).to.have.length(1);
      expect(element._fieldErrorCode).to.equal('PERMISSION_DENIED');
      expect(element._session.value(first, 'value')).to.equal('First edit');
      expect(element._session.value(second, 'value')).to.equal('Second edit');
      sdk.actions.applyChanges = apply;
      await element._commitText(element._fields[1], 'Second edit');
      expect(calls).to.have.length(2);
      expect(element._fields[1].value).to.equal('Second edit');
      expect(element._fieldError).to.equal('');
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  it('waits for an existing document operation before committing a queued field', async () => {
    const [first, second] = showTextFields();
    const apply = sdk.actions.applyChanges;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    sdk.actions.applyChanges = async (request) => { await gate; return apply(request); };
    try {
      const saving = element._apply(element._session.capture(first.target), {
        type: 'setText', target: first.target, value: 'First edit',
      });
      const queued = element._commitText(second, 'Second edit');
      await flush();
      expect(calls).to.have.length(0);
      release();
      await Promise.all([saving, queued]);
      expect(calls.map((call) => call[1].revision)).to.deep.equal([1, 2]);
      expect(element._fields.map((entry) => entry.value)).to.deep.equal(['First edit', 'Second edit']);
      expect(element._fieldError).to.equal('');
    } finally {
      release();
      sdk.actions.applyChanges = apply;
    }
  });
  for (const transition of ['document change', 'disconnect']) {
    it(`cancels queued writes on ${transition}`, async () => {
      const [first, second] = showTextFields();
      const apply = sdk.actions.applyChanges;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      sdk.actions.applyChanges = async (request) => {
        calls.push(['applyChanges', request]);
        await gate;
        return { documentId: request.documentId, revision: 2 };
      };
      try {
        const saving = element._commitText(first, 'First edit');
        await flush();
        const queued = element._commitText(second, 'Second edit');
        if (transition === 'document change') sdk.callback({ ...snapshot(2), documentId: 'other' });
        else element.remove();
        release();
        await Promise.all([saving, queued]);
        expect(calls).to.have.length(1);
        expect(element._fieldError).to.equal('');
      } finally {
        release();
        sdk.actions.applyChanges = apply;
      }
    });
  }
  it('does not treat a newer conflicting snapshot as its own successful edit', async () => {
    const [current] = showTextFields();
    const apply = sdk.actions.applyChanges;
    sdk.actions.applyChanges = async () => {
      showTextFields(['Remote title', 'Second'], 3);
      return { ...element._session.snapshot, reply: element._session.snapshot };
    };
    try {
      await element._commitText(current, 'Typing');
      expect(element._fields[0].value).to.equal('Remote title');
      expect(element._session.value(element._fields[0], 'value')).to.equal('Typing');
      expect(element._fieldErrorCode).to.equal('STALE_LIVE');
    } finally { sdk.actions.applyChanges = apply; }
  });
  it('surfaces host-side stale failures after rebasing while preserving drafts', async () => {
    const current = element._fields[0];
    element._session.draft(current, 'value', 'Typing');
    sdk.callback(snapshot(2));
    const original = sdk.actions.applyChanges;
    sdk.actions.applyChanges = async (request) => {
      calls.push(['applyChanges', request]);
      throw Object.assign(new Error('Stale'), { code: 'STALE_REVISION' });
    };
    try {
      await element._commitText(element._fields[0], 'Typing');
      expect(calls[0][1].revision).to.equal(2);
      expect(element._fieldError).to.include('STALE_REVISION');
      expect(element._session.value(element._fields[0], 'value')).to.equal('Typing');
      const rendered = JSON.stringify(renderNow(element));
      expect(rendered).to.include('>Discard changes</button>');
      expect(rendered).not.to.include('Retry loading library');
      element._discardDrafts();
      expect(element._session.drafts.size).to.equal(0);
      expect(element._fieldError).to.equal('');
      expect(element._session.value(element._fields[0], 'value')).to.equal('Hello');
    } finally { sdk.actions.applyChanges = original; }
  });
  it('offers only discard for out-of-sync errors even without a text draft', async () => {
    const applyChanges = sdk.actions.applyChanges;
    element._libraryError = 'Unable to load block library';
    try {
      for (const code of ['STALE_REVISION', 'STALE_LIVE', 'WRONG_DOCUMENT', 'WRONG_SELECTION']) {
        sdk.actions.applyChanges = async () => { throw Object.assign(new Error('Out of sync'), { code }); };
        await element._run('applyChanges', {});
        expect(element._session.drafts.size).to.equal(0);
        const rendered = JSON.stringify(renderNow(element));
        expect(rendered).to.include('>Discard changes</button>');
        expect(rendered).not.to.include('Retry loading library');
        element._discardDrafts();
        expect(element._fieldError).to.equal('');
        expect(element._fieldErrorCode).to.equal('');
      }
    } finally {
      sdk.actions.applyChanges = applyChanges;
    }
  });
  it('keeps the discard action available if the selection disappears', async () => {
    const applyChanges = sdk.actions.applyChanges;
    sdk.actions.applyChanges = async () => {
      sdk.callback({ ...snapshot(), selectedBlock: null });
      throw Object.assign(new Error('Selection changed'), { code: 'WRONG_SELECTION' });
    };
    try {
      await element._run('applyChanges', {});
      const rendered = JSON.stringify(renderNow(element));
      expect(element._hasBlock).to.equal(false);
      expect(rendered).to.include('>Discard changes</button>');
      expect(rendered).not.to.include('Retry loading library');
      element._discardDrafts();
      expect(element._fieldError).to.equal('');
    } finally {
      sdk.actions.applyChanges = applyChanges;
    }
  });
  it('does not treat operation errors as library failures or clear real library failures', async () => {
    const applyChanges = sdk.actions.applyChanges;
    sdk.actions.applyChanges = async () => {
      throw Object.assign(new Error('Denied'), { code: 'PERMISSION_DENIED' });
    };
    try {
      await element._run('applyChanges', {});
      expect(JSON.stringify(renderNow(element))).not.to.include('Retry loading library');
      element._libraryError = 'Unable to load block library';
      await element._run('applyChanges', {});
      const rendered = JSON.stringify(renderNow(element));
      expect(rendered).to.include('Unable to load block library');
      expect(rendered).to.include('Retry loading library');
      expect(element._libraryError).to.equal('Unable to load block library');
    } finally {
      sdk.actions.applyChanges = applyChanges;
    }
  });
  it('enforces minimum one list item and final-index reorder bounds', async () => {
    const list = { ...element._fields[0], type: 'list', items: [field] };
    element._changeList(list, 0, null);
    element._changeList(list, 0, -1);
    expect(calls).to.have.length(0);
    element._changeList(list, null);
    await flush();
    expect(calls[0][1].changes[0]).to.include({ type: 'changeList', from: null, to: null });
  });
  it('adds a new item to an option-bound list with the first option, not placeholder text', async () => {
    const values = [{ title: 'Light', value: 'light' }, { title: 'Dark', value: 'dark' }];
    const list = { ...element._fields[0], type: 'list', items: [{ ...field, values }] };
    element._changeList(list, null);
    await flush();
    expect(calls[0][1].changes[0]).to.include({ type: 'changeList', from: null, value: 'light' });
  });
  it('opens the only item of a newly selected block but not one of several', () => {
    const select = (index, rows) => {
      const next = structuredClone(snapshot(2 + index));
      const target = { ...blockTarget, index: 20 + index };
      next.blocks = [{ ...next.blocks[0], target, rows: Array.from({ length: rows }, () => next.blocks[0].rows[0]) }];
      next.selectedBlock = target;
      sdk.callback(next);
    };
    select(1, 2);
    expect([...element._expandedItems]).to.deep.equal([]);
    select(2, 1);
    expect([...element._expandedItems]).to.deep.equal([0]);
  });
  it('expands rows without attempting canvas navigation', () => {
    element._isMulti = true;
    element._scrollToItem(0);
    expect(calls).to.have.length(0);
    expect(element._expandedItems.has(0)).to.equal(true);
  });
  it('appends original template rows and deletes content rows zero-based', async () => {
    element._isMulti = true;
    const table = document.createElement('table');
    table.innerHTML = '<tr><td><p>Original</p></td></tr>';
    element._multiTemplateRow = table.rows[0];
    element._onAddItem();
    await flush();
    element._onDeleteItem(0);
    await flush();
    expect(calls[0][1].changes[0]).to.include({ type: 'appendBlockRow', html: '<tr><td><p>Original</p></td></tr>' });
    expect(calls[1][1].changes[0]).to.include({ type: 'deleteBlockRow', rowIndex: 0 });
  });
  it('moves multi rows to final content indexes for both keyboard and drag actions', async () => {
    sdk.callback({ ...snapshot(), blocks: [{ ...block, rows: [...block.rows, ...block.rows] }] });
    element._isMulti = true;
    element.updateComplete = Promise.resolve();
    const request = element._session.capture(blockTarget);
    await element._moveItem(request, 0, 1);
    element._dragSource = { ...request, index: 0 };
    element._dropIndex = 2;
    element._onItemDrop({ preventDefault() {}, stopPropagation() {} }, 2);
    expect(calls.map(([, payload]) => payload.changes[0])).to.deep.equal([
      { type: 'moveBlockRow', target: blockTarget, from: 0, to: 1 },
      { type: 'moveBlockRow', target: blockTarget, from: 0, to: 1 },
    ]);
  });
  it('opens the host block library for live replacement even when source editing is disabled', async () => {
    const rendered = JSON.stringify(element._renderField({
      type: 'image', value: '/image.png', label: 'Image', readOnly: true,
    }));
    expect(rendered).to.include('Replace image').and.not.to.include('Image editing is unavailable');
    element._disabled = true;
    await element._openBlockLibrary();
    expect(calls).to.deep.equal([['showPanel', 'blocks']]);
    element._documentBusy = true;
    await element._openBlockLibrary();
    expect(calls).to.have.length(1);
  });
  const chooseImage = () => {
    const image = { ...field, type: 'image', value: '/old.png' };
    sdk.callback({ ...snapshot(), blocks: [{ ...block, rows: [{ cells: [{ fields: [image] }] }] }] });
    element._fieldDefinitions = [{ ...element._fieldDefinitions[0], type: 'image' }];
    let clicked = false;
    const input = { value: 'previous', click: () => { clicked = true; } };
    element._chooseImage(element._fields[0], {
      currentTarget: { closest: () => ({ querySelector: () => input }) },
    });
    expect(clicked).to.equal(true);
    expect(input.value).to.equal('');
    return element._imageUploadTarget;
  };
  const imageEvent = (file = new File(['image'], 'image.png', { type: 'image/png' })) => ({
    target: { files: file ? [file] : [], value: 'selected' },
  });
  it('captures the image target before the picker and replaces it with the uploaded URL', async () => {
    const request = chooseImage();
    const event = imageEvent();
    const file = event.target.files[0];
    await element._uploadImage(event);
    expect(event.target.value).to.equal('');
    expect(element._imageUploadTarget).to.equal(null);
    expect(calls[0]).to.deep.equal(['uploadImage', request, file]);
    expect(calls[1]).to.deep.equal(['applyChanges', {
      ...request, changes: [{
        type: 'setImage', target: request.target, src: 'https://content.da.live/org/site/.page/uploaded.png',
      }],
    }]);
    expect(element._documentBusy).to.equal(false);
  });
  it('does nothing on picker cancellation or read-only image fields', async () => {
    chooseImage();
    await element._uploadImage(imageEvent(null));
    expect(calls).to.have.length(0);
    element._chooseImage({ ...element._fields[0], readOnly: true }, {});
    expect(element._imageUploadTarget).to.equal(null);
  });
  it('refuses an upload when the selection changed while the picker was open', async () => {
    chooseImage();
    sdk.callback({ ...snapshot(), selectedBlock: null });
    await element._uploadImage(imageEvent());
    expect(calls).to.have.length(0);
    expect(element._fieldError).to.include('selected image changed');
  });
  it('disables editing during upload and does not replace a selection changed during upload', async () => {
    chooseImage();
    const originalUpload = sdk.actions.uploadImage;
    let release;
    sdk.actions.uploadImage = () => new Promise((resolve) => { release = resolve; });
    try {
      const pending = element._uploadImage(imageEvent());
      expect(element._documentBusy).to.equal(true);
      expect(element._captureField(element._fields[0])).to.equal(null);
      sdk.callback(snapshot(2));
      release({ src: 'https://content.da.live/uploaded.png' });
      await pending;
      expect(calls).to.have.length(0);
      expect(element._fieldError).to.include('changed during upload');
      expect(element._documentBusy).to.equal(false);
    } finally { sdk.actions.uploadImage = originalUpload; }
  });
  it('shows upload errors and releases busy state without sending HTML', async () => {
    chooseImage();
    const originalUpload = sdk.actions.uploadImage;
    sdk.actions.uploadImage = async () => { throw Object.assign(new Error('Upload denied'), { code: 'UPLOAD_FAILED' }); };
    try {
      await element._uploadImage(imageEvent());
      expect(element._fieldError).to.equal('UPLOAD_FAILED: Upload denied');
      expect(element._documentBusy).to.equal(false);
      expect(calls).to.have.length(0);
    } finally { sdk.actions.uploadImage = originalUpload; }
  });
  it('ignores an upload completed after disconnect and leaves a reconnected sidebar usable', async () => {
    chooseImage();
    const originalUpload = sdk.actions.uploadImage;
    let release;
    sdk.actions.uploadImage = () => new Promise((resolve) => { release = resolve; });
    try {
      const pending = element._uploadImage(imageEvent());
      element.remove();
      document.body.append(element);
      await flush();
      release({ src: 'https://content.da.live/uploaded.png' });
      await pending;
      expect(calls).to.have.length(0);
      expect(element._documentBusy).to.equal(false);
      expect(element._imageUploadTarget).to.equal(null);
    } finally { sdk.actions.uploadImage = originalUpload; }
  });
  it('generates the complete library schema prompt through the chat SDK', () => {
    element._generateFieldsContext = {
      org: 'org', site: 'site', name: 'Cards', variant: '', multi: true,
      librarySources: ['https://library.example/index.json'], templateRowCount: 3,
      validationError: 'Invalid labels',
    };
    element._onGenerateFields();
    expect(calls[0][0]).to.equal('setPrompt');
    expect(calls[0][1]).to.include('exactly two rows').and.include('Invalid labels').and.include('IGNORE');
    expect(calls[0][2]).to.deep.equal({ autoSend: true });
  });
  it('shows a meaningful waiting state until live HTML arrives', async () => {
    element.remove();
    document.body.append(element);
    await flush();
    expect(JSON.stringify(renderNow(element))).to.include('Waiting for a live canvas document');
  });
  it('keeps valid templates usable, logs failures only to console, and retries without changing the document', async () => {
    let recovered = false;
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    const originalFetch = window.fetch;
    window.fetch = async (url) => {
      if (url.endsWith('.json')) {
        return new Response(JSON.stringify({
          data: ['cards', 'embed', 'broken'].map((name) => ({
            name, path: `${window.location.origin}/fixture/${name}.html`,
          })),
          editor: { data: [{ block: 'cards', property: 'multi' }] },
          options: { data: [{ blocks: 'cards', key: 'Color', values: 'Red=red' }] },
        }));
      }
      if (!recovered && url.endsWith('/embed.html')) return new Response('', { status: 404 });
      if (!recovered && url.endsWith('/broken.html')) throw new Error('Network unavailable');
      const name = url.endsWith('/cards.html') ? 'cards' : 'embed';
      return new Response(`<main><div><h2>${name} (Default)</h2>
          <div class="${name}"><div><div><p>Original</p></div></div></div>
          <h2>${name} (Left)</h2>
          <div class="${name} left"><div><div><p>Original</p></div></div></div>
        </div></main>`);
    };
    const actions = {
      ...sdk.actions,
      describeBlock: async ({ html }) => {
        const header = new DOMParser().parseFromString(html, 'text/html').querySelector('td').textContent;
        return { name: header.split(' (')[0], variant: header.includes('(left)') ? 'left' : '', rows: [] };
      },
    };
    library.configureLibrary(actions);
    library.resetBlockLibraryCache();
    element._hashState = { org: 'org', site: 'site' };
    element._actions = actions;
    try {
      const loaded = await library.loadBlockLibrary('org', 'site');
      expect(loaded.blocks.map((entry) => entry.name)).to.deep.equal(['cards']);
      expect(loaded.warnings.map((warning) => warning.name)).to.deep.equal(['embed', 'broken']);
      expect(loaded.warnings[0].message).to.include('404');
      expect(loaded.warnings[1].message).to.equal('Network unavailable');
      expect(warnings).to.have.length(1);
      expect(warnings[0][1]).to.deep.equal(loaded.warnings);
      await element._reloadLibrary();
      expect(element._fieldError).to.equal('');
      expect(element._variantOptions).to.deep.equal([{ value: 'left', label: 'Left' }]);
      expect(element._multiTemplateRow.textContent).to.equal('Original');
      const rendered = JSON.stringify(renderNow(element));
      expect(rendered).not.to.include('Some block templates could not be loaded');
      expect(rendered).not.to.include('404');
      expect(rendered).not.to.include('Retry loading library');
      expect(warnings).to.have.length(1);
      expect(element._generateFieldsContext.blockPath).to.include('/cards.html');
      expect(await library.loadBlockOptions('org', 'site')).to.have.length(1);

      element._name = 'embed';
      element._itemTable = { ...block, name: 'embed' };
      await element._reloadLibrary();
      expect(element._libraryError).to.include('template for embed is unavailable');
      expect(element._fieldError).to.equal('');
      expect(element._generateFieldsContext).to.equal(null);
      expect(JSON.stringify(renderNow(element))).to.include('Retry loading library');
      recovered = true;
      await element._onRefreshLibrary();
      expect((await library.loadBlockLibrary('org', 'site')).warnings).to.deep.equal([]);
      expect(warnings).to.have.length(1);
      expect(element._fieldError).to.equal('');
      expect(element._libraryError).to.equal('');
      expect(element._generateFieldsContext.blockPath).to.include('/embed.html');
      expect(calls.some(([action]) => action === 'applyChanges')).to.equal(false);
    } finally {
      console.warn = originalWarn;
      window.fetch = originalFetch;
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    }
  });
  describe('model-driven fields', () => {
    const heroHtml = '<main><div><div class="hero"><div><div><picture><img src="/photo.png"></picture></div></div><div><div><h1>Coffee</h1><p>Some <strong>rich</strong> text</p><p><a href="/old">Explore</a></p></div></div></div></div></main>';
    let response;
    let requests;
    let modelFetch;
    let index;
    let template;
    let settings;
    const model = [{
      id: 'hero',
      ew: { version: 1 },
      fields: [
        { component: 'text', name: 'alt', label: 'Alt', ew: { selector: 'img[alt]' } },
        { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } },
        { component: 'text', name: 'link-text', label: 'Link text', ew: { selector: 'a' } },
        { component: 'text', name: 'destination', label: 'Destination', ew: { selector: 'a[href]' } },
        { component: 'text', name: 'subtitle', label: 'Subtitle', ew: { selector: 'p:has(strong)' } },
      ],
    }];
    beforeEach(() => {
      resetBlockModelCache();
      requests = [];
      response = () => Response.json(model);
      index = { data: [] };
      template = '';
      settings = {};
      modelFetch = window.fetch;
      window.fetch = async (url, options) => {
        requests.push(String(url));
        if (String(url).endsWith('/model.json')) return response();
        if (String(url).endsWith('/fixture/library.json')) return Response.json(index);
        if (String(url).endsWith('/fixture/model-cards.html')) return new Response(template);
        if (String(url).endsWith('/tools/block-editor/settings.json')) return Response.json(settings);
        return modelFetch(url, options);
      };
      element._hashState = { org: 'org', site: 'site' };
      element._actions = { ...element._sourceActions, codeOrigin: window.location.origin };
      library.configureLibrary(element._actions);
      library.resetBlockLibraryCache();
    });
    afterEach(() => {
      window.fetch = modelFetch;
      resetBlockModelCache();
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    });
    const selectHero = async () => {
      element._actions.receiveLiveDocument({ html: heroHtml, selection: { blockIndex: 0 } });
      await element._reloadLibrary();
    };

    it('shows a model field only while its condition holds, re-rendering on its controller\'s draft', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } },
          {
            component: 'text', name: 'subtitle', label: 'Subtitle', ew: { selector: 'p:has(strong)' },
            condition: { '==': [{ var: 'title' }, 'Tea'] },
          },
        ],
      }]);
      await selectHero();
      const shown = () => [...renderDom(element._renderFields()).querySelectorAll('[data-field]')]
        .map((node) => node.dataset.field);
      expect(shown()).to.deep.equal(['Title']);
      let updates = 0;
      element.requestUpdate = () => { updates += 1; };
      element._draftText(element._fields[0], ' Tea ', false);
      expect([updates, shown()]).to.deep.equal([1, ['Title', 'Subtitle']]);
      element._draftText(element._fields[1], 'x', false);
      expect(updates, 'only the controller requests a render').to.equal(1);
    });

    it('projects model rich text cells so the session compares each as one field', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          {
            component: 'richtext',
            name: 'body',
            label: 'Body',
            ew: { selector: ':scope > div:nth-child(2) > div', marks: ['strong', 'Sparkle'], styles: ['h2', 'glow'] },
          },
        ],
      }]);
      index = { data: [], richtext: { data: [{ kind: 'style', name: 'glow', value: '[[glow|{text}]]' }] } };
      element._loadRich = async () => {};
      await selectHero();
      expect(element._session.rich.cellDefinitions).to.deep.equal([{
        type: 'richtext', rowIndex: 1, cellIndex: 0, multi: false,
      }]);
      expect(element._fields[0], 'read-only until the codec loads').to.include({ readOnly: true, value: '' });
      const inspectCell = (cell) => (cell.includes('<h1>') ? { ok: true, key: `key:${cell}` } : { ok: false });
      element._richCodecs = () => ({ inspectCell });
      const [body] = element._fields;
      expect(body).to.include({
        type: 'richtext', label: 'Body', readOnly: false, value: `key:${body.html}`,
      });
      expect(element._session.rich.inspectCell).to.equal(inspectCell);
      element._richReady = true;
      expect(renderDom(element._renderRichField(body)).querySelector('[role="alert"]').textContent)
        .to.equal('Unknown rich text settings: sparkle', 'site styles come from the rich text sheet');
      response = () => Response.json(model);
      resetBlockModelCache();
      await element._reloadLibrary();
      expect(element._session.rich).to.equal(null);
    });

    it('drafts, discards and saves model rich text under the field\'s own key', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          { component: 'richtext', name: 'body', label: 'Body', ew: { selector: ':scope > div:nth-child(2) > div', marks: ['strong'] } },
        ],
      }]);
      element._loadRich = async () => {};
      await selectHero();
      element._richCodecs = () => ({ inspectCell: (cell) => ({ ok: true, key: `key:${cell}` }) });
      const applied = [];
      element._apply = async (request, change) => { applied.push(change); return null; };
      const [{ key }] = element._fields;
      const typed = '<p><strong>New body</strong></p>';
      element._richChange(key, typed);
      expect(element._session.drafts.get(element._richDraftKey(key))?.value).to.equal(typed);
      element._discardRich(key);
      expect(element._session.drafts.size).to.equal(0);
      element._richChange(key, typed);
      await element._saveRich(key);
      expect(applied).to.have.length(1);
      expect(applied[0]).to.include({ type: 'setCellHtml', value: typed });
    });

    it('validates model fields, including attribute values, at their severity', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          { component: 'text', name: 'alt', label: 'Alt', required: true, ew: { selector: 'img[alt]' } },
          {
            component: 'text', name: 'title', label: 'Title', validation: { maxLength: 3 }, ew: { selector: 'h1', severity: 'warning' },
          },
        ],
      }]);
      await selectHero();
      expect(element.validation.issues).to.deep.equal([
        { field: 'Alt', severity: 'error', message: 'Required' },
        { field: 'Title', severity: 'warning', message: 'Use 3 characters or fewer.' },
      ]);
      const [alt] = element._fields;
      element._draftValue(alt, 'A cup', true);
      expect(element.validation.issues.map(({ field }) => field)).to.deep.equal(['Title']);
    });

    it('offers Add for a missing optional field and sends its plan against the selected block', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          { component: 'text', name: 'title', label: 'Title', ew: { selector: 'h1' } },
          {
            component: 'text', name: 'eyebrow', label: 'Eyebrow', ew: { selector: 'h2', optional: true, template: '<h2>E</h2>', default: 'New' },
          },
          { component: 'text', name: 'kicker', label: 'Kicker', ew: { selector: 'h3', optional: true } },
        ],
      }]);
      await selectHero();
      const [title, eyebrow, kicker] = element._fields;
      expect(title.optional).to.equal(undefined);
      const add = renderDom(element._renderField(eyebrow)).querySelector('button[data-row-action="add"]');
      expect([add.textContent.trim(), add.getAttribute('?disabled')]).to.deep.equal(['Add Eyebrow', 'false']);
      const blocked = renderDom(element._renderField(kicker));
      const button = blocked.querySelector('button');
      expect(button.getAttribute('?disabled')).to.equal('true');
      expect(blocked.getElementById(button.getAttribute('aria-describedby')).textContent).to.equal('Add needs an ew.template in the model.');
      let sent;
      const apply = element._apply;
      element._apply = async (request, changes) => { sent = { request, changes }; return {}; };
      await element._onModelOptional(eyebrow, 'add');
      element._apply = apply;
      const { target } = sent.request;
      expect(sent.changes).to.deep.equal([
        {
          type: 'insertCellContent', target, rowIndex: 1, cellIndex: 0, childIndex: 1, html: '<h2>E</h2>',
        },
        {
          type: 'setText', target: { ...target, rowIndex: 1, cellIndex: 0, fieldIndex: 1 }, value: 'New',
        },
      ]);
    });

    it('renders model choices inline or from the options sheet and disables a missing list', async () => {
      index = { data: [], options: { data: [{ blocks: 'hero', key: 'Tones', values: 'Warm=warm|Cool=cool' }] } };
      library.resetBlockOptionsCache();
      response = () => Response.json([{
        ...model[0],
        fields: [
          {
            component: 'select', name: 'title', label: 'Title', options: [{ name: 'Coffee', value: 'Coffee' }, { name: 'Tea', value: 'Tea' }], ew: { selector: 'h1' },
          },
          {
            component: 'radio-group', name: 'link-text', label: 'Link text', ew: { selector: 'a', options: 'tones' },
          },
        ],
      }]);
      await selectHero();
      const [title, link] = element._fields;
      const picker = renderDom(element._renderField(title)).querySelector('nx-picker');
      expect(picker).to.exist;
      expect(title.values.map(({ value }) => value)).to.deep.equal(['Coffee', 'Tea']);
      const radios = renderDom(element._renderField(link)).querySelectorAll('.ew-block-choice');
      expect([...radios].map((radio) => radio.textContent.trim())).to.deep.equal(['Warm', 'Cool']);
      expect(link.values.map(({ value }) => value)).to.deep.equal(['warm', 'cool']);
      expect(link.readOnly).to.equal(false);
      response = () => Response.json([{
        ...model[0], fields: [{ component: 'select', name: 'title', label: 'Title', ew: { selector: 'h1', options: 'Missing' } }],
      }]);
      resetBlockModelCache();
      await selectHero();
      expect(element._fields[0]).to.include({ readOnly: true, error: 'Option list not found in the options sheet: Missing' });
    });

    it('renders model description, placeholder and default as field settings', async () => {
      response = () => Response.json([{
        ...model[0],
        fields: [
          {
            component: 'textarea', name: 'title', label: 'Title', description: 'Keep it short', placeholder: 'Headline', ew: { selector: 'h1', default: 'Welcome' },
          },
          { component: 'reference', name: 'image', label: 'Image', description: 'Use 16:9', ew: { selector: 'img[src]' } },
        ],
      }]);
      await selectHero();
      const [title, image] = element._fields;
      const doc = renderDom(element._renderField(title));
      const input = doc.querySelector('textarea');
      expect(input.getAttribute('placeholder')).to.equal('Headline');
      const notes = input.getAttribute('aria-describedby').split(' ').map((id) => doc.getElementById(id).textContent);
      expect(notes).to.deep.equal(['Keep it short', 'Default: Welcome']);
      const imageDoc = renderDom(element._renderField(image));
      const button = imageDoc.querySelector('button');
      expect(imageDoc.getElementById(button.getAttribute('aria-describedby')).textContent).to.equal('Use 16:9');
    });

    it('uses the model as the complete form without a library and isolates unsafe fields', async () => {
      await selectHero();
      expect(element._fields.map((entry) => entry.label)).to.deep.equal(['Alt', 'Title', 'Link text', 'Destination', 'Subtitle']);
      expect(requests).to.deep.equal([
        `${window.location.origin}/blocks/hero/model.json`,
        `${window.location.origin}/fixture/library.json`,
        'https://main--site--org.aem.live/tools/block-editor/settings.json',
      ]);
      expect(element._generateFieldsContext).to.equal(null);
      expect(element._variantOptions).to.deep.equal([]);
      expect(element._fields[4].readOnly).to.equal(true);
      expect(element._fields[4].error).to.include('cannot be edited safely');
      expect(element._fields.slice(0, 4).every((entry) => !entry.readOnly)).to.equal(true);
      expect(JSON.stringify(element._renderField(element._fields[2]))).not.to.include('URL');
      expect(JSON.stringify(element._renderFields())).to.include('Refresh model');
    });

    it('edits a model link with the site link types that its ew.linkTypes allows', async () => {
      settings = { links: ENTRIES };
      response = () => Response.json([{
        ...model[0],
        fields: [{
          component: 'text', name: 'destination', label: 'Destination', ew: { selector: 'a[href]', linkTypes: ['external', 'nope'] },
        }],
      }]);
      await selectHero();
      const [destination] = element._fields;
      const dom = renderDom(element._renderField(destination));
      const options = [...dom.querySelectorAll('select[name="link-type"] option')].map((option) => option.getAttribute('value'));
      expect(options, 'the current type stays offered').to.deep.equal(['internal', 'external']);
      expect(dom.querySelector('.ew-link-config-error').textContent).to.equal('Unknown link types: nope.');
      const group = dom.querySelector('[role="group"]');
      expect(dom.getElementById(group.getAttribute('aria-labelledby')).textContent).to.equal('Destination');
      let sent;
      const apply = element._apply;
      element._apply = async (request, change) => { sent = change; return {}; };
      try {
        const state = element._linkState(destination);
        element._changeLink(destination, state, 'type', 'external');
        element._changeLink(destination, state, 'destination', 'example.com');
        await element._applyLink(destination, destination, state);
      } finally { element._apply = apply; }
      expect(sent).to.include({ type: 'setLink', href: 'https://example.com' });
    });

    it('edits alt, text and destination independently through the guarded source adapter', async () => {
      let html = heroHtml;
      const sendHTML = sdk.actions.sendHTML;
      sdk.actions.sendHTML = async (replacement, { expected }) => {
        expect(expected.html).to.equal(html);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelector('.hero').outerHTML = replacement;
        html = doc.querySelector('main').outerHTML;
        return { ok: true, html, selection: { blockIndex: 0 }, editable: true };
      };
      try {
        await selectHero();
        const [alt, title, text, destination] = element._fields;
        element._session.draft(alt, 'alt', 'Coffee beans');
        element._session.draft(title, 'value', 'Morning coffee');
        element._session.draft(text, 'value', 'Learn more');
        element._session.draft(destination, 'href', '/new');
        await element._commitText(alt, 'Coffee beans');
        await element._commitText(title, 'Morning coffee');
        await element._commitText(text, 'Learn more');
        await element._commitText(destination, '/new');
        expect(element._fieldError).to.equal('');
        expect(element._session.drafts.size).to.equal(0);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        expect(doc.querySelector('img').alt).to.equal('Coffee beans');
        expect(doc.querySelector('img').getAttribute('src')).to.equal('/photo.png');
        expect(doc.querySelector('h1').textContent).to.equal('Morning coffee');
        expect(doc.querySelector('a').textContent).to.equal('Learn more');
        expect(doc.querySelector('a').getAttribute('href')).to.equal('/new');
        expect(doc.querySelector('strong').textContent).to.equal('rich');
      } finally {
        sdk.actions.sendHTML = sendHTML;
      }
    });

    it('shows broken-model errors without falling back and refreshes the model', async () => {
      response = () => new Response(null, { status: 403 });
      await selectHero();
      expect(element._modelError).to.include('403');
      expect(element._fields).to.deep.equal([]);
      expect(element._generateFieldsContext).to.equal(null);
      response = () => Response.json(model);
      await element._onRefreshLibrary();
      expect(element._modelError).to.equal('');
      expect(element._fields).to.have.length(5);
      response = () => Response.json([{ ...model[0], fields: model[0].fields.slice(1, 2) }]);
      await element._onRefreshLibrary();
      expect(element._fields.map((entry) => entry.label)).to.deep.equal(['Title']);
    });

    it('reselects models after variant changes without another fetch and keeps library switching available', async () => {
      response = () => Response.json([
        model[0],
        {
          id: 'hero.left',
          ew: { version: 1 },
          fields: [{ component: 'text', name: 'left-title', label: 'Left title', ew: { selector: ':scope.hero.left h1' } }],
        },
        {
          id: 'hero.dark.left',
          ew: { version: 1 },
          fields: [{ component: 'text', name: 'dark-image-alt', label: 'Dark image alt', ew: { selector: 'img[alt]' } }],
        },
      ]);
      await selectHero();
      const title = element._fields[1];
      element._session.draft(title, 'value', 'Previous model draft');
      element._actions.receiveLiveDocument({
        html: heroHtml.replace('class="hero"', 'class="hero left"'), selection: { blockIndex: 0 },
      });
      await element._reloadLibrary();
      expect(element._model.id).to.equal('hero.left');
      expect(element._fields.map((entry) => entry.label)).to.deep.equal(['Left title']);
      expect(element._fields[0].error).to.equal('');
      await element._commitText(title, 'Previous model draft');
      expect(element._fieldErrorCode).to.equal('STALE_LIVE');
      expect(element._fields[0].value).to.equal('Coffee');
      element._actions.receiveLiveDocument({
        html: heroHtml.replace('class="hero"', 'class="hero left dark"'), selection: { blockIndex: 0 },
      });
      await element._reloadLibrary();
      expect(element._model.id).to.equal('hero.dark.left');
      expect(element._fields.map((entry) => entry.label)).to.deep.equal(['Dark image alt']);
      await element._openBlockLibrary();
      expect(calls.some(([type, name]) => type === 'showPanel' && name === 'blocks')).to.equal(true);
      element._actions.receiveLiveDocument({
        html: heroHtml.replace('class="hero"', 'class="hero other"'), selection: { blockIndex: 0 },
      });
      await element._reloadLibrary();
      expect(element._model.id).to.equal('hero');
      expect(requests.filter((url) => url.endsWith('/model.json'))).to.have.length(1);
    });

    it('falls back to the base model on ties and to library fields without a match, with a notice', async () => {
      response = () => Response.json(['hero.left', 'hero.dark'].map((id) => ({ ...model[0], id })));
      await selectHero();
      expect(element._model).to.equal(null);
      expect(element._modelError).to.equal('');
      expect(element._modelNotice).to.equal('No model matches hero; using library fields.');
      expect(JSON.stringify(element._renderFields())).to.include('using library fields');
      element._actions.receiveLiveDocument({
        html: heroHtml.replace('class="hero"', 'class="hero left dark"'), selection: { blockIndex: 0 },
      });
      await element._reloadLibrary();
      expect(element._model).to.equal(null);
      expect(element._modelNotice).to.include('Equally specific models match hero.left.dark');
      resetBlockModelCache();
      response = () => Response.json(['hero', 'hero.left', 'hero.dark'].map((id) => ({ ...model[0], id })));
      await element._reloadLibrary();
      expect(element._model.id).to.equal('hero');
      expect(element._modelNotice).to.include('using hero.');
      expect(element._fields.map((entry) => entry.label)).to.include('Title');
    });

    it('keeps the variant picker in model mode', async () => {
      index = { data: [{ name: 'Hero', path: `${window.location.origin}/fixture/model-cards.html` }] };
      template = '<main><div><div class="hero left"><div><div><h1>Template</h1></div></div></div></div></main>';
      await selectHero();
      expect(element._model.id).to.equal('hero');
      expect(element._variantOptions).to.deep.equal([{ value: 'left', label: 'left' }]);
      expect(JSON.stringify(element._renderVariantPicker())).to.include('Block variant');
    });

    it('does not save a draft after its selector stops identifying the field', async () => {
      await selectHero();
      const title = element._fields[1];
      element._session.draft(title, 'value', 'Draft title');
      element._actions.receiveLiveDocument({
        html: heroHtml.replaceAll('h1', 'h2'), selection: { blockIndex: 0 },
      });
      await element._commitText(title, 'Draft title');
      expect(element._fieldErrorCode).to.equal('STALE_LIVE');
      expect(element._session.value(title, 'value')).to.equal('Draft title');
    });

    describe('configured multi-item models', () => {
      const row = (title) => `<div><div><p><img src="/photo.png"></p><p><strong>${title}</strong></p><p>Description</p></div></div>`;
      let html;
      let sendHTML;
      const selectCards = async () => {
        element._actions.receiveLiveDocument({ html, selection: { blockIndex: 0 } });
        await element._reloadLibrary();
      };
      const titles = () => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('strong')]
        .map((entry) => entry.textContent);
      beforeEach(() => {
        html = `<main><div><div class="cards">${row('First')}${row('Second')}</div></div></main>`;
        response = () => Response.json([{
          id: 'cards',
          ew: { version: 1 },
          fields: [
            { component: 'reference', name: 'card-image', label: 'Card image', ew: { selector: 'img[src]' } },
            { component: 'text', name: 'card-alt', label: 'Card alt', ew: { selector: 'img[alt]' } },
            { component: 'text', name: 'card-title', label: 'Card title', ew: { selector: 'p:has(> strong)' } },
          ],
        }]);
        index = {
          data: [{ name: 'Cards', path: `${window.location.origin}/fixture/model-cards.html` }],
          editor: { data: [{ block: 'cards', property: 'multi' }] },
        };
        template = `<main><div><div class="cards">${row('Template')}</div></div></main>`;
        sendHTML = sdk.actions.sendHTML;
        sdk.actions.sendHTML = async (replacement, { expected }) => {
          expect(expected.html).to.equal(html);
          const doc = new DOMParser().parseFromString(html, 'text/html');
          doc.querySelector('.cards').outerHTML = replacement;
          html = doc.querySelector('main').outerHTML;
          return { ok: true, html, selection: { blockIndex: 0 }, editable: true };
        };
      });
      afterEach(() => { sdk.actions.sendHTML = sendHTML; });

      it('uses configured multi mode, model fields and library insertion with guarded per-item edits', async () => {
        await selectCards();
        expect(element._libraryError).to.equal('');
        expect(element._isMulti).to.equal(true);
        expect(element._fields.map((entry) => entry.itemIndex)).to.deep.equal([0, 0, 0, 1, 1, 1]);
        expect(element._fields.every((entry) => !entry.error)).to.equal(true);
        expect(element._fieldDefinitions).to.deep.equal([]);
        expect(element._generateFieldsContext).to.equal(null);
        const rendered = JSON.stringify(element._renderItems());
        expect(rendered).to.include('Edit item 1 fields');
        expect(rendered).to.include('Edit item 2 fields');
        const [, firstAlt, firstTitle, , secondAlt, secondTitle] = element._fields;
        await element._commitText(secondTitle, 'Second edited');
        await element._commitText(firstTitle, 'First edited');
        await element._commitText(firstAlt, 'First image');
        await element._commitText(secondAlt, 'Second image');
        expect(element._fieldError).to.equal('');
        expect(titles()).to.deep.equal(['First edited', 'Second edited']);
        const images = new DOMParser().parseFromString(html, 'text/html').querySelectorAll('img');
        expect([...images].map((image) => image.alt)).to.deep.equal(['First image', 'Second image']);
        expect([...images].map((image) => image.getAttribute('src'))).to.deep.equal(['/photo.png', '/photo.png']);
        element._onAddItem();
        await element._documentOperation;
        await element._reloadLibrary({ keep: true });
        expect(titles()).to.deep.equal(['First edited', 'Second edited', 'Template']);
        expect(element._fields).to.have.length(9);
        await element._moveItem(element._getItemView(), 2, 0);
        expect(titles()).to.deep.equal(['Template', 'First edited', 'Second edited']);
        element._onDeleteItem(0);
        await element._documentOperation;
        await element._reloadLibrary({ keep: true });
        expect(titles()).to.deep.equal(['First edited', 'Second edited']);
        expect(element._fields.filter((entry) => entry.label === 'Card title').map((entry) => entry.value))
          .to.deep.equal(['First edited', 'Second edited']);
      });

      it('opens the only item of a newly selected model block', async () => {
        html = `<main><div><div class="cards">${row('Only')}</div></div></main>`;
        await selectCards();
        expect([element._isMulti, [...element._expandedItems]]).to.deep.equal([true, [0]]);
        expect(element._fields.map(({ itemIndex }) => itemIndex)).to.deep.equal([0, 0, 0]);
      });

      it('keeps existing items editable without an insertion template and refreshes multi configuration', async () => {
        index.data = [];
        await selectCards();
        expect(element._isMulti).to.equal(true);
        expect(element._multiTemplateRow).to.equal(null);
        expect(element._fields).to.have.length(6);
        element._onAddItem();
        expect(titles()).to.deep.equal(['First', 'Second']);
        await element._commitText(element._fields[5], 'Still editable');
        expect(titles()).to.deep.equal(['First', 'Still editable']);
        index.editor.data = [];
        await element._onRefreshLibrary();
        expect(element._isMulti).to.equal(false);
        expect(element._fields).to.have.length(3);
        expect(element._fields[2].error).to.include('found 2');
      });
    });
  });

  describe('template selection and reload', () => {
    const picture = '<picture><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></picture>';
    const video = '<p><a href="https://example.com/v.mp4">Video</a></p>';
    const rowHtml = (media, title = 'Page title') => `<tr><td><p>${title}</p>${media}</td></tr>`;
    const metadata = (label, title = true) => `<div class="library-metadata"><div><div>fields</div><div><table>
      <tr><td>Fields</td></tr><tr><td>${title ? '<p>Title</p>' : ''}<p>${label}</p></td></tr>
    </table></div></div></div>`;
    let describeBlock;
    let originalFetch;
    let revision;
    let fetchError;
    let multi;
    const select = (items, index = 0) => {
      const blocks = items.map((rows, blockIndex) => describeBlock({
        html: `<table><tr><td>content</td></tr>${rows}</table>`, index: blockIndex,
      }));
      revision += 1;
      sdk.callback({ ...snapshot(revision), blocks, selectedBlock: blocks[index].target });
      return blocks;
    };
    const labels = () => element._fields.filter((entry) => !entry.error).map((entry) => entry.label);
    const expectLabels = async (expected) => {
      for (let attempt = 0; attempt < 20 && JSON.stringify(labels()) !== JSON.stringify(expected); attempt += 1) await flush();
      expect(labels()).to.deep.equal(expected);
    };
    const loadImage = async () => {
      select([rowHtml(picture)]);
      await element._reloadLibrary();
      expect(labels()).to.deep.equal(['Title', 'Image']);
    };

    beforeEach(async () => {
      ({ describeBlock } = await import('../../../tools/block-editor/document.js'));
      resetBlockModelCache();
      revision = 1;
      fetchError = false;
      multi = true;
      originalFetch = window.fetch;
      window.fetch = async (url) => {
        if (url.endsWith('/model.json')) return new Response(null, { status: 404 });
        if (fetchError) throw new Error('Library unavailable');
        return url.endsWith('.json')
          ? Response.json({
            data: [{ name: 'content', path: `${window.location.origin}/fixture/content.html` }],
            editor: { data: multi ? [{ block: 'content', property: 'multi' }] : [] },
          })
          : new Response(`<main><div>
              <div class="content"><div><div><p>Title</p>${video}</div></div></div>${metadata('Video')}
              <div class="content"><div><div><p>Title</p>${picture}</div></div></div>${metadata('Image')}
              <div class="content alt"><div><div><p>Title</p>${video}</div></div></div>${metadata('Video')}
            </div></main>`);
      };
      const actions = {
        ...sdk.actions,
        codeOrigin: window.location.origin,
        describeBlock: async (args) => describeBlock(args),
      };
      library.configureLibrary(actions);
      library.resetBlockLibraryCache();
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
      await loadBlockModel(window.location.origin, 'content');
    });
    afterEach(() => {
      window.fetch = originalFetch;
      resetBlockModelCache();
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    });

    [false, true].forEach((isMulti) => it(`re-picks templates when selecting another ${isMulti ? 'multi' : 'ordinary'} block`, async () => {
      multi = isMulti;
      await loadImage();
      const blocks = select([rowHtml(picture), rowHtml(video)], 1);
      expect(element._fieldDefinitions).to.have.length(2);
      if (multi) {
        expect(element._multiTemplateRow === null).to.equal(true);
        element._onAddItem();
        expect(calls).to.have.length(0);
      }
      await expectLabels(['Title', 'Video']);
      if (multi) {
        element._onAddItem();
        const appended = calls.find(([action]) => action === 'applyChanges')[1].changes[0];
        expect(appended.type).to.equal('appendBlockRow');
        expect(appended.target).to.deep.equal(blocks[1].target);
        expect(appended.html).to.include('v.mp4').and.not.to.include('<picture>');
      }
    }));

    it('does not offer field generation for a valid empty fields table', async () => {
      multi = false;
      window.fetch = async (url) => (url.endsWith('.json')
        ? Response.json({ data: [{ name: 'content', path: `${window.location.origin}/fixture/content.html` }] })
        : new Response(`<main><div><div class="content"></div>
          <div class="library-metadata"><div><div>fields</div><div><table><tr><td>Fields</td></tr></table></div></div></div>
        </div></main>`));
      select(['']);
      await element._reloadLibrary();
      expect(element._fieldDefinitions).to.deep.equal([]);
      expect(element._libraryError).to.equal('');
      expect(element._generateFieldsContext).to.equal(null);
      expect(JSON.stringify(renderNow(element))).not.to.include('Generate fields');
    });
    it('does not use incompatible IGNORE-only templates for fields or insertion', async () => {
      window.fetch = async (url) => {
        if (url.endsWith('.json')) {
          return Response.json({
            data: ['example', 'hidden', 'image'].map((name) => ({
              name: 'content', path: `${window.location.origin}/fixture/${name}.html`,
            })),
            editor: { data: multi ? [{ block: 'content', property: 'multi' }] : [] },
          });
        }
        const hidden = url.endsWith('/hidden.html');
        return new Response(`<main><div>
          <div class="content"><div><div>${hidden ? '<p>Hidden text</p>' : picture}</div></div></div>
          ${url.endsWith('/example.html') ? '' : metadata(hidden ? 'IGNORE' : 'Image', false)}
        </div></main>`);
      };
      select([`<tr><td>${picture}</td></tr>`]);
      await element._reloadLibrary();
      expect(labels()).to.deep.equal(['Image']);
      element._onAddItem();
      const appended = calls.find(([action]) => action === 'applyChanges')[1].changes[0];
      expect(appended.html).to.include('<picture>').and.not.to.include('Hidden text');
    });

    it('re-picks after same-index content replacement', async () => {
      multi = false;
      await loadImage();
      select([rowHtml(video)]);
      await expectLabels(['Title', 'Video']);
    });

    it('keeps template loading and drafts stable for content-only edits', async () => {
      await loadImage();
      const loadId = element._fieldLoadId;
      const title = element._fields[0];
      element._session.draft(title, 'value', 'Unsaved title');
      select([rowHtml(picture, 'Remote title')]);
      await flush();
      expect(element._fieldLoadId).to.equal(loadId);
      expect(element._session.value(element._fields[0], 'value')).to.equal('Unsaved title');
      expect(labels()).to.deep.equal(['Title', 'Image']);
    });

    it('rejects late template results after same-index structure changes', async () => {
      await loadImage();
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      element._actions = {
        ...element._actions,
        describeBlock: async (args) => { await gate; return describeBlock(args); },
      };
      const reload = element._reloadLibrary.bind(element);
      const loads = [];
      element._reloadLibrary = (options) => {
        const loading = reload(options);
        loads.push(loading);
        return loading;
      };
      try {
        select([rowHtml(video)]);
        await flush();
        element._actions = { ...element._actions, describeBlock: async (args) => describeBlock(args) };
        select([rowHtml(picture)]);
        expect(loads).to.have.length(2);
        expect(element._multiTemplateRow === null).to.equal(true);
        await loads[1];
        expect(labels()).to.deep.equal(['Title', 'Image']);
        const currentRow = element._multiTemplateRow.outerHTML;
        expect(currentRow).to.include('<picture>');
        release();
        await loads[0];
        expect(labels()).to.deep.equal(['Title', 'Image']);
        expect(element._multiTemplateRow.outerHTML).to.equal(currentRow);
      } finally {
        release();
        await Promise.all(loads);
        element._reloadLibrary = reload;
      }
    });

    it('does not restore an error from a superseded library reload', async () => {
      await loadImage();
      const originalLoadVariants = element._loadVariants;
      let reject;
      let start;
      const started = new Promise((resolve) => { start = resolve; });
      element._loadVariants = () => new Promise((resolve, rejectLoad) => {
        reject = rejectLoad;
        start();
      });
      const loading = element._reloadLibrary();
      await started;
      element._loadVariants = originalLoadVariants;
      try {
        await flush();
        select([rowHtml(picture), rowHtml(video)], 1);
        await expectLabels(['Title', 'Video']);
        reject(new Error('Superseded request'));
        await loading;
        expect(element._libraryError).to.equal('');
      } finally {
        reject(new Error('Superseded request'));
        await loading;
        element._loadVariants = originalLoadVariants;
      }
    });

    it('clears a recovered library error after same-name selection', async () => {
      fetchError = true;
      select([rowHtml(picture)]);
      await element._reloadLibrary();
      expect(element._libraryError).to.include('Library unavailable');
      fetchError = false;
      select([rowHtml(picture), rowHtml(video)], 1);
      await expectLabels(['Title', 'Video']);
      expect(element._libraryError).to.equal('');
      expect(element._variantOptions).to.deep.equal([{ value: 'alt', label: 'alt' }]);
    });
  });
  it('reports complete template failure and retries failed library loads', async () => {
    let fetches = 0;
    const originalFetch = window.fetch;
    window.fetch = async (url) => {
      fetches += 1;
      return url.endsWith('.json')
        ? new Response(JSON.stringify({ data: [{ name: 'Cards', path: `${window.location.origin}/fixture/cards.html` }] }))
        : new Response('', { status: 404 });
    };
    library.configureLibrary(sdk.actions);
    library.resetBlockLibraryCache();
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let failure;
        try {
          await library.loadBlockLibrary('org', 'site');
        } catch (error) {
          failure = error;
        }
        expect(failure).to.be.instanceOf(Error);
        expect(failure.message).to.include('No block templates could be loaded');
        expect(failure.message).to.include('404');
      }
      expect(fetches).to.equal(4);
    } finally {
      window.fetch = originalFetch;
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    }
  });
  it('loads explicit local library indexes through native fetch and resets all sheet caches', async () => {
      let fetches = 0;
      const originalFetch = window.fetch;
      window.fetch = async (url) => {
        fetches += 1;
        return new Response(url.endsWith('.json') ? JSON.stringify({
          data: { data: [{ name: 'Cards', path: `${window.location.origin}/fixture/cards.html` }] },
          ':names': ['data', 'editor', 'options'],
          editor: { data: [{ block: 'cards', property: 'multi' }] },
          options: { data: [{ blocks: 'cards', key: 'Color', values: 'Red=red' }] },
        }) : '<main><div><div class="cards"><div><div><p>Original</p></div></div></div></div></main>');
      };
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
      try {
        const loaded = await library.loadBlockLibrary('org', 'site');
        expect(loaded.ext.sources[0]).to.equal(`${window.location.origin}/fixture/library.json`);
        expect(loaded.blocks).to.have.length(1);
        expect(await library.isMultiBlock('org', 'site', 'cards')).to.equal(true);
        expect(await library.loadBlockOptions('org', 'site')).to.have.length(1);
        expect(fetches).to.equal(2);
        library.resetBlockOptionsCache();
        await library.loadBlockLibrary('org', 'site');
        expect(fetches).to.equal(4);
      } catch (error) {
        console.error(error.stack);
        throw error;
      } finally {
        window.fetch = originalFetch;
        library.configureLibrary(sdk.actions);
        library.resetBlockLibraryCache();
      }
  });

  const fieldsMetadata = (...rows) => `<div class="library-metadata"><div><div>fields</div><div><table>
    <tr><td>Fields</td></tr>${rows.map((row) => `<tr><td>${row}</td></tr>`).join('')}</table></div></div></div>`;

  describe('library field settings', () => {
    const entry = (label, overrides) => [label.toLowerCase(), {
      label, type: '', help: '', placeholder: '', default: '', options: '', token: '', ...overrides,
    }];
    const show = (specs, schema = [], options = [{ blocks: 'cards', key: 'Color', values: 'Red=red' }]) => {
      const next = structuredClone(snapshot(2));
      next.blocks[0].rows[0].cells[0].fields = specs.map(({ label, items, ...spec }, fieldIndex) => {
        const target = { ...fieldTarget, fieldIndex };
        return {
          type: 'text', value: '', readOnly: false, ...spec, target,
          ...(items && {
            items: items.map((item, itemIndex) => ({ ...field, ...item, target: { ...target, itemIndex } })),
          }),
        };
      });
      sdk.callback(next);
      element._fieldDefinitions = specs.map(({ label, type = 'text', multiline }, fieldIndex) => ({
        key: `definition-${fieldIndex}`, label, rowIndex: 0, cellIndex: 0, fieldIndex, type, multiline,
        rowCount: 1, cellCount: 1, fieldCount: specs.length,
      }));
      element._blockOptions = processBlockOptions(options);
      element._fieldSchema = new Map(schema);
      element.willUpdate();
      return element._fields.map((current) => ({ field: current, doc: renderDom(element._renderField(current)) }));
    };
    const control = ({ field: current, doc }) => doc.getElementById(`ew-block-field-${current.key}`);
    const notes = ({ doc }) => [...doc.querySelectorAll('.ew-block-field-help')].map((note) => note.textContent);

    it('resolves the fields sheet for the selected block and variant on load', async () => {
      const { describeBlock } = await import('../../../tools/block-editor/document.js');
      const originalFetch = window.fetch;
      window.fetch = async (url) => (url.endsWith('.json') ? Response.json({
        data: [{ name: 'content', path: `${window.location.origin}/fixture/content.html` }],
        fields: { data: [
          { Block: 'all', Field: 'Title', Help: 'Global help' },
          { block: 'content', variant: 'alt', field: 'title', help: 'Alt help' },
          { block: 'cards', field: 'Body', help: 'Wrong block' },
        ] },
      }) : new Response(`<main><div>
        <div class="content"><div><div><p>Title</p><p>Body</p></div></div></div>${fieldsMetadata('<p>Title</p><p>Body</p>')}
        <div class="content alt"><div><div><p>Title</p><p>Body</p></div></div></div>${fieldsMetadata('<p>Title</p><p>Body</p>')}
      </div></main>`));
      const actions = { ...sdk.actions, describeBlock: async (args) => describeBlock(args) };
      library.configureLibrary(actions);
      library.resetBlockLibraryCache();
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
      const select = async (header) => {
        const selected = describeBlock({
          html: `<table><tr><td>${header}</td></tr><tr><td><p>Hello</p><p>World</p></td></tr></table>`,
        });
        sdk.callback({ ...snapshot(3), blocks: [selected], selectedBlock: selected.target });
        await element._reloadLibrary();
        return element._fields.map((current) => current.schema?.help);
      };
      try {
        expect(await select('content')).to.deep.equal(['Global help', undefined]);
        expect(await select('content (alt)')).to.deep.equal(['Alt help', undefined]);
        library.resetBlockLibraryCache();
        window.fetch = async () => { throw new Error('Library unavailable'); };
        await element._loadFields();
        expect(element._fieldSchema.size).to.equal(0);
      } finally {
        window.fetch = originalFetch;
        library.configureLibrary(sdk.actions);
        library.resetBlockLibraryCache();
      }
    });

    it("reads link types from the site's settings file at its fixed path", async () => {
      const { describeBlock } = await import('../../../tools/block-editor/document.js');
      const { config } = await import('../../../tools/block-editor/config.js');
      const originalFetch = window.fetch;
      const originalLibrary = config.library;
      const libraryIndex = 'https://library.test/library.json';
      const settings = `https://${config.ref}--site--org.aem.live/tools/block-editor/settings.json`;
      config.library = libraryIndex;
      let reply;
      const fetched = [];
      window.fetch = async (url) => {
        fetched.push(url);
        if (url === settings) return reply;
        return url === libraryIndex ? Response.json({ data: [{ name: 'content', path: 'https://library.test/content' }] })
          : new Response(`<main><div>
          <div class="content"><div><div><p>Title</p></div></div></div>${fieldsMetadata('<p>Title</p>')}</div></main>`);
      };
      const actions = { ...sdk.actions, describeBlock: async (args) => describeBlock(args) };
      library.configureLibrary(actions);
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
      try {
        const selected = describeBlock({ html: '<table><tr><td>content</td></tr><tr><td><p>Hello</p></td></tr></table>' });
        sdk.callback({ ...snapshot(3), blocks: [selected], selectedBlock: selected.target });
        for (const [response, names, problem] of [
          [Response.json({ links: [{ name: 'internal', label: 'Internal', prefix: '/' }], later: 1 }), ['internal'], ''],
          [new Response('', { status: 404 }), [], ''],
          [new Response('not json'), [], 'could not be loaded'],
        ]) {
          reply = response;
          fetched.length = 0;
          library.resetBlockLibraryCache();
          await element._reloadLibrary();
          const { linkTypes, linkTypesError } = element._richConfig;
          expect([fetched.filter((url) => url === settings).length, linkTypes.map(({ name }) => name)], problem)
            .to.deep.equal([1, names]);
          if (problem) expect(linkTypesError).to.include(problem);
          else expect(linkTypesError).to.equal('');
        }
      } finally {
        config.library = originalLibrary;
        window.fetch = originalFetch;
        library.configureLibrary(sdk.actions);
        library.resetBlockLibraryCache();
      }
    });

    it('publishes fields without waiting for the preview stylesheet, and keeps its failure until reset', async () => {
      const { describeBlock } = await import('../../../tools/block-editor/document.js');
      const { config } = await import('../../../tools/block-editor/config.js');
      const originalFetch = window.fetch;
      const originalLibrary = config.library;
      const index = 'https://library.test/library.json';
      config.library = index;
      const css = { fetches: 0, settle: null };
      window.fetch = async (url) => {
        if (url.endsWith('.css')) {
          css.fetches += 1;
          return new Promise((resolve, reject) => { css.settle = reject; });
        }
        return url === index ? Response.json({
          data: [{ name: 'content', path: 'https://library.test/content' }],
          richtext: { data: [{ kind: 'preview', value: '/preview.css' }] },
        }) : new Response(`<main><div>
          <div class="content"><div><div><p>Title</p></div></div></div>${fieldsMetadata('<p>Title</p>')}</div></main>`);
      };
      const actions = {
        ...sdk.actions,
        describeBlock: async (args) => describeBlock(args),
      };
      library.configureLibrary(actions);
      library.resetBlockLibraryCache();
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
      const select = async () => {
        const selected = describeBlock({ html: '<table><tr><td>content</td></tr><tr><td><p>Hello</p></td></tr></table>' });
        sdk.callback({ ...snapshot(3), blocks: [selected], selectedBlock: selected.target });
        await element._reloadLibrary();
      };
      try {
        await select();
        expect([element._fields.map((current) => current.label), element._richWarning]).to.deep.equal([['Title'], '']);
        css.settle(new Error('offline'));
        await new Promise((resolve) => { setTimeout(resolve); });
        const warning = previewWarning({ preview: 'https://library.test/preview.css' });
        expect([element._richWarning, element._richConfig.error]).to.deep.equal([warning, '']);
        await select();
        await new Promise((resolve) => { setTimeout(resolve); });
        expect([css.fetches, element._richWarning]).to.deep.equal([1, warning]);
      } finally {
        config.library = originalLibrary;
        window.fetch = originalFetch;
        library.configureLibrary(sdk.actions);
        library.resetBlockLibraryCache();
      }
    });

    it('shows help and default as text notes that describe the control, without writing the default', () => {
      const payload = '<img src=x onerror=alert(1)>';
      const [title] = show([{ label: 'Title' }], [
        entry('Title', { help: payload, default: 'Learn more', placeholder: 'Type' })]);
      const input = control(title);
      expect(notes(title)).to.deep.equal([payload, 'Default: Learn more']);
      expect(title.doc.querySelector('img')).to.equal(null);
      expect(input.getAttribute('placeholder')).to.equal('Type');
      expect(input.getAttribute('.value')).to.equal('');
      expect(input.getAttribute('aria-describedby').split(' ').map((id) => title.doc.getElementById(id).textContent))
        .to.deep.equal(notes(title));
    });

    it('renders no notes, description or placeholder without settings', () => {
      show([{ label: 'Title' }, { label: 'Color', value: 'red', optionKey: 'Color' }]).forEach((rendered) => {
        expect(notes(rendered)).to.deep.equal([]);
        expect(control(rendered).getAttribute('aria-describedby')).to.equal('');
      });
      const [, picker] = show([{ label: 'Title' }, { label: 'Color', value: 'red', optionKey: 'Color' }], [
        entry('Color', { placeholder: 'Choose a colour' })]);
      expect(control(picker).getAttribute('placeholder')).to.equal('Choose a colour');
    });

    it('widens text to a textarea for the textarea type but never narrows or replaces a control', () => {
      const rendered = show([
        { label: 'Wide', value: 'One line' },
        { label: 'Multi', value: 'Line 1\nLine 2', multiline: true },
        { label: 'Color', value: 'red', optionKey: 'Color' },
        { label: 'Number', value: '12' },
      ], [entry('Wide', { type: 'textarea' }), entry('Multi', { type: 'text' }), entry('Color', { type: 'textarea' })]);
      expect(rendered.map((current) => control(current).localName))
        .to.deep.equal(['textarea', 'textarea', 'nx-picker', 'input']);
    });

    it('renders list notes once below the list and shares them with each item', () => {
      const items = [{ value: 'One' }, { value: 'Two', href: '/two' }];
      const [links] = show([{ label: 'Links', type: 'list', items }], [
        entry('Links', { help: 'List help', placeholder: 'Add a link' })]);
      const list = links.doc.querySelector('ol.ew-block-item-list');
      expect(notes(links)).to.deep.equal(['List help']);
      expect(list.nextElementSibling.textContent).to.equal('List help');
      // Item labels only: the typed link controls (name="href", name="hash") are text inputs too.
      const labels = list.querySelectorAll('input[type="text"]:not([name])');
      expect(labels.length).to.equal(items.length);
      labels.forEach((item) => {
        expect(item.getAttribute('placeholder')).to.equal('Add a link');
        expect(item.getAttribute('aria-describedby')).to.equal(`ew-block-field-${links.field.key}-help`);
      });
      const destination = list.querySelector('input[name="href"]');
      expect(destination.getAttribute('.value')).to.equal('/two');
      expect(destination.getAttribute('aria-describedby') ?? '').to.equal('');
    });

    it('describes Replace image with the image notes', () => {
      const [image] = show([{ label: 'Image', type: 'image' }], [
        entry('Image', { help: 'Use 16:9', placeholder: 'Ignored' })]);
      const button = [...image.doc.querySelectorAll('button')]
        .find((node) => node.textContent.trim() === 'Replace image');
      expect(notes(image)).to.deep.equal(['Use 16:9']);
      expect(button.getAttribute('aria-describedby')).to.equal(`ew-block-field-${image.field.key}-help`);
      expect(image.doc.querySelector('[placeholder]')).to.equal(null);
    });

    describe('show-when', () => {
      const rule = (label, value, overrides) => entry(label, { ...overrides, 'show-when': value });
      const shown = () => [...renderDom(element._renderFields()).querySelectorAll('[data-field]')]
        .map((node) => node.dataset.field);
      const countUpdates = () => {
        const counter = { count: 0 };
        element.requestUpdate = () => { counter.count += 1; };
        return counter;
      };

      it('shows a field only while its rule matches, rendering a chosen or typed value before any write', async () => {
        const [type, , note] = show([{ label: 'Type', value: 'std' }, { label: 'Details' }, { label: 'Note' }], [
          entry('Type', { options: 'Kinds' }), rule('Details', 'Type = custom')],
        [{ blocks: 'cards', key: 'Kinds', values: 'Custom=custom|Standard=std' }]);
        expect(shown()).to.deep.equal(['Type', 'Note']);
        const updates = countUpdates();
        const picking = element._pickOption(type.field, 'custom', false);
        expect([updates.count, shown(), calls.length]).to.deep.equal([1, ['Type', 'Details', 'Note'], 0]);
        await picking;
        updates.count = 0;
        element._draftText(element._fields[0], 'std', false);
        element._draftText(note.field, 'x', false);
        expect([updates.count, shown()], 'only the controller requests a render').to.deep.equal([1, ['Type', 'Note']]);
      });

      it('does not save a blur caused by hiding the field and keeps its draft', async () => {
        const [type, details] = show([{ label: 'Type', value: 'custom' }, { label: 'Details', value: 'Stored' }], [
          rule('Details', 'Type = custom')]);
        element._draftValue(details.field, 'Typed', false);
        element._draftText(type.field, 'other', false);
        const blur = () => element._commitText(details.field, 'Typed');
        expect(await element._commitUnlessHidden(details.field, blur)).to.equal(null);
        expect([calls.length, element._session.value(details.field, 'value')]).to.deep.equal([0, 'Typed']);
        element._draftText(type.field, 'custom', false);
        await element._commitUnlessHidden(details.field, blur);
        expect(calls.map(([, request]) => request.changes[0].value)).to.deep.equal(['Typed']);
      });

      it('does not validate a required field while its rule hides it', () => {
        show([{ label: 'Type', value: 'std' }, { label: 'Details' }], [rule('Details', 'Type = custom', { required: true })]);
        expect(element.validation).to.deep.include({ valid: true, issues: [] });
        show([{ label: 'Type', value: 'custom' }, { label: 'Details' }], [rule('Details', 'Type = custom', { required: true })]);
        expect(element.validation.issues).to.deep.equal([{ field: 'Details', severity: 'error', message: 'Required' }]);
      });

      it('moves focus to the block name button when the focused field is hidden', () => {
        const [type] = show([{ label: 'Type', value: 'custom' }, { label: 'Details' }], [rule('Details', 'Type = custom')]);
        element.shadowRoot.replaceChildren(...document.importNode(renderDom(element.render()).body, true).childNodes);
        element.updated(new Map());
        const input = (label) => element.shadowRoot.querySelector(`[data-field="${label}"] input`);
        const hideDetails = () => {
          element._session.draft(type.field, 'value', 'other');
          element.willUpdate(new Map());
          element.shadowRoot.querySelector('[data-field="Details"]').remove();
          element.updated(new Map());
        };
        const surviving = input('Type');
        surviving.focus();
        hideDetails();
        expect(element.shadowRoot.activeElement, 'a surviving control keeps focus').to.equal(surviving);
        element.shadowRoot.prepend(...document.importNode(renderDom(element._renderField(element._fields[1], true)).body, true).childNodes);
        element._session.draft(type.field, 'value', 'custom');
        input('Details').focus();
        hideDetails();
        expect(element.shadowRoot.activeElement).to.equal(element.shadowRoot.querySelector('.ew-block-name'));
      });
    });

    describe('option lists', () => {
      const OPTIONS = [
        { blocks: 'cards', key: 'Color', values: 'Red=red' },
        { blocks: 'cards', key: 'Sizes', values: 'Small=s|Medium=m|Large=l' },
        { blocks: 'cards', key: 'Shades', values: 'Light=light|<b>Dark</b>=dark', type: 'radio' },
      ];
      const radios = ({ doc }) => [...doc.querySelectorAll('input[type="radio"]')];
      const writes = () => calls.map(([, request]) => request.changes[0].value);
      const hold = () => {
        const apply = sdk.actions.applyChanges;
        const gate = Promise.withResolvers();
        sdk.actions.applyChanges = async (request) => { await gate.promise; return apply(request); };
        return () => { gate.resolve(); sdk.actions.applyChanges = apply; };
      };

      it('binds any text field and each list item to a list, shown as a dropdown or labelled radios', () => {
        const [size, shade, color, image, links] = show([
          { label: 'Size', value: 'm', multiline: true },
          { label: 'Shade', value: 'dark' },
          { label: 'Color', value: 'red', optionKey: 'Color' },
          { label: 'Image', type: 'image' },
          { label: 'Links', type: 'list', items: [{ value: 'light' }, { value: 'dark', href: '/d' }] },
        ], [
          entry('Size', { options: 'Sizes', type: 'textarea' }),
          entry('Shade', { options: 'Shades', help: 'Pick one', placeholder: 'Ignored' }),
          entry('Color', { options: 'Nope', type: 'radio' }),
          entry('Image', { options: 'Sizes' }),
          entry('Links', { options: 'Shades' }),
        ], OPTIONS);
        expect([size, color].map((current) => [control(current).localName, current.field.values.at(-1).value]))
          .to.deep.equal([['nx-picker', 'l'], ['nx-picker', 'red']]);
        expect(image.doc.querySelector('nx-picker, [role="radiogroup"]')).to.equal(null);
        const id = `ew-block-field-${shade.field.key}`;
        const group = shade.doc.querySelector('[role="radiogroup"]');
        expect(shade.doc.getElementById(group.getAttribute('aria-labelledby')).textContent).to.equal('Shade');
        expect(group.getAttribute('aria-describedby')).to.equal(`${id}-help`);
        expect(radios(shade).map((radio) => [radio.parentElement.textContent.trim(), radio.getAttribute('.value'),
          radio.getAttribute('.checked')])).to.deep.equal([['Light', 'light', 'false'], ['<b>Dark</b>', 'dark', 'true']]);
        expect(radios(shade)[0].id).to.equal(id);
        expect(shade.doc.querySelector('b, [placeholder]')).to.equal(null);
        expect(links.doc.querySelectorAll('[role="radiogroup"]')).to.have.length(2);
        expect(links.doc.querySelector('input[name="href"]').getAttribute('.value')).to.equal('/d');
      });

      it('keeps an off-list value with a warning and commits only option values', async () => {
        const [size, shade] = show([{ label: 'Size', value: 'S' }, { label: 'Shade', value: 'Dark' }], [
          entry('Size', { options: 'Sizes' }), entry('Shade', { options: 'Shades' })], OPTIONS);
        [[size, control(size)], [shade, shade.doc.querySelector('[role="radiogroup"]')]].forEach(([current, node]) => {
          const warning = `ew-block-field-${current.field.key}-warning`;
          expect(node.getAttribute('aria-describedby')).to.equal(warning);
          expect(current.doc.getElementById(warning).textContent).to.include(`“${current.field.value}”`);
        });
        expect(control(size).getAttribute('.labelOverride')).to.equal('S');
        expect(radios(shade).map((radio) => radio.getAttribute('.checked'))).to.deep.equal(['false', 'false']);
        for (const value of ['Small', 'Free text', '']) {
          // eslint-disable-next-line no-await-in-loop
          expect(await element._commitText(size.field, value)).to.equal(null);
        }
        expect(element._session.drafts.size).to.equal(0);
        await element._commitText(size.field, 'l');
        expect(writes()).to.deep.equal(['l']);
      });

      it('resets the browser-checked radio to the rendered choice and commits the chosen value', async () => {
        const [shade] = show([{ label: 'Shade', value: 'dark' }], [entry('Shade', { options: 'Shades' })], OPTIONS);
        const inputs = radios(shade);
        inputs.forEach((radio) => { radio.value = radio.getAttribute('.value'); });
        inputs[0].checked = true;
        const pending = element._chooseOption(shade.field, 'light', 'dark', { currentTarget: inputs[0] });
        expect(inputs.map((radio) => radio.checked)).to.deep.equal([false, true]);
        await pending;
        expect(writes()).to.deep.equal(['light']);
      });

      it('keeps radios usable during a document operation and applies the queued choice after it', async () => {
        const [title, shade, locked] = show([
          { label: 'Title', value: 'Hello' }, { label: 'Shade', value: 'dark' },
          { label: 'Locked', value: 'dark', readOnly: true },
        ], [entry('Shade', { options: 'Shades' }), entry('Locked', { options: 'Shades' })], OPTIONS);
        const release = hold();
        try {
          const saving = element._commitText(title.field, 'Edited');
          await flush();
          const busy = [title, shade, locked].map((current) => renderDom(element._renderField(current.field)));
          expect(busy.map((doc) => doc.querySelector('.ew-block-field').getAttribute('?inert')))
            .to.deep.equal(['true', 'false', 'false']);
          expect(busy.slice(1).map((doc) => doc.querySelector('input').getAttribute('?disabled')))
            .to.deep.equal(['false', 'true']);
          const queued = element._commitText(shade.field, 'light');
          release();
          await Promise.all([saving, queued]);
          expect(writes()).to.deep.equal(['Edited', 'light']);
        } finally {
          release();
        }
      });

      it('drops a queued choice that the refreshed list no longer contains', async () => {
        const [title, shade] = show([{ label: 'Title', value: 'Hello' }, { label: 'Shade', value: 'dark' }], [
          entry('Shade', { options: 'Shades' })], OPTIONS);
        const release = hold();
        try {
          const saving = element._commitText(title.field, 'Edited');
          const queued = element._commitText(shade.field, 'light');
          element._blockOptions = processBlockOptions([{ blocks: 'cards', key: 'Shades', values: 'Dark=dark' }]);
          release();
          expect(await queued).to.equal(null);
          await saving;
          expect(writes()).to.deep.equal(['Edited']);
          expect([element._session.drafts.size, element._fieldError]).to.deep.equal([0, '']);
        } finally {
          release();
        }
      });

      it('inerts the item controls of a multi-item block while a document operation runs', () => {
        sdk.callback({ ...snapshot(), blocks: [{ ...block, rows: [...block.rows, ...block.rows] }] });
        element._isMulti = true;
        element._documentBusy = true;
        const doc = renderDom(element._renderItems());
        expect(doc.querySelector('.ew-block-items-header').getAttribute('?inert')).to.equal('true');
        expect([...doc.querySelectorAll('.ew-block-multi-item')].map((item) => item.getAttribute('tabindex')))
          .to.deep.equal(['-1', '-1']);
        element._onItemKeydown({ altKey: true, key: 'ArrowDown', preventDefault() {} }, 0);
        expect(calls).to.have.length(0);
      });
    });

    describe('validation', () => {
      const issues = ({ doc }) => [...doc.querySelectorAll('.ew-block-field-issues li')]
        .map((item) => item.textContent.trim());

      it('shows issues under ruled controls, marks only errors invalid and lists them in the summary', () => {
        const rendered = show([{ label: 'Title' }, { label: 'Note', value: 'Too long' }, { label: 'Plain' }], [
          entry('Title', { required: true, help: 'Help' }),
          entry('Note', { max: '3', severity: 'warning' }),
          entry('Plain', { severity: 'warning' }),
        ]);
        expect(rendered.map(issues)).to.deep.equal([['Required'], ['Warning: Use 3 characters or fewer.'], []]);
        expect(rendered.map((current) => control(current).getAttribute('aria-invalid'))).to.deep.equal(['true', '', '']);
        const id = `ew-block-field-${rendered[0].field.key}`;
        expect(control(rendered[0]).getAttribute('aria-describedby')).to.equal(`${id}-help ${id}-issues`);
        const summary = renderDom(element._renderValidationSummary());
        expect(summary.querySelector('[role="status"]').textContent.trim()).to.equal('1 error, 1 warning');
        expect([...summary.querySelectorAll('section button')].map((button) => button.textContent.trim()))
          .to.deep.equal(['Title: Required', 'Note: Warning: Use 3 characters or fewer.']);
      });

      it('validates editable list items and required empty lists and images, skipping read-only fields', () => {
        show([
          { label: 'Links', type: 'list', items: [{ value: 'ok' }, { value: 'long' }, { value: 'long', readOnly: true }] },
          { label: 'Empty', type: 'list', items: [] },
          { label: 'Image', type: 'image', value: '' },
          { label: 'Locked', value: '', readOnly: true },
        ], [entry('Links', { max: '3' }), ...['Empty', 'Image', 'Locked'].map((label) => entry(label, { required: true }))]);
        const required = { severity: 'error', message: 'Required' };
        expect(element.validation.issues).to.deep.equal([
          {
            field: 'Links', listItemIndex: 1, severity: 'error', message: 'Use 3 characters or fewer.',
          },
          { field: 'Empty', ...required },
          { field: 'Image', ...required },
        ]);
      });

      it('validates option-backed list items as text, like a single option field', () => {
        show([{ label: 'Colors', type: 'list', items: [{ value: 'red' }] }], [
          entry('Colors', { options: 'Color', type: 'number', min: '2' })]);
        expect(element.validation).to.deep.include({ valid: true, issues: [] });
      });

      it('revalidates the draft while typing, requesting updates only for ruled fields', () => {
        const [title, plain] = show([{ label: 'Title', value: 'Hi' }, { label: 'Plain', value: 'Hi' }], [
          entry('Title', { required: true })]);
        let updates = 0;
        element.requestUpdate = () => { updates += 1; };
        const type = ({ field: current }, value) => element._draftValue(
          current,
          value,
          element._fieldValidation(current.key).configured,
        );
        [[title, ''], [title, ''], [plain, '']].forEach(([current, value]) => type(current, value));
        expect(updates).to.equal(1);
        expect(element.validation.issues).to.deep.equal([{ field: 'Title', severity: 'error', message: 'Required' }]);
      });

      it('emits ew-block-validation only when the result changes, then once when the block is deselected', () => {
        const received = [];
        element.addEventListener('ew-block-validation', ({ detail }) => received.push(detail));
        const update = () => element.updated(new Map());
        const [title] = show([{ label: 'Title' }], [entry('Title', { required: true })]);
        update();
        update();
        ['x', 'xy'].forEach((value) => { element._session.draft(title.field, 'value', value); update(); });
        sdk.callback({ ...snapshot(3), selectedBlock: null });
        update();
        update();
        expect(received).to.deep.equal([
          {
            block: 'Cards', variant: '', documentId: 'doc', target: blockTarget, valid: false,
            issues: [{ field: 'Title', severity: 'error', message: 'Required' }],
          },
          {
            block: 'Cards', variant: '', documentId: 'doc', target: blockTarget, valid: true, issues: [],
          },
          {
            block: '', variant: '', documentId: 'doc', target: null, valid: true, issues: [],
          },
        ]);
      });

      it('opens a collapsed item and focuses its control from a summary entry', async () => {
        const rows = ['Hi', ''].map((value, rowIndex) => ({
          cells: [{ fields: [{ ...field, value, target: { ...fieldTarget, rowIndex } }] }],
        }));
        sdk.callback({ ...snapshot(2), blocks: [{ ...block, rows }] });
        element._isMulti = true;
        element._fieldDefinitions = [{ ...element._fieldDefinitions[0], multi: true }];
        element._fieldSchema = new Map([entry('Title', { required: true })]);
        const mount = () => element.shadowRoot
          .replaceChildren(...document.importNode(renderDom(renderNow(element)).body, true).childNodes);
        Object.defineProperty(element, 'updateComplete', { get: () => Promise.resolve().then(mount) });
        mount();
        const [issue] = element._readValidation().issues;
        const id = `ew-block-field-${issue.key}`;
        expect([issue.itemIndex, element.shadowRoot.getElementById(id)]).to.deep.equal([1, null]);
        await element._focusValidationIssue(issue);
        expect(element.shadowRoot.activeElement?.id).to.equal(id);
      });
    });
  });

  describe('variant groups', () => {
    const heroExample = (classes, metadata = fieldsMetadata('<p>Title</p><p>Body</p>')) => (
      `<div class="${classes}"><div><div><p>Title</p><p>Body</p></div></div></div>${metadata}`);
    let describeBlock;
    let originalFetch;
    let optionRows;
    let fieldRows;
    let templates;
    let revision;

    const show = (header, documentId = 'doc') => {
      const selected = describeBlock({
        html: `<table><tr><td>${header}</td></tr><tr><td><p>Hello</p><p>World</p></td></tr></table>`,
      });
      revision += 1;
      sdk.callback({ ...snapshot(revision), documentId, blocks: [selected], selectedBlock: selected.target });
    };
    const load = async (header) => {
      library.resetBlockLibraryCache();
      show(header);
      await element._reloadLibrary();
    };
    const switchFields = () => element._switchFields();
    const view = () => renderDom(element._renderVariantPicker(switchFields()));
    const writes = () => calls.filter(([action]) => action === 'applyChanges')
      .map(([, request]) => request.changes[0].value);
    const group = (name) => element._variantGroups.find((entry) => entry.name === name);
    // Pickers send an option index or `none`; checkboxes report their new checked state.
    const pick = (value, control = { focus() {} }, context = element._variantContext) => element._onGroupChange(
      { currentTarget: control, detail: { value } }, group('Theme'), context,
    );
    const check = (token, checked, control = { checked, focus() {} }) => {
      const layout = group('Layout');
      const option = layout.options.find((entry) => entry.value === token);
      return element._onGroupChange({ currentTarget: control }, layout, element._variantContext, option);
    };

    beforeEach(async () => {
      ({ describeBlock } = await import('../../../tools/block-editor/document.js'));
      revision = 1;
      optionRows = [
        { blocks: 'Hero, Cards', key: 'Variant: Theme', values: 'Dark=dark|Light=light' },
        { blocks: 'hero', key: 'variant:Layout', values: 'Wide=wide|Tall=tall', type: 'many' },
        { blocks: 'hero', key: 'variant: Broken', values: 'a,b' },
        { blocks: 'hero', key: 'Color', values: 'Red=red' },
      ];
      fieldRows = [];
      templates = heroExample('hero');
      originalFetch = window.fetch;
      window.fetch = async (url) => (url.endsWith('.json') ? Response.json({
        data: [{ name: 'hero', path: `${window.location.origin}/fixture/hero.html` }],
        options: { data: optionRows },
        fields: { data: fieldRows },
      }) : new Response(`<main><div>${templates}</div></main>`));
      const actions = { ...sdk.actions, describeBlock: async (args) => describeBlock(args) };
      library.configureLibrary(actions);
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
    });
    afterEach(() => {
      window.fetch = originalFetch;
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    });

    it('renders a control per group with conflicts, unusable and other tokens as notes', async () => {
      await load('Hero (zeta, dark, light, wide)');
      const doc = view();
      expect(doc.querySelector('[aria-label="Block variant"]')).to.equal(null);
      const theme = doc.querySelector('nx-picker[aria-label="Theme"]');
      expect(theme.getAttribute('.value')).to.equal('conflict');
      expect(doc.getElementById(theme.getAttribute('aria-describedby')).textContent).to.include('Theme: Dark, Light');
      expect([...doc.querySelectorAll('fieldset label')].map((label) => [
        label.textContent.trim(), label.querySelector('input').getAttribute('.checked'),
      ])).to.deep.equal([['Wide', 'true'], ['Tall', 'false']]);
      expect([...doc.querySelectorAll('.ew-block-variant-note')].map((note) => note.textContent.replace(/\s+/g, ' ').trim()))
        .to.deep.equal([
          'Broken',
          'Unavailable tokens (commas and closing parentheses cannot be written): a,b=a,b',
          'Other tokens (kept): zeta',
        ]);
      expect([...element._blockOptions.get('Hero').keys()]).to.deep.equal(['color']);
    });

    it('takes groups from model classes fields instead of the options sheet', async () => {
      const options = [{ name: 'Wide', value: 'wide' }, { name: 'Tall', value: 'tall' }];
      const libraryFetch = window.fetch;
      window.fetch = async (url, init) => (String(url).endsWith('/model.json') ? Response.json([{
        id: 'hero',
        ew: { version: 1 },
        fields: [
          { component: 'select', name: 'classes', label: 'Theme', options: [{ name: 'Dark', value: 'dark' }, { name: '', value: 'light' }] },
          { component: 'multiselect', name: 'classes_layout', label: 'Layout', options },
          { component: 'text', name: 'classes_bad', label: 'Bad', options },
        ],
      }]) : libraryFetch(url, init));
      resetBlockModelCache();
      element._actions = { ...element._actions, codeOrigin: window.location.origin };
      await load('Hero (dark)');
      expect(element._variantGroups.map(({ name, type, options: list }) => [name, type, list.map(({ label }) => label)]))
        .to.deep.equal([['Theme', 'one', ['Dark', 'light']], ['Layout', 'many', ['Wide', 'Tall']]]);
      await check('tall', true);
      expect(writes()).to.deep.equal(['dark, tall']);
      resetBlockModelCache();
    });

    it('rewrites only the changed group, keeping other tokens in place, and skips unchanged sets', async () => {
      await load('Hero (zeta, dark, wide)');
      await pick('1');
      await check('tall', true);
      await check('wide', false);
      await pick('none');
      await pick('0');
      await pick('length');
      expect(writes()).to.deep.equal(['zeta, light, wide', 'zeta, dark, wide, tall', 'zeta, dark', 'zeta, wide']);
    });

    it('restores the control and writes nothing while busy or for a previous selection', async () => {
      await load('Hero (dark)');
      const picker = { value: '1' };
      const box = { checked: true };
      element._documentBusy = true;
      await pick('1', picker);
      await check('tall', true, box);
      element._documentBusy = false;
      expect([picker.value, box.checked]).to.deep.equal(['0', false]);
      const previous = element._variantContext;
      show('Hero (dark)', 'doc-2');
      expect(element._variantGroups).to.deep.equal([]);
      await element._reloadLibrary();
      await pick('1', {}, previous);
      expect(writes()).to.deep.equal([]);
    });

    it('refocuses after a successful write only when focus fell to the page body', async () => {
      const control = document.createElement('button');
      const other = document.createElement('input');
      element.shadowRoot.append(control);
      document.body.append(other);
      const write = (result, moveTo) => async () => { (moveTo ?? control).focus(); control.blur(); return result; };
      const run = async (result, moveTo) => {
        control.focus();
        await element._keepFocus(write(result, moveTo), () => control);
        return document.activeElement === element ? element.shadowRoot.activeElement : document.activeElement;
      };
      expect([await run({}), await run({}, other), await run(null)])
        .to.deep.equal([control, other, document.body]);
      other.remove();
    });

    it('takes fields from the closest example, never offering Repair for its broken metadata', async () => {
      fieldRows = [{ block: 'hero', variant: 'dark', field: 'Title', help: 'Dark help' }];
      await load('Hero (dark, zeta)');
      expect(element._fields.map(({ label, schema }) => [label, schema?.help]))
        .to.deep.equal([['Title', 'Dark help'], ['Body', undefined]]);
      expect(element._generateFieldsContext).to.equal(null);
      templates = heroExample('hero', '');
      await load('Hero (dark)');
      expect(element._generateFieldsContext).to.include({ variant: 'dark', templateRowCount: null, blockPath: undefined });
      templates = heroExample('hero', fieldsMetadata('<p>Title</p><p>Body</p>', '<p>Extra row</p>'));
      await load('Hero (dark)');
      expect([element._generateFieldsContext, element._fieldDefinitions, element._libraryError])
        .to.deep.equal([null, [], '']);
    });

    describe('on/off switches', () => {
      const switchView = () => renderDom(element._renderTokenFields(switchFields()));
      const toggle = async (checked, entry = switchFields()[0], rows = element._tokenFieldRows) => {
        const control = { checked, focus() {} };
        await element._onTokenToggle({ currentTarget: control }, entry, element._variantContext, rows);
        return control.checked;
      };
      beforeEach(() => {
        fieldRows = [{
          block: 'hero', field: 'Full bleed', type: 'boolean', token: 'Full Bleed', help: 'Edge to edge',
        }];
      });

      it('renders a described switch that is on when the header has its token, outside the other tokens', async () => {
        await load('Hero (zeta, FULL_BLEED)');
        const input = switchView().querySelector('input[role="switch"]');
        expect([input.closest('label').textContent.trim(), input.getAttribute('.checked')])
          .to.deep.equal(['Full bleed', 'true']);
        expect(switchView().getElementById(input.getAttribute('aria-describedby')).textContent).to.equal('Edge to edge');
        expect(view().querySelector('.ew-block-variant-note:last-child').textContent).to.equal('Other tokens (kept): zeta');
        show('Hero (zeta)');
        expect(switchView().querySelector('input').getAttribute('.checked')).to.equal('false');
        show('Hero (zeta)', 'doc-2');
        expect(element._tokenFieldRows).to.deep.equal([]);
      });

      it('writes only its token, restores the control and ignores unchanged or stale events', async () => {
        await load('Hero (zeta, dark)');
        expect(await toggle(true)).to.equal(false);
        show('Hero (zeta, full-bleed, dark)');
        const entry = switchFields()[0];
        await toggle(false, entry);
        await toggle(true, entry);
        await toggle(false, entry, [...element._tokenFieldRows]);
        await toggle(false, { ...entry, token: 'edge' });
        expect(writes()).to.deep.equal(['zeta, dark, Full Bleed', 'zeta, dark']);
      });

      it('takes switches from model boolean classes fields instead of the fields sheet', async () => {
        const libraryFetch = window.fetch;
        window.fetch = async (url, init) => (String(url).endsWith('/model.json') ? Response.json([{
          id: 'hero',
          ew: { version: 1 },
          fields: [{
            component: 'boolean', name: 'classes_glow', label: 'Glow', valueType: 'boolean', description: 'Soft light',
          }],
        }]) : libraryFetch(url, init));
        resetBlockModelCache();
        element._actions = { ...element._actions, codeOrigin: window.location.origin };
        await load('Hero (zeta, full bleed)');
        expect(switchFields().map(({ label, token, help }) => [label, token, help]))
          .to.deep.equal([['Glow', 'glow', 'Soft light']]);
        const input = switchView().querySelector('input[role="switch"]');
        expect([input.closest('label').textContent.trim(), input.getAttribute('.checked')]).to.deep.equal(['Glow', 'false']);
        const entry = switchFields()[0];
        await toggle(true, entry, element._model);
        const model = element._model;
        show('Hero (zeta, full bleed, glow)');
        await toggle(false, entry, model);
        for (let tries = 0; element._model !== model && tries < 20; tries += 1) await flush();
        expect(element._model).to.equal(model);
        await toggle(false, entry, element._tokenFieldRows);
        await toggle(false, entry, model);
        expect(writes()).to.deep.equal(['zeta, full bleed, glow', 'zeta, full bleed']);
        window.fetch = libraryFetch;
        resetBlockModelCache();
      });

      it('lets the legacy picker ignore and keep a switch token that no option owns', async () => {
        optionRows = [];
        templates = `${heroExample('hero')}${heroExample('hero dark')}${heroExample('hero glow top')}`;
        await load('Hero (dark, full bleed)');
        expect(view().querySelector('[aria-label="Block variant"]').getAttribute('.value')).to.equal('dark');
        await element._onVariantChange({ currentTarget: { focus() {} }, detail: { value: 'glow, top' } });
        await element._onVariantChange({ currentTarget: { focus() {} }, detail: { value: '' } });
        fieldRows = [{ block: 'hero', field: 'Top', type: 'boolean', token: 'top' }];
        await load('Hero (dark, top)');
        expect(view().querySelector('[aria-label="Block variant"]').getAttribute('.labelOverride')).to.equal('dark, top');
        await element._onVariantChange({ currentTarget: { focus() {} }, detail: { value: 'dark' } });
        expect(writes()).to.deep.equal(['glow, top, full bleed', 'full bleed', 'dark']);
      });
    });

    it('keeps the single variant picker without groups, matching its value in any token order', async () => {
      optionRows = [];
      templates = heroExample('hero glow top');
      await load('Hero (top, glow)');
      expect(view().querySelector('[aria-label="Block variant"]').getAttribute('.value')).to.equal('glow, top');
      await element._onVariantChange({ currentTarget: { focus() {} }, detail: { value: '' } });
      expect(writes()).to.deep.equal(['']);
    });
  });

  describe('optional rows', () => {
    const cellsOf = (entry) => (Array.isArray(entry) ? entry : [entry]);
    const rowsOf = (rows, row, cell) => rows.map((entry) => `<${row}>${cellsOf(entry).map((value) => `<${cell}>${value}</${cell}>`).join('')}</${row}>`).join('');
    const example = (rows, labels) => `<div class="hero">${rowsOf(rows, 'div', 'div')}</div>
      <div class="library-metadata"><div><div>fields</div><div><table><tr><td>Fields</td></tr>${rowsOf(labels, 'tr', 'td')}</table></div></div></div>`;
    const HERO = example(['<h1>Headline</h1>', ['scale', '<p>1</p>'], ['theme color', '<p>dark</p>'], ['align', '<p>left</p>'],
      ['badge', '<p>A <b>rich</b> value</p>']], ['Headline', ['IGNORE', 'Scale'], ['', 'Theme'], ['IGNORE', 'Align'], ['IGNORE', 'Badge']]);
    const tableHtml = (rows) => `<table><tr><td>hero</td></tr>${rowsOf(rows, 'tr', 'td')}</table>`;
    const base = ['<h1>Big</h1>', ['align', '<p>center</p>']];
    const scaled = ['<h1>Big</h1>', ['scale', '<p>2</p>'], ['align', '<p>center</p>']];
    let describeBlock;
    let originalFetch;
    let templates;
    let revision;
    let nextRows;
    let gate;

    const show = (rows, documentId = 'doc', index = 0) => {
      const selected = describeBlock({ html: tableHtml(rows), index });
      revision += 1;
      sdk.callback({
        ...snapshot(revision), documentId, blocks: [selected], selectedBlock: selected.target, liveBlockSignature: tableHtml(rows),
      });
    };
    const load = async (rows) => {
      library.resetBlockLibraryCache();
      show(rows);
      await element._reloadLibrary();
    };
    const requests = () => calls.filter(([action]) => action === 'applyChanges').map(([, request]) => request.changes);
    const act = (index, action, context = element._rowContext()) => element._onRowAction(index, action, context);
    const view = () => renderDom(element._renderFields());
    const mount = () => element.shadowRoot.replaceChildren(...document.importNode(renderDom(renderNow(element)).body, true).childNodes);

    beforeEach(async () => {
      ({ describeBlock } = await import('../../../tools/block-editor/document.js'));
      revision = 1;
      nextRows = null;
      gate = null;
      templates = HERO;
      originalFetch = window.fetch;
      window.fetch = async (url) => (url.endsWith('.json') ? Response.json({
        data: [{ name: 'hero', path: `${window.location.origin}/fixture/hero.html` }],
        fields: { data: ['Scale', 'Theme', 'Badge', 'Size'].map((field) => ({
          block: 'hero', field, optional: 'yes', default: { Scale: '0', Badge: 'Ignored' }[field],
        })) },
      }) : new Response(`<main><div>${templates}</div></main>`));
      const actions = {
        ...sdk.actions,
        describeBlock: async (args) => {
          gate?.started.resolve();
          await gate?.promise;
          return describeBlock(args);
        },
        applyChanges: async (request) => {
          calls.push(['applyChanges', request]);
          if (nextRows) show(nextRows);
          const { documentId, revision: current, liveBlockSignature } = element._session.snapshot;
          return { documentId, revision: current, liveBlockSignature };
        },
      };
      library.configureLibrary(actions);
      element._hashState = { org: 'org', site: 'site' };
      element._actions = actions;
    });
    afterEach(() => {
      window.fetch = originalFetch;
      library.configureLibrary(sdk.actions);
      library.resetBlockLibraryCache();
    });

    it('adds an absent row with its writable default and removes a present one at its page index', async () => {
      await load(base);
      const { target } = element._itemTable;
      const html = (index) => element._fieldTemplate.item.dom.rows[index + 1].outerHTML;
      await act(1, 'add');
      await act(4, 'add');
      await act(3, 'remove');
      await load(scaled);
      await act(1, 'remove');
      expect(requests()).to.deep.equal([
        [
          { type: 'appendBlockRow', target, html: html(1) },
          { type: 'moveBlockRow', target, from: 2, to: 1 },
          { type: 'setText', target: { ...target, rowIndex: 1, cellIndex: 1, fieldIndex: 0 }, value: '0' },
        ],
        [{ type: 'appendBlockRow', target, html: html(4) }],
        [{ type: 'deleteBlockRow', target, rowIndex: 1 }],
      ]);
    });

    it('writes nothing while busy, twice for one click, or for a stale selection', async () => {
      await load(base);
      const context = element._rowContext();
      element._documentBusy = true;
      await act(1, 'add', context);
      element._documentBusy = false;
      await Promise.all([act(1, 'add'), act(1, 'add')]);
      show(base, 'doc-2');
      await act(1, 'add', context);
      expect(requests()).to.have.length(1);
    });

    it('renders named row controls, the final-row reason and a note for unmatched rows', async () => {
      await load([...base, ['notes', 'Before <a href="https://x.test">Link</a> &amp; <ul><li>A</li><li>B</li></ul>'], ['ALIGN', 'Dup']]);
      let doc = view();
      expect([...doc.querySelectorAll('button[data-row-action]')].map((button) => [
        button.textContent.trim(), button.dataset.templateRow, button.dataset.rowAction,
      ])).to.deep.equal([['Add Scale', '1', 'add'], ['Add Theme', '2', 'add'], ['Add Badge', '4', 'add']]);
      expect([...doc.querySelectorAll('.ew-block-field')].map((node) => [node.dataset.field, node.dataset.templateRow]))
        .to.deep.equal([['Headline', '0'], ['Align', '3']]);
      const extras = doc.querySelector('.ew-block-extra-rows');
      expect([extras.querySelector('p').textContent.replace(/\s+/g, ' ').trim(),
        ...[...extras.querySelectorAll('li')].map((item) => item.textContent.trim()),
        extras.querySelector('input, textarea, button')]).to.deep.equal([
        'These 2 rows do not match the template. Edit them in the document.',
        'notes, row 3: no matching template row', 'ALIGN, row 4: duplicate key', null,
      ]);
      await load([['scale', '<p>2</p>']]);
      doc = view();
      const remove = doc.querySelector('button[data-row-action="remove"]');
      expect(remove.getAttribute('?disabled')).to.equal('true');
      expect(doc.getElementById(remove.getAttribute('aria-describedby')).textContent).to.equal('At least one content row must remain.');
      await act(1, 'remove');
      expect(requests()).to.deep.equal([]);
    });

    it('reselects the template when only a row key changes, also during the first load', async () => {
      const promo = (key) => example(['<h2>T</h2>', [key, '<p>1</p>'], ['align', '<p>left</p>']],
        ['Title', ['IGNORE', key === 'scale' ? 'Scale' : 'Size'], ['IGNORE', 'Align']]);
      templates = promo('scale') + promo('size');
      const keyed = (key) => ['<h2>X</h2>', [key, '<p>2</p>'], ['align', '<p>c</p>']];
      const labels = () => element._fields.map(({ label }) => label);
      gate = { ...Promise.withResolvers(), started: Promise.withResolvers() };
      show(keyed('size'));
      const loading = element._reloadLibrary();
      await gate.started.promise;
      show(keyed('scale'));
      gate.resolve();
      await loading;
      expect(labels()).to.include('Scale');
      show(keyed('size'));
      await element._libraryLoading;
      expect(labels()).to.include('Size');
    });

    it('focuses the added row field once the reload has rendered it', async () => {
      Object.defineProperty(element, 'updateComplete', {
        configurable: true, get: () => Promise.resolve().then(() => mount()),
      });
      await load(base);
      mount();
      nextRows = scaled;
      await act(1, 'add');
      expect(element.shadowRoot.activeElement?.closest('.ew-block-field')?.dataset.field).to.equal('Scale');
    });

    it('leaves focus alone when another block is selected while the row is added', async () => {
      Object.defineProperty(element, 'updateComplete', {
        configurable: true, get: () => Promise.resolve().then(() => mount()),
      });
      await load(base);
      mount();
      const apply = element._actions.applyChanges;
      element._actions.applyChanges = async (request) => {
        const reply = await apply(request);
        show(scaled, 'doc', 1);
        return { ...reply, revision: element._session.snapshot.revision };
      };
      await act(1, 'add');
      expect(element.shadowRoot.activeElement?.outerHTML ?? null).to.equal(null);
    });
  });
  describe('rich text fields (v2)', () => {
    const richTarget = { ...blockTarget, rowIndex: 0, cellIndex: 0 };
    const richField = (extra = {}) => ({
      key: 'body', label: 'Body', type: 'richtext', target: richTarget, readOnly: false, value: '<p><strong>x</strong></p>',
      schema: {}, items: [], error: '', ...extra,
    });
    const control = (value) => renderDom(element._renderRichControl(value));
    const bound = (template, name) => {
      if (Array.isArray(template)) return template.map((entry) => bound(entry, name)).find((value) => value !== undefined);
      if (!template?.strings) return undefined;
      const index = template.strings.findIndex((text) => text.endsWith(`${name}=`));
      return index >= 0 ? template.values[index] : template.values.map((value) => bound(value, name)).find((value) => value !== undefined);
    };
    const richCell = (revision, html) => {
      const next = structuredClone(snapshot(revision));
      next.blocks[0].rows[0].cells[0] = { fields: [], html, richTarget };
      return next;
    };
    const showRichCell = (html) => {
      sdk.callback(richCell(1, html));
      element._fieldDefinitions = [{
        key: 'body', label: 'Body', type: 'richtext', rowIndex: 0, cellIndex: 0, rowCount: 1, cellCount: 1,
      }];
      return element._fields;
    };

    [['loading', '', 'Loading'], ['a dependency error', 'The rich text editor is unavailable: DA changed.', 'unavailable']]
      .forEach(([name, error, shown]) => {
        it(`shows ${name} before any loss gate`, () => {
          element._richReady = false;
          element._richError = error;
          [richField(), richField({ readOnly: true, value: '' }), richField({ readOnly: true, reason: 'Cannot keep this.' })]
            .forEach((value) => {
              const dom = control(value);
              expect(dom.body.textContent).to.include(shown).and.not.include('read-only').and.not.include('Cannot keep this.');
              expect(dom.querySelector('ew-rich-text')).to.equal(null);
            });
        });
      });

    it('describes unparsed fields without DA, then parses them and hands the editor its codec, base and policy', async () => {
      const [unparsed] = showRichCell('<p><b>x</b></p>');
      expect(unparsed).to.include({ readOnly: true, value: '' });
      await element._loadRich();
      expect(element._richError).to.equal('');
      expect(showRichCell('<p><b>x</b></p>')[0]).to.include({ readOnly: false, value: '<p><strong>x</strong></p>' });
      const config = bound(element._renderRichControl(richField({ schema: { marks: ['strong', 'link'] } })), '.config');
      expect([...config.policy.allowed]).to.include.members(['strong', 'link', 'body']).and.not.include('em');
      expect(config.site).to.equal(element._richConfig);
    });

    it('reads cells with the site styles and grants the site button variants', async () => {
      await element._loadRich();
      element._richConfig = richConfig([
        { kind: 'style', name: 'eyebrow', value: '[[eyebrow|{text}]]' },
        { kind: 'button', name: 'glass', value: 'em strong' },
      ]);
      const config = bound(element._renderRichControl(richField({ schema: { marks: ['buttons'], styles: ['eyebrow'] } })), '.config');
      expect(config.codec.inspectCell('<p>[[eyebrow|Kick]]</p>').doc.firstChild.attrs.style).to.equal('eyebrow');
      expect([...config.policy.allowed]).to.have.members(['buttons', 'buttons em strong', 'eyebrow', 'body']);
    });

    [
      ['a lossy field read-only with its reason', richField({ readOnly: true, reason: 'Cannot keep this.' }), false],
      ['legacy formatting the policy does not allow as editable',
        richField({ value: '<p><em><strong><a href="/g">Go</a></strong></em></p>', schema: { marks: ['strong'] } }), true],
    ].forEach(([name, value, editor]) => {
      it(`shows ${name}`, async () => {
        await element._loadRich();
        const dom = control(value);
        expect(!!dom.querySelector('ew-rich-text')).to.equal(editor);
        if (value.reason) expect(dom.body.textContent).to.include(value.reason);
      });
    });

    describe('save and acknowledgement', () => {
      const sent = '<p><strong>xy</strong></p>';
      const typed = '<p><strong>xyz</strong></p>';
      const remote = '<p>B from someone else</p>';
      let codec;
      let originalApply;
      let writes;
      let richKey;
      const reply = (write, html, revision = write.request.revision + 1) => {
        const [change] = write.request.changes;
        const next = richCell(revision, html);
        return {
          ...next, reply: next, richAck: { sentKey: change.value, received: codec.inspectCell(html, { source: 'live' }) },
        };
      };
      const settle = () => Array.from({ length: 6 }).reduce((turn) => turn.then(flush), Promise.resolve());
      const richWrites = () => calls.filter(([name, request]) => name === 'applyChanges'
        && request.changes.some((change) => change.type === 'setCellHtml')).length;
      const draft = () => element._session.drafts.get(`${richKey}:value`);
      const editorValue = () => bound(element._renderRichControl(element._fields[0]), '.value');
      // Returns the pending Save wrapped, so awaiting the helper does not wait for the host's reply.
      const start = async (value) => {
        if (value) element._richChange(richKey, value);
        const saving = element._saveRich(richKey);
        await settle();
        return [saving];
      };
      const settleWith = async (saving, outcome) => {
        outcome();
        await saving;
        await settle();
      };

      before(async () => {
        const { loadDaDeps } = await import('../../../tools/block-editor/rich/da-deps.js');
        const { createRichCodec } = await import('../../../tools/block-editor/rich/codec.js');
        codec = createRichCodec(await loadDaDeps());
        originalApply = sdk.actions.applyChanges;
      });

      beforeEach(async () => {
        writes = [];
        sdk.actions.applyChanges = (request) => {
          calls.push(['applyChanges', request]);
          return new Promise((resolve, reject) => { writes.push({ request, resolve, reject }); });
        };
        await element._loadRich();
        [{ key: richKey }] = showRichCell('<p><strong>x</strong></p>');
      });

      afterEach(() => { sdk.actions.applyChanges = originalApply; });

      it('writes nothing while editing and writes the draft once on Save', async () => {
        element._richChange(richKey, sent);
        await settle();
        expect(calls).to.deep.equal([]);
        const [saving] = await start();
        expect(richWrites()).to.equal(1);
        expect(writes[0].request.changes).to.deep.equal([{
          type: 'setCellHtml', target: richTarget, value: sent, styles: [],
        }]);
        await settleWith(saving, () => writes[0].resolve(reply(writes[0], '<p data-prose-index="2"><b>xy</b></p>')));
        expect(draft()).to.equal(undefined);
        expect(element._fieldErrorCode ?? '').to.equal('');
        await start(typed);
        expect(richWrites()).to.equal(2);
      });

      it('lets Save retry at once after a write that certainly did not happen, but not after an ambiguous one', async () => {
        let [saving] = await start(sent);
        await settleWith(saving, () => writes[0].reject(Object.assign(new Error('Rejected'), { code: 'REPLACE_FAILED', unsent: true })));
        expect(draft().unconfirmed).to.equal(undefined);
        [saving] = await start();
        expect(richWrites()).to.equal(2);
        await settleWith(saving, () => writes[1].reject(Object.assign(new Error('Lost'), { code: 'TIMEOUT' })));
        expect(draft().unconfirmed).to.not.equal(undefined);
        await start();
        expect(richWrites()).to.equal(2);
      });

      it('keeps the editor, draft, Save and Discard when the preview stylesheet fails after typing', async () => {
        const sheet = Promise.withResolvers();
        const settings = withPreview(
          richConfig([{ kind: 'preview', value: '/p.css', source: 'https://main--site--org.aem.live/library.json' }]),
          () => sheet.promise,
        );
        element._richConfig = settings;
        element._watchPreview(settings);
        element._richChange(richKey, typed);
        sheet.reject(new Error('offline'));
        await settle();
        const dom = control(element._fields[0]);
        const warning = dom.querySelector('.ew-block-field-warning');
        expect([warning.getAttribute('role'), warning.textContent, dom.querySelector('[role=alert]')]).to.deep.equal([
          'status', previewWarning(settings), null]);
        expect([editorValue(), draft().value, element._richConfig]).to.deep.equal([typed, typed, settings]);
        expect([...dom.querySelectorAll('button')].map((button) => [button.textContent, button.getAttribute('?disabled')]))
          .to.deep.equal([['Save changes', 'false'], ['Discard changes', null]]);
        await start();
        expect(writes[0].request.changes[0].value).to.equal(typed);
        element._discardRich(richKey);
        expect(draft()).to.equal(undefined);
      });

      it('passes a clean live update to the editor without a write', async () => {
        sdk.callback(richCell(2, '<p data-prose-index="1">Remote</p>'));
        await settle();
        expect(editorValue()).to.equal('<p>Remote</p>');
        expect(calls).to.deep.equal([]);
      });

      it('adopts B after acknowledging an older A reply when nothing newer was typed', async () => {
        const [saving] = await start(sent);
        sdk.callback(richCell(3, remote));
        await settleWith(saving, () => writes[0].resolve(reply(writes[0], sent, 2)));
        expect(editorValue()).to.equal(remote);
      });

      it('keeps newer typing over an older A reply and refuses to save it over B', async () => {
        const [saving] = await start(sent);
        element._richChange(richKey, typed);
        sdk.callback(richCell(3, remote));
        await settleWith(saving, () => writes[0].resolve(reply(writes[0], sent, 2)));
        await (await start())[0];
        expect(richWrites()).to.equal(1);
        expect(element._fieldErrorCode).to.equal('STALE_LIVE');
        expect(draft()).to.include({ value: typed });
      });

      [
        ['a malformed reply', (write) => write.resolve(reply(write, '<p><font>xy</font></p>')), true],
        ['a failed write', (write) => write.reject(Object.assign(new Error('The host did not answer.'), { code: 'TIMEOUT' })), false],
      ].forEach(([name, outcome, reason]) => {
        it(`keeps the draft and sends nothing after ${name} until a fresh live snapshot arrives`, async () => {
          await settleWith((await start(sent))[0], () => outcome(writes[0]));
          expect(draft()).to.include({ value: sent });
          if (reason) expect(String(element._fieldError ?? '')).to.not.equal('').and.not.include('font');
          await start();
          expect(richWrites()).to.equal(1);
          if (reason) return;
          sdk.callback(richCell(2, '<p><strong>x</strong></p>'));
          await start();
          expect(richWrites()).to.equal(2);
          expect(writes[1].request.revision).to.equal(2);
        });
      });

      [
        ['the connection changes', () => { element._connection = {}; }],
        ['the field target changes', () => {
          const moved = richCell(2, sent);
          moved.blocks[0].target = { ...blockTarget, index: 11 };
          moved.selectedBlock = moved.blocks[0].target;
          sdk.callback(moved);
        }],
      ].forEach(([name, change]) => {
        it(`drops a queued Save when ${name}`, async () => {
          const [first] = await start(sent);
          element._richChange(richKey, typed);
          const queued = element._saveRich(richKey);
          change();
          await settleWith(Promise.all([first, queued]), () => writes[0].resolve(reply(writes[0], sent)));
          expect(richWrites()).to.equal(1);
        });
      });
    });
  });
});
