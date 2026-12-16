import { linkPair, normalizeBlockName } from './fields.js';
import { getBlockTableHtml } from './library.js';
import { splitTokens } from './schema.js';
import { safeHref } from './rich-html.js';

const fail = (code, message) => Object.assign(new Error(message), { code });
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
// DA's live HTML carries editor-only markup: prose indexes, ProseMirror widgets and collaborators'
// cursor and selection decorations. None of it is content, so it is dropped before anything reads it.
const cleanLive = (doc) => {
  doc.querySelectorAll('.ProseMirror-yjs-cursor, .ProseMirror-trailingBreak, .ProseMirror-separator')
    .forEach((element) => element.remove());
  doc.querySelectorAll('span.ProseMirror-yjs-selection').forEach((span) => span.replaceWith(...span.childNodes));
  doc.querySelectorAll('.ProseMirror-yjs-selection').forEach((element) => {
    element.removeAttribute('class');
    element.removeAttribute('style');
  });
  doc.querySelectorAll('[data-prose-index]').forEach((element) => element.removeAttribute('data-prose-index'));
  return doc;
};
const parseLive = (html) => cleanLive(parse(html));
const text = (value) => value.replace(/\s+/g, ' ').trim();
const targetFor = (index, extra = {}) => ({ attribute: 'source-block', index, ...extra });
const sourceRows = new WeakMap();
const sourceCells = new WeakMap();
// The DA parser and ProseMirror load only when a rich text cell is written.
const loadRichCodec = async (styles) => {
  const { loadRichCodecs } = await import('./rich/codec.js');
  return (await loadRichCodecs())(styles);
};
export const IMAGE_FILE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};
export const MAX_IMAGE_BYTES = 20_000_000;

function validateImageUrl(src) {
  if (typeof src !== 'string' || !/^(https?:\/\/|\.\/media_)/.test(src)) {
    throw fail('INVALID_IMAGE', 'The image must have an HTTP(S) or media-bus URL.');
  }
  let url;
  try { url = new URL(src, 'https://example.invalid/'); } catch {
    throw fail('INVALID_IMAGE', 'The upload did not return a valid image URL.');
  }
  if (url.username || url.password) throw fail('INVALID_IMAGE', 'Image URLs cannot contain credentials.');
}

function contentFields(cell) {
  if (!cell.children.length) return [cell];
  return [...cell.children].flatMap((element) => (
    element.tagName === 'BLOCKQUOTE' ? [...element.children] : [element]
  ));
}

const dropsText = (cell) => !!cell.children.length && [cell, ...cell.querySelectorAll(':scope > blockquote')]
  .some((node) => [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim()));

function textContainer(element) {
  const child = element.firstElementChild;
  let container = element.matches('li') && element.children.length === 1 && child.matches('p')
    && text(element.textContent) === text(child.textContent) ? child : element;
  while (container.children.length === 1) {
    const formatted = container.firstElementChild;
    if (!formatted.matches('strong, b, em, i, u, s, strike, del, ins, code, sub, sup, mark, small, span')
      || [...container.childNodes].some((node) => node !== formatted && node.textContent.trim())) break;
    container = formatted;
  }
  return container;
}

const DECORATOR_TAGS = 'strong, b, em, i';
// Innermost first: `em strong` is stored as <em><strong><a>.
const BUTTON_WRAPPERS = new Map([['', []], ['strong', ['strong']], ['em', ['em']], ['em strong', ['strong', 'em']]]);
const isBareDecorator = (node) => node?.nodeType === Node.ELEMENT_NODE && node.matches(DECORATOR_TAGS)
  && !node.attributes.length;
const isTextOrBreak = (node) => node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR';
const contentOf = (node) => [...node.childNodes]
  .filter((child) => child.nodeType !== Node.TEXT_NODE || child.textContent.trim());
const onlyChild = (node) => {
  const children = contentOf(node);
  return children.length === 1 ? children[0] : null;
};

// Bare decorators from `node` up to `root`, each the only content of its parent; `null` if anything else is there.
function wrappersOutside(node, root) {
  const parent = node.parentElement;
  if (onlyChild(parent) !== node) return null;
  if (parent === root) return [];
  const rest = isBareDecorator(parent) ? wrappersOutside(parent, root) : null;
  return rest && [parent, ...rest];
}

// Bare decorators nested inside `node` down to its text; `null` if anything else is there.
function wrappersInside(node) {
  if (!node.children.length || contentOf(node).every(isTextOrBreak)) return [];
  const child = onlyChild(node);
  const rest = isBareDecorator(child) ? wrappersInside(child) : null;
  return rest && [child, ...rest];
}

