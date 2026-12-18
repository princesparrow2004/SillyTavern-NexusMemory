import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    inspectMasterImport,
    projectImportedRecords,
    planImportedIcaAssignments,
    pruneIcaSecondaryCharacterEntries,
    classifyImportedWikiCategory,
} from '../master-import.js';

const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const masterSource = await readFile(new URL('../master-import.js', import.meta.url), 'utf8');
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
    assert.equal(first.imported, 279, 'every source record is projected, even when multiple state records consolidate into one character entry');
    assert.equal(first.alreadyProjected, 0);
    assert.equal(first.memory.tiers.wiki.length + first.memory.tiers.pinned.length
        + first.memory.tiers.recaps.length + first.memory.tiers.states.length
        + first.memory.tiers.secrets.length, 226);
    assert.ok(first.memory.tiers.wiki.length > 0, 'entities and ordinary facts/rules appear in Dynamic Wiki');
    assert.ok(first.memory.tiers.pinned.length > 0, 'explicit canon records appear in Pinned Canon');
    assert.equal(first.memory.tiers.recaps.length, 0, 'imported scenario events never enter transcript-only Rolling Recaps');
    assert.ok(first.memory.tiers.wiki.some(item => item.category === 'Event'), 'scenario events appear in Dynamic Wiki as Event entries');
    assert.equal(first.memory.tiers.states.length, 2, 'fragmented state records consolidate into one entry per character');
    assert.equal(first.memory.tiers.states.reduce((sum, item) => sum + (item.sourceRecordKeys || []).length, 0), 55, 'all source state records remain linked to their consolidated character entry');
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
    assert.match(indexSource, /const semantic = await classifyImportedRecordsSemantically\(\[\.\.\.storedImportedRecords, \.\.\.legacyWikiForClassification\], \{/);
    assert.match(indexSource, /projectImportedRecords\(memoryBeforeClassification, importedRecords\)/);
    assert.match(indexSource, /legacyWikiForClassification = \(Array\.isArray\(memoryBeforeClassification\?\.tiers\?\.wiki\)/);
    assert.match(indexSource, /fullContent: item\.content/);
    assert.match(indexSource, /\['attributes', 'stateType'/);
    assert.match(indexSource, /No descriptive content or semantic fields were supplied/);
    assert.match(indexSource, /never by isolated words, title wording, incidental mentions, source type, source category, aliases, or keyword lists/);
    assert.match(indexSource, /hydrateImportedIcaAssets\(record\?\.icaAssets \|\| \[\], importedRecords, scopeKey\)/);
    assert.match(indexSource, /saveStoryData\(scopeKey, \{\s*memory: projection\.memory/);
    assert.match(indexSource, /uploadPersistentImage\(bytes, ext, stem, item\.characterName\)/);
    assert.match(indexSource, /assignImageToCharacterSlot\(char\.id, item\.slot, uploaded/);
    assert.match(indexSource, /const validSegments = Array\.isArray\(w\.segments\)/);
    assert.match(indexSource, /w\.segments\.map\(part => part\.content\)\.join\(''\) === fullContent/);
    assert.match(indexSource, /const parts = validSegments \? w\.segments : \[w\]/);
    assert.ok(indexSource.includes('const SEMANTIC_CLASSIFICATION_VERSION = 4;'));
    assert.ok(indexSource.includes('if (Number(record.semanticClassificationVersion || 0) >= SEMANTIC_CLASSIFICATION_VERSION) continue;'));
    assert.ok(indexSource.includes('if (classified.semanticClassificationVersion === SEMANTIC_CLASSIFICATION_VERSION)'));
    assert.ok(indexSource.includes('semanticClassificationAttemptVersion = SEMANTIC_CLASSIFICATION_VERSION'));
    assert.ok(indexSource.includes('Number(entry.semanticClassificationVersion || 0) < SEMANTIC_CLASSIFICATION_VERSION'));
});

test('Reset clears chat-scoped imported records and ICA assets so hydration cannot restore them', () => {
    assert.match(indexSource, /async function resetChatMemory\(\)[\s\S]*?saveStoryData\(scopeKey, \{[\s\S]*?importedRecords: \[\],[\s\S]*?icaAssets: \[\],[\s\S]*?importedProjection: null,[\s\S]*?masterImport: null/);
    assert.match(indexSource, /clearImportedIcaForStory\(scopeKey, storyRecord\.icaAssets \|\| \[\]\)/);
    assert.match(indexSource, /if \(hydrationEpoch !== runtime\.chatEpoch\) return \{ scopeKey, cancelled: true/);
    assert.match(indexSource, /sourceStoryKey \? \{ sourceStoryKey \} : \{\}/);
    assert.match(indexSource, /function clearImportedIcaForStory\(scopeKey, legacyAssets = \[\]\)/);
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
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Lunmere daily timetable', statement: 'Bells, meals, classes, free hours, curfew and lights-out.' }), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Winter Solstice customs', statement: 'Families exchange lanterns during the annual ceremony.' }), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'The Rothwell family', statement: 'Seraphine is the aunt of Celeste and rival of Mara.' }), 'Worldbuilding');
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
    assert.equal(healed.memory.tiers.wiki[0].category, 'Worldbuilding');
    const second = projectImportedRecords(healed.memory, records);
    assert.equal(second.healedWikiTitles, 0);
    assert.equal(second.reclassifiedWiki, 0);
    assert.equal(second.changed, false);
});


test('primary structure wins over body keywords for characters, places, factions, events, history and scenario openings', () => {
    assert.equal(classifyImportedWikiCategory({ type: 'entity', name: 'Ottilie Marchbank', entityType: 'character', statement: '『PROFILE』\nName: Ottilie\n『RELATIONSHIPS』\nFriends with Seraphine.' }), 'Entity');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', name: 'Crescent Hall', entityType: 'building', statement: 'A hall with a daily timetable and relationships between its staff.' }), 'Location');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', name: 'The Lighthouse Church', entityType: 'building', statement: 'Opening hours and customs of the church.' }), 'Location');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', name: 'House Rothwell', entityType: 'house', statement: '『FAMILY』\nSeraphine is the aunt of Celeste.' }), 'Faction');
    assert.equal(classifyImportedWikiCategory({ type: 'entity', name: 'Lantern Faith', entityType: 'religion', statement: 'The faith has many traditions and family relationships.' }), 'Faction');
    assert.equal(classifyImportedWikiCategory({ type: 'event', name: 'What happened on Lunmere and in the war in May 1913', statement: 'Daily schedule and curfew changes.' }), 'Event');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Alternate history from the 1840 Starfall to 1912', statement: '『THE STARFALL』\nThe era changed the world.' }), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: 'Lunmere Magic Academy ⚠️ 18+', statement: 'A scenario opening.' }), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ type: 'fact', name: '📅 Mon, 2 Sep 1912... 🎯 Choose your start', statement: 'Choose your start.' }), null);
});

