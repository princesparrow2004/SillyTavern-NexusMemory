import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { deepClone } from '../core/validation.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createCanonicalDocument, createCanonicalModelModule, createRecord } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import { createChatMemoryModule } from '../persistence/chat-memory.js';
import { createCanonicalPersistenceModule } from '../persistence/canonical-store.js';
import { createNifModule, validateNif } from '../interchange/nif.js';
import { createV1CompatibilityModule } from '../compatibility/v1-bridge.js';
import { createV1MigrationModule, normalizeV1BackupSnapshot } from '../migration/v1-migration.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'v1-migration-test', level: 'silent' });

function makeV1Snapshot() {
    return {
        settings: {
            enabled: true,
            autoExtract: true,
            autoRunOnAi: true,
            customSetting: 'keep-me',
            lorebook: {
                enabled: true,
                syncWiki: true,
                syncStates: true,
                syncChapters: true,
                syncSecrets: false,
                overwriteExisting: true,
                scanDepth: 4,
                targetName: '<Char> - Nexus Memory',
                perTier: { wiki: { order: 50, depth: 4, position: 1 } },
            },
        },
        chatMemory: {
            version: 1,
            lastProcessedMsgIdx: 5,
            lastProcessedMsgHash: 'tail-hash',
            lastContentHash: 'content-hash',
            tiers: {
                recaps: [{ id: 'recap_1', title: 'Recap One', content: 'Alice guarded the gate.', msgIndex: 2, timestamp: NOW - 3000, sequence: 1 }],
                chapters: [{ id: 'chap_1', title: 'Chapter One', content: 'The gate chapter.', chapterNum: 1, tags: ['gate'], msgIndex: 3, timestamp: NOW - 2000 }],
                wiki: [{
                    id: 'wik_1',
                    name: 'North Gate',
                    category: 'Location',
                    aliases: ['The Gate'],
                    keywords: ['gate', 'north'],
                    content: 'A fortified gate.',
                    msgIndex: 1,
                    timestamp: NOW - 4000,
                    manualEdited: true,
                    customWikiField: 'preserve-me',
                }],
                states: [{
                    id: 'state_1',
                    character: 'Alice',
                    mood: 'alert',
                    status: 'guarding',
                    relationships: 'trusts Bob',
                    content: 'Alice is alert at the gate.',
                    msgIndex: 2,
                    timestamp: NOW - 3000,
                }],
                secrets: [{
                    id: 'sec_1',
                    title: 'Hidden Key',
                    secret: 'The key is under the altar.',
                    knownBy: ['Alice'],
                    unknownTo: ['Bob'],
                    suspectedBy: ['Carol'],
                    falseBeliefs: [{ character: 'Bob', belief: 'The key is lost.' }],
                    hidingFrom: ['Bob'],
                    keywords: ['key', 'altar'],
                    severity: 'high',
                    msgIndex: 4,
                    timestamp: NOW - 1000,
                    evidence: { kind: 'observed_event', excerpt: 'Alice hid the key.', confidence: 0.9 },
                    revisions: [{ op: 'create', timestamp: NOW - 1000 }],
                }],
                pinned: [{
                    id: 'pin_1',
                    title: 'Gate Rule',
                    content: 'Only guards may open the North Gate.',
                    category: 'Canon',
                    pinned: true,
                    msgIndex: 1,
                    timestamp: NOW - 4000,
                }],
                customTier: [{ id: 'custom_1', content: 'Unmapped custom data' }],
            },
            checkpoints: [{
                id: 'cp_1',
                label: 'Before Gate',
                timestamp: NOW - 5000,
                lastProcessedMsgIdx: 1,
                msgCount: 2,
                msgHash: 'cp-hash',
                contentHash: 'cp-content',
                tiers: { wiki: [{ id: 'wik_1', name: 'North Gate' }] },
                stats: { done: 1 },
            }],
            cacheLock: { snapshotText: 'cached', turnsRemaining: 2 },
            stats: { done: 5, skip: 1, dedup: 2 },
        },
        wkwData: {
            lastProcessedMsgIdx: 5,
            lastProcessedMsgHash: 'wkw-hash',
            items: [{
                id: 'wkw_1',
                fact: 'Alice knows the gate password.',
                knownBy: ['Alice'],
                unknownTo: ['Bob'],
                manualEdited: true,
                knowledgeCategory: 'secret',
                acquisitionMethod: 'direct_observation',
                evidence: { kind: 'direct_statement', excerpt: 'Alice whispered the password.', confidence: 0.85 },
                revisions: [{ op: 'create', timestamp: NOW - 500 }],
                customWkwField: 'preserve-wkw',
            }],
        },
        wkwSettings: { enablePromptInjection: true, autoExtractOnAi: true, lookbackWindow: 8, customWkwSetting: 'keep' },
        inlineAvatars: {
            enabled: true,
            avatarSize: 22,
            characters: { c1: { id: 'c1', name: 'Alice', defaultAvatar: { url: '/alice.png' } } },
            uploadedAssets: {},
        },
    };
}

