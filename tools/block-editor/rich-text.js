// Reports canonical cell HTML in `ew-rich-text-change` events; saving is the sidebar's job.
import { LitElement, html, nothing } from 'da-lit';
import { safeHref } from './rich-html.js';
import { loadDaDeps } from './rich/da-deps.js';
import { editorViewProps } from './rich/schema.js';
import { policyPlugin, uses } from './rich/policy.js';
import {
  handleRichTextInput, insideDenied, markState, toggleDecorator,
} from './rich/marks.js';
import { readClipboard } from './rich/paste.js';
import {
  addButton, buttonAt, editButton, linkAt, removeLink, setLink,
} from './rich/links.js';

const sheet = new CSSStyleSheet();
const response = await fetch(String(new URL('./rich-text.css', import.meta.url)));
if (!response.ok) throw new Error('Unable to load rich text styles.');
await sheet.replace(await response.text());

const { wrapper } = await loadDaDeps();
const {
  EditorState, EditorView, TextSelection, baseKeymap, keymap, liftListItem, setBlockType, sinkListItem,
  splitListItem, wrapInList,
} = wrapper;

const ICONS = new URL('./img/icons/', import.meta.url);
const icon = (name) => html`<svg aria-hidden="true" viewBox="0 0 20 20"><use href="${ICONS}rt-${name}-20.svg#icon"></use></svg>`;
const DECORATOR_ICONS = { strong: 'bold', em: 'italic' };
const SEPARATOR = html`<span class="ew-rich-text-separator" aria-hidden="true"></span>`;

const LINK_HELP = 'Enter an http(s), mailto or tel link, or a relative link on this site.';
const LEGACY_NOTICE = 'Some formatting here is not offered in this field. You can keep or remove it, but not extend it.';
const REFUSED_NOTICE = 'That change was not made: this field does not allow that formatting.';
const HEADING_STYLES = [1, 2, 3, 4, 5, 6].map((level) => [`h${level}`, { label: `Heading ${level}`, level }]);
let instances = 0;
let epochs = 0;

const styleOf = (block) => (block?.type.name === 'heading' ? `h${block.attrs.level}` : block?.attrs.style || 'body');

function inList(state, type) {
  const { $from } = state.selection;
  return Array.from({ length: $from.depth }, (_, index) => $from.node(index + 1)).some((node) => node.type === type);
}

// A command whose transaction starts the new block or line with no carried-over marks.
const withoutStoredMarks = (command) => (state, dispatch, view) => command(
  state,
  dispatch && ((tr) => dispatch(tr.setStoredMarks(null))),
  view,
);

const hardBreak = (state, dispatch) => {
  const tr = state.tr.replaceSelectionWith(state.schema.nodes.hard_break.create(), false);
  dispatch?.(tr.setStoredMarks(null).scrollIntoView());
  return true;
};

export class EwRichText extends LitElement {
  static properties = {
    config: { attribute: false },
    disabled: { type: Boolean },
  };

  constructor() {
    super();
    instances += 1;
    this._id = `ew-rich-text-${instances}`;
    this._undo = [];
    this._redo = [];
    this._notice = '';
  }

  get value() { return this._value; }

  set value(value) {
    if (value === this._value) return;
    if (this._composing) this._pendingBase ??= this._key;
    this._value = value;
    if (this._view) this._adopt();
    else this._readOnly = false;
    this.requestUpdate();
  }

  // The value the document was built from while a newer one waits for composition to end.
  get pendingBase() { return this._pendingBase; }

  connectedCallback() {
    super.connectedCallback();
    this.requestUpdate();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._destroy();
  }

  get _policy() { return this.config.policy; }

  // The site's rich text settings (see rich-config.js).
  get _site() { return this.config.site; }

  get _styles() {
    return new Map([...HEADING_STYLES, ...this._site.styles.map(({ name, label }) => [name, { label }])]);
  }

  _destroy() {
    this._view?.destroy();
    this._view = null;
    clearTimeout(this._adoptTimer);
  }

