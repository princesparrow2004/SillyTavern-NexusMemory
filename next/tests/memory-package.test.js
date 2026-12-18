import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryPackage, createMemoryPackageFromScenarioNif, exportScenarioNif, importMemoryPackage, previewMemoryPackage } from '../src/application/interchange/memory-package.js';


function stableNifStringify(value) {
    if (value === undefined || value === null) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableNifStringify).join(',') + ']';
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableNifStringify(value[key])).join(',') + '}';
}
function computeNifChecksum(nif) {
    const payload = {
        formatVersion: 1,
        schemaVersion: nif?.schemaVersion ?? nif?.document?.schemaVersion ?? 1,
        document: nif?.document || null,
        checkpoints: Array.isArray(nif?.checkpoints) ? nif.checkpoints : [],
        settings: nif?.settings && typeof nif.settings === 'object' && !Array.isArray(nif.settings) ? nif.settings : {},
        lorebook: nif?.lorebook && typeof nif.lorebook === 'object' && !Array.isArray(nif.lorebook) ? nif.lorebook : {},
        v1: nif?.v1 && typeof nif.v1 === 'object' && !Array.isArray(nif.v1) ? nif.v1 : {},
    };
    let hash = 0x811c9dc5;
    const text = stableNifStringify(payload);
    for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 0x01000193); }
    return (hash >>> 0).toString(36);
}

function computeNifSectionChecksums(nif) {
    const hash = value => {
        let result = 0x811c9dc5;
        const text = stableNifStringify(value);
        for (let index = 0; index < text.length; index += 1) {
            result ^= text.charCodeAt(index);
            result = Math.imul(result, 0x01000193);
        }
        return (result >>> 0).toString(36);
    };
    const objectOrEmpty = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
        document: hash(nif.document || null),
        checkpoints: hash(Array.isArray(nif.checkpoints) ? nif.checkpoints : []),
        settings: hash(objectOrEmpty(nif.settings)),
        lorebook: hash(objectOrEmpty(nif.lorebook)),
        v1: hash(objectOrEmpty(nif.v1)),
    };
}

function fixture(scopeId = 'story-a') {
    const document = createMemoryDocument({ kind: 'chat', id: scopeId }, { now: () => 100 });
    document.records.push(createMemoryRecord({
        id: 'fact-1',
        type: 'fact',
        title: 'The archive is sealed',
        content: 'The archive door is sealed.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
        knowledge: { visibility: 'public' },
    }, document.scope, { now: () => 100 }));
    return document;
}

test('exports portable records without source chat IDs or runtime state', () => {
    const document = fixture();
    const pkg = createMemoryPackage({
        ...document,
        metadata: { ingestion: { cursor: 'private' }, jobs: [{ id: 'job-1' }] },
    }, { sourceLabel: 'Archive story' });
    assert.equal(pkg.format, 'nexus-memory-package');
    assert.equal(pkg.payload.records[0].scope, undefined);
    assert.equal(JSON.stringify(pkg).includes('story-a'), false);
    assert.equal(JSON.stringify(pkg).includes('cursor'), false);
});

test('previews merge and replace without mutating destination', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].id = 'different-fact';
    const pkg = createMemoryPackage(source);
    const before = structuredClone(destination);
    const preview = previewMemoryPackage(pkg, destination, { mode: 'merge' });
    assert.equal(preview.newRecords, 1);
    assert.equal(preview.sourceRecords, 1);
    assert.deepEqual(destination, before);
});

test('imports portable records rebinding scope and preserving existing destination data', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].id = 'destination-fact';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'merge', now: () => 200 });
    assert.equal(result.added.length, 1);
    assert.equal(result.document.records.at(-1).scope.id, 'destination-story');
    assert.equal(result.document.records.length, 2);
    assert.equal(result.document.records.at(-1).sourceEvidence[0].messageId, 'm1');
});

test('replace mode creates a fresh destination document and reports same-ID content collisions', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].title = 'Different destination content';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'replace', now: () => 300 });
    assert.equal(result.document.records.length, 1);
    assert.equal(result.document.records[0].scope.id, 'destination-story');
    assert.equal(result.conflicts.length, 0);
});

test('rejects package checksum tampering and unsupported runtime fields', () => {
    const pkg = createMemoryPackage(fixture());
    const tampered = structuredClone(pkg);
    tampered.payload.records[0].content = 'Changed';
    assert.throws(() => previewMemoryPackage(tampered, fixture()), /checksum/);
    assert.throws(() => previewMemoryPackage({ ...pkg, payload: { ...pkg.payload, records: {}, assets: [] } }, fixture()), /checksum/);
});


test('persists same-ID content collisions for later manual review', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].title = 'Different destination canon';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'merge', now: () => 400 });
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.document.metadata.conflicts.length, 1);
    assert.equal(result.document.metadata.conflicts[0].reason, 'import-id-collision');
    assert.equal(result.document.metadata.conflicts[0].status, 'pending-review');
});