async function createMigrationHarness({ snapshot = makeV1Snapshot(), indexedDB = null } = {}) {
    const extensionSettings = {
        nexusMemory: deepClone(snapshot.settings),
        whoKnowsWhat: deepClone(snapshot.wkwSettings),
        nexusMemoryInlineAvatars: deepClone(snapshot.inlineAvatars),
    };
    const chatMetadata = {
        nexusMemory: deepClone(snapshot.chatMemory),
        whoKnowsWhat: deepClone(snapshot.wkwData),
    };
    const platform = {
        getExtensionSettings: () => extensionSettings,
        getChatMetadata: () => chatMetadata,
    };
    const events = createEventBus({ logger: silentLogger() });
    const kernel = new NexusKernel({ logger: silentLogger(), platform, events });
    const canonicalAdapter = new MemoryStorageAdapter();
    const chatAdapter = new MemoryStorageAdapter();
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createChatMemoryModule({ adapter: chatAdapter, namespace: 'migTest' }));
    kernel.register(createCanonicalPersistenceModule({ adapter: canonicalAdapter, indexedDB, namespace: 'migTest' }));
    kernel.register(createNifModule());
    kernel.register(createV1CompatibilityModule());
    kernel.register(createV1MigrationModule());
    await kernel.boot();
    return {
        kernel,
        events,
        platform,
        extensionSettings,
        chatMetadata,
        snapshot,
        migration: kernel.getService('migration.v1'),
        nif: kernel.getService('interchange.nif'),
        store: kernel.getService('persistence.canonical'),
        compatibility: kernel.getService('compatibility.v1'),
    };
}

