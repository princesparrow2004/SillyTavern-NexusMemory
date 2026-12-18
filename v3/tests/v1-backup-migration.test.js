import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument } from '../src/domain/memory-document.js';
import { createMemoryPackageFromV1Backup, normalizeV1BackupSnapshot } from '../src/migration/v1-backup-migration.js';
import { exportScenarioNif, importMemoryPackage, previewMemoryPackage } from '../src/application/interchange/memory-package.js';

test('does not misclassify an unrelated JSON settings object as a V1 backup', () => {
    assert.equal(normalizeV1BackupSnapshot({ settings: { theme: 'dark', arbitrary: true } }), null);
});

test('normalizes supported V1 backup envelopes without losing the original source', () => {
    const raw = { backup: { chatId: 'legacy-chat', chatMemory: { tiers: { wiki: [{ id: 'w1', name: 'The Tower', content: 'An old tower.' }] }, checkpoints: [] }, wkwData: { items: [] }, settings: { enabled: true } } };
    const normalized = normalizeV1BackupSnapshot(raw);
    assert.equal(normalized.chatId, 'legacy-chat');
    assert.deepEqual(normalized.raw, raw);
    assert.equal(normalized.chatMemory.tiers.wiki.length, 1);
});

test('migrates all supported V1 tiers and WKW while retaining checkpoints, settings, Lorebook and raw backup', () => {
    const raw = {
        chatId: 'legacy-chat',
        chatMemory: {
            tiers: {
                wiki: [{ id: 'wiki-1', name: 'The Tower', content: 'An old tower.', aliases: ['Old Spire'] }],
                states: [{ id: 'state-1', character: 'Mira', mood: 'calm', content: 'Mira is calm.' }],
                secrets: [{ id: 'secret-1', secret: 'The gate is sealed.', knownBy: ['Mira'], unknownTo: ['Rowan'] }],
                pinned: [{ id: 'pin-1', title: 'No one enters at night', content: 'The gate stays closed.', pinned: true }],
                recaps: [{ id: 'recap-1', title: 'Arrival', summary: 'The group arrives.' }],
                chapters: [{ id: 'chapter-1', title: 'First night', chapterNum: 1, content: 'The first night begins.' }],
                customTier: [{ id: 'custom-1', arbitrary: true }],
            },
            checkpoints: [
                { id: 'cp-valid', tiers: { wiki: ['wiki-1'], wkw: ['secret-1'] }, lastProcessedMsgIdx: 12 },
                { id: 'cp-invalid', tiers: { wiki: 'not-an-array' } },
            ],
        },
        wkwData: { items: [{ id: 'wkw-1', fact: 'Mira knows the gate is sealed.', knownBy: ['Mira'], unknownTo: ['Rowan'], suspectedBy: ['Ivo'], hidingFrom: ['Rowan'], falseBeliefs: [{ character: 'Rowan', belief: 'The gate is open.' }] }] },
        settings: { enabled: true, tierLimit: 123 },
        wkwSettings: { batchSize: 4 },
        inlineAvatars: { enabled: true, characters: { Mira: 'mira.png' } },
        lorebook: { entries: { '42': { content: 'Gate lore' } } },
    };
    const pkg = createMemoryPackageFromV1Backup(raw, { scope: { kind: 'chat', id: 'legacy-staging' }, now: 1000 });
    const destination = createMemoryDocument({ kind: 'chat', id: 'destination' }, { now: () => 2000 });
    const preview = previewMemoryPackage(pkg, destination);
    assert.equal(preview.sourceRecords, 7);
    const imported = importMemoryPackage(pkg, destination, { now: () => 2000 });
    assert.equal(imported.added.length, 7);
    assert.equal(imported.document.extensions.v1Migration.raw.chatMemory.tiers.customTier[0].arbitrary, true);
    assert.equal(imported.document.extensions.v1Migration.checkpoints.length, 1);
    assert.equal(imported.document.extensions.v1Migration.invalidCheckpoints.length, 1);
    assert.equal(imported.document.extensions.v1Migration.settings.tierLimit, 123);
    assert.equal(imported.document.extensions.v1Migration.wkwSettings.batchSize, 4);
    assert.equal(imported.document.extensions.v1Migration.inlineAvatars.characters.Mira, 'mira.png');
    assert.equal(imported.document.extensions.v1Migration.lorebook.entries['42'].content, 'Gate lore');
    const wkw = imported.document.records.find(record => record.id === 'wkw-1');
    assert.equal(wkw.type, 'knowledge_claim');
    assert.deepEqual(wkw.extensions.wkw.knownBy, ['Mira']);
    assert.deepEqual(wkw.extensions.wkw.hidingFrom, ['Rowan']);
    const exported = exportScenarioNif(imported.document, { now: 3000 });
    assert.deepEqual(exported.checkpoints, pkg.payload.v1Migration.checkpoints);
    assert.deepEqual(exported.settings, raw.settings);
    assert.deepEqual(exported.lorebook, raw.lorebook);
    assert.deepEqual(exported.v1, raw);
    assert.equal(exported.integrity.checksum, exported.checksum);
});
