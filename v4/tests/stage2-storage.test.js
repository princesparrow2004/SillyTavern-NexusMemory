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

function createFakeIndexedDB() {
    const databases = new Map();
    class FakeStore {
        constructor(rows, tx) { this.rows = rows; this.tx = tx; }
        get(key) {
            const request = {};
            setTimeout(() => {
                request.result = this.rows.get(key);
                request.onsuccess?.();
                setTimeout(() => this.tx.oncomplete?.(), 0);
            }, 0);
            return request;
        }
        put(value) {
            this.rows.set(value.scopeKey, structuredClone(value));
            return { result: value.scopeKey };
        }
        createIndex() {}
    }
    class FakeTransaction {
        constructor(rows) { this.rows = rows; this.store = new FakeStore(rows, this); }
        objectStore() { return this.store; }
    }
    class FakeDatabase {
        constructor(name) {
            this.name = name;
            this.rows = new Map();
            this.objectStoreNames = { contains: name => name === 'stories' && this.hasStore };
            this.hasStore = false;
        }
        createObjectStore() { this.hasStore = true; return new FakeStore(this.rows, new FakeTransaction(this.rows)); }
        transaction() { return new FakeTransaction(this.rows); }
        close() {}
    }
    return {
        open(name) {
            const request = {};
            setTimeout(() => {
                let db = databases.get(name);
                const isNew = !db;
                if (!db) { db = new FakeDatabase(name); databases.set(name, db); }
                request.result = db;
                if (isNew) request.onupgradeneeded?.();
                request.onsuccess?.();
            }, 0);
            return request;
        },
    };
}

test('legacy migration is atomic, verified, idempotent and leaves existing records intact', async () => {
    const { migrateLegacyStory, loadStoryData, saveStoryData } = await import('../scoped-storage.js');
    const indexedDBImpl = createFakeIndexedDB();
    const legacy = {
        memory: { tiers: { wiki: [{ id: 'legacy-wiki' }] } },
        wkw: { items: [{ id: 'legacy-wkw', fact: 'legacy fact' }] },
    };
    const first = await migrateLegacyStory('scope:one', legacy, indexedDBImpl);
    assert.equal(first.migrated, true);
    assert.equal(first.reason, 'verified');
    assert.deepEqual(first.record.memory, legacy.memory);
    assert.deepEqual(first.record.wkw, legacy.wkw);

    const second = await migrateLegacyStory('scope:one', {
        memory: { tiers: { wiki: [{ id: 'different-data' }] } },
    }, indexedDBImpl);
    assert.equal(second.migrated, false);
    assert.equal(second.reason, 'already-present');
    assert.deepEqual(second.record.memory, legacy.memory);

    await saveStoryData('scope:one', { memory: { tiers: { wiki: [{ id: 'new-data' }] } } }, indexedDBImpl);
    const stored = await loadStoryData('scope:one', indexedDBImpl);
    assert.deepEqual(stored.memory, { tiers: { wiki: [{ id: 'new-data' }] } });
    assert.deepEqual(stored.wkw, legacy.wkw);
});

test('partial existing V4 records are completed from legacy sections without overwriting V4 data', async () => {
    const { migrateLegacyStory, loadStoryData, saveStoryData } = await import('../scoped-storage.js');
    const indexedDBImpl = createFakeIndexedDB();
    const v4Memory = { tiers: { wiki: [{ id: 'v4-current' }] } };
    const legacyWkw = { items: [{ id: 'legacy-wkw', fact: 'older WKW' }] };
    await saveStoryData('scope:partial', { memory: v4Memory }, indexedDBImpl);
    const result = await migrateLegacyStory('scope:partial', { memory: { tiers: {} }, wkw: legacyWkw }, indexedDBImpl);
    assert.equal(result.migrated, true);
    const stored = await loadStoryData('scope:partial', indexedDBImpl);
    assert.deepEqual(stored.memory, v4Memory);
    assert.deepEqual(stored.wkw, legacyWkw);
    assert.equal(stored.migration.verified, true);
});
