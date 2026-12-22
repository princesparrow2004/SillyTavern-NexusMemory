// Regression tests for chat-scoped WKW diagnostics and source-evidence accounting.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

function loadFunctions(names, globals = {}) {
  const code = [...names.map(grabFunction), '({' + names.join(',') + '})'].join('\n');
  return vm.runInNewContext(code, {
    Array, Boolean, Date, JSON, Math, Number, Object, RegExp, Set, Map, String,
    ...globals,
  });
}

test('WKW debug extraction counters aggregate accepted, rejected and reason counts', () => {
  const runtime = { debug: null };
  const core = loadFunctions([
    'createWkwDebugState', 'getWkwDebugState', 'beginWkwDebugScan',
    'recordWkwDebugRejection', 'recordWkwDebugAcceptance', 'finishWkwDebugScan',
  ], {
    wkwRuntime: runtime,
    getWkwDebugScopeKey: () => 'chat-a',
    refreshWkwDebugPanel: () => {},
  });

  const scan = core.beginWkwDebugScan('manual test scan');
  core.recordWkwDebugAcceptance(scan, 'created');
  core.recordWkwDebugAcceptance(scan, 'updated');
  core.recordWkwDebugRejection(scan, 'missing_source_evidence');
  core.recordWkwDebugRejection(scan, 'missing_source_evidence');
  core.recordWkwDebugRejection(scan, 'knowledge_event:missing_quote');
  core.finishWkwDebugScan(scan, 'completed');

  assert.equal(runtime.debug.lastExtraction.accepted, 2);
  assert.equal(runtime.debug.lastExtraction.created, 1);
  assert.equal(runtime.debug.lastExtraction.updated, 1);
  assert.equal(runtime.debug.lastExtraction.rejected, 3);
  assert.equal(runtime.debug.lastExtraction.rejectionReasons.missing_source_evidence, 2);
  assert.equal(runtime.debug.lastExtraction.rejectionReasons['knowledge_event:missing_quote'], 1);
});

test('WKW diagnostics reset when the active chat scope changes', () => {
  const runtime = { debug: null };
  let scope = 'chat-a';
  const core = loadFunctions(['createWkwDebugState', 'getWkwDebugState'], {
    wkwRuntime: runtime,
    getWkwDebugScopeKey: () => scope,
  });
  const first = core.getWkwDebugState();
  first.lastInjectedText = 'private prompt from chat A';
  first.lastExtraction = { accepted: 1 };

  scope = 'chat-b';
  const second = core.getWkwDebugState();
  assert.notEqual(second, first);
  assert.equal(second.lastInjectedText, '');
  assert.equal(second.lastExtraction, null);
  assert.equal(second.scopeKey, 'chat-b');
});

test('WKW scan completion from an old chat cannot populate the new chat diagnostics', () => {
  const runtime = { debug: null };
  let scope = 'chat-a';
  const core = loadFunctions([
    'createWkwDebugState', 'getWkwDebugState', 'finishWkwDebugScan',
  ], {
    wkwRuntime: runtime,
    getWkwDebugScopeKey: () => scope,
    refreshWkwDebugPanel: () => {},
  });
  const oldScan = { scopeKey: 'chat-a', status: 'running', rejectionReasons: {}, accepted: 1, rejected: 0 };
  scope = 'chat-b';
  core.getWkwDebugState();
  core.finishWkwDebugScan(oldScan, 'completed');
  assert.equal(runtime.debug.scopeKey, 'chat-b');
  assert.equal(runtime.debug.lastExtraction, null);
});

