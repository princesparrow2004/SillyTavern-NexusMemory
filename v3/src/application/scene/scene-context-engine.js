const PRESENCE_STATES = new Set(['present', 'remote', 'mentioned', 'departed', 'unknown']);

function normalizeId(value, label) {
    const id = String(value ?? '').trim();
    if (!id) throw new TypeError(label + ' is required');
    return id;
}

function evidenceIds(evidence) {
    return [...new Set((Array.isArray(evidence) ? evidence : [])
        .map(item => String(item?.messageId ?? '').trim()).filter(Boolean))];
}

export class SceneContextEngine {
    constructor({ now = () => Date.now(), requireEvidence = true } = {}) {
        this.now = now;
        this.requireEvidence = requireEvidence;
    }

    createState(input, { validMessageIds = null } = {}) {
        const characterId = normalizeId(input?.characterId, 'Character ID');
        const state = String(input?.presence || 'unknown');
        if (!PRESENCE_STATES.has(state)) throw new TypeError('Unsupported scene presence state');
        const evidence = Array.isArray(input?.sourceEvidence) ? input.sourceEvidence : [];
        const ids = evidenceIds(evidence);
        if (this.requireEvidence && !ids.length) throw new Error('Scene state requires message evidence');
        if (validMessageIds instanceof Set && ids.some(id => !validMessageIds.has(id))) {
            throw new Error('Scene evidence references a message outside the current transcript snapshot');
        }
        const explicitlyPhysical = input?.physicalPresence === true
            && ['observed_event', 'direct_statement', 'user_confirmed_canon'].some(kind => evidence.some(item => item.kind === kind));
        let presence = state;
        if (state === 'present' && !explicitlyPhysical) presence = 'unknown';
        return {
            characterId,
            presence,
            physicalPresence: presence === 'present' && explicitlyPhysical,
            location: String(input?.location || '').slice(0, 300),
            sceneId: String(input?.sceneId || '').slice(0, 200),
            sourceEvidence: structuredClone(evidence),
            confidence: Math.max(0, Math.min(1, Number(input?.confidence) || 0)),
            observedAt: this.now(),
        };
    }

    buildContext(states, { characterRoster = [], includeRemote = true } = {}) {
        const roster = new Set(characterRoster.map(character => String(character.id)));
        const latest = new Map();
        for (const state of Array.isArray(states) ? states : []) {
            if (!state || !roster.has(String(state.characterId))) continue;
            const previous = latest.get(String(state.characterId));
            if (!previous || Number(state.observedAt) >= Number(previous.observedAt)) {
                latest.set(String(state.characterId), state);
            }
        }
        const activeCharacterIds = new Set();
        const remoteCharacterIds = new Set();
        for (const [id, state] of latest) {
            if (state.presence === 'present' && state.physicalPresence === true) activeCharacterIds.add(id);
            if (includeRemote && state.presence === 'remote') remoteCharacterIds.add(id);
        }
        return {
            activeCharacterIds,
            remoteCharacterIds,
            states: [...latest.values()].map(state => structuredClone(state)),
        };
    }
}

export class CharacterKnowledgeEngine {
    constructor({ now = () => Date.now() } = {}) {
        this.now = now;
    }

    recordExposure(record, {
        sourceMessageId,
        exposedCharacterIds = [],
        exposureType = 'direct',
        confidence = 0.8,
    } = {}) {
        if (!record || typeof record !== 'object') throw new TypeError('A memory record is required');
        const messageId = normalizeId(sourceMessageId, 'Source message ID');
        const exposed = [...new Set(exposedCharacterIds.map(String).filter(Boolean))];
        if (!exposed.length) return { ...structuredClone(record), knowledge: { ...record.knowledge } };
        if (!['direct', 'observed', 'heard', 'communicated'].includes(exposureType)) {
            throw new TypeError('Unsupported knowledge exposure type');
        }
        const current = record.knowledge || { visibility: 'unknown', knownBy: [], notKnownBy: [], evidenceIds: [] };
        const knownBy = new Set(current.knownBy || []);
        for (const id of exposed) knownBy.add(id);
        const evidenceIds = new Set(current.evidenceIds || []);
        evidenceIds.add(messageId);
        const next = structuredClone(record);
        next.knowledge = {
            visibility: 'character-specific',
            knownBy: [...knownBy],
            notKnownBy: (current.notKnownBy || []).filter(id => !knownBy.has(String(id))),
            evidenceIds: [...evidenceIds],
        };
        next.metadata = {
            ...(next.metadata || {}),
            knowledgeExposure: [
                ...(Array.isArray(next.metadata?.knowledgeExposure) ? next.metadata.knowledgeExposure : []),
                { messageId, characterIds: exposed, exposureType, confidence: Math.max(0, Math.min(1, Number(confidence) || 0)), recordedAt: this.now() },
            ],
        };
        return next;
    }

    restrictToExplicitAudience(record, audienceCharacterIds, { messageId } = {}) {
        const allowed = new Set((Array.isArray(audienceCharacterIds) ? audienceCharacterIds : []).map(String));
        const current = record?.knowledge || {};
        const next = structuredClone(record);
        next.knowledge = {
            visibility: 'character-specific',
            knownBy: (current.knownBy || []).filter(id => allowed.has(String(id))),
            notKnownBy: [...new Set([...(current.notKnownBy || []), ...[]])],
            evidenceIds: [...new Set([...(current.evidenceIds || []), ...(messageId ? [String(messageId)] : [])])],
        };
        if (!next.knowledge.knownBy.length) next.knowledge.visibility = 'unknown';
        return next;
    }
}

export const sceneKnowledgeInternals = Object.freeze({ PRESENCE_STATES, evidenceIds });
