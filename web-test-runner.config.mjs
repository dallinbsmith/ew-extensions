import { importMapsPlugin } from '@web/dev-server-import-maps';
import { puppeteerLauncher } from '@web/test-runner-puppeteer';
import { defaultReporter, summaryReporter } from '@web/test-runner';

// Real IME input for rich text tests: Chromium composes and then commits text through CDP, as an input method does.
const imePlugin = {
  name: 'rich-text-ime',
  async executeCommand({ command, payload, session }) {
    if (command !== 'ime-commit') return undefined;
    const page = session.browser.getPage(session.id);
    const client = await page.target().createCDPSession();
    try {
      const { text } = payload;
      await client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await client.send('Input.insertText', { text });
    } finally {
      await client.detach();
    }
    return true;
  },
};

// The real da-parser imports the wrapper by plain URL; keep test imports on that same URL (without the
// import-map id WDS appends) so both share one ProseMirror/Yjs instance.
const daDepsPlugin = {
  name: 'da-deps-single-instance',
  transformImport({ source }) {
    if (!source.startsWith('https://da.live/deps/')) return undefined;
    const url = new URL(source);
    url.searchParams.delete('wds-import-map');
    return url.href;
  },
};

const GITHUB_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

export default {
  coverageConfig: {
    include: ['**/apps/**'],
    exclude: ['**/node_modules/**', '**/test/**'],
  },
  testFramework: { config: { retries: GITHUB_ACTIONS ? 1 : 0 } },
  browsers: [
    puppeteerLauncher({
      launchOptions: {
        args: GITHUB_ACTIONS
          ? ['--no-sandbox', '--disable-setuid-sandbox']
          : [],
      },
    }),
  ],
  plugins: [importMapsPlugin({}), daDepsPlugin, imePlugin],
  reporters: [
    defaultReporter({ reportTestResults: true, reportTestProgress: true }),
    summaryReporter(),
  ],
  testRunnerHtml: (testFramework) => `
    <html>
      <head>
        <script type="importmap">
          {
            "imports": {
              "da-lit": "/test/mocks/lit-stub.js"
            },
            "scopes": {
              "/tools/block-editor/": {
                "https://da.live/nx/utils/sdk.js": "/test/unit/block-editor/fixtures/utils/sdk.js",
                "https://da.live/nx2/scripts/nx.js": "/test/unit/block-editor/fixtures/scripts/nx.js",
                "https://da.live/nx2/blocks/shared/picker/picker.js": "/test/unit/block-editor/fixtures/blocks/shared/picker/picker.js"
              },
              "/tools/ew-setup/": {
                "https://da.live/nx/utils/sdk.js": "/test/unit/ew-setup/fixtures/sdk.js"
              }
            }
          }
        </script>
        <script type='module'>
          const oldFetch = window.fetch;
          window.fetch = async (resource, options) => {
            if (!resource.startsWith('/') && !resource.startsWith('http://localhost')) {
              console.error('** external fetch disallowed in unit tests:', resource);
            }
            return oldFetch.call(window, resource, options);
          };
        </script>
      </head>
      <body>
        <script type='module' src='${testFramework}'></script>
      </body>
    </html>`,
};
