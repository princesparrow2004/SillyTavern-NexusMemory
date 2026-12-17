import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
    getRecordById,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { buildEvidence } from '../ingestion/evidence.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import {
    createSceneModule,
    SceneEngine,
    PRESENCE_STATES,
    classifyPresenceFromEvidence,
} from '../scene/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'scene-test', level: 'silent' });

async function createServices() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    await kernel.boot();
    return {
        kernel,
        canonical: kernel.getService('domain.canonical'),
        identity: kernel.getService('domain.identity'),
        epistemic: kernel.getService('epistemic.service'),
        temporal: kernel.getService('temporal.service'),
        scene: kernel.getService('scene.service'),
    };
}

function makeEvidence(messageId, excerpt, { kind = 'direct_statement', speaker = 'Narrator', timestamp = null } = {}) {
    return buildEvidence({
        kind,
        messageId,
        messageIndex: 0,
        chatId: 'scene-chat',
        speaker,
        timestamp,
        excerpt,
        confidence: 0.8,
        messageRevision: 1,
        contentHash: '',
        swipeId: null,
        isUser: false,
        isSystem: false,
    });
}

function makeSecretRecord(canonical, id, fact, evidence) {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
        knowledgeState: 'known',
        truthStatus: 'unknown',
        sourceEvidence: [evidence],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact,
                normalizedFact: fact.toLowerCase(),
                knownBy: [],
                unknownTo: [],
                knownByIds: [],
                unknownToIds: [],
                characterStates: {},
                disclosureHistory: [],
            },
            epistemic: {
                kind: 'direct_statement',
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: ['direct_statement'],
            },
        },
    }, { now: NOW });
}

test('presence classification distinguishes physical presence from mentions and other states', async () => {
    const { kernel, identity, scene } = await createServices();
    assert.deepEqual([...PRESENCE_STATES], [
        'physically_present',
        'remotely_communicating',
        'mentioned',
        'remembered',
        'expected',
        'departed',
        'unknown',
    ]);
    assert.equal(classifyPresenceFromEvidence({ text: 'Alice stands in the tavern.' }), 'physically_present');
    assert.equal(classifyPresenceFromEvidence({ text: 'Alice mentioned Bob.' }), 'mentioned');
    assert.equal(classifyPresenceFromEvidence({ text: 'Bob left the tavern.' }), 'departed');
    assert.equal(classifyPresenceFromEvidence({ text: 'Bob is expected to arrive.' }), 'expected');
    assert.equal(classifyPresenceFromEvidence({ text: 'Bob remembered the tavern.' }), 'remembered');
    assert.equal(classifyPresenceFromEvidence({ text: 'Bob speaks through a scrying mirror.' }), 'remotely_communicating');
    assert.equal(classifyPresenceFromEvidence({ text: 'Bob' }), 'unknown');
    assert.equal(classifyPresenceFromEvidence({ text: 'Earlier, Bob was in the tavern.', retrospective: true }), 'remembered');

    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-mention' }, records: [alice, bob, tavern] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-mention',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_start', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const sceneId = started.scene.id;
    assert.equal(scene.getScenePresence(started.scene, alice.id).presence, 'physically_present');
    assert.equal(scene.getScenePresence(started.scene, alice.id).present, true);
    const mentioned = scene.recordMention(doc, {
        sceneId,
        character: bob.id,
        evidence: makeEvidence('m_mention', 'Alice mentioned Bob while talking.'),
        now: NOW + 1000,
    });
    doc = mentioned.doc;
    assert.equal(scene.getScenePresence(mentioned.scene, bob.id).presence, 'mentioned');
    assert.equal(scene.getScenePresence(mentioned.scene, bob.id).present, false);
    assert.deepEqual(mentioned.scene.participants, [alice.id]);
    assert.equal(scene.getSceneParticipants(mentioned.scene, { presence: 'physically_present' }).length, 1);
    const inferredMention = scene.recordPresence(doc, {
        sceneId,
        character: bob.id,
        evidence: makeEvidence('m_mention2', "Bob's name was mentioned in the hall."),
        now: NOW + 2000,
    });
    assert.equal(inferredMention.participant.presence, 'mentioned');
    assert.equal(inferredMention.participant.present, false);
    assert.equal(validateCanonicalDocument(inferredMention.doc).ok, true);
    await kernel.dispose();
});

