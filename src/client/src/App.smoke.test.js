/**
 * Smoke test: every route renders its page without throwing, with the API stubbed out
 * (empty answers). Charts and markdown are stubbed: G2 needs a real canvas, and
 * react-markdown is ESM-only.
 */
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import configStore from './store';
import App from './App';

jest.mock('./components/charts', () => new Proxy({ __esModule: true }, {
  get: (target, name) => (name in target ? target[name] : () => null),
}));
jest.mock('react-markdown', () => ({ __esModule: true, default: () => null }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }));

const ROUTES = [
  '/', '/about', '/features', '/dpi', '/network',
  '/models', '/models/compare', '/models/retrain', '/models/retrain/sae-dense-cicids2017.h5',
  '/models/datasets/sae-dense-cicids2017.h5/train', '/build',
  '/predict', '/predict/sae-dense-cicids2017.h5', '/rules',
  '/attacks', '/attacks/sae-dense-cicids2017.h5',
  '/xai/shap', '/xai/shap/sae-dense-cicids2017.h5', '/xai/lime', '/xai/lime/sae-dense-cicids2017.h5',
  '/metrics/accountability', '/metrics/accountability/sae-dense-cicids2017.h5',
  '/metrics/resilience', '/metrics/resilience/sae-dense-cicids2017.h5',
  '/edges',
];

const emptyResponse = () => Promise.resolve({
  ok: true,
  status: 200,
  headers: { get: () => 'application/json' },
  json: () => Promise.resolve({}),
  text: () => Promise.resolve(''),
  blob: () => Promise.resolve(new Blob()),
});

beforeAll(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  // A plain function: CRA's jest config resets jest.fn mocks before each test
  global.fetch = emptyResponse;
  window.matchMedia = window.matchMedia || ((query) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  window.scrollTo = () => {};
  HTMLCanvasElement.prototype.getContext = () => null;
});

const flush = async (ms) => {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};

describe('every route renders', () => {
  let container;
  let root;
  let pageErrors;
  const onError = (e) => { pageErrors.push(e.error || e.message); };

  beforeEach(() => {
    pageErrors = [];
    // Pages log failed requests; crashes are caught by the checks below instead
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    window.addEventListener('error', onError);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.removeEventListener('error', onError);
  });

  test.each(ROUTES)('%s', async (path) => {
    window.history.pushState({}, '', path);
    root = createRoot(container);
    // Plain React rendering (no Testing Library), so act() is needed here
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
      root.render(<Provider store={configStore()}><App /></Provider>);
    });
    // Let the lazy page chunk load and its first requests settle
    for (let i = 0; i < 20 && !container.querySelector('.ant-layout-content h1, .ant-layout-content h2'); i += 1) {
      await flush(50);
    }
    const heading = container.querySelector('.ant-layout-content h1, .ant-layout-content h2');
    // The error boundary's alert shows the component stack (pages' own error alerts don't)
    const crashed = container.querySelector('.ant-layout-content .ant-alert-error pre');
    expect(crashed && crashed.closest('.ant-alert').textContent).toBeFalsy();
    expect(pageErrors).toEqual([]);
    expect(heading && heading.textContent).toBeTruthy();
  }, 20000);
});

describe('old paths redirect', () => {
  test.each([
    ['/build/ad', '/build'],
    ['/models/all', '/models'],
    ['/models/comparison?model1=a&model2=b', '/models/compare?model1=a&model2=b'],
    ['/predict/rule-based', '/rules'],
    ['/predict/offline', '/predict'],
    ['/predict/online/sae-dense-cicids2017.h5', '/predict/sae-dense-cicids2017.h5?mode=online'],
    ['/nope', '/nope'],
  ])('%s -> %s', async (from, to) => {
    window.history.pushState({}, '', from);
    const container = document.createElement('div');
    const root = createRoot(container);
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
      root.render(<Provider store={configStore()}><App /></Provider>);
    });
    await flush(50);
    expect(window.location.pathname + window.location.search).toBe(to);
    await act(async () => root.unmount());
  }, 20000);
});
