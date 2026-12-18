import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    inspectMasterImport,
    projectImportedRecords,
    planImportedIcaAssignments,
    classifyImportedWikiCategory,
} from '../master-import.js';

const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const cssSource = await readFile(new URL('../style.css', import.meta.url), 'utf8');

function jsonEntry(name, value) {
    return { name, data: new TextEncoder().encode(JSON.stringify(value)) };
}

test('all stored NIF record types project idempotently into the V1 visible memory tiers', () => {
    const records = [];
    const types = ['entity', 'fact', 'rule', 'event', 'state'];
    for (let i = 0; i < 279; i++) {
        const type = types[i % types.length];
        const record = {
            id: 'nif-record-' + i,
            type,
            name: 'Imported ' + type + ' ' + i,
            statement: 'A durable imported statement for record ' + i + '.',
            source_key: 'source-' + i,
            scope: 'scenario',
            evidence: { source: 'fixture', index: i },
            provenance: { source: 'Scenario Importer', index: i },
            metadata: { sourceEntryId: 'entry-' + i },
        };
        if (type === 'entity') record.entityType = 'character';
        if (type === 'state') { record.subjectName = 'Imported Character'; record.attributes = { mood: 'calm', location: 'North Hall' }; }
        if (type === 'event') record.actors = ['Imported Character'];
        if (i === 1 || i === 2) record.protection = { level: 'canon' };
        records.push(record);
    }
    records[3].protection = { level: 'secret' };
    records[4].subjectName = undefined;
    records[4].subjectId = 'nif-record-0';
    records[4].stateType = 'location';
    records[4].value = 'North Hall';
    records[5].source_key = undefined;
    records[10].source_key = undefined;
    records[10].evidence = undefined;
    records[10].sourceEvidence = [{ kind: 'scenario_export', excerpt: 'Preserved NIF evidence.' }];

    const first = projectImportedRecords({ tiers: {} }, records);
    assert.equal(first.imported, 279);
    assert.equal(first.alreadyProjected, 0);
    assert.equal(first.memory.tiers.wiki.length + first.memory.tiers.pinned.length
        + first.memory.tiers.recaps.length + first.memory.tiers.states.length
        + first.memory.tiers.secrets.length, 279);
    assert.ok(first.memory.tiers.wiki.length > 0, 'entities and ordinary facts/rules appear in Dynamic Wiki');
    assert.ok(first.memory.tiers.pinned.length > 0, 'explicit canon records appear in Pinned Canon');
    assert.equal(first.memory.tiers.recaps.length, 0, 'imported scenario events never enter transcript-only Rolling Recaps');
    assert.ok(first.memory.tiers.wiki.some(item => item.category === 'Event'), 'scenario events appear in Dynamic Wiki as Event entries');
    assert.ok(first.memory.tiers.states.length > 0, 'states appear in Character States');
    assert.ok(first.memory.tiers.secrets.length > 0, 'explicitly secret records remain in Secrets');
    const visible = first.memory.tiers.wiki.find(item => item.sourceRecordId === 'nif-record-0');
    assert.equal(visible.source_key, 'source-0');
    assert.deepEqual(visible.evidence, { source: 'fixture', index: 0 });
    assert.deepEqual(visible.provenance, { source: 'Scenario Importer', index: 0 });
    assert.equal(first.memory.tiers.wiki.find(item => item.sourceRecordId === 'nif-record-5').source_key, 'entry-5');
    assert.deepEqual(first.memory.tiers.wiki.find(item => item.sourceRecordId === 'nif-record-10').evidence, [{ kind: 'scenario_export', excerpt: 'Preserved NIF evidence.' }]);
    assert.equal(first.memory.tiers.states.find(item => item.sourceRecordId === 'nif-record-4').character, 'Imported entity 0');
    assert.equal(first.memory.tiers.states.find(item => item.sourceRecordId === 'nif-record-4').location, 'North Hall');

    const second = projectImportedRecords(first.memory, records);
    assert.equal(second.imported, 0, 'chat-load healing does not duplicate already projected records');
    assert.equal(second.alreadyProjected, 279);
});

