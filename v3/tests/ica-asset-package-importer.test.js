import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';
import { AvatarRegistry } from '../src/compatibility/ica/avatar-registry.js';
import { IcaAssetPackageImporter, icaPackageImporterInternals } from '../src/compatibility/ica/asset-package-importer.js';

let sequence = 0;
function makeRegistry() {
    sequence += 1;
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'nexus-ica-package-' + sequence });
    return { store, registry: new AvatarRegistry({ assetStore: store }), importer: null };
}
function u32(value) {
    return [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];
}
function pngChunk(type, data) {
    const name = new TextEncoder().encode(type);
    return new Uint8Array([...u32(data.length), ...name, ...data, 0, 0, 0, 0]);
}
function makePngCard(name) {
    const signature = new Uint8Array([137,80,78,71,13,10,26,10]);
    const ihdr = pngChunk('IHDR', new Uint8Array([0,0,0,1,0,0,0,1,8,6,0,0,0]));
    const metadata = new TextEncoder().encode('chara\0' + btoa(unescape(encodeURIComponent(JSON.stringify({ name, description: 'test card' })))));
    const text = pngChunk('tEXt', metadata);
    const iend = pngChunk('IEND', new Uint8Array());
    return new Uint8Array([...signature, ...ihdr, ...text, ...iend]);
}
function u16le(value) { return [value & 255, value >>> 8 & 255]; }
function u32le(value) { return [value & 255, value >>> 8 & 255, value >>> 16 & 255, value >>> 24 & 255]; }
function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function makeStoredZipFiles(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const file of files) {
        const name = new TextEncoder().encode(file.name);
        const payload = file.data;
        const checksum = crc32(payload);
        const local = new Uint8Array([
            ...u32le(0x04034b50), ...u16le(20), ...u16le(0), ...u16le(0),
            ...u16le(0), ...u16le(0), ...u32le(checksum), ...u32le(payload.length),
            ...u32le(payload.length), ...u16le(name.length), ...u16le(0), ...name, ...payload,
        ]);
        const central = new Uint8Array([
            ...u32le(0x02014b50), ...u16le(20), ...u16le(20), ...u16le(0),
            ...u16le(0), ...u16le(0), ...u16le(0), ...u32le(checksum), ...u32le(payload.length),
            ...u32le(payload.length), ...u16le(name.length), ...u16le(0), ...u16le(0),
            ...u16le(0), ...u16le(0), ...u32le(0), ...u32le(offset), ...name,
        ]);
        locals.push(local);
        centrals.push(central);
        offset += local.length;
    }
    const localBytes = new Uint8Array(locals.reduce((sum, item) => sum + item.length, 0));
    let localOffset = 0;
    for (const item of locals) { localBytes.set(item, localOffset); localOffset += item.length; }
    const centralBytes = new Uint8Array(centrals.reduce((sum, item) => sum + item.length, 0));
    let centralOffset = 0;
    for (const item of centrals) { centralBytes.set(item, centralOffset); centralOffset += item.length; }
    const end = new Uint8Array([
        ...u32le(0x06054b50), ...u16le(0), ...u16le(0), ...u16le(files.length),
        ...u16le(files.length), ...u32le(centralBytes.length), ...u32le(localBytes.length), ...u16le(0),
    ]);
    return new Uint8Array([...localBytes, ...centralBytes, ...end]);
}
function makeStoredZip(filename, payload) {
    return makeStoredZipFiles([{ name: filename, data: payload }]);
}
const validPng = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);

test('reads character name and card metadata from a PNG tEXt chunk', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const card = await importer.inspectPngCard(makePngCard('Ari'));
    assert.equal(card.name, 'Ari');
    assert.equal(card.metadata.name, 'Ari');
    await store.close();
});

test('imports PNG card art only after a unique character match', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const result = await importer.importPngCard('story-a', makePngCard('Ari'), null, [{ id: 'ari', name: 'Ari' }]);
    assert.equal(result.status, 'imported');
    const assets = await store.listAssets('story-a');
    assert.equal(assets.length, 1);
    assert.equal(assets[0].characterId, 'ari');
    await store.close();
});

test('ambiguous PNG card names require manual assignment', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const result = await importer.importPngCard('story-a', makePngCard('Ari'), null, [
        { id: 'ari-1', name: 'Ari' }, { id: 'ari-2', name: 'Ari' },
    ]);
    assert.equal(result.status, 'ambiguous');
    assert.deepEqual(await store.listAssets('story-a'), []);
    await store.close();
});