  _resetHistory() {
    this._undo = [];
    this._redo = [];
    this._form = null;
    this._formError = '';
    this._pastePending = null;
  }

  _createPlugins(schema) {
    const ctx = this._ctx;
    const { list_item: item } = schema.nodes;
    const undo = () => this._history(this._undo, this._redo);
    const redo = () => this._history(this._redo, this._undo);
    epochs += 1;
    return [
      policyPlugin(this._policy, epochs),
      keymap({
        Enter: withoutStoredMarks(splitListItem(item)),
        'Shift-Enter': hardBreak,
        Tab: sinkListItem(item),
        'Shift-Tab': liftListItem(item),
        'Mod-z': undo,
        'Mod-y': redo,
        'Shift-Mod-z': redo,
        'Mod-b': toggleDecorator(schema.marks.strong, ctx),
        'Mod-i': toggleDecorator(schema.marks.em, ctx),
      }),
      keymap({ ...baseKeymap, Enter: withoutStoredMarks(baseKeymap.Enter) }),
    ];
  }

  _legacyNotice(doc) {
    return uses(doc).some((use) => !this._policy.allowed.has(use.capability)) ? LEGACY_NOTICE : '';
  }

  _refuse() {
    this._notice = REFUSED_NOTICE;
    this.requestUpdate();
  }

  _mount() {
    const surface = this.shadowRoot.querySelector('.ew-rich-text-surface');
    const parsed = this.config.codec.inspectCell(this._value ?? '');
    this._readOnly = !parsed.ok;
    if (!surface || !parsed.ok) return;
    this._ctx = { ...this.config.codec.context, policy: this._policy, notice: () => this._refuse() };
    this._key = parsed.key;
    this._value = parsed.key;
    this._plugins = this._createPlugins(this._ctx.schema);
    this._notice = this._legacyNotice(parsed.doc);
    surface.replaceChildren();
    this._view = new EditorView(surface, {
      ...editorViewProps({ wrapper, buttons: this._site.buttons }),
      state: EditorState.create({ doc: parsed.doc, plugins: this._plugins }),
      editable: () => !this.disabled,
      attributes: {
        class: 'ew-rich-text-input',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': this.config.label,
        'aria-describedby': this.config.description.map((_, index) => `${this._id}-description-${index}`).join(' '),
      },
      dispatchTransaction: (tr) => this._dispatch(tr),
      handleTextInput: handleRichTextInput(this._ctx),
      handleDOMEvents: {
        paste: (view, event) => this._paste(event),
        drop: (view, event) => this._drop(view, event),
        compositionstart: () => { this._composing = true; return false; },
        compositionend: () => {
          this._composing = false;
          if (this._adoptPending) this._adoptTimer = setTimeout(() => this._adopt());
          return false;
        },
      },
    });
    // The first render ran without a view; render again so the toolbar reflects its state.
    this.requestUpdate();
  }

  // Adopts a value from outside: an equivalent value keeps the view; anything else replaces the state
  // without an edit, history or event.
  _adopt() {
    this._adoptPending = this._composing;
    if (this._composing || !this._view) return undefined;
    this._pendingBase = undefined;
    const parsed = this.config.codec.inspectCell(this._value ?? '');
    if (!parsed.ok) return this._becomeReadOnly();
    return parsed.key === this._key ? undefined : this._replaceDoc(parsed);
  }

  _becomeReadOnly() {
    this._destroy();
    this._readOnly = true;
    this.requestUpdate();
  }

  _replaceDoc({ doc, key }) {
    const view = this._view;
    const focused = view.hasFocus();
    const { anchor, head } = view.state.selection;
    const state = EditorState.create({ doc, plugins: this._plugins });
    // Both ends are clamped into the new document and kept in their order, so a range stays a range.
    const clamp = (pos) => state.doc.resolve(Math.min(pos, state.doc.content.size));
    view.updateState(state.apply(state.tr.setSelection(TextSelection.between(clamp(anchor), clamp(head), -1))));
    this._key = key;
    this._value = key;
    this._notice = this._legacyNotice(doc);
    this._resetHistory();
    if (focused) view.focus();
    this.requestUpdate();
  }