test('154 stored ICA portraits are assigned to their exact character and default/alt slot', () => {
    const assets = [];
    for (let i = 0; i < 77; i++) {
        const name = 'Character ' + i;
        assets.push({
            path: 'ica/assets/characters/character_' + i + '.webp',
            characterName: name,
            characterKey: name.toLowerCase(),
            assetType: 'character_avatar',
            data: new Uint8Array([1, 2, 3]),
        });
        assets.push({
            path: 'ica/assets/characters/intimacy_character_' + i + '.webp',
            characterName: name,
            characterKey: name.toLowerCase(),
            assetType: 'intimacy_portrait',
            data: new Uint8Array([4, 5, 6]),
        });
    }
    const plan = planImportedIcaAssignments({}, assets);
    assert.equal(plan.assignments.length, 154);
    assert.equal(plan.skipped.length, 0);
    for (let i = 0; i < 77; i++) {
        const owned = plan.assignments.filter(item => item.characterName === 'Character ' + i);
        assert.equal(owned.length, 2);
        assert.deepEqual(owned.map(item => item.slot).sort(), ['alt', 'default']);
    }
    const protectedCharacters = {
        'char-a': { name: 'Leopold Holl Sy', defaultAvatar: null, altAvatar: null },
        'char-b': { name: 'Priya Chettiar', defaultAvatar: null, altAvatar: null },
    };
    const ownershipPlan = planImportedIcaAssignments(protectedCharacters, [
        { characterName: 'Seraphine Rothwell', assetType: 'character_avatar', path: 'seraphine.webp' },
        { characterName: 'Pieter Hoogstraten', assetType: 'intimacy_portrait', path: 'intimacy_pieter.webp' },
    ]);
    assert.deepEqual(ownershipPlan.assignments.map(item => item.characterName), ['Seraphine Rothwell', 'Pieter Hoogstraten']);

    const manifestAssets = assets.map(asset => ({
        path: asset.path, characterName: asset.characterName, assetType: asset.assetType, mimeType: 'image/webp',
    }));
    const packageEntries = [
        jsonEntry('manifest.json', { format: 'scenario-importer-package', formatVersion: 2, files: [] }),
        jsonEntry('ica/manifest.json', { format: 'nexus-memory-ica-package', formatVersion: 2, assets: manifestAssets }),
        ...assets.map(asset => ({ name: asset.path, data: new Uint8Array([7, 8, 9]) })),
    ];
    const preview = inspectMasterImport(packageEntries, 'lunmere-154-portraits.zip');
    assert.equal(preview.portraits.length, 154, 'Master Import resolves every character and intimacy portrait from the ICA manifest');
    assert.equal(planImportedIcaAssignments({}, preview.portraits).assignments.length, 154);
});

test('Master Import recognizes the latest Scenario Exporter v6.1 JSON payload and normalizes its records', () => {
    const exporter = {
        exportMeta: { version: '6.1', site: 'FixtureSite', title: 'Fixture Scenario', exportedAt: '2026-12-18T00:00:00.000Z', url: 'https://fixture.invalid/scenario' },
        fullLoreAndCharacters: [
            { id: 'char-1', name: 'Seraphine Rothwell', category: 'character', content: 'Seraphine is the academy archivist.', keys: ['Seraphine'] },
            { id: 'rule-1', name: 'Academy Rule', category: 'rule', description: 'Students must follow the archive charter.' },
            { id: 'secret-1', name: 'Hidden Heir', category: 'secret', content: 'A hidden lineage is known only to the head archivist.' },
        ],
        openedModalLore: [{ id: 'event-1', title: 'The Founding', category: 'event', description: 'The academy was founded after the river treaty.' }],
        resolvedImages: [
            { url: 'https://fixture.invalid/seraphine.webp', label: '[Character] Seraphine Rothwell' },
            { url: 'https://fixture.invalid/intimacy-seraphine.webp', label: '[Intimacy] Seraphine Rothwell' },
        ],
        streamedMessages: [], domMessages: [], domChatTurns: [], domSnapshot: {},
        tabsData: {}, scenarioRoot: { tagline: 'A fixture scenario.' },
        apiPackets: [{ data: { lorePieces: [{ id: 'fact-1', name: 'North Wing', category: 'location', content: 'The North Wing contains the old archive.' }] } }],
    };
    const preview = inspectMasterImport([jsonEntry('scenario-exporter-v6.1.json', exporter)], 'scenario-exporter-v6.1.json');
    assert.equal(preview.packageKind, 'scenario-exporter');
    assert.ok(preview.detected.includes('Scenario Exporter v6.1 JSON'));
    assert.equal(preview.records.length, 5);
    assert.equal(preview.portraits.length, 2, 'v6.1 resolvedImages are imported as character-owned ICA references');
    assert.deepEqual(preview.portraits.map(asset => asset.assetType).sort(), ['character_avatar', 'intimacy_portrait']);
    assert.ok(preview.portraits.every(asset => asset.characterName === 'Seraphine Rothwell'));
    assert.ok(preview.records.some(record => record.id === 'char-1' && record.type === 'entity'));
    assert.ok(preview.records.some(record => record.id === 'rule-1' && record.type === 'rule'));
    assert.ok(preview.records.some(record => record.id === 'secret-1' && record.protection.level === 'secret'));
    assert.ok(preview.records.some(record => record.id === 'event-1' && record.type === 'event'));
    assert.ok(preview.records.some(record => record.id === 'fact-1' && record.type === 'entity' && record.entityType === 'location'));
});

