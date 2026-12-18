import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildStoryScopeKey } from '../scoped-storage.js';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const storage = await readFile(new URL('../scoped-storage.js', import.meta.url), 'utf8');

test('chat scope keys are stable and isolate chats and groups', () => {
    assert.equal(buildStoryScopeKey({ chatId: 'session-a' }, {}), 'nm-v4:chat::session-a');
    assert.notEqual(buildStoryScopeKey({ chatId: 'session-a' }, {}), buildStoryScopeKey({ chatId: 'session-b' }, {}));
    assert.notEqual(buildStoryScopeKey({ chatId: 'session-a', groupId: 'group-1' }, {}), buildStoryScopeKey({ chatId: 'session-a', groupId: 'group-2' }, {}));
    assert.equal(buildStoryScopeKey({}, {}), null);
});

test('IndexedDB schema is versioned and story records are keyed by scope', () => {
    assert.match(storage, /const DB_NAME = 'nexus-memory-v4'/);
    assert.match(storage, /const DB_VERSION = 1/);
    assert.match(storage, /createObjectStore\(STORY_STORE, \{ keyPath: 'scopeKey' \}\)/);
    assert.match(storage, /schemaVersion: SCHEMA_VERSION/);
});

test('V1 chat_metadata migration is non-destructive and read-back verified', () => {
    assert.match(storage, /migrateLegacyStory/);
    assert.match(storage, /source: 'v1-chat-metadata-or-backup'/);
    assert.match(storage, /const verified = await loadStoryData\(scopeKey, indexedDBImpl\)/);
    assert.match(source, /memory: isPlainObj\(meta\[MODULE_NAME\]\) \? deepClone\(meta\[MODULE_NAME\]\) : null/);
    assert.match(source, /wkw: isPlainObj\(meta\[WKW_MODULE_NAME\]\) \? deepClone\(meta\[WKW_MODULE_NAME\]\) : null/);
    const migrationPath = source.slice(source.indexOf('async function hydrateScopedStoryFromIndexedDB()'), source.indexOf('async function persistScopedMemoryPatch('));
    assert.doesNotMatch(migrationPath, /delete meta\[MODULE_NAME\]|delete meta\[WKW_MODULE_NAME\]/);
});

test('boot and chat switching hydrate the active story before rebuilding memory UI', () => {
    assert.match(source, /scopedStorageReady = hydrateScopedStoryFromIndexedDB\(\)/);
    assert.match(source, /await scopedStorageReady/);
    assert.match(source, /injectWkwPrompt\(\);\s*refreshWkwEntryList\(\);/);
});

test('main memory and WKW writes use scoped IndexedDB, not chat metadata saves', () => {
    const memorySave = source.slice(source.indexOf('async function saveChatMemory()'), source.indexOf('function computeChatTailHash('));
    const wkwSave = source.slice(source.indexOf('async function saveWkwChatData()'), source.indexOf('const EPISTEMIC_PREFIX'));
    assert.match(memorySave, /persistScopedMemoryPatch\(\{ memory \}\)/);
    assert.match(wkwSave, /persistScopedMemoryPatch\(\{ wkw: data \}\)/);
    assert.doesNotMatch(memorySave, /saveActiveChatMetadata/);
    assert.doesNotMatch(wkwSave, /saveActiveChatMetadata/);
});

test('V1 backup and WKW import flows persist through the scoped save adapters', () => {
    assert.match(source, /meta\[MODULE_NAME\] = mergedMem;\s*await saveChatMemory\(\)/);
    assert.match(source, /setByPath\(meta, 'whoKnowsWhat', \{ \.\.\.mem, items: nextItems \}\);\s*try \{\s*await saveWkwChatData\(\)/);
});

test('V4 does not mutate transcript message fields or call transcript save APIs', () => {
    assert.doesNotMatch(source, /\.mes\s*=/);
    assert.doesNotMatch(source, /\.is_system\s*=/);
    assert.doesNotMatch(source, /activeChat\.(?:push|splice|pop|shift)\s*\(/);
    assert.doesNotMatch(source, /getActiveChat\(\)\.(?:push|splice|pop|shift)\s*\(/);
    assert.doesNotMatch(source, /saveChatConditional/);
});
