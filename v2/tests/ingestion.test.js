import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    getRecordById,
    listRecordsByType,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import {
    EVIDENCE_KINDS,
    ESTABLISHED_EVIDENCE_KINDS,
    UNCONFIRMED_EVIDENCE_KINDS,
    classifyEvidenceKind,
    extractGenuineTimestamp,
    getSpeakerAttribution,
    hashContent,
    getEvidenceProfile,
    isEstablishedTruth,
    extractClaimsFromMessage,
    createIngestionModule,
    MessageIngestionService,
} from '../ingestion/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'ingestion-test', level: 'silent' });

async function createService() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    await kernel.boot();
    return { kernel, service: kernel.getService('ingestion.service') };
}

test('evidence kinds distinguish statements, events, inference, speculation, rumours and user canon', () => {
    assert.deepEqual([...EVIDENCE_KINDS], [
        'direct_statement',
        'observed_event',
        'inference',
        'speculation',
        'rumour',
        'user_confirmed_canon',
    ]);
    assert.deepEqual([...ESTABLISHED_EVIDENCE_KINDS], ['direct_statement', 'observed_event', 'user_confirmed_canon']);
    assert.deepEqual([...UNCONFIRMED_EVIDENCE_KINDS], ['inference', 'speculation', 'rumour']);
    const narrator = { name: 'Narrator', is_user: false };
    const user = { name: 'User', is_user: true };
    assert.equal(classifyEvidenceKind('Alice is brave.', narrator), 'direct_statement');
    assert.equal(classifyEvidenceKind('Alice opened the gate.', narrator), 'observed_event');
    assert.equal(classifyEvidenceKind('Alice is probably a spy.', narrator), 'inference');
    assert.equal(classifyEvidenceKind('Maybe Alice is a spy.', narrator), 'speculation');
    assert.equal(classifyEvidenceKind('I heard Alice opened the gate.', narrator), 'rumour');
    assert.equal(classifyEvidenceKind('[CANON] Alice is a spy.', user), 'user_confirmed_canon');
    assert.equal(classifyEvidenceKind('Alice is a spy.', { ...user, extra: { nexusCanon: true } }), 'user_confirmed_canon');
    assert.equal(classifyEvidenceKind('Alice is brave.', user), 'direct_statement');
});

test('timestamps are only used when genuinely present and speaker attribution is explicit', () => {
    assert.equal(extractGenuineTimestamp({ send_date: '2026-01-01T00:00:00Z' }), '2026-01-01T00:00:00.000Z');
    assert.equal(extractGenuineTimestamp({ timestamp: 1767225600 }), '2026-01-01T00:00:00.000Z');
    assert.equal(extractGenuineTimestamp({ mes: 'no timestamp here' }), null);
    assert.equal(extractGenuineTimestamp({ send_date: 'not a date' }), null);
    assert.deepEqual(getSpeakerAttribution({ name: 'Alice', is_user: false }), { name: 'Alice', isUser: false, isSystem: false, entityId: null });
    assert.equal(getSpeakerAttribution({ is_user: true }).name, 'User');
    assert.equal(getSpeakerAttribution({ is_system: true }).name, 'System');
    assert.equal(hashContent('same'), hashContent('same'));
    assert.notEqual(hashContent('same'), hashContent('different'));
});

