import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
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
import {
    createTemporalModule,
    TemporalEngine,
    TEMPORAL_DIMENSIONS,
    TEMPORAL_RELATIONS,
    STATE_PERSISTENCE,
    parseStoryTimestamp,
    parseTemporalRange,
} from '../temporal/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'temporal-test', level: 'silent' });

async function createServices() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    await kernel.boot();
    return {
        kernel,
        canonical: kernel.getService('domain.canonical'),
        identity: kernel.getService('domain.identity'),
        epistemic: kernel.getService('epistemic.service'),
        temporal: kernel.getService('temporal.service'),
    };
}

function makeEvidence(messageId, excerpt, { kind = 'direct_statement', speaker = 'Narrator', timestamp = null } = {}) {
    return buildEvidence({
        kind,
        messageId,
        messageIndex: 0,
        chatId: 'temporal-chat',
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

function makeEvent(canonical, id, title, extra = {}) {
    return createRecord('event', {
        id,
        title,
        description: title,
        sourceEvidence: [makeEvidence(`m_${id}`, title)],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
        ...extra,
    }, { now: NOW });
}

function makeState(canonical, id, subjectId, value, extra = {}) {
    return createRecord('state', {
        id,
        subjectId,
        stateType: 'status',
        value,
        description: `State: ${value}`,
        sourceEvidence: [makeEvidence(`m_${id}`, `State ${value}`)],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
        ...extra,
    }, { now: NOW });
}

test('temporal dimensions separate event, observation, record creation and knowledge acquisition time', async () => {
    const { kernel, canonical, identity, temporal } = await createServices();
    assert.deepEqual([...TEMPORAL_DIMENSIONS], [
        'event_time',
        'observation_time',
        'record_creation_time',
        'knowledge_acquisition_time',
    ]);
    const event = makeEvent(canonical, 'evt_dim', 'The battle', {
        occurredAt: '2020-05-01',
        sourceEvidence: [makeEvidence('m_dim', 'The battle happened', { timestamp: '2020-05-02T10:00:00Z' })],
    });
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const secret = createRecord('knowledge_claim', {
        id: 'kc_dim',
        claim: 'The king is a doppelganger',
        sourceEvidence: [makeEvidence('m_secret', 'Elena knows the secret')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact: 'The king is a doppelganger',
                knownBy: ['Elena'],
                unknownTo: [],
                characterStates: {
                    [elena.id]: {
                        characterId: elena.id,
                        characterName: 'Elena',
                        knows: true,
                        acquisition: {
                            method: 'disclosure',
                            storyTime: '2020-05-03',
                            recordedAt: '2026-01-01T00:00:00.000Z',
                            timestamp: '2026-01-01T00:00:00.000Z',
                        },
                    },
                },
            },
        },
    }, { now: NOW });
    let doc = createCanonicalDocument({ records: [event, elena, secret] }, { now: NOW });
    const eventDimensions = temporal.getTemporalDimensions(event);
    assert.equal(eventDimensions.eventTime.status, 'known');
    assert.equal(eventDimensions.eventTime.value, '2020-05-01');
    assert.equal(eventDimensions.eventTime.precision, 'day');
    assert.equal(eventDimensions.observationTime.value, '2020-05-02T10:00:00.000Z');
    assert.equal(eventDimensions.observationTime.source, 'evidence');
    assert.equal(eventDimensions.recordCreationTime.value, '2026-01-01T00:00:00.000Z');
    assert.equal(eventDimensions.recordCreationTime.systemBookkeeping, true);
    assert.notEqual(eventDimensions.eventTime.value, eventDimensions.recordCreationTime.value);
    assert.notEqual(eventDimensions.observationTime.value, eventDimensions.recordCreationTime.value);
    assert.deepEqual(eventDimensions.knowledgeAcquisitionTimes, []);

    const secretDimensions = temporal.getTemporalDimensions(secret);
    assert.equal(secretDimensions.knowledgeAcquisitionTimes.length, 1);
    assert.equal(secretDimensions.knowledgeAcquisitionTimes[0].storyTime.value, '2020-05-03');
    assert.equal(secretDimensions.knowledgeAcquisitionTimes[0].recordedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(secretDimensions.knowledgeAcquisitionTimes[0].systemBookkeeping, true);
    assert.notEqual(secretDimensions.knowledgeAcquisitionTimes[0].storyTime.value, secretDimensions.knowledgeAcquisitionTimes[0].recordedAt);

    const updated = temporal.setKnowledgeAcquisitionTime(doc, {
        recordId: secret.id,
        character: elena.id,
        storyTime: '2020-05-04',
        evidence: makeEvidence('m_acq', 'Elena learns the secret on the fourth'),
        now: NOW + 1000,
    });
    doc = updated.doc;
    const after = temporal.getTemporalDimensions(getRecordById(doc, secret.id));
    assert.equal(after.knowledgeAcquisitionTimes[0].storyTime.value, '2020-05-04');
    assert.equal(after.knowledgeAcquisitionTimes[0].recordedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('timestamp handling preserves unknown, approximate and invalid values without inventing dates', async () => {
    const { kernel, canonical, temporal } = await createServices();
    assert.equal(parseStoryTimestamp(null).status, 'unknown');
    assert.equal(parseStoryTimestamp('').status, 'unknown');
    assert.equal(parseStoryTimestamp('   ').status, 'unknown');
    const approximate = parseStoryTimestamp('~1200');
    assert.equal(approximate.status, 'approximate');
    assert.equal(approximate.value, '1200');
    assert.equal(approximate.precision, 'year');
    assert.equal(approximate.approximate, true);
    assert.equal(parseStoryTimestamp('circa 1200').status, 'approximate');
    assert.equal(parseStoryTimestamp('2020-05-01').precision, 'day');
    assert.equal(parseStoryTimestamp('2020-05-01T12:30:00Z').precision, 'exact');
    assert.equal(parseStoryTimestamp('not a date').status, 'invalid');
    assert.equal(parseStoryTimestamp(1767225600000).status, 'invalid');
    assert.equal(parseStoryTimestamp(1200).precision, 'year');
    const relative = parseStoryTimestamp('3 days ago', { referenceTime: '2020-05-04T00:00:00Z' });
    assert.equal(relative.status, 'approximate');
    assert.equal(relative.value, '2020-05-01T00:00:00.000Z');
    assert.equal(relative.reason, 'relative-to-reference');
    const relativeUnknown = parseStoryTimestamp('3 days ago');
    assert.equal(relativeUnknown.status, 'unknown');
    assert.equal(relativeUnknown.precision, 'relative');
    assert.equal(relativeUnknown.approximate, true);
    assert.equal(relativeUnknown.reason, 'relative-without-reference');
    const range = parseTemporalRange({ from: '2020-01-01', to: '2020-03-01' });
    assert.equal(range.status, 'known');
    assert.equal(range.from.value, '2020-01-01');
    assert.equal(range.to.value, '2020-03-01');

    const event = makeEvent(canonical, 'evt_ts', 'Undated event');
    let doc = createCanonicalDocument({ records: [event] }, { now: NOW });
    assert.equal(temporal.getTemporalDimensions(event).eventTime.status, 'unknown');
    assert.throws(() => temporal.setRecordTemporal(doc, {
        recordId: event.id,
        eventTime: 'not a date',
        now: NOW,
    }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    const quarantined = temporal.setRecordTemporal(doc, {
        recordId: event.id,
        eventTime: 'not a date',
        onInvalid: 'quarantine',
        now: NOW,
    });
    assert.equal(quarantined.quarantined, true);
    assert.equal(quarantined.record.lifecycle.status, 'quarantined');
    assert.equal(quarantined.record.extensions.temporal.invalidTimestamps.length, 1);
    assert.equal(validateCanonicalDocument(quarantined.doc).ok, true);

    const valid = temporal.setRecordTemporal(doc, {
        recordId: event.id,
        eventTime: '2020-05-01',
        observationTime: '2020-05-02T10:00:00Z',
        now: NOW,
    });
    assert.equal(valid.record.occurredAt, '2020-05-01');
    assert.equal(valid.record.extensions.temporal.eventTime.value, '2020-05-01');
    assert.equal(valid.record.extensions.temporal.observationTime.value, '2020-05-02T10:00:00.000Z');
    await kernel.dispose();
});

test('chronological reasoning handles before, after, during, overlap, approximate and explicit ordering', async () => {
    const { kernel, canonical, temporal } = await createServices();
    const A = makeEvent(canonical, 'evt_a', 'A', { occurredAt: '2020-01-01' });
    const B = makeEvent(canonical, 'evt_b', 'B', { occurredAt: '2020-02-01' });
    const C = makeEvent(canonical, 'evt_c', 'C', { occurredAt: '2020-01-15' });
    const D = makeEvent(canonical, 'evt_d', 'D', { temporalValidity: { from: '2020-01-01', to: '2020-03-01' } });
    const E = makeEvent(canonical, 'evt_e', 'E', { temporalValidity: { from: '2020-02-01', to: '2020-04-01' } });
    const F = makeEvent(canonical, 'evt_f', 'F', { occurredAt: '2020-01-01' });
    const G = makeEvent(canonical, 'evt_g', 'G');
    const H = makeEvent(canonical, 'evt_h', 'H', { occurredAt: '~2020' });
    const I = makeEvent(canonical, 'evt_i', 'I', { occurredAt: '2020-06-01' });
    const X = makeEvent(canonical, 'evt_x', 'X');
    const Y = makeEvent(canonical, 'evt_y', 'Y');
    let doc = createCanonicalDocument({ records: [A, B, C, D, E, F, G, H, I, X, Y] }, { now: NOW });
    assert.equal(temporal.compareRecords(doc, A.id, B.id).relation, 'before');
    assert.equal(temporal.compareRecords(doc, B.id, A.id).relation, 'after');
    assert.equal(temporal.compareRecords(doc, C.id, D.id).relation, 'during');
    assert.equal(temporal.compareRecords(doc, D.id, E.id).relation, 'overlaps');
    assert.equal(temporal.compareRecords(doc, A.id, F.id).relation, 'same_time');
    assert.equal(temporal.compareRecords(doc, A.id, G.id).relation, 'unknown');
    const approximate = temporal.compareRecords(doc, H.id, I.id);
    assert.equal(approximate.relation, 'unknown');
    assert.equal(approximate.uncertain, true);
    assert.match(approximate.reason, /approximate/);

    const relation = temporal.addTemporalRelation(doc, {
        fromRecordId: X.id,
        toRecordId: Y.id,
        relation: 'before',
        evidence: makeEvidence('m_rel', 'X happened before Y'),
        now: NOW,
    });
    doc = relation.doc;
    const explicit = temporal.compareRecords(doc, X.id, Y.id);
    assert.equal(explicit.relation, 'before');
    assert.equal(explicit.source, 'explicit');
    const ordered = temporal.orderRecords(doc, [Y.id, X.id]);
    assert.deepEqual(ordered.ordered, [X.id, Y.id]);
    assert.equal(ordered.conflicts.length, 0);

    const cycle = temporal.addTemporalRelation(doc, {
        fromRecordId: Y.id,
        toRecordId: X.id,
        relation: 'before',
        evidence: makeEvidence('m_rel2', 'Y happened before X'),
        now: NOW + 1000,
    });
    const cycleOrder = temporal.orderRecords(cycle.doc, [X.id, Y.id]);
    assert.equal(cycleOrder.conflicts.length, 1);
    assert.equal(cycleOrder.conflicts[0].type, 'cycle');
    await kernel.dispose();
});

test('conflicting temporal evidence is preserved, explained and corrected without losing history', async () => {
    const { kernel, canonical, temporal } = await createServices();
    const event = makeEvent(canonical, 'evt_conflict', 'Contested event', { occurredAt: '2020-01-01' });
    let doc = createCanonicalDocument({ records: [event] }, { now: NOW });
    const first = temporal.addTemporalEvidence(doc, {
        recordId: event.id,
        dimension: 'event_time',
        value: '2020-01-01',
        source: 'chronicle A',
        evidence: makeEvidence('m_a', 'Chronicle A dates the event to January'),
        now: NOW,
    });
    doc = first.doc;
    const second = temporal.addTemporalEvidence(doc, {
        recordId: event.id,
        dimension: 'event_time',
        value: '2020-02-01',
        source: 'chronicle B',
        evidence: makeEvidence('m_b', 'Chronicle B dates the event to February'),
        now: NOW + 1000,
    });
    doc = second.doc;
    const conflicts = temporal.getTemporalConflicts(doc, event.id);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].status, 'unresolved');
    assert.equal(conflicts[0].values.length, 2);
    assert.match(temporal.explainTemporalConflict(conflicts[0]), /2020-01-01/);
    assert.match(temporal.explainTemporalConflict(conflicts[0]), /2020-02-01/);
    assert.equal(temporal.getTemporalDimensions(getRecordById(doc, event.id)).status, 'conflict');
    assert.equal(temporal.getTemporalEvidence(getRecordById(doc, event.id)).length, 2);
    assert.equal(temporal.validateTimelineIntegrity(doc).ok, false);

    const resolved = temporal.resolveTemporalConflict(doc, {
        recordId: event.id,
        dimension: 'event_time',
        chosenValue: '2020-01-01',
        reason: 'older chronicle preferred',
        evidence: makeEvidence('m_resolve', 'The older chronicle is preferred'),
        now: NOW + 2000,
    });
    doc = resolved.doc;
    assert.equal(resolved.conflict.status, 'resolved');
    assert.equal(resolved.correction.previousValues.length, 2);
    assert.equal(temporal.getTemporalCorrections(getRecordById(doc, event.id)).length, 1);
    assert.equal(temporal.getTemporalDimensions(getRecordById(doc, event.id)).eventTime.value, '2020-01-01');
    assert.equal(temporal.getTemporalDimensions(getRecordById(doc, event.id)).status, 'known');

    const corrected = temporal.correctRecordTemporal(doc, {
        recordId: event.id,
        dimension: 'event_time',
        value: '2020-01-15',
        reason: 'timeline correction',
        evidence: makeEvidence('m_correct', 'The event was actually mid-January'),
        now: NOW + 3000,
    });
    doc = corrected.doc;
    const corrections = temporal.getTemporalCorrections(getRecordById(doc, event.id));
    assert.equal(corrections.length, 2);
    assert.equal(corrections[1].previous.value, '2020-01-01');
    assert.equal(corrections[1].chosenValue.value, '2020-01-15');
    assert.equal(temporal.getTemporalDimensions(getRecordById(doc, event.id)).eventTime.value, '2020-01-15');
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('temporary states expire only through explicit evidence or expiry conditions', async () => {
    const { kernel, canonical, identity, temporal } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight' }, { now: NOW });
    const state = makeState(canonical, 'st_poisoned', alice.id, 'poisoned');
    let doc = createCanonicalDocument({ records: [alice, state] }, { now: NOW });
    const persisted = temporal.setStatePersistence(doc, {
        recordId: state.id,
        persistence: 'temporary',
        expiryCondition: 'until cured',
        expiresAt: '2020-01-02',
        evidence: makeEvidence('m_state', 'Alice is poisoned until cured'),
        now: NOW,
    });
    doc = persisted.doc;
    assert.equal(persisted.statePersistence.persistence, 'temporary');
    assert.equal(persisted.statePersistence.expiryCondition, 'until cured');
    assert.equal(persisted.statePersistence.expiresAt.value, '2020-01-02');
    assert.equal(temporal.isStateCurrent(getRecordById(doc, state.id)).current, true);
    assert.throws(() => temporal.expireState(doc, { recordId: state.id, now: NOW + 1000 }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    const expired = temporal.expireState(doc, {
        recordId: state.id,
        reason: 'antidote administered',
        evidence: makeEvidence('m_cure', 'Alice drinks the antidote'),
        storyTime: '2020-01-03',
        now: NOW + 2000,
    });
    doc = expired.doc;
    const expiredRecord = getRecordById(doc, state.id);
    assert.equal(expiredRecord.lifecycle.status, 'expired');
    assert.equal(expiredRecord.extensions.temporal.statePersistence.expired, true);
    assert.equal(expiredRecord.extensions.temporal.statePersistence.expiredAt.value, '2020-01-03');
    assert.equal(temporal.isStateCurrent(expiredRecord).current, false);
    assert.equal(temporal.getStateHistory(expiredRecord).length >= 2, true);

    const neverTrue = makeState(canonical, 'st_never', alice.id, 'dead', { lifecycle: { status: 'disproved' } });
    assert.equal(temporal.isStateCurrent(neverTrue).current, false);
    assert.equal(temporal.isStateCurrent(neverTrue).reason, 'lifecycle:disproved');

    const fresh = makeState(canonical, 'st_fresh', alice.id, 'poisoned');
    doc = createCanonicalDocument({ records: [...doc.records, fresh] }, { now: NOW });
    const transitioned = temporal.transitionState(doc, {
        recordId: fresh.id,
        newValue: 'healthy',
        description: 'Alice is healthy again',
        reason: 'antidote',
        evidence: makeEvidence('m_transition', 'The antidote cures Alice'),
        storyTime: '2020-01-04',
        now: NOW + 3000,
    });
    doc = transitioned.doc;
    assert.equal(transitioned.previousRecord.lifecycle.status, 'expired');
    assert.equal(transitioned.newRecord.lifecycle.status, 'active');
    assert.equal(transitioned.newRecord.previousStateId, fresh.id);
    assert.equal(transitioned.newRecord.value, 'healthy');
    assert.equal(temporal.isStateCurrent(transitioned.previousRecord).current, false);
    assert.equal(temporal.isStateCurrent(transitioned.newRecord).current, true);
    assert.equal(temporal.getStateHistory(transitioned.previousRecord).some(entry => entry.action === 'transitioned'), true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('retrospective discoveries and knowledge chronology stay consistent without assuming awareness', async () => {
    const { kernel, canonical, identity, temporal } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const event = makeEvent(canonical, 'evt_retro', 'The hidden battle', { occurredAt: '2020-01-01' });
    const secret = createRecord('knowledge_claim', {
        id: 'kc_retro',
        claim: 'The hidden battle happened',
        sourceEvidence: [makeEvidence('m_retro', 'The hidden battle happened')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact: 'The hidden battle happened',
                knownBy: ['Elena'],
                unknownTo: ['Seraphine'],
                characterStates: {
                    [elena.id]: {
                        characterId: elena.id,
                        characterName: 'Elena',
                        knows: true,
                        acquisition: { method: 'investigation', storyTime: '2020-07-01', recordedAt: '2026-01-01T00:00:00.000Z' },
                    },
                },
            },
        },
    }, { now: NOW });
    let doc = createCanonicalDocument({ records: [elena, seraphine, event, secret] }, { now: NOW });
    const withObservation = temporal.setRecordTemporal(doc, {
        recordId: event.id,
        eventTime: '2020-01-01',
        observationTime: '2020-06-01',
        now: NOW,
    });
    doc = withObservation.doc;
    doc = temporal.setRecordTemporal(doc, {
        recordId: secret.id,
        eventTime: '2020-01-01',
        now: NOW,
    }).doc;
    const dimensions = temporal.getTemporalDimensions(getRecordById(doc, event.id));
    assert.equal(dimensions.eventTime.value, '2020-01-01');
    assert.equal(dimensions.observationTime.value, '2020-06-01');
    assert.equal(dimensions.recordCreationTime.value, '2026-01-01T00:00:00.000Z');
    assert.equal(dimensions.recordCreationTime.systemBookkeeping, true);

    const secretDimensions = temporal.getTemporalDimensions(getRecordById(doc, secret.id));
    assert.equal(secretDimensions.knowledgeAcquisitionTimes[0].storyTime.value, '2020-07-01');
    assert.equal(temporal.checkKnowledgeChronology(doc, secret.id, elena.id).ok, true);
    assert.equal(temporal.validateTimelineIntegrity(doc).ok, true);

    const elenaTimeline = temporal.getCharacterTimeline(doc, elena.id);
    assert.equal(elenaTimeline.some(entry => entry.recordId === secret.id), true);
    assert.equal(elenaTimeline.some(entry => entry.recordId === event.id), false);
    const seraphineTimeline = temporal.getCharacterTimeline(doc, seraphine.id);
    assert.equal(seraphineTimeline.length, 0);

    const badAcquisition = temporal.setKnowledgeAcquisitionTime(doc, {
        recordId: secret.id,
        character: elena.id,
        storyTime: '2019-12-01',
        evidence: makeEvidence('m_bad_acq', 'Elena somehow knew before the event'),
        now: NOW + 1000,
    });
    doc = badAcquisition.doc;
    const chronology = temporal.checkKnowledgeChronology(doc, secret.id, elena.id);
    assert.equal(chronology.ok, false);
    assert.equal(chronology.conflict, true);
    assert.match(chronology.reason, /before the event/);
    const integrity = temporal.validateTimelineIntegrity(doc);
    assert.equal(integrity.ok, false);
    assert.equal(integrity.conflicts.length, 1);
    await kernel.dispose();
});

test('timeline view preserves ordering and unresolved uncertainty', async () => {
    const { kernel, canonical, temporal } = await createServices();
    const A = makeEvent(canonical, 'evt_tl_a', 'A', { occurredAt: '2020-01-01' });
    const B = makeEvent(canonical, 'evt_tl_b', 'B', { occurredAt: '2020-02-01' });
    const C = makeEvent(canonical, 'evt_tl_c', 'C', { occurredAt: '2020-01-15' });
    const U = makeEvent(canonical, 'evt_tl_u', 'Unknown');
    const doc = createCanonicalDocument({ records: [A, B, C, U] }, { now: NOW });
    const timeline = temporal.getTimeline(doc);
    assert.equal(timeline.entries.length, 4);
    assert.deepEqual(timeline.ordered, [A.id, C.id, B.id]);
    assert.equal(timeline.unresolved.length >= 1, true);
    assert.equal(timeline.entries.find(entry => entry.recordId === U.id).status, 'unknown');
    await kernel.dispose();
});

test('temporal module registers its service in the kernel', async () => {
    const { kernel, temporal } = await createServices();
    assert.equal(temporal instanceof TemporalEngine, true);
    assert.equal(typeof temporal.setRecordTemporal, 'function');
    assert.equal(typeof temporal.compareRecords, 'function');
    assert.equal(typeof temporal.expireState, 'function');
    assert.equal(typeof temporal.getTemporalDimensions, 'function');
    assert.equal(TEMPORAL_RELATIONS.includes('before'), true);
    assert.deepEqual([...STATE_PERSISTENCE], ['temporary', 'persistent']);
    await kernel.dispose();
});
