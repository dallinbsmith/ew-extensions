import { LitElement, html, nothing } from 'da-lit';
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import { setConfig } from 'https://da.live/nx2/scripts/nx.js';
import {
  config, ADMIN_URLS, isLocalHost, setAdminEnvironment,
} from './config.js';
import {
  createDocumentActions, IMAGE_FILE_TYPES, modelTokenFields, modelVariantGroups, resolveModelFields,
} from './document.js';
import { createImagePreviews } from './image-preview.js';
import { loadBlockModel, resetBlockModelCache } from './models.js';
import { changeLink, parseLink, resolveLink } from './rich-html.js';
import { renderLinkControls } from './link-editor.js';
import {
  normalizeBlockName, buildBlockFieldDefinitions, resolveBlockFields, targetKey,
  processBlockOptions, resolveFieldOptions, sameTarget, blockFieldStructure, EditorSession, richProjection, richValue,
  linkPair, readLinkPair,
} from './fields.js';
import {
  previewWarning, richCapabilities, richConfig, withPreview, withSiteSettings,
} from './rich-config.js';
import {
  mapBlockRows, planRowInsertion, planRowRemoval, describeExtraRows, rowDefaultValues,
} from './rows.js';
import {
  configureLibrary, loadBlockLibrary, loadBlockOptions, resetBlockLibraryCache,
  resetBlockOptionsCache, isMultiBlock, getMultiBlockTemplateRow,
  getBlockFieldTemplate, getBlockVariantChoices, loadSiteSettings, loadStylesheet, siteSettingsUrl,
  tryFieldDefinitions,
} from './library.js';
import {
  labelKey, resolveFieldSchema, splitTokens, tokenKeys, hasToken, sameTokens, replaceTokens,
  isVariantGroupRow, getVariantGroups, getTokenFields, validateValue, projectModelConditions, projectShowWhen,
  groupBy,
} from './schema.js';
import { isVideoField, renderVideoPreview } from './video-field.js';

const codeBase = new URL('.', import.meta.url).href.replace(/\/$/, '');
await setConfig({ codeBase });
await import('https://da.live/nx2/blocks/shared/picker/picker.js');
async function getSheet(url) {
  const response = await fetch(String(url));
  if (!response.ok) throw new Error(`Unable to load styles: ${url}`);
  const sheet = new CSSStyleSheet();
  await sheet.replace(await response.text());
  return sheet;
}
const [formStyle, buttonsStyle, pageStyle, style] = await Promise.all([
  getSheet('https://da.live/nx2/styles/form.css'),
  getSheet('https://da.live/nx2/styles/buttons.css'),
  getSheet(new URL('./layout.css', import.meta.url)),
  getSheet(new URL('./block-editor.css', import.meta.url)),
]);

const ADD_ICON_SRC = `${codeBase}/img/icons/s2-icon-addcircle-20-n.svg`;
const DELETE_ICON_SRC = `${codeBase}/img/icons/s2-icon-delete-20-n.svg`;
const DUPLICATE_ICON_SRC = `${codeBase}/img/icons/duplicate-20.svg`;
const MAX_ITEM_TEXT_LENGTH = 30;
const OUT_OF_SYNC_ERRORS = new Set(['STALE_REVISION', 'STALE_LIVE', 'WRONG_DOCUMENT', 'WRONG_SELECTION']);
const ALT_STATE = 'imageAltState';
const ALT_MISSING = 'Add alt text or mark the image decorative.';
const ALT_CHECK = 'Check alt text for the new image';
// Cleared or whitespace-only text removes the attribute; only Decorative writes an empty alt.
const altToken = (src, text) => JSON.stringify([src, text.trim() ? text : null]);
const imagesWith = (blocks, src) => blocks
  .flatMap((block) => block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.fields)))
  .filter((field) => field.type === 'image' && field.value === src);
const locations = (images) => JSON.stringify(images.map((image) => targetKey(image.target)));
const replyField = (reply, target) => reply?.blocks?.find((block) => sameTarget(block.target, target))
  ?.rows[target.rowIndex]?.cells[target.cellIndex]?.fields[target.fieldIndex];

const inList = (values, value) => values.some((choice) => choice.value === value);
// A running document operation does not lock radios: the write queue serializes the choice.
const usesRadios = (field) => (field.type === 'list'
  ? field.items.some(usesRadios) : field.optionDisplay === 'radio');

const hasRules = (settings) => settings.type === 'number' || settings.required === true
  || settings.min !== undefined || settings.max !== undefined;
// An option list supplies the values, so they are checked as text whatever the sheet type says.
const textSettings = (control, schema) => (control.values?.length ? { ...schema, type: 'text' } : schema);
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const sameView = (a, b) => !!a && !!b && a.connection === b.connection
  && a.documentId === b.documentId && sameTarget(a.block, b.block);

export class EwBlockProperties extends LitElement {
  _sectionStates = new Map();

  static properties = {
    _name: { state: true },
    _disabled: { state: true },
    _hasBlock: { state: true },
    _variant: { state: true },
    _variantOptions: { state: true },
    _variantGroups: { state: true },
    _tokenFieldRows: { state: true },
    _isMulti: { state: true },
    _multiTemplateRow: { state: true },
    _itemCount: { state: true },
    _itemTable: { state: true },
    _expandedItems: { state: true },
    _dragIndex: { state: true },
    _dropIndex: { state: true },
    _listDrag: { state: true },
    _listDrop: { state: true },
    _fieldDefinitions: { state: true },
    _model: { state: true },
    _modelError: { state: true },
    _modelNotice: { state: true },
    _fieldSchema: { state: true },
    _fieldTemplate: { state: true },
    _blockOptions: { state: true },
    _fieldError: { state: true },
    _fieldErrorCode: { state: true },
    _libraryError: { state: true },
    _generateFieldsContext: { state: true },
    _fieldsGenerationRequested: { state: true },
    _refreshingLibrary: { state: true },
    _hostError: { state: true },
    _documentBusy: { state: true },
    _imagePreviewError: { state: true },
  };

  connectedCallback() {
    super.connectedCallback();
    this._validationSignature = undefined;
    this._validationCleared = false;
    // A selection belongs to the connection that observed it; wait for this connection's snapshot.
    this._hasBlock = false;
    this.shadowRoot.adoptedStyleSheets = [formStyle, buttonsStyle, pageStyle, style];
    this._hashState = undefined;
    this._variantOptions = [];
    this._variantGroups = [];
    this._variantContext = null;
    this._isMulti = false;
    this._multiTemplateRow = null;
    this._fieldDefinitions = [];
    this._model = null;
    this._modelError = '';
    this._modelNotice = '';
    this._fieldSchema = new Map();
    this._richConfig = richConfig();
    this._richWarning = '';
    this._fieldTemplate = null;
    this._blockOptions = null;
    this._fieldError = '';
    this._fieldErrorCode = '';
    this._fieldErrorGeneration = 0;
    this._richTarget = 0;
    this._libraryError = '';
    this._expandedItems = new Set();
    this._generateFieldsContext = null;
    this._fieldsGenerationRequested = false;
    this._session = new EditorSession();
    this._linkDrafts = new Map();
    // Field key -> hrefs of the video the author opened a preview for; nothing loads before that.
    // Keys are coordinates, so the hrefs bind the opt-in to that video, and _refresh clears it per block.
    this._videoPreviews = new Map();
    this._videoPending = new Map();
    this._linkView = null;
    this._documentBusy = false;
    this._documentOperation = null;
    this._fieldWriteQueue = Promise.resolve();
    this._imagePreviewError = '';
    this._imageUploadTarget = null;
    // Replaced images whose alt text the author has not reviewed yet, by document and stored source.
    this._altReminders = new Map();
    this._disabled = true;
    this._hostError = 'Connecting to editor…';
    this._connect();
  }

  _announceValidation() {
    // Quiet before the first selection and after the one clear state that follows a deselection.
    if (!this._hasBlock && (this._validationSignature === undefined || this._validationCleared)) return;
    const detail = this.validation;
    const signature = JSON.stringify(detail);
    if (signature === this._validationSignature) return;
    this._validationSignature = signature;
    this._validationCleared = !this._hasBlock;
    this.dispatchEvent(new CustomEvent('ew-block-validation', {
      detail, bubbles: true, composed: true,
    }));
  }

  // Structural errors and the commit guard's field definitions stay independent of this projection.
  // Drafts are not reactive, so reads outside rendering compute a fresh copy; rendering uses the one
  // `willUpdate` stores, so one render validates once.
  _readValidation() {
    const fields = this._hasBlock ? this._validatedFields() : [];
    return {
      fields,
      byKey: new Map(fields.map((field) => [field.key, field])),
      issues: fields.flatMap(({ issues, ...identity }) => issues.map((issue) => ({ ...identity, ...issue }))),
    };
  }

  // A field hidden by its rule is not checked: the author cannot see or fix it.
  _validatedFields() {
    return this._projectFields().fields.flatMap((field) => {
      if (field.hidden || !field.target || field.readOnly || field.error) return [];
      const schema = field.schema ?? {};
      if (this._isModelAlt(field)) return [this._modelAltValidation(field, schema)];
      const entry = (control, settings, listItemIndex) => ({
        key: control.key,
        field: field.label,
        ...(field.itemIndex === undefined ? {} : { itemIndex: field.itemIndex }),
        ...(listItemIndex === undefined ? {} : { listItemIndex }),
        issues: validateValue(this._session.value(control, control.property || 'value'), settings),
      });
      if (field.type === 'text') {
        const settings = textSettings(field, schema);
        return hasRules(settings) ? [entry(field, settings)] : [];
      }
      if (field.type === 'list' && field.items.length) {
        return hasRules(schema) ? field.items.flatMap((member, index) => (
          member.type === 'text' && member.target && !member.readOnly && !member.error
            ? [entry(member, textSettings(member, schema), index)] : []
        )) : [];
      }
      // Image/list presence is not text length or list-size validation.
      const required = schema.required === true && ['image', 'list'].includes(field.type)
        ? [entry(field, { required: true, severity: schema.severity })] : [];
      return field[ALT_STATE] === undefined || field.modelField ? required : [...required, this._altValidation(field)];
    });
  }

  // A model field bound to an image's alt edits it with Alt text and Decorative; its model image field does not.
  _isModelAlt(field) {
    return field.modelField && field.property === 'alt' && field[ALT_STATE] !== undefined;
  }

  // A model alt field's rules check the alt text it edits. Decorative is a deliberate empty alt, so it passes,
  // and a rule's own message replaces the missing-alt advice.
  _modelAltValidation(field, schema) {
    const entry = this._altValidation(field);
    const [, alt] = JSON.parse(this._session.value(field, ALT_STATE));
    const issues = alt !== '' && hasRules(schema) ? validateValue(alt ?? '', schema) : [];
    return issues.length
      ? { ...entry, issues: [...issues, ...entry.issues.filter(({ message }) => message !== ALT_MISSING)] } : entry;
  }

  // Advice only: an image without alt text is still saved.
  _altValidation(field) {
    const [, alt] = JSON.parse(this._session.value(field, ALT_STATE));
    const warning = (message) => ({ severity: 'warning', message });
    return {
      key: `${field.key}-${alt === '' ? 'decorative' : 'alt'}`,
      field: field.label,
      ...(field.itemIndex === undefined ? {} : { itemIndex: field.itemIndex }),
      issues: [
        ...(alt === null || (alt !== '' && !alt.trim()) ? [warning(ALT_MISSING)] : []),
        ...(this._reviewPending(field) ? [warning(ALT_CHECK)] : []),
      ],
    };
  }

  _reminderKey(src) {
    return JSON.stringify([this._session.snapshot?.documentId, src]);
  }

  // Copies of a duplicated source have only their position and alt as identity, so a review covers only
  // its own copy, and only while no copy moves and its alt is the one reviewed.
  _reviewPending(field) {
    const reminder = this._altReminders.get(this._reminderKey(field.value));
    return !!reminder && !(reminder.reviewed.get(field.key) === field[ALT_STATE]
      && reminder.locations === locations(imagesWith(this._session.snapshot.blocks, field.value)));
  }

  // Any snapshot that moves, adds or removes a copy of a replaced source drops every review of it for
  // good, so returning to an earlier arrangement cannot revive the review of a copy that was removed.
  _trackReminders() {
    const { documentId, blocks } = this._session.snapshot ?? {};
    if (!blocks) return;
    this._altReminders.forEach((reminder, key) => {
      const [id, src] = JSON.parse(key);
      const current = id === documentId && locations(imagesWith(blocks, src));
      if (current && reminder.locations !== current) {
        Object.assign(reminder, { locations: current, reviewed: new Map() });
      }
    });
  }

  _review({ key, reminder }, target, blocks) {
    const images = imagesWith(blocks, JSON.parse(key)[1]);
    const current = locations(images);
    if (reminder.locations !== current) Object.assign(reminder, { locations: current, reviewed: new Map() });
    const reviewed = targetKey(target);
    reminder.reviewed.set(reviewed, images.find((image) => targetKey(image.target) === reviewed)?.[ALT_STATE]);
    if (images.every((image) => reminder.reviewed.get(targetKey(image.target)) === image[ALT_STATE])) {
      this._altReminders.delete(key);
    }
  }

  _captureReview(token) {
    const key = this._reminderKey(JSON.parse(token)[0]);
    const reminder = this._altReminders.get(key);
    return reminder && { key, reminder };
  }

  get validation() {
    const issues = this._readValidation().issues.map(({ key: _key, ...issue }) => issue);
    return {
      block: this._hasBlock ? this._name : '',
      variant: this._hasBlock ? this._variant : '',
      documentId: this._session?.snapshot?.documentId ?? null,
      target: this._hasBlock && this._itemTable?.target
        ? structuredClone(this._itemTable.target) : null,
      valid: !issues.some(({ severity }) => severity === 'error'),
      issues,
    };
  }

  _fieldValidation(key, describedBy = '') {
    const entry = this._validation?.byKey.get(key);
    const issues = entry?.issues ?? [];
    const id = `ew-block-field-${key}-issues`;
    return {
      configured: !!entry,
      describedBy: [describedBy, issues.length && id].filter(Boolean).join(' '),
      invalid: issues.some(({ severity }) => severity === 'error') ? 'true' : nothing,
      notes: issues.length ? html`<ul id=${id} class="ew-block-field-issues">
        ${issues.map(({ severity, message }) => html`
          <li data-severity=${severity}>${severity === 'warning' ? 'Warning: ' : ''}${message}</li>`)}
      </ul>` : nothing,
    };
  }

  _draftValue(field, value, validate) {
    const property = field.property || 'value';
    const changed = value !== this._session.value(field, property);
    this._session.draft(field, property, value);
    if (validate && changed) this.requestUpdate();
  }

  _commitValidatedText(field, value, validate) {
    if (validate) this._draftValue(field, value, true);
    return this._commitText(field, value);
  }

