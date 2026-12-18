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
    assert.equal(resolveIdentityReference({ name: 'Kaito Mori', sourceKeys: ['zip-a:character-1'] }, entities).status, 'resolved');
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
    assert.match(indexSource, /resolveIdentityReference\(\{ name: w\.name, sourceKeys, icaKeys \}, identityContext\.workspaceEntities\)/);
    assert.match(indexSource, /assessCharacterIdentityCandidate\(st\.character/);
});

test('same-name imported ZIP entities with different source keys remain distinct', () => {
    const context = buildWorkspaceIdentityContext({
        tiers: { wiki: [
            { category: 'Entity', name: 'House Sisodia', sourceRecordKeys: ['zip-one:entity-4'] },
            { category: 'Entity', name: 'House Sisodia', sourceRecordKeys: ['zip-two:entity-9'] },
        ] },
    });
    assert.equal(context.filter(entity => entity.name === 'House Sisodia').length, 2);
    assert.equal(resolveIdentityReference('House Sisodia', context).status, 'ambiguous');
    assert.equal(resolveIdentityReference({ name: 'House Sisodia', sourceKeys: ['zip-one:entity-4'] }, context).entity.sourceKeys[0], 'zip-one:entity-4');
    assert.equal(resolveIdentityReference({ name: 'House Sisodia', sourceKeys: ['zip-missing:entity-1'] }, context).status, 'ambiguous');
    assert.equal(resolveIdentityReference({ name: 'Mori', sourceKeys: ['unknown-source'] }, context).status, 'unresolved');
});

test('same-name records with matching stable keys consolidate and preserve aliases', () => {
    const context = buildWorkspaceIdentityContext({
        tiers: { wiki: [
            { category: 'Entity', name: 'Celeste Rothwell', aliases: ['Celeste'], sourceRecordKeys: ['scenario:char-2'] },
            { category: 'Entity', name: 'Celeste Rothwell', aliases: ['C. Rothwell'], sourceRecordKeys: ['scenario:char-2'] },
        ] },
    });
    assert.equal(context.length, 1);
    assert.deepEqual(context[0].aliases, ['Celeste', 'C. Rothwell']);
});

test('reconciliation retains stable identity provenance and refuses fuzzy merges across conflicting source keys', () => {
    assert.match(indexSource, /hasConflictingCanonicalIdentity/);
    assert.match(indexSource, /identityAmbiguous \? null : findReconcileMatch/);
    assert.match(indexSource, /sourceRecordKeys: candidate\.meta\?\.sourceRecordKeys/);
    assert.match(indexSource, /icaCharacterKeys: candidate\.meta\?\.icaCharacterKeys/);
    assert.match(indexSource, /Resolve pronouns across adjacent messages only when the antecedent is unique/);
});

test('ambiguous same-name character candidates are retained without auto-merging', () => {
    assert.match(indexSource, /identityAmbiguous/);
    assert.match(indexSource, /identityAmbiguous\s*\?/);
    assert.match(indexSource, /!candidate\.meta\?\.identityAmbiguous/);
});

test('shared ICA identity key prevents a false conflict between different source-record keys', () => {
    const context = buildWorkspaceIdentityContext({
        tiers: { wiki: [
            { category: 'Entity', name: 'Celeste Rothwell', sourceRecordKeys: ['zip-a:4'], icaCharacterKeys: ['ica-celeste'] },
            { category: 'Entity', name: 'Celeste Rothwell', sourceRecordKeys: ['zip-b:9'], icaCharacterKeys: ['ica-celeste'] },
        ] },
    });
    assert.equal(context.length, 1);
    assert.equal(context[0].sourceKeys.length, 2);
    assert.deepEqual(context[0].icaKeys, ['ica-celeste']);
});
