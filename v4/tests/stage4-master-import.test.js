import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMasterImport, mergeImportedRecords, pruneIcaSecondaryCharacterEntries } from '../master-import.js';

const encoder = new TextEncoder();
const json = (name, value) => ({ name, data: encoder.encode(JSON.stringify(value)) });
const bytes = (name, value = [1,2,3]) => ({ name, data: new Uint8Array(value) });

test('Scenario Importer two-manifest ZIP preserves all five NIF record types and source metadata', () => {
    const records = ['fact','entity','event','rule','state'].map((type, i) => ({
        id: 'r'+i, type, source_key: 'source-'+i, aliases: ['alias-'+i],
        scope: { kind: 'scenario', id: 'scenario-a' }, sourceEvidence: [{ kind: 'scenario_export', excerpt: 'evidence '+i }]
    }));
    const preview = inspectMasterImport([
        json('manifest.json', { format: 'scenario-importer-package', files: { nexusMemoryNif: 'scenario/story.nif.json' } }),
        json('ica/manifest.json', { format: 'nexus-memory-ica-package', formatVersion: 2, assets: [
            { path: 'ica/assets/characters/intimacy_seraphine_rothwell.webp', characterName: 'Seraphine Rothwell', assetType: 'intimacy' },
            { path: 'ica/assets/characters/intimacy_pieter_hoogstraten.webp', characterName: 'Pieter Hoogstraten', assetType: 'intimacy' }
        ] }),
        json('scenario/story.nif.json', { format: 'nexus-interchange', formatVersion: 1, source: { scenarioName: 'Fixture' }, document: { records, metadata: { sourceSite: 'FixtureSite' }, extensions: { scenarioImporter: { packageVersion: 2 } } }, lorebook: { entries: { '0': { content: 'World lore' } } } }),
        bytes('ica/assets/characters/intimacy_seraphine_rothwell.webp'),
        bytes('ica/assets/characters/intimacy_pieter_hoogstraten.webp')
    ], 'scenario.zip');
    assert.equal(preview.counts.records, 5);
    assert.equal(preview.nifPackage.metadata.sourceSite, 'FixtureSite');
    assert.equal(preview.nifPackage.lorebook.entries['0'].content, 'World lore');
    for (const type of ['fact','entity','event','rule','state']) assert.equal(preview.counts.byType[type], 1);
    assert.equal(preview.records[0].source_key, 'source-0');
    assert.deepEqual(preview.records[1].aliases, ['alias-1']);
    assert.deepEqual(preview.records[2].scope, { kind: 'scenario', id: 'scenario-a' });
    assert.equal(preview.records[3].sourceEvidence[0].excerpt, 'evidence 3');
    assert.equal(preview.portraits.find(x => x.characterName === 'Seraphine Rothwell').path, 'ica/assets/characters/intimacy_seraphine_rothwell.webp');
    assert.equal(preview.portraits.find(x => x.characterName === 'Pieter Hoogstraten').path, 'ica/assets/characters/intimacy_pieter_hoogstraten.webp');
    assert.ok(preview.portraits.every(x => x.data instanceof Uint8Array), 'portrait payloads remain binary byte arrays');
});

test('intimacy portraits never fall through to unrelated character matches', () => {
    const preview = inspectMasterImport([
        json('ica/manifest.json', { assets: [
            { path: 'ica/assets/characters/intimacy_seraphine_rothwell.webp', characterName: 'Seraphine Rothwell' },
            { path: 'ica/assets/characters/intimacy_pieter_hoogstraten.webp', characterName: 'Pieter Hoogstraten' }
        ] }),
        json('scenario.nif.json', { format: 'nexus-interchange', document: { records: [
            { id: 's', type: 'entity', entityType: 'character', name: 'Seraphine Rothwell' },
            { id: 'p', type: 'entity', entityType: 'character', name: 'Pieter Hoogstraten' },
            { id: 'l', type: 'entity', entityType: 'character', name: 'Leopold Holl Sy' },
            { id: 'r', type: 'entity', entityType: 'character', name: 'Priya Chettiar' }
        ] } }),
        bytes('ica/assets/characters/intimacy_seraphine_rothwell.webp'),
        bytes('ica/assets/characters/intimacy_pieter_hoogstraten.webp')
    ]);
    assert.deepEqual(preview.portraits.map(x => x.characterName).sort(), ['Pieter Hoogstraten','Seraphine Rothwell']);
    assert.equal(preview.portraits.some(x => ['Leopold Holl Sy','Priya Chettiar'].includes(x.characterName)), false);
});

test('V1 backup and standalone ICA packs are detected and previewed', () => {
    const backup = inspectMasterImport([json('backup.json', { settings: { enabled: true }, chatMemory: { tiers: { wiki: [] }, lastProcessedMsgIdx: 999 } })]);
    assert.equal(backup.packageKind, 'v1-backup');
    assert.equal(backup.counts.hasMemoryBackup, true);
    const ica = inspectMasterImport([bytes('ica/assets/characters/mira.webp')]);
    assert.equal(ica.packageKind, 'ica');
    assert.equal(ica.counts.portraits, 1);
});

test('duplicate canonical IDs are skipped without mutating destination records', () => {
    const existing = [{ id: 'a', type: 'entity', name: 'House Sisodia' }];
    const merged = mergeImportedRecords(existing, [{ id: 'a', type: 'entity', name: 'House Sisodia (different)' }, { id: 'b', type: 'fact' }]);
    assert.equal(merged.imported, 1);
    assert.equal(merged.duplicates, 1);
    assert.equal(existing[0].name, 'House Sisodia');
    assert.equal(merged.records.length, 2);
});


test('legacy ICA secondary character entries move to the owning character alt slot and are pruned', () => {
    const portrait = { url: 'data:image/webp;base64,secondary', filename: 'secondary.webp' };
    const characters = {
        primary: { id: 'primary', name: 'Seraphine Rothwell', aliases: 'Sera', altAvatar: null },
        legacy: { id: 'legacy', name: 'Intimacy Seraphine Rothwell', defaultAvatar: portrait, manualDefault: true }
    };
    assert.equal(pruneIcaSecondaryCharacterEntries(characters), 1);
    assert.equal(characters.primary.altAvatar, portrait);
    assert.equal(characters.primary.manualAlt, true);
    assert.equal(characters.legacy, undefined);
    assert.equal(pruneIcaSecondaryCharacterEntries(characters), 0);
});

test('legacy ICA secondary entry is retained when its owning character is absent', () => {
    const characters = {
        legacy: { id: 'legacy', name: 'Intimacy Unknown Character', defaultAvatar: { url: 'data:image/webp;base64,x' } }
    };
    assert.equal(pruneIcaSecondaryCharacterEntries(characters), 0);
    assert.ok(characters.legacy);
});