  _validationCounts(issues) {
    const errors = issues.filter(({ severity }) => severity === 'error').length;
    return `${plural(errors, 'error')}, ${plural(issues.length - errors, 'warning')}`;
  }

  _renderValidationSummary() {
    const { fields, issues } = this._validation;
    return html`
      ${fields.length ? html`
        <p class="ew-block-validation-status" role="status" aria-live="polite">
          ${this._validationCounts(issues)}
        </p>` : nothing}
      ${issues.length ? html`
        <section class="ew-block-validation-summary" aria-labelledby="ew-block-validation-heading">
          <h4 id="ew-block-validation-heading">${this._validationCounts(issues)}</h4>
          <ul>${issues.map((issue) => {
            const item = issue.itemIndex === undefined ? '' : ` — item ${issue.itemIndex + 1}`;
            const member = issue.listItemIndex === undefined ? '' : ` — list item ${issue.listItemIndex + 1}`;
            const warning = issue.severity === 'warning' ? 'Warning: ' : '';
            return html`<li data-severity=${issue.severity}>
              <button type="button" @click=${() => this._focusValidationIssue(issue)}>
                ${`${issue.field}${item}${member}: ${warning}${issue.message}`}
              </button>
            </li>`;
          })}</ul>
        </section>` : nothing}`;
  }

  async _focusValidationIssue(issue) {
    const context = () => JSON.stringify([
      this._session?.snapshot?.documentId, this._name, this._variant,
      this._itemTable?.target, this._session?.snapshot?.revision, this._itemTable?.rows,
    ]);
    const signature = context();
    const wanted = JSON.stringify(issue);
    const current = () => this.isConnected && signature === context()
      && this._readValidation().issues.some((entry) => JSON.stringify(entry) === wanted);
    if (!current()) return;
    if (issue.itemIndex !== undefined) {
      this._expandedItems = new Set([...this._expandedItems, issue.itemIndex]);
    }
    await this.updateComplete;
    if (!current()) return;
    const control = this.shadowRoot.getElementById(`ew-block-field-${issue.key}`);
    if (control?.localName === 'nx-picker') await control.updateComplete;
    if (!current() || !control?.isConnected || control.readOnly
      || control.closest('[disabled], [inert], [aria-disabled="true"]')) return;
    const section = control.closest('.ew-block-field-section');
    if (section) {
      this._captureSections();
      this._sectionStates.set(section.dataset.sectionKey, true);
      this._reconcileSections();
    }
    control.focus();
  }

  async _connect() {
    const connection = (this._connection ?? 0) + 1;
    this._connection = connection;
    try {
      const sdk = await DA_SDK;
      if (!this.isConnected || this._connection !== connection) return;
      if (sdk.capabilities?.liveDocument !== 1
        || sdk.capabilities?.sendHTMLReplace !== 1
        || typeof sdk.actions?.subscribeLiveDocument !== 'function'
        || typeof sdk.actions?.sendHTML !== 'function'
        || typeof sdk.actions?.daFetch !== 'function') {
        this._hostError = 'This host does not support live document subscriptions, HTML replacement and authenticated fetching. Update the canvas host and SDK.';
        return;
      }
      this._actions = createDocumentActions(sdk, {
        admin: config.admin,
        onSnapshot: (snapshot) => {
          if (!this.isConnected || this._connection !== connection) return;
          this._session.receive(snapshot);
          this._refresh();
        },
      });
      configureLibrary(this._actions);
      this._imagePreviews = createImagePreviews(sdk, {
        onChange: (error) => {
          if (!this.isConnected || this._connection !== connection) return;
          if (error) this._imagePreviewError = error;
          this.requestUpdate();
        },
      });
      const context = sdk.context || {};
      const project = sdk.project || {};
      const org = context.org || project.org;
      const site = context.site || context.repo || project.site || project.repo;
      this._hashState = { org, site };
      this._hostError = '';
      const unsubscribe = sdk.actions.subscribeLiveDocument((value) => {
        if (!this.isConnected || this._connection !== connection) return;
        try {
          this._actions.receiveLiveDocument(value);
          this._hostError = '';
        } catch (error) {
          this._hostError = `Live document unavailable: ${error.message}`;
        }
      });
      if (!this.isConnected || this._connection !== connection) unsubscribe();
      else this._unsubscribeLiveDocument = unsubscribe;
    } catch (error) {
      if (this.isConnected && this._connection === connection) this._hostError = `Unable to connect: ${error.message}`;
    }
  }

  _discardDrafts() {
    this._session.drafts.clear();
    this._linkDrafts.clear();
    this._fieldError = '';
    this._fieldErrorCode = '';
    this._refresh();
  }

  _dropLinkDrafts(alsoDrop = () => false) {
    this._linkDrafts.clear();
    this._session.drafts.forEach((draft, key) => {
      if (draft.property === 'linkValue' || alsoDrop(draft)) this._session.drafts.delete(key);
    });
  }

  _linkState(field) {
    const view = this._viewContext();
    if (!sameView(this._linkView, view)) {
      this._dropLinkDrafts();
      this._linkView = view;
    }
    const types = this._linkTypes(field);
    let state = this._linkDrafts.get(field.key);
    if (!state || (!state.edited && (state.pair !== field.linkValue || state.types !== types))) {
      const base = { ...parseLink(field.href, types), style: field.buttonStyle ?? null };
      // A model's ew.linkTypes limits the offered types; the link's current type stays so it is never changed silently.
      const offered = field.linkTypes
        ? types.filter(({ name }) => field.linkTypes.includes(name) || name === base.type) : types;
      state = {
        base, value: { ...base }, pair: field.linkValue, types, offered, version: 0, edited: false, error: null,
      };
      this._linkDrafts.set(field.key, state);
    }
    return state;
  }

  // A video is a plain URL: the site's link types describe its own destinations, not video files.
  _linkTypes(field) {
    return isVideoField(field) ? [] : this._richConfig.linkTypes;
  }

  _linkResult(field, state) {
    return resolveLink(state.value, state.base, this._linkTypes(field));
  }

  _changeLink(field, state, property, value) {
    if (this._linkDrafts.get(field.key) !== state || this._disabled || field.readOnly
      || state.value[property] === value) return;
    if (!state.edited) this._session.draft(field, 'linkValue', field.linkValue);
    state.edited = true;
    state.version += 1;
    state.value = changeLink(state.value, property, value, this._linkTypes(field));
    const result = this._linkResult(field, state);
    state.error = result.ok ? null : result;
    this._session.draft(field, 'linkValue', linkPair(result.ok ? result.href : null, state.value.style));
    this.requestUpdate();
  }

  async _applyLink(field, owner, state) {
    if (!state.edited || this._linkDrafts.get(field.key) !== state
      || this._isHiddenKey(owner.key)) return null;
    const result = this._linkResult(field, state);
    state.error = result.ok ? null : result;
    this.requestUpdate();
    if (!result.ok) return null;
    const pair = linkPair(result.href, state.value.style);
    if (state.pending?.pair === pair) return null;
    const { version } = state;
    // The author's own edit keeps their open preview: every href still being written counts, as the refresh
    // can land first, then only the one the write settled on. A preview opened mid-write counts them too.
    const inFlight = this._videoPending.get(field.key) ?? [];
    this._videoPending.set(field.key, [...inFlight, result.href]);
    if (this._isVideoPreviewOpen(field)) this._videoPreviews.get(field.key).add(result.href);
    const pending = { pair, promise: this._commitValue(field, 'linkValue', pair, 'setLink', owner) };
    state.pending = pending;
    let written = null;
    try {
      written = await pending.promise;
      if (this._linkDrafts.get(field.key) === state && state.version === version
        && !this._session.drafts.has(`${targetKey(field.target)}:linkValue`)) {
        if (written || pair === state.pair) this._linkDrafts.delete(field.key);
      }
      return written;
    } finally {
      this._settleVideoPreview(field.key, result.href, written);
      if (state.pending === pending) delete state.pending;
      this.requestUpdate();
    }
  }

  _leaveLink(field, owner, state, event) {
    const group = event.currentTarget;
    if (event.relatedTarget && group.contains(event.relatedTarget)) return;
    const view = this._viewContext();
    const { version } = state;
    queueMicrotask(() => {
      if (!this.isConnected || !sameView(view, this._viewContext()) || state.version !== version
        || this.shadowRoot.activeElement?.closest('.ew-block-link-group')?.id === group.id) return;
      this._applyLink(field, owner, state);
    });
  }

  _linkKey(field, owner, state, event) {
    if (event.key !== 'Enter' || !['href', 'hash'].includes(event.target.name)) return;
    event.preventDefault();
    this._applyLink(field, owner, state);
  }

  _renderLinkField(field, owner, disabled) {
    const state = this._linkState(field);
    const video = isVideoField(field);
    const { linkTypes: types, linkTypesError } = this._richConfig;
    const unknown = (field.linkTypes ?? []).filter((name) => !types.some((type) => type.name === name));
    return html`<div class="ew-block-link-group" id="ew-block-field-${field.key}-link-group"
      @focusout=${(event) => this._leaveLink(field, owner, state, event)}
      @keydown=${(event) => this._linkKey(field, owner, state, event)}>
      ${renderLinkControls({
        id: `ew-block-field-${field.key}`,
        value: state.value,
        // Sidebar linked fields have no marks capability, so offer every declared variant. A video keeps its style.
        buttons: field.buttonStyle === undefined || video ? undefined : this._richConfig.buttons,
        linkTypes: state.offered,
        linkTypesError: video ? '' : [linkTypesError, unknown.length ? `Unknown link types: ${unknown.join(', ')}.` : '']
          .filter(Boolean).join(' '),
        disabled: disabled || field.readOnly,
        error: state.error,
        onChange: (property, value) => this._changeLink(field, state, property, value),
      })}
    </div>`;
  }

  // A model field bound to a link's href edits it with the site's link types.
  _renderModelLink(field, locked) {
    const { describedBy, notes } = this._renderFieldNotes(field);
    const validation = this._fieldValidation(field.key, describedBy);
    return html`
      <span class="ew-block-field-label" id="ew-block-field-${field.key}-label">${field.label}</span>
      <div role="group" aria-labelledby="ew-block-field-${field.key}-label">
        ${this._renderLinkField(field, field, locked)}
      </div>
      ${validation.notes}
      ${notes}`;
  }

  _renderModelAlt(field, disabled, locked) {
    const { notes } = this._renderFieldNotes(field);
    return html`
      <span class="ew-block-field-label" id="ew-block-field-${field.key}-label">${field.label}</span>
      <div role="group" aria-labelledby="ew-block-field-${field.key}-label">
        ${this._renderAltField(field, disabled, locked)}
      </div>
      ${notes}`;
  }

  _isVideoPreviewOpen(field) {
    return this._videoPreviews.get(field.key)?.has(field.href) ?? false;
  }

  _settleVideoPreview(key, href, written) {
    const rest = [...(this._videoPending.get(key) ?? [])];
    if (rest.includes(href)) rest.splice(rest.indexOf(href), 1);
    if (rest.length) this._videoPending.set(key, rest);
    else this._videoPending.delete(key);
    const accepted = this._videoPreviews.get(key);
    if (!accepted) return;
    if (written) this._videoPreviews.set(key, new Set([href, ...rest]));
    else if (!rest.includes(href)) accepted.delete(href);
  }

  _toggleVideoPreview(field) {
    if (this._isVideoPreviewOpen(field)) this._videoPreviews.delete(field.key);
    else this._videoPreviews.set(field.key, new Set([field.href, ...(this._videoPending.get(field.key) ?? [])]));
    this.requestUpdate();
  }

  // Only the link's href is edited; a cell without a link keeps its text control and says why.
  _renderVideoField(field, disabled, locked) {
    if (field.href === undefined) {
      return html`${this._renderTextField(field, disabled, undefined, locked)}
        <p class="ew-block-field-help">No video link in this cell. Link the video URL in the document to edit it here.</p>`;
    }
    const id = `ew-block-field-${field.key}`;
    const open = this._isVideoPreviewOpen(field);
    const result = this._linkResult(field, this._linkState(field));
    const { describedBy, notes } = this._renderFieldNotes(field);
    return html`
      <span id="${id}-label" class="ew-block-field-label">${field.label}</span>
      <div role="group" aria-labelledby="${id}-label">${this._renderLinkField(field, field, locked)}</div>
      ${field.modelField ? this._fieldValidation(field.key, describedBy).notes : nothing}
      ${notes}
      <button type="button" class="nx-form-btn-secondary ew-video-preview-toggle"
        aria-label=${open ? `Hide ${field.label} preview` : `Preview ${field.label}`}
        aria-expanded=${open ? 'true' : 'false'} aria-controls=${open ? `${id}-preview` : nothing}
        @click=${() => this._toggleVideoPreview(field)}>${open ? 'Hide preview' : 'Preview'}</button>
      ${open ? renderVideoPreview({ id: `${id}-preview`, label: field.label, href: result.ok ? result.href : field.href }) : nothing}`;
  }

  _chooseImage(field, event) {
    const request = this._captureField(field);
    if (!request) return;
    this._imageUploadTarget = request;
    const input = event.currentTarget.closest('.ew-block-field').querySelector('input[type="file"]');
    input.value = '';
    input.click();
  }

  async _uploadImage(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    const request = this._imageUploadTarget;
    this._imageUploadTarget = null;
    if (!file) return;
    if (!request || !this._isFieldTargetCurrent(request)) {
      this._fieldErrorCode = 'WRONG_SELECTION';
      this._fieldError = 'The selected image changed. Choose the intended image again.';
      return;
    }
    if (this._documentBusy) {
      this._fieldErrorCode = 'BUSY';
      this._fieldError = 'Wait for the current document operation.';
      return;
    }
    const connection = this._connection;
    this._documentBusy = true;
    const operation = (async () => {
      const uploaded = await this._run('uploadImage', request, file);
      if (!uploaded || !this.isConnected || this._connection !== connection) return;
      if (!this._isFieldTargetCurrent(request)) {
        this._fieldErrorCode = 'WRONG_SELECTION';
        this._fieldError = 'The document or selected image changed during upload. Choose the intended image again.';
        return;
      }
      const result = await this._run('applyChanges', {
        ...request, changes: [{ type: 'setImage', target: request.target, src: uploaded.src }],
      });
      if (!result || !this.isConnected || this._connection !== connection) return;
      // The host may store the upload under another URL, so the reminder follows the source in the reply.
      const image = replyField(result.reply, request.target);
      if (image?.type !== 'image' || result.reply.documentId !== request.documentId) {
        this._setFieldError({ code: 'INVALID_RESPONSE', message: 'The page did not return the replaced image. Check its alt text.' });
        return;
      }
      this._altReminders.set(JSON.stringify([request.documentId, image.value]), { reviewed: new Map() });
      this.requestUpdate();
    })();
    this._documentOperation = operation;
    try {
      await operation;
    } finally {
      if (this._connection === connection && this._documentOperation === operation) {
        this._documentBusy = false;
        this._documentOperation = null;
      }
    }
  }

