// Reports serialized HTML in `ew-rich-text-change` events; saving is the sidebar's job.
import { LitElement, html, nothing } from 'da-lit';
import {
  EditorState, EditorView, Plugin, Slice, baseKeymap, keymap, liftListItem, setBlockType,
  sinkListItem, splitListItem, wrapInList,
} from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import { pastedHtml, safeHref } from './rich-html.js';
import {
  acceptsDoc, checkRichHtml, markActive, richClipboard, richSchema, serializeRich, toggleWholeMark,
  typeAfterLink,
  unmarkedBreaks,
} from './rich-text-schema.js';

const sheet = new CSSStyleSheet();
const response = await fetch(String(new URL('./rich-text.css', import.meta.url)));
if (!response.ok) throw new Error('Unable to load rich text styles.');
await sheet.replace(await response.text());

const { marks: markTypes, nodes: nodeTypes } = richSchema;
// The capabilities that allow each mark, for marks stored at the cursor before typing.
const MARK_CAPABILITIES = {
  strong: ['strong', 'buttons'],
  em: ['em', 'buttons'],
  link: ['link', 'buttons'],
};
const BUTTON_MARKS = new Set([markTypes.strong, markTypes.em]);
const LINK_HELP = 'Enter an http(s), mailto or tel link, or a relative link on this site.';
let instances = 0;

function markExtent($pos, mark) {
  const start = $pos.start();
  let range = null;
  let offset = start;
  for (let index = 0; index < $pos.parent.childCount; index += 1) {
    const child = $pos.parent.child(index);
    if (!mark.isInSet(child.marks)) range = null;
    else if (range) range.to += child.nodeSize;
    else range = { from: offset, to: offset + child.nodeSize };
    offset += child.nodeSize;
    if (range && range.from <= $pos.pos && $pos.pos <= range.to
      && !(index + 1 < $pos.parent.childCount && mark.isInSet($pos.parent.child(index + 1).marks))) return range;
  }
  return null;
}

function cursorLink(state) {
  const { $from } = state.selection;
  const node = [$from.nodeAfter, $from.nodeBefore].find((entry) => entry && markTypes.link.isInSet(entry.marks));
  const link = node && markTypes.link.isInSet(node.marks);
  return link && { link, marks: node.marks, range: markExtent($from, link) };
}

const linkMark = (href, title = null) => markTypes.link.create({ href, title });

function linkChange(state, current, href) {
  const { selection, tr } = state;
  const range = selection.empty ? current?.range : selection;
  if (!range) return tr.insertText(href).addMark(selection.from, selection.from + href.length, linkMark(href));
  return tr.removeMark(range.from, range.to, markTypes.link)
    .addMark(range.from, range.to, linkMark(href, current?.link.attrs.title ?? null));
}

function inlineCount(doc, from, to) {
  let count = 0;
  doc.nodesBetween(from, to, (node) => { if (node.isInline) count += 1; });
  return count;
}

function editButtonChange(state, current, href, label, original) {
  const { from, to } = current.range;
  const link = linkMark(href, current.link.attrs.title);
  if (label === original.trim()) return state.tr.removeMark(from, to, markTypes.link).addMark(from, to, link);
  if (inlineCount(state.doc, from, to) > 1) {
    return 'This button label has formatting or line breaks, so only its link can change here. Edit its text in the editor.';
  }
  const marks = link.addToSet(current.link.removeFromSet(current.marks));
  return state.tr.replaceWith(from, to, richSchema.text(label, marks));
}

function addButtonChange(state, href, label) {
  const { tr, selection: { $from } } = state;
  const at = $from.depth ? $from.after($from.depth) : tr.doc.content.size;
  return tr.insert(at, nodeTypes.paragraph.create(null, richSchema.text(
    label,
    [markTypes.strong.create(), linkMark(href)],
  )));
}

const blockStyle = (block) => (block?.type === nodeTypes.heading ? `h${block.attrs.level}` : block?.attrs.style || 'body');

