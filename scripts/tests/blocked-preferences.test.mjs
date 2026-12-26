import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
async function load(name) {
  const source = await readFile(new URL(`../../components/providers/${name}.tsx`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText;
  const blocked = () => { throw new Error('Storage access blocked'); };
  const themeClasses = new Set();
  const states = [];
  let cursor = 0;
  function render(props) {
    cursor = 0;
    return sandbox.exports[name](props);
  }
  const sandbox = { exports: {},
    document: { documentElement: { classList: { toggle: (key, enabled) => enabled ? themeClasses.add(key) : themeClasses.delete(key) } } },
    window: { matchMedia: () => ({ matches: false }) },
    localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked },
    require(specifier) {
      if (specifier === 'react') return { ...require('react'), useRef: value => ({ current: value }),
        useState(value) {
          const index = cursor++;
          if (!(index in states)) states[index] = typeof value === 'function' ? value() : value;
          return [states[index], next => {
            states[index] = typeof next === 'function' ? next(states[index]) : next;
          }];
        },
        useEffect() {}, useSyncExternalStore: (_, snapshot) => snapshot(),
      };
      if (specifier === 'react/jsx-runtime') return require(specifier);
      if (specifier === '@/siteConfig') return { siteConfig: { bgImages: ['/default.webp'] } };
      if (specifier === '@/lib/appearance') return { validHeroMediaUrl: () => true };
      if (specifier === '@/app/api/site-config') return { getSiteConfig: async () => ({}) };
      if (specifier === '@/lib/blog-appearance-defaults') return { defaultBlogEffects: {}, blogFallingEffects: {}, readBlogAppearanceDefaults: () => ({ background: { image: '/default.webp', blur: 20 } }), shouldApplyBlogDefaults: () => true };
      throw new Error(specifier);
    },
  };
  vm.runInNewContext(compiled, sandbox);
  return { ...sandbox.exports, themeClasses, render };
}
test('blocked browser storage does not prevent theme rendering or session theme changes', async () => {
  const { ThemeProvider, themeClasses } = await load('ThemeProvider');
  const rendered = ThemeProvider({ children: 'article' });
  assert.equal(rendered.props.children, 'article');
  assert.equal(rendered.props.value.theme, 'light');
  assert.doesNotThrow(() => rendered.props.value.setTheme('dark'));
  assert.equal(themeClasses.has('dark'), true, 'the clicked theme applies in the same task even with blocked storage');
  rendered.props.value.setTheme('light');
  assert.equal(themeClasses.has('dark'), false);
});
test('blocked browser storage does not crash background and article rendering after hydration', async () => {
  const { BackgroundProvider } = await load('BackgroundProvider');
  const hydrated = BackgroundProvider({ children: 'article' });
  const rendered = hydrated.type(hydrated.props);
  assert.equal(rendered.props.children, 'article');
  assert.equal(rendered.props.value.bgImage, '/default.webp');
  assert.equal(rendered.props.value.bgBlur, 20);
});

test('effect controls still work for the current page when storage rejects writes', async () => {
  const { render } = await load('EffectProvider');
  const effects = () => render({ children: 'article' }).props.value;
  effects().toggleClickEffect();
  effects().toggleMouseTrail();
  effects().toggleSparkleEffect();
  effects().setFallingEffect('seasonal');
  assert.equal(effects().clickEffect, false);
  assert.equal(effects().mouseTrail, true);
  assert.equal(effects().sparkleEffect, true);
  assert.equal(effects().fallingEffect, 'seasonal');
});

test('visitor tracking skips unavailable storage without breaking the page or inventing an identity', async () => {
  const requests = [];
  const scope = {
    exports: {}, crypto: { randomUUID: () => 'event' },
    fetch: async (path, options) => requests.push([path, JSON.parse(options.body)]),
    sessionStorage: { getItem: () => 'location' },
    require(specifier) {
      if (specifier === 'react') return { useEffect: run => run(), useRef: current => ({ current }) };
      if (specifier === 'next/navigation') return { usePathname: () => '/posts' };
      if (specifier === '@/lib/cloud-stats-client') return scope.exports;
      throw new Error(specifier);
    },
  };
  for (const path of ['lib/cloud-stats-client.ts', 'components/layout/VisitorTracker.tsx']) {
    const source = await readFile(new URL('../../' + path, import.meta.url), 'utf8');
    vm.runInNewContext(ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, scope);
  }
  const blocked = { getItem() { throw new Error('Storage access blocked'); } };
  scope.localStorage = blocked;
  assert.equal(scope.exports.default(), null);
  scope.localStorage = { getItem: () => 'browser' };
  scope.sessionStorage = blocked;
  assert.equal(scope.exports.default(), null);
  assert.deepEqual(requests, []);
  scope.sessionStorage = { getItem: () => 'session' };
  scope.exports.default();
  assert.deepEqual(requests, [['/api/visitors/record', {
    eventId: 'event', path: '/posts', browserId: 'browser', sessionId: 'session',
  }]]);
});
