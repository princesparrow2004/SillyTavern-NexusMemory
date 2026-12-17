import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { computeEpistemic, mergeEvidence } from '../ingestion/evidence.js';
import { getWkwFact } from '../wkw/knowledge-index.js';

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

export function normalizeEvidenceList(evidence) {
    const list = Array.isArray(evidence) ? evidence : (isPlainObject(evidence) ? [evidence] : []);
    const out = list.filter(isPlainObject).map(item => ({
        ...deepClone(item),
        kind: typeof item.kind === 'string' && item.kind.trim() ? item.kind : 'direct_statement',
        confidence: Number.isFinite(item.confidence) ? Math.min(1, Math.max(0, item.confidence)) : 0.8,
        metadata: isPlainObject(item.metadata) ? deepClone(item.metadata) : {},
    }));
    if (!out.length) {
        throw new NexusError('Narrative evidence is required for epistemic changes', { code: ErrorCodes.VALIDATION_ERROR });
    }
    return out;
}

export function evidenceRefsFrom(evidenceList) {
    return evidenceList.map(item => item.ref || (item.messageId ? `message:${item.messageId}` : null)).filter(Boolean);
}

export function evidenceSignature(evidenceList) {
    return evidenceList.map(item => `${item.messageId ?? ''}|${item.metadata?.messageRevision ?? ''}|${item.kind ?? ''}|${item.excerpt ?? ''}`).join(';');
}

export function appendHistory(history, entry) {
    const list = Array.isArray(history) ? [...history] : [];
    const signature = JSON.stringify({
        action: entry.action,
        evidence: entry.evidenceRefs || [],
        aspects: entry.knownAspects || [],
        disclosureEventId: entry.disclosureEventId || null,
        falseBelief: entry.falseBelief || null,
        reason: entry.reason || null,
    });
    const last = list[list.length - 1];
    if (last && JSON.stringify({
        action: last.action,
        evidence: last.evidenceRefs || [],
        aspects: last.knownAspects || [],
        disclosureEventId: last.disclosureEventId || null,
        falseBelief: last.falseBelief || null,
        reason: last.reason || null,
    }) === signature) {
        return list;
    }
    list.push(entry);
    return list;
}

export function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

export function resolveCharacter(doc, identity, character) {
    if (character === null || character === undefined) {
        throw new NexusError('Character is required', { code: ErrorCodes.VALIDATION_ERROR });
    }
    const findEntityById = id => (isPlainObject(doc) && Array.isArray(doc.records)
        ? doc.records.find(record => record?.type === 'entity' && record.id === id) || null
        : null);
    if (isPlainObject(character)) {
        const id = typeof character.id === 'string' && character.id.trim() ? character.id.trim() : null;
        let name = String(character.name ?? character.characterName ?? id ?? '').trim();
        if (id) {
            const entity = findEntityById(id);
            if (entity?.name) name = entity.name;
        }
        if (!id && !name) throw new NexusError('Character must have an id or name', { code: ErrorCodes.VALIDATION_ERROR });
        return { id, name: name || id, key: id || name.toLowerCase() };
    }
    const text = String(character).trim();
    if (!text) throw new NexusError('Character is required', { code: ErrorCodes.VALIDATION_ERROR });
    const directEntity = findEntityById(text);
    if (directEntity) return { id: directEntity.id, name: directEntity.name || text, key: directEntity.id };
    let id = null;
    let name = text;
    if (identity && typeof identity.resolveMention === 'function') {
        try {
            const result = identity.resolveMention(doc, text);
            if (result.status === 'resolved') {
                id = result.entityId;
                const entity = findEntityById(id);
                if (entity?.name) name = entity.name;
            }
        } catch {
            /* fall back to name-only character */
        }
    }
    return { id, name, key: id || name.toLowerCase() };
}

export function findCharacterState(wkw, character) {
    const states = isPlainObject(wkw?.characterStates) ? wkw.characterStates : {};
    const candidates = [character.key, character.id, character.name, String(character.name || '').toLowerCase()].filter(Boolean);
    for (const key of candidates) {
        if (isPlainObject(states[key])) return { key, state: states[key] };
    }
    for (const [key, state] of Object.entries(states)) {
        if (!isPlainObject(state)) continue;
        if (character.id && state.characterId === character.id) return { key, state };
        if (character.name && String(state.characterName || '').toLowerCase() === character.name.toLowerCase()) return { key, state };
    }
    return { key: character.key, state: null };
}

function includesCharacter(list, character) {
    if (!Array.isArray(list)) return false;
    const id = character.id;
    const name = String(character.name || '').toLowerCase();
    return list.some(item => {
        const value = String(item ?? '').trim();
        if (!value) return false;
        if (id && value === id) return true;
        return value.toLowerCase() === name;
    });
}