function inList(state, type) {
  const { $from } = state.selection;
  for (let { depth } = $from; depth > 0; depth -= 1) {
    if ($from.node(depth).type === type) return true;
  }
  return false;
}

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
  }

  get value() { return this._value; }

  set value(value) {
    if (value === this._value) return;
    this._value = value;
    if (value === this._html) return;
    this._parsed = checkRichHtml(value ?? '');
    this._html = value;
    if (this._view && this._parsed.ok) this._reset();
    else if (this._view) {
      this._view.destroy();
      this._view = null;
    }
    this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._view?.destroy();
    this._view = null;
  }

  get _allowed() { return this.config.capabilities.allowed; }

  _state() {
    return EditorState.create({
      doc: this._parsed.doc,
      plugins: [
        keymap({
          Enter: splitListItem(nodeTypes.list_item),
          Tab: sinkListItem(nodeTypes.list_item),
          'Shift-Tab': liftListItem(nodeTypes.list_item),
          'Mod-z': () => this._history(this._undo, this._redo),
          'Mod-y': () => this._history(this._redo, this._undo),
          'Shift-Mod-z': () => this._history(this._redo, this._undo),
          ...(this._allowed.has('strong') ? { 'Mod-b': toggleWholeMark(markTypes.strong) } : {}),
          ...(this._allowed.has('em') ? { 'Mod-i': toggleWholeMark(markTypes.em) } : {}),
        }),
        keymap(baseKeymap),
        new Plugin({ filterTransaction: (tr) => this._accepts(tr) }),
        unmarkedBreaks,
      ],
    });
  }

  _reset() {
    this._view?.updateState(this._state());
    this._undo = [];
    this._redo = [];
    this._form = null;
    this._formError = '';
    this._refusal = '';
  }

  _accepts(tr) {
    const stored = (tr.storedMarks ?? []).every(({ type }) => (
      MARK_CAPABILITIES[type.name].some((capability) => this._allowed.has(capability))));
    if (stored && (!tr.docChanged || acceptsDoc(tr.doc, this._allowed))) return true;
    this._refusal = 'That formatting is not allowed in this field.';
    this.requestUpdate();
    return false;
  }

  _mount() {
    const surface = this.shadowRoot.querySelector('.ew-rich-text-surface');
    if (!surface || !this._parsed?.ok) return;
    this._view = new EditorView(surface, {
      state: this._state(),
      editable: () => !this.disabled,
      attributes: {
        class: 'ew-rich-text-input',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': this.config.label,
        'aria-describedby': this.config.description.map((_, index) => `${this._id}-description-${index}`).join(' '),
      },
      dispatchTransaction: (tr) => this._dispatch(tr),
      clipboardSerializer: richClipboard,
      clipboardParser: richClipboard,
      // ProseMirror merges a pasted paragraph into the one at the cursor; an eyebrow pasted into an
      // empty paragraph stays an eyebrow.
      transformPasted: (slice, view) => (slice.content.childCount === 1 && slice.content.firstChild.attrs.style
        && !view.state.selection.$from.parent.content.size ? new Slice(slice.content, 0, 0) : slice),
      transformPastedHTML: pastedHtml,
      handleTextInput: typeAfterLink,
      handleDrop: (view, event, slice) => slice.size === 0,
      handleDOMEvents: {
        drop: (view, event) => {
          if (view.posAtCoords({ left: event.clientX, top: event.clientY })) return false;
          event.preventDefault();
          return true;
        },
      },
    });
    // The first render ran without a view; render again so the toolbar reflects its state.
    this.requestUpdate();
  }

  _dispatch(tr) {
    const before = this._view.state;
    const state = before.apply(tr);
    this._view.updateState(state);
    if (state.doc !== before.doc) {
      this._undo.push(before);
      this._redo = [];
      this._emit();
    }
    this.requestUpdate();
  }

  _history(from, to) {
    const state = from.pop();
    if (!state) return false;
    to.push(this._view.state);
    this._view.updateState(state);
    this._emit();
    this.requestUpdate();
    return true;
  }

  _emit() {
    this._refusal = '';
    this._html = serializeRich(this._view.state.doc);
    this._value = this._html;
    this.dispatchEvent(new CustomEvent('ew-rich-text-change', { detail: this._html }));
  }

  _command(command) {
    command(this._view.state, (tr) => this._view.dispatch(tr));
    this._view.focus();
  }

  _toggleList(type) {
    this._command(inList(this._view.state, type)
      ? liftListItem(nodeTypes.list_item) : wrapInList(type));
  }

  _setStyle(event) {
    const { value } = event.target;
    this._command(value.startsWith('h')
      ? setBlockType(nodeTypes.heading, { level: Number(value.slice(1)) })
      : setBlockType(nodeTypes.paragraph, { style: value === 'eyebrow' ? 'eyebrow' : '' }));
  }

  _openForm(type, opener) {
    const { state } = this._view;
    const current = cursorLink(state);
    const button = type === 'edit-button';
    this._form = {
      type: button || type === 'button' ? 'button' : 'link',
      edit: button,
      href: current?.link.attrs.href ?? '',
      label: button && current?.range ? state.doc.textBetween(current.range.from, current.range.to) : '',
    };
    this._formError = '';
    this._formOpener = opener;
    this._focusForm = true;
    this.requestUpdate();
  }

  /** Closes the panel. Escape returns focus to the toolbar button that opened it; otherwise to the text. */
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
    this._tool = event.target.getAttribute('aria-label');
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

  _submitForm(event) {
    event.preventDefault();
    const { elements } = event.currentTarget;
    const button = this._form.type === 'button';
    const href = elements.namedItem('href').value.trim();
    const label = button ? elements.namedItem('label').value.trim() : '';
    const invalid = (button && !label && 'Enter a button label.') || (!safeHref(href) && LINK_HELP);
    const change = invalid || this._formChange(this._view.state, href, label);
    if (typeof change === 'string') {
      this._formError = change;
      this.requestUpdate();
      return;
    }
    this._view.dispatch(change);
    this._closeForm();
  }

  _formChange(state, href, label) {
    const current = cursorLink(state);
    if (this._form.type === 'link') return linkChange(state, current, href);
    return this._form.edit && current?.range
      ? editButtonChange(state, current, href, label, this._form.label) : addButtonChange(state, href, label);
  }

  _removeLink() {
    const { state } = this._view;
    const range = state.selection.empty ? cursorLink(state)?.range : state.selection;
    if (range) this._view.dispatch(state.tr.removeMark(range.from, range.to, markTypes.link));
    this._closeForm();
  }

  willUpdate() {
    // A different target or settings get a fresh editor: no history, form or state carries over.
    const { target, label, description } = this.config;
    const identity = JSON.stringify([target, label, description, [...this._allowed]]);
    if (identity === this._identity) return;
    this._identity = identity;
    this._view?.destroy();
    this._view = null;
    this._parsed = checkRichHtml(this._value ?? '');
    this._html = this._value;
    this._reset();
  }

  firstUpdated() {
    this._mount();
  }

  updated() {
    if (!this._view) this._mount();
    else this._view.updateState(this._view.state);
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

  _renderForm() {
    const form = this._form;
    if (!form) return nothing;
    const button = form.type === 'button';
    return html`
      <form class="ew-rich-text-form" @submit=${this._submitForm} @keydown=${this._formKey}>
        ${button ? html`
          <label for="${this._id}-label">Button label</label>
          <input id="${this._id}-label" name="label" type="text" class="nx-input" .value=${form.label}>` : nothing}
        <label for="${this._id}-href">${button ? 'Button link' : 'Link'}</label>
        <input id="${this._id}-href" name="href" type="text" class="nx-input" .value=${form.href}>
        ${this._formError ? html`<p class="nx-input-error-msg" role="alert">${this._formError}</p>` : nothing}
        <button type="submit">${button && !form.edit ? 'Add' : 'Apply'}</button>
        ${!button && cursorLink(this._view.state) ? html`
          <button type="button" @click=${this._removeLink}>Remove link</button>` : nothing}
        <button type="button" @click=${() => this._closeForm()}>Cancel</button>
      </form>`;
  }

  _renderToolbar(state) {
    const allowed = this._allowed;
    const disabled = this.disabled || !state;
    const tool = (label, onClick, { off = false, pressed } = {}) => html`
      <button type="button" aria-label=${label} aria-pressed=${pressed === undefined ? nothing : String(pressed)}
        ?disabled=${disabled || off} @click=${onClick}>${label}</button>`;
    const current = blockStyle(state?.selection.$from.parent);
    const styles = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'eyebrow'].filter((style) => allowed.has(style));
    const button = state && cursorLink(state)?.marks.some(({ type }) => BUTTON_MARKS.has(type));
    return html`
      <div role="toolbar" aria-label="Formatting" class="ew-rich-text-toolbar"
        @keydown=${this._toolKey} @focusin=${this._toolFocus}>
        ${styles.length ? html`
          <select aria-label="Text style" ?disabled=${disabled} @change=${this._setStyle}>
            ${['body', ...styles].map((style) => html`<option value=${style} ?selected=${style === current}>${
              { body: 'Body', eyebrow: 'Eyebrow' }[style] ?? `Heading ${style.slice(1)}`}</option>`)}
          </select>` : nothing}
        ${allowed.has('strong') ? tool('Bold', () => this._command(toggleWholeMark(markTypes.strong)), {
          pressed: !!state && markActive(state, markTypes.strong),
        }) : nothing}
        ${allowed.has('em') ? tool('Accent', () => this._command(toggleWholeMark(markTypes.em)), {
          pressed: !!state && markActive(state, markTypes.em),
        }) : nothing}
        ${allowed.has('link') ? tool('Link', () => this._openForm('link', 'Link')) : nothing}
        ${allowed.has('lists') ? html`
          ${tool('Bulleted list', () => this._toggleList(nodeTypes.bullet_list))}
          ${tool('Numbered list', () => this._toggleList(nodeTypes.ordered_list))}` : nothing}
        ${allowed.has('buttons') ? html`
          ${tool('Add button', () => this._openForm('button', 'Add button'))}
          ${button ? tool('Edit button', () => this._openForm('edit-button', 'Edit button')) : nothing}` : nothing}
        ${tool('Undo', () => this._history(this._undo, this._redo), { off: !this._undo.length })}
        ${tool('Redo', () => this._history(this._redo, this._undo), { off: !this._redo.length })}
      </div>`;
  }

  render() {
    const { description } = this.config;
    if (!this._parsed?.ok) {
      return html`<p class="ew-rich-text-status">This content is read-only: the rich text editor can't preserve it.</p>`;
    }
    return html`
      ${this._renderToolbar(this._view?.state)}
      ${this._renderForm()}
      <div class="ew-rich-text-surface"></div>
      ${description.map((text, index) => html`<p id="${this._id}-description-${index}" hidden>${text}</p>`)}
      ${this._refusal ? html`<p class="ew-rich-text-status" role="status">${this._refusal}</p>` : nothing}`;
  }
}

customElements.define('ew-rich-text', EwRichText);