test('character card sections are sliced into Entity, Relationship and Secrets without whole-card duplication', () => {
    const card = {
        id: 'ott-1', type: 'entity', name: 'Ottilie Marchbank', entityType: 'character',
        statement: '『PROFILE』\nName: Ottilie Marchbank\nAge: 22\nAppearance: Tall, dark hair.\nPersonality: Reserved.\nHistory: Raised in Lunmere.\nSkills: Archery.\nAffinity: Wind.\nFocus: Precision.\nHall: Crescent Hall.\n『RELATIONSHIPS』\nSeraphine is her closest friend.\n『SECRETS』\nShe secretly holds the old key.',
    };
    const result = projectImportedRecords({ tiers: {} }, [card]);
    assert.equal(result.memory.tiers.wiki.length, 2);
    const entity = result.memory.tiers.wiki.find(x => x.category === 'Entity');
    const relationship = result.memory.tiers.wiki.find(x => x.category === 'Relationship');
    assert.match(entity.content, /Appearance: Tall/);
    assert.doesNotMatch(entity.content, /RELATIONSHIPS|SECRETS|old key|closest friend/);
    assert.equal(relationship.name, 'Ottilie Marchbank — Relationships');
    assert.equal(relationship.content, 'Seraphine is her closest friend.');
    assert.doesNotMatch(relationship.content, /Appearance|History|Crescent Hall/);
    assert.equal(result.memory.tiers.secrets.length, 1);
    assert.equal(result.memory.tiers.secrets[0].secret, 'She secretly holds the old key.');
    assert.doesNotMatch(result.memory.tiers.secrets[0].secret, /Appearance|closest friend/);
    assert.equal(result.memory.tiers.wiki.length + result.memory.tiers.secrets.length, 3);
});