test('claim extraction produces evidence-backed candidates for canonical record types', () => {
    const base = { id: 'm1', name: 'Narrator', is_user: false, send_date: '2026-01-01T00:00:00Z' };
    const context = { messageId: 'm1', messageIndex: 0, chatId: 'chat-1', speaker: getSpeakerAttribution(base), timestamp: extractGenuineTimestamp(base) };
    const fact = extractClaimsFromMessage({ ...base, mes: 'Alice is brave.' }, context);
    assert.equal(fact.length, 1);
    assert.equal(fact[0].recordType, 'fact');
    assert.equal(fact[0].evidenceKind, 'direct_statement');
    assert.equal(fact[0].establishedTruth, true);
    assert.equal(fact[0].evidence.messageId, 'm1');
    assert.equal(fact[0].evidence.chatId, 'chat-1');
    assert.equal(fact[0].evidence.speaker, 'Narrator');
    assert.equal(fact[0].evidence.timestamp, '2026-01-01T00:00:00.000Z');
    assert.equal(fact[0].evidence.excerpt, 'Alice is brave.');

    const event = extractClaimsFromMessage({ ...base, mes: 'Alice opened the gate.' }, context);
    assert.equal(event[0].recordType, 'event');
    assert.equal(event[0].evidenceKind, 'observed_event');
    assert.equal(event[0].establishedTruth, true);

    const inference = extractClaimsFromMessage({ ...base, mes: 'Alice is probably a spy.' }, context);
    assert.equal(inference[0].recordType, 'fact');
    assert.equal(inference[0].evidenceKind, 'inference');
    assert.equal(inference[0].establishedTruth, false);
    assert.equal(inference[0].confidence <= 0.5, true);

    const speculation = extractClaimsFromMessage({ ...base, mes: 'Maybe Alice is a spy.' }, context);
    assert.equal(speculation[0].evidenceKind, 'speculation');
    assert.equal(speculation[0].establishedTruth, false);

    const rumour = extractClaimsFromMessage({ ...base, mes: 'I heard Alice opened the gate.' }, context);
    assert.equal(rumour[0].recordType, 'event');
    assert.equal(rumour[0].evidenceKind, 'rumour');
    assert.equal(rumour[0].establishedTruth, false);

    const canon = extractClaimsFromMessage({ ...base, name: 'User', is_user: true, mes: '[CANON] Alice is a spy.' }, { ...context, speaker: { name: 'User', isUser: true, isSystem: false, entityId: null } });
    assert.equal(canon[0].evidenceKind, 'user_confirmed_canon');
    assert.equal(canon[0].establishedTruth, true);
    assert.equal(canon[0].confidence, 1);

    const relationship = extractClaimsFromMessage({ ...base, mes: "Alice is Bob's sister." }, context);
    assert.equal(relationship[0].recordType, 'relationship');
    assert.equal(relationship[0].data.fromName, 'Alice');
    assert.equal(relationship[0].data.toName, 'Bob');
    assert.equal(relationship[0].data.relationshipType, 'sister');

    const knowledge = extractClaimsFromMessage({ ...base, mes: 'Alice knows the gate is open.' }, context);
    assert.equal(knowledge[0].recordType, 'knowledge_claim');
    assert.equal(knowledge[0].data.holderName, 'Alice');
    assert.equal(knowledge[0].data.knowledgeState, 'known');

    const state = extractClaimsFromMessage({ ...base, mes: 'Alice is at the North Gate.' }, context);
    assert.equal(state[0].recordType, 'state');
    assert.equal(state[0].data.stateType, 'location');
    assert.equal(state[0].data.value, 'North Gate');

    const rule = extractClaimsFromMessage({ ...base, mes: 'Only the king can open the gate.' }, context);
    assert.equal(rule[0].recordType, 'rule');

    const question = extractClaimsFromMessage({ ...base, mes: 'Who is Alice?' }, context);
    assert.equal(question.length, 0);
});