test('previews ZIP images and imports only explicitly or uniquely assigned characters', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const zip = makeStoredZip('ica/assets/characters/Ari.png', validPng);
    const preview = await importer.previewZip(zip, [{ id: 'ari', name: 'Ari' }]);
    assert.equal(preview[0].suggestedCharacterId, 'ari');
    assert.equal(preview[0].defaultIncluded, true);
    const result = await importer.importZip('story-a', zip, [], [{ id: 'ari', name: 'Ari' }]);
    assert.equal(result.imported, 1);
    assert.equal((await store.listAssets('story-a')).length, 1);
    await store.close();
});

test('rejects traversal ZIP paths and oversized PNG cards', async () => {
    const { store, registry } = makeRegistry();
    const limitedImporter = new IcaAssetPackageImporter({ avatarRegistry: registry, limits: { maxArchiveBytes: 16 } });
    await assert.rejects(limitedImporter.inspectPngCard(makePngCard('Ari')), /size limit/);
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    assert.equal((await importer.inspectZip(makeStoredZip('../Ari.png', validPng))).length, 0);
    await store.close();
});

test('rejects PNG files without supported card metadata', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    await assert.rejects(importer.inspectPngCard(makePngCard('')), /name/);
    await store.close();
});


test('imports standalone image files into a manually selected alternate portrait slot', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const result = await importer.importStandaloneImage(
        'story-a',
        validPng,
        'ari',
        [{ id: 'ari', name: 'Ari' }],
        'alternate',
        'Ari-alt.png',
    );
    assert.equal(result.status, 'imported');
    const assets = await store.listAssets('story-a');
    assert.equal(assets[0].variant, 'alternate');
    assert.equal(assets[0].filename, 'Ari-alt.png');
    await store.close();
});

test('infers story character names and variants from nested ZIP filenames', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const webpBytes = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    const zip = makeStoredZip('ica/assets/characters/intimacy_celeste_rothwell.webp', webpBytes);
    const preview = await importer.previewZip(zip, [{ id: 'scenario', name: 'Lunmere Magic Academy' }]);
    assert.equal(preview[0].inferredCharacterName, 'Celeste Rothwell');
    assert.equal(preview[0].suggestedCharacterName, 'Celeste Rothwell');
    assert.equal(preview[0].suggestedVariant, 'intimacy');
    const result = await importer.importZip('story-a', zip, [{
        entryName: preview[0].name, characterName: 'Celeste Rothwell', variant: 'intimacy',
    }], [{ id: 'scenario', name: 'Lunmere Magic Academy' }]);
    assert.equal(result.imported, 1);
    const asset = (await store.listAssets('story-a'))[0];
    assert.equal(asset.characterName, 'Celeste Rothwell');
    assert.equal(asset.variant, 'mapped:intimacy');
    await store.close();
});

test('ZIP preview excludes scene images and card covers outside character portrait paths', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const scene = await importer.previewZip(makeStoredZip('scene/Lunmere Magic Academy 61.webp', new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50])));
    const portrait = await importer.previewZip(makeStoredZip('ica/assets/characters/celeste_rothwell.webp', new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50])));
    assert.equal(scene.length, 0);
    assert.equal(portrait.length, 1);
    assert.equal(portrait[0].inferredCharacterName, 'Celeste Rothwell');
    await store.close();
});

test('default portrait selection excludes manifest-classified DOM and scene assets', () => {
    assert.equal(icaPackageImporterInternals.isDefaultCharacterPortrait('pack/characters/ari.webp', { assetType: 'character_avatar' }), true);
    assert.equal(icaPackageImporterInternals.isDefaultCharacterPortrait('pack/characters/scene.webp', { assetType: 'scene_image' }), false);
    assert.equal(icaPackageImporterInternals.isDefaultCharacterPortrait('pack/characters/dom.webp', { category: 'dom_image' }), false);
    assert.equal(icaPackageImporterInternals.isDefaultCharacterPortrait('pack/scenes/ari.webp', { assetType: 'character_avatar' }), false);
});

test('selected-only ZIP import never imports unchecked character assets', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const zip = makeStoredZip('ica/assets/characters/Ari.png', validPng);
    const result = await importer.importZip('story-a', zip, [], [{ id: 'ari', name: 'Ari' }], { selectedOnly: true });
    assert.equal(result.imported, 0);
    assert.equal((await store.listAssets('story-a')).length, 0);
    await store.close();
});

test('character portrait path detection includes nested character folders only', () => {
    assert.equal(icaPackageImporterInternals.isCharacterPortraitPath('pack/characters/group/portrait.webp'), true);
    assert.equal(icaPackageImporterInternals.isCharacterPortraitPath('pack/scenes/portrait.webp'), false);
});