test('legacy whole-card projections are split and repaired on load without repeating derived slices', () => {
    const card = { id: 'ser-1', type: 'entity', name: 'Seraphine Rothwell', entityType: 'character',
        statement: '『PROFILE』\nName: Seraphine Rothwell\nAppearance: Silver hair.\n『CONNECTIONS』\nMentors Kaito.\n『SECRETS』\nShe knows the hidden oath.' };
    const baseKey = 'nif:' + (() => { let h=2166136261; for(const ch of card.id){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);} return (h>>>0).toString(16); })();
    const legacy = { tiers: { wiki: [{ id:'legacy-ser', importedRecordKey:baseKey, sourceRecordId:'ser-1',
        name:'Seraphine Rothwell', category:'Relationship', content:card.statement, manualEdited:false }],
        states:[],secrets:[],recaps:[],chapters:[],pinned:[] } };
    const first = projectImportedRecords(legacy,[card]);
    assert.equal(first.memory.tiers.wiki.filter(x=>x.category==='Relationship').length,1);
    assert.equal(first.memory.tiers.wiki.find(x=>x.category==='Entity').content.includes('CONNECTIONS'),false);
    assert.equal(first.memory.tiers.secrets.length,1);
    const second = projectImportedRecords(first.memory,[card]);
    assert.equal(second.splitRelationships,0);
    assert.equal(second.splitSecrets,0);
    assert.equal(second.changed,false, JSON.stringify({ movedEvents: second.movedEvents, healedSecrets: second.healedSecrets, healedWikiTitles: second.healedWikiTitles, reclassifiedWiki: second.reclassifiedWiki, splitRelationships: second.splitRelationships, splitSecrets: second.splitSecrets, consolidatedStates: second.consolidatedStates, removedStateBio: second.removedStateBio, dedupedSecrets: second.dedupedSecrets }));
});

test('Character States consolidates fragments per character and removes static biography cards', () => {
    const records = [
        { id:'julian-bio',type:'entity',name:'Julian Cross',entityType:'character',statement:'『PROFILE』\nName: Julian Cross\nAppearance: Dark coat.\nHistory: Born in the north.' },
        { id:'julian-rank',type:'state',subjectName:'Julian Cross',stateType:'rank',value:'Senior Prefect',statement:'Rank: Senior Prefect' },
        { id:'julian-money',type:'state',subjectName:'Julian Cross',statement:'Money: 40 crowns' },
        { id:'julian-place',type:'state',subjectName:'Julian Cross',stateType:'location',value:'Crescent Hall',statement:'Current Location: Crescent Hall' },
        { id:'julian-condition',type:'state',subjectName:'Julian Cross',stateType:'physicalCondition',value:'Exhausted',statement:'Physical Condition: Exhausted' },
    ];
    const result = projectImportedRecords({ tiers:{} },records);
    assert.equal(result.memory.tiers.states.length,1);
    const state=result.memory.tiers.states[0];
    assert.equal(state.character,'Julian Cross');
    assert.equal(state.rank,'Senior Prefect');
    assert.equal(state.money,'40 crowns');
    assert.equal(state.location,'Crescent Hall');
    assert.equal(state.physicalCondition,'Exhausted');
    assert.equal(result.memory.tiers.wiki.filter(x=>x.category==='Entity').length,1);
    assert.equal(result.memory.tiers.states.some(x=>/Appearance|History/.test(x.content)),false);
    assert.equal(result.memory.tiers.states[0].sourceRecordKeys.length,4);
    const second = projectImportedRecords(result.memory, records);
    assert.equal(second.memory.tiers.states.length, 1);
    assert.equal(second.changed, false, 'a fully consolidated state entry is stable across subsequent chat loads');
});

test('legacy Character States rows consolidate to one mutable state entry per character', () => {
    const legacy={tiers:{wiki:[],recaps:[],chapters:[],secrets:[],pinned:[],states:[
        {id:'s1',character:'Kaito Ogasawara',rank:'Third Year',content:'Rank: Third Year'},
        {id:'s2',character:'Kaito Ogasawara',money:'40 crowns',content:'Money: 40 crowns'},
        {id:'s3',character:'Kaito Ogasawara',location:'Crescent Hall',content:'Current Location: Crescent Hall'}
    ]}};
    const result=projectImportedRecords(legacy,[]);
    assert.equal(result.memory.tiers.states.length,1);
    assert.equal(result.memory.tiers.states[0].rank,'Third Year');
    assert.equal(result.memory.tiers.states[0].money,'40 crowns');
    assert.equal(result.memory.tiers.states[0].location,'Crescent Hall');
});

test('legacy static biography stored in Character States is moved to Entity rather than discarded', () => {
    const legacy={tiers:{wiki:[],recaps:[],chapters:[],secrets:[],pinned:[],states:[
        {id:'julian-old-bio',character:'Julian Cross',name:'Julian Cross',content:'『PROFILE』\nName: Julian Cross\nAppearance: Dark coat.\n『RELATIONSHIPS』\nFriends with Kaito.\n『SECRETS』\nKnows the hidden oath.'}
    ]}};
    const result=projectImportedRecords(legacy,[]);
    assert.equal(result.memory.tiers.states.length,0);
    assert.equal(result.memory.tiers.wiki.length,2);
    assert.equal(result.memory.tiers.wiki.find(x=>x.category==='Entity').content.includes('Appearance: Dark coat.'),true);
    assert.equal(result.memory.tiers.wiki.find(x=>x.category==='Relationship').content,'Friends with Kaito.');
    assert.equal(result.memory.tiers.secrets.length,1);
    assert.equal(result.memory.tiers.secrets[0].secret,'Knows the hidden oath.');
});