test('imports NIF root-level records when document.records is empty', () => {
    const record = {
        id: 'root-record-1', type: 'rule', name: 'Library access rule',
        description: 'Visitors must sign the register.',
        sourceEvidence: [{ kind: 'direct_statement', excerpt: 'Visitors must sign the register.' }],
        confidence: 0.95, lifecycle: { status: 'active' },
        revision: { number: 1, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z' },
        metadata: {}, extensions: {},
    };
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, schemaVersion: 1,
        source: { scenarioName: 'Generic scenario' },
        document: { schemaVersion: 1, records: [], metadata: {}, extensions: {} },
        records: [record], checkpoints: [], settings: {}, lorebook: { entries: {} },
    };
    nif.integrity = {
        algorithm: 'fnv1a', checksum: computeNifChecksum(nif),
        recordCount: 1, sectionChecksums: computeNifSectionChecksums(nif),
    };
    nif.checksum = nif.integrity.checksum;

    // The ZIP bootstrap must not inject root records into document.records
    // before checksum verification; doing so changes the signed NIF structure.
    const mutatedBeforeValidation = structuredClone(nif);
    mutatedBeforeValidation.document.records = mutatedBeforeValidation.records;
    assert.throws(() => createMemoryPackageFromScenarioNif(mutatedBeforeValidation), /checksum/);

    const pkg = createMemoryPackageFromScenarioNif(nif);
    assert.equal(pkg.payload.records.length, 1);
    assert.equal(pkg.payload.records[0].title, 'Library access rule');
    assert.equal(pkg.payload.records[0].content, 'Visitors must sign the register.');
    const result = importMemoryPackage(pkg, createMemoryDocument({ kind: 'chat', id: 'destination' }));
    assert.equal(result.added.length, 1);
    assert.equal(result.document.records[0].title, 'Library access rule');
});

test('converts a valid Scenario Importer v2 NIF into portable Nexus Memory records', () => {
    const record = {
        id: 'scenario-fact-1', type: 'fact', name: 'The academy is hidden',
        statement: 'The academy is hidden by a veil.',
        sourceEvidence: [{ kind: 'scenario_export', excerpt: 'The academy is hidden by a veil.' }],
        confidence: 1, lifecycle: { status: 'active' }, protection: { level: 'none' },
        revision: { number: 1, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z' },
        metadata: { sourceCategory: 'World' }, extensions: { scenarioImporter: { sourceEntryName: 'Academy' } },
    };
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, schemaVersion: 1,
        source: { scenarioName: 'Lunmere Magic Academy' },
        document: { schemaVersion: 1, records: [record], metadata: { scenarioName: 'Lunmere Magic Academy' }, extensions: {} },
        records: [record], checkpoints: [], settings: {}, lorebook: { entries: { '0': { content: 'World lore' } } }, v1: {},
    };
    nif.integrity = {
        algorithm: 'fnv1a', checksum: computeNifChecksum(nif),
        recordCount: 1, sectionChecksums: computeNifSectionChecksums(nif),
    };
    nif.checksum = nif.integrity.checksum;
    const pkg = createMemoryPackageFromScenarioNif(nif);
    const destination = fixture('lunmere-chat');
    const result = importMemoryPackage(pkg, destination);
    assert.equal(result.added.length, 1);
    assert.equal(result.document.records.at(-1).title, 'The academy is hidden');
    assert.equal(result.document.records.at(-1).content, 'The academy is hidden by a veil.');
    assert.equal(result.document.records.at(-1).scope.id, 'lunmere-chat');
    assert.equal(pkg.payload.scenarioImporter.lorebook.entries['0'].content, 'World lore');
    assert.equal(result.warnings.length, 0);
});

test('rejects Scenario Importer NIF checksum tampering', () => {
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, schemaVersion: 1,
        document: { schemaVersion: 1, records: [], metadata: {}, extensions: {} },
        records: [], checkpoints: [], settings: {}, lorebook: {}, v1: {},
        integrity: { algorithm: 'fnv1a', checksum: 'tampered' }, checksum: 'tampered',
    };
    assert.throws(() => createMemoryPackageFromScenarioNif(nif), /checksum/);
});


test('package import reconciles full-name entities into existing short-name canon', () => {
    const destination = fixture('destination-story');
    destination.records.push(createMemoryRecord({
        id: 'entity-short', type: 'entity', title: 'Celeste', content: { kind: 'person' },
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'old' }],
        knowledge: { visibility: 'public', knownBy: [] },
    }, destination.scope));
    const source = createMemoryDocument({ kind: 'chat', id: 'source-story' });
    source.records.push(createMemoryRecord({
        id: 'entity-full', type: 'entity', title: 'Celeste Rothwell', content: { kind: 'person' },
        sourceEvidence: [{ kind: 'observed_event', messageId: 'imported' }],
        knowledge: { visibility: 'public', knownBy: [] },
    }, source.scope));
    const result = importMemoryPackage(createMemoryPackage(source), destination);
    const entities = result.document.records.filter(record => record.type === 'entity' && record.lifecycle === 'active');
    assert.equal(entities.length, 1);
    assert.equal(entities[0].title, 'Celeste Rothwell');
    assert.ok(entities[0].metadata.aliases.includes('Celeste'));
    assert.equal(entities[0].sourceEvidence.length, 2);
    assert.equal(result.entityReconciliation.merged, 1);
});


