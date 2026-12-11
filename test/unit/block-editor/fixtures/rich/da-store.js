// Independent DA store oracle: the real DA parser stores a whole block, next to other cells, and the cell is read back.
import { Y } from 'https://da.live/deps/da-y-wrapper/dist/index.js';
import { aem2doc, doc2aem } from 'https://da.live/deps/da-parser/dist/index.js';

export const storeCell = (cell) => {
  const ydoc = new Y.Doc();
  try {
    aem2doc(`<body><header></header><main><div><div class="probe"><div><div>${cell}</div><div><p>n</p></div></div><div><div><p>n</p></div></div></div></div></main><footer></footer></body>`, ydoc);
    return new DOMParser().parseFromString(doc2aem(ydoc), 'text/html').querySelector('main .probe > div > div').innerHTML;
  } finally {
    ydoc.destroy();
  }
};