test('manifest filtering accepts declared character portraits but ignores generic scene assets', () => {
    const paths = icaPackageImporterInternals.collectManifestImagePaths({
        characters: [{ name: 'Celeste Rothwell', image: 'custom/celeste.webp' }],
        assets: [
            { type: 'character_portrait', file: 'portraits/arjun.png' },
            { type: 'scene', file: 'scenes/academy.webp' },
        ],
    });
    assert.deepEqual([...paths].sort(), ['custom/celeste.webp', 'portraits/arjun.png']);
});

test('package ZIP inspection returns manifests and non-image payloads for full package import', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const manifest = new TextEncoder().encode(JSON.stringify({
        format: 'scenario-importer-package', formatVersion: 2,
        files: [{ path: 'scenario/demo_NexusMemory_v2.nif.json', kind: 'nexus-memory-v2-nif' }],
    }));
    const archive = makeStoredZip('manifest.json', manifest);
    const entries = await importer.inspectPackageZip(archive);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'manifest.json');
    assert.equal(JSON.parse(new TextDecoder().decode(entries[0].data)).format, 'scenario-importer-package');
    assert.equal((await importer.inspectZip(archive)).length, 0);
    await store.close();
});

test('reads character names and intimacy variants from Scenario Importer ICA manifest metadata', () => {
    const metadata = icaPackageImporterInternals.collectManifestAssetMetadata({
        assets: [
            { path: 'ica/assets/characters/celeste_rothwell.webp', characterName: 'Celeste Rothwell', assetType: 'intimacy_portrait' },
            { path: 'ica/assets/characters/arjun.webp', characterName: 'Arjun', assetType: 'character_avatar' },
        ],
    });
    assert.equal(metadata.get('ica/assets/characters/celeste_rothwell.webp').characterName, 'Celeste Rothwell');
    assert.equal(metadata.get('ica/assets/characters/celeste_rothwell.webp').assetType, 'intimacy_portrait');
    assert.equal(metadata.get('ica/assets/characters/arjun.webp').characterName, 'Arjun');
});


test('filename identity wins over conflicting ICA manifest character metadata during ZIP preview and import', async () => {
    const { store, registry } = makeRegistry();
    const importer = new IcaAssetPackageImporter({ avatarRegistry: registry });
    const image = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    const manifest = new TextEncoder().encode(JSON.stringify({
        format: 'ica-asset-package',
        assets: [{
            path: 'ica/assets/characters/intimacy_seraphine_rothwell.webp',
            characterName: 'Leopold Holl Sy',
            assetType: 'intimacy_portrait',
        }],
    }));
    const zip = makeStoredZipFiles([
        { name: 'manifest.json', data: manifest },
        { name: 'ica/assets/characters/intimacy_seraphine_rothwell.webp', data: image },
    ]);
    const roster = [
        { id: 'leopold', name: 'Leopold Holl Sy' },
        { id: 'seraphine', name: 'Seraphine Rothwell' },
    ];
    const preview = await importer.previewZip(zip, roster);
    assert.equal(preview.length, 1);
    assert.equal(preview[0].inferredCharacterName, 'Seraphine Rothwell');
    assert.equal(preview[0].suggestedCharacterId, 'seraphine');
    assert.equal(preview[0].identityConflict, true);
    assert.equal(preview[0].manifestCharacterName, 'Leopold Holl Sy');
    const result = await importer.importZip('story-a', zip, [{
        entryName: preview[0].name,
        characterName: preview[0].suggestedCharacterName,
        variant: preview[0].suggestedVariant,
    }], roster);
    assert.equal(result.imported, 1);
    const assets = await store.listAssets('story-a');
    assert.equal(assets.length, 1);
    assert.equal(assets[0].characterId, 'seraphine');
    assert.equal(assets[0].characterName, 'Seraphine Rothwell');
    assert.equal(assets[0].variant, 'mapped:intimacy');
    await store.close();
});

test('manifest asset paths resolve through a unique archive-root prefix without basename guessing', () => {
    const assets = new Map([
        ['ica/assets/characters/seraphine.webp', { characterName: 'Seraphine Rothwell' }],
    ]);
    assert.equal(icaPackageImporterInternals.findManifestAssetMetadata(assets, 'scenario-root/ica/assets/characters/seraphine.webp').characterName, 'Seraphine Rothwell');
    const ambiguous = new Map([
        ['one/seraphine.webp', { characterName: 'One' }],
        ['two/seraphine.webp', { characterName: 'Two' }],
    ]);
    assert.deepEqual(icaPackageImporterInternals.findManifestAssetMetadata(ambiguous, 'three/seraphine.webp'), {});
});