test('semantic metadata controls categories; titles, body words and keyword metadata never do', () => {
    const base = {
        type: 'fact',
        name: 'A title mentioning magic, history, family and rules',
        statement: 'A complete memory about an ordinary seasonal festival. It mentions a historical building, a magical family rule and a daily schedule only in passing.',
        keywords: ['magic', 'history', 'relationship', 'rule', 'schedule'],
        aliases: ['Ancient History of the Magic Family'],
    };
    assert.equal(classifyImportedWikiCategory(base), 'Worldbuilding');
    assert.equal(classifyImportedWikiCategory({ ...base, semanticCategory: 'Culture & Customs' }), 'Culture & Customs');
    assert.equal(classifyImportedWikiCategory({ ...base, semanticCategory: 'Location', category: 'History' }), 'Location');
    assert.equal(classifyImportedWikiCategory({ ...base, category: 'Rule', keywords: ['location', 'magic'] }), 'Rule');
});

test('semantic segments are projected only when they preserve the complete source text verbatim', () => {
    const source = 'The city holds an annual festival.\nThe northern bridge was rebuilt after the flood.';
    const record = {
        id: 'semantic-split-1', type: 'fact', name: 'Two unrelated facts copied into a long title',
        statement: source, semanticCategory: 'Worldbuilding', semanticTitle: 'City festival and bridge',
        semanticClassificationVersion: 1,
        semanticSegments: [
            { title: 'Annual festival', category: 'Culture & Customs', content: 'The city holds an annual festival.\n' },
            { title: 'Northern bridge', category: 'Location', content: 'The northern bridge was rebuilt after the flood.' },
        ],
    };
    const result = projectImportedRecords({ tiers: {} }, [record]);
    assert.equal(result.memory.tiers.wiki.length, 2);
    assert.deepEqual(result.memory.tiers.wiki.map(entry => entry.content).join(''), source);
    assert.deepEqual(result.memory.tiers.wiki.map(entry => entry.category), ['Culture & Customs', 'Location']);
    assert.ok(result.memory.tiers.wiki.every(entry => entry.name.length <= 56));
    const invalid = projectImportedRecords({ tiers: {} }, [{
        ...record, id: 'semantic-split-invalid',
        semanticSegments: [{ title: 'Only first part', category: 'Location', content: 'The city holds an annual festival.' }],
    }]);
    assert.equal(invalid.memory.tiers.wiki.length, 1);
    assert.equal(invalid.memory.tiers.wiki[0].content, source);
});

test('existing derived Wiki slices receive updated semantic categories without duplication', () => {
    const source = 'The city holds an annual festival.\nThe northern bridge was rebuilt after the flood.';
    const record = {
        id: 'reclassify-derived-1', type: 'fact', name: 'Festival and bridge',
        statement: source, semanticCategory: 'Worldbuilding', semanticTitle: 'Festival and bridge',
        semanticClassificationVersion: 2,
        semanticSegments: [
            { title: 'Annual festival', category: 'Culture & Customs', content: 'The city holds an annual festival.\n' },
            { title: 'Northern bridge', category: 'Location', content: 'The northern bridge was rebuilt after the flood.' },
        ],
    };
    const first = projectImportedRecords({ tiers: {} }, [record]);
    assert.equal(first.memory.tiers.wiki.length, 2);
    first.memory.tiers.wiki[0].category = 'Worldbuilding';
    first.memory.tiers.wiki[1].category = 'Worldbuilding';
    const second = projectImportedRecords(first.memory, [record]);
    assert.equal(second.memory.tiers.wiki.length, 2);
    assert.deepEqual(second.memory.tiers.wiki.map(entry => entry.category), ['Culture & Customs', 'Location']);
    assert.deepEqual(second.memory.tiers.wiki.map(entry => entry.content).join(''), source);
});