test('chat hydration heals existing IndexedDB NIF records and rebinds existing ICA assets', () => {
    assert.match(indexSource, /projectImportedRecords\(getChatMemory\(\), record\?\.importedRecords \|\| \[\]\)/);
    assert.match(indexSource, /hydrateImportedIcaAssets\(record\?\.icaAssets \|\| \[\], record\?\.importedRecords \|\| \[\]\)/);
    assert.match(indexSource, /saveStoryData\(scopeKey, \{\s*memory: projection\.memory/);
    assert.match(indexSource, /uploadPersistentImage\(bytes, ext, stem, item\.characterName\)/);
    assert.match(indexSource, /assignImageToCharacterSlot\(char\.id, item\.slot, uploaded/);
});

test('Scenario Exporter import action persists normalized records and visible V1 memory to IndexedDB', () => {
    assert.match(indexSource, /async function importExporterJsonData\(data\)/);
    assert.match(indexSource, /scenarioExporterRecordsFromData\(data\)/);
    assert.match(indexSource, /importedRecords: merged\.records,[\s\S]*?icaAssets: nextAssets,[\s\S]*?memory: nextMemory/);
    assert.match(indexSource, /visibleMemoryImport = await importExporterJsonData\(data\)/);
});

test('Master Import preview portal remains centered and scrollable at 390x844', () => {
    assert.match(indexSource, /align-items:center;justify-content:center;padding:12px/);
    assert.match(indexSource, /max-height:calc\(100dvh - 24px\)/);
    assert.match(indexSource, /overflow-y:auto;min-height:0/);
    assert.match(cssSource, /#nm-master-import-preview\.nm-modal-overlay[\s\S]*?align-items:\s*center/);
    assert.match(cssSource, /#nm-master-import-preview \.nm-modal-box[\s\S]*?max-height:\s*calc\(100dvh - 24px\)/);
});


test('scenario events stay in Dynamic Wiki and legacy projected events are moved out of Rolling Recaps', () => {
    const event = {
        id: 'event-inland-doctrine',
        type: 'event',
        title: 'Event: The Inland Doctrine',
        statement: '『DATE』 25 June 1913 — The Inland Doctrine is formally announced.',
        date: '25 June 1913',
        metadata: { date: '25 June 1913' },
    };
    const initial = projectImportedRecords({ tiers: {} }, [event]);
    assert.equal(initial.memory.tiers.recaps.length, 0, 'scenario timeline events are not transcript recaps');
    assert.equal(initial.memory.tiers.wiki.length, 1);
    assert.equal(initial.memory.tiers.wiki[0].category, 'Event');
    assert.match(initial.memory.tiers.wiki[0].content, /『DATE』 25 June 1913/);
    assert.equal(initial.memory.tiers.wiki[0].date, '25 June 1913');

    const priorEntry = initial.memory.tiers.wiki[0];
    const legacyMemory = {
        tiers: {
            recaps: [
                { id: 'chat-recap-1', title: 'A real chat scene', content: 'This happened in the active transcript.' },
                { ...priorEntry },
            ],
            wiki: [], chapters: [], states: [], secrets: [], pinned: [],
        },
    };
    const healed = projectImportedRecords(legacyMemory, [event]);
    assert.equal(healed.movedEvents, 1);
    assert.equal(healed.memory.tiers.recaps.length, 1);
    assert.equal(healed.memory.tiers.recaps[0].id, 'chat-recap-1', 'transcript-derived recaps remain untouched');
    assert.equal(healed.memory.tiers.wiki.length, 1);
    assert.equal(healed.memory.tiers.wiki[0].category, 'Event');
});

test('secret titles use descriptive metadata and heal legacy raw record IDs', () => {
    const secret = {
        id: 'fact_145uuuh',
        type: 'fact',
        protection: { level: 'secret' },
        summary: 'Hidden Truth Behind the Moths and Lumen',
        statement: 'The moths carry a hidden signal understood only by Lumen.',
        keywords: ['moths', 'Lumen'],
    };
    const projected = projectImportedRecords({ tiers: {} }, [secret]);
    assert.equal(projected.memory.tiers.secrets[0].title, 'Hidden Truth Behind the Moths and Lumen');
    const titleBased = projectImportedRecords({ tiers: {} }, [{
        id: 'fact_145uuuh_2', type: 'fact', protection: { level: 'secret' },
        title: 'The Lantern Pact', statement: 'An old pact binds the archivists.',
    }]);
    assert.equal(titleBased.memory.tiers.secrets[0].title, 'The Lantern Pact');
    const sentenceBased = projectImportedRecords({ tiers: {} }, [{
        id: 'fact_145uuuh_3', type: 'fact', protection: { level: 'secret' },
        statement: 'An old oath binds the archivists. The second sentence adds context.',
    }]);
    assert.equal(sentenceBased.memory.tiers.secrets[0].title, 'An old oath binds the archivists.');
    const legacy = structuredClone(projected.memory);
    legacy.tiers.secrets[0].title = 'fact_145uuuh';
    const healed = projectImportedRecords(legacy, [secret]);
    assert.equal(healed.healedSecrets, 1);
    assert.equal(healed.memory.tiers.secrets[0].title, 'Hidden Truth Behind the Moths and Lumen');
});

test('Dynamic Wiki classification distinguishes knowledge domains instead of defaulting all facts to Entity', () => {
    assert.equal(classifyImportedWikiCategory({ type: 'entity', entityType: 'character' }), 'Entity');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', category: 'location' }), 'Location');
    assert.equal(classifyImportedWikiCategory({ type: 'event', title: 'The Inland Doctrine' }), 'Event');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', category: 'faction' }), 'Faction');
    assert.equal(classifyImportedWikiCategory({ type: 'rule', category: 'law' }), 'Rule');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', category: 'Lore' }), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Lunmere daily timetable', statement: 'Bells, meals, classes, free hours, curfew and lights-out.' }), 'Schedule & Routine');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Winter Solstice customs', statement: 'Families exchange lanterns during the annual ceremony.' }), 'Culture & Customs');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'The Rothwell family', statement: 'Seraphine is the aunt of Celeste and rival of Mara.' }), 'Relationship');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', category: 'artifact', name: 'The Glass Compass' }), 'Item & Artifact');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'The Veil', statement: 'A boundary separates the waking world from the spirit realm.' }), 'Worldbuilding');
});