test('all Next production modules are clean-room and never import V1 or V2 runtime trees', () => {
    const sourceRoot = new URL('../src/', import.meta.url);
    const files = [];
    const visit = directory => {
        for (const name of readdirSync(directory)) {
            const path = join(directory, name);
            if (statSync(path).isDirectory()) visit(path);
            else if (name.endsWith('.js')) files.push(path);
        }
    };
    visit(new URL('../src/', import.meta.url).pathname);
    for (const path of files) {
        const source = readFileSync(path, 'utf8');
        const specifiers = [...source.matchAll(/(?:from\\s*|import\\s*)['\"]([^'\"]+)['\"]/g)].map(match => match[1]);
        for (const specifier of specifiers) {
            const segments = specifier.split('/').map(segment => segment.toLowerCase());
            assert.equal(segments.some(segment => segment === 'v1' || segment === 'v2'), false, path + ' imports forbidden legacy runtime module ' + specifier);
        }
    }
});


test('NIF import/export round-trip preserves records and portable sections with a Next-owned checksum', () => {
    const record = {
        id: 'roundtrip-fact', type: 'fact', name: 'The observatory is closed',
        statement: 'The observatory is closed at night.',
        sourceEvidence: [{ kind: 'direct_statement', excerpt: 'The observatory is closed at night.' }],
        confidence: 0.91, lifecycle: { status: 'active' },
        revision: { number: 3, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:01.000Z' },
        metadata: { customSourceField: 'preserve-me' }, extensions: { vendor: { marker: 7 } },
    };
    const original = {
        format: 'nexus-interchange', formatVersion: 1, nifVersion: 1, version: 1, schemaVersion: 1,
        source: { scenarioName: 'Round-trip fixture', customSource: 'fixture' }, kind: 'backup',
        document: { schemaVersion: 1, records: [record], metadata: { scenarioName: 'Round-trip fixture' }, extensions: { customDocExtension: { keep: true } } },
        records: [record], checkpoints: [{ id: 'cp-roundtrip', tiers: { wiki: ['roundtrip-fact'] }, lastProcessedMsgIdx: 4 }],
        settings: { extraction: { enabled: true } }, lorebook: { entries: { 'entry-1': { content: 'Night closure' } } },
        v1: { legacyMarker: { preserved: true } }, vendorTopLevel: { opaque: 'keep-this' },
    };
    original.integrity = { algorithm: 'fnv1a', checksum: computeNifChecksum(original) };
    original.checksum = original.integrity.checksum;
    const pkg = createMemoryPackageFromScenarioNif(original);
    const imported = importMemoryPackage(pkg, createMemoryDocument({ kind: 'chat', id: 'roundtrip-destination' }));
    const exported = exportScenarioNif(imported.document, { now: Date.parse('2026-12-18T00:00:02.000Z') });
    assert.equal(exported.format, original.format);
    assert.deepEqual(exported.document.records[0], record);
    assert.deepEqual(exported.checkpoints, original.checkpoints);
    assert.deepEqual(exported.settings, original.settings);
    assert.deepEqual(exported.lorebook, original.lorebook);
    assert.deepEqual(exported.v1, original.v1);
    assert.deepEqual(exported.vendorTopLevel, original.vendorTopLevel);
    assert.equal(exported.integrity.algorithm, 'fnv1a');
    assert.equal(exported.integrity.checksum, computeNifChecksum(exported));
    assert.equal(exported.checksum, exported.integrity.checksum);
});


test('rejects tampered NIF section checksums and record counts', () => {
    const record = {
        id: 'section-checksum-record', type: 'fact', name: 'The tower is closed',
        statement: 'The tower is closed at night.',
        sourceEvidence: [{ kind: 'direct_statement', excerpt: 'The tower is closed at night.' }],
        confidence: 1, lifecycle: { status: 'active' },
        revision: { number: 1 }, metadata: {}, extensions: {},
    };
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, schemaVersion: 1,
        document: { schemaVersion: 1, records: [record], metadata: {}, extensions: {} },
        checkpoints: [], settings: {}, lorebook: {}, v1: {},
    };
    nif.integrity = {
        algorithm: 'fnv1a',
        checksum: computeNifChecksum(nif),
        recordCount: 1,
        sectionChecksums: computeNifSectionChecksums(nif),
    };
    nif.checksum = nif.integrity.checksum;
    assert.equal(createMemoryPackageFromScenarioNif(nif).payload.records.length, 1);

    const badSection = structuredClone(nif);
    badSection.integrity.sectionChecksums.document = 'incorrect';
    assert.throws(() => createMemoryPackageFromScenarioNif(badSection), error => error.code === 'NIF_CHECKSUM_FAILURE');

    const badCount = structuredClone(nif);
    badCount.integrity.recordCount = 2;
    assert.throws(() => createMemoryPackageFromScenarioNif(badCount), error => error.code === 'NIF_CHECKSUM_FAILURE');
});
