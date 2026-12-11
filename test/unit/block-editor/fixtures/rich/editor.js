import * as wrapper from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import '../../../../../tools/block-editor/rich-text.js';
import { loadDaDeps } from '../../../../../tools/block-editor/rich/da-deps.js';
import { createRichCodec } from '../../../../../tools/block-editor/rich/codec.js';
import { richCapabilities, richConfig } from '../../../../../tools/block-editor/rich-config.js';

const deps = await loadDaDeps();
const site = richConfig([{
  kind: 'style', name: 'eyebrow', label: 'Eyebrow', value: '[[eyebrow|{text}]]',
}]);
window.bootDone({
  wrapper,
  codec: createRichCodec(deps, site.styles),
  site,
  richConfig,
  capabilities: (settings, config = site) => richCapabilities(settings, config),
  codecFor: (styles) => createRichCodec(deps, styles),
});
