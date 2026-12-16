import { readLinkTypes } from '../../../../tools/block-editor/rich-config.js';

export const ENTRIES = [
  {
    name: 'internal', label: 'Internal', prefix: '/', input: 'Path', hash: true,
  },
  {
    name: 'external', label: 'External', prefix: 'https://', input: 'URL', hash: true,
  },
  {
    name: 'email', label: 'Email', prefix: 'mailto:', input: 'Email address',
  },
  { name: 'phone', label: 'Phone', prefix: 'tel:' },
  { name: 'download', label: 'Download', prefix: '/files/' },
];
export const TYPES = readLinkTypes(ENTRIES).types;