test('legacy Wiki entries receive concise semantic titles and only split on a complete exact partition', () => {
    const source = 'The city hosts a lantern festival each winter.\nThe old bridge connects the northern and southern districts.';
    const memory = { tiers: { wiki: [{
        id: 'legacy-mixed', name: source,
        content: source, category: 'Entity', manualEdited: false,
        semanticCategory: 'Worldbuilding', semanticTitle: 'Festival and old bridge',
        semanticClassificationVersion: 1,
        semanticSegments: [
            { title: 'Winter lantern festival', category: 'Culture & Customs', content: 'The city hosts a lantern festival each winter.\n' },
            { title: 'Old northern bridge', category: 'Location', content: 'The old bridge connects the northern and southern districts.' },
        ],
    }] } };
    const result = projectImportedRecords(memory, []);
    assert.equal(result.memory.tiers.wiki.length, 2);
    assert.deepEqual(result.memory.tiers.wiki.map(entry => entry.content).join(''), source);
    assert.deepEqual(result.memory.tiers.wiki.map(entry => entry.category), ['Culture & Customs', 'Location']);
    assert.ok(result.memory.tiers.wiki.every(entry => entry.name.length <= 56));
    assert.equal(result.splitSemanticEntries, 2);
});

test('manual Wiki entries are not semantically reclassified or split', () => {
    const memory = { tiers: { wiki: [{
        id: 'manual-entry', name: 'My manually curated entry',
        content: 'One entry with several subjects mentioned.', category: 'History',
        manualEdited: true,
        semanticCategory: 'Location',
        semanticSegments: [
            { title: 'First', category: 'Location', content: 'One entry ' },
            { title: 'Second', category: 'History', content: 'with several subjects mentioned.' },
        ],
    }] } };
    const result = projectImportedRecords(memory, []);
    assert.equal(result.memory.tiers.wiki.length, 1);
    assert.equal(result.memory.tiers.wiki[0].category, 'History');
    assert.equal(result.memory.tiers.wiki[0].name, 'My manually curated entry');
});

test('content copied into an imported title is replaced by a concise neutral title', () => {
    const record = {
        id: 'long-title-1', type: 'fact',
        name: 'The entire first sentence is copied into the name field and continues until it is almost the same length as the full memory entry.',
        statement: 'The entire first sentence is copied into the name field and continues until it is almost the same length as the full memory entry. Additional details follow here.',
    };
    const result = projectImportedRecords({ tiers: {} }, [record]);
    assert.ok(result.memory.tiers.wiki[0].name.length <= 56);
    assert.notEqual(result.memory.tiers.wiki[0].name, record.statement);
    assert.equal(result.memory.tiers.wiki[0].content, record.statement);
});

test('primary-subject classification separates Worldbuilding, Magic & Tech, History and physical Locations', () => {
    const classify = (name, statement, extra = {}) => classifyImportedWikiCategory({ type: 'fact', name, statement, ...extra });
    assert.equal(classify("Lunmere's climate through the year", 'The seasons shape the region; Crescent Hall is mentioned as a landmark.'), 'Worldbuilding');
    assert.equal(classify('The Lunmere Hierarchy', 'The social order defines civic responsibilities and authority.'), 'Worldbuilding');
    assert.equal(classify('State of the war against the Moths in 1912', 'The conflict remains active across the northern territories.'), 'Worldbuilding');
    assert.equal(classify('The natural course of the world', 'The world follows a stable cycle of seasons and natural change.'), 'Worldbuilding');
    assert.equal(classify('Magic rules in 1912', 'The rules govern spell use and magical practice.'), 'Worldbuilding');
    assert.equal(classify('Magic licensing ranks', 'Licensing ranks determine who may practice the arcane arts.'), 'Worldbuilding');
    assert.equal(classify('Creature biology and treatment', 'Species physiology and healing protocols.'), 'Worldbuilding');
    assert.equal(classify('The academy communication technology', 'A technical system used across the setting.'), 'Worldbuilding');
    assert.equal(classify('The Starfall', 'A past catastrophe reshaped the old kingdoms.'), 'Worldbuilding');
    assert.equal(classify('The Crescent Hall', 'A physical building in the capital.', { entityType: 'building' }), 'Location');
    assert.equal(classify('Rules of Crescent Hall', 'Rules govern access to the hall.'), 'Worldbuilding');
    assert.equal(classify('The war in 1912', 'A current state of conflict; not a historical account.'), 'Worldbuilding');
});

