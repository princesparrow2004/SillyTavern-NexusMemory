import test from 'node:test';
import assert from 'node:assert/strict';
import { getIcaDisplayMatches } from '../compatibility/ica-renderer.js';

const characters = [
    { id: 'alice', name: 'Alice Smith' },
    { id: 'bob', name: 'Bob Jones' },
];

test('first-mention frequency is counted per character across chat history', () => {
    const chat = [
        { is_user: false, mes: 'Alice Smith arrives.' },
        { is_user: true, mes: 'Bob Jones waves.' },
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