test('Dynamic Wiki load projection repairs raw IDs, concise titles, and stale categories idempotently', () => {
    const records = [{
        id: 'fact_10srtp0', type: 'fact', name: 'fact_10srtp0',
        statement: "Lunmere's daily timetable: bells, meals, classes, free hours, curfew, lights-out, gates and weekends.",
        category: 'Lore',
    }];
    let hash = 2166136261;
    for (const ch of 'fact_10srtp0') { hash ^= ch.charCodeAt(0); hash = Math.imul(hash, 16777619); }
    const key = 'nif:' + (hash >>> 0).toString(16);
    const oldWiki = {
        id: 'nif_old', importedRecordKey: key, sourceRecordId: 'fact_10srtp0',
        name: 'fact_10srtp0', category: 'Entity', content: records[0].statement, manualEdited: false,
    };
    const memory = { tiers: { wiki: [oldWiki], recaps: [], chapters: [], states: [], secrets: [], pinned: [] } };
    const healed = projectImportedRecords(memory, records);
    assert.equal(healed.healedWikiTitles, 1);
    assert.equal(healed.reclassifiedWiki, 1);
    assert.equal(healed.memory.tiers.wiki[0].name, "Lunmere's daily timetable");
    assert.equal(healed.memory.tiers.wiki[0].category, 'Schedule & Routine');
    const second = projectImportedRecords(healed.memory, records);
    assert.equal(second.healedWikiTitles, 0);
    assert.equal(second.reclassifiedWiki, 0);
    assert.equal(second.changed, false);
});