test('ingestion attaches evidence, tracks source metadata and preserves uncertainty', async () => {
    const { kernel, service } = await createService();
    const doc = createCanonicalDocument({ metadata: { chatId: 'chat-1' } }, { now: NOW });
    const messages = [
        { id: 'm1', name: 'Narrator', is_user: false, mes: 'Alice is brave.', send_date: '2026-01-01T00:00:00Z' },
        { id: 'm2', name: 'Narrator', is_user: false, mes: 'Alice opened the gate.', send_date: '2026-01-01T00:01:00Z' },
        { id: 'm3', name: 'Narrator', is_user: false, mes: 'Alice is probably a spy.' },
        { id: 'm4', name: 'User', is_user: true, mes: '[CANON] The North Gate is closed.' },
    ];
    const { doc: ingested, report } = await service.ingestChat(doc, { chatId: 'chat-1', messages }, { now: NOW, observedAt: 1000 });
    assert.equal(report.skipped, false);
    assert.equal(report.added, 4);
    assert.equal(report.edited, 0);
    assert.equal(report.deleted, 0);
    assert.equal(report.unchanged, 0);
    assert.equal(report.processedMessageIds.length, 4);
    assert.equal(validateCanonicalDocument(ingested).ok, true);

    const facts = listRecordsByType(ingested, 'fact');
    const brave = facts.find(record => record.statement === 'Alice is brave.');
    assert.ok(brave);
    assert.equal(brave.sourceEvidence.length, 1);
    assert.equal(brave.sourceEvidence[0].kind, 'direct_statement');
    assert.equal(brave.sourceEvidence[0].messageId, 'm1');
    assert.equal(brave.sourceEvidence[0].chatId, 'chat-1');
    assert.equal(brave.sourceEvidence[0].speaker, 'Narrator');
    assert.equal(brave.sourceEvidence[0].timestamp, '2026-01-01T00:00:00.000Z');
    assert.equal(brave.sourceEvidence[0].excerpt, 'Alice is brave.');
    assert.equal(isEstablishedTruth(brave), true);
    assert.equal(getEvidenceProfile(brave).hasEstablishedEvidence, true);

    const events = listRecordsByType(ingested, 'event');
    const opened = events.find(record => record.title === 'Alice opened the gate.');
    assert.ok(opened);
    assert.equal(opened.sourceEvidence[0].kind, 'observed_event');
    assert.equal(isEstablishedTruth(opened), true);

    const inference = facts.find(record => record.statement === 'Alice is probably a spy.');
    assert.ok(inference);
    assert.equal(inference.sourceEvidence[0].kind, 'inference');
    assert.equal(inference.confidence <= 0.5, true);
    assert.equal(inference.extensions.epistemic.establishedTruth, false);
    assert.equal(inference.extensions.epistemic.requiresConfirmation, true);
    assert.equal(isEstablishedTruth(inference), false);
    assert.equal(getEvidenceProfile(inference).hasUnconfirmedEvidence, true);

    const canon = facts.find(record => record.statement === 'The North Gate is closed.');
    assert.ok(canon);
    assert.equal(canon.sourceEvidence[0].kind, 'user_confirmed_canon');
    assert.equal(canon.confidence, 1);
    assert.equal(isEstablishedTruth(canon), true);
    const northGate = getRecordById(ingested, canon.subjectId);
    assert.equal(northGate.name, 'North Gate');
    assert.equal(northGate.entityType, 'location');

    const state = service.getIngestionState(ingested);
    assert.equal(state.chatId, 'chat-1');
    assert.equal(Object.keys(state.messages).length, 4);
    assert.equal(state.messages.m1.timestamp, '2026-01-01T00:00:00.000Z');
    assert.equal(state.messages.m3.timestamp, null);
    assert.equal(state.messages.m1.status, 'active');
    assert.equal(state.messages.m1.revision, 1);
    assert.equal(state.messages.m1.processedHash, state.messages.m1.contentHash);
    assert.equal(service.getEvidenceForMessage(ingested, 'm1').length >= 1, true);
    for (const record of ingested.records) {
        assert.equal(Array.isArray(record.sourceEvidence) && record.sourceEvidence.length >= 1, true, `${record.id} must have evidence`);
    }
    await kernel.dispose();
});

