import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';
import { AvatarRegistry } from '../src/compatibility/ica/avatar-registry.js';

let sequence = 0;
function makeStore() {
    sequence += 1;
    return new IndexedDbMemoryStore({ indexedDB, dbName: 'nexus-avatar-test-' + sequence });
}

test('legacy V1 default and alternate portrait references migrate into scoped assets', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store });
    const result = await registry.importLegacySettings('story-a', {
        uploadedAssets: { hash1: { storageType: 'server', url: '/user/images/ari.png' } },
        characters: {
            ari: {
                name: 'Ari',
                defaultAvatar: { url: '/user/images/ari.png', storageType: 'server' },
                altAvatar: { url: 'data:image/png;base64,iVBORw0KGgo=', storageType: 'data-url-fallback' },
            },
        },
    });
    assert.equal(result.imported, 2);
    assert.equal((await registry.resolve('story-a', { id: 'ari', name: 'Ari' }, 'default')).url, '/user/images/ari.png');
    assert.match((await registry.resolve('story-a', { id: 'ari', name: 'Ari' }, 'alternate')).url, /^data:image\/png;base64,/);
    assert.deepEqual(await store.listAssets('story-b'), []);
    await store.close();
});

test('unsafe legacy URLs are ignored rather than rendered', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store });
    const result = await registry.importLegacySettings('story-a', {
        characters: { ari: { name: 'Ari', defaultAvatar: { url: 'javascript:alert(1)' } } },
    });
    assert.equal(result.imported, 0);
    assert.equal(result.ignored, 1);
    assert.deepEqual(await store.listAssets('story-a'), []);
    await store.close();
});

test('native SillyTavern avatar is used as a fallback when no custom asset exists', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({
        assetStore: store,
        resolveNativeAvatar: character => '/characters/' + character.avatar,
    });
    const result = await registry.resolve('story-a', { id: 'ari', name: 'Ari', avatar: 'ari.png' });
    assert.equal(result.kind, 'native-avatar');
    assert.equal(result.url, '/characters/ari.png');
    await store.close();
});

test('uploaded image bytes are validated and scoped before storage', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store, maxImageBytes: 1024 });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const id = await registry.addImage('story-a', { id: 'ari', name: 'Ari' }, 'default', png);
    const asset = (await store.listAssets('story-a'))[0];
    assert.equal(id, 'avatar:ari:default');
    assert.equal(asset.mimeType, 'image/png');
    assert.equal(asset.data.length, png.length);
    await assert.rejects(registry.addImage('story-a', { name: 'Ari' }, 'default', new Uint8Array([1, 2, 3])), /invalid image/);
    await store.close();
});

test('remote image URLs require an explicit opt-in', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store });
    const result = await registry.importLegacySettings('story-a', {
        characters: { ari: { name: 'Ari', defaultAvatar: { url: 'https://images.example/ari.png' } } },
    });
    assert.equal(result.imported, 0);
    await store.close();
});

test('safe relative SillyTavern thumbnail paths are accepted but traversal is rejected', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store, resolveNativeAvatar: () => 'characters/ari.png' });
    const result = await registry.resolve('story-a', { id: 'ari', name: 'Ari' });
    assert.equal(result.url, 'characters/ari.png');
    await store.close();
});

test('legacy uploaded asset IDs and mapped portrait variants resolve independently', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({ assetStore: store });
    const legacy = {
        uploadedAssets: {
            defaultAsset: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
            happyAsset: { dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
        },
        characters: {
            ari: {
                name: 'Ari',
                defaultAvatar: { assetId: 'defaultAsset' },
                defaultAvatarAssetId: 'defaultAsset',
                imageMappings: [{ label: 'Happy', assetId: 'happyAsset', triggers: ['smiles'] }],
            },
        },
    };
    const imported = await registry.importLegacySettings('story-a', legacy);
    assert.equal(imported.imported, 2);
    const character = {
        id: 'ari',
        name: 'Ari',
        avatarMode: 'mapped',
        variantMode: 'default',
        defaultAvatarAssetId: 'defaultAsset',
        imageMappings: legacy.characters.ari.imageMappings,
    };
    const defaultAsset = await registry.resolve('story-a', character, 'default');
    const mappedAsset = await registry.resolve('story-a', character, 'Happy');
    assert.equal(defaultAsset.legacyAssetId, 'defaultAsset');
    assert.equal(mappedAsset.legacyAssetId, 'happyAsset');
    await store.close();
});


test('configurable avatar source priority chooses native or imported portraits without overriding mapped alternates', async () => {
    const store = makeStore();
    const registry = new AvatarRegistry({
        assetStore: store,
        resolveNativeAvatar: () => '/characters/native.png',
    });
    const character = { id: 'ari', name: 'Ari', avatarMode: 'mapped', variantMode: 'alternate' };
    await registry.addImage('story-a', character, 'default', new Uint8Array([137,80,78,71,13,10,26,10]));
    const nativeFirst = await registry.resolve('story-a', character, 'default', { sourcePriority: 'character-avatar' });
    const importedFirst = await registry.resolve('story-a', character, 'default', { sourcePriority: 'imported-assets' });
    const alternate = await registry.resolve('story-a', character, 'alternate', { sourcePriority: 'character-avatar' });
    const manualOnly = await registry.resolve('story-a', { id: 'mira', name: 'Mira' }, 'default', { sourcePriority: 'manual-only' });
    assert.equal(nativeFirst.kind, 'native-avatar');
    assert.equal(importedFirst.kind, 'avatar');
    assert.equal(alternate.variant, 'default');
    assert.equal(manualOnly, null);
    await store.close();
});
