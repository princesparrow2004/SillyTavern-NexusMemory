import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { computeEpistemic } from '../ingestion/evidence.js';
import { getWkwFact } from '../wkw/knowledge-index.js';
import { DISCLOSURE_TYPES } from './constants.js';
import {
    appendHistory,
    evidenceRefsFrom,
    evidenceSignature,
    findCharacterState,
    isoNow,
    mergeRecordEvidence,
    normalizeEvidenceList,
    resolveCharacter,
    uniqueStrings,
} from './state.js';

function maxConfidence(evidenceList) {
    return evidenceList.reduce((max, item) => Math.max(max, Number.isFinite(item.confidence) ? item.confidence : 0), 0);
}

function resolveCharacters(doc, identity, inputs) {
    const out = [];
    const seen = new Set();
    for (const input of Array.isArray(inputs) ? inputs : []) {
        if (input === null || input === undefined) continue;
        const character = resolveCharacter(doc, identity, input);
        if (seen.has(character.key)) continue;
        seen.add(character.key);
        out.push(character);
    }
    return out;
}

export function applyDisclosure(doc, params = {}, services = {}) {
    const { canonical, identity } = services;
    if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
    const now = Number.isFinite(params.now) ? params.now : Date.now();
    const iso = isoNow(now);
    const workingDoc = canonical.normalizeCanonicalDocument(doc, { now });
    const secretRecordId = params.secretRecordId;
    const secretRecord = canonical.getRecordById(workingDoc, secretRecordId);
    if (!secretRecord || secretRecord.type !== 'knowledge_claim') {
        throw new NexusError(`Secret knowledge record "${secretRecordId}" was not found`, {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { secretRecordId },
        });
    }
    const evidenceList = normalizeEvidenceList(params.evidence);
    const evidenceRefs = evidenceRefsFrom(evidenceList);
    const confidence = maxConfidence(evidenceList);
    const publicReveal = Boolean(params.publicReveal);
    const disclosureType = publicReveal
        ? 'public'
        : (DISCLOSURE_TYPES.includes(params.disclosureType) ? params.disclosureType : 'private');
    const exposed = resolveCharacters(workingDoc, identity, [
        ...(Array.isArray(params.exposedCharacterIds) ? params.exposedCharacterIds : []),
        ...(Array.isArray(params.witnesses) ? params.witnesses : []),
    ]);
    const present = resolveCharacters(workingDoc, identity, params.presentCharacterIds);
    const witnessResolved = resolveCharacters(workingDoc, identity, params.witnesses);
    const wkw = isPlainObject(secretRecord.extensions?.wkw) ? deepClone(secretRecord.extensions.wkw) : {};
    const allAspects = Array.isArray(wkw.aspects)
        ? uniqueStrings(wkw.aspects)
        : (Array.isArray(secretRecord.extensions?.secretAspects) ? uniqueStrings(secretRecord.extensions.secretAspects) : []);
    const disclosedAspects = Array.isArray(params.aspects) ? uniqueStrings(params.aspects) : allAspects;
    const disclosureKey = `${evidenceSignature(evidenceList)}:${disclosureType}:${exposed.map(item => item.key).sort().join(',')}:${disclosedAspects.slice().sort().join(',')}:${publicReveal ? 'public' : 'private'}`;
    const eventId = canonical.stableId('event', `disclosure:${secretRecordId}:${disclosureKey}`);

    const characterStates = isPlainObject(wkw.characterStates) ? { ...wkw.characterStates } : {};
    let knownBy = uniqueStrings(wkw.knownBy || []);
    let unknownTo = uniqueStrings(wkw.unknownTo || []);
    let knownByIds = uniqueStrings(wkw.knownByIds || []);
    let unknownToIds = uniqueStrings(wkw.unknownToIds || []);
    for (const character of exposed) {
        const existing = findCharacterState(wkw, character).state || {};
        const knownAspects = uniqueStrings([...(Array.isArray(existing.knownAspects) ? existing.knownAspects : []), ...disclosedAspects]);
        const unknownAspects = allAspects.filter(aspect => !knownAspects.includes(aspect));
        const partial = knownAspects.length > 0 && unknownAspects.length > 0;
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            knows: true,
            believes: false,
            suspects: false,
            doesNotKnow: false,
            misunderstands: false,
            falseBeliefs: [],
            knownAspects,
            unknownAspects,
            partial,
            acquisition: {
                method: disclosureType === 'public' ? 'public_revelation' : 'disclosure',
                context: deepClone(params.context || {}),
                source: evidenceRefs,
                storyTime: params.storyTime ?? existing.acquisition?.storyTime ?? null,
                recordedAt: iso,
                timestamp: iso,
                confidence,
            },
            evidenceRefs: uniqueStrings([...(Array.isArray(existing.evidenceRefs) ? existing.evidenceRefs : []), ...evidenceRefs]),
            confidence: Math.max(Number.isFinite(existing.confidence) ? existing.confidence : 0, confidence),
            lastUpdatedAt: iso,
            history: appendHistory(existing.history, {
                at: iso,
                action: 'disclosure',
                disclosureEventId: eventId,
                disclosureType,
                knownAspects,
                unknownAspects,
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        characterStates[character.key] = state;
        if (character.name) {
            knownBy = uniqueStrings([...knownBy, character.name]);
            unknownTo = unknownTo.filter(name => name.toLowerCase() !== character.name.toLowerCase());
        }
        if (character.id) {
            knownByIds = uniqueStrings([...knownByIds, character.id]);
            unknownToIds = unknownToIds.filter(id => id !== character.id);
        }
    }
    if (publicReveal) {
        wkw.publicStatus = 'public';
        wkw.publiclyKnown = true;
        wkw.publicRevealedAt = iso;
        wkw.publicEvidence = uniqueStrings([...(Array.isArray(wkw.publicEvidence) ? wkw.publicEvidence : []), ...evidenceRefs]);
        wkw.publicDisclosureEventId = eventId;
    }
    const disclosureHistory = Array.isArray(wkw.disclosureHistory) ? [...wkw.disclosureHistory] : [];
    const historyEntry = {
        eventId,
        disclosureType,
        exposedCharacterIds: exposed.map(item => item.id).filter(Boolean),
        exposedCharacterNames: exposed.map(item => item.name),
        presentCharacterIds: present.map(item => item.id).filter(Boolean),
        presentCharacterNames: present.map(item => item.name),
        aspects: disclosedAspects,
        publicReveal,
        at: iso,
        context: deepClone(params.context || {}),
        evidenceRefs,
    };
    const historyIndex = disclosureHistory.findIndex(entry => entry?.eventId === eventId);
    if (historyIndex >= 0) disclosureHistory[historyIndex] = historyEntry;
    else disclosureHistory.push(historyEntry);
    const newWkw = {
        ...wkw,
        knownBy,
        unknownTo,
        knownByIds,
        unknownToIds,
        characterStates,
        disclosureHistory,
    };
    const mergedEvidence = mergeRecordEvidence(secretRecord, evidenceList);
    const epistemic = computeEpistemic(mergedEvidence, evidenceList[0].kind);
    const beforeWkw = JSON.stringify(secretRecord.extensions?.wkw || {});
    const beforeEvidenceCount = Array.isArray(secretRecord.sourceEvidence) ? secretRecord.sourceEvidence.length : 0;
    let updatedSecret = secretRecord;
    if (JSON.stringify(newWkw) !== beforeWkw || mergedEvidence.length !== beforeEvidenceCount) {
        updatedSecret = canonical.updateRecord(secretRecord, {
            extensions: {
                ...(isPlainObject(secretRecord.extensions) ? secretRecord.extensions : {}),
                wkw: newWkw,
                epistemic,
            },
            sourceEvidence: mergedEvidence,
            confidence: epistemic.confidence,
        }, { now, reason: 'secret disclosure', changedBy: 'epistemic' });
        const secretIndex = workingDoc.records.findIndex(record => record.id === secretRecord.id);
        workingDoc.records[secretIndex] = updatedSecret;
    }

    const participants = uniqueStrings([
        ...exposed.map(item => item.id).filter(Boolean),
        ...present.map(item => item.id).filter(Boolean),
    ]);
    const disclosureExtension = {
        secretRecordId,
        disclosureType,
        exposedCharacterIds: exposed.map(item => item.id).filter(Boolean),
        exposedCharacterNames: exposed.map(item => item.name),
        presentCharacterIds: present.map(item => item.id).filter(Boolean),
        presentCharacterNames: present.map(item => item.name),
        witnessCharacterIds: witnessResolved.map(item => item.id).filter(Boolean),
        aspects: disclosedAspects,
        publicReveal,
        context: deepClone(params.context || {}),
        evidenceRefs,
    };
    const existingEvent = canonical.getRecordById(workingDoc, eventId);
    let disclosureEvent;
    if (existingEvent) {
        const mergedEventEvidence = mergeRecordEvidence(existingEvent, evidenceList);
        const nextParticipants = uniqueStrings([...(Array.isArray(existingEvent.participants) ? existingEvent.participants : []), ...participants]);
        const nextDescription = params.context?.description || params.context?.summary || existingEvent.description || `Secret disclosed (${disclosureType})`;
        const nextOccurredAt = params.context?.timestamp || evidenceList[0].timestamp || existingEvent.occurredAt || null;
        const beforeEvent = JSON.stringify({
            participants: existingEvent.participants || [],
            description: existingEvent.description || '',
            occurredAt: existingEvent.occurredAt || null,
            disclosure: existingEvent.extensions?.disclosure || {},
            evidenceCount: Array.isArray(existingEvent.sourceEvidence) ? existingEvent.sourceEvidence.length : 0,
        });
        const afterEvent = JSON.stringify({
            participants: nextParticipants,
            description: nextDescription,
            occurredAt: nextOccurredAt,
            disclosure: disclosureExtension,
            evidenceCount: mergedEventEvidence.length,
        });
        if (beforeEvent !== afterEvent) {
            disclosureEvent = canonical.updateRecord(existingEvent, {
                description: nextDescription,
                participants: nextParticipants,
                occurredAt: nextOccurredAt,
                sourceEvidence: mergedEventEvidence,
                extensions: {
                    ...(isPlainObject(existingEvent.extensions) ? existingEvent.extensions : {}),
                    disclosure: disclosureExtension,
                },
            }, { now, reason: 'secret disclosure', changedBy: 'epistemic' });
            const eventIndex = workingDoc.records.findIndex(record => record.id === existingEvent.id);
            workingDoc.records[eventIndex] = disclosureEvent;
        } else {
            disclosureEvent = existingEvent;
        }
    } else {
        disclosureEvent = canonical.createRecord('event', {
            id: eventId,
            title: `Disclosure: ${getWkwFact(secretRecord)}`,
            description: params.context?.description || params.context?.summary || `Secret disclosed (${disclosureType})`,
            participants,
            occurredAt: params.context?.timestamp || evidenceList[0].timestamp || null,
            outcome: '',
            causes: [],
            effects: [],
            scope: secretRecord.scope || { kind: 'chat', id: null },
            sourceEvidence: evidenceList,
            confidence,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: { createdBy: 'epistemic', secretRecordId },
            extensions: { disclosure: disclosureExtension },
        }, { now });
        workingDoc.records.push(disclosureEvent);
    }

    const validation = canonical.validateCanonicalDocument(workingDoc);
    if (!validation.ok) {
        throw new NexusError('Disclosure produced an invalid canonical document', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: validation.errors },
        });
    }
    return {
        doc: workingDoc,
        disclosureEventId: eventId,
        exposedCharacterIds: exposed.map(item => item.id).filter(Boolean),
        exposedCharacterNames: exposed.map(item => item.name),
        publicReveal,
        record: updatedSecret,
        event: disclosureEvent,
    };
}

export function getDisclosureHistory(doc, secretRecordId) {
    const record = Array.isArray(doc?.records) ? doc.records.find(item => item?.id === secretRecordId) : null;
    const history = record?.extensions?.wkw?.disclosureHistory;
    return Array.isArray(history) ? deepClone(history) : [];
}

export function getDisclosureEvents(doc, secretRecordId) {
    if (!Array.isArray(doc?.records)) return [];
    return doc.records.filter(record => record?.type === 'event' && record.extensions?.disclosure?.secretRecordId === secretRecordId);
}

export function getPublicStatus(record) {
    const wkw = isPlainObject(record?.extensions?.wkw) ? record.extensions.wkw : {};
    return {
        publicStatus: wkw.publicStatus || 'private',
        publiclyKnown: Boolean(wkw.publiclyKnown),
        publicRevealedAt: wkw.publicRevealedAt || null,
        publicDisclosureEventId: wkw.publicDisclosureEventId || null,
    };
}
