import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assessCharacterIdentityCandidate, buildWorkspaceIdentityContext, resolveIdentityReference } from '../identity-grounding.js';

const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');

test('card/scenario titles remain metadata while independently grounded names remain valid', () => {
    const options = { character_card_title: 'Kaito Punched Julian', scenario_title: 'The Winter Trial' };
    assert.equal(assessCharacterIdentityCandidate('Kaito Punched Julian', options).accepted, false);
    assert.equal(assessCharacterIdentityCandidate('The Winter Trial', options).accepted, false);
    assert.equal(assessCharacterIdentityCandidate('Kaito', options).accepted, true);
    assert.equal(assessCharacterIdentityCandidate('Julian', options).accepted, true);
    assert.equal(assessCharacterIdentityCandidate('Kaito', { ...options, explicitCharacterIdentity: true }).accepted, true);
});

test('exact names and aliases resolve; unique first/surnames resolve; ambiguous references remain unresolved', () => {
    const entities = [
        { name: 'Kaito Mori', aliases: ['Kai'] },
        { name: 'Julian Cross', aliases: ['Jules'] },
        { name: 'Julian Vale', aliases: [] },
    ];
    assert.equal(resolveIdentityReference('Kaito Mori', entities).entity.name, 'Kaito Mori');
    assert.equal(resolveIdentityReference('Kai', entities).entity.name, 'Kaito Mori');
    assert.equal(resolveIdentityReference('Mori', entities).entity.name, 'Kaito Mori');
    assert.equal(resolveIdentityReference('Julian', entities).status, 'ambiguous');
    assert.equal(resolveIdentityReference('Unknown', entities).status, 'unresolved');
});

test('workspace index retains imported source keys, aliases and ICA keys', () => {
    const context = buildWorkspaceIdentityContext({
        tiers: {
            wiki: [{ category: 'Entity', name: 'Kaito Mori', aliases: ['Kai'], sourceRecordKeys: ['source-a'], source_key: 'legacy-a' }],
            states: [{ character: 'Julian Cross', sourceRecordKeys: ['source-b'] }],
        },
    }, { characters: { 'ica-character-7': { name: 'Kaito Mori', aliases: 'Kai, Mori', characterKey: 'kaito-mori' } } });
    const kaito = context.find(entity => entity.name === 'Kaito Mori');
    assert.deepEqual(kaito.aliases, ['Kai', 'Mori']);
    assert.deepEqual(kaito.sourceKeys, ['source-a', 'legacy-a']);
    assert.deepEqual(kaito.icaKeys, ['ica-character-7', 'kaito-mori']);
    assert.ok(context.some(entity => entity.name === 'Julian Cross' && entity.sourceKeys.includes('source-b')));
});

test('live extraction consumes the canonical identity context and separate title metadata', () => {
    assert.match(indexSource, /buildWorkspaceIdentityContext\(getChatMemory\(\), getInlineAvatarSettings\(\)\)/);
    assert.match(indexSource, /character_card_title \(metadata only, never an entity\)/);
    assert.match(indexSource, /scenario_title \(metadata only, never an entity\)/);
    assert.match(indexSource, /resolveIdentityReference\(w\.name, identityContext\.workspaceEntities\)/);
    assert.match(indexSource, /assessCharacterIdentityCandidate\(st\.character/);
});
