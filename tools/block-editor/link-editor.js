import { html, nothing } from 'da-lit';

/** Link controls for sidebar linked fields and the rich text dialogs; without link types, one URL input. */
export function renderLinkControls({
  id, value, buttons, textLinkBlocked = '', linkTypes = [], linkTypesError = '',
  disabled = false, error, onChange,
}) {
  const current = linkTypes.find(({ name }) => name === value.type);
  const errorId = `${id}-link-error`;
  const blockedId = `${id}-text-blocked`;
  const invalid = (field) => (error?.field === field ? 'true' : nothing);
  const description = (field, help = '') => [help, error?.field === field ? errorId : ''].filter(Boolean).join(' ') || nothing;
  const change = (property) => (event) => onChange(property, event.target.value);
  const variants = buttons ?? [];
  const unlisted = value.style && !variants.some(({ marks }) => marks === value.style);
  const destinationLabel = linkTypes.length ? current?.input ?? 'Destination' : 'URL';
  return html`
    <div class="ew-link-controls">
      ${linkTypes.length ? html`
        <label for="${id}-link-type">Link type</label>
        <select id="${id}-link-type" name="link-type" .value=${value.type} ?disabled=${disabled}
          aria-invalid=${invalid('link-type')} aria-describedby=${description('link-type')} @change=${change('type')}>
          ${current ? nothing : html`<option value="" selected disabled>Current link</option>`}
          ${linkTypes.map(({ name, label }) => html`<option value=${name} ?selected=${value.type === name}>${label}</option>`)}
        </select>
      ` : nothing}
      <label for="${id}-href">${destinationLabel}</label>
      <input id="${id}-href" name="href" type="text" .value=${value.destination} ?disabled=${disabled}
        aria-invalid=${invalid('href')} aria-describedby=${description('href')} @input=${change('destination')}>
      ${current?.hash ? html`
        <label for="${id}-hash">Hash (optional)</label>
        <input id="${id}-hash" name="hash" type="text" .value=${value.hash} ?disabled=${disabled}
          aria-invalid=${invalid('hash')} aria-describedby=${description('hash')} @input=${change('hash')}>
      ` : nothing}
      ${buttons ? html`
        <label for="${id}-variant">Button style</label>
        <select id="${id}-variant" name="variant" .value=${value.style ?? ''} ?disabled=${disabled}
          aria-describedby=${textLinkBlocked ? blockedId : nothing}
          @change=${change('style')}>
          <option value="" ?selected=${value.style === ''} ?disabled=${!!textLinkBlocked}>Text link</option>
          ${variants.map(({ label, marks }) => html`<option value=${marks} ?selected=${value.style === marks}>${label}</option>`)}
          ${unlisted ? html`<option value=${value.style} selected disabled>Current style (${value.style})</option>` : nothing}
        </select>
        ${textLinkBlocked ? html`<p id=${blockedId}>${textLinkBlocked}</p>` : nothing}
      ` : nothing}
      ${value.legacy ? html`<p>Existing link format: kept until you change its type or destination.</p>` : nothing}
      ${linkTypesError ? html`<p class="ew-link-config-error">${linkTypesError}</p>` : nothing}
      ${error?.message && error.field !== 'label' ? html`<p id=${errorId} class="ew-link-error" role="alert">${error.message}</p>` : nothing}
    </div>`;
}