test('v1 migration preview maps all tiers, preserves IDs, evidence, protection, knowledge boundaries, checkpoints, settings and lorebook links', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot } = harness;
    const preview = migration.preview({ chatId: 'chat-1', snapshot, preserveRaw: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.errors.length, 0);
    assert.equal(preview.summary.sourceEntryCount, 8);
    assert.equal(preview.summary.mappedEntryCount, 7);
    assert.equal(preview.summary.preservedEntryCount, 1);
    assert.equal(preview.summary.checkpointCount, 1);
    assert.equal(preview.summary.unmappedTierCount, 1);
    assert.equal(preview.summary.recordsByType.entity >= 2, true);
    assert.equal(preview.summary.recordsByType.state, 1);
    assert.equal(preview.summary.recordsByType.knowledge_claim, 2);
    assert.equal(preview.summary.recordsByType.recap, 1);
    assert.equal(preview.summary.recordsByType.chapter, 1);
    assert.equal(preview.summary.recordsByType.rule, 1);
    assert.equal(preview.mapping.some(item => item.tier === 'wiki' && item.recordId === 'wik_1'), true);
    assert.equal(preview.mapping.some(item => item.tier === 'customTier' && item.preserved === true), true);
    assert.equal(preview.unmappedTiers.customTier[0].content, 'Unmapped custom data');

    const result = await migration.migrate({ chatId: 'chat-1', snapshot, apply: false, preserveRaw: true });
    const doc = result.document;
    const wiki = doc.records.find(record => record.id === 'wik_1');
    assert.ok(wiki);
    assert.equal(wiki.type, 'entity');
    assert.equal(wiki.name, 'North Gate');
    assert.equal(wiki.entityType, 'location');
    assert.deepEqual(wiki.aliases, ['The Gate']);
    assert.equal(wiki.description, 'A fortified gate.');
    assert.equal(wiki.extensions.v1.legacyEntry.customWikiField, 'preserve-me');
    assert.equal(wiki.protection.locked, true);
    assert.equal(wiki.sourceEvidence.length, 1);

    const state = doc.records.find(record => record.id === 'state_1');
    assert.ok(state);
    assert.equal(state.type, 'state');
    assert.equal(state.value.mood, 'alert');
    assert.equal(state.value.status, 'guarding');
    assert.equal(state.value.content, 'Alice is alert at the gate.');
    assert.ok(doc.records.find(record => record.id === state.subjectId && record.type === 'entity' && record.name === 'Alice'));

    const secret = doc.records.find(record => record.id === 'sec_1');
    assert.ok(secret);
    assert.equal(secret.type, 'knowledge_claim');
    assert.equal(secret.claim, 'The key is under the altar.');
    assert.equal(secret.protection.level, 'secret');
    assert.deepEqual(secret.extensions.wkw.knownBy, ['Alice']);
    assert.deepEqual(secret.extensions.wkw.unknownTo, ['Bob']);
    assert.deepEqual(secret.extensions.wkw.suspectedBy, ['Carol']);
    assert.equal(secret.extensions.wkw.falseBeliefs[0].belief, 'The key is lost.');
    assert.equal(Object.values(secret.extensions.wkw.characterStates).some(item => item.characterName === 'Alice' && item.knows === true), true);
    assert.equal(Object.values(secret.extensions.wkw.characterStates).some(item => item.characterName === 'Bob' && item.doesNotKnow === true), true);
    assert.equal(secret.extensions.v1.legacyEntry.evidence.kind, 'observed_event');
    assert.equal(secret.extensions.v1.legacyEntry.revisions.length, 1);

    const pinned = doc.records.find(record => record.id === 'pin_1');
    assert.ok(pinned);
    assert.equal(pinned.type, 'rule');
    assert.equal(pinned.protection.level, 'canon');
    assert.equal(pinned.protection.pinned, true);

    const wkw = doc.records.find(record => record.id === 'wkw_1');
    assert.ok(wkw);
    assert.equal(wkw.type, 'knowledge_claim');
    assert.equal(wkw.protection.locked, true);
    assert.equal(wkw.extensions.v1.legacyEntry.customWkwField, 'preserve-wkw');
    assert.equal(wkw.extensions.wkw.knownBy[0], 'Alice');

    assert.equal(doc.extensions.v1.settings.customSetting, 'keep-me');
    assert.equal(doc.extensions.v1.wkwSettings.customWkwSetting, 'keep');
    assert.equal(doc.extensions.v1.inlineAvatars.characters.c1.name, 'Alice');
    assert.equal(doc.extensions.v1.lorebook.targetName, '<Char> - Nexus Memory');
    assert.equal(doc.extensions.v1.checkpoints.length, 1);
    assert.equal(doc.extensions.v1.checkpoints[0].id, 'cp_1');
    assert.equal(doc.extensions.v1.raw.chatMemory.tiers.wiki[0].name, 'North Gate');
    assert.equal(doc.extensions.unsupportedRecords.some(item => item.tier === 'customTier'), true);
    assert.equal(result.validation.ok, true);
    assert.equal(validateNif(result.nif).ok, true);
    await harness.kernel.dispose();
});