// The bare decorators around a paragraph's only link, outside it or inside it around its text, which make it
// a button. `null` when anything else is in the way.
function linkDecorators(element, link) {
  const outer = element.matches('p') ? wrappersOutside(link, element) : null;
  const inner = outer && wrappersInside(link);
  return inner && [...outer, ...inner];
}

const BUTTON_MARKS = [['em', 'em, i'], ['strong', 'strong, b']];

// A link's href and stored pair, plus its button style when bare decorators make it a button.
function describeLink(element, link, readOnly) {
  const href = link.getAttribute('href') || '';
  const decorators = readOnly ? null : linkDecorators(element, link);
  if (!decorators) return { href, linkValue: linkPair(href) };
  const buttonStyle = BUTTON_MARKS.filter(([, tags]) => decorators.some((node) => node.matches(tags)))
    .map(([mark]) => mark).join(' ');
  return { href, linkValue: linkPair(href, buttonStyle), buttonStyle };
}

function describeField(element, target) {
  const images = element.matches('img') ? [element] : [...element.querySelectorAll('img')];
  if (images.length) {
    return {
      type: 'image',
      tagName: element.tagName,
      value: images[0].getAttribute('src') || '',
      alt: images[0].alt,
      target,
      readOnly: images.length !== 1 || !!element.textContent.trim(),
    };
  }
  if (element.matches('ul, ol')) {
    return {
      type: 'list',
      tagName: element.tagName,
      target,
      readOnly: [...element.children].some((item) => !item.matches('li')),
      items: [...element.children].map((item, itemIndex) => describeField(item, { ...target, itemIndex })),
    };
  }
  const container = textContainer(element);
  const links = container.matches('a') ? [container] : [...container.querySelectorAll('a')];
  const link = links.length === 1 ? links[0] : null;
  const editable = textContainer(link || container);
  const readOnly = links.length > 1 || [...editable.children].some((child) => child.tagName !== 'BR')
    || (!!link && text(container.textContent) !== text(link.textContent));
  return {
    type: 'text',
    tagName: element.tagName,
    value: [...editable.childNodes].map((node) => (node.nodeName === 'BR' ? '\n' : node.textContent)).join(''),
    ...(link && describeLink(element, link, readOnly)),
    multiline: !!editable.querySelector('br'),
    target,
    readOnly,
  };
}

export function describeBlock({ html, index = 0 }) {
  const doc = parse(html);
  const table = doc.querySelector('table');
  if (!table || !table.rows.length) throw fail('INVALID_BLOCK', 'A block table is required.');
  const header = text(table.rows[0].textContent);
  const match = header.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const name = match?.[1] || header;
  const variant = match?.[2] || '';
  const target = targetFor(index);
  const rows = [...table.rows].slice(1).map((row, rowIndex) => ({
    // Rich cells stay unparsed here: the codec reads `html` only once a rich field needs it.
    cells: [...row.cells].map((cell, cellIndex) => ({
      colspan: cell.colSpan,
      rowspan: cell.rowSpan,
      fields: contentFields(cell).map((element, fieldIndex) => ({
        ...describeField(element, { ...target, rowIndex, cellIndex, fieldIndex }),
        ...(dropsText(cell) ? { partial: true } : {}),
      })),
      html: cell.innerHTML,
      richTarget: { ...target, rowIndex, cellIndex },
    })),
  }));
  rows.forEach((row) => {
    if (row.cells.length !== 2) return;
    const [key, value] = row.cells;
    if (key.fields.length === 1 && value.fields.length === 1
      && key.fields[0].type === 'text' && value.fields[0].type === 'text') {
      value.fields[0].optionKey = key.fields[0].value;
    }
  });
  return { name, variant, target, rows };
}

function sourceBlocks(doc) {
  return [...doc.querySelectorAll('main > div > div[class], main > div > table')]
    .filter((element) => !element.matches('.metadata, .section-metadata, .da-metadata, .library-metadata'));
}

function blockTable(element) {
  if (element.tagName === 'TABLE') return element.cloneNode(true);
  const table = getBlockTableHtml(element);
  [...table.rows].slice(1).forEach((row, index) => {
    const source = element.children[index];
    sourceRows.set(row, source);
    [...row.cells].forEach((cell, cellIndex) => sourceCells.set(cell, source.children[cellIndex]));
  });
  return table;
}

