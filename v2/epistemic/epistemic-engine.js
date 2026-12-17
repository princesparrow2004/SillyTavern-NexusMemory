import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { computeEpistemic, getEvidenceProfile, isEstablishedTruth } from '../ingestion/evidence.js';
import {
    appendHistory,
    buildCharacterContext,
    buildCharacterKnowledgeView,
    buildGlobalCanonView,
    buildObjectiveCanonView,
    buildPromptContextForCharacter,
    evidenceRefsFrom,
    filterChapterForCharacter,
    filterRecapForCharacter,
    filterRecordsForCharacter,
    findCharacterState,
    getCharacterKnowledge as getCharacterKnowledgeState,
    isoNow,
    mergeRecordEvidence,
    normalizeEvidenceList,
    redactTextForCharacter,
    resolveCharacter,
    uniqueStrings,
} from './state.js';
import {
    applyDisclosure,
    getDisclosureEvents,
    getDisclosureHistory,
    getPublicStatus,
} from './disclosure.js';

function maxConfidence(evidenceList) {
    return evidenceList.reduce((max, item) => Math.max(max, Number.isFinite(item.confidence) ? item.confidence : 0), 0);
}

export class EpistemicEngine {
    constructor({ canonical, identity, ingestion = null, wkw = null, logger = null, events = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
    }

    _getSecretRecord(doc, secretRecordId) {
        const record = this.canonical.getRecordById(doc, secretRecordId);
        if (!record || record.type !== 'knowledge_claim') {
            throw new NexusError(`Secret knowledge record "${secretRecordId}" was not found`, {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { secretRecordId },
            });
        }
        return record;
    }

    _replaceRecord(doc, record) {
        const index = doc.records.findIndex(item => item.id === record.id);
        if (index >= 0) doc.records[index] = record;
        else doc.records.push(record);
    }

    _validate(doc) {
        const validation = this.canonical.validateCanonicalDocument(doc);
        if (!validation.ok) {
            throw new NexusError('Epistemic update produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        return doc;
    }

    _updateSecretRecord(doc, record, { wkw, evidenceList, now, reason }) {
        const mergedEvidence = mergeRecordEvidence(record, evidenceList);
        const epistemic = computeEpistemic(mergedEvidence, evidenceList[0]?.kind || 'direct_statement');
        const beforeWkw = JSON.stringify(record.extensions?.wkw || {});
        const beforeEvidenceCount = Array.isArray(record.sourceEvidence) ? record.sourceEvidence.length : 0;
        if (JSON.stringify(wkw) === beforeWkw && mergedEvidence.length === beforeEvidenceCount && epistemic.confidence === record.confidence) {
            return record;
        }
        const updated = this.canonical.updateRecord(record, {
            extensions: {
                ...(isPlainObject(record.extensions) ? record.extensions : {}),
                wkw,
                epistemic,
            },
            sourceEvidence: mergedEvidence,
            confidence: epistemic.confidence,
        }, { now, reason, changedBy: 'epistemic' });
        this._replaceRecord(doc, updated);
        return updated;
    }

    _applyCharacterState(doc, record, character, state, evidenceList, { now, reason }) {
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const characterStates = isPlainObject(wkw.characterStates) ? { ...wkw.characterStates } : {};
        characterStates[character.key] = state;
        let knownBy = uniqueStrings(wkw.knownBy || []);
        let unknownTo = uniqueStrings(wkw.unknownTo || []);
        let knownByIds = uniqueStrings(wkw.knownByIds || []);
        let unknownToIds = uniqueStrings(wkw.unknownToIds || []);
        if (state.knows) {
            if (character.name) {
                knownBy = uniqueStrings([...knownBy, character.name]);
                unknownTo = unknownTo.filter(name => name.toLowerCase() !== character.name.toLowerCase());
            }
            if (character.id) {
                knownByIds = uniqueStrings([...knownByIds, character.id]);
                unknownToIds = unknownToIds.filter(id => id !== character.id);
            }
        } else if (state.doesNotKnow) {
            if (character.name) {
                unknownTo = uniqueStrings([...unknownTo, character.name]);
                knownBy = knownBy.filter(name => name.toLowerCase() !== character.name.toLowerCase());
            }
            if (character.id) {
                unknownToIds = uniqueStrings([...unknownToIds, character.id]);
                knownByIds = knownByIds.filter(id => id !== character.id);
            }
        }
        const newWkw = {
            ...wkw,
            knownBy,
            unknownTo,
            knownByIds,
            unknownToIds,
            characterStates,
        };
        return this._updateSecretRecord(doc, record, { wkw: newWkw, evidenceList, now, reason });
    }

    recordKnowledge(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getSecretRecord(workingDoc, params.secretRecordId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const confidence = maxConfidence(evidenceList);
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const allAspects = Array.isArray(wkw.aspects)
            ? uniqueStrings(wkw.aspects)
            : (Array.isArray(record.extensions?.secretAspects) ? uniqueStrings(record.extensions.secretAspects) : []);
        const knownAspects = Array.isArray(params.aspects) ? uniqueStrings(params.aspects) : allAspects;
        const unknownAspects = allAspects.filter(aspect => !knownAspects.includes(aspect));
        const partial = knownAspects.length > 0 && unknownAspects.length > 0;
        const existing = findCharacterState(wkw, character).state || {};
        const acquisitionMethod = params.acquisitionMethod || 'direct_observation';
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
                method: acquisitionMethod,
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
                action: params.action || 'knowledge',
                acquisitionMethod,
                knownAspects,
                unknownAspects,
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        const updated = this._applyCharacterState(workingDoc, record, character, state, evidenceList, { now, reason: params.reason || 'character knowledge' });
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, state };
    }

    recordLaterDiscovery(doc, params = {}) {
        return this.recordKnowledge(doc, {
            ...params,
            action: 'later_discovery',
            acquisitionMethod: params.acquisitionMethod || 'later_discovery',
            reason: params.reason || 'later discovery',
        });
    }

    recordMisinformation(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getSecretRecord(workingDoc, params.secretRecordId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const confidence = maxConfidence(evidenceList);
        const falseBelief = String(params.falseBelief ?? '').trim();
        if (!falseBelief) throw new NexusError('falseBelief is required', { code: ErrorCodes.VALIDATION_ERROR });
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const existing = findCharacterState(wkw, character).state || {};
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            knows: false,
            believes: true,
            suspects: false,
            doesNotKnow: true,
            misunderstands: true,
            falseBeliefs: (() => {
                const list = Array.isArray(existing.falseBeliefs) ? [...existing.falseBeliefs] : [];
                const signature = `${falseBelief.toLowerCase()}|${evidenceRefs.join(',')}`;
                const duplicate = list.some(item => `${String(item?.belief || '').toLowerCase()}|${(Array.isArray(item?.evidenceRefs) ? item.evidenceRefs : []).join(',')}` === signature);
                if (!duplicate) list.push({ belief: falseBelief, recordedAt: iso, evidenceRefs, context: deepClone(params.context || {}) });
                return list;
            })(),
            acquisition: {
                method: params.acquisitionMethod || 'misinformation',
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
                action: 'misinformation',
                falseBelief,
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        const legacyFalseBeliefs = Array.isArray(wkw.falseBeliefs) ? [...wkw.falseBeliefs] : [];
        const beliefKey = `${character.name.toLowerCase()}|${falseBelief.toLowerCase()}`;
        if (!legacyFalseBeliefs.some(item => `${String(item?.character || '').toLowerCase()}|${String(item?.belief || '').toLowerCase()}` === beliefKey)) {
            legacyFalseBeliefs.push({ character: character.name, characterId: character.id || null, belief: falseBelief });
        }
        const newWkw = { ...wkw, falseBeliefs: legacyFalseBeliefs };
        const updated = this._applyCharacterState(workingDoc, record, character, state, evidenceList, { now, reason: params.reason || 'misinformation' });
        const refreshed = this.canonical.getRecordById(workingDoc, updated.id);
        const refreshedWkw = isPlainObject(refreshed.extensions?.wkw) ? deepClone(refreshed.extensions.wkw) : {};
        refreshedWkw.falseBeliefs = legacyFalseBeliefs;
        const finalRecord = this._updateSecretRecord(workingDoc, refreshed, { wkw: refreshedWkw, evidenceList: [], now, reason: params.reason || 'misinformation' });
        this._validate(workingDoc);
        return { doc: workingDoc, record: finalRecord, state };
    }

    recordCorrection(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getSecretRecord(workingDoc, params.secretRecordId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const confidence = maxConfidence(evidenceList);
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const existing = findCharacterState(wkw, character).state || {};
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
            acquisition: {
                method: 'correction',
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
                action: 'correction',
                correction: String(params.correction ?? ''),
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        const legacyFalseBeliefs = (Array.isArray(wkw.falseBeliefs) ? wkw.falseBeliefs : []).filter(item => String(item?.character || '').toLowerCase() !== character.name.toLowerCase());
        const updated = this._applyCharacterState(workingDoc, record, character, state, evidenceList, { now, reason: params.reason || 'correction' });
        const refreshed = this.canonical.getRecordById(workingDoc, updated.id);
        const refreshedWkw = isPlainObject(refreshed.extensions?.wkw) ? deepClone(refreshed.extensions.wkw) : {};
        refreshedWkw.falseBeliefs = legacyFalseBeliefs;
        const finalRecord = this._updateSecretRecord(workingDoc, refreshed, { wkw: refreshedWkw, evidenceList: [], now, reason: params.reason || 'correction' });
        this._validate(workingDoc);
        return { doc: workingDoc, record: finalRecord, state };
    }

    recordRetraction(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getSecretRecord(workingDoc, params.secretRecordId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const confidence = maxConfidence(evidenceList);
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const existing = findCharacterState(wkw, character).state || {};
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            knows: false,
            believes: false,
            suspects: false,
            doesNotKnow: true,
            misunderstands: false,
            falseBeliefs: [],
            retracted: true,
            retractionReason: String(params.reason ?? ''),
            acquisition: {
                method: 'retraction',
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
                action: 'retraction',
                reason: String(params.reason ?? ''),
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        const updated = this._applyCharacterState(workingDoc, record, character, state, evidenceList, { now, reason: params.reason || 'retraction' });
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, state };
    }

    recordConcealment(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getSecretRecord(workingDoc, params.secretRecordId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const existing = findCharacterState(wkw, character).state || {};
        const concealing = params.concealing !== false;
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            conceals: concealing,
            concealment: {
                concealing,
                reason: String(params.reason ?? ''),
                context: deepClone(params.context || {}),
                evidenceRefs,
                recordedAt: iso,
            },
            evidenceRefs: uniqueStrings([...(Array.isArray(existing.evidenceRefs) ? existing.evidenceRefs : []), ...evidenceRefs]),
            lastUpdatedAt: iso,
            history: appendHistory(existing.history, {
                at: iso,
                action: concealing ? 'concealment' : 'concealment_cleared',
                reason: String(params.reason ?? ''),
                evidenceRefs,
                context: deepClone(params.context || {}),
            }),
        };
        const updated = this._applyCharacterState(workingDoc, record, character, state, evidenceList, { now, reason: params.reason || 'concealment' });
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, state };
    }

    recordNameKnowledge(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const evidenceList = normalizeEvidenceList(params.evidence);
        const updatedDoc = this.identity.recordKnownName(doc, {
            characterId: params.characterId,
            entityId: params.entityId,
            name: params.name,
            confidence: Number.isFinite(params.confidence) ? params.confidence : maxConfidence(evidenceList),
            sourceEvidence: evidenceList,
            now,
            metadata: params.metadata || {},
        });
        this._validate(updatedDoc);
        return { doc: updatedDoc };
    }

    getCharacterReference(doc, characterId, entityId, { fallback = 'Unknown' } = {}) {
        const names = this.identity.getKnownNamesForCharacter(doc, characterId, entityId);
        if (names.length) return { text: names[0].name, knownName: true, names };
        return { text: fallback, knownName: false, names: [] };
    }

    getCharacterNameForEntity(doc, characterId, entityId) {
        const names = this.identity.getKnownNamesForCharacter(doc, characterId, entityId);
        return names.length ? names[0].name : null;
    }

    getCharacterKnowledge(record, character, doc = null) {
        const resolved = doc
            ? resolveCharacter(doc, this.identity, character)
            : (isPlainObject(character)
                ? resolveCharacter(null, null, character)
                : { id: null, name: String(character ?? ''), key: String(character ?? '').toLowerCase() });
        return getCharacterKnowledgeState(record, resolved);
    }

    getEpistemicDimensions(record, character, doc = null) {
        return {
            objectiveTruth: this.getObjectiveTruth(record),
            evidence: getEvidenceProfile(record),
            character: this.getCharacterKnowledge(record, character, doc),
        };
    }

    getObjectiveTruth(record) {
        return {
            truthStatus: record?.truthStatus || 'unknown',
            establishedTruth: isEstablishedTruth(record),
            evidence: getEvidenceProfile(record),
            lifecycle: record?.lifecycle?.status || 'active',
        };
    }

    getCharacterKnowledgeView(doc, character, options = {}) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return buildCharacterKnowledgeView(doc, resolved, options);
    }

    buildObjectiveCanonView(doc) {
        return buildObjectiveCanonView(doc);
    }

    buildGlobalCanonView(doc) {
        return buildGlobalCanonView(doc);
    }

    buildCharacterContext(doc, character, options = {}) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return buildCharacterContext(doc, resolved, options);
    }

    buildPromptContextForCharacter(doc, character, options = {}) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return buildPromptContextForCharacter(doc, resolved, options);
    }

    redactTextForCharacter(doc, character, text) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return redactTextForCharacter(doc, resolved, text);
    }

    filterRecapForCharacter(doc, recapRecord, character) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return filterRecapForCharacter(doc, recapRecord, resolved);
    }

    filterChapterForCharacter(doc, chapterRecord, character) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return filterChapterForCharacter(doc, chapterRecord, resolved);
    }

    filterRecordsForCharacter(doc, character, records, options = {}) {
        const resolved = resolveCharacter(doc, this.identity, character);
        return filterRecordsForCharacter(doc, resolved, records, options);
    }

    applyDisclosure(doc, params = {}) {
        return applyDisclosure(doc, params, { canonical: this.canonical, identity: this.identity });
    }

    getDisclosureHistory(doc, secretRecordId) {
        return getDisclosureHistory(doc, secretRecordId);
    }

    getDisclosureEvents(doc, secretRecordId) {
        return getDisclosureEvents(doc, secretRecordId);
    }

    getPublicStatus(record) {
        return getPublicStatus(record);
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createEpistemicModule() {
    return defineModule({
        id: 'epistemic.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Character-specific epistemic knowledge, disclosure, concealment and leakage prevention',
        dependencies: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service'],
        provides: ['epistemic.service'],
        requires: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service'],
        init(ctx) {
            const engine = new EpistemicEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            ctx.provide('epistemic.service', engine);
        },
        dispose(ctx) {
            if (ctx.hasService('epistemic.service')) ctx.getService('epistemic.service').dispose();
        },
    });
}