test('v1 migration validation detects lost records, settings, checkpoints and evidence', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot } = harness;
    const result = await migration.migrate({ chatId: 'chat-1', snapshot, apply: false });
    assert.equal(migration.validate(result).ok, true);
    const missingRecord = deepClone(result);
    missingRecord.document.records = missingRecord.document.records.filter(record => record.id !== 'wik_1');
    assert.equal(migration.validate(missingRecord).ok, false);
    const missingMapping = deepClone(result);
    missingMapping.mapping.pop();
    assert.equal(migration.validate(missingMapping).ok, false);
    const changedSettings = deepClone(result);
    changedSettings.document.extensions.v1.settings.customSetting = 'lost';
    assert.equal(migration.validate(changedSettings).ok, false);
    const missingCheckpoint = deepClone(result);
    missingCheckpoint.checkpoints = [];
    assert.equal(migration.validate(missingCheckpoint).ok, false);
    const missingEvidence = deepClone(result);
    missingEvidence.document.records.find(record => record.id === 'wik_1').sourceEvidence = [];
    assert.equal(migration.validate(missingEvidence).ok, false);
    await harness.kernel.dispose();
});

test('v1 migration applies with progress, backup, verification and leaves v1 data untouched', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot, store, compatibility, extensionSettings, chatMetadata, events } = harness;
    const extensionBefore = deepClone(extensionSettings);
    const metadataBefore = deepClone(chatMetadata);
    const progress = [];
    const busProgress = [];
    events.on('migration:progress', payload => busProgress.push(payload));
    const result = await migration.migrate({
        chatId: 'chat-1',
        snapshot,
        apply: true,
        onProgress: payload => progress.push(payload),
    });
    assert.equal(result.applied, true);
    assert.equal(result.validation.ok, true);
    assert.equal(progress.map(item => item.phase).includes('snapshot'), true);
    assert.equal(progress.map(item => item.phase).includes('mapping'), true);
    assert.equal(progress.map(item => item.phase).includes('validation'), true);
    assert.equal(progress.map(item => item.phase).includes('backup'), true);
    assert.equal(progress.map(item => item.phase).includes('persistence'), true);
    assert.equal(progress.map(item => item.phase).includes('verification'), true);
    assert.equal(progress.at(-1).phase, 'completed');
    assert.equal(progress.at(-1).percent, 100);
    assert.equal(busProgress.length >= progress.length, true);
    assert.ok(result.backup);
    assert.deepEqual(result.backup.v1Snapshot, snapshot);
    assert.equal(result.backup.previousDocument, null);
    const saved = await store.load('chat-1', { now: NOW, useCache: false });
    assert.ok(saved);
    assert.equal(saved.extensions.v1.migration.status, 'completed');
    assert.equal(saved.records.some(record => record.id === 'wik_1'), true);
    assert.equal(saved.records.some(record => record.id === 'sec_1'), true);
    assert.deepEqual(extensionSettings, extensionBefore);
    assert.deepEqual(chatMetadata, metadataBefore);
    assert.equal(compatibility.hasV1Data(), true);
    assert.equal(compatibility.readV1Settings().customSetting, 'keep-me');
    assert.equal(compatibility.readV1WkwSettings().customWkwSetting, 'keep');
    await harness.kernel.dispose();
});