function fieldElement(table, target) {
  const cell = table.rows[target.rowIndex + 1]?.cells[target.cellIndex];
  const field = cell && contentFields(cell)[target.fieldIndex];
  return target.itemIndex === undefined ? field : field?.children[target.itemIndex];
}

function replaceText(element, value) {
  const written = String(value);
  // A bare cell holding a <br> would read back as only the <br>, so multiline text gets its own paragraph.
  const container = element.matches('td, th') && written.includes('\n') ? document.createElement('p') : element;
  container.replaceChildren();
  written.split('\n').forEach((line, index) => {
    if (index) container.append(document.createElement('br'));
    container.append(document.createTextNode(line));
  });
  if (container !== element) element.replaceChildren(container);
}

function applyChange(table, change, codec, richValue) {
  const { target } = change;
  const row = table.rows[change.rowIndex + 1];
  if (change.type === 'setBlockVariant') {
    const { name } = describeBlock({ html: table.outerHTML });
    table.rows[0].cells[0].textContent = change.value ? `${name} (${change.value})` : name;
    return;
  }
  if (change.type === 'appendBlockRow') {
    const template = parse(`<table>${change.html}</table>`).querySelector('tr');
    if (!template) throw fail('INVALID_CHANGE', 'Missing template row.');
    table.tBodies[0].append(template);
    return;
  }
  if (change.type === 'deleteBlockRow') {
    if (!row || table.rows.length <= 2) throw fail('INVALID_CHANGE', 'At least one block item must remain.');
    row.remove();
    return;
  }
  if (change.type === 'moveBlockRow') {
    const rows = [...table.rows].slice(1);
    const moved = rows.splice(change.from, 1)[0];
    if (!moved || change.to < 0 || change.to > rows.length) throw fail('INVALID_CHANGE', 'Invalid row destination.');
    rows.splice(change.to, 0, moved);
    rows.forEach((entry) => table.tBodies[0].append(entry));
    return;
  }
  if (change.type === 'setCellHtml') {
    // The cell itself was audited from the host's raw HTML before this write began.
    const cell = table.rows[target.rowIndex + 1].cells[target.cellIndex];
    if (!richValue.ok) throw fail('INVALID_CHANGE', 'The rich text value is not one this field can store.');
    cell.replaceChildren(codec.fragment(richValue.doc, cell.ownerDocument));
    return;
  }
  const element = fieldElement(table, target);
  if (!element) throw fail('INVALID_CHANGE', 'The field is no longer available.');
  const descriptor = describeField(element, target);
  if (descriptor.readOnly) throw fail('READ_ONLY', 'This rich or unsupported field cannot be edited safely.');
  if (change.type === 'setImage' && descriptor.type === 'image') {
    validateImageUrl(change.src);
    const image = element.matches('img') ? element : element.querySelector('img');
    image.setAttribute('src', change.src);
    ['srcset', 'sizes', 'width', 'height'].forEach((attribute) => image.removeAttribute(attribute));
    image.closest('picture')?.querySelectorAll('source').forEach((source) => {
      source.setAttribute('srcset', change.src);
      source.removeAttribute('sizes');
      source.removeAttribute('type');
    });
  } else if (change.type === 'setText' && descriptor.type === 'text') {
    replaceText(textContainer(element.matches('a') ? element : element.querySelector('a') || element), change.value);
  } else if (change.type === 'setLink' && descriptor.href !== undefined) {
    const { buttonStyle } = change;
    if (!safeHref(change.href) || (buttonStyle !== undefined
      && (descriptor.buttonStyle === undefined || !BUTTON_WRAPPERS.has(buttonStyle)))) {
      throw fail('INVALID_CHANGE', 'Unsupported link destination or button style.');
    }
    const link = element.matches('a') ? element : element.querySelector('a');
    link.setAttribute('href', change.href);
    if (buttonStyle !== undefined && buttonStyle !== descriptor.buttonStyle) {
      linkDecorators(element, link).forEach((node) => node.replaceWith(...node.childNodes));
      const slot = link.ownerDocument.createTextNode('');
      link.replaceWith(BUTTON_WRAPPERS.get(buttonStyle).reduce((inner, tag) => {
        const wrapper = link.ownerDocument.createElement(tag);
        wrapper.append(inner);
        return wrapper;
      }, slot));
      slot.replaceWith(link);
    }
  } else if (change.type === 'changeList' && descriptor.type === 'list') {
    const items = [...element.children];
    if (change.from === null) {
      const item = document.createElement('li');
      item.textContent = typeof change.value === 'string' && change.value.trim() ? change.value : 'New item';
      element.append(item);
    } else {
      const moved = items.splice(change.from, 1)[0];
      if (!moved || (change.to === null && !items.length)) throw fail('INVALID_CHANGE', 'Invalid list change.');
      if (change.to !== null) {
        if (change.to < 0 || change.to > items.length) throw fail('INVALID_CHANGE', 'Invalid list destination.');
        items.splice(change.to, 0, moved);
      }
      element.replaceChildren(...items);
    }
  } else throw fail('INVALID_CHANGE', `Unsupported change: ${change.type}`);
}