test('duplicate imported character biographies merge in Entity during import and repeated load projection', () => {
    const records = [
        { id: 'julian-bio-a', type: 'entity', name: 'Julian Cross', entityType: 'character',
            statement: '『PROFILE』\nName: Julian Cross\nAppearance: Dark coat and silver eyes.' },
        { id: 'julian-bio-b', type: 'entity', name: 'Julian Cross', entityType: 'character',
            statement: '『PROFILE』\nName: Julian Cross\nPersonality: Reserved and observant.' },
    ];
    const first = projectImportedRecords({ tiers: {} }, records);
    const entities = first.memory.tiers.wiki.filter(entry => entry.category === 'Entity');
    assert.equal(entities.length, 1);
    assert.match(entities[0].content, /Appearance: Dark coat/);
    assert.match(entities[0].content, /Personality: Reserved/);
    assert.equal(entities[0].sourceRecordKeys.length, 2);
    assert.equal(first.dedupedEntityBiographies, 1);
    const second = projectImportedRecords(first.memory, records);
    assert.equal(second.memory.tiers.wiki.filter(entry => entry.category === 'Entity').length, 1);
    assert.equal(second.dedupedEntityBiographies, 0);
    assert.equal(second.changed, false);
});

test('OOC card metadata and interactive greeting templates are excluded on import and load hydration', () => {
    const records = [
        { id: 'readme-ooc', type: 'entity', name: 'Character Card README', entityType: 'character',
            statement: 'OOC usage tips: recommended model settings and instructions for using this card. This is not story lore.' },
        { id: 'blank-sheet', type: 'entity', name: 'Blank Character Sheet Template', entityType: 'character',
            statement: 'Name: [Character Name]\nAge: [Age]\nAppearance: [Describe appearance]\nPersonality: [Describe personality]' },
        { id: 'greeting-menu', type: 'entity', name: 'Choose your start', entityType: 'character',
            statement: 'Choose your start: select one of the following opening prompts.' },
        { id: 'julian-real', type: 'entity', name: 'Julian Cross', entityType: 'character',
            statement: '『PROFILE』\nName: Julian Cross\nAppearance: Dark coat.' },
    ];
    const imported = projectImportedRecords({ tiers: {} }, records);
    assert.deepEqual(imported.memory.tiers.wiki.map(entry => entry.name), ['Julian Cross']);
    assert.equal(imported.skipped, 3);

    const legacy = structuredClone(imported.memory);
    legacy.tiers.wiki.push(
        { id: 'legacy-readme', importedRecordKey: 'legacy-readme', name: 'README', category: 'Entity',
            content: 'OOC: Recommended model and usage tips for this character card.', manualEdited: false },
        { id: 'legacy-greeting', importedRecordKey: 'legacy-greeting', name: 'Scenario greeting',
            category: 'Entity', content: 'Choose your start: select an opening prompt.', manualEdited: false },
    );
    const healed = projectImportedRecords(legacy, []);
    assert.equal(healed.removedNonLore, 2);
    assert.deepEqual(healed.memory.tiers.wiki.map(entry => entry.name), ['Julian Cross']);
    assert.equal(healed.changed, true);
});

test('Dynamic Wiki filter exposes Magic & Tech and removes Scenario & Opening', () => {
    assert.match(indexSource, /'Magic & Tech'/);
    assert.doesNotMatch(indexSource, /Scenario & Opening/);
});


test('secret slices infer Known By from the owning character and explicit knowledge statements', () => {
    const records = [{
        id: 'julian-profile', type: 'entity', name: 'Julian Cross', entityType: 'character',
        statement: '『PROFILE』\nName: Julian Cross\n『SECRETS』\nJulian is secretly the heir. Known by: Celeste Rothwell and Mira Voss.',
    }];
    const first = projectImportedRecords({ tiers: {} }, records);
    const secret = first.memory.tiers.secrets[0];
    assert.equal(secret.ownerCharacter, 'Julian Cross');
    assert.deepEqual(secret.knownBy, ['Julian Cross', 'Celeste Rothwell', 'Mira Voss']);
    const second = projectImportedRecords(first.memory, records);
    assert.equal(second.memory.tiers.secrets.length, 1);
    assert.equal(second.healedSecretKnowledge, 0);
    assert.equal(second.changed, false);
});

test('load-time repair backfills Known By on existing legacy secret entries', () => {
    const memory = { tiers: {
        wiki: [], pinned: [], recaps: [], chapters: [], states: [],
        secrets: [{ id: 'legacy-secret', importedRecordKey: 'legacy-profile:secrets', name: 'Julian Cross',
            title: 'Hidden identity', secret: 'Known by: Celeste Rothwell and Mira Voss.', knownBy: [] }],
    } };
    const first = projectImportedRecords(memory, []);
    assert.deepEqual(first.memory.tiers.secrets[0].knownBy, ['Julian Cross', 'Celeste Rothwell', 'Mira Voss']);
    assert.equal(first.healedSecretKnowledge > 0, true);
    const second = projectImportedRecords(first.memory, []);
    assert.equal(second.changed, false);
});