  _dispatch(tr) {
    const before = this._view.state;
    const { state, transactions } = before.applyTransaction(tr);
    if (!transactions.length) return this._refuse();
    if (state.doc === before.doc) return this._show(state);
    return this.disabled ? undefined : this._change(before, state);
  }

  _show(state) {
    this._view.updateState(state);
    this.requestUpdate();
  }

  _change(before, state) {
    const key = this._serialize(state.doc);
    if (key === null) return this._refuse();
    this._view.updateState(state);
    this._undo.push(before);
    this._redo = [];
    return this._emit(key, state.doc);
  }

  // The codec throws on a document it cannot store without loss.
  _serialize(doc) {
    try {
      return this.config.codec.serializeCell(doc);
    } catch {
      return null;
    }
  }

  _history(from, to) {
    const state = from.pop();
    if (!state || this.disabled) return false;
    to.push(this._view.state);
    this._view.updateState(state);
    this._emit(this.config.codec.serializeCell(state.doc), state.doc);
    return true;
  }

  _emit(key, doc) {
    this._notice = this._legacyNotice(doc);
    this.requestUpdate();
    if (key === this._key) return;
    this._key = key;
    this._value = key;
    this.dispatchEvent(new CustomEvent('ew-rich-text-change', { detail: key }));
  }

  // Pasted or dropped content follows the typing rule: it cannot land inside formatting the field
  // does not allow, which would split that formatting or extend it.
  _insert(slice, at) {
    if (!slice.size) return;
    const { state } = this._view;
    const { from, to } = at === undefined ? state.selection : { from: at, to: at };
    if (insideDenied(state, from, to, this._ctx)) {
      this._refuse();
      return;
    }
    const tr = at === undefined ? state.tr : state.tr.setSelection(TextSelection.create(state.doc, at));
    this._view.dispatch(tr.replaceSelection(slice).scrollIntoView());
  }

  _read(data) {
    return readClipboard({ html: data.getData('text/html'), text: data.getData('text/plain') }, this._ctx);
  }

  _paste(event) {
    event.preventDefault();
    if (this.disabled) return true;
    this._admit(this._read(event.clipboardData));
    return true;
  }

  // Relative links are never pasted or dropped as links, and their loss needs the author's consent first.
  _admit({ slice, relativeLinks }, at) {
    if (!relativeLinks) return this._insert(slice, at);
    this._pastePending = { slice, at, doc: this._view.state.doc };
    return this.requestUpdate();
  }

  _settlePaste(accept) {
    const pending = this._pastePending;
    this._pastePending = null;
    if (accept) this._acceptPaste(pending);
    this.requestUpdate();
    this._view.focus();
  }

  _acceptPaste({ slice, at, doc }) {
    // A drop position is only meaningful in the document it was measured in.
    if (at !== undefined && doc !== this._view.state.doc) return this._refuse();
    return this._insert(slice, at);
  }

  _drop(view, event) {
    event.preventDefault();
    const target = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (this.disabled || !target) return true;
    this._admit(this._read(event.dataTransfer), target.pos);
    return true;
  }

  _command(command) {
    command(this._view.state, (tr) => this._view.dispatch(tr));
    this._view.focus();
  }

  _toggleList(type) {
    const { list_item: item } = this._ctx.schema.nodes;
    this._command(inList(this._view.state, type) ? liftListItem(item) : wrapInList(type));
  }

  _setStyle(event) {
    const { value } = event.target;
    const { heading, paragraph } = this._ctx.schema.nodes;
    const level = this._styles.get(value)?.level;
    this._command(level
      ? setBlockType(heading, { level })
      : setBlockType(paragraph, { style: value === 'body' ? null : value }));
  }

