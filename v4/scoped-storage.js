const DB_NAME = 'nexus-memory-v4';
const DB_VERSION = 1;
const STORY_STORE = 'stories';
const SCHEMA_VERSION = 1;

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
    });
}

export function openScopedDatabase(indexedDBImpl = globalThis.indexedDB) {
    if (!indexedDBImpl?.open) {
        return Promise.reject(new Error('IndexedDB is unavailable in this browser context.'));
    }
    return new Promise((resolve, reject) => {
        const request = indexedDBImpl.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORY_STORE)) {
                const store = db.createObjectStore(STORY_STORE, { keyPath: 'scopeKey' });
                store.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => db.close();
            resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('Unable to open Nexus Memory storage.'));
        request.onblocked = () => reject(new Error('Nexus Memory storage upgrade is blocked by another open tab. Close other SillyTavern tabs and retry.'));
    });
}

export async function loadStoryData(scopeKey, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    const db = await openScopedDatabase(indexedDBImpl);
    try {
        const tx = db.transaction(STORY_STORE, 'readonly');
        const result = await requestResult(tx.objectStore(STORY_STORE).get(scopeKey));
        return result || null;
    } finally {
        db.close();
    }
}

export async function saveStoryData(scopeKey, patch, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Story storage patch must be an object.');
    const db = await openScopedDatabase(indexedDBImpl);
    try {
        const tx = db.transaction(STORY_STORE, 'readwrite');
        const store = tx.objectStore(STORY_STORE);
        let next = null;
        const getRequest = store.get(scopeKey);
        getRequest.onsuccess = () => {
            next = {
                ...(getRequest.result || {}),
                ...patch,
                scopeKey,
                schemaVersion: SCHEMA_VERSION,
                updatedAt: Date.now(),
            };
            store.put(next);
        };
        await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve(next);
            tx.onerror = () => reject(tx.error || new Error('Nexus Memory story transaction failed.'));
            tx.onabort = () => reject(tx.error || new Error('Nexus Memory story transaction was aborted.'));
            getRequest.onerror = () => reject(getRequest.error || new Error('Unable to read the current story record.'));
        });
    } finally {
        db.close();
    }
}

export async function migrateLegacyStory(scopeKey, legacyData, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    const hasLegacy = Boolean(legacyData && (legacyData.memory || legacyData.wkw));
    if (!hasLegacy) {
        const existing = await loadStoryData(scopeKey, indexedDBImpl);
        return { migrated: false, reason: existing ? 'already-present' : 'no-legacy-data', record: existing };
    }

    // Use one read-write transaction so two tabs cannot both observe a missing
    // record and overwrite each other's first migration.
    const db = await openScopedDatabase(indexedDBImpl);
    let inserted = false;
    try {
        const tx = db.transaction(STORY_STORE, 'readwrite');
        const store = tx.objectStore(STORY_STORE);
        let record = null;
        const getRequest = store.get(scopeKey);
        getRequest.onsuccess = () => {
            if (getRequest.result) {
                record = getRequest.result;
                return;
            }
            record = {
                scopeKey,
                schemaVersion: SCHEMA_VERSION,
                memory: legacyData.memory || null,
                wkw: legacyData.wkw || null,
                migration: {
                    source: 'v1-chat-metadata-or-backup',
                    completedAt: Date.now(),
                    verified: true,
                },
                updatedAt: Date.now(),
            };
            store.put(record);
            inserted = true;
        };
        await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error || new Error('Legacy memory migration transaction failed.'));
            tx.onabort = () => reject(tx.error || new Error('Legacy memory migration transaction was aborted.'));
            getRequest.onerror = () => reject(getRequest.error || new Error('Unable to inspect the existing story record.'));
        });
        if (!inserted) return { migrated: false, reason: 'already-present', record };
    } finally {
        db.close();
    }

    const verified = await loadStoryData(scopeKey, indexedDBImpl);
    if (!verified || verified.scopeKey !== scopeKey
        || (legacyData.memory && !verified.memory)
        || (legacyData.wkw && !verified.wkw)) {
        throw new Error('Legacy memory migration could not be verified. The original chat_metadata data was left untouched.');
    }
    return { migrated: true, reason: 'verified', record: verified };
}

export function buildStoryScopeKey(context = {}, metadata = {}) {
    const chatId = context.chatId ?? context.chat_id ?? metadata.chat_id ?? metadata.chatId;
    if (chatId === undefined || chatId === null || String(chatId).trim() === '') return null;
    const groupId = context.groupId ?? context.group_id ?? '';
    const kind = groupId ? 'group' : 'chat';
    return `nm-v4:${kind}:${encodeURIComponent(String(groupId || ''))}:${encodeURIComponent(String(chatId))}`;
}
