import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIcaPackage } from '../compatibility/ica-package.js';
import { IcaCompatibility } from '../compatibility/ica.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';

const encoder = new TextEncoder();
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entries) {
    const local = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
        const name = encoder.encode(entry.name);
        const data = entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data));
        const crc = crc32(data);
        const lh = new Uint8Array(30 + name.length);
        const lv = new DataView(lh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, 0, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, data.length, true);
        lv.setUint32(22, data.length, true);
        lv.setUint16(26, name.length, true);
        lh.set(name, 30);
        local.push(lh, data);

        const ch = new Uint8Array(46 + name.length);
        const cv = new DataView(ch.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, data.length, true);
        cv.setUint32(24, data.length, true);
        cv.setUint16(28, name.length, true);
        cv.setUint32(42, offset, true);
        ch.set(name, 46);
        central.push(ch);
        offset += lh.length + data.length;
    }
    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    const all = new Uint8Array(offset + centralSize + end.length);
    let cursor = 0;
    for (const part of [...local, ...central, end]) { all.set(part, cursor); cursor += part.length; }
    return all;
}

function fixtureEntries() {
    const paths = {
        card: 'scenario/Example_SillyTavern_Card.png',
        cardJson: 'scenario/Example_SillyTavern_Card_v2.json',
        nif: 'scenario/Example_NexusMemory_v2.nif.json',
        world: 'scenario/Example_WorldInfo.json',
        ica: 'ica/manifest.json',
        asset: 'ica/assets/characters/alice.png',
    };
    const asset = {
        id: 'asset-alice', path: paths.asset, label: 'Alice', category: 'Character',
        assetType: 'character_avatar', characterName: 'Alice', mimeType: 'image/png',
        sourceUrl: 'https://example.invalid/alice.png',
    };
    const icaManifest = {
        format: 'nexus-memory-ica-package', formatVersion: 2, kind: 'inline-character-assets',
        scenario: { name: 'Example', sourceSite: 'Fixture' },
        files: { characterCardPng: paths.card, characterCardJson: paths.cardJson, nexusMemoryNif: paths.nif, worldInfoJson: paths.world },
        assets: [asset],
    };
    const packageManifest = {
        format: 'scenario-importer-package', formatVersion: 2,
        scenario: { name: 'Example', sourceSite: 'Fixture', sourceUrl: '' },
        icaManifest: paths.ica, imageCount: 1, captureStoppedEarly: false,
        files: [
            { path: paths.card, kind: 'sillytavern-v2-character-card-png' },
            { path: paths.cardJson, kind: 'sillytavern-v2-character-card-json' },
            { path: paths.nif, kind: 'nexus-memory-v2-nif' },
            { path: paths.world, kind: 'sillytavern-world-info' },
            { path: paths.ica, kind: 'nexus-memory-ica-manifest' },
            { path: paths.asset, kind: 'character_avatar', assetId: asset.id },
        ],
    };
    return [
        { name: paths.card, data: png },
        { name: paths.cardJson, data: JSON.stringify({ name: 'Example', spec: 'chara_card_v2', data: {} }) },
        { name: paths.nif, data: JSON.stringify({ format: 'nexus-interchange', formatVersion: 1, document: { schemaVersion: 1, records: [] } }) },
        { name: paths.world, data: JSON.stringify({ entries: {} }) },
        { name: paths.ica, data: JSON.stringify(icaManifest) },
        { name: paths.asset, data: png },
        { name: 'manifest.json', data: JSON.stringify(packageManifest) },
        { name: 'README.txt', data: 'Scenario Importer v2 package' },
    ];
}

test('ICA package parser reads Scenario Importer v2 manifests and all declared assets', () => {
    const parsed = parseIcaPackage(storedZip(fixtureEntries()));
    assert.equal(parsed.summary.scenarioName, 'Example');
    assert.equal(parsed.summary.recordCount, 0);
    assert.equal(parsed.summary.assetCount, 1);
    assert.equal(parsed.assets[0].id, 'asset-alice');
    assert.equal(parsed.assets[0].data.byteLength, png.byteLength);
    assert.equal(parsed.cardJson.name, 'Example');
    assert.deepEqual(parsed.worldInfo.entries, {});
});

test('ICA package parser rejects path traversal before exposing package files', () => {
    const entries = [...fixtureEntries(), { name: '../outside.txt', data: 'nope' }];
    assert.throws(() => parseIcaPackage(storedZip(entries)), /Unsafe ZIP path/);
});

