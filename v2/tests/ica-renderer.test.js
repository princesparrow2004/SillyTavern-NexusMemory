import test from 'node:test';
import assert from 'node:assert/strict';
import { getIcaDisplayMatches, IcaInlineRenderer } from '../compatibility/ica-renderer.js';

const characters = [
    { id: 'alice', name: 'Alice Smith' },
    { id: 'bob', name: 'Bob Jones' },
];

test('first-mention frequency is counted per character across chat history', () => {
    const chat = [
        { is_user: false, mes: 'Alice Smith arrives.' },
        { is_user: true, mes: 'Someone waves.' },
        { is_user: false, mes: 'Alice Smith speaks; Bob Jones listens.' },
    ];
    const matches = getIcaDisplayMatches(chat, 2, characters, {
        enabled: true, displayFrequency: 'first', messageScope: 'both', nameMatch: 'full',
    });
    assert.deepEqual(matches.map(item => item.characterId), ['bob']);
});

test('message-source filtering excludes non-selected messages from frequency counts', () => {
    const chat = [
        { is_user: true, mes: 'Alice Smith, hello.' },
        { is_user: false, mes: 'Alice Smith replies.' },
    ];
    const matches = getIcaDisplayMatches(chat, 1, characters, {
        enabled: true, displayFrequency: 'first', messageScope: 'assistant', nameMatch: 'full',
    });
    assert.deepEqual(matches.map(item => item.characterId), ['alice']);
});

test('once-per-message displays only one avatar for repeated mentions of the same character', () => {
    const chat = [{ is_user: false, mes: 'Alice Smith sees Alice Smith.' }];
    const matches = getIcaDisplayMatches(chat, 0, characters, {
        enabled: true, displayFrequency: 'once-per-message', messageScope: 'both', nameMatch: 'full',
    });
    assert.equal(matches.length, 1);
});

test('every-nth frequency is deterministic and character-local', () => {
    const chat = [
        { is_user: false, mes: 'Alice Smith.' },
        { is_user: false, mes: 'Alice Smith.' },
    ];
    const matches = getIcaDisplayMatches(chat, 1, characters, {
        enabled: true, displayFrequency: 'every-nth', everyNth: 2, messageScope: 'both', nameMatch: 'full',
    });
    assert.deepEqual(matches.map(item => item.characterId), ['alice']);
});

test('per-character message source overrides are honored independently', () => {
    const chat = [
        { is_user: true, mes: 'Alice Smith from the user.' },
        { is_user: false, mes: 'Alice Smith from the assistant.' },
    ];
    const settings = {
        enabled: true, displayFrequency: 'first', messageScope: 'both', nameMatch: 'full',
        characters: { alice: { id: 'alice', name: 'Alice Smith', messageScope: 'assistant' } },
    };
    const matches = getIcaDisplayMatches(chat, 1, characters, settings);
    assert.deepEqual(matches.map(item => item.characterId), ['alice']);
    assert.equal(getIcaDisplayMatches(chat, 0, characters, settings).length, 0);
});

test('multiple imported avatars require explicit default and mapped label selection', () => {
    const renderer = new IcaInlineRenderer();
    const assets = [
        { assetId: 'a1', label: 'Happy', assetType: 'character_avatar', characterName: 'Alice Smith' },
        { assetId: 'a2', label: 'Neutral', assetType: 'character_avatar', characterName: 'Alice Smith' },
    ];
    assert.equal(renderer._selectAsset(assets, { name: 'Alice Smith' }, { avatarMode: 'default-only' }), null);
    assert.equal(renderer._selectAsset(assets, { name: 'Alice Smith' }, { avatarMode: 'default-only', defaultAssetId: 'a2' }).assetId, 'a2');
    assert.equal(renderer._selectAsset(assets, { name: 'Alice Smith' }, { avatarMode: 'default-only', defaultAvatarAssetId: 'a2' }).assetId, 'a2');
    assert.equal(renderer._selectAsset(assets, { name: 'Alice Smith' }, {
        avatarMode: 'mapped', variantMode: 'Happy', imageMappings: [{ label: 'Happy', assetId: 'a1' }], defaultAssetId: 'a2',
    }).assetId, 'a1');
    assert.equal(renderer._selectAsset([assets[0]], { name: 'Alice Smith' }, { avatarMode: 'default-only' }).assetId, 'a1');
    assert.equal(renderer._selectAsset([], { name: 'Alice Smith' }, { defaultAvatar: { url: '/legacy/alice.png' } }).url, '/legacy/alice.png');
});