test('v1 migration is repeatable without duplicating records and preserves existing v2 records', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot, store } = harness;
    const existing = createCanonicalDocument({
        records: [createRecord('fact', {
            id: 'fact_v2_existing',
            statement: 'Existing v2 fact',
            scope: { kind: 'story', id: 'chat-1', label: 'chat-1', metadata: { owner: 'chat-1', shared: false } },
            sourceEvidence: [{ kind: 'direct_statement', ref: 'message:v2', messageId: 'v2', excerpt: 'Existing v2 fact', confidence: 0.9 }],
            confidence: 0.9,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW })],
        metadata: { chatId: 'chat-1' },
    }, { now: NOW });
    await store.save('chat-1', existing, { now: NOW });
    const first = await migration.migrate({ chatId: 'chat-1', snapshot, apply: true });
    const firstSaved = await store.load('chat-1', { now: NOW, useCache: false });
    const firstCount = firstSaved.records.length;
    assert.equal(firstSaved.records.some(record => record.id === 'fact_v2_existing'), true);
    assert.equal(firstSaved.records.some(record => record.id === 'wik_1'), true);
    const second = await migration.migrate({ chatId: 'chat-1', snapshot, apply: true });
    const secondSaved = await store.load('chat-1', { now: NOW, useCache: false });
    assert.equal(secondSaved.records.length, firstCount);
    assert.equal(new Set(secondSaved.records.map(record => record.id)).size, secondSaved.records.length);
    assert.equal(secondSaved.records.some(record => record.id === 'fact_v2_existing'), true);
    assert.equal(secondSaved.extensions.v1.migration.status, 'completed');
    assert.equal(second.applied, true);
    await harness.kernel.dispose();
});

test('v1 migration rollback restores previous document and removes migrated document when none existed', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot, store } = harness;
    const existing = createCanonicalDocument({
        records: [createRecord('fact', {
            id: 'fact_previous',
            statement: 'Previous v2 fact',
            scope: { kind: 'story', id: 'chat-1', label: 'chat-1', metadata: { owner: 'chat-1', shared: false } },
            sourceEvidence: [{ kind: 'direct_statement', ref: 'message:prev', messageId: 'prev', excerpt: 'Previous v2 fact', confidence: 0.9 }],
            confidence: 0.9,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW })],
        metadata: { chatId: 'chat-1' },
    }, { now: NOW });
    await store.save('chat-1', existing, { now: NOW });
    const migrated = await migration.migrate({ chatId: 'chat-1', snapshot, apply: true });
    const rolledBack = await migration.rollback(migrated.backup);
    assert.equal(rolledBack.ok, true);
    const restored = await store.load('chat-1', { now: NOW, useCache: false });
    assert.deepEqual(restored, existing);

    const fresh = await migration.migrate({ chatId: 'chat-fresh', snapshot, apply: true });
    assert.ok(await store.load('chat-fresh', { now: NOW, useCache: false }));
    const removed = await migration.rollback(fresh.backup);
    assert.equal(removed.ok, true);
    assert.equal(await store.load('chat-fresh', { now: NOW, useCache: false }), null);
    await harness.kernel.dispose();
});

test('v1 migration rolls back on interrupted save and can be retried', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot, store } = harness;
    const existing = createCanonicalDocument({
        records: [createRecord('fact', {
            id: 'fact_existing',
            statement: 'Existing fact',
            scope: { kind: 'story', id: 'chat-1', label: 'chat-1', metadata: { owner: 'chat-1', shared: false } },
            sourceEvidence: [{ kind: 'direct_statement', ref: 'message:e', messageId: 'e', excerpt: 'Existing fact', confidence: 0.9 }],
            confidence: 0.9,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW })],
        metadata: { chatId: 'chat-1' },
    }, { now: NOW });
    await store.save('chat-1', existing, { now: NOW });
    const originalSave = store.save.bind(store);
    let fail = true;
    store.save = async (...args) => {
        if (fail) {
            fail = false;
            throw new Error('simulated interrupted migration save');
        }
        return originalSave(...args);
    };
    await assert.rejects(() => migration.migrate({ chatId: 'chat-1', snapshot, apply: true }), /simulated interrupted migration save/);
    store.save = originalSave;
    const afterFailure = await store.load('chat-1', { now: NOW, useCache: false });
    assert.deepEqual(afterFailure, existing);
    const retried = await migration.migrate({ chatId: 'chat-1', snapshot, apply: true });
    assert.equal(retried.applied, true);
    const saved = await store.load('chat-1', { now: NOW, useCache: false });
    assert.equal(saved.extensions.v1.migration.status, 'completed');
    assert.equal(saved.records.some(record => record.id === 'wik_1'), true);
    await harness.kernel.dispose();
});