  _openForm(type, opener) {
    const { state } = this._view;
    const button = type === 'edit-button' ? buttonAt(state) : null;
    const link = type === 'button' ? null : button?.link ?? linkAt(state)?.link;
    this._form = {
      type: type === 'link' ? 'link' : 'button',
      edit: !!button,
      href: link?.attrs.href ?? '',
      label: button?.label ?? '',
      variant: button?.variant ?? this._site.buttons[0].marks,
    };
    this._formError = '';
    this._formOpener = opener;
    this._focusForm = true;
    this.requestUpdate();
  }

  // Escape returns focus to the toolbar button that opened the panel; otherwise focus goes to the text.
  _closeForm(toOpener = false) {
    this._form = null;
    this._formError = '';
    if (toOpener) {
      this._tool = this._formOpener;
      this._focusTool = true;
    }
    this.requestUpdate();
    if (!toOpener) this._view.focus();
  }

  _formKey(event) {
    if (event.key !== 'Escape') return;
    // Escape belongs to the panel: nothing outside it should also react.
    event.preventDefault();
    event.stopPropagation();
    this._closeForm(true);
  }

  _submitForm(event) {
    event.preventDefault();
    const { elements } = event.currentTarget;
    const { type, edit } = this._form;
    const href = elements.namedItem('href').value.trim();
    const label = type === 'button' ? elements.namedItem('label').value.trim() : '';
    const variant = type === 'button' ? elements.namedItem('variant').value : '';
    const invalid = (type === 'button' && !label && 'Enter a button label.') || (!safeHref(href) && LINK_HELP);
    if (invalid) {
      this._formError = invalid;
      this.requestUpdate();
      return;
    }
    const { state } = this._view;
    const changes = {
      link: () => setLink(state, href),
      button: () => (edit ? editButton(state, label, href, variant) : addButton(state, label, href, variant)),
    };
    const tr = changes[type]();
    if (tr) this._view.dispatch(tr);
    this._closeForm();
  }

  _removeLink() {
    const tr = removeLink(this._view.state, (name) => this._policy.allowed.has(name));
    if (tr) this._view.dispatch(tr);
    this._closeForm();
  }

  // WAI-ARIA toolbar: disabled controls keep native `disabled`, so arrow keys skip them.
  _toolItems() {
    const toolbar = this.shadowRoot.querySelector('[role=toolbar]');
    return [...(toolbar?.querySelectorAll('select, button') ?? [])];
  }

  _syncTools() {
    const items = this._toolItems();
    const enabled = items.filter((item) => !item.disabled);
    const active = enabled.find((item) => item.getAttribute('aria-label') === this._tool) ?? enabled[0];
    items.forEach((item) => { item.tabIndex = item === active ? 0 : -1; });
    return active;
  }

  _toolFocus(event) {
    const label = event.target.getAttribute?.('aria-label');
    if (!label || !this._toolItems().includes(event.target)) return;
    this._tool = label;
    this._syncTools();
  }

  _toolKey(event) {
    const enabled = this._toolItems().filter((item) => !item.disabled);
    const index = enabled.indexOf(event.target);
    const last = enabled.length - 1;
    const next = {
      ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last,
    }[event.key];
    if (index < 0 || next === undefined) return;
    event.preventDefault();
    this._tool = enabled[next].getAttribute('aria-label');
    this._syncTools();
    enabled[next].focus();
  }

  // The site's preview stylesheet styles the surface, which lives in this shadow root. It arrives as a
  // promise, adopted when it resolves if the settings have not changed by then.
  _adoptSheets() {
    const pending = this._site.sheet ?? null;
    if (pending === this._previewSheet) return;
    this._previewSheet = pending;
    this.shadowRoot.adoptedStyleSheets = [sheet];
    pending?.then((preview) => {
      if (pending === this._previewSheet) this.shadowRoot.adoptedStyleSheets = [sheet, preview];
    }, () => {});
  }