test('ingestion is idempotent and duplicate-safe', async () => {
    const { kernel, service } = await createService();
    const doc = createCanonicalDocument({ metadata: { chatId: 'chat-idem' } }, { now: NOW });
    const snapshot = {
        chatId: 'chat-idem',
        messages: [
            { id: 'm1', name: 'Narrator', is_user: false, mes: 'Alice is brave.' },
            { id: 'm2', name: 'Narrator', is_user: false, mes: 'Bob is a merchant.' },
        ],
    };
    const first = await service.ingestChat(doc, snapshot, { now: NOW, observedAt: 1000 });
    const recordCount = first.doc.records.length;
    const evidenceCount = first.doc.records.reduce((sum, record) => sum + record.sourceEvidence.length, 0);
    const second = await service.ingestChat(first.doc, snapshot, { now: NOW + 1000, observedAt: 2000 });
    assert.equal(second.report.added, 0);
    assert.equal(second.report.edited, 0);
    assert.equal(second.report.deleted, 0);
    assert.equal(second.report.unchanged, 2);
    assert.deepEqual(second.report.processedMessageIds, []);
    assert.equal(second.doc.records.length, recordCount);
    assert.equal(second.doc.records.reduce((sum, record) => sum + record.sourceEvidence.length, 0), evidenceCount);
    assert.equal(service.getIngestionState(second.doc).messages.m1.revision, 1);

    const duplicateIds = await service.ingestChat(second.doc, {
        chatId: 'chat-idem',
        messages: [
            { id: 'dup', name: 'Narrator', is_user: false, mes: 'Alice is brave.' },
            { id: 'dup', name: 'Narrator', is_user: false, mes: 'Bob is a merchant.' },
        ],
    }, { now: NOW + 2000, observedAt: 3000 });
    assert.equal(duplicateIds.report.added, 2);
    const ledger = service.getIngestionState(duplicateIds.doc).messages;
    assert.equal(Object.keys(ledger).filter(id => id.startsWith('dup')).length, 2);
    await kernel.dispose();
});