test('v1 migration recovery restores an in-progress migration from its backup snapshot', async () => {
    const factory = createFakeIndexedDBFactory();
    const indexedDB = new IndexedDBAdapter({ dbName: 'migrationRecoveryTest', version: 1, indexedDB: factory, logger: silentLogger(), clock: () => NOW });
    const harness = await createMigrationHarness({ indexedDB });
    const { migration, snapshot, store } = harness;
    const existing = createCanonicalDocument({
        records: [createRecord('fact', {
            id: 'fact_before_recovery',
            statement: 'Before recovery',
            scope: { kind: 'story', id: 'chat-1', label: 'chat-1', metadata: { owner: 'chat-1', shared: false } },
            sourceEvidence: [{ kind: 'direct_statement', ref: 'message:r', messageId: 'r', excerpt: 'Before recovery', confidence: 0.9 }],
            confidence: 0.9,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW })],
        metadata: { chatId: 'chat-1' },
    }, { now: NOW });
    await store.save('chat-1', existing, { now: NOW, snapshot: true });
    const snapshots = await store.listSnapshots('chat-1');
    assert.equal(snapshots.length >= 1, true);
    const interrupted = deepClone(existing);
    interrupted.extensions = {
        ...(interrupted.extensions || {}),
        v1: { migration: { status: 'in_progress', startedAt: new Date(NOW).toISOString(), backupSnapshotId: snapshots[0].id } },
    };
    await store.save('chat-1', interrupted, { now: NOW });
    const recovered = await migration.recover({ chatId: 'chat-1', now: NOW });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.status, 'rolled-back');
    const restored = await store.load('chat-1', { now: NOW, useCache: false });
    assert.equal(restored.records.some(record => record.id === 'fact_before_recovery'), true);
    assert.equal(restored.extensions?.v1?.migration, undefined);
    const noBackup = await migration.recover({ chatId: 'chat-missing', now: NOW });
    assert.equal(noBackup.ok, true);
    assert.equal(noBackup.status, 'none');
    await harness.kernel.dispose();
});

test('v1 migration handles malformed and partial v1 data without silent loss', async () => {
    const snapshot = {
        settings: null,
        chatMemory: {
            version: 1,
            tiers: {
                wiki: [null, { id: 'wik_ok', name: 'Gate', content: 'A gate.' }],
                unknownTier: [{ id: 'u1', content: 'Unknown tier data' }],
            },
            checkpoints: [{ id: 'bad_cp', tiers: { wiki: 'not-array' } }, { id: 'good_cp', tiers: { wiki: [] } }],
        },
        wkwData: { items: [null, { id: 'wkw_ok', fact: 'A fact', knownBy: ['Alice'], unknownTo: [] }] },
        wkwSettings: null,
        inlineAvatars: null,
    };
    const harness = await createMigrationHarness({ snapshot });
    const { migration } = harness;
    const preview = migration.preview({ chatId: 'chat-malformed', snapshot });
    assert.equal(preview.ok, true);
    assert.equal(preview.warnings.some(warning => warning.includes('not an object')), true);
    assert.equal(preview.warnings.some(warning => warning.includes('malformed')), true);
    assert.equal(preview.invalidCheckpoints.length, 1);
    assert.equal(preview.unmappedTiers.unknownTier[0].content, 'Unknown tier data');
    const result = await migration.migrate({ chatId: 'chat-malformed', snapshot, apply: false });
    assert.equal(result.validation.ok, true);
    assert.equal(result.document.records.some(record => record.id === 'wik_ok'), true);
    assert.equal(result.document.records.some(record => record.id === 'wkw_ok'), true);
    assert.equal(result.document.extensions.v1.invalidCheckpoints.length, 1);
    assert.equal(result.document.extensions.v1.checkpoints.length, 1);
    assert.equal(result.document.extensions.unsupportedRecords.some(item => item.tier === 'unknownTier'), true);
    assert.equal(result.document.extensions.v1.raw.chatMemory.tiers.wiki[0], null);
    await harness.kernel.dispose();
});