test('Dynamic Wiki deduplicates normalized titles, shared source records and near-identical content across categories', () => {
    const common = 'The old observatory stands above the eastern cliffs and contains the royal archive, a sealed map room, and the original records of the northern expedition.';
    const records = [
        { id: 'wiki-a', type: 'fact', name: 'Moon Temple', category: 'Location', statement: common, aliases: ['Old Observatory'], keywords: ['archive'], source_key: 'shared-wiki-source' },
        { id: 'wiki-b', type: 'fact', name: 'moon-temple', category: 'Worldbuilding', statement: common, aliases: ['Moon Shrine'] },
        { id: 'wiki-c', type: 'fact', name: 'Observatory Archive', category: 'History', statement: common, source_key: 'shared-wiki-source', keywords: ['expedition'] },
        { id: 'wiki-d', type: 'fact', name: 'Eastern Observatory', category: 'Location', statement: common.replace('royal archive', 'royal repository') },
    ];
    const result = projectImportedRecords({ tiers: {} }, records);
    assert.equal(result.memory.tiers.wiki.length, 1);
    const [entry] = result.memory.tiers.wiki;
    assert.equal(result.dedupedDynamicWikiEntries, 3);
    assert.ok(entry.aliases.includes('Old Observatory'));
    assert.ok(entry.aliases.includes('Moon Shrine'));
    assert.ok(entry.keywords.includes('archive'));
    assert.ok(entry.keywords.includes('expedition'));
    assert.equal(entry.sourceRecordKeys.length >= 3, true);
    assert.match(entry.content, /original records of the northern expedition/);
});


test('ICA manifest owner and filename prefixes resolve intimacy portraits to the canonical character', () => {
    const nif = { format: 'nexus-interchange', document: { records: [
        { id: 'seraphine', type: 'entity', name: 'Seraphine Rothwell', entityType: 'character',
            statement: 'Seraphine Rothwell is a character in this story.' },
    ] } };
    const preview = inspectMasterImport([
        jsonEntry('package.json', nif),
        jsonEntry('ica/manifest.json', { assets: [{
            path: 'ica/assets/characters/intimacy_character_seraphine_rothwell.webp',
            characterName: 'Intimacy Seraphine Rothwell',
            assetType: 'intimacy_portrait',
        }] }),
        { name: 'ica/assets/characters/intimacy_character_seraphine_rothwell.webp', data: new Uint8Array([1, 2, 3]) },
    ]);
    assert.equal(preview.portraits.length, 1);
    assert.equal(preview.portraits[0].characterName, 'Seraphine Rothwell');
    assert.equal(preview.portraits[0].characterKey, 'seraphine rothwell');
    assert.equal(preview.portraits[0].assetType, 'intimacy_portrait');
});


test('ICA load repair merges Intimacy-prefixed duplicates into the canonical secondary slot', () => {
    const characters = {
        primary: { id: 'primary', name: 'Seraphine Rothwell', aliases: [], defaultAvatar: { url: '/default.webp' }, altAvatar: null },
        duplicate: { id: 'duplicate', name: 'Intimacy Seraphine Rothwell', aliases: ['Intimacy'], defaultAvatar: { url: '/secondary.webp' }, altAvatar: null },
    };
    assert.equal(pruneIcaSecondaryCharacterEntries(characters), 1);
    assert.deepEqual(Object.keys(characters), ['primary']);
    assert.equal(characters.primary.defaultAvatar.url, '/default.webp');
    assert.equal(characters.primary.altAvatar.url, '/secondary.webp');
    assert.deepEqual(characters.primary.aliases, []);

    const orphan = {
        duplicate: { id: 'duplicate', name: 'Intimacy Pieter Hoogstraten', defaultAvatar: { url: '/pieter-secondary.webp' }, altAvatar: null },
    };
    assert.equal(pruneIcaSecondaryCharacterEntries(orphan), 1);
    assert.equal(orphan.duplicate.name, 'Pieter Hoogstraten');
    assert.equal(orphan.duplicate.defaultAvatar, null);
    assert.equal(orphan.duplicate.altAvatar.url, '/pieter-secondary.webp');
});


test('ICA ZIP filename-only secondary assets retain alt-slot classification without a manifest', () => {
    const nif = { format: 'nexus-interchange', document: { records: [
        { id: 'seraphine', type: 'entity', name: 'Seraphine Rothwell', entityType: 'character',
            statement: 'Seraphine Rothwell is a character in this story.' },
    ] } };
    const preview = inspectMasterImport([
        jsonEntry('package.json', nif),
        { name: 'ica/assets/characters/intimacy_character_seraphine_rothwell.webp', data: new Uint8Array([1, 2, 3]) },
    ]);
    assert.equal(preview.portraits.length, 1);
    assert.equal(preview.portraits[0].characterName, 'Seraphine Rothwell');
    assert.equal(preview.portraits[0].assetType, 'intimacy_portrait');
});


