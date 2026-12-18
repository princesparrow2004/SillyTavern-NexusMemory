import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAvatarDisplayPolicy, findCharacterMentions } from '../src/compatibility/ica/matching.js';

const characters = [
    { id: 'ari', name: 'Ari Voss', aliases: ['Ari', 'Voss'] },
    { id: 'mira', name: 'Mira Vale', aliases: ['Mira'] },
];

test('matching respects word boundaries and prefers the longest character name', () => {
    const matches = findCharacterMentions('Ari Voss entered. Ariana stayed outside.', characters);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].characterId, 'ari');
    assert.equal(matches[0].matchedText, 'Ari Voss');
});

test('ambiguous shared aliases are suppressed instead of assigning the wrong portrait', () => {
    const roster = [
        { id: 'one', name: 'Ari Smith', aliases: ['Ari'] },
        { id: 'two', name: 'Ari Jones', aliases: ['Ari'] },
    ];
    assert.deepEqual(findCharacterMentions('Ari waved.', roster, { nameMatch: 'aliases-only' }), []);
});

test('custom-only and include-last matching modes are configurable', () => {
    const roster = [{ id: 'ari', name: 'Ari Voss', aliases: ['Captain'] }];
    assert.equal(findCharacterMentions('Voss arrived.', roster, { nameMatch: 'first-and-full' }).length, 0);
    assert.equal(findCharacterMentions('Voss arrived.', roster, { nameMatch: 'first-and-last' }).length, 1);
    assert.equal(findCharacterMentions('Captain arrived.', roster, { nameMatch: 'aliases-only' }).length, 1);
    assert.equal(findCharacterMentions('Captain arrived.', [{ id: 'ari', name: 'Ari Voss', customNames: ['Captain'] }], { nameMatch: 'custom' }).length, 1);
});

test('matching supports case-sensitive mode and excluded aliases', () => {
    const roster = [{ id: 'ari', name: 'Ari Voss', aliases: ['Ari'], excludedNames: ['Voss'] }];
    assert.equal(findCharacterMentions('ari arrived.', roster, { nameMatch: 'aliases-only', caseSensitive: true }).length, 0);
    assert.equal(findCharacterMentions('Ari arrived.', roster, { nameMatch: 'aliases-only', caseSensitive: true }).length, 1);
    assert.equal(findCharacterMentions('Voss arrived.', roster, { nameMatch: 'all' }).length, 0);
});

test('display policy applies message scope, first, once-per-message and every-Nth rules', () => {
    const matches = [
        { characterId: 'ari', start: 0, end: 3 },
        { characterId: 'ari', start: 8, end: 11 },
        { characterId: 'mira', start: 16, end: 20 },
    ];
    assert.equal(applyAvatarDisplayPolicy(matches, { messageScope: 'assistant' }, { isUser: true }).length, 0);
    const once = applyAvatarDisplayPolicy(matches, { displayFrequency: 'once-per-message' });
    assert.equal(once.length, 2);
    const counts = new Map([['ari', 1]]);
    const everyNth = applyAvatarDisplayPolicy(matches, { displayFrequency: 'every-nth', everyNth: 2 }, { occurrenceCounts: counts });
    assert.deepEqual(everyNth.map(item => item.characterId), ['ari']);
});

test('active-scene policy fails closed when scene membership is unknown', () => {
    const matches = [{ characterId: 'ari' }];
    assert.deepEqual(applyAvatarDisplayPolicy(matches, { displayFrequency: 'active-scene' }), []);
    assert.deepEqual(applyAvatarDisplayPolicy(matches, { displayFrequency: 'active-scene' }, {
        activeCharacterIds: new Set(['mira']),
    }), []);
});