  willUpdate() {
    this._adoptSheets();
    // A field that turns read-only drops any open panel, so nothing in it can still edit.
    if (this.disabled) {
      this._form = null;
      this._pastePending = null;
    }
    // A different target, label or policy gets a fresh editor: no history, form or state carries over.
    const { target, label, description } = this.config;
    const identity = JSON.stringify([target, label, description, [...this._policy.allowed], this._site]);
    if (identity === this._identity) return;
    this._identity = identity;
    this._destroy();
    this._resetHistory();
  }

  updated() {
    if (!this._view && !this._readOnly) this._mount();
    else this._view?.setProps({});
    const tool = this._syncTools();
    if (this._focusForm) {
      this._focusForm = false;
      this.shadowRoot.querySelector('form input')?.focus();
    }
    if (this._focusTool) {
      this._focusTool = false;
      if (tool && tool.getAttribute('aria-label') === this._tool) tool.focus();
      else this._view?.focus();
    }
  }

  focusEditor() {
    this._view?.focus();
  }

  // The site's variants, plus an existing button's variant when the site does not list it.
  _variants(current) {
    const variants = this._site.buttons.map(({ marks, label }) => [marks, label]);
    const listed = variants.some(([marks]) => marks === current);
    return listed ? variants : [...variants, [current, 'Current style']];
  }

  _renderForm() {
    const form = this._form;
    if (!form) return nothing;
    const button = form.type === 'button';
    return html`
      <form class="ew-rich-text-form" @submit=${this._submitForm} @keydown=${this._formKey}>
        ${button ? html`
          <label for="${this._id}-label">Button label</label>
          <input id="${this._id}-label" name="label" type="text" class="nx-input" .value=${form.label}>
          <fieldset class="ew-rich-text-variants">
            <legend>Button style</legend>
            <div class="ew-rich-text-segments">${this._variants(form.variant).map(([value, name]) => html`
              <label><input type="radio" name="variant" value=${value} .checked=${form.variant === value}>${name}</label>`)}
            </div>
          </fieldset>` : nothing}
        <label for="${this._id}-href">${button ? 'Button link' : 'Link'}</label>
        <input id="${this._id}-href" name="href" type="text" class="nx-input" .value=${form.href}>
        ${this._formError ? html`<p class="nx-input-error-msg" role="alert">${this._formError}</p>` : nothing}
        <div class="ew-rich-text-actions">
          <button type="submit" class="primary">${button && !form.edit ? 'Add' : 'Apply'}</button>
          ${!button && linkAt(this._view.state) ? html`
            <button type="button" @click=${this._removeLink}>Remove link</button>` : nothing}
          <button type="button" @click=${() => this._closeForm()}>Cancel</button>
        </div>
      </form>`;
  }

  _renderPasteChoice() {
    if (!this._pastePending) return nothing;
    return html`
      <div class="ew-rich-text-form" role="group" aria-labelledby="${this._id}-paste">
        <p id="${this._id}-paste">The pasted text has links to pages on a site. They can't be pasted as links.</p>
        <div class="ew-rich-text-actions">
          <button type="button" class="primary" @click=${() => this._settlePaste(true)}>Paste without links</button>
          <button type="button" @click=${() => this._settlePaste(false)}>Cancel</button>
        </div>
      </div>`;
  }

  _toolButton(label, onClick, { off = false, pressed, glyph = label.toLowerCase().replaceAll(' ', '-') } = {}) {
    return html`
      <button type="button" class="ew-rich-text-tool" aria-label=${label} title=${label} aria-pressed=${pressed ?? nothing}
        ?disabled=${this.disabled || !this._view || off} @click=${onClick}>${icon(glyph)}<span class="label">${label}</span></button>`;
  }

