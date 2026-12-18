import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const settings = await readFile(new URL('../settings.html', import.meta.url), 'utf8');

function between(start, end) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert.notEqual(a, -1, `missing start marker: ${start}`);
    assert.notEqual(b, -1, `missing end marker: ${end}`);
    return source.slice(a, b);
}

test('no selected chat is a neutral idle state, not a storage error', () => {
    const hydrate = between('async function hydrateScopedStoryFromIndexedDB()', 'async function persistScopedMemoryPatch(');
    assert.match(hydrate, /Cannot determine a stable SillyTavern chat ID/);
    assert.match(hydrate, /return \{ scopeKey: null, migrated: false, hasRecord: false, idle: true \}/);
    assert.ok(hydrate.indexOf('if (/Cannot determine') < hydrate.indexOf('migrateLegacyStory('));
    const boot = between('async function bootExtension()', 'export async function onDisable()');
    assert.match(boot, /catch \(err\)[\s\S]*showErrorBanner\('Scoped storage unavailable:'/);
    assert.match(boot, /await scopedStorageReady/);
});

test('incremental WKW extraction always clears its running status in finally', () => {
    const body = between('async function runWkwExtraction(', '// Incrementally merge newly staged WKW items');
    assert.match(body, /finally[\s\S]*if \(wkwRuntime\.scanRunId === runId\)[\s\S]*setWkwStatus\('System ready'\)/);
});

test('full-chat WKW, main extraction, chapter merge and clip operations reset in finally', () => {
    const fullWkw = between('async function runWkwFullChatScan(', 'function computeWkwTailHash(');
    const scan = between('async function scanAndExtract(', 'async function mergeChapters(');
    const merge = between('async function mergeChapters(', 'async function clipMemory(');
    const clip = between('async function clipMemory(', 'function sanitizeWorldInfoName(');
    assert.match(fullWkw, /finally[\s\S]*setWkwStatus\('System ready'\)/);
    assert.match(scan, /finally[\s\S]*runtime\.statusText = 'Idle'[\s\S]*updateStatusPill\(\)/);
    assert.match(merge, /finally[\s\S]*runtime\.statusText = 'Idle'[\s\S]*updateStatusPill\(\)/);
    assert.match(clip, /finally[\s\S]*runtime\.statusText = 'Idle'[\s\S]*updateStatusPill\(\)/);
});

test('V4 keeps the existing V1 backend and WKW request entry points', () => {
    assert.match(source, /async function invokeBackend\(/);
    assert.match(source, /async function callWkwApi\(/);
    assert.match(source, /function getConnectionProfiles\(/);
    assert.match(source, /function populateProfileDropdowns\(/);
});

test('visible header badge identifies this build as V4', () => {
    assert.match(settings, /<span class="nm-badge">v4\.0\.0<\/span>/);
});
