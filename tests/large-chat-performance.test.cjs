// Large-chat performance regression tests. No browser or third-party dependencies.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const NEXT_TOP_LEVEL = /\n(?=(?:async )?function |const |let |var |\/\/ ={5}|globalThis\.)/;

function grabFunction(name) {
  const match = new RegExp('(^|\\n)(async )?function ' + name + '\\(').exec(source);
  assert.ok(match, 'function exists in index.js: ' + name);
  const start = match.index + (match[1] ? 1 : 0);
  const rest = source.slice(start);
  const end = rest.slice(1).search(NEXT_TOP_LEVEL);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function loadInjectionHarness(wikiEntries) {
  const settings = {
    enabled: true, enableInjection: true, injectionRole: 0, staticPlacement: 0,
    staticDepth: 12, dynamicDepth: 2, autoTuneBudgets: false,
    budgets: { chapters: 32, pinned: 32, recaps: 32, states: 32, secrets: 32, wiki: 1200 },
    spoilerGuard: false, injectionZone: {}, knowledgeBoundaries: false,
    strictCanonGrounding: false, cacheLockMode: false, cacheLockHoldTurns: 8,
    filterSecretsByPresentChars: false, omitHiddenSecrets: false,
    filterWikiByRecentMention: false, lookbackWindowMsgs: 10,
  };
  const mem = {
    tiers: { chapters: [], pinned: [], recaps: [], states: [], secrets: [], wiki: wikiEntries },
    cacheLock: {},
  };
  const runtime = { lastTierStats: {}, lastStaticTokens: 0, lastDynamicTokens: 0 };
  const applied = {};
  const hashString = value => {
    let hash = 2166136261;
    for (let i = 0; i < String(value).length; i++) hash = Math.imul(hash ^ String(value).charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16);
  };
  const names = ['estimateTokens', 'escapeRegex', 'textContainsTerm', 'budgetListToText', 'injectionEntryActivity', 'createInjectionKeywordMatcher', 'sortInjectionEntries', 'budgetListToTextByCategory', 'buildInjectionPrompts'];
  const code = [...names.map(grabFunction), '({ buildInjectionPrompts })'].join('\n');
  const context = {
    Array, Boolean, Date, JSON, Math, Number, Object, RegExp, Set, Map, String,
    getSettings: () => settings,
    getChatMemory: () => mem,
    getPromptTypes: () => ({ IN_CHAT: 1 }),
    getActiveChat: () => [],
    getRecentChatWindow: () => ({ combined: '', presentChars: [] }),
    isCurrentEntry: () => true,
    buildCatchUpRecap: () => '',
    applyExtensionPrompt: (key, value) => { applied[key] = value; },
    updateTokenBarUI: () => {},
    updateStatusPill: () => {},
    hashString,
    runtime,
  };
  return { core: vm.runInNewContext(code, context), context, mem, runtime, applied };
}

test('5,000 Wiki entries: full injection build time and memory are measured', t => {
  const entries = Array.from({ length: 5000 }, (_, i) => ({
    id: String(i), name: `Entry ${String(i).padStart(5, '0')}`,
    category: i % 5 ? 'General' : 'People',
    content: `Entry ${i} contains a stable, generic description for performance measurement.`,
    status: 'active', pinned: i % 251 === 0, lastEditedAt: i % 1000,
  }));
  const heapBefore = process.memoryUsage().heapUsed;
  const harness = loadInjectionHarness(entries);
  const start = performance.now();
  const output = harness.core.buildInjectionPrompts();
  const elapsed = performance.now() - start;
  const heapDelta = process.memoryUsage().heapUsed - heapBefore;
  assert.ok(output.staticText.includes('[NEXUS_MEMORY_STATIC]'));
  assert.ok(output.staticText.includes('Entry'));
  assert.ok(elapsed < 200, `5,000-entry injection build took ${elapsed.toFixed(1)} ms`);
  assert.ok(heapDelta < 128 * 1024 * 1024, `heap delta was ${heapDelta} bytes`);
  t.diagnostic(`5,000-entry full injection build: ${elapsed.toFixed(1)} ms; heap delta: ${(heapDelta / 1024 / 1024).toFixed(2)} MiB; injected Wiki tokens: ${harness.runtime.lastTierStats.wiki.used}`);
});

test('WKW settings diagnostics update remains below 200 ms with a 5,000-entry prompt payload', t => {
  const { core } = (() => {
    const names = ['refreshWkwDebugPanel'];
    const code = [...names.map(grabFunction), '({ refreshWkwDebugPanel })'].join('\n');
    const elements = new Map([
      'wkw-debug-injection-meta', 'wkw-debug-injected-text', 'wkw-debug-scan-summary',
      'wkw-debug-scan-reasons', 'wkw-debug-edit-summary',
    ].map(id => [id, { textContent: '' }]));
    const runtime = { lastTierStats: {} };
    const debug = {
      lastInjectedText: Array.from({ length: 5000 }, (_, i) => `Entry ${i}: generic debug text`).join('\n'),
      lastInjectedAt: Date.now(), injectionReason: 'Performance test',
      lastExtraction: null, lastEdit: null,
    };
    const context = {
      Array, Boolean, Date, JSON, Math, Number, Object, RegExp, Set, Map, String,
      document: { getElementById: id => elements.get(id) || null },
      getWkwDebugState: () => debug,
      runtime,
    };
    return { core: vm.runInNewContext(code, context), elements };
  })();
  const start = performance.now();
  for (let i = 0; i < 20; i++) core.refreshWkwDebugPanel();
  const perRender = (performance.now() - start) / 20;
  assert.ok(perRender < 200, `WKW diagnostics update took ${perRender.toFixed(1)} ms per render`);
  t.diagnostic(`WKW diagnostics update with 5,000-line payload: ${perRender.toFixed(2)} ms per update (mock DOM; browser paint/layout not included)`);
});