test('settings UI mounting refreshes token and ICA displays without opening the Inspector', () => {
    assert.ok(indexSource.includes('function refreshMountedSettingsUI()'));
    assert.ok(indexSource.includes('function observeSettingsMount()'));
    assert.ok(indexSource.includes('new MutationObserver(() =>'));
    assert.ok(indexSource.includes('renderInlineAvatarManagerUI();\n    renderIcaZipTrayUI();\n    refreshWkwEntryList();\n    // Rebuild the prompt/token measurements after the settings DOM exists.\n    // updateTokenBarUI() only paints cached stats; it cannot calculate them.\n    // This is safe here: buildInjectionPrompts does not call this mount refresh,\n    // and countCacheTurn remains false so mounting the UI never consumes a cache turn.\n    buildInjectionPrompts();\n    updateTokenBarUI();'));
    assert.ok(indexSource.includes('observeSettingsMount();\n    refreshMountedSettingsUI();'));
});


test('existing imported Wiki entries adopt the saved semantic category without reimporting or changing their content', () => {
    const record = {
        id: 'semantic-existing-1',
        type: 'fact',
        name: 'The old archive',
        category: 'History',
        semanticCategory: 'Location',
        statement: 'The old archive stands beneath the northern citadel.',
    };
    const initial = projectImportedRecords({ tiers: {} }, [record]);
    assert.equal(initial.memory.tiers.wiki.length, 1);
    const existing = structuredClone(initial.memory);
    existing.tiers.wiki[0].category = 'History';
    const originalContent = existing.tiers.wiki[0].content;
    const healed = projectImportedRecords(existing, [record]);
    assert.equal(healed.memory.tiers.wiki.length, 1, 'existing projection is updated in place, not duplicated');
    assert.equal(healed.memory.tiers.wiki[0].category, 'Location');
    assert.equal(healed.memory.tiers.wiki[0].content, originalContent, 'classification never rewrites source text');
    assert.equal(healed.alreadyProjected, 1);
});

test('settings mount recalculates token statistics instead of only repainting stale cached values', () => {
    const refreshStart = indexSource.indexOf('function refreshMountedSettingsUI()');
    const refreshEnd = indexSource.indexOf('\nfunction observeSettingsMount()', refreshStart);
    assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
    const refresh = indexSource.slice(refreshStart, refreshEnd);
    assert.ok(refresh.indexOf('registerSettingsUI();') < refresh.indexOf('buildInjectionPrompts();'));
    assert.match(refresh, /buildInjectionPrompts\(\);[\s\S]*?updateTokenBarUI\(\);/);
});


test('semantic import sends every supported imported record type and supplies shared story context', () => {
    assert.match(indexSource, /if \(!record \|\| typeof record !== 'object'\) continue;/);
    assert.doesNotMatch(indexSource, /!\['fact', 'entity'\]\.includes\(String\(record\.type/);
    assert.match(indexSource, /sourceType: String\(item\.record\.type \|\| item\.record\.recordType \|\| ''\)/);
    assert.match(indexSource, /type is ingestion provenance only and must never dictate the Wiki category/);
    assert.match(indexSource, /CATEGORY DECISION GUIDE/);
    assert.match(indexSource, /A date or old-fashioned setting does not make an event History/);
    assert.match(indexSource, /is generally Worldbuilding or Culture & Customs unless the entry itself primarily states the rule/);
    assert.match(indexSource, /buildSemanticStoryContext\(preview\.nifPackage\?\.scenarioImporter\?\.characterCard \|\| null\)/);
    assert.match(indexSource, /openingMessage: context\.openingMessage \|\| ''/);
    assert.match(indexSource, /const decision = byId\.get\(item\.requestId\)/);
    assert.match(indexSource, /requestId: sourceId \+ '::' \+ i/);
    assert.match(masterSource, /category: classifyImportedWikiCategory\(record\) \|\| 'Entity'/);
});

test('master import uses batched Heavy semantic classification with timeout, progress, and guaranteed button cleanup', () => {
    assert.ok(indexSource.includes('const batchSize = 20;'));
    assert.ok(indexSource.includes("invokeBackendWithTimeout('heavy', messages, { jsonMode: true }, 120000)"));
    assert.ok(indexSource.includes("status: 'request'"));
    assert.ok(indexSource.includes('onProgress: ({ batch, totalBatches, completed, total, status })'));
    assert.ok(indexSource.includes('} finally {\n            if (confirmBtn.isConnected) {\n                confirmBtn.disabled = false;'));
});