test('edits, swipes, deletions and resurrection reprocess only affected messages', async () => {
    const { kernel, service } = await createService();
    const doc = createCanonicalDocument({ metadata: { chatId: 'chat-diff' } }, { now: NOW });
    const m1 = { id: 'm1', name: 'Narrator', is_user: false, mes: 'Alice is brave.' };
    const m2 = { id: 'm2', name: 'Narrator', is_user: false, mes: 'Bob is a merchant.' };
    const m3 = { id: 'm3', name: 'Narrator', is_user: false, mes: 'Alice opened the gate.', swipe_id: 0, swipes: ['Alice opened the gate.', 'Alice closed the gate.'] };
    const first = await service.ingestChat(doc, { chatId: 'chat-diff', messages: [m1, m2, m3] }, { now: NOW, observedAt: 1000 });
    assert.equal(first.report.added, 3);
    const braveId = listRecordsByType(first.doc, 'fact').find(record => record.statement === 'Alice is brave.').id;
    const merchantId = listRecordsByType(first.doc, 'fact').find(record => record.statement === 'Bob is a merchant.').id;
    const openedId = listRecordsByType(first.doc, 'event').find(record => record.title === 'Alice opened the gate.').id;

    const edited = await service.ingestChat(first.doc, {
        chatId: 'chat-diff',
        messages: [m1, { ...m2, mes: 'Bob is a knight.' }, m3],
    }, { now: NOW + 1000, observedAt: 2000 });
    assert.equal(edited.report.edited, 1);
    assert.equal(edited.report.unchanged, 2);
    assert.deepEqual(edited.report.processedMessageIds, ['m2']);
    const editedState = service.getIngestionState(edited.doc);
    assert.equal(editedState.messages.m2.revision, 2);
    assert.equal(editedState.messages.m2.edits.length, 1);
    assert.equal(editedState.messages.m1.revision, 1);
    assert.equal(editedState.messages.m3.revision, 1);
    const oldMerchant = getRecordById(edited.doc, merchantId);
    assert.equal(oldMerchant.lifecycle.status, 'superseded');
    assert.equal(oldMerchant.sourceEvidence[0].retracted, true);
    const knight = listRecordsByType(edited.doc, 'fact').find(record => record.statement === 'Bob is a knight.');
    assert.ok(knight);
    assert.equal(knight.lifecycle.status, 'active');
    assert.equal(knight.sourceEvidence[0].metadata.messageRevision, 2);
    assert.equal(getRecordById(edited.doc, braveId).revision.number, 1);
    assert.equal(getRecordById(edited.doc, openedId).revision.number, 1);

    const swiped = await service.ingestChat(edited.doc, {
        chatId: 'chat-diff',
        messages: [m1, { ...m2, mes: 'Bob is a knight.' }, { ...m3, mes: 'Alice closed the gate.', swipe_id: 1 }],
    }, { now: NOW + 2000, observedAt: 3000 });
    assert.equal(swiped.report.edited, 1);
    assert.equal(swiped.report.unchanged, 2);
    assert.deepEqual(swiped.report.processedMessageIds, ['m3']);
    const swipedState = service.getIngestionState(swiped.doc);
    assert.equal(swipedState.messages.m3.swipeId, 1);
    assert.equal(swipedState.messages.m3.swipes.length, 1);
    assert.equal(getRecordById(swiped.doc, openedId).lifecycle.status, 'superseded');
    const closed = listRecordsByType(swiped.doc, 'event').find(record => record.title === 'Alice closed the gate.');
    assert.ok(closed);
    assert.equal(closed.lifecycle.status, 'active');

    const deleted = await service.ingestChat(swiped.doc, {
        chatId: 'chat-diff',
        messages: [{ ...m2, mes: 'Bob is a knight.' }, { ...m3, mes: 'Alice closed the gate.', swipe_id: 1 }],
    }, { now: NOW + 3000, observedAt: 4000 });
    assert.equal(deleted.report.deleted, 1);
    assert.equal(deleted.report.unchanged, 2);
    assert.deepEqual(deleted.report.deletedMessageIds, ['m1']);
    const deletedState = service.getIngestionState(deleted.doc);
    assert.equal(deletedState.messages.m1.status, 'deleted');
    assert.equal(deletedState.messages.m1.deletedAt !== undefined, true);
    assert.equal(getRecordById(deleted.doc, braveId).lifecycle.status, 'archived');
    assert.equal(getRecordById(deleted.doc, braveId).sourceEvidence[0].retracted, true);
    assert.equal(getRecordById(deleted.doc, knight.id).lifecycle.status, 'active');
    assert.equal(validateCanonicalDocument(deleted.doc).ok, true);

    const resurrected = await service.ingestChat(deleted.doc, {
        chatId: 'chat-diff',
        messages: [m1, { ...m2, mes: 'Bob is a knight.' }, { ...m3, mes: 'Alice closed the gate.', swipe_id: 1 }],
    }, { now: NOW + 4000, observedAt: 5000 });
    assert.equal(resurrected.report.resurrected, 1);
    assert.equal(resurrected.report.unchanged, 2);
    assert.deepEqual(resurrected.report.processedMessageIds, ['m1']);
    const resurrectedState = service.getIngestionState(resurrected.doc);
    assert.equal(resurrectedState.messages.m1.status, 'active');
    assert.equal(resurrectedState.messages.m1.revision, 3);
    const braveAgain = getRecordById(resurrected.doc, braveId);
    assert.equal(braveAgain.lifecycle.status, 'active');
    assert.equal(braveAgain.sourceEvidence.some(item => !item.retracted), true);
    assert.equal(isEstablishedTruth(braveAgain), true);
    await kernel.dispose();
});

test('ingestion serializes concurrent snapshots and ignores stale snapshots', async () => {
    const { kernel, service } = await createService();
    const doc = createCanonicalDocument({ metadata: { chatId: 'chat-async' } }, { now: NOW });
    const m1 = { id: 'm1', name: 'Narrator', is_user: false, mes: 'Alice is brave.' };
    const m2 = { id: 'm2', name: 'Narrator', is_user: false, mes: 'Bob is a merchant.' };
    const firstPromise = service.ingestChat(doc, { chatId: 'chat-async', messages: [m1] }, { now: NOW, observedAt: 1000 });
    const secondPromise = service.ingestChat(doc, { chatId: 'chat-async', messages: [m1, m2] }, { now: NOW + 1000, observedAt: 2000 });
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.report.added, 1);
    assert.equal(second.report.added, 1);
    assert.equal(second.report.unchanged, 1);
    assert.equal(Object.keys(service.getIngestionState(second.doc).messages).length, 2);
    assert.equal(listRecordsByType(second.doc, 'fact').length, 2);

    const stale = await service.ingestChat(second.doc, { chatId: 'chat-async', messages: [m1] }, { now: NOW + 2000, observedAt: 500 });
    assert.equal(stale.report.skipped, true);
    assert.equal(stale.report.reason, 'stale-snapshot');
    assert.equal(Object.keys(service.getIngestionState(stale.doc).messages).length, 2);
    await kernel.dispose();
});