test('scene transitions end the previous scene and do not carry departed participants', async () => {
    const { kernel, identity, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    const market = identity.createEntity({ name: 'The Market', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-transition' }, records: [alice, bob, tavern, market] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-transition',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id, bob.id],
        evidence: makeEvidence('m_start', 'Alice and Bob stand in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const transitioned = scene.transitionScene(doc, {
        chatId: 'scene-transition',
        locationId: market.id,
        locationName: 'The Market',
        participants: [alice.id],
        evidence: makeEvidence('m_transition', 'Alice leaves the tavern and arrives at the market; Bob stays behind.'),
        storyTime: '2020-01-01T11:00:00Z',
        reason: 'location change',
        now: NOW + 1000,
    });
    doc = transitioned.doc;
    assert.equal(transitioned.previousScene.extensions.scene.status, 'ended');
    assert.equal(transitioned.previousScene.extensions.scene.endedAt.value, '2020-01-01T11:00:00.000Z');
    assert.equal(transitioned.previousScene.extensions.scene.transitions.length, 1);
    assert.equal(transitioned.previousScene.extensions.scene.transitions[0].type, 'scene_transition');
    assert.equal(scene.getScenePresence(transitioned.previousScene, bob.id).presence, 'departed');
    assert.equal(scene.getScenePresence(transitioned.previousScene, bob.id).present, false);
    assert.equal(scene.getScenePresence(transitioned.previousScene, bob.id).exitedAt.value, '2020-01-01T11:00:00.000Z');
    assert.equal(scene.getScenePresence(transitioned.scene, alice.id).presence, 'physically_present');
    assert.equal(scene.getScenePresence(transitioned.scene, bob.id).presence, 'unknown');
    assert.equal(scene.getScenePresence(transitioned.scene, bob.id).present, false);
    assert.deepEqual(transitioned.scene.participants, [alice.id]);
    assert.equal(scene.getCurrentScene(doc).id, transitioned.scene.id);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('characters can enter midway through a scene', async () => {
    const { kernel, identity, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-entry' }, records: [alice, bob, tavern] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-entry',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_start', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const entered = scene.recordEntry(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        evidence: makeEvidence('m_entry', 'Bob enters the tavern.'),
        storyTime: '2020-01-01T10:05:00Z',
        now: NOW + 1000,
    });
    doc = entered.doc;
    const bobState = scene.getScenePresence(entered.scene, bob.id);
    assert.equal(bobState.presence, 'physically_present');
    assert.equal(bobState.present, true);
    assert.equal(bobState.enteredAt.value, '2020-01-01T10:05:00.000Z');
    assert.equal(bobState.history.some(entry => entry.action === 'entered'), true);
    assert.equal(entered.scene.participants.includes(bob.id), true);
    assert.equal(scene.getSceneParticipants(entered.scene, { presence: 'physically_present' }).length, 2);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('off-screen characters remain non-participants and ambiguous references are not added', async () => {
    const { kernel, identity, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const twinA = identity.createEntity({ name: 'Twin', description: 'A man and guard' }, { now: NOW });
    const twinB = identity.createEntity({ name: 'Twin', description: 'A woman and spy' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-offscreen' }, records: [alice, bob, twinA, twinB, tavern] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-offscreen',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_start', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const mentioned = scene.recordMention(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        evidence: makeEvidence('m_mention', 'Alice mentioned Bob, who is far away.'),
        now: NOW + 1000,
    });
    doc = mentioned.doc;
    assert.equal(scene.getScenePresence(mentioned.scene, bob.id).presence, 'mentioned');
    assert.equal(mentioned.scene.participants.includes(bob.id), false);
    const expected = scene.recordExpected(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        evidence: makeEvidence('m_expected', 'Bob is expected to arrive later.'),
        now: NOW + 2000,
    });
    doc = expected.doc;
    assert.equal(scene.getScenePresence(expected.scene, bob.id).presence, 'expected');
    assert.equal(expected.scene.participants.includes(bob.id), false);
    const ambiguous = scene.resolveSceneReference(doc, 'Twin');
    assert.equal(ambiguous.status, 'ambiguous');
    assert.equal(ambiguous.candidates.length, 2);
    assert.equal(ambiguous.presence, 'unknown');
    assert.equal(expected.scene.participants.includes(twinA.id), false);
    assert.equal(expected.scene.participants.includes(twinB.id), false);
    const resolved = scene.resolveSceneReference(doc, 'Alice');
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.entityId, alice.id);
    const offscreenKnowledge = scene.recordObservationKnowledge(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        recordId: 'kc_any',
        evidence: makeEvidence('m_off', 'Bob hears a rumour from afar.'),
        heard: true,
        now: NOW + 3000,
    });
    assert.equal(offscreenKnowledge.granted, false);
    assert.match(offscreenKnowledge.reason, /presence:(mentioned|expected)/);
    await kernel.dispose();
});

test('physical presence does not imply observation and knowledge is not leaked', async () => {
    const { kernel, identity, canonical, epistemic, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const chamber = identity.createEntity({ name: 'The Ritual Chamber', entityType: 'Location' }, { now: NOW });
    const secret = makeSecretRecord(canonical, 'kc_ritual', 'The ritual opens the gate', makeEvidence('m_secret', 'The ritual opens the gate'));
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-observation' }, records: [alice, bob, chamber, secret] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-observation',
        locationId: chamber.id,
        locationName: 'The Ritual Chamber',
        participants: [alice.id, bob.id],
        evidence: makeEvidence('m_start', 'Alice and Bob stand in the ritual chamber.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), alice.id, doc).knows, false);
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), bob.id, doc).knows, false);
    const boundary = scene.recordObservationBoundary(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        canObserve: false,
        canHear: false,
        visibility: 'blocked',
        distance: 'same_location',
        barriers: ['pillar'],
        context: 'Bob stands behind a pillar',
        evidence: makeEvidence('m_obs', 'Bob stands behind a pillar and cannot see or hear the ritual.'),
        now: NOW + 1000,
    });
    doc = boundary.doc;
    const bobObservation = scene.canCharacterObserve(boundary.scene, bob.id);
    assert.equal(bobObservation.canObserve, false);
    assert.equal(bobObservation.canHear, false);
    assert.equal(bobObservation.visibility, 'blocked');
    assert.deepEqual(bobObservation.barriers, ['pillar']);
    const bobNoEvidence = scene.recordObservationKnowledge(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        recordId: secret.id,
        evidence: makeEvidence('m_bob1', 'Bob stands behind the pillar.'),
        now: NOW + 2000,
    });
    assert.equal(bobNoEvidence.granted, false);
    assert.equal(bobNoEvidence.reason, 'no observation evidence');
    const bobBlocked = scene.recordObservationKnowledge(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        recordId: secret.id,
        evidence: makeEvidence('m_bob2', 'Bob tries to see the ritual but cannot.'),
        observed: true,
        now: NOW + 3000,
    });
    assert.equal(bobBlocked.granted, false);
    assert.equal(bobBlocked.reason, 'observation blocked');
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), bob.id, doc).knows, false);
    const aliceObserved = scene.recordObservationKnowledge(doc, {
        sceneId: started.scene.id,
        character: alice.id,
        recordId: secret.id,
        evidence: makeEvidence('m_alice', 'Alice watches the ritual and sees the secret.'),
        observed: true,
        storyTime: '2020-01-01T10:10:00Z',
        now: NOW + 4000,
    });
    assert.equal(aliceObserved.granted, true);
    doc = aliceObserved.doc;
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), alice.id, doc).knows, true);
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), bob.id, doc).knows, false);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('remote communication is not physical presence but can support evidence-backed knowledge', async () => {
    const { kernel, identity, canonical, epistemic, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    const secret = makeSecretRecord(canonical, 'kc_remote', 'The gate is open', makeEvidence('m_secret', 'The gate is open'));
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-remote' }, records: [alice, bob, tavern, secret] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-remote',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_start', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const remote = scene.recordRemoteCommunication(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        channel: 'scrying',
        evidence: makeEvidence('m_remote', 'Bob speaks to Alice through a scrying mirror.'),
        now: NOW + 1000,
    });
    doc = remote.doc;
    const bobState = scene.getScenePresence(remote.scene, bob.id);
    assert.equal(bobState.presence, 'remotely_communicating');
    assert.equal(bobState.present, false);
    assert.equal(bobState.observation.distance, 'remote');
    assert.equal(bobState.observation.canObserve, false);
    assert.equal(bobState.observation.barriers.includes('remote'), true);
    assert.equal(remote.scene.participants.includes(bob.id), false);
    assert.equal(scene.getSceneParticipants(remote.scene, { presence: 'physically_present' }).length, 1);
    const heard = scene.recordObservationKnowledge(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        recordId: secret.id,
        evidence: makeEvidence('m_heard', 'Bob hears Alice through the scrying mirror.'),
        heard: true,
        now: NOW + 2000,
    });
    assert.equal(heard.granted, true);
    doc = heard.doc;
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), bob.id, doc).knows, true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('simultaneous and overlapping scenes are tracked without forcing order', async () => {
    const { kernel, identity, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    const market = identity.createEntity({ name: 'The Market', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-simultaneous' }, records: [alice, bob, tavern, market] }, { now: NOW });
    const first = scene.startScene(doc, {
        chatId: 'scene-simultaneous',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_s1', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = first.doc;
    const endedFirst = scene.endScene(doc, {
        sceneId: first.scene.id,
        evidence: makeEvidence('m_s1_end', 'The tavern scene ends.'),
        storyTime: '2020-01-01T11:00:00Z',
        now: NOW + 1000,
    });
    doc = endedFirst.doc;
    const second = scene.startScene(doc, {
        chatId: 'scene-simultaneous',
        locationId: market.id,
        locationName: 'The Market',
        participants: [bob.id],
        evidence: makeEvidence('m_s2', 'Bob stands in the market.'),
        storyTime: '2020-01-01T10:30:00Z',
        now: NOW + 2000,
    });
    doc = second.doc;
    const endedSecond = scene.endScene(doc, {
        sceneId: second.scene.id,
        evidence: makeEvidence('m_s2_end', 'The market scene ends.'),
        storyTime: '2020-01-01T11:30:00Z',
        now: NOW + 3000,
    });
    doc = endedSecond.doc;
    const overlap = scene.getOverlappingScenes(doc, first.scene.id);
    assert.equal(overlap.overlapping.some(item => item.sceneId === second.scene.id && item.relation === 'overlaps'), true);
    const timeline = scene.getSceneTimeline(doc, { chatId: 'scene-simultaneous' });
    assert.equal(timeline.entries.length, 2);
    assert.equal(timeline.entries.every(entry => entry.status === 'ended'), true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('retrospective narration does not make past presence current', async () => {
    const { kernel, identity, scene } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location' }, { now: NOW });
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-retro' }, records: [alice, bob, tavern] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-retro',
        locationId: tavern.id,
        locationName: 'The Tavern',
        participants: [alice.id],
        evidence: makeEvidence('m_start', 'Alice stands in the tavern.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    const retrospective = scene.recordPresence(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        retrospective: true,
        evidence: makeEvidence('m_retro', 'Earlier, Bob was in the tavern.'),
        storyTime: '2019-12-31T20:00:00Z',
        now: NOW + 1000,
    });
    doc = retrospective.doc;
    assert.equal(retrospective.participant.presence, 'remembered');
    assert.equal(retrospective.participant.present, false);
    assert.equal(retrospective.scene.participants.includes(bob.id), false);
    const explicitRetrospective = scene.recordPresence(doc, {
        sceneId: started.scene.id,
        character: bob.id,
        presence: 'physically_present',
        retrospective: true,
        evidence: makeEvidence('m_retro2', 'Earlier, Bob stood in the tavern.'),
        storyTime: '2019-12-31T20:05:00Z',
        now: NOW + 2000,
    });
    assert.equal(explicitRetrospective.participant.presence, 'remembered');
    assert.equal(explicitRetrospective.participant.present, false);
    assert.equal(validateCanonicalDocument(explicitRetrospective.doc).ok, true);
    await kernel.dispose();
});

test('large casts and multiple locations remain incremental and duplicate-free', async () => {
    const { kernel, identity, scene } = await createServices();
    const characters = Array.from({ length: 100 }, (_, i) => identity.createEntity({ name: `Character${i}`, description: 'A person and citizen' }, { now: NOW }));
    const locations = Array.from({ length: 5 }, (_, i) => identity.createEntity({ name: `Location${i}`, entityType: 'Location' }, { now: NOW }));
    let doc = createCanonicalDocument({ metadata: { chatId: 'scene-large' }, records: [...characters, ...locations] }, { now: NOW });
    const started = scene.startScene(doc, {
        chatId: 'scene-large',
        locationId: locations[0].id,
        locationName: 'Location0',
        participants: characters.slice(0, 20).map(character => character.id),
        evidence: makeEvidence('m_large_start', 'Twenty characters stand in the hall.'),
        storyTime: '2020-01-01T10:00:00Z',
        now: NOW,
    });
    doc = started.doc;
    assert.equal(scene.getSceneParticipants(started.scene, { presence: 'physically_present' }).length, 20);
    for (let i = 20; i < 30; i++) {
        doc = scene.recordEntry(doc, {
            sceneId: started.scene.id,
            character: characters[i].id,
            evidence: makeEvidence(`m_entry_${i}`, `Character${i} enters the hall.`),
            storyTime: '2020-01-01T10:05:00Z',
            now: NOW + i,
        }).doc;
    }
    for (let i = 0; i < 5; i++) {
        doc = scene.recordExit(doc, {
            sceneId: started.scene.id,
            character: characters[i].id,
            evidence: makeEvidence(`m_exit_${i}`, `Character${i} leaves the hall.`),
            storyTime: '2020-01-01T10:10:00Z',
            now: NOW + 100 + i,
        }).doc;
    }
    for (let i = 30; i < 35; i++) {
        doc = scene.recordMention(doc, {
            sceneId: started.scene.id,
            character: characters[i].id,
            evidence: makeEvidence(`m_mention_${i}`, `Character${i} is mentioned in the hall.`),
            now: NOW + 200 + i,
        }).doc;
    }
    for (let i = 35; i < 40; i++) {
        doc = scene.recordRemoteCommunication(doc, {
            sceneId: started.scene.id,
            character: characters[i].id,
            evidence: makeEvidence(`m_remote_${i}`, `Character${i} speaks through a scrying mirror.`),
            now: NOW + 300 + i,
        }).doc;
    }
    const current = scene.getScene(doc, started.scene.id);
    assert.equal(scene.getSceneParticipants(current, { presence: 'physically_present' }).length, 25);
    assert.equal(current.participants.length, 25);
    const transitioned = scene.transitionScene(doc, {
        chatId: 'scene-large',
        locationId: locations[1].id,
        locationName: 'Location1',
        participants: characters.slice(20, 30).map(character => character.id),
        evidence: makeEvidence('m_large_transition', 'The group arrives at the market.'),
        storyTime: '2020-01-01T11:00:00Z',
        now: NOW + 1000,
    });
    doc = transitioned.doc;
    assert.equal(scene.listScenes(doc, { chatId: 'scene-large' }).length, 2);
    assert.equal(transitioned.previousScene.extensions.scene.status, 'ended');
    assert.equal(scene.getSceneParticipants(transitioned.previousScene, { presence: 'physically_present' }).length, 10);
    assert.equal(scene.getSceneParticipants(transitioned.scene, { presence: 'physically_present' }).length, 10);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('scene module registers its service in the kernel', async () => {
    const { kernel, scene } = await createServices();
    assert.equal(scene instanceof SceneEngine, true);
    assert.equal(typeof scene.startScene, 'function');
    assert.equal(typeof scene.transitionScene, 'function');
    assert.equal(typeof scene.recordPresence, 'function');
    assert.equal(typeof scene.recordObservationKnowledge, 'function');
    assert.equal(typeof scene.getOverlappingScenes, 'function');
    await kernel.dispose();
});