test('per-character enable toggle suppresses only that character', () => {
    const chat = [{ is_user: false, mes: 'Alice Smith and Bob Jones arrive.' }];
    const settings = {
        enabled: true, displayFrequency: 'every', messageScope: 'both', nameMatch: 'full',
        characters: { alice: { id: 'alice', name: 'Alice Smith', enabled: false } },
    };
    const matches = getIcaDisplayMatches(chat, 0, characters, settings);
    assert.deepEqual(matches.map(item => item.characterId), ['bob']);
});


test('active-scene frequency restricts avatars to characters in the active scene', () => {
    const chat = [{ is_user: false, mes: 'Alice Smith and Bob Jones arrive.' }];
    const matches = getIcaDisplayMatches(chat, 0, characters, {
        enabled: true, displayFrequency: 'active_scene', messageScope: 'both', nameMatch: 'full',
    }, { activeCharNames: new Set(['Alice Smith']) });
    assert.deepEqual(matches.map(item => item.characterId), ['alice']);
});

test('chat-scoped ICA asset cache can be invalidated after a ZIP import', async () => {
    let stored = [];
    const renderer = new IcaInlineRenderer({
        assetStore: { async listAssets() { return stored; } },
    });
    assert.deepEqual(await renderer._assetsFor('chat-a'), []);
    stored = [{ key: 'chat-a:asset-1', kind: 'ica-image', assetId: 'asset-1', assetType: 'character_avatar', characterName: 'Alice Smith', data: new Uint8Array([1, 2, 3]) }];
    renderer.invalidateAssets('chat-a');
    const assets = await renderer._assetsFor('chat-a');
    assert.equal(assets.length, 1);
    assert.equal(assets[0].assetId, 'asset-1');
});


test('in-flight IndexedDB lookup cannot overwrite a newer cache after invalidation', async () => {
    let releaseFirst;
    let calls = 0;
    const current = [{ key: 'chat-a:new', kind: 'ica-image', assetId: 'new', data: new Uint8Array([9]) }];
    const renderer = new IcaInlineRenderer({
        assetStore: {
            listAssets() {
                calls++;
                if (calls === 1) return new Promise(resolve => { releaseFirst = resolve; });
                return Promise.resolve(current);
            },
        },
    });
    const staleLookup = renderer._assetsFor('chat-a');
    renderer.invalidateAssets('chat-a');
    const freshLookup = await renderer._assetsFor('chat-a');
    releaseFirst([{ key: 'chat-a:old', kind: 'ica-image', assetId: 'old', data: new Uint8Array([1]) }]);
    const staleResult = await staleLookup;
    assert.equal(freshLookup[0].assetId, 'new');
    assert.equal(staleResult[0].assetId, 'new');
    assert.equal((await renderer._assetsFor('chat-a'))[0].assetId, 'new');
});


test('every-Nth frequency of one displays the first mention', () => {
    const chat = [{ is_user: false, mes: 'Alice Smith arrives.' }];
    const matches = getIcaDisplayMatches(chat, 0, characters, {
        enabled: true, displayFrequency: 'every-nth', everyNth: 1, messageScope: 'both', nameMatch: 'full',
    });
    assert.deepEqual(matches.map(item => item.characterId), ['alice']);
});

test('ICA recognizes bracketed dialogue speaker names outside spoken dialogue', () => {
    const qiu = [{ id: 'qiu', name: 'Qiu Meihua' }];
    const chat = [{ is_user: false, mes: '[Qiu] (already turning): "we will meet again."' }];
    const matches = getIcaDisplayMatches(chat, 0, qiu, {
        enabled: true, displayFrequency: 'every', messageScope: 'both', nameMatch: 'first-and-full',
    });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].characterName, 'Qiu Meihua');
    assert.equal(matches[0].matchedText, 'Qiu');
});