function writeTable(element, table, change) {
  if (element.tagName === 'TABLE') {
    element.replaceWith(table);
    return table;
  }
  if (change.type === 'setCellHtml') {
    // Patch only the source cell so the rest of the block keeps its markup and whitespace.
    const cell = table.rows[change.target.rowIndex + 1].cells[change.target.cellIndex];
    const nodes = [...cell.childNodes].map((node) => element.ownerDocument.importNode(node, true));
    sourceCells.get(cell).replaceChildren(...nodes);
    return element;
  }
  if (change.type === 'setBlockVariant') {
    const { name, variant } = describeBlock({ html: table.outerHTML });
    element.className = [
      normalizeBlockName(name).replaceAll(' ', '-'),
      // One class per token with inner spaces hyphenated, like EDS: `Columns (fullsize center)` → `fullsize-center`.
      ...splitTokens(variant).map((token) => token.replace(/\s+/g, '-')),
    ].join(' ');
  }
  element.replaceChildren(...[...table.rows].slice(1).map((row) => {
    const div = sourceRows.get(row)?.cloneNode(false) || document.createElement('div');
    [...row.cells].forEach((cell) => {
      const column = sourceCells.get(cell)?.cloneNode(false) || document.createElement('div');
      column.innerHTML = cell.innerHTML;
      div.append(column);
    });
    return div;
  }));
  return element;
}

