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
    assert.equal(renderer._selectAsset(assets, { name: 'Alice Smith' }, {
        avatarMode: 'mapped', variantMode: 'Happy', imageMappings: [{ label: 'Happy', assetId: 'a1' }], defaultAssetId: 'a2',
    }).assetId, 'a1');
    assert.equal(renderer._selectAsset([assets[0]], { name: 'Alice Smith' }, { avatarMode: 'default-only' }).assetId, 'a1');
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