export function getCharacterKnowledge(record, character) {
    const wkw = isPlainObject(record?.extensions?.wkw) ? record.extensions.wkw : {};
    const { state } = findCharacterState(wkw, character);
    const legacyKnown = includesCharacter(wkw.knownBy, character) || includesCharacter(wkw.knownByIds, character);
    const legacyUnknown = includesCharacter(wkw.unknownTo, character) || includesCharacter(wkw.unknownToIds, character) || includesCharacter(wkw.hidingFrom, character);
    const legacySuspected = includesCharacter(wkw.suspectedBy, character) || includesCharacter(wkw.suspectedByIds, character);
    const legacyFalseBeliefs = (Array.isArray(wkw.falseBeliefs) ? wkw.falseBeliefs : []).filter(item => isPlainObject(item)
        && (String(item.character || '').toLowerCase() === String(character.name || '').toLowerCase() || (character.id && item.characterId === character.id)));
    const knows = state && typeof state.knows === 'boolean' ? state.knows : legacyKnown;
    const believes = state && typeof state.believes === 'boolean' ? state.believes : legacyFalseBeliefs.length > 0;
    const suspects = state && typeof state.suspects === 'boolean' ? state.suspects : legacySuspected;
    const misunderstands = state && typeof state.misunderstands === 'boolean' ? state.misunderstands : legacyFalseBeliefs.length > 0;
    const conceals = Boolean(state?.conceals);
    const knownAspects = Array.isArray(state?.knownAspects) ? [...state.knownAspects] : [];
    const unknownAspects = Array.isArray(state?.unknownAspects) ? [...state.unknownAspects] : [];
    const partial = knownAspects.length > 0 && unknownAspects.length > 0;
    const falseBeliefs = Array.isArray(state?.falseBeliefs) ? deepClone(state.falseBeliefs) : deepClone(legacyFalseBeliefs);
    return {
        character: { id: character.id || null, name: character.name, key: character.key },
        recordId: record?.id ?? null,
        fact: getWkwFact(record),
        knows,
        believes,
        suspects,
        doesNotKnow: !knows,
        misunderstands,
        conceals,
        partial,
        knownAspects,
        unknownAspects,
        falseBeliefs,
        concealment: isPlainObject(state?.concealment) ? deepClone(state.concealment) : null,
        acquisition: isPlainObject(state?.acquisition) ? deepClone(state.acquisition) : null,
        evidenceRefs: Array.isArray(state?.evidenceRefs) ? [...state.evidenceRefs] : [],
        confidence: Number.isFinite(state?.confidence) ? state.confidence : (Number.isFinite(record?.confidence) ? record.confidence : 0),
        history: Array.isArray(state?.history) ? deepClone(state.history) : [],
        publicStatus: wkw.publicStatus || 'private',
        publiclyKnown: Boolean(wkw.publiclyKnown),
        legacyUnknown,
    };
}

export function formatCharacterKnowledgeText(record, state) {
    const fact = getWkwFact(record);
    if (state.partial && state.knownAspects.length) {
        return `${fact} [partial: ${state.knownAspects.join(', ')}]`;
    }
    return fact;
}

export function buildCharacterKnowledgeView(doc, character, { includeBeliefs = true, includeSuspects = true, includePartial = true, includeConcealment = true } = {}) {
    const records = Array.isArray(doc?.records) ? doc.records.filter(record => record?.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw)) : [];
    const out = [];
    for (const record of records) {
        const state = getCharacterKnowledge(record, character);
        const include = state.knows
            || (includeBeliefs && state.believes)
            || (includeSuspects && state.suspects)
            || (includeConcealment && state.conceals)
            || (includePartial && state.partial);
        if (!include) continue;
        out.push({
            recordId: record.id,
            fact: state.fact,
            state: state.knows ? 'known' : state.believes ? 'believed' : state.suspects ? 'suspected' : state.conceals ? 'concealed' : 'unknown',
            knows: state.knows,
            believes: state.believes,
            suspects: state.suspects,
            doesNotKnow: state.doesNotKnow,
            misunderstands: state.misunderstands,
            conceals: state.conceals,
            partial: state.partial,
            knownAspects: state.knownAspects,
            unknownAspects: state.unknownAspects,
            falseBeliefs: state.falseBeliefs,
            concealment: state.concealment,
            acquisition: state.acquisition,
            evidenceRefs: state.evidenceRefs,
            confidence: state.confidence,
            text: formatCharacterKnowledgeText(record, state),
        });
    }
    return out;
}