export function createDocumentActions(sdk, { admin = 'https://admin.da.live', onSnapshot } = {}) {
  const {
    org, site, repo, path, ref = 'main',
  } = { ...sdk.project, ...sdk.context };
  const siteName = site || repo;
  if (!org || !siteName || !path) throw fail('NO_DOCUMENT', 'The SDK did not supply org, site and document path.');
  const pathname = `/${path.replace(/^\/+/, '')}`;
  if (!pathname.endsWith('.html') && /\.[^/]+$/.test(pathname)) throw fail('NO_DOCUMENT', 'Only HTML documents can be edited.');
  const documentId = `/${org}/${siteName}${pathname.endsWith('.html') ? pathname : `${pathname}.html`}`;
  const previewOrigin = `https://${ref === 'local' ? 'main' : ref}--${siteName}--${org}.aem.live`;
  let live;
  let busy = false;
  let disposed = false;
  let siteType;
  const isHlx6 = () => {
    siteType ??= sdk.actions.daFetch(`https://admin.hlx.page/ping/${org}/${siteName}`)
      .then((response) => {
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to detect site type: ${response.status}`);
        return response.headers.has('x-api-upgrade-available');
      }).catch((error) => { siteType = undefined; throw error; });
    return siteType;
  };
  const base = `${previewOrigin}${pathname}`;
  // Fields read the cleaned document; rich cells keep the host's raw cell HTML for the codec to clean.
  const describeLive = (html) => {
    const rawDoc = parse(html);
    const doc = cleanLive(rawDoc.cloneNode(true));
    if (!doc.querySelector('main')) throw fail('INVALID_LIVE', 'The live document has no main content.');
    const elements = sourceBlocks(doc);
    const raw = sourceBlocks(rawDoc);
    const blocks = elements.map((element, blockIndex) => {
      const block = describeBlock({ html: blockTable(element).outerHTML, index: blockIndex });
      const rawRows = [...blockTable(raw[blockIndex]).rows].slice(1);
      block.rows.forEach((row, rowIndex) => row.cells.forEach((cell, cellIndex) => {
        cell.html = rawRows[rowIndex]?.cells[cellIndex]?.innerHTML ?? cell.html;
        cell.fields.forEach((field) => {
          if (field.type === 'image' && field.value) {
            const src = field.value.startsWith('./media') ? field.value.slice(1) : field.value;
            field.previewSrc = new URL(src, base).href;
          }
        });
      }));
      return block;
    });
    return {
      html, blocks, raw, signatures: elements.map((element) => element.outerHTML),
    };
  };
  const snapshotOf = (state) => ({
    documentId,
    revision: state.html,
    html: state.html,
    liveBlockSignature: state.signatures[state.index] ?? null,
    editable: state.editable,
    blocks: state.blocks,
    selectedBlock: state.blocks[state.index] ? targetFor(state.index) : null,
  });
  const publish = () => {
    if (disposed || !live) return null;
    const snapshot = snapshotOf(live);
    onSnapshot?.(snapshot);
    return snapshot;
  };
  const rawCell = (state, { rowIndex, cellIndex }) => {
    const block = state.raw[state.index];
    return block && blockTable(block).rows[rowIndex + 1]?.cells[cellIndex];
  };
  // What the host returned for a rich write, read from that exact reply rather than the latest live document.
  const richAck = (codec, change, sent, reply) => {
    const cell = rawCell(reply, change.target);
    return { sentKey: sent.key, received: cell ? codec.inspectCell(cell, { source: 'live' }) : { ok: false } };
  };
  // The document-wide cleanup above drops every class and style on a selection host, so the rich cell is
  // first audited from the host's raw HTML with the codec's own, narrower live cleanup.
  const auditRawCell = (codec, change) => {
    const cell = rawCell(live, change.target);
    if (!cell) throw fail('INVALID_CHANGE', 'The field is no longer available.');
    if (!codec.inspectCell(cell, { source: 'live' }).ok) {
      throw fail('READ_ONLY', 'This cell has content the rich text editor cannot preserve.');
    }
  };
  const assertLiveTarget = (request) => {
    if (!live || live.index === null || !live.blocks[live.index]
      || !request.changes?.length || request.changes.some((change) => (
        change.target?.attribute !== 'source-block' || change.target.index !== live.index
      ))) throw fail('WRONG_SELECTION', 'The selected canvas block changed. Select the intended block again.');
    if (!request.liveBlockSignature || request.liveBlockSignature !== live.signatures[live.index]) {
      throw fail('STALE_LIVE', 'The live block changed while editing. Review your draft before saving.');
    }
  };
  const assertRequest = (request) => {
    if (disposed || request.documentId !== documentId) throw fail('WRONG_DOCUMENT', 'The document changed.');
    if (!live || request.revision !== live.html) throw fail('STALE_LIVE', 'The live document changed. Review your draft before saving.');
    if (!live.editable) throw fail('READ_ONLY', 'The editor is read-only.');
    if (sdk.capabilities?.sendHTMLReplace !== 1 || typeof sdk.actions.sendHTML !== 'function') {
      throw fail('UNSUPPORTED', 'The host does not support live HTML replacement.');
    }
    assertLiveTarget(request);
  };
  return {
    ...sdk.actions,
    dispose() { disposed = true; },
    describeBlock: async (request) => describeBlock(request),
    getEditorConfig: async () => {
      if (await isHlx6()) {
        const response = await sdk.actions.daFetch(`https://api.aem.live/${org}/sites/${siteName}/config.json`);
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to load library configuration: ${response.status}`);
        const siteConfig = await response.json();
        const editorConfig = siteConfig.editor?.da || {};
        const config = { ...editorConfig, library: { data: editorConfig.library || [] } };
        return { configs: [config], hasAemAssets: false };
      }
      const configs = await Promise.all([`/${org}`, `/${org}/${siteName}`].map(async (configPath) => {
        const response = await sdk.actions.daFetch(`${admin}/config${configPath}`);
        if (response.status === 404 || (response.status === 403 && configPath === `/${org}`)) return null;
        if (!response.ok) throw fail('CONFIG_FAILED', `Unable to load library configuration: ${response.status}`);
        return response.json();
      }));
      return { configs: configs.filter(Boolean), hasAemAssets: false };
    },
    receiveLiveDocument({ html, selection, editable = true }, described = null) {
      if (disposed) return null;
      const index = selection?.blockIndex;
      if (typeof html !== 'string' || typeof editable !== 'boolean'
        || (index !== null && (!Number.isSafeInteger(index) || index < 0))) {
        throw fail('INVALID_LIVE', 'The host did not provide a valid live document and block selection.');
      }
      if (!live || live.html !== html) live = described ?? describeLive(html);
      live.index = index;
      live.editable = editable;
      return publish();
    },
    async uploadImage(request, file) {
      if (busy) throw fail('BUSY', 'Wait for the current document operation.');
      const change = { type: 'setImage', target: request.target };
      const guarded = { ...request, changes: [change] };
      assertRequest(guarded);
      const element = sourceBlocks(parseLive(live.html))[live.index];
      const field = fieldElement(blockTable(element), request.target);
      const descriptor = field && describeField(field, request.target);
      if (descriptor?.type !== 'image' || descriptor.readOnly) {
        throw fail('READ_ONLY', 'Select a single image field before uploading.');
      }
      if (!(file instanceof File) || !file.size) throw fail('INVALID_FILE', 'Choose a non-empty image file.');
      const extension = file.name.split('.').pop();
      const type = IMAGE_FILE_TYPES[extension.toLowerCase()];
      if (typeof type !== 'string' || (file.type && file.type !== type) || /[/\\]/.test(file.name)
        || [...file.name].some((character) => character.charCodeAt(0) < 32)) {
        throw fail('INVALID_FILE', 'Choose a PNG, JPEG, GIF or SVG image.');
      }
      if (file.size > MAX_IMAGE_BYTES) throw fail('IMAGE_TOO_LARGE', 'Max image size allowed is 20 MB.');
      const folder = pathname.slice(0, pathname.lastIndexOf('/'));
      const name = pathname.slice(pathname.lastIndexOf('/') + 1).replace(/\.html$/, '');
      // A replacement must not overwrite an asset still used by other images.
      const filename = `${file.name.slice(0, -extension.length - 1)}-${crypto.randomUUID()}.${extension}`;
      const url = `${admin}/source/${org}/${siteName}${folder}/.${name}/${encodeURIComponent(filename)}`;
      const body = new FormData();
      body.append('data', new Blob([file], { type }), filename);
      busy = true;
      try {
        const response = await sdk.actions.daFetch(url, { method: 'POST', body });
        if (!response.ok) throw fail('UPLOAD_FAILED', `Unable to upload image: ${response.status}`);
        const result = await response.json();
        assertRequest(guarded);
        const src = result?.source?.contentUrl;
        validateImageUrl(src);
        return { src };
      } finally { busy = false; }
    },
    async applyChanges(request) {
      if (busy) throw fail('BUSY', 'Wait for the current document operation.');
      // Errors before sendHTML, and an explicit host rejection, certainly wrote nothing.
      let sending = false;
      try {
        assertRequest(request);
        // One rich value per write: each is audited and acknowledged on its own.
        if (request.changes.filter((change) => change.type === 'setCellHtml').length > 1) {
          throw fail('INVALID_CHANGE', 'Save one rich text field at a time.');
        }
      } catch (error) { throw Object.assign(error, { unsent: true }); }
      busy = true;
      try {
        const rich = request.changes.find((change) => change.type === 'setCellHtml');
        const codec = rich ? await loadRichCodec(rich.styles ?? []) : null;
        if (codec) assertRequest(request);
        const expected = { html: live.html, blockIndex: live.index };
        if (rich) auditRawCell(codec, rich);
        const sent = rich && codec.inspectCell(rich.value);
        const doc = parseLive(live.html);
        const elements = sourceBlocks(doc);
        let element = elements[live.index];
        request.changes.forEach((change) => {
          const table = blockTable(element);
          applyChange(table, change, codec, sent);
          element = writeTable(element, table, change);
        });
        sending = true;
        const result = await sdk.actions.sendHTML(element.outerHTML, { replace: true, expected });
        if (disposed) throw fail('WRONG_DOCUMENT', 'The extension was closed.');
        if (!result?.ok) {
          const message = result?.message || 'Unable to replace the live block.';
          throw Object.assign(fail(result?.error || 'REPLACE_FAILED', message), { unsent: true });
        }
        if (typeof result.html !== 'string' || !result.selection) {
          throw fail('INVALID_RESPONSE', 'The host did not return the updated live document.');
        }
        const described = describeLive(result.html);
        // What the host stored for this write, which a newer live document may already have replaced.
        const reply = { ...described, index: result.selection.blockIndex, editable: result.editable ?? true };
        const ack = rich && richAck(codec, rich, sent, reply);
        if (live.html === expected.html || live.html === result.html) {
          this.receiveLiveDocument(result, described);
        }
        const snapshot = { ...publish(), reply: snapshotOf(reply) };
        return ack ? { ...snapshot, richAck: ack } : snapshot;
      } catch (error) {
        if (!sending) error.unsent = true;
        throw error;
      } finally { busy = false; }
    },
  };
}