test('ingestion module registers its service in the kernel', async () => {
    const { kernel, service } = await createService();
    assert.equal(typeof service.ingestChat, 'function');
    assert.equal(typeof service.extractClaimsFromMessage, 'function');
    assert.equal(typeof service.classifyEvidenceKind, 'function');
    assert.equal(typeof service.getEvidenceProfile, 'function');
    assert.equal(service instanceof MessageIngestionService, true);
    await kernel.dispose();
});


test('an empty automatic record-type selection tracks messages without invoking AI extraction', async () => {
    const { kernel, service } = await createService();
    try {
        const chatId = 'automatic-extraction-disabled';
        const result = await service.ingestMessageEvent(
            createCanonicalDocument({ metadata: { chatId } }, { now: NOW }),
            {
                type: 'received',
                index: 0,
                messageId: 'disabled-1',
                message: { name: 'Alice', is_user: false, mes: 'Alice is at the North Gate.' },
            },
            { now: NOW, recordTypes: [] },
        );
        assert.equal(result.report.added, 1);
        assert.equal(Object.keys(result.doc.extensions.ingestion.messages).length, 1);
        assert.equal(result.doc.records.some(record => ['fact', 'event', 'relationship', 'rule', 'state', 'knowledge_claim'].includes(record.type)), false);
    } finally {
        await kernel.dispose();
    }
});

test('manual category extraction reprocesses selected messages without deleting unselected ledger entries or other categories', async () => {
    const { kernel, service } = await createService();
    try {
        const chatId = 'manual-category-scope';
        const messages = [
            { id: 'm1', name: 'Narrator', is_user: false, mes: 'Alice is brave. Alice is at the North Gate.' },
            { id: 'm2', name: 'Narrator', is_user: false, mes: 'Bob is a merchant.' },
        ];
        const initial = await service.ingestChat(
            createCanonicalDocument({ metadata: { chatId } }, { now: NOW }),
            { chatId, messages },
            { now: NOW, observedAt: 1000 },
        );
        const originalFact = initial.doc.records.find(record => record.type === 'fact' && record.statement === 'Alice is brave.');
        assert.ok(originalFact);
        const beforeSecond = service.getMessageLedger(initial.doc).m2;
        assert.ok(beforeSecond);
        const selected = await service.ingestMessageEvent(initial.doc, {
            type: 'received',
            index: 0,
            messageId: 'm1',
            message: messages[0],
        }, {
            now: NOW + 1000,
            useProvidedDoc: true,
            forceReprocess: true,
            recordTypes: ['state'],
        });
        const updatedFact = selected.doc.records.find(record => record.id === originalFact.id);
        assert.ok(updatedFact);
        assert.equal(updatedFact.lifecycle.status, 'active');
        assert.equal(updatedFact.sourceEvidence.some(item => item.messageId === 'm1' && !item.retracted), true);
        const ledger = service.getMessageLedger(selected.doc);
        assert.equal(ledger.m2.status, 'active');
        assert.equal(ledger.m2.contentHash, beforeSecond.contentHash);
        assert.equal(selected.report.deleted, 0);
        assert.equal(selected.report.processedMessageIds.includes('m1'), true);
        assert.equal(selected.doc.records.some(record => record.type === 'state' && record.sourceEvidence.some(item => item.messageId === 'm1')), true);
    } finally {
        await kernel.dispose();
    }
});
