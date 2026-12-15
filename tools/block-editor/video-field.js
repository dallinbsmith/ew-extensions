import { html } from 'da-lit';
import { safeHref } from './rich-html.js';

// Files a browser can play natively in a <video>; anything else (a provider page) only gets a link.
const VIDEO_FILES = ['.mp4', '.webm', '.mov'];

/** A `video` field is a linked text field whose sheet type is `video`, or a model field with `ew.kind: "video"`. */
export const isVideoField = (field) => field?.type === 'text' && (field.schema?.type === 'video' || field.kind === 'video');

const absoluteUrl = (href) => (typeof href === 'string' && safeHref(href, { allowRelative: false })
  ? URL.parse(href.trim()) : null);

/** The URL to play natively: an `https` link to a .mp4, .webm or .mov file, else null. */
export const directVideoUrl = (href) => {
  const url = absoluteUrl(href);
  if (url?.protocol !== 'https:' || !url.hostname) return null;
  const path = url.pathname.toLowerCase();
  return VIDEO_FILES.some((extension) => path.endsWith(extension)) ? url.href : null;
};

const openableUrl = (href) => {
  const url = absoluteUrl(href);
  return ['http:', 'https:'].includes(url?.protocol) && url.hostname ? url.href : null;
};

/**
 * The preview shown after the author asks for it: a native player that loads nothing until played and never
 * autoplays, a plain link for provider pages (no third-party embeds), or a note for anything else.
 */
export const renderVideoPreview = ({ id, label, href }) => {
  const src = directVideoUrl(href);
  if (src) {
    return html`<video id=${id} class="ew-video-preview" src=${src} controls preload="none"
      aria-label=${`${label} preview`}></video>`;
  }
  const link = openableUrl(href);
  if (link) {
    return html`<p id=${id} class="ew-block-field-help">
      <a href=${link} target="_blank" rel="noopener noreferrer">Open video</a> (new tab).
      Only direct https .mp4, .webm or .mov files play here.</p>`;
  }
  return html`<p id=${id} class="ew-block-field-help">No preview: the link is not an absolute http or https URL.</p>`;
};