test('ICA package parser rejects corrupted entry data using the ZIP CRC', () => {
    const bytes = storedZip(fixtureEntries());
    const damaged = bytes.slice();
    const firstNameLength = new DataView(damaged.buffer).getUint16(26, true);
    damaged[30 + firstNameLength] ^= 0xff;
    assert.throws(() => parseIcaPackage(damaged), /checksum validation failed/);
});

test('ICA package parser rejects unsupported package versions and compressed ZIP entries', () => {
    const entries = fixtureEntries();
    const manifestIndex = entries.findIndex(entry => entry.name === 'manifest.json');
    const manifest = JSON.parse(entries[manifestIndex].data);
    manifest.formatVersion = 99;
    entries[manifestIndex] = { ...entries[manifestIndex], data: JSON.stringify(manifest) };
    assert.throws(() => parseIcaPackage(storedZip(entries)), /Expected a Scenario Importer v2 package/);

    const compressed = storedZip(fixtureEntries());
    const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
    let central = -1;
    for (let i = 0; i <= compressed.length - 46; i++) { if (view.getUint32(i, true) === 0x02014b50) { central = i; break; } }
    assert.ok(central >= 0);
    view.setUint16(central + 10, 8, true);
    assert.throws(() => parseIcaPackage(compressed), /uncompressed ZIP format/);
});


test('ICA compatibility exposes chat-scoped imported assets without leaking other chats', async () => {
    const store = {
        async listAssets(chatId) {
            return [
                { chatId, kind: 'ica-image', assetId: 'alice', assetType: 'character_avatar', category: 'Character', importedAt: '2026-01-01T00:00:00.000Z', data: png },
                { chatId, kind: 'ica-image', assetId: 'gate', assetType: 'lore_image', category: 'Lore', importedAt: '2026-01-02T00:00:00.000Z', data: png },
                { chatId, kind: 'ica-card-json', assetId: 'card', data: new Uint8Array() },
            ];
        },
    };
    const ica = new IcaCompatibility({ assetStore: store });
    const characters = await ica.getAssets('chat-a', { assetType: 'character_avatar' });
    assert.equal(characters.length, 1);
    assert.equal(characters[0].assetId, 'alice');
    assert.equal((await ica.getAsset('chat-a', 'gate')).assetType, 'lore_image');
    assert.equal(await ica.getAsset('chat-b', 'missing'), null);
});


test('ICA asset metadata listing avoids reading binary payloads', async () => {
    const adapter = new IndexedDBAdapter({ dbName: 'icaMetadataTest', indexedDB: createFakeIndexedDBFactory() });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await adapter.putAsset({ key: 'chat-a:ica:pkg:alice', chatId: 'chat-a', kind: 'ica-image', assetId: 'alice', mimeType: 'image/png', data: bytes });
    const metadata = await adapter.listAssetMetadata('chat-a');
    assert.equal(metadata.length, 1);
    assert.equal(metadata[0].assetId, 'alice');
    assert.equal(Object.hasOwn(metadata[0], 'data'), false);
    const stored = await adapter.getAsset('chat-a:ica:pkg:alice');
    assert.deepEqual(Object.values(stored.data), [1, 2, 3, 4]);
    await adapter.close();
});


test('primary character avatar assignment chooses the declared primary or first character portrait', async () => {
    const { getPrimaryCharacterAvatarAssignments } = await import('../compatibility/ica-package.js');
    const assignments = getPrimaryCharacterAvatarAssignments([
        { id: 'qiu-alt', assetType: 'character_avatar', characterName: 'Qiu Meihua', label: 'Alt' },
        { id: 'qiu-main', assetType: 'character_avatar', characterName: 'Qiu Meihua', label: 'Main', isPrimary: true },
        { id: 'lore', assetType: 'lore_image', characterName: 'Qiu Meihua' },
        { id: 'alice-alt', assetType: 'character_avatar', characterName: 'Alice', label: 'Alternate' },
        { id: 'alice-main', assetType: 'character_avatar', characterName: 'Alice', label: 'Default portrait' },
    ]);
    assert.deepEqual(assignments, [
        { characterName: 'Qiu Meihua', assetId: 'qiu-main' },
        { characterName: 'Alice', assetId: 'alice-main' },
    ]);
});