test('WKW diagnostics capture the exact text passed to prompt injection', () => {
  const debug = {
    scopeKey: 'chat-a', lastInjectedText: '', lastInjectedAt: 0,
    injectionEnabled: false, injectionReason: '', lastExtraction: null, lastEdit: null,
  };
  const cache = { text: '', itemsSig: '', presentSig: '', settingsSig: '', depth: 0, role: 0 };
  let applied = '';
  const inject = loadFunctions(['injectWkwPrompt'], {
    getWkwSettings: () => ({
      enablePromptInjection: true, lookbackWindow: 8, injectionDepth: 2,
      hideUnknownFacts: true, filterByPresentChars: true, maxTokenBudget: 2000,
    }),
    getWkwDebugState: () => debug,
    getWkwChatData: () => ({ items: [] }),
    getWkwPresentChars: () => ({ presentChars: ['Julian Cross'], allChars: ['Julian Cross'] }),
    toSafeInt: (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback,
    buildWkwPromptItemsSignature: () => 'items-signature',
    buildWkwPromptPresenceSignature: () => 'presence-signature',
    hashString: value => String(value),
    buildWkwInjectionText: () => 'EXACT WKW PROMPT TEXT',
    applyWkwExtensionPrompt: text => { applied = text; },
    clearWkwInjectedPrompt: () => {},
    refreshWkwDebugPanel: () => {},
    wkwPromptCache: cache,
  });
  inject.injectWkwPrompt();
  assert.equal(applied, 'EXACT WKW PROMPT TEXT');
  assert.equal(debug.lastInjectedText, applied);
  assert.equal(debug.injectionEnabled, true);
});

test('WKW diagnostics render prompt and rejection reasons as text, not HTML', () => {
  const debug = {
    lastInjectedText: '<secret>exact text</secret>',
    lastInjectedAt: 1000,
    injectionReason: 'Exact prompt text applied.',
    lastExtraction: {
      mode: 'manual scan', status: 'completed', accepted: 2, rejected: 1,
      created: 1, updated: 1, duplicates: 0, failedBatches: 0,
      rejectionReasons: { missing_source_evidence: 1 },
    },
    lastEdit: { trigger: 'message-updated', summary: 'One automatic entry invalidated.', at: 2000 },
  };
  const elements = new Map([
    'wkw-debug-injection-meta', 'wkw-debug-injected-text', 'wkw-debug-scan-summary',
    'wkw-debug-scan-reasons', 'wkw-debug-edit-summary',
  ].map(id => [id, { textContent: '' }]));
  const render = loadFunctions(['refreshWkwDebugPanel'], {
    document: { getElementById: id => elements.get(id) || null },
    getWkwDebugState: () => debug,
    runtime: { lastTierStats: { wiki: {
      droppedCount: 2, droppedNames: ['Alice', 'Bob'],
      droppedByCategory: { People: ['Alice', 'Bob'] },
    } } },
  });
  render.refreshWkwDebugPanel();
  assert.equal(elements.get('wkw-debug-injected-text').textContent, '<secret>exact text</secret>');
  assert.match(elements.get('wkw-debug-injection-meta').textContent, /People: 2 \[Alice, Bob\]/);
  assert.match(elements.get('wkw-debug-scan-summary').textContent, /accepted 2/);
  assert.equal(elements.get('wkw-debug-scan-reasons').textContent, '1 × missing_source_evidence');
  assert.match(elements.get('wkw-debug-edit-summary').textContent, /One automatic entry invalidated/);
});

test('WKW debug panel is present in settings and has bounded prompt display styling', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'settings.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
  for (const id of [
    'wkw-debug-panel', 'wkw-debug-injection-meta', 'wkw-debug-injected-text',
    'wkw-debug-scan-summary', 'wkw-debug-scan-reasons', 'wkw-debug-edit-summary',
  ]) assert.ok(html.includes('id="' + id + '"'), 'settings contains ' + id);
  assert.match(css, /\.nm-debug-pre[\s\S]*?max-height:\s*280px/);
  assert.match(css, /\.nm-debug-pre[\s\S]*?overflow:\s*auto/);
});

test('WKW message edits record reconciliation effects and chat switches reset diagnostics', () => {
  const start = source.indexOf('async function reconcileWkwOnMessageChange');
  const rest = source.slice(start);
  const end = rest.slice(1).search(NEXT_TOP_LEVEL);
  const block = end < 0 ? rest : rest.slice(0, end + 1);
  assert.match(block, /debug\.lastEdit\s*=\s*\{/);
  assert.match(block, /removedEntries:\s*invalidatedEntries/);
  assert.match(block, /staleReferences/);
  assert.match(source, /reconcileWkwOnMessageChange\('message-deleted'\)/);
  assert.match(source, /reconcileWkwOnMessageChange\('message-updated'\)/);
  assert.match(source, /wkwRuntime\.debugChatVersion\s*=\s*\(wkwRuntime\.debugChatVersion\s*\|\|\s*0\)\s*\+\s*1/);
  assert.match(source, /resetWkwDebugState\(\)/);
});

test('both WKW extraction paths count rejected items and knowledge events', () => {
  const incrementalStart = source.indexOf('async function runWkwExtraction');
  const fullStart = source.indexOf('async function runWkwFullChatScan');
  assert.ok(incrementalStart >= 0 && fullStart > incrementalStart);
  const incremental = source.slice(incrementalStart, fullStart);
  const fullRest = source.slice(fullStart);
  const fullEnd = fullRest.slice(1).search(NEXT_TOP_LEVEL);
  const full = fullEnd < 0 ? fullRest : fullRest.slice(0, fullEnd + 1);
  for (const block of [incremental, full]) {
    assert.match(block, /recordWkwDebugRejection\(debugScan, 'invalid_item_shape'\)/);
    assert.match(block, /recordWkwDebugRejection\(debugScan, 'missing_fact_text'\)/);
    assert.match(block, /recordWkwDebugRejection\(debugScan, 'knowledge_event:'/);
    assert.match(block, /recordWkwDebugAcceptance\(debugScan,/);
    assert.match(block, /finishWkwDebugScan\(debugScan\)/);
  }
});

test('full-chat WKW scan rejects facts without verifiable source evidence', () => {
  const start = source.indexOf('async function runWkwFullChatScan');
  assert.ok(start >= 0);
  const rest = source.slice(start);
  const end = rest.slice(1).search(NEXT_TOP_LEVEL);
  const block = end < 0 ? rest : rest.slice(0, end + 1);
  const guard = block.indexOf('if (!hasWkwSourceEvidence(normalizedKnowledge))');
  const staged = block.indexOf('stagedItems.push({');
  assert.ok(guard >= 0 && staged > guard);
  assert.match(block.slice(guard, staged), /recordWkwDebugRejection\(debugScan, 'missing_source_evidence'\)/);
});