  _changeList(field, from, to) {
    const target = this._captureField(field);
    if (!target) return;
    if (from !== null && (from < 0 || from >= field.items.length)) return;
    if (from !== null && to === null && field.items.length <= 1) return;
    if (from !== null && to !== null && (from === to || to < 0 || to >= field.items.length)) return;
    // A closed option list must not gain an off-list item, so a new item starts at the first option.
    const value = from === null ? field.items.find((item) => item.values?.length)?.values[0].value : undefined;
    this._apply(target, {
      type: 'changeList', target: field.target, from, to: to ?? null, ...(value ? { value } : {}),
    });
  }

  _renderFieldNotes(field) {
    const id = `ew-block-field-${field.key}`;
    const { help = '', default: value = '' } = field.schema ?? {};
    const ids = [help && `${id}-help`, value && `${id}-default`].filter(Boolean);
    return {
      describedBy: ids.join(' '),
      notes: ids.length ? html`
        ${help ? html`<p id="${id}-help" class="ew-block-field-help">${help}</p>` : nothing}
        ${value ? html`<p id="${id}-default" class="ew-block-field-help">Default: ${value}</p>` : nothing}`
        : nothing,
    };
  }

  _renderTextField(field, disabled, shared, locked) {
    const id = `ew-block-field-${field.key}`;
    const { describedBy: noteIds, notes, placeholder } = shared
      ?? { ...this._renderFieldNotes(field), placeholder: field.schema?.placeholder };
    const property = field.property || 'value';
    const validation = this._fieldValidation(field.key, noteIds);
    const { describedBy, configured } = validation;
    const current = this._session.value(field, property);
    const values = field.values?.length ? field.values : null;
    // A stored value that is not in the list is kept, with a warning, until an option replaces it.
    const offList = !!values && !!current && !inList(values, current);
    const description = [describedBy, offList && `${id}-warning`].filter(Boolean).join(' ');
    const warning = offList ? html`
      <p id="${id}-warning" class="ew-block-field-warning">Warning: “${current}” is not one of the listed options. It is kept until you choose one.</p>`
      : nothing;
    const radios = field.optionDisplay === 'radio';
    const owner = shared?.owner ?? field;
    const url = field.href !== undefined && !field.modelField ? this._renderLinkField(field, owner, locked) : nothing;
    if (radios) {
      return html`
        <span id="${id}-label" class="ew-block-field-label">${field.label}</span>
        <div id="${id}-group" class="ew-block-radios" role="radiogroup" aria-labelledby="${id}-label"
          aria-describedby=${description || nothing} aria-invalid=${validation.invalid}>
          ${values.map(({ title, value }, index) => html`
            <label class="ew-block-choice">
              <input type="radio" id=${index ? `${id}-option-${index}` : id} name="${id}-choice"
                .value=${value} .checked=${value === current} ?disabled=${locked || field.readOnly}
                @change=${(e) => this._chooseOption(field, value, current, e)}>
              ${title || value}
            </label>`)}
        </div>
        ${validation.notes}
        ${warning}
        ${notes}
        ${url}`;
    }
    let control;
    if (values) {
      // The picker host carries the description; nx-picker does not forward it to its inner trigger.
      control = html`
        <nx-picker id=${id} size="m" variant="field" placement="below-start"
          aria-label=${field.label} placeholder=${placeholder || 'Please Select'}
          aria-describedby=${description || nothing}
          aria-invalid=${validation.invalid}
          ?inert=${disabled || field.readOnly}
          aria-disabled=${disabled || field.readOnly}
          .items=${values.map(({ title, value }) => ({ label: title, value }))}
          .value=${current}
          .labelOverride=${offList ? current : ''}
          @focusin=${() => this._session.draft(field, 'value', this._session.value(field, 'value'))}
          @change=${(e) => this._pickOption(field, e.detail.value, configured)}></nx-picker>`;
    } else if (field.multiline || field.schema?.type === 'textarea') {
      control = html`
        <textarea id=${id} class="nx-input ew-block-textarea" rows="4" .value=${current}
          placeholder=${placeholder || nothing} aria-describedby=${describedBy || nothing}
          aria-invalid=${validation.invalid}
          ?readonly=${disabled || field.readOnly}
          @focus=${() => this._session.draft(field, property, this._session.value(field, property))}
          @input=${(e) => this._draftText(field, e.target.value, configured)}
          @blur=${(e) => this._commitUnlessHidden(owner, () => this._commitValidatedText(field, e.target.value, configured))}></textarea>`;
    } else {
      control = html`<input id=${id} class="nx-input" type="text" .value=${current}
        placeholder=${placeholder || nothing} aria-describedby=${describedBy || nothing}
        aria-invalid=${validation.invalid}
        ?readonly=${disabled || field.readOnly}
        @focus=${() => this._session.draft(field, property, this._session.value(field, property))}
        @input=${(e) => this._draftText(field, e.target.value, configured)}
        @blur=${(e) => this._commitUnlessHidden(owner, () => this._commitValidatedText(field, e.target.value, configured))}>`;
    }
    return html`
      <label for=${id}>${field.label}</label>
      ${control}
      ${validation.notes}
      ${warning}
      ${notes}
      ${url}`;
  }

  _renderListField(field, disabled, locked) {
    const { describedBy, notes } = this._renderFieldNotes(field);
    const validation = this._fieldValidation(field.key, describedBy);
    const shared = {
      describedBy, notes: nothing, placeholder: field.schema?.placeholder, owner: field,
    };
    return html`
      <section class="ew-block-items" aria-label=${field.label}>
        <div class="ew-block-items-header">
          <h4 class="nx-form-field">${field.label}</h4>
          <button type="button" class="nx-action-btn-icon nx-btn-sm"
            id=${validation.notes === nothing ? nothing : `ew-block-field-${field.key}`}
            aria-describedby=${validation.notes === nothing ? nothing : validation.describedBy}
            aria-invalid=${validation.invalid}
            aria-label=${`Add item to ${field.label}`} ?disabled=${disabled}
            @click=${() => this._changeList(field, null)}>
            <svg aria-hidden="true" viewBox="0 0 20 20"><use href="${ADD_ICON_SRC}#icon"></use></svg>
          </button>
        </div>
        ${validation.notes}
        <ol class="ew-block-item-list">
          ${Array.from({ length: field.items.length + 1 }, (_, index) => html`
            <li class="ew-block-drop-zone" role="presentation" aria-hidden="true"
              ?data-drop-active=${this._listDrop?.key === field.key && this._listDrop.index === index}
              @dragover=${(e) => {
                if (disabled || this._listDrag?.key !== field.key) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                this._listDrop = { key: field.key, index };
              }}
              @dragleave=${() => {
                if (this._listDrop?.key === field.key && this._listDrop.index === index) {
                  this._listDrop = null;
                }
              }}
              @drop=${(e) => {
                e.preventDefault();
                const drag = this._listDrag;
                this._clearListDragState();
                if (drag?.key === field.key && drag.target
                  && this._isFieldTargetCurrent(drag.target)) {
                  this._changeList(field, drag.index, index > drag.index ? index - 1 : index);
                }
              }}></li>
            ${index < field.items.length ? html`
            <li class="ew-block-item ${this._listDrag?.key === field.key && this._listDrag.index === index ? 'is-dragging' : ''}"
              draggable=${!disabled}
              tabindex=${disabled ? -1 : 0} aria-label=${field.items[index].label}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              title="Drag to reorder, or press Alt+ArrowUp / Alt+ArrowDown"
              @dragstart=${(e) => {
                if (disabled || e.target.closest('input, button')) {
                  e.preventDefault();
                  return;
                }
                this._listDrag = { target: this._captureField(field), key: field.key, index };
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', field.items[index].key);
              }}
              @dragend=${this._clearListDragState}
              @keydown=${(e) => {
                if (disabled || !e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
                e.preventDefault();
                this._changeList(field, index, index + (e.key === 'ArrowUp' ? -1 : 1));
              }}>
              <svg class="ew-block-item-grip" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="5" cy="4" r="1"></circle><circle cx="11" cy="4" r="1"></circle>
                <circle cx="5" cy="8" r="1"></circle><circle cx="11" cy="8" r="1"></circle>
                <circle cx="5" cy="12" r="1"></circle><circle cx="11" cy="12" r="1"></circle>
              </svg>
              <div class="nx-form-field ew-block-list-item ${field.items[index].href !== undefined ? 'ew-block-field-group' : ''}"
                aria-disabled=${(usesRadios(field.items[index]) || field.items[index].href !== undefined
                  ? locked || !field.items[index].target : disabled)
                  || field.items[index].readOnly}>
                ${this._renderTextField(
                  field.items[index],
                  disabled || !field.items[index].target,
                  shared,
                  locked || !field.items[index].target,
                )}
              </div>
              <button type="button" class="nx-action-btn-icon nx-btn-sm ew-block-list-delete"
                draggable="false" aria-label=${`Delete item ${index + 1} from ${field.label}`}
                title=${field.items.length === 1 ? 'At least one list item must remain' : 'Delete item'}
                ?disabled=${disabled || field.items.length === 1}
                @click=${() => this._changeList(field, index, null)}>
                <svg aria-hidden="true" viewBox="0 0 20 20"><use href="${DELETE_ICON_SRC}#icon"></use></svg>
              </button>
            </li>` : nothing}`)}
        </ol>
        ${notes}
      </section>`;
  }

  _clearListDragState() {
    this._listDrag = null;
    this._listDrop = null;
  }

  disconnectedCallback() {
    this._dropLinkDrafts();
    super.disconnectedCallback();
    this._connection = (this._connection ?? 0) + 1;
    this._unsubscribeLiveDocument?.();
    this._unsubscribeLiveDocument = null;
    this._actions?.dispose?.();
    this._actions = null;
    this._imagePreviews?.dispose();
    this._imagePreviews = null;
    this._imageUploadTarget = null;
    this._documentOperation = null;
    this._fieldWriteQueue = Promise.resolve();
    this._variantLoadId = (this._variantLoadId ?? 0) + 1;
    this._variantContext = null;
    this._variantGroups = [];
    this._variantOptions = [];
    this._tokenFieldRows = [];
    this._fieldLoadId = (this._fieldLoadId ?? 0) + 1;
    this._clearDragState();
    this._clearListDragState();
  }

  _refresh() {
    const { snapshot } = this._session;
    this._trackReminders();
    const block = snapshot?.blocks.find((entry) => sameTarget(entry.target, snapshot.selectedBlock));
    const prevName = this._name;
    const prevVariant = this._variant;
    const previous = this._itemTable;
    const sameSelection = this._documentId === snapshot.documentId
      && sameTarget(block?.target, previous?.target)
      && block?.name === prevName && block?.variant === prevVariant;
    const includeRowKeys = sameSelection && !this._isMulti
      && [...this._fieldSchema.values()].some((settings) => settings.optional === true);
    const fingerprint = { multi: this._isMulti, includeRowKeys, rich: this._session.rich };
    const structureChanged = blockFieldStructure(block, fingerprint)
      !== blockFieldStructure(previous, fingerprint);
    this._name = block?.name || '';
    this._variant = block?.variant || '';
    this._hasBlock = !!block;
    this._disabled = !block || snapshot.editable === false;
    const documentChanged = this._documentId !== snapshot.documentId;
    if (this._name !== prevName || this._variant !== prevVariant
      || documentChanged || !sameTarget(block?.target, previous?.target)) {
      this._fieldsGenerationRequested = false;
      // A lone item (e.g. one row of touts) opens so its fields show without an extra click.
      this._expandedItems = new Set(block?.rows.length === 1 ? [0] : []);
      this._videoPreviews = new Map();
      // Rich text drafts and editors are per target; they do not follow the author to another block.
      this._richTarget += 1;
      this._dropLinkDrafts((draft) => draft.rich);
    } else if (previous && block) {
      const previousKeys = previous.rows.map((row) => row.key);
      const nextKeys = block.rows.map((row) => row.key);
      const reordered = nextKeys.some((key, index) => key !== undefined
        && previousKeys.includes(key) && previousKeys.indexOf(key) !== index);
      this._expandedItems = new Set([...this._expandedItems].flatMap((index) => {
        const next = previousKeys[index] === undefined ? -1 : nextKeys.indexOf(previousKeys[index]);
        if (next >= 0) return [next];
        return !reordered && previous.rows.length === block.rows.length ? [index] : [];
      }));
    }
    if (this._revision !== snapshot.revision || this._disabled
      || !sameTarget(block?.target, previous?.target) || documentChanged) {
      this._clearDragState();
      this._clearListDragState();
    }
    this._documentId = snapshot.documentId;
    this._revision = snapshot.revision;
    this._itemTable = block || null;
    this._itemCount = block?.rows.length || 0;
    const context = this._captureVariantContext();
    const libraryChanged = context?.org !== this._variantContext?.org || context?.site !== this._variantContext?.site;
    if (this._name !== prevName || this._variant !== prevVariant || documentChanged
      || libraryChanged) {
      this._fieldError = '';
      this._fieldErrorCode = '';
      this._reloadLibrary();
    } else if (block && (!sameTarget(block.target, previous?.target) || structureChanged)) {
      this._fieldsGenerationRequested = false;
      this._reloadLibrary({ keep: true });
    }
    this.requestUpdate();
  }

  async _reloadLibrary({ keep = false } = {}) {
    this._resetVariantContext();
    const loading = this._loadFields({ keep });
    this._libraryLoading = loading;
    const loadId = this._fieldLoadId;
    try {
      await loading;
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      await this._loadVariants().catch((error) => {
        if (!this._model && !this._modelError) throw error;
      });
    } catch (error) {
      if (this.isConnected && loadId === this._fieldLoadId) {
        this._libraryError = `Unable to load block library: ${error.message}`;
      }
    }
  }

  _getItemView({ editable = true } = {}) {
    if (!this._isMulti || !this._itemTable || (editable && (this._disabled || this._documentBusy))) return null;
    return this._session.capture(this._itemTable.target);
  }

  _scrollToItem(index) {
    if (this._dragSource || !this._getItemView({ editable: false })) return;
    this._expandedItems = new Set([...this._expandedItems, index]);
  }

  _onItemClick(e, index) {
    if (e.target.closest('button')) return;
    this._scrollToItem(index);
  }

  _onAddItem() {
    const view = this._getItemView();
    if (!view || !this._multiTemplateRow) return;
    this._apply(view, { type: 'appendBlockRow', target: view.target, html: this._multiTemplateRow.outerHTML });
  }

  _onDeleteItem(index) {
    const view = this._getItemView();
    if (!view) return;
    this._apply(view, { type: 'deleteBlockRow', target: view.target, rowIndex: index });
  }