  _styleSelect(state) {
    const current = styleOf(state?.selection.$from.parent);
    const choices = this._styles;
    const styles = [...choices.keys()].filter((style) => this._policy.allowed.has(style) || style === current);
    if (!styles.length) return nothing;
    return html`
      <span class="ew-rich-text-style">
        <select aria-label="Text style" ?disabled=${this.disabled || !state} @change=${this._setStyle}>
          ${['body', ...styles].map((style) => html`<option value=${style} ?selected=${style === current}>${
            choices.get(style)?.label ?? 'Body'}</option>`)}
        </select>${icon('chevron-down')}
      </span>${SEPARATOR}`;
  }

  // A control the field does not offer still appears, for removal only, when the selection already has it.
  _decorator(state, name) {
    const ctx = this._ctx;
    const { allowed } = this._policy;
    const current = state ? markState(state, ctx.schema.marks[name], ctx) : 'unavailable';
    if (!allowed.has(name) && !allowed.has('buttons') && current === 'unavailable') return nothing;
    const toggle = () => this._command(toggleDecorator(ctx.schema.marks[name], ctx));
    return this._toolButton(this._site.labels[name], toggle, {
      glyph: DECORATOR_ICONS[name],
      off: current === 'unavailable',
      pressed: { on: 'true', mixed: 'mixed' }[current] ?? 'false',
    });
  }

  _linkTools(state, button) {
    const { allowed } = this._policy;
    const canLink = allowed.has('link') || (!!button && allowed.has('buttons'));
    const link = allowed.has('link') || allowed.has('buttons')
      ? this._toolButton('Link', () => this._openForm('link', 'Link'), { off: !canLink }) : nothing;
    const remove = state && !canLink && linkAt(state) ? this._toolButton('Remove link', () => this._removeLink()) : nothing;
    return html`${link}${remove}`;
  }

  _listTools(state) {
    const { bullet_list: bullets, ordered_list: numbers } = this._ctx?.schema.nodes ?? {};
    if (!bullets) return nothing;
    const lists = [['Bulleted list', bullets], ['Numbered list', numbers]]
      .filter(([, type]) => this._policy.allowed.has('lists') || (state && inList(state, type)))
      .map(([label, type]) => this._toolButton(label, () => this._toggleList(type)));
    return lists.length ? html`${SEPARATOR}${lists}` : nothing;
  }

  _buttonTools(button) {
    if (!this._policy.allowed.has('buttons')) return nothing;
    return html`
      ${SEPARATOR}
      ${this._toolButton('Add button', () => this._openForm('button', 'Add button'))}
      ${button ? this._toolButton('Edit button', () => this._openForm('edit-button', 'Edit button')) : nothing}`;
  }

  _renderToolbar(state) {
    const button = state && buttonAt(state);
    return html`
      <div role="toolbar" aria-label="Formatting" class="ew-rich-text-toolbar"
        @keydown=${this._toolKey} @focusin=${this._toolFocus}>
        ${this._styleSelect(state)}
        ${this._decorator(state, 'strong')}
        ${this._decorator(state, 'em')}
        ${this._linkTools(state, button)}
        ${this._listTools(state)}
        ${this._buttonTools(button)}
        <span class="ew-rich-text-history">
          ${this._toolButton('Undo', () => this._history(this._undo, this._redo), { off: !this._undo.length })}
          ${this._toolButton('Redo', () => this._history(this._redo, this._undo), { off: !this._redo.length })}
        </span>
      </div>`;
  }

  render() {
    const { description } = this.config;
    if (this._readOnly) {
      return html`<p class="ew-rich-text-status" role="status">This content is read-only: the rich text editor can't preserve it.</p>`;
    }
    return html`
      <div class="ew-rich-text-field">
        ${this._renderToolbar(this._view?.state)}
        ${this._renderForm()}
        ${this._renderPasteChoice()}
        <div class="ew-rich-text-surface"></div>
      </div>
      ${description.map((text, index) => html`<p id="${this._id}-description-${index}" hidden>${text}</p>`)}
      <p class="ew-rich-text-status" role="status">${this._notice}</p>`;
  }
}

customElements.define('ew-rich-text', EwRichText);