test('v1 migration NIF backup can be validated and imported into another chat', async () => {
    const harness = await createMigrationHarness();
    const { migration, snapshot, nif } = harness;
    const result = await migration.migrate({ chatId: 'chat-source', snapshot, apply: false });
    assert.equal(validateNif(result.nif).ok, true);
    const imported = nif.import(result.nif, { mode: 'replace' });
    assert.equal(imported.document.records.some(record => record.id === 'wik_1'), true);
    assert.equal(imported.document.records.some(record => record.id === 'sec_1'), true);
    assert.equal(imported.settings.customSetting, 'keep-me');
    assert.equal(imported.checkpoints.length, 1);
    assert.equal(imported.lorebook.targetName, '<Char> - Nexus Memory');
    await harness.kernel.dispose();
});

test('legacy v1 backup envelopes normalize without losing original fields', () => {
    const legacy = { version: 1, chatId: 'legacy-chat', chatMetadata: { nexusMemory: { version: 1, tiers: { wiki: [{ id: 'old_wiki', name: 'Old Gate', content: 'An old gate.' }] }, checkpoints: [] }, whoKnowsWhat: { lastProcessedMsgIdx: 7, items: [{ id: 'old_wkw', fact: 'Alice knows the code.', knownBy: ['Alice'] }] } }, extensionSettings: { nexusMemory: { enabled: true, customLegacySetting: 'keep' }, whoKnowsWhat: { enablePromptInjection: true }, nexusMemoryInlineAvatars: { enabled: true, characters: { alice: { name: 'Alice' } } } }, extraLegacyField: { preserve: true } };
    const snapshot = normalizeV1BackupSnapshot(legacy);
    assert.equal(snapshot.chatId, 'legacy-chat');
    assert.equal(snapshot.chatMemory.tiers.wiki[0].id, 'old_wiki');
    assert.equal(snapshot.wkwData.items[0].id, 'old_wkw');
    assert.equal(snapshot.settings.customLegacySetting, 'keep');
    assert.equal(snapshot.wkwSettings.enablePromptInjection, true);
    assert.equal(snapshot.inlineAvatars.characters.alice.name, 'Alice');
    assert.deepEqual(snapshot.sourceBackup, legacy);
    const wrapped = normalizeV1BackupSnapshot({ format: 'legacy-export', backup: legacy });
    assert.equal(wrapped.chatMemory.tiers.wiki[0].id, 'old_wiki');
    assert.equal(wrapped.sourceBackup.backup.extraLegacyField.preserve, true);
    assert.equal(normalizeV1BackupSnapshot({ records: [], schemaVersion: 1 }), null);
});

test('normalized legacy snapshots remain stable when passed through the migration service', async () => {
    const raw = { chatMetadata: { nexusMemory: { tiers: { wiki: [{ id: 'stable_wiki', name: 'Stable Gate', content: 'A gate.' }] } } } };
    const snapshot = normalizeV1BackupSnapshot(raw);
    const harness = await createMigrationHarness({ snapshot });
    const preview = harness.migration.preview({ chatId: 'stable-chat', snapshot });
    assert.equal(preview.ok, true);
    assert.equal(preview.summary.sourceEntryCount, 1);
    const result = await harness.migration.migrate({ chatId: 'stable-chat', snapshot, apply: false });
    assert.equal(result.document.records.some(record => record.id === 'stable_wiki'), true);
    assert.deepEqual(result.v1.sourceBackup, raw);
    await harness.kernel.dispose();
});