  // Copies the item's stored row, so an unsaved draft in it would be left out of the copy. Drafts are
  // keyed by row position, so a draft on a later item would land on a different item once the copy shifts it.
  async _onDuplicateItem(index) {
    const view = this._getItemView();
    if (!view) return;
    const shifted = [...this._session.drafts].filter(([, { target }]) => (
      target?.index === view.target.index && target.rowIndex >= index));
    // An edited link form keeps its own state by position, even when its value is back to the stored one.
    const unsaved = shifted.find(([, { target, value, base, property }]) => value !== base
      || (target.rowIndex > index && property === 'linkValue'));
    if (unsaved) {
      const item = unsaved[1].target.rowIndex + 1;
      this._setFieldError({
        code: 'UNSAVED_DRAFT',
        message: item === index + 1
          ? `Save or discard your changes to item ${item} before duplicating it.`
          : `Save or discard your changes to item ${item} before duplicating item ${index + 1}.`,
      });
      return;
    }
    // The rest hold no changes, only the stored value of the item they were opened on.
    shifted.filter(([, { target }]) => target.rowIndex > index)
      .forEach(([key]) => this._session.drafts.delete(key));
    const expanded = [...this._expandedItems].map((entry) => (entry > index ? entry + 1 : entry));
    const context = { connection: this._connection, request: view };
    await this._keepFocus(async () => {
      const result = await this._apply(view, { type: 'duplicateBlockRow', target: view.target, rowIndex: index });
      // Drafts above the copy kept their rows; they stay saveable once the reply proves nothing else changed.
      if (result?.reply && this._connection === context.connection) {
        this._session.rebaseInserted(result.reply, view.target, index + 1);
      }
      if (result && this._sameBlockSelected(context)) this._expandedItems = new Set([...expanded, index + 1]);
      // The new item changes the block's structure, which reloads its fields; focus waits for that render.
      await this._libraryLoading?.catch(() => {});
      return result;
    }, () => (this._sameBlockSelected(context)
      ? this.shadowRoot.querySelectorAll('.ew-block-multi-item')[index + 1] : null));
  }

  _clearDragState() {
    this._dragSource = null;
    this._dragIndex = undefined;
    this._dropIndex = undefined;
  }

  _onItemDragStart(e, index) {
    const view = this._getItemView();
    if (!view || e.target.closest('button, input, nx-picker')) {
      e.preventDefault();
      return;
    }
    this._dragSource = { ...view, index };
    this._dragIndex = index;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-da-block-item', String(index));
  }

  _onItemDragOver(e, index) {
    if (this._documentBusy || !this._dragSource || !this._getItemView()) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    this._dropIndex = index;
  }

  _onItemDragLeave(index) {
    if (this._dropIndex === index) this._dropIndex = undefined;
  }

  _onItemDrop(e, index) {
    e.preventDefault();
    e.stopPropagation();
    const source = this._dragSource;
    const targetIndex = this._dropIndex;
    const view = this._getItemView();
    this._clearDragState();
    if (!view || !source || !this._isFieldTargetCurrent(source) || targetIndex !== index) return;
    const destination = index - (source.index < index ? 1 : 0);
    if (destination === source.index) return;
    this._moveItem(source, source.index, destination);
  }