export function buildObjectiveCanonView(doc) {
    const records = Array.isArray(doc?.records) ? doc.records : [];
    const out = [];
    for (const record of records) {
        if (!isPlainObject(record) || record.lifecycle?.status !== 'active') continue;
        const epistemic = isPlainObject(record.extensions?.epistemic) ? record.extensions.epistemic : {};
        const evidenceKinds = Array.isArray(epistemic.evidenceKinds) ? epistemic.evidenceKinds : [];
        let include = false;
        if (record.type === 'knowledge_claim') {
            include = record.truthStatus === 'true'
                || (epistemic.establishedTruth === true && evidenceKinds.includes('observed_event'));
        } else {
            include = epistemic.establishedTruth === true;
        }
        if (!include) continue;
        const text = record.type === 'knowledge_claim'
            ? getWkwFact(record)
            : (record.statement || record.title || record.summary || record.name || record.description || record.claim || '');
        out.push({
            recordId: record.id,
            type: record.type,
            text,
            awareness: 'objective_canon',
            characterKnowledge: false,
            confidence: record.confidence,
            evidenceKinds,
        });
    }
    return out;
}

export function buildCharacterContext(doc, character, { includeObjectiveCanon = false, maxTokens = Infinity } = {}) {
    const characterKnowledge = buildCharacterKnowledgeView(doc, character);
    const objectiveCanon = includeObjectiveCanon ? buildObjectiveCanonView(doc) : [];
    const lines = [];
    let used = 0;
    const budget = Number.isFinite(maxTokens) ? Math.max(0, maxTokens) : Infinity;
    const addLine = line => {
        const tokens = Math.ceil(String(line).length / 4);
        if (used + tokens > budget) return false;
        lines.push(line);
        used += tokens;
        return true;
    };
    if (characterKnowledge.length) {
        addLine(`Character knowledge (${character.name}):`);
        for (const entry of characterKnowledge) {
            if (!addLine(`- ${entry.text}`)) break;
        }
    }
    if (objectiveCanon.length) {
        addLine('Objective canon (not character awareness):');
        for (const entry of objectiveCanon) {
            if (!addLine(`- ${entry.text}`)) break;
        }
    }
    return {
        character: { id: character.id || null, name: character.name, key: character.key },
        characterKnowledge,
        objectiveCanon,
        text: lines.join('\n'),
        tokens: used,
    };
}

export function buildPromptContextForCharacter(doc, character, options = {}) {
    return buildCharacterContext(doc, character, options).text;
}

export function redactTextForCharacter(doc, character, text) {
    let output = String(text ?? '');
    const records = Array.isArray(doc?.records) ? doc.records.filter(record => record?.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw)) : [];
    for (const record of records) {
        const state = getCharacterKnowledge(record, character);
        const fact = getWkwFact(record);
        if (!state.knows && fact && fact.length >= 3) {
            const escaped = fact.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            output = output.replace(new RegExp(escaped, 'gi'), '[redacted]');
        }
        if (state.partial) {
            for (const aspect of state.unknownAspects) {
                if (!aspect || aspect.length < 2) continue;
                const escaped = String(aspect).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                output = output.replace(new RegExp(escaped, 'gi'), '[redacted]');
            }
        }
    }
    return output;
}

export function filterRecapForCharacter(doc, recapRecord, character) {
    return {
        ...deepClone(recapRecord),
        summary: redactTextForCharacter(doc, character, recapRecord?.summary || ''),
        redacted: true,
        awareness: 'character_knowledge',
    };
}

export function filterChapterForCharacter(doc, chapterRecord, character) {
    return {
        ...deepClone(chapterRecord),
        summary: redactTextForCharacter(doc, character, chapterRecord?.summary || ''),
        redacted: true,
        awareness: 'character_knowledge',
    };
}

export function filterRecordsForCharacter(doc, character, records, { includeObjectiveCanon = false } = {}) {
    const list = Array.isArray(records) ? records : (Array.isArray(doc?.records) ? doc.records : []);
    const out = [];
    for (const record of list) {
        if (!isPlainObject(record)) continue;
        if (record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw)) {
            const state = getCharacterKnowledge(record, character);
            if (state.knows || state.believes || state.suspects || state.conceals || state.partial) {
                out.push({ ...deepClone(record), awareness: 'character_knowledge', epistemicState: state });
            }
        } else if (includeObjectiveCanon) {
            out.push({ ...deepClone(record), awareness: 'objective_canon' });
        }
    }
    return out;
}

export function buildGlobalCanonView(doc) {
    return buildObjectiveCanonView(doc);
}

export function mergeRecordEvidence(record, evidenceList) {
    return evidenceList.reduce((list, evidence) => mergeEvidence(list, evidence), Array.isArray(record?.sourceEvidence) ? record.sourceEvidence : []);
}

export function updateRecordEpistemic(record, evidenceList, fallbackKind = null) {
    const mergedEvidence = mergeRecordEvidence(record, evidenceList);
    const epistemic = computeEpistemic(mergedEvidence, fallbackKind || evidenceList[0]?.kind || 'direct_statement');
    return { mergedEvidence, epistemic };
}

export { isoNow };
