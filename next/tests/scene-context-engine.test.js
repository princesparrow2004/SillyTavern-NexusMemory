import test from 'node:test';
import assert from 'node:assert/strict';
import { SceneContextEngine, CharacterKnowledgeEngine } from '../src/application/scene/scene-context-engine.js';

test('name mentions and weak inferences never establish physical presence', () => {
    const engine = new SceneContextEngine({ now: () => 10 });
    const state = engine.createState({
        characterId: 'ari',
        presence: 'present',
        physicalPresence: true,
        sourceEvidence: [{ kind: 'inference', messageId: 'm1' }],
    }, { validMessageIds: new Set(['m1']) });
    assert.equal(state.presence, 'unknown');
    assert.equal(state.physicalPresence, false);
});

test('explicit observed evidence can establish physical presence', () => {
    const engine = new SceneContextEngine({ now: () => 20 });
    const state = engine.createState({
        characterId: 'ari',
        presence: 'present',
        physicalPresence: true,
        location: 'archive',
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm1' }],
    }, { validMessageIds: new Set(['m1']) });
    const context = engine.buildContext([state], { characterRoster: [{ id: 'ari', name: 'Ari' }] });
    assert.equal(context.activeCharacterIds.has('ari'), true);
});

test('scene state rejects missing and out-of-snapshot evidence', () => {
    const engine = new SceneContextEngine();
    assert.throws(() => engine.createState({ characterId: 'ari', presence: 'remote' }), /evidence/);
    assert.throws(() => engine.createState({
        characterId: 'ari', presence: 'remote',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'missing' }],
    }, { validMessageIds: new Set(['m1']) }), /outside the current transcript/);
});

test('scene context uses the latest state and keeps remote characters separate', () => {
    const engine = new SceneContextEngine();
    const context = engine.buildContext([
        { characterId: 'ari', presence: 'present', physicalPresence: true, observedAt: 1 },
        { characterId: 'ari', presence: 'departed', physicalPresence: false, observedAt: 2 },
        { characterId: 'mira', presence: 'remote', physicalPresence: false, observedAt: 3 },
    ], { characterRoster: [{ id: 'ari' }, { id: 'mira' }] });
    assert.equal(context.activeCharacterIds.has('ari'), false);
    assert.equal(context.remoteCharacterIds.has('mira'), true);
});

test('knowledge exposure adds only the explicitly exposed audience', () => {
    const engine = new CharacterKnowledgeEngine({ now: () => 50 });
    const record = {
        id: 'secret-1',
        knowledge: { visibility: 'unknown', knownBy: [], notKnownBy: [], evidenceIds: [] },
        metadata: {},
    };
    const updated = engine.recordExposure(record, {
        sourceMessageId: 'm2',
        exposedCharacterIds: ['ari'],
        exposureType: 'communicated',
    });
    assert.equal(updated.knowledge.visibility, 'character-specific');
    assert.deepEqual(updated.knowledge.knownBy, ['ari']);
    assert.deepEqual(record.knowledge.knownBy, []);
});

test('knowledge can be restricted to an explicit audience without broadening it', () => {
    const engine = new CharacterKnowledgeEngine();
    const updated = engine.restrictToExplicitAudience({
        knowledge: { visibility: 'character-specific', knownBy: ['ari', 'mira'], notKnownBy: ['jo'], evidenceIds: [] },
    }, ['ari'], { messageId: 'm3' });
    assert.deepEqual(updated.knowledge.knownBy, ['ari']);
    assert.deepEqual(updated.knowledge.notKnownBy, ['jo']);
    assert.deepEqual(updated.knowledge.evidenceIds, ['m3']);
});
