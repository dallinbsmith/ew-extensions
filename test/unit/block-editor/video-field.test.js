import { expect } from '@esm-bundle/chai';
import { directVideoUrl, isVideoField } from '../../../tools/block-editor/video-field.js';

describe('video field', () => {
  it('plays only absolute https links to .mp4, .webm or .mov files', () => {
    const playable = ['https://cdn.example/a.mp4', 'https://cdn.example/a.WEBM?x=1#t=5', ' https://cdn.example/b/c.mov '];
    expect(playable.map(directVideoUrl)).to.deep.equal([
      'https://cdn.example/a.mp4', 'https://cdn.example/a.WEBM?x=1#t=5', 'https://cdn.example/b/c.mov']);
    [
      'http://cdn.example/a.mp4', '/media/a.mp4', '//cdn.example/a.mp4', 'https://cdn.example/a.mp4.html',
      'https://www.youtube.com/watch?v=a.mp4', 'https://user:pw@cdn.example/a.mp4', 'javascript:a.mp4',
      'https://cdn.example/a\n.mp4', '', undefined,
    ].forEach((href) => expect(directVideoUrl(href), String(href)).to.equal(null));
  });

  it('applies only to text fields with the video type', () => {
    expect([
      { type: 'text', schema: { type: 'video' } },
      { type: 'image', schema: { type: 'video' } },
      { type: 'list', schema: { type: 'video' } },
      { type: 'text', schema: { type: 'text' } },
      { type: 'text' },
      undefined,
    ].map(isVideoField)).to.deep.equal([true, false, false, false, false, false]);
  });
});
