import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');

function between(start, end) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert.notEqual(a, -1, `missing start marker: ${start}`);
    assert.notEqual(b, -1, `missing end marker: ${end}`);
    return source.slice(a, b);
}

test('onDisable unregisters listeners before clearing registration flags', () => {
    const start = source.indexOf('export async function onDisable()');
    const end = source.indexOf('\n}\n', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const body = source.slice(start, end);
    assert.ok(body.indexOf('unregisterEvents();') < body.indexOf('__nmEventsRegistered = false;'));
    assert.ok(body.indexOf('unregisterWkwEvents();') < body.indexOf('__wkwEventsRegistered = false;'));
});

test('autoReconcile=false still creates executable add/update operations', () => {
    const body = between('function reconcileDiffItems(', 'async function applyReconciledItems(');
    assert.match(body, /if \(s\.autoReconcile === false\)/);
    assert.match(body, /op: existing \? RECONCILE_OPS\.UPDATE : RECONCILE_OPS\.CREATE/);
    assert.match(body, /buildEvidence\(it, msgEndIdx, null, mem\)/);
});

test('WKW existing-knowledge context has a hard bound', () => {
    const body = between('function buildWkwExtractionPrompt(', 'function estimateWkwTokens(');
    assert.match(body, /MAX_EXISTING_CONTEXT_CHARS = 12000/);
    assert.match(body, /existingText\.slice\(0, MAX_EXISTING_CONTEXT_CHARS\)/);
});

test('WKW presence is based on speaker identity or action evidence, not a bare name mention', () => {
    const body = between('function getWkwPresentChars(', 'function buildWkwInjectionText(');
    assert.match(body, /allChars\.includes\(speaker\)/);
    assert.match(body, /physicalAction\.test\(context\)/);
    assert.doesNotMatch(body, /textContainsTerm\(lower, normalizeName\(c\)\)\) presence/);
});

test('full-history hashing streams messages without constructing a full transcript string', () => {
    const body = between('function computeChatContentHash(', 'function createCheckpoint(');
    assert.match(body, /const mix = value =>/);
    assert.match(body, /mix\(message\?\.mes \|\| ''\)/);
    assert.doesNotMatch(body, /sample \+=/);
});

test('WKW facts and cursor are persisted together; save failure remains a failed batch', () => {
    assert.match(source, /async function commitWkwItemsIncrementally\(stagedItems, mem, cursorIdx = mem\.lastProcessedMsgIdx, cursorHash = mem\.lastProcessedMsgHash\)/);
    assert.match(source, /lastProcessedMsgIdx: cursorIdx,[\s\S]*lastProcessedMsgHash: cursorHash/);
    assert.match(source, /commitWkwItemsIncrementally\(stagedItems, mem, curEnd, nextHash\)/);
    assert.match(source, /lastErr = saveErr;[\s\S]*batchOk = false/);
});

test('chapter merge restores memory state if persistence fails', () => {
    const body = between('async function mergeChapters(', 'async function clipMemory(');
    assert.match(body, /tiersBeforeMerge = deepClone\(mem\.tiers\)/);
    assert.match(body, /catch \(saveErr\)[\s\S]*mem\.tiers = tiersBeforeMerge[\s\S]*mem\.stats = statsBeforeMerge/);
});

test('Lorebook synchronization skips unchanged entries', () => {
    const body = between('async function syncLorebook(', 'function runTriggerRadar(');
    assert.match(body, /JSON\.stringify\(existing\) === JSON\.stringify\(nextEntry\)/);
});

test('modal roots are re-parented to document.body', () => {
    const body = between('function ensureModalsMounted(', 'function openPromptPreviewModal(');
    assert.match(body, /mounted\.parentElement !== document\.body/);
    assert.match(body, /document\.body\.appendChild\(mounted\)/);
});

test('mobile action rows wrap and portrait grids collapse at 640px', () => {
    assert.match(css, /flex-wrap:\s*wrap/);
    assert.match(css, /@media \(max-width:\s*640px\)/);
    assert.match(css, /grid-template-columns:\s*1fr\s*!important/);
});

test('full-chat WKW scan resets its operation status in finally', () => {
    const body = between('async function runWkwFullChatScan(', 'function computeWkwTailHash(');
    assert.match(body, /finally[\s\S]*setWkwStatus\('System ready'\)/);
});