  _onItemKeydown(e, index) {
    if (e.target !== e.currentTarget) return;
    if (['Enter', ' '].includes(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      this._scrollToItem(index);
      return;
    }
    if (this._documentBusy || !e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const view = this._getItemView();
    if (!view) return;
    e.preventDefault();
    e.stopPropagation();
    const destination = index + (e.key === 'ArrowUp' ? -1 : 1);
    if (destination < 0 || destination >= this._itemCount) return;
    this._moveItem(view, index, destination).then(() => {
      this.updateComplete.then(() => {
        this.shadowRoot.querySelectorAll('.ew-block-multi-item')[destination]?.focus();
      });
    });
  }

  async _moveItem(request, from, to) {
    const result = await this._apply(request, { type: 'moveBlockRow', target: request.target, from, to });
    if (!result) return;
    this._expandedItems = new Set([...this._expandedItems].map((index) => {
      if (index === from) return to;
      if (from < to && index > from && index <= to) return index - 1;
      if (from > to && index >= to && index < from) return index + 1;
      return index;
    }));
  }

  _renderItemPreview(index) {
    const content = [];
    const addText = (text) => {
      const value = text.replace(/\s+/g, ' ').trim();
      if (value) {
        content.push(html`<span class="ew-block-item-text">${Array.from(value).slice(0, MAX_ITEM_TEXT_LENGTH).join('')}</span>`);
      }
    };
    const addImage = (field) => {
      if (field.value) {
        content.push(html`<img class="ew-block-item-thumbnail" src=${this._imagePreviews?.get(field.previewSrc || field.value) ?? nothing}
          alt=${field.alt || ''} loading="lazy" decoding="async" draggable="false">`);
      }
    };
    this._itemTable.rows[index].cells.flatMap((cell) => cell.fields).forEach((field) => {
      if (field.type === 'image') addImage(field);
      else if (field.type === 'list') field.items.forEach((item) => addText(item.value));
      else addText(field.value);
    });
    return content.length ? content.map((item, itemIndex) => html`
      ${itemIndex ? html`<span class="ew-block-item-separator" aria-hidden="true"></span>` : nothing}
      ${item}
    `) : html`<span class="ew-block-item-label">item ${index + 1}</span>`;
  }

  _renderItems() {
    if (!this._isMulti) return nothing;
    const { fields, configured } = this._projectFields();
    const busy = this._documentBusy;
    return html`
      <section class="ew-block-items" aria-labelledby="block-items-heading">
        <div class="ew-block-items-header" ?inert=${busy}>
          <h4 id="block-items-heading" class="nx-form-field">Items</h4>
          <button type="button" class="nx-action-btn-icon nx-btn-sm"
            aria-label="Add item" title="Add item"
            ?disabled=${this._disabled || !this._multiTemplateRow} @click=${this._onAddItem}>
            <svg aria-hidden="true" viewBox="0 0 20 20"><use href="${ADD_ICON_SRC}#icon"></use></svg>
          </button>
        </div>
        <ol class="ew-block-item-list">
          ${Array.from({ length: this._itemCount + 1 }, (_, index) => html`
            <li class="ew-block-drop-zone" role="presentation" aria-hidden="true"
              ?data-drop-active=${this._dropIndex === index}
              @dragover=${(e) => this._onItemDragOver(e, index)}
              @dragleave=${() => this._onItemDragLeave(index)}
              @drop=${(e) => this._onItemDrop(e, index)}></li>
            ${index < this._itemCount ? html`
            <li class="ew-block-item ew-block-multi-item ${this._dragIndex === index ? 'is-dragging' : ''}"
              draggable=${!this._disabled && !busy && !this._expandedItems.has(index)}
              tabindex=${this._disabled || busy ? -1 : 0}
              aria-label=${`Item ${index + 1}`} aria-keyshortcuts="Enter Space Alt+ArrowUp Alt+ArrowDown"
              title="Click to scroll to item. Drag to reorder, or press Alt+ArrowUp / Alt+ArrowDown"
              @click=${(e) => this._onItemClick(e, index)}
              @dragstart=${(e) => this._onItemDragStart(e, index)}
              @dragend=${this._clearDragState}
              @keydown=${(e) => this._onItemKeydown(e, index)}>
              <div class="ew-block-item-header" draggable=${!this._disabled} ?inert=${busy}>
              <svg class="ew-block-item-grip" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="5" cy="4" r="1"></circle><circle cx="11" cy="4" r="1"></circle>
                <circle cx="5" cy="8" r="1"></circle><circle cx="11" cy="8" r="1"></circle>
                <circle cx="5" cy="12" r="1"></circle><circle cx="11" cy="12" r="1"></circle>
              </svg>
              ${this._model?.fields.length || this._fieldDefinitions.length ? html`
              <button type="button" class="nx-action-btn-icon nx-btn-sm ew-block-item-toggle"
                draggable="false" aria-label=${`Edit item ${index + 1} fields`}
                aria-expanded=${this._expandedItems.has(index)}
                aria-controls=${`ew-block-item-fields-${index}`}
                @click=${() => {
                  const expanded = new Set(this._expandedItems);
                  if (expanded.has(index)) expanded.delete(index);
                  else expanded.add(index);
                  this._expandedItems = expanded;
                }}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"></path>
                </svg>
              </button>
              ` : nothing}
              <div class="ew-block-item-preview">${this._renderItemPreview(index)}</div>
              <button type="button" class="nx-action-btn-icon nx-btn-sm ew-block-item-duplicate"
                draggable="false" aria-label=${`Duplicate item ${index + 1}`} title="Duplicate item"
                ?disabled=${this._disabled} @click=${() => this._onDuplicateItem(index)}>
                <svg aria-hidden="true" viewBox="0 0 20 20"><use href="${DUPLICATE_ICON_SRC}#icon"></use></svg>
              </button>
              <button type="button" class="nx-action-btn-icon nx-btn-sm"
                draggable="false" aria-label=${`Delete item ${index + 1}`}
                ?disabled=${this._disabled} @click=${() => this._onDeleteItem(index)}>
                <svg aria-hidden="true" viewBox="0 0 20 20"><use href="${DELETE_ICON_SRC}#icon"></use></svg>
              </button>
              </div>
              ${this._expandedItems.has(index) ? html`
                <div class="ew-block-item-fields" id=${`ew-block-item-fields-${index}`}
                  @click=${(e) => e.stopPropagation()}
                  @keydown=${(e) => e.stopPropagation()}
                  @dragstart=${(e) => e.stopPropagation()}
                  @dragend=${(e) => e.stopPropagation()}>
                  ${this._renderFieldList(fields.filter((field) => field.itemIndex === index), configured)}
                </div>
              ` : nothing}
            </li>` : nothing}`)}
        </ol>
      </section>`;
  }

  async _loadFields({ keep = false } = {}) {
    const loadId = (this._fieldLoadId ?? 0) + 1;
    this._fieldLoadId = loadId;
    this._fieldTemplate = null;
    this._multiTemplateRow = null;
    this._libraryError = '';
    this._clearDragState();
    if (!keep) {
      this._isMulti = false;
      this._fieldDefinitions = [];
      this._fieldSchema = new Map();
      this._session.rich = null;
      this._blockOptions = null;
      this._generateFieldsContext = null;
      this._model = null;
      this._modelError = '';
      this._modelNotice = '';
    }
    const { org, site } = this._hashState ?? {};
    const name = this._name;
    const variant = this._variant;
    if (!org || !site || !name || !this._actions) return;
    try {
      let loaded;
      try {
        loaded = await loadBlockModel(this._actions.codeOrigin, name, variant);
      } catch (error) {
        if (loadId !== this._fieldLoadId || !this.isConnected) return;
        this._model = null;
        this._modelNotice = '';
        this._modelError = `Unable to load block model: ${error.message}`;
        this._fieldDefinitions = [];
        this._generateFieldsContext = null;
        return;
      }
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      const model = loaded?.model ?? null;
      const [multi, {
        ext, blocks, warnings = [], fields = [], richtext = [],
      }, options] = await Promise.all([
        isMultiBlock(org, site, name), loadBlockLibrary(org, site), loadBlockOptions(org, site),
      ]);
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      // The site settings are fetched while the template is found; fields wait for them so links open with their type.
      const linked = withSiteSettings(richConfig(richtext), siteSettingsUrl(org, site), loadSiteSettings);
      const schema = model ? new Map() : resolveFieldSchema(fields, name, variant);
      const rich = (label) => schema.get(labelKey(label))?.type === 'richtext';
      const isOptional = (label) => schema.get(labelKey(label))?.optional === true;
      // A key-only edit while selecting is not seen by _refresh until the schema is published.
      const keyed = !multi && [...schema.values()].some((settings) => settings.optional === true);
      const keys = (block) => blockFieldStructure(block, { includeRowKeys: true });
      const findTemplate = async (selected) => {
        const found = await getBlockFieldTemplate(blocks, name, variant, this._actions, {
          block: selected, multi, isOptional, rich,
        });
        const stale = loadId !== this._fieldLoadId || !this.isConnected;
        return stale || !keyed || keys(this._itemTable) === keys(selected)
          ? { found, stale } : findTemplate(this._itemTable);
      };
      const skip = model && !multi;
      const { found: match, stale } = skip ? { found: null, stale: false } : await findTemplate(this._itemTable);
      if (stale) return;
      const richSettings = withPreview(await linked, loadStylesheet);
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      this._model = model;
      this._modelError = '';
      this._modelNotice = loaded?.notice ?? '';
      this._isMulti = multi;
      this._blockOptions = processBlockOptions(options.filter((option) => !isVariantGroupRow(option)));
      if (model) {
        this._fieldDefinitions = [];
        this._fieldTemplate = null;
        this._generateFieldsContext = null;
        // Rich cells compare as one field, so saving rich text is not a structure change.
        this._modelRichCells = resolveModelFields(this._session.snapshot, model, { multi })
          .filter((field) => field.type === 'richtext' && field.target)
          .map(({ target }) => ({
            type: 'richtext', rowIndex: target.rowIndex, cellIndex: target.cellIndex, multi,
          }));
        this._richConfig = richSettings;
        this._watchPreview(richSettings);
        this._session.rich = this._richContext();
        if (this._session.rich) await this._loadRich();
        if (loadId !== this._fieldLoadId || !this.isConnected) return;
      }
      const row = multi
        ? match?.item.dom.rows[1] ?? await getMultiBlockTemplateRow(org, site, name) : null;
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      this._multiTemplateRow = row;
      if (model) return;
      if (!match && warnings.some((warning) => (
        normalizeBlockName(warning.name) === normalizeBlockName(name)
      ))) throw new Error(`The template for ${name} is unavailable. Retry loading the library.`);
      // A fallback example only has some of the selected tokens, so it is never a Repair target and
      // its broken metadata just means no fields.
      const { fallback } = match ?? {};
      this._generateFieldsContext = {
        org,
        site,
        name,
        variant,
        multi,
        templateRowCount: match && !fallback ? match.template.rows.length : null,
        librarySources: ext?.sources ?? [],
        blockPath: fallback ? undefined : match?.path,
      };
      const definitions = fallback ? tryFieldDefinitions(match, { multi, isOptional, rich })
        : buildBlockFieldDefinitions(match, { multi, isOptional, rich });
      // Definitions and their settings are published together, so they never mix selections.
      this._fieldDefinitions = definitions ?? [];
      this._fieldSchema = schema;
      this._richConfig = richSettings;
      this._watchPreview(richSettings);
      this._fieldTemplate = match ?? null;
      if (richProjection(this._fieldDefinitions)) await this._loadRich();
      this._session.rich = this._richContext();
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      if (!definitions || (match && 'fields' in match.item)) this._generateFieldsContext = null;
    } catch (error) {
      if (loadId !== this._fieldLoadId || !this.isConnected) return;
      this._libraryError = `Unable to load block fields: ${error.message}`;
      if (this._generateFieldsContext) {
        this._generateFieldsContext = {
          ...this._generateFieldsContext,
          validationError: error.message,
        };
      }
    }
  }

  _onGenerateFields() {
    const context = this._generateFieldsContext;
    const block = this._itemTable;
    if (!context || !block || block.name !== context.name
      || block.variant !== context.variant) return;
    const library = context.librarySources.length
      ? context.librarySources.map((source) => `- ${source}`).join('\n')
      : 'No block library is configured. Resolve the blocks library for this organization/site first.';
    const text = `Generate sidebar field definitions for the currently selected block variant.

Selected block:
- Organization/site: ${context.org}/${context.site}
- Block name: ${context.name}
- Variant: ${context.variant || '(no variant)'}
- Exact block table header: ${block.name}${block.variant ? ` (${block.variant})` : ''}
- Multi-item block: ${context.multi ? 'yes' : 'no'}
- Block library type config: ${context.multi ? `block=${context.name}, property=multi` : 'not configured as multi'}
${context.multi ? `- Library template sample items: ${context.templateRowCount ?? '(not loaded; inspect the library)'}
` : `- Library template content rows: ${context.templateRowCount ?? '(not loaded; inspect the library)'}
`}- Matching block library document: ${context.blockPath || 'Locate it by following the library index entries below.'}

Configured block library index sources:
${library}

Block type rules (authoritative):
- ONLY the selected block's type configuration in the block library editor sheet determines whether it is multi-item. Never infer this from row count, similar-looking rows, the block name, or the presence of a list.
- If the block is NOT configured as multi, generate fields for ALL N content rows, even if those rows look like repeated cards. They are not sample items to skip.
- If the block IS configured as multi, generate fields for ONLY the FIRST content row, regardless of N. Only in this case are later library rows sample items sharing the first row's schema.
- The block name/variant header is not included in N.

${context.validationError ? `Existing fields metadata failed sidebar validation:
${context.validationError}
Inspect and repair ONLY this variant's invalid fields entry. Reuse appropriate existing labels, but correct its rows/cells to the schema rules below. Do not duplicate per-item metadata rows.

` : ''}Inspect the block library before generating anything:
1. Open the configured library index source(s) and follow the block's document path. If a matching library document is listed above, inspect that document.
2. Find ONLY the "${context.name}" variant "${context.variant || '(no variant)'}". Match the actual block table header or block CSS classes, not just a display heading.
3. Read that variant's template rows, cells, text elements, images, lists, and blockquotes. Generate fields from the LIBRARY TEMPLATE, not from extra content in the current page. If the exact variant cannot be found or the source cannot be read, explain what is missing rather than inventing a schema.
${context.multi ? '4. Inspect ONLY the first item row after the block header to define its shared field schema.' : '4. Its field schema must describe all of the library template content rows.'}

Fields metadata format:
- Each library variant can have a "fields" entry in its associated "library-metadata". The entry's value is a nested table.
- The nested table starts with a single header cell containing "fields". This is a header, not an editable field.
- ${context.multi ? 'For this multi-item block, the fields table must contain exactly two rows: the Fields header and ONE content row describing only the first item. That item row must have the same number and order of cells as the first library item row. Every repeating item reuses this schema; do not duplicate the metadata rows.' : 'Subsequent rows mirror the template\'s content rows in the same order, with the same number and order of cells.'} Do not add the block name/variant header as a content row.
- Inside each metadata cell, put one plain paragraph per field label, in the same order as the template content. Use meaningful names, not type declarations or dropdown choices.
- Count each heading/paragraph, image/picture, or whole list as one field. Headings and paragraphs are both text; inline formatting and links do not create extra labels. For blockquotes, label their text blocks, not the wrapper. Ignore empty spacer paragraphs around image-only content.
- A list needs one label for the whole list, not one label per item. Keep the template's cell order and spans; multiple fields in one cell need multiple label paragraphs in that cell, not separate table rows.
- Use the exact label IGNORE to hide a field without changing subsequent field positions. For a key/value row, label the key IGNORE if it should not be edited, and give the value a meaningful label. Hidden fields still occupy their original positions.

${context.multi ? `Illustrative HTML ONLY: a repeating Cards block with THREE sample items and ONE shared first-item schema. These are table-row items, not a list field.
<div class="cards">
  <div><div><picture><img src="/first.png" alt="First"></picture></div><div><h2>First title</h2><p>$39.99</p><p><a href="/first">Shop now</a></p></div></div>
  <div><div><picture><img src="/second.png" alt="Second"></picture></div><div><h2>Second title</h2><p>$249.99</p><p><a href="/second">Shop now</a></p></div></div>
  <div><div><picture><img src="/third.png" alt="Third"></picture></div><div><h2>Third title</h2><p>$14.99</p><p><a href="/third">Shop now</a></p></div></div>
</div>
<div class="library-metadata">
  <div><div><p>fields</p></div><div>
    <table><tbody>
      <tr><td colspan="2"><p>fields</p></td></tr>
      <tr><td><p>Image</p></td><td><p>Title</p><p>Price</p><p>Link</p></td></tr>
    </tbody></table>
  </div></div>
</div>
` : `Illustrative HTML ONLY: the non-repeating Everything Block and its corresponding library metadata.
<div class="everything-block">
  <div><div>
    <h1>Hello World</h1><p>Tagline</p><picture><img src="/example.png"></picture>
    <ul><li>List</li><li>Item 2</li><li>Item 3</li></ul>
    <blockquote><p>A quote</p></blockquote><p>A paragraph</p><p><a href="https://google.com">A link</a></p>
  </div></div>
  <div><div><p>Color</p></div><div><p>Green</p></div></div>
  <div><div><p>Left side</p></div><div><p>Right side</p></div></div>
</div>
<div class="library-metadata">
  <div><div><p>fields</p></div><div><table>
    <tr><td colspan="2"><p>fields</p></td></tr>
    <tr><td colspan="2"><p>title</p><p>tagline</p><p>image</p><p>list below image</p><p>quote</p><p>paragraph</p><p>link</p></td></tr>
    <tr><td><p>IGNORE</p></td><td><p>Color</p></td></tr>
    <tr><td><p>Left Column</p></td><td><p>Right Column</p></td></tr>
  </table></div></div>
</div>
`}
Adapt the rows, cells, and labels to the actual selected library variant; do not blindly copy this example. Add the generated fields table to that variant's existing library metadata, or create associated library metadata if absent. Fill an empty fields entry if one exists. Preserve description, search tags, other metadata, all template content, and all other variants. Do not replace the block or edit the current page to add this schema. ${context.validationError ? 'Repair the existing invalid fields entry identified above; do not overwrite valid fields in other variants.' : 'If nonempty fields already exist in the source, report them rather than overwriting them.'} Show the generated table and identify the exact library document and variant to which it belongs.`;
    this._fieldsGenerationRequested = true;
    this._run('setPrompt', text, { autoSend: true });
  }

  async _onRefreshLibrary() {
    const { org, site } = this._hashState ?? {};
    const block = this._itemTable;
    if (this._refreshingLibrary || !org || !site
      || !block || block.name !== this._name
      || block.variant !== this._variant) return;
    this._refreshingLibrary = true;
    resetBlockLibraryCache();
    resetBlockOptionsCache();
    resetBlockModelCache();
    const loading = this._reloadLibrary();
    const loadId = this._fieldLoadId;
    try {
      await loading;
    } catch (error) {
      if (loadId === this._fieldLoadId && this.isConnected) {
        this._libraryError = `Unable to refresh block library: ${error.message}`;
      }
    } finally {
      this._refreshingLibrary = false;
    }
  }

  get _fields() {
    const options = this._blockOptions?.get(this._name);
    if (this._model) {
      const rich = this._richContext();
      this._session.rich = rich;
      return resolveModelFields(this._session.snapshot, this._model, { multi: this._isMulti })
        .map((field) => (field.type === 'richtext' && field.target
          ? { ...field, ...richValue(field, rich) } : field))
        .map((field) => {
          if (!field.optionsKey || field.readOnly) return field;
          const { values } = resolveFieldOptions(options, { binding: field.optionsKey });
          const error = `Option list not found in the options sheet: ${field.optionsKey}`;
          return values ? { ...field, values } : { ...field, readOnly: true, error };
        });
    }
    const block = this._itemTable;
    const definitions = this._fieldDefinitions ?? [];
    // Drafts and field values must compare rich cells the same way, through the same codec.
    const rich = this._richContext();
    this._session.rich = rich;
    const fields = this._isMulti
      ? Array.from({ length: block?.rows.length || 0 }, (_, itemIndex) => (
        resolveBlockFields(block, definitions, { itemIndex, rich })
      )).flat()
      : resolveBlockFields(block, definitions, { rich });
    return fields.map((field) => {
      const settings = this._fieldSchema.get(labelKey(field.label));
      const withOptions = (entry) => (entry.type === 'text' ? {
        ...entry,
        ...resolveFieldOptions(options, { binding: settings?.options, optionKey: entry.optionKey, type: settings?.type }),
      } : entry);
      return {
        ...withOptions(field),
        items: field.items?.map(withOptions),
        ...(settings ? { schema: settings } : {}),
      };
    });
  }

  /** `_fields` with `show-when` applied; `_fields` itself stays complete for the write path. */
  _projectFields() {
    if (this._model) {
      return projectModelConditions(this._fields, (field) => (
        field.target ? this._session.value(field, field.property || 'value') : ''));
    }
    return projectShowWhen(this._fields, (field) => this._session.value(field, 'value'));
  }

  _isHiddenKey(key) {
    return this._projectFields().fields.some((field) => field.key === key && field.hidden);
  }

  // A control removed by its rule blurs; that blur must not save. The draft is kept for when it shows again.
  _commitUnlessHidden(owner, commit) {
    return this._isHiddenKey(owner.key) ? Promise.resolve(null) : commit();
  }

  // An accepted choice on a controller renders its dependents before the write finishes.
  _pickOption(field, value, validate) {
    const pending = this._commitValidatedText(field, value, validate);
    if (inList(field.values ?? [], value) && this._projectFields().controllers.has(field.key)) this.requestUpdate();
    return pending;
  }

  // A text draft is not reactive; render now when it can show or hide another field.
  _draftText(field, value, validate) {
    this._draftValue(field, value, validate);
    if (this._projectFields().controllers.has(field.key)) this.requestUpdate();
  }

  _viewContext() {
    return {
      connection: this._connection,
      documentId: this._session?.snapshot?.documentId,
      block: this._itemTable?.target,
    };
  }

  willUpdate(changed) {
    super.willUpdate?.(changed);
    this._validation = this._readValidation();
    this._captureSections();
    this._focusIntent = null;
    const view = this._viewContext();
    const control = this.shadowRoot?.activeElement;
    const key = control?.closest?.('[data-field-key]')?.dataset.fieldKey;
    if (key && sameView(this._renderedView, view) && this._isHiddenKey(key)) this._focusIntent = { ...view, control };
  }

  // When the hidden control took focus with it (focus is nowhere else), focus the Block button.
  updated(changed) {
    super.updated?.(changed);
    this._reconcileSections();
    this._announceValidation();
    const intent = this._focusIntent;
    this._renderedView = this._viewContext();
    if (!intent || !this.isConnected || !sameView(intent, this._renderedView)
      || this.shadowRoot.contains(intent.control) || this.shadowRoot.activeElement) return;
    const outer = this.getRootNode().activeElement;
    if (outer && outer !== document.body && outer !== document.documentElement) return;
    const button = this.shadowRoot.querySelector('.ew-block-name');
    if (button && !button.disabled && !button.closest('[inert]')) button.focus();
  }

  _captureField(field) {
    if (this._disabled || this._documentBusy || !this._itemTable || !field.target || field.readOnly
      || !this._fields.flatMap((current) => [current, ...(current.items ?? [])])
        .some((current) => current.key === field.key && !current.readOnly)) return null;
    return this._session.capture(field.target);
  }

  _isFieldTargetCurrent(target) {
    const { snapshot } = this._session;
    return this.isConnected && !this._disabled && snapshot?.documentId === target.documentId
      && snapshot.liveBlockSignature === target.liveBlockSignature
      && snapshot.revision === target.revision && sameTarget(target.target, this._itemTable?.target);
  }

  _commitText(field, value) {
    const property = field.property || 'value';
    if (property === 'value' && field.values?.length && !inList(field.values, value)) {
      this.requestUpdate();
      return Promise.resolve(null);
    }
    const type = { alt: 'setImageAlt', href: 'setLink' }[property] || 'setText';
    return this._commitValue(field, property, value, type);
  }

  // Lit does not reset a `.checked` it thinks is unchanged, so undo the browser's check and let the
  // next render show the queued draft, or the kept value if the choice is rejected.
  _chooseOption(field, value, rendered, event) {
    for (const radio of event.currentTarget.closest('[role="radiogroup"]').querySelectorAll('input')) {
      radio.checked = radio.value === rendered;
    }
    const pending = this._commitText(field, value);
    this.requestUpdate();
    return pending;
  }

  async _commitValue(field, property, value, type, owner = field) {
    if (this._disabled || !field.target || field.readOnly) return null;
    const session = this._session;
    const connection = this._connection;
    const errorGeneration = this._fieldErrorGeneration;
    const key = session.draft(field, property, value);
    const draft = session.drafts.get(key);
    const image = property === ALT_STATE;
    const review = image && this._captureReview(value);
    const pending = this._fieldWriteQueue.then(async () => {
      while (this.isConnected && this._connection === connection && this._documentOperation) {
        // eslint-disable-next-line no-await-in-loop
        await this._documentOperation;
      }
      if (!this.isConnected || this._connection !== connection
        || this._session !== session || session.drafts.get(key) !== draft
        || this._fieldErrorGeneration !== errorGeneration
        || OUT_OF_SYNC_ERRORS.has(this._fieldErrorCode)) return null;
      if (property === 'linkValue' && this._isHiddenKey(owner.key)) return null;
      // Alt text and Decorative share one draft: only the latest of their queued intents is written.
      if (image && (draft.value !== value || this._isHiddenKey(field.key))) return null;
      const edit = session.edit(field, property, value);
      if (!edit) return null;
      const current = this._fields.flatMap((entry) => [entry, ...(entry.items || [])])
        .find((entry) => entry.key === field.key && !entry.readOnly);
      if (edit.conflict || !current || this._disabled) {
        this._setFieldError({ code: 'STALE_LIVE' });
        return null;
      }
      // The option list may have changed while this write waited.
      if (property === 'value' && (field.values?.length || current.values?.length)
        && !inList(current.values ?? [], value)) {
        if (session.drafts.get(key) === draft && draft.value === value) session.drafts.delete(key);
        this.requestUpdate();
        return null;
      }
      const link = property === 'linkValue' ? readLinkPair(value) : null;
      const buttonStyle = link?.buttonStyle;
      const payload = link
        ? { href: link.href, ...(buttonStyle !== null && buttonStyle !== current.buttonStyle ? { buttonStyle } : {}) }
        : { [property === 'href' ? 'href' : 'value']: image ? JSON.parse(value)[1] : value };
      const result = await this._apply(edit.request, { type, target: edit.request.target, ...payload });
      const answered = result && this.isConnected && this._connection === connection
        && session.drafts.get(key) === draft;
      const acknowledged = answered && (session.acknowledge(edit, property, value, result.reply)
        || (image && this._acknowledgeStoredAlt(edit, value, result.reply)));
      if (answered && !acknowledged) this._setFieldError({ code: 'STALE_LIVE' });
      if (acknowledged && image) this._settleReview(value, result.reply, edit.request.target, review);
      this.requestUpdate();
      return result;
    });
    this._fieldWriteQueue = pending;
    return pending;
  }

  // Plain text must come back exactly as sent, but the host may normalize alt text as it stores it: the
  // exact reply for the same image source is what the page now holds, so the sidebar settles to it.
  _acknowledgeStoredAlt(edit, sent, reply) {
    const stored = replyField(reply, edit.request.target)?.[ALT_STATE];
    if (!stored || JSON.parse(stored)[0] !== JSON.parse(sent)[0]
      || !this._session.acknowledge(edit, ALT_STATE, stored, reply)) return false;
    if (this._session.drafts.get(edit.key)?.value === sent) this._session.drafts.delete(edit.key);
    return true;
  }

  // A reply that dropped or added the empty alt did not store what the author chose, so it is no review.
  _settleReview(sent, reply, target, review) {
    const [, intended] = JSON.parse(sent);
    const [, alt] = JSON.parse(replyField(reply, target)[ALT_STATE]);
    if ((alt === null) !== (intended === null) || (alt === '') !== (intended === '')) {
      this._setFieldError({ code: 'ALT_NOT_STORED', message: 'The page did not keep this alt text as entered. The sidebar shows what it kept.' });
    } else if (review && this._altReminders.get(review.key) === review.reminder) {
      this._review(review, target, reply.blocks);
    }
  }

  // The session keys drafts by target, which is not the field key for model fields.
  _draftKey(field, property) {
    return `${targetKey(field.target)}:${property}`;
  }

  // Text identical to the stored alt is no edit, so visiting untouched whitespace-only alt keeps it. A text
  // input strips line breaks from its value, so the stripped form of a multi-line alt is no edit either.
  _altToken(field, text) {
    const base = this._session.drafts.get(this._draftKey(field, ALT_STATE))?.base ?? field[ALT_STATE];
    const [src] = JSON.parse(this._session.value(field, ALT_STATE));
    const [, stored] = JSON.parse(base);
    if (text === stored || text === stored?.replace(/[\r\n]/g, '')) return JSON.stringify([src, stored]);
    return altToken(src, text);
  }

  _draftAlt(field, text) {
    const state = this._session.value(field, ALT_STATE);
    const next = this._altToken(field, text);
    this._session.drafts.get(this._session.draft(field, ALT_STATE, next)).text = text;
    if (next !== state) this.requestUpdate();
  }

  // Enter on unchanged text confirms a replaced image's alt text without writing it.
  _commitAlt(field, text, confirm = false) {
    const next = this._altToken(field, text);
    const draft = this._session.drafts.get(this._draftKey(field, ALT_STATE));
    if (confirm && next === (draft?.base ?? field[ALT_STATE])) return this._confirmAlt(field, next, draft);
    return this._commitValue(field, ALT_STATE, next, 'setImageAlt');
  }

  // Lit does not reset a `.checked` it thinks is unchanged, so the box shows the queued draft on the next render.
  _toggleDecorative(field, rendered, event) {
    event.currentTarget.checked = rendered;
    const [src] = JSON.parse(this._session.value(field, ALT_STATE));
    const pending = this._commitValue(field, ALT_STATE, JSON.stringify([src, rendered ? null : '']), 'setImageAlt');
    const draft = this._session.drafts.get(this._draftKey(field, ALT_STATE));
    if (draft) delete draft.text;
    this.requestUpdate();
    return pending;
  }

  _confirmAlt(field, token, draft) {
    const session = this._session;
    const connection = this._connection;
    const errorGeneration = this._fieldErrorGeneration;
    const request = draft ? session.capture(draft.target, draft.snapshot) : session.capture(field.target);
    const review = this._captureReview(token);
    if (!review) return this._fieldWriteQueue;
    const pending = this._fieldWriteQueue.then(async () => {
      while (this.isConnected && this._connection === connection && this._documentOperation) {
        // eslint-disable-next-line no-await-in-loop
        await this._documentOperation;
      }
      const current = this._fields.find((entry) => entry.key === field.key && !entry.readOnly);
      if (!this.isConnected || this._connection !== connection || this._session !== session
        || this._fieldErrorGeneration !== errorGeneration || OUT_OF_SYNC_ERRORS.has(this._fieldErrorCode)
        || this._isHiddenKey(field.key) || !this._isFieldTargetCurrent(request)
        || current?.[ALT_STATE] !== token || session.value(current, ALT_STATE) !== token
        || this._altReminders.get(review.key) !== review.reminder) return null;
      this._review(review, request.target, session.snapshot.blocks);
      this.requestUpdate();
      return null;
    });
    this._fieldWriteQueue = pending;
    return pending;
  }

  _renderAltField(field, disabled, locked) {
    const id = `ew-block-field-${field.key}`;
    const [, alt] = JSON.parse(this._session.value(field, ALT_STATE));
    const decorative = alt === '';
    const typed = this._session.drafts.get(this._draftKey(field, ALT_STATE))?.text;
    const validation = this._fieldValidation(`${field.key}-${decorative ? 'decorative' : 'alt'}`);
    const describedBy = validation.describedBy || nothing;
    return html`
      <label for="${id}-alt">Alt text</label>
      <input id="${id}-alt" class="nx-input" type="text" .value=${typed ?? alt ?? ''}
        aria-describedby=${decorative ? nothing : describedBy}
        ?disabled=${decorative} ?readonly=${disabled}
        @focus=${() => this._session.draft(field, ALT_STATE, this._session.value(field, ALT_STATE))}
        @input=${(e) => this._draftAlt(field, e.target.value)}
        @keydown=${(e) => { if (e.key === 'Enter') this._commitAlt(field, e.target.value, true); }}
        @blur=${(e) => this._commitUnlessHidden(field, () => this._commitAlt(field, e.target.value))}>
      <label class="ew-block-choice">
        <input type="checkbox" id="${id}-decorative" .checked=${decorative} ?disabled=${locked}
          aria-describedby=${decorative ? describedBy : nothing}
          @change=${(e) => this._toggleDecorative(field, decorative, e)}>
        Decorative
      </label>
      ${validation.notes}`;
  }

  // The preview stylesheet only styles the editing surface, so fields are published before it arrives, and
  // its failure is a warning beside an editor that keeps working, with its draft.
  _watchPreview(settings) {
    this._richWarning = '';
    settings.sheet?.catch(() => {
      if (this._richConfig !== settings) return;
      this._richWarning = previewWarning(settings);
      this.requestUpdate();
    });
  }

  // The codec for the site's custom styles, once DA's modules have loaded.
  get _richCodec() { return this._richCodecs?.(this._richConfig.styles); }

  // The selected block's rich cells and, once loaded, the codec that reads them.
  _richContext() {
    const definitions = (this._model ? this._modelRichCells : this._fieldDefinitions) ?? [];
    const inspectCell = this._richCodec?.inspectCell;
    const projection = richProjection(definitions);
    return projection && (inspectCell ? { ...projection, inspectCell } : projection);
  }

  // Loaded on first use, so blocks without rich text never load DA's parser.
  _loadRich() {
    if (this._richReady || this._richLoading) return this._richLoading;
    this._richError = '';
    const codecs = import('./rich/codec.js').then((module) => module.loadRichCodecs());
    this._richLoading = Promise.all([codecs, import('./rich-text.js')]).then(([loaded]) => {
      this._richCodecs = loaded;
      this._richReady = true;
    }, (error) => {
      this._richError = `The rich text editor is unavailable: ${error.message}`;
    }).finally(() => {
      this._richLoading = null;
      this.requestUpdate();
    });
    return this._richLoading;
  }

  // The session keys drafts by target, which is not the field key for model fields.
  _richDraftKey(key) {
    const field = this._fields.find((entry) => entry.key === key);
    return `${field?.target ? targetKey(field.target) : key}:value`;
  }

  _richChange(key, value, pendingBase) {
    const field = this._fields.find((entry) => entry.key === key);
    if (!field?.target || field.readOnly) return;
    const draft = this._session.drafts.get(this._richDraftKey(key));
    // Text composed while a newer live value waited was built on the older one, so it is drafted against that.
    const base = pendingBase ?? field.value;
    if (value === (draft?.base ?? base)) {
      if (draft) this._discardRich(key);
      return;
    }
    this._session.drafts.get(this._session.draft({ ...field, value: base }, 'value', value)).rich = true;
    this.requestUpdate();
  }

  _discardRich(key) {
    this._session.drafts.delete(this._richDraftKey(key));
    this.requestUpdate();
  }

  /** Saves the latest rich text draft for the field, superseding saves still waiting in the queue. */
  _saveRich(key) {
    const session = this._session;
    const connection = this._connection;
    const errorGeneration = this._fieldErrorGeneration;
    const draftKey = this._richDraftKey(key);
    const draft = session.drafts.get(draftKey);
    if (!draft) return this._fieldWriteQueue;
    draft.saveGeneration = (draft.saveGeneration ?? 0) + 1;
    const generation = draft.saveGeneration;
    const pending = this._fieldWriteQueue.then(async () => {
      while (this.isConnected && this._connection === connection && this._documentOperation) {
        // eslint-disable-next-line no-await-in-loop
        await this._documentOperation;
      }
      if (!this.isConnected || this._connection !== connection
        || session.drafts.get(draftKey) !== draft
        || draft.saveGeneration !== generation || this._fieldErrorGeneration !== errorGeneration
        || (OUT_OF_SYNC_ERRORS.has(this._fieldErrorCode) && this._fieldErrorCode !== 'STALE_LIVE')
        // An unconfirmed write may have landed: only a newer live document can show what is there.
        || (draft.unconfirmed !== undefined && draft.unconfirmed === session.snapshot?.revision)) return null;
      const field = this._fields.find((entry) => entry.key === key && !entry.readOnly);
      if (!field || this._disabled) {
        this._setFieldError({ code: 'STALE_LIVE' });
        return null;
      }
      const { value } = draft;
      const edit = session.edit(field, 'value', value);
      if (!edit) return null;
      if (edit.conflict) {
        this._setFieldError({ code: 'STALE_LIVE' });
        return null;
      }
      const result = await this._apply(edit.request, {
        type: 'setCellHtml', target: edit.request.target, value, styles: this._richConfig.styles,
      });
      const current = this.isConnected && this._connection === connection && session.drafts.get(draftKey) === draft;
      // A write that certainly did not happen can be retried at once.
      const unwritten = !result && (this._fieldErrorCode === 'BUSY' || this._fieldErrorUnsent);
      if (current && !unwritten && !(result && session.acknowledgeRich(edit, result))) {
        draft.unconfirmed = session.snapshot?.revision;
        if (result) {
          this._setFieldError({
            code: 'UNCONFIRMED',
            message: 'The page did not confirm this change. Wait for the page to update before saving again.',
          });
        }
      }
      this.requestUpdate();
      return result;
    });
    this._fieldWriteQueue = pending;
    return pending;
  }

  // The button disables itself while the host writes, which drops focus to the page. Focus returns
  // to Save or to the text unless the author has moved it elsewhere meanwhile.
  _saveRichFromButton(key, saveButton) {
    const editor = saveButton.parentElement?.parentElement?.querySelector('ew-rich-text');
    const restore = async () => {
      await this.updateComplete;
      await editor?.updateComplete;
      const active = this.shadowRoot?.activeElement;
      if (!saveButton.isConnected || !document.hasFocus() || (active && active !== saveButton)) return;
      if (!saveButton.disabled && this._session.drafts.has(this._richDraftKey(key))) saveButton.focus();
      else editor?.focusEditor?.();
    };
    const pending = this._saveRich(key);
    pending.then(restore, restore);
    return pending;
  }

  _renderRichField(field) {
    const { notes } = this._renderFieldNotes(field);
    return html`<label>${field.label}</label>${this._renderRichControl(field)}${notes}`;
  }

  _renderRichControl(field) {
    const draft = this._session.drafts.get(this._richDraftKey(field.key));
    const dirty = !!draft && draft.value !== draft.base;
    const discard = html`<button type="button" class="nx-form-btn-secondary"
      @click=${() => this._discardRich(field.key)}>Discard changes</button>`;
    // Loading and dependency state come first: until the codec runs, no cell is known to be lossy.
    if (this._richError) return html`<p class="nx-input-error-msg" role="alert">${this._richError}</p>`;
    if (!this._richReady) return html`<p>Loading editor…</p>`;
    const policy = richCapabilities(field.schema, this._richConfig);
    if (policy.error) return html`<p class="nx-input-error-msg" role="alert">${policy.error}</p>`;
    if (field.readOnly) {
      return html`<p>${field.reason || "This content is read-only: the rich text editor can't edit it here."}</p>
        ${dirty ? html`
          <p class="nx-input-error-msg" role="alert">This block changed on the canvas, so your unsaved changes can't be saved.</p>
          ${discard}` : nothing}`;
    }
    const { help = '', default: value = '' } = field.schema ?? {};
    const target = `${this._richTarget}:${field.key}`;
    const description = [help, value && `Default: ${value}`].filter(Boolean);
    const editorConfig = {
      codec: this._richCodec,
      target,
      policy,
      label: field.label,
      description,
      site: this._richConfig,
    };
    return html`
      ${this._richWarning ? html`<p class="ew-block-field-warning" role="status">${this._richWarning}</p>` : nothing}
      <ew-rich-text .value=${this._session.value(field, 'value')}
        .config=${editorConfig}
        .disabled=${this._disabled || this._documentBusy}
        @ew-rich-text-change=${(event) => this._richChange(field.key, event.detail, event.target.pendingBase)}></ew-rich-text>
      <div>
        <button type="button" class="nx-form-btn-primary"
          ?disabled=${!dirty || this._disabled || this._documentBusy}
          @click=${(event) => this._saveRichFromButton(field.key, event.currentTarget)}>Save changes</button>
        ${dirty && !this._fieldError ? discard : nothing}
      </div>`;
  }

  _setFieldError(error, action) {
    this._fieldErrorGeneration += 1;
    this._fieldErrorCode = error.code || '';
    this._fieldErrorUnsent = error.unsent === true;
    this._fieldError = OUT_OF_SYNC_ERRORS.has(error.code)
      ? `${error.code}: The document or selection changed. Discard changes to use the current values.`
      : `${error.code || action}: ${error.message}`;
  }

  async _run(action, ...args) {
    const connection = this._connection;
    this._fieldError = '';
    this._fieldErrorCode = '';
    this._fieldErrorUnsent = false;
    try {
      if (!this._actions?.[action]) throw new Error('This feature is unavailable with the standard SDK.');
      return await this._actions[action](...args);
    } catch (error) {
      if (this.isConnected && this._connection === connection) {
        this._setFieldError(error, action);
      }
      return null;
    }
  }

  async _apply(request, change) {
    if (this._documentBusy) {
      this._fieldErrorCode = 'BUSY';
      this._fieldError = 'Wait for the current document operation.';
      return null;
    }
    this._documentBusy = true;
    const operation = this._run('applyChanges', {
      ...request, changes: Array.isArray(change) ? change : [change],
    });
    this._documentOperation = operation;
    try {
      return await operation;
    } finally {
      if (this._documentOperation === operation) {
        this._documentBusy = false;
        this._documentOperation = null;
      }
    }
  }

  _rowContext() {
    if (!this._fieldTemplate || this._isMulti || !this._itemTable) return null;
    return {
      request: this._session.capture(this._itemTable.target),
      template: this._fieldTemplate,
      loadId: this._fieldLoadId,
      connection: this._connection,
    };
  }

  _rowContextCurrent(context) {
    return context && this.isConnected && !this._documentBusy
      && context.connection === this._connection && context.loadId === this._fieldLoadId
      && context.template === this._fieldTemplate && this._isFieldTargetCurrent(context.request);
  }

  _defaultFor(label) {
    return this._fieldSchema.get(labelKey(label))?.default;
  }

  _rowDefaults(row, request, rowIndex) {
    const values = rowDefaultValues(row, (label) => this._defaultFor(label));
    return values.map(({ cellIndex, fieldIndex, value }) => ({
      type: 'setText',
      target: { ...request.target, rowIndex, cellIndex, fieldIndex },
      value,
    }));
  }

  _addRowChanges(block, row, request) {
    const plan = planRowInsertion(block, this._fieldDefinitions, row.index, {
      defaultFor: (label) => this._defaultFor(label),
    });
    const example = this._fieldTemplate.item.dom.rows[row.index + 1];
    if (!plan || !example) return null;
    const { target } = request;
    return {
      changes: [
        { type: 'appendBlockRow', target, html: example.outerHTML },
        ...(plan.append ? [] : [{ type: 'moveBlockRow', target, from: block.rows.length, to: plan.index }]),
        ...this._rowDefaults(row, request, plan.index),
      ],
    };
  }

  _removeRowChanges(block, row, request) {
    const rowIndex = block.rows.length > 1 ? planRowRemoval(block, this._fieldDefinitions, row.index) : null;
    return rowIndex === null ? null : { changes: [{ type: 'deleteBlockRow', target: request.target, rowIndex }] };
  }

  async _onRowAction(templateIndex, action, context) {
    if (!this._rowContextCurrent(context)) return;
    const block = this._itemTable;
    const map = mapBlockRows(block, this._fieldDefinitions);
    const row = map?.rows[templateIndex];
    if (!row?.optional || map.invalid.has(templateIndex)) return;
    const request = this._session.capture(block.target);
    const plan = action === 'add' ? this._addRowChanges(block, row, request) : this._removeRowChanges(block, row, request);
    if (!plan) return;
    await this._keepFocus(async () => {
      const result = await this._apply(request, plan.changes);
      // An accepted structural change reloads the template; focus waits for that render.
      await this._libraryLoading?.catch(() => {});
      return result;
    }, () => (this._sameBlockSelected(context) ? this._rowFocusTarget(templateIndex, action) : null));
  }

  // The write changes the revision, so only the connection, document and selected block are compared.
  _sameBlockSelected({ connection, request }) {
    return this.isConnected && !this._disabled && connection === this._connection
      && this._session.snapshot?.documentId === request.documentId
      && sameTarget(request.target, this._itemTable?.target);
  }

  // After an add, the new row's first field; otherwise the row's opposite action, or the block name.
  _rowFocusTarget(templateIndex, action) {
    const root = this.renderRoot ?? this.shadowRoot;
    const marker = `[data-template-row="${templateIndex}"]`;
    const usable = (control) => control && !control.disabled && !control.readOnly
      && !control.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')
      && control.getClientRects().length && getComputedStyle(control).visibility === 'visible';
    const field = `.ew-block-field${marker}`;
    const inputs = action === 'add'
      ? root.querySelectorAll(`${field} input:not([type="file"]), ${field} textarea, ${field} nx-picker, ${field} button`) : [];
    const toggle = `button${marker}[data-row-action="${action === 'add' ? 'remove' : 'add'}"]`;
    return [...inputs, ...root.querySelectorAll(toggle), root.querySelector('.ew-block-name')].find(usable);
  }

  _renderOptionalFields(map, fields, keyed) {
    const context = this._rowContext();
    return html`
      ${map.rows.map((row) => {
        const present = map.bindings.has(row.index);
        const absent = map.absent.has(row.index);
        const action = present ? 'remove' : 'add';
        const available = row.optional && !map.invalid.has(row.index) && (present || absent);
        const insertable = absent && planRowInsertion(this._itemTable, this._fieldDefinitions, row.index, {
          defaultFor: (label) => this._defaultFor(label),
        });
        const finalRow = present && this._itemTable.rows.length <= 1;
        const removable = present && planRowRemoval(this._itemTable, this._fieldDefinitions, row.index) !== null;
        const reasonId = `ew-row-${row.index}-reason`;
        return html`
          <section class="ew-block-row" aria-label=${row.label || `Row ${row.index + 1}`}>
            ${available && context ? html`
              ${removable || finalRow || insertable ? html`
                <button type="button" class="nx-form-btn-secondary ew-block-row-action"
                  data-template-row=${row.index} data-row-action=${action}
                  ?disabled=${this._disabled || this._documentBusy || finalRow}
                  aria-describedby=${finalRow ? reasonId : nothing}
                  @click=${() => this._onRowAction(row.index, action, context)}>
                  ${`${present ? 'Remove' : 'Add'} ${row.label}`}
                </button>
                ${finalRow ? html`<p id=${reasonId} class="ew-block-field-help">At least one content row must remain.</p>` : nothing}
              ` : html`<p class="ew-block-field-help">${row.label}: ${present ? 'Remove' : 'Add'} this row in the document.</p>`}
            ` : nothing}
            ${fields.filter((field) => field.rowIndex === row.index).map((field) => this._renderField(field, keyed))}
          </section>`;
      })}
      ${this._renderExtraRows(map)}
    `;
  }

  _renderExtraRows(map) {
    const extras = describeExtraRows(this._itemTable, map);
    return extras.length ? html`
      <section class="ew-block-extra-rows" aria-labelledby="ew-extra-rows-note">
        <p id="ew-extra-rows-note" class="ew-block-field-help">
          ${extras.length === 1 ? 'This row does' : `These ${extras.length} rows do`} not match the template. Edit them in the document.
        </p>
        <ul>${extras.map((row) => html`
          <li>${row.label}: ${row.duplicate ? 'duplicate key' : 'no matching template row'}</li>`)}
        </ul>
      </section>` : nothing;
  }

  _renderModelOptional(field) {
    const action = field.missing ? 'add' : 'remove';
    const reason = field.optional?.error;
    const reasonId = `${field.key}-optional-reason`;
    return html`
      <button type="button" class="nx-form-btn-secondary ew-block-row-action"
        data-model-field=${field.name} data-row-action=${action}
        ?disabled=${this._disabled || this._documentBusy || !!reason}
        aria-describedby=${reason ? reasonId : nothing}
        @click=${() => this._onModelOptional(field, action)}>
        ${`${field.missing ? 'Add' : 'Remove'} ${field.label}`}
      </button>
      ${reason ? html`<p id=${reasonId} class="ew-block-field-help">${reason}</p>` : nothing}`;
  }

  async _onModelOptional(field, action) {
    const context = { connection: this._connection, request: this._session.capture(this._itemTable?.target) };
    const changes = field.optional?.changes;
    if (!changes || !context.request || this._disabled || this._documentBusy) return;
    const { target } = context.request;
    const batch = changes.map(({
      rowIndex, cellIndex, fieldIndex, ...change
    }) => (change.type === 'setText'
      ? { ...change, target: { ...target, rowIndex, cellIndex, fieldIndex } }
      : { ...change, target, rowIndex, cellIndex }));
    await this._keepFocus(async () => {
      const result = await this._apply(context.request, batch);
      await this._libraryLoading?.catch(() => {});
      return result;
    }, () => {
      if (!this._sameBlockSelected(context)) return null;
      const root = this.renderRoot ?? this.shadowRoot;
      const next = action === 'add' ? 'remove' : 'add';
      return root.querySelector(`button[data-model-field="${field.name}"][data-row-action="${next}"]`)
        ?? root.querySelector('.ew-block-name');
    });
  }

  _renderField(field, keyed = false) {
    if (field.hidden) return nothing;
    if (field.missing) {
      return html`
        <div class="nx-form-field ew-block-field" data-field=${field.label}>
          <span class="ew-block-field-label">${field.label}</span>
          <p class="ew-block-field-help">Not on this page.</p>
          ${this._renderModelOptional(field)}
        </div>`;
    }
    const locked = this._disabled || !field.target || field.readOnly;
    const disabled = locked || this._documentBusy;
    const queued = usesRadios(field) || field.href !== undefined
      || field.items?.some((item) => item.href !== undefined);
    const image = field.type === 'image' ? this._renderFieldNotes(field) : null;
    const validation = image ? this._fieldValidation(field.key, image.describedBy) : null;
    let control = nothing;
    if (field.modelField && field.property === 'href') {
      control = isVideoField(field) ? this._renderVideoField(field, disabled, locked)
        : this._renderModelLink(field, locked);
    } else if (this._isModelAlt(field)) control = this._renderModelAlt(field, disabled, locked);
    else if (field.type === 'text' || (field.modelField && field.property !== 'value')) {
      control = isVideoField(field) ? this._renderVideoField(field, disabled, locked)
        : this._renderTextField(field, disabled, undefined, locked);
    }
    if (field.type === 'list') control = this._renderListField(field, disabled, locked);
    if (field.type === 'richtext') control = this._renderRichField(field);
    return html`
          <div class="nx-form-field ew-block-field ${field.type === 'list' || field.href !== undefined ? 'ew-block-field-group' : ''}"
            data-field=${field.label} data-field-key=${keyed ? field.key : nothing} ?inert=${this._documentBusy && !queued}
            data-template-row=${field.rowStatus ? field.rowIndex : nothing}
            aria-disabled=${(queued ? locked : disabled) || field.readOnly}>
            ${field.type === 'image' && (!field.modelField || field.property === 'value') ? html`
              <label>${field.label}</label>
              ${field.value ? html`<img class="ew-block-field-image"
                src=${this._imagePreviews?.get(field.previewSrc || field.value) ?? nothing}
                alt=${field.alt || ''}>` : nothing}
              <input type="file" hidden accept=${Object.values(IMAGE_FILE_TYPES).join(',')}
                ?disabled=${disabled} @change=${this._uploadImage}>
              <button type="button" class="nx-form-btn-secondary"
                id=${validation.notes === nothing ? nothing : `ew-block-field-${field.key}`}
                aria-label=${`Replace ${field.label || 'image'}`}
                aria-describedby=${validation.describedBy || nothing}
                aria-invalid=${validation.invalid}
                ?disabled=${disabled} @click=${(event) => this._chooseImage(field, event)}>
                Replace image
              </button>
              ${validation.notes}
              ${image.notes}
              ${field.target && !field.readOnly && !field.error && field[ALT_STATE] !== undefined && !field.modelField
    ? this._renderAltField(field, disabled, locked) : nothing}
            ` : control}
            ${field.error ? html`<span class="nx-input-error-msg" role="alert">${field.error}</span>` : nothing}
            ${field.optional && !field.readOnly ? this._renderModelOptional(field) : nothing}
          </div>`;
  }

  _captureSections() {
    const changes = new Map();
    for (const section of this.shadowRoot.querySelectorAll('.ew-block-field-section')) {
      const key = section.dataset.sectionKey;
      if (section.open !== (this._sectionStates.get(key) ?? true)) changes.set(key, section.open);
    }
    changes.forEach((open, key) => this._sectionStates.set(key, open));
  }

  _reconcileSections() {
    for (const section of this.shadowRoot.querySelectorAll('.ew-block-field-section')) {
      const open = this._sectionStates.get(section.dataset.sectionKey) ?? true;
      if (section.open !== open) section.open = open;
    }
  }

  _onSectionToggle(event) {
    if (!this.shadowRoot.contains(event.currentTarget)) return;
    this._captureSections();
    this._reconcileSections();
  }

  _renderFieldList(fields, configured) {
    // Model containers and tabs carry `section`; the fields sheet names one in its `section` column.
    const sectionOf = (field) => field.section ?? (field.schema?.section ? {
      id: labelKey(field.schema.section), label: field.schema.section.trim(), collapsible: true,
    } : null);
    if (!fields.some(sectionOf)) {
      return fields.map((field) => this._renderField(field, configured));
    }
    const sections = groupBy(fields.filter(sectionOf), (field) => sectionOf(field).id);
    return fields.map((field) => {
      const section = sectionOf(field);
      if (!section) return this._renderField(field, configured);
      const members = sections.get(section.id);
      sections.delete(section.id);
      if (!members?.some((member) => !member.hidden)) return nothing;
      const help = section.description ? html`<p class="ew-block-field-help">${section.description}</p>` : nothing;
      const content = members.map((member) => this._renderField(member, configured));
      if (!section.collapsible) {
        return html`
          <fieldset class="ew-block-field-container"><legend>${section.label}</legend>${help}${content}</fieldset>`;
      }
      const key = JSON.stringify([normalizeBlockName(this._name), tokenKeys(this._variant).sort(), section.id]);
      return html`
        <details class="ew-block-field-section" data-section-key=${key} open @toggle=${this._onSectionToggle}>
          <summary>${section.label}</summary>
          ${help}${content}
        </details>`;
    });
  }

  _renderEditError(inert = false) {
    if (!this._fieldError) return nothing;
    return html`
      <p class="nx-input-error-msg" role="alert">${this._fieldError}</p>
      ${this._session.drafts.size || OUT_OF_SYNC_ERRORS.has(this._fieldErrorCode) ? html`
        <button type="button" class="nx-form-btn-secondary" ?inert=${inert}
          @click=${this._discardDrafts}>Discard changes</button>` : nothing}`;
  }

  _renderFields() {
    const { fields, configured } = this._isMulti ? {} : this._projectFields();
    const map = !this._isMulti && mapBlockRows(this._itemTable, this._fieldDefinitions);
    return html`
      ${this._model || this._modelError || this._modelNotice ? html`
        <button type="button" class="nx-form-btn-secondary"
          ?disabled=${this._refreshingLibrary}
          @click=${this._onRefreshLibrary}>${this._refreshingLibrary ? 'Refreshing...' : 'Refresh model'}</button>
      ` : nothing}
      ${this._generateFieldsContext ? html`
        <button type="button" class="nx-form-btn-secondary ew-block-generate-fields"
          ?inert=${this._documentBusy} ?disabled=${this._refreshingLibrary}
          @click=${this._onGenerateFields}>
          ${this._generateFieldsContext.validationError ? 'Repair fields' : 'Generate fields'}
        </button>
      ` : nothing}
      ${this._fieldsGenerationRequested && !this._fieldDefinitions.length ? html`
        <button type="button" class="nx-form-btn-secondary ew-block-refresh-library"
          ?inert=${this._documentBusy} ?disabled=${this._refreshingLibrary} @click=${this._onRefreshLibrary}>
          ${this._refreshingLibrary ? 'Refreshing...' : 'Refresh'}
        </button>
      ` : nothing}
      ${map ? this._renderOptionalFields(map, fields, configured) : nothing}
      ${this._isMulti || map ? nothing : this._renderFieldList(fields, configured)}
      ${this._libraryError ? html`<p class="nx-input-error-msg" role="alert">${this._libraryError}</p>` : nothing}
      ${this._modelError ? html`<p class="nx-input-error-msg" role="alert">${this._modelError}</p>` : nothing}
      ${this._modelNotice ? html`<p class="ew-block-model-notice" role="status">${this._modelNotice}</p>` : nothing}
      ${this._renderEditError(this._documentBusy)}`;
  }

  _captureVariantContext() {
    const { org, site } = this._hashState ?? {};
    if (!this._hasBlock || !this._itemTable || !org || !site) return null;
    return {
      org,
      site,
      name: normalizeBlockName(this._name),
      documentId: this._session.snapshot?.documentId,
      target: this._itemTable.target,
    };
  }

  _sameVariantContext(a, b) {
    return !!a && !!b && a.org === b.org && a.site === b.site && a.name === b.name
      && a.documentId === b.documentId && sameTarget(a.target, b.target);
  }

  _isVariantContextCurrent(context) {
    return this.isConnected && context === this._variantContext
      && this._sameVariantContext(context, this._captureVariantContext());
  }

  // Runs synchronously on reload so a different document or block never shows stale choices.
  _resetVariantContext() {
    const loadId = (this._variantLoadId ?? 0) + 1;
    this._variantLoadId = loadId;
    const next = this._captureVariantContext();
    if (!this._sameVariantContext(this._variantContext, next)) {
      this._variantContext = next;
      this._variantOptions = [];
      this._variantGroups = [];
      this._tokenFieldRows = [];
    }
    return loadId;
  }

  async _loadVariants() {
    const loadId = this._resetVariantContext();
    const context = this._variantContext;
    if (!context) return;
    const { org, site, name } = context;
    // A model replaces the options sheet's variant groups, and still applies if the library fails.
    const modelGroups = this._model ? modelVariantGroups(this._model) : null;
    if (modelGroups) this._variantGroups = modelGroups;
    const { blocks, options: rows, fields = [] } = await loadBlockLibrary(org, site);
    if (loadId !== this._variantLoadId || !this._isVariantContextCurrent(context)) return;
    this._tokenFieldRows = fields;
    const options = await getBlockVariantChoices(blocks, name);
    if (loadId !== this._variantLoadId || !this._isVariantContextCurrent(context)) return;
    this._variantGroups = modelGroups ?? getVariantGroups(rows, name);
    this._variantOptions = options;
  }

  // Switch tokens that no legacy option contains: the legacy picker ignores them and keeps them on change.
  _independentTokens(fields) {
    return fields.map((entry) => entry.token)
      .filter((token) => !this._variantOptions.some((option) => hasToken(option.value, token)));
  }

  _legacyVariant(fields) {
    const independent = this._independentTokens(fields);
    return independent.length ? replaceTokens(this._variant, independent) : this._variant;
  }

  _legacyVariantValue(variant) {
    return this._variantOptions?.find((option) => sameTokens(option.value, variant))?.value ?? '';
  }

  _oneGroupState(group) {
    const selected = group.options.filter((option) => hasToken(this._variant, option.value));
    const conflict = selected.length > 1;
    const value = selected.length ? `${group.options.indexOf(selected[0])}` : 'none';
    return {
      value: conflict ? 'conflict' : value,
      label: `${group.name}: ${selected.map((option) => option.label).join(', ') || 'None'}`,
      conflict,
    };
  }

  async _writeVariant(value, control, context) {
    if (!this._isVariantContextCurrent(context) || this._disabled || this._documentBusy
      || sameTokens(value, this._variant)) return;
    const request = this._session.capture(this._itemTable.target);
    await this._keepFocus(
      () => this._apply(request, { type: 'setBlockVariant', target: request.target, value }),
      () => control,
    );
  }

  // A busy form is inert, which blurs the control that started a write and drops focus to the
  // page body. After a successful write, move focus to `next()`, but only if it is still on the
  // body: anything the user focused in the meantime wins.
  async _keepFocus(write, next) {
    const result = await write();
    await this.updateComplete;
    if (result && [document.body, null].includes(document.activeElement)) next()?.focus();
    return result;
  }

  // A model's boolean classes fields replace the fields sheet's switches.
  _switchSource() {
    return this._model ?? this._tokenFieldRows;
  }

  _switchFields() {
    return this._model
      ? modelTokenFields(this._model) : getTokenFields(this._tokenFieldRows, this._name, this._variant);
  }

  _onVariantChange(e, context = this._variantContext) {
    const fields = this._switchFields();
    e.currentTarget.value = this._legacyVariantValue(this._legacyVariant(fields));
    const value = e.detail?.value;
    if (value !== '' && !this._variantOptions.some((option) => option.value === value)) return undefined;
    const independent = new Set(this._independentTokens(fields).map(normalizeBlockName));
    const kept = splitTokens(this._variant).filter((token) => independent.has(normalizeBlockName(token)));
    return this._writeVariant(kept.length ? replaceTokens(value, [], kept) : value, e.currentTarget, context);
  }

  _onTokenToggle(event, entry, context, rows) {
    const control = event.currentTarget;
    const { checked } = control;
    control.checked = hasToken(this._variant, entry.token);
    if (rows !== this._switchSource()) return undefined;
    const current = this._switchFields().some((field) => hasToken(field.token, entry.token)
      && labelKey(field.label) === labelKey(entry.label));
    if (!current) return undefined;
    const value = replaceTokens(this._variant, [entry.token], checked ? [entry.token] : []);
    return this._writeVariant(value, control, context);
  }

  _renderTokenFields(fields) {
    const context = this._variantContext;
    const rows = this._switchSource();
    const disabled = this._disabled || this._documentBusy;
    return fields.map((entry, index) => {
      const { describedBy, notes } = this._renderFieldNotes({ key: `switch-${index}`, schema: entry });
      return html`
        <div class="nx-form-field ew-block-switch-field">
          <label class="ew-block-switch">
            <input type="checkbox" role="switch" .checked=${hasToken(this._variant, entry.token)}
              ?disabled=${disabled} aria-describedby=${describedBy || nothing}
              @change=${(event) => this._onTokenToggle(event, entry, context, rows)}>
            <span class="ew-block-switch-track" aria-hidden="true"></span>
            <span>${entry.label}</span>
          </label>
          ${notes}
        </div>`;
    });
  }

  _onGroupChange(event, group, context, option) {
    const control = event.currentTarget;
    const many = group.type === 'many';
    const { checked } = control;
    const choice = event.detail?.value;
    // Controls only ever show the document's variant; a successful write re-renders them.
    if (many) control.checked = hasToken(this._variant, option.value);
    else control.value = this._oneGroupState(group).value;
    if (!this._variantGroups.includes(group)) return undefined;
    const picked = many ? option : group.options.find((entry, index) => `${index}` === choice);
    if (!picked && choice !== 'none') return undefined;
    const remove = many ? [option.value] : group.options.map((entry) => entry.value);
    const add = picked && (checked || !many) ? [picked.value] : [];
    return this._writeVariant(replaceTokens(this._variant, remove, add), control, context);
  }

  _renderVariantGroup(group, index, context) {
    const disabled = this._disabled || this._documentBusy;
    const state = this._oneGroupState(group);
    const helpId = `ew-variant-${index}-help`;
    return html`
      ${group.options.length ? html`
        ${group.type === 'many' ? html`
          <fieldset class="ew-block-variant-many" ?disabled=${disabled}>
            <legend>${group.name}</legend>
            ${group.options.map((option) => html`
              <label>
                <input type="checkbox" .checked=${hasToken(this._variant, option.value)}
                  @change=${(event) => this._onGroupChange(event, group, context, option)}>
                <span>${option.label}</span>
              </label>`)}
          </fieldset>` : html`
          <div class="nx-form-field ew-pm-control ew-block-variant"
            ?inert=${disabled} aria-disabled=${disabled}>
            <span>${group.name}</span>
            <nx-picker size="m" variant="field" placement="below-start"
              aria-label=${group.name} aria-describedby=${state.conflict ? helpId : nothing}
              .items=${[{ label: 'None', value: 'none' },
                ...group.options.map((option, choice) => ({ label: option.label, value: String(choice) }))]}
              .value=${state.value} .labelOverride=${state.label}
              @change=${(event) => this._onGroupChange(event, group, context)}></nx-picker>
            ${state.conflict ? html`<p id=${helpId} class="ew-block-field-help">
              Multiple selections: ${state.label}. Choose one or None to resolve.
            </p>` : nothing}
          </div>`}
      ` : html`<p class="ew-block-variant-note">${group.name}</p>`}
      ${group.unusable.length ? html`<p class="ew-block-variant-note">
        Unavailable tokens (commas and closing parentheses cannot be written):
        ${group.unusable.map((option) => `${option.label}=${option.value}`).join('; ')}
      </p>` : nothing}`;
  }

  _renderVariantGroups(fields) {
    const context = this._variantContext;
    const known = new Set([
      ...this._variantGroups.flatMap((group) => group.options.map((option) => normalizeBlockName(option.value))),
      ...fields.map((entry) => normalizeBlockName(entry.token)),
    ]);
    const unknown = splitTokens(this._variant).filter((token) => !known.has(normalizeBlockName(token)));
    return html`
      ${this._variantGroups.map((group, index) => this._renderVariantGroup(group, index, context))}
      ${unknown.length ? html`<p class="ew-block-variant-note">Other tokens (kept): ${unknown.join(', ')}</p>` : nothing}`;
  }

  _renderVariantPicker(fields = this._switchFields()) {
    if (this._variantGroups?.length) return this._renderVariantGroups(fields);
    if (!this._variantOptions?.length) return nothing;
    const variant = this._legacyVariant(fields);
    const value = this._legacyVariantValue(variant);
    const context = this._variantContext;
    return html`
      <div class="nx-form-field ew-pm-control ew-block-variant"
        ?inert=${this._disabled || this._documentBusy} aria-disabled=${this._disabled || this._documentBusy}>
        <span>Variant</span>
        <nx-picker size="m" variant="field" placement="below-start"
          aria-label="Block variant"
          .items=${[
            { value: '', label: 'No variant' },
            ...this._variantOptions,
          ]}
          .value=${value}
          .labelOverride=${variant && !value ? variant : ''}
          @change=${(event) => this._onVariantChange(event, context)}></nx-picker>
      </div>`;
  }

  _openBlockLibrary() {
    if (!this._itemTable || this._documentBusy) return null;
    return this._run('showPanel', 'blocks');
  }

  _renderAdminSelector(hostname = window.location.hostname) {
    if (!isLocalHost(hostname)) return nothing;
    return html`
      <label class="nx-form-field ew-admin-selector">
        <span>Admin environment</span>
        <select class="nx-input"
          ?disabled=${this._documentBusy}
          @change=${(event) => setAdminEnvironment(event.target.value)}>
          ${!Object.values(ADMIN_URLS).includes(config.admin)
    ? html`<option value=${config.admin} selected disabled>Custom (${config.admin})</option>` : nothing}
          <option value=${ADMIN_URLS.stage} ?selected=${config.admin === ADMIN_URLS.stage}>Stage</option>
          <option value=${ADMIN_URLS.prod} ?selected=${config.admin === ADMIN_URLS.prod}>Prod</option>
        </select>
      </label>
    `;
  }

  render() {
    return html`${this._renderAdminSelector()}
      ${this._imagePreviewError ? html`<p class="nx-input-error-msg" role="alert">${this._imagePreviewError}</p>` : nothing}
      ${this._renderEditor()}`;
  }

  _renderEditor() {
    const switchIcon = html`<svg aria-hidden="true" viewBox="0 0 20 20"><use href="${codeBase}/img/icons/s2-icon-switch-20-n.svg#icon"></use></svg>`;
    if (this._hostError) return html`<p class="ew-block-empty" role="status">${this._hostError}</p>`;
    if (!this._session?.snapshot) return html`<p class="ew-block-empty" role="status">Waiting for a live canvas document…</p>`;
    const tokenFields = this._switchFields();
    return html`
      ${!this._hasBlock ? this._renderEditError() : nothing}
      <div class="ew-page-metadata" aria-busy=${!!this._documentBusy}>
        <div class="ew-pm-fields">
          ${this._hasBlock ? html`<div class="nx-form-field ew-pm-control" ?inert=${this._documentBusy}>
            <span>Block</span>
            <button type="button" class="ew-block-name"
              aria-label=${`Open block library for ${this._name}`}
              aria-haspopup="dialog"
              ?disabled=${this._documentBusy}
              title="Open block library to replace the selected canvas block"
              @click=${this._openBlockLibrary}
              >${html`<span>${this._name}</span>`}${switchIcon}</button>
          </div>${this._renderValidationSummary()}${this._renderVariantPicker(tokenFields)}${this._renderTokenFields(tokenFields)}
            ${this._renderFields()}${this._renderItems()}
            ${this._libraryError && !OUT_OF_SYNC_ERRORS.has(this._fieldErrorCode) ? html`
              <button type="button" class="nx-form-btn-secondary" ?inert=${this._documentBusy}
                ?disabled=${this._refreshingLibrary} @click=${this._onRefreshLibrary}>
                ${this._refreshingLibrary ? 'Loading library…' : 'Retry loading library'}
              </button>` : nothing}
          ` : html`<div class="ew-block-empty-state">
            <svg aria-hidden="true" width="48" height="48" viewBox="0 0 48 48">
              <use href=${`${codeBase}/img/no-block-selected.svg#icon`}></use>
            </svg>
            <p class="ew-block-empty">No block selected</p>
          </div>`}
        </div>
      </div>
      `;
  }
}

customElements.define('ew-block-properties', EwBlockProperties);
