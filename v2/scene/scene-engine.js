import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import {
    appendHistory,
    evidenceRefsFrom,
    evidenceSignature,
    isoNow,
    mergeRecordEvidence,
    normalizeEvidenceList,
    resolveCharacter,
    uniqueStrings,
} from '../epistemic/state.js';
import { parseStoryTimestamp, parseTemporalRange } from '../temporal/timestamps.js';
import { PRESENCE_STATES } from './constants.js';
import {
    classifyPresenceFromEvidence,
    defaultObservation,
} from './presence.js';

function maxConfidence(evidenceList) {
    return evidenceList.reduce((max, item) => Math.max(max, Number.isFinite(item.confidence) ? item.confidence : 0), 0);
}

function physicalParticipantIds(participants) {
    return uniqueStrings(Object.values(participants || {})
        .filter(participant => participant?.present && participant?.characterId)
        .map(participant => participant.characterId));
}

function findParticipant(scene, character) {
    const participants = scene?.extensions?.scene?.participants;
    if (!isPlainObject(participants)) return null;
    if (isPlainObject(character)) {
        if (character.key && participants[character.key]) return participants[character.key];
        for (const participant of Object.values(participants)) {
            if (character.id && participant?.characterId === character.id) return participant;
            if (character.name && String(participant?.characterName || '').toLowerCase() === String(character.name).toLowerCase()) return participant;
        }
        return null;
    }
    const text = String(character ?? '').trim();
    if (!text) return null;
    if (participants[text]) return participants[text];
    const lower = text.toLowerCase();
    for (const [key, participant] of Object.entries(participants)) {
        if (key.toLowerCase() === lower || participant?.characterId === text || String(participant?.characterName || '').toLowerCase() === lower) {
            return participant;
        }
    }
    return null;
}

function appendTransition(transitions, entry) {
    const list = Array.isArray(transitions) ? [...transitions] : [];
    const signature = JSON.stringify({
        type: entry.type,
        toLocationId: entry.toLocationId || null,
        at: entry.at?.value ?? null,
        evidenceRefs: entry.evidenceRefs || [],
        reason: entry.reason || '',
    });
    if (list.some(item => JSON.stringify({
        type: item.type,
        toLocationId: item.toLocationId || null,
        at: item.at?.value ?? null,
        evidenceRefs: item.evidenceRefs || [],
        reason: item.reason || '',
    }) === signature)) {
        return list;
    }
    list.push(entry);
    return list;
}

function appendActivity(activities, entry) {
    const list = Array.isArray(activities) ? [...activities] : [];
    const signature = JSON.stringify({
        activity: entry.activity,
        characterId: entry.characterId || null,
        at: entry.at?.value ?? null,
        evidenceRefs: entry.evidenceRefs || [],
    });
    if (list.some(item => JSON.stringify({
        activity: item.activity,
        characterId: item.characterId || null,
        at: item.at?.value ?? null,
        evidenceRefs: item.evidenceRefs || [],
    }) === signature)) {
        return list;
    }
    list.push(entry);
    return list;
}

export class SceneEngine {
    constructor({ canonical, identity, ingestion = null, wkw = null, epistemic = null, temporal = null, logger = null, events = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.epistemic = epistemic;
        this.temporal = temporal;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
    }

    _getScene(doc, sceneId) {
        const record = this.canonical.getRecordById(doc, sceneId);
        if (!record || record.type !== 'event' || !isPlainObject(record.extensions?.scene)) {
            throw new NexusError(`Scene "${sceneId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { sceneId } });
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
            throw new NexusError('Scene update produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        return doc;
    }

    _getCurrentSceneRecord(doc, chatId = null) {
        const pointer = doc.extensions?.sceneState?.currentSceneId;
        if (pointer) {
            const record = this.canonical.getRecordById(doc, pointer);
            if (record?.extensions?.scene?.status === 'active' && (!chatId || record.extensions.scene.chatId === chatId)) return record;
        }
        const scenes = this.listScenes(doc, { chatId, status: 'active' });
        return scenes.length ? scenes[scenes.length - 1] : null;
    }

    _setCurrentScene(doc, sceneId, chatId, iso) {
        doc.extensions = {
            ...(isPlainObject(doc.extensions) ? doc.extensions : {}),
            sceneState: {
                ...(isPlainObject(doc.extensions?.sceneState) ? doc.extensions.sceneState : {}),
                chatId,
                currentSceneId: sceneId,
                updatedAt: iso,
            },
        };
    }

    _createSceneRecord(doc, { chatId, locationId, locationName, participantsInput, evidenceList, storyTime, now, iso, title, description, sceneKeySuffix = '' }) {
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const sharedText = evidenceList.map(item => item.excerpt || '').join(' ');
        const sceneId = this.canonical.stableId('event', `scene:${chatId}:${locationId || ''}:${evidenceSignature(evidenceList)}:${storyTime?.value || ''}:${sceneKeySuffix}`);
        const existing = this.canonical.getRecordById(doc, sceneId);
        if (existing) return { record: existing, created: false };
        const participants = {};
        for (const item of Array.isArray(participantsInput) ? participantsInput : []) {
            const rawCharacter = isPlainObject(item) && ('character' in item || 'characterId' in item || 'name' in item)
                ? (item.character ?? item.characterId ?? item.name)
                : item;
            const character = resolveCharacter(doc, this.identity, rawCharacter);
            const itemEvidence = isPlainObject(item) && item.evidence ? normalizeEvidenceList(item.evidence) : evidenceList;
            const itemEvidenceRefs = evidenceRefsFrom(itemEvidence);
            const text = isPlainObject(item) && item.evidenceText
                ? item.evidenceText
                : (itemEvidence.map(entry => entry.excerpt || '').join(' ') || sharedText);
            let presence;
            if (isPlainObject(item) && item.presence && PRESENCE_STATES.includes(item.presence)) {
                presence = item.presence;
            } else if (isPlainObject(item) && (item.retrospective || item.communication || item.evidence || item.evidenceText)) {
                presence = classifyPresenceFromEvidence({
                    text,
                    retrospective: Boolean(item.retrospective),
                    communication: Boolean(item.communication),
                });
            } else {
                presence = 'physically_present';
            }
            if (!PRESENCE_STATES.includes(presence)) presence = 'unknown';
            if (isPlainObject(item) && item.retrospective && presence === 'physically_present') presence = 'remembered';
            const observation = isPlainObject(item) && isPlainObject(item.observation)
                ? { ...defaultObservation(presence), ...deepClone(item.observation) }
                : defaultObservation(presence);
            participants[character.key] = {
                characterId: character.id || null,
                characterName: character.name,
                presence,
                present: presence === 'physically_present',
                evidenceRefs: uniqueStrings([...evidenceRefs, ...itemEvidenceRefs]),
                enteredAt: presence === 'physically_present' ? storyTime : null,
                exitedAt: presence === 'departed' ? storyTime : null,
                observation,
                activities: [],
                history: appendHistory([], {
                    at: iso,
                    action: 'presence',
                    presence,
                    evidenceRefs: itemEvidenceRefs,
                    storyTime,
                    retrospective: Boolean(item?.retrospective),
                }),
            };
        }
        const record = this.canonical.createRecord('event', {
            id: sceneId,
            title: title || `Scene: ${locationName || 'Unknown location'}`,
            description: description || '',
            participants: physicalParticipantIds(participants),
            locationId: locationId || '',
            occurredAt: storyTime?.value ?? null,
            temporalValidity: storyTime ? { from: storyTime.value, to: null, precision: storyTime.precision, metadata: {} } : {},
            scope: { kind: 'chat', id: chatId },
            sourceEvidence: evidenceList,
            confidence: maxConfidence(evidenceList),
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: { createdBy: 'scene', chatId },
            extensions: {
                temporal: {
                    eventTime: parseTemporalRange({ from: storyTime?.value ?? null, to: null }),
                },
                scene: {
                    sceneId,
                    chatId,
                    locationId: locationId || '',
                    locationName: locationName || '',
                    status: 'active',
                    startedAt: storyTime,
                    endedAt: null,
                    endedBy: [],
                    participants,
                    activities: [],
                    transitions: [],
                    boundaries: { complete: true, uncertain: false, reason: '' },
                    evidenceRefs,
                    updatedAt: iso,
                },
            },
        }, { now });
        doc.records.push(record);
        return { record, created: true };
    }

    startScene(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const chatId = params.chatId || workingDoc.metadata?.chatId || 'default';
        const evidenceList = normalizeEvidenceList(params.evidence);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') {
            throw new NexusError('Invalid scene start time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: storyTime.reason } });
        }
        let locationId = '';
        let locationName = params.locationName || '';
        if (params.locationId) {
            const resolved = resolveCharacter(workingDoc, this.identity, params.locationId);
            locationId = resolved.id || String(params.locationId);
            if (!locationName) locationName = resolved.name || this.canonical.getRecordById(workingDoc, locationId)?.name || '';
        }
        const { record: scene } = this._createSceneRecord(workingDoc, {
            chatId,
            locationId,
            locationName,
            participantsInput: params.participants,
            evidenceList,
            storyTime,
            now,
            iso,
            title: params.title,
            description: params.description,
        });
        this._setCurrentScene(workingDoc, scene.id, chatId, iso);
        this._validate(workingDoc);
        return { doc: workingDoc, scene };
    }

    transitionScene(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const chatId = params.chatId || workingDoc.metadata?.chatId || 'default';
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') {
            throw new NexusError('Invalid scene transition time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: storyTime.reason } });
        }
        let locationId = '';
        let locationName = params.locationName || '';
        if (params.locationId) {
            const resolved = resolveCharacter(workingDoc, this.identity, params.locationId);
            locationId = resolved.id || String(params.locationId);
            if (!locationName) locationName = resolved.name || this.canonical.getRecordById(workingDoc, locationId)?.name || '';
        }
        const previous = params.fromSceneId ? this._getScene(workingDoc, params.fromSceneId) : this._getCurrentSceneRecord(workingDoc, chatId);
        const newParticipantsInput = Array.isArray(params.participants) ? params.participants : [];
        const newKeys = new Set(newParticipantsInput.map(item => {
            const rawCharacter = isPlainObject(item) && ('character' in item || 'characterId' in item || 'name' in item)
                ? (item.character ?? item.characterId ?? item.name)
                : item;
            return resolveCharacter(workingDoc, this.identity, rawCharacter).key;
        }));
        let updatedPrevious = null;
        if (previous) {
            const previousExt = deepClone(previous.extensions.scene);
            previousExt.status = 'ended';
            previousExt.endedAt = storyTime;
            previousExt.endedBy = evidenceRefs;
            previousExt.transitions = appendTransition(previousExt.transitions, {
                type: 'scene_transition',
                toLocationId: locationId,
                at: storyTime,
                evidenceRefs,
                reason: params.reason || '',
                recordedAt: iso,
            });
            const participants = isPlainObject(previousExt.participants) ? { ...previousExt.participants } : {};
            for (const [key, participant] of Object.entries(participants)) {
                if (!isPlainObject(participant)) continue;
                if (participant.present && !newKeys.has(key)) {
                    participant.presence = 'departed';
                    participant.present = false;
                    participant.exitedAt = storyTime;
                    participant.history = appendHistory(participant.history, {
                        at: iso,
                        action: 'departed',
                        reason: params.reason || 'scene transition',
                        evidenceRefs,
                        storyTime,
                    });
                }
            }
            previousExt.participants = participants;
            previousExt.updatedAt = iso;
            updatedPrevious = this.canonical.updateRecord(previous, {
                participants: physicalParticipantIds(participants),
                temporalValidity: {
                    ...(isPlainObject(previous.temporalValidity) ? previous.temporalValidity : {}),
                    from: previousExt.startedAt?.value ?? previous.temporalValidity?.from ?? null,
                    to: storyTime?.value ?? previous.temporalValidity?.to ?? null,
                    precision: storyTime?.precision || previous.temporalValidity?.precision || 'unknown',
                },
                extensions: {
                    ...(isPlainObject(previous.extensions) ? previous.extensions : {}),
                    temporal: {
                        ...(isPlainObject(previous.extensions?.temporal) ? previous.extensions.temporal : {}),
                        eventTime: parseTemporalRange({ from: previousExt.startedAt?.value ?? null, to: storyTime?.value ?? null }),
                    },
                    scene: previousExt,
                },
            }, { now, reason: params.reason || 'scene transition', changedBy: 'scene' });
            this._replaceRecord(workingDoc, updatedPrevious);
        }
        const { record: scene } = this._createSceneRecord(workingDoc, {
            chatId,
            locationId,
            locationName,
            participantsInput: newParticipantsInput,
            evidenceList,
            storyTime,
            now,
            iso,
            title: params.title,
            description: params.description,
            sceneKeySuffix: `transition:${previous?.id || 'none'}`,
        });
        this._setCurrentScene(workingDoc, scene.id, chatId, iso);
        this._validate(workingDoc);
        return { doc: workingDoc, previousScene: updatedPrevious, scene };
    }

    endScene(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const scene = this._getScene(workingDoc, params.sceneId);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') {
            throw new NexusError('Invalid scene end time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: storyTime.reason } });
        }
        const sceneExt = deepClone(scene.extensions.scene);
        sceneExt.status = 'ended';
        sceneExt.endedAt = storyTime;
        sceneExt.endedBy = evidenceRefs;
        sceneExt.transitions = appendTransition(sceneExt.transitions, {
            type: 'scene_end',
            at: storyTime,
            evidenceRefs,
            reason: params.reason || '',
            recordedAt: iso,
        });
        sceneExt.updatedAt = iso;
        const updated = this.canonical.updateRecord(scene, {
            temporalValidity: {
                ...(isPlainObject(scene.temporalValidity) ? scene.temporalValidity : {}),
                from: sceneExt.startedAt?.value ?? scene.temporalValidity?.from ?? null,
                to: storyTime?.value ?? scene.temporalValidity?.to ?? null,
                precision: storyTime?.precision || scene.temporalValidity?.precision || 'unknown',
            },
            extensions: {
                ...(isPlainObject(scene.extensions) ? scene.extensions : {}),
                temporal: {
                    ...(isPlainObject(scene.extensions?.temporal) ? scene.extensions.temporal : {}),
                    eventTime: parseTemporalRange({ from: sceneExt.startedAt?.value ?? null, to: storyTime?.value ?? null }),
                },
                scene: sceneExt,
            },
        }, { now, reason: params.reason || 'scene ended', changedBy: 'scene' });
        this._replaceRecord(workingDoc, updated);
        if (workingDoc.extensions?.sceneState?.currentSceneId === scene.id) {
            workingDoc.extensions = {
                ...workingDoc.extensions,
                sceneState: { ...workingDoc.extensions.sceneState, currentSceneId: null, updatedAt: iso },
            };
        }
        this._validate(workingDoc);
        return { doc: workingDoc, scene: updated };
    }

    recordPresence(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const scene = this._getScene(workingDoc, params.sceneId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') {
            throw new NexusError('Invalid presence story time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: storyTime.reason } });
        }
        const text = params.evidenceText || evidenceList.map(item => item.excerpt || '').join(' ');
        let presence = params.presence && PRESENCE_STATES.includes(params.presence)
            ? params.presence
            : classifyPresenceFromEvidence({ text, retrospective: Boolean(params.retrospective), communication: Boolean(params.communication) });
        if (params.retrospective && presence === 'physically_present') presence = 'remembered';
        if (!PRESENCE_STATES.includes(presence)) presence = 'unknown';
        const sceneExt = deepClone(scene.extensions.scene);
        const participants = isPlainObject(sceneExt.participants) ? { ...sceneExt.participants } : {};
        const existing = participants[character.key] || {};
        const observation = isPlainObject(params.observation)
            ? {
                ...defaultObservation(presence),
                ...(isPlainObject(existing.observation) ? existing.observation : {}),
                ...deepClone(params.observation),
            }
            : (isPlainObject(existing.observation) ? existing.observation : defaultObservation(presence));
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            presence,
            present: presence === 'physically_present',
            evidenceRefs: uniqueStrings([...(Array.isArray(existing.evidenceRefs) ? existing.evidenceRefs : []), ...evidenceRefs]),
            enteredAt: presence === 'physically_present' ? (existing.enteredAt ?? storyTime) : (existing.enteredAt ?? null),
            exitedAt: presence === 'departed' ? storyTime : (existing.exitedAt ?? null),
            observation,
            activities: Array.isArray(existing.activities) ? existing.activities : [],
            history: appendHistory(existing.history, {
                at: iso,
                action: params.action || 'presence',
                presence,
                evidenceRefs,
                storyTime,
                retrospective: Boolean(params.retrospective),
                reason: params.reason || '',
            }),
        };
        participants[character.key] = state;
        sceneExt.participants = participants;
        sceneExt.updatedAt = iso;
        const mergedEvidence = mergeRecordEvidence(scene, evidenceList);
        const beforeScene = JSON.stringify(scene.extensions?.scene || {});
        const beforeEvidenceCount = Array.isArray(scene.sourceEvidence) ? scene.sourceEvidence.length : 0;
        if (JSON.stringify(sceneExt) === beforeScene && mergedEvidence.length === beforeEvidenceCount) {
            return { doc: workingDoc, scene, participant: state };
        }
        const updated = this.canonical.updateRecord(scene, {
            participants: physicalParticipantIds(participants),
            sourceEvidence: mergedEvidence,
            extensions: { ...(isPlainObject(scene.extensions) ? scene.extensions : {}), scene: sceneExt },
        }, { now, reason: params.reason || 'scene presence', changedBy: 'scene' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, scene: updated, participant: state };
    }

    recordEntry(doc, params = {}) {
        return this.recordPresence(doc, { ...params, presence: 'physically_present', action: 'entered' });
    }

    recordExit(doc, params = {}) {
        return this.recordPresence(doc, { ...params, presence: 'departed', action: 'exited' });
    }

    recordMention(doc, params = {}) {
        return this.recordPresence(doc, { ...params, presence: 'mentioned', action: 'mentioned' });
    }

    recordRemembered(doc, params = {}) {
        return this.recordPresence(doc, { ...params, presence: 'remembered', action: 'remembered' });
    }

    recordExpected(doc, params = {}) {
        return this.recordPresence(doc, { ...params, presence: 'expected', action: 'expected' });
    }

    recordRemoteCommunication(doc, params = {}) {
        return this.recordPresence(doc, {
            ...params,
            presence: 'remotely_communicating',
            action: 'remote_communication',
            observation: {
                canObserve: false,
                canHear: params.canHear ?? null,
                visibility: 'blocked',
                distance: 'remote',
                barriers: ['remote'],
                context: params.channel || params.context || '',
                ...(isPlainObject(params.observation) ? params.observation : {}),
            },
        });
    }

    recordActivity(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const scene = this._getScene(workingDoc, params.sceneId);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') throw new NexusError('Invalid activity story time', { code: ErrorCodes.VALIDATION_ERROR });
        const activity = String(params.activity ?? '').trim();
        if (!activity) throw new NexusError('Activity text is required', { code: ErrorCodes.VALIDATION_ERROR });
        const character = params.character ? resolveCharacter(workingDoc, this.identity, params.character) : null;
        const sceneExt = deepClone(scene.extensions.scene);
        const entry = {
            activity,
            characterId: character?.id || null,
            characterName: character?.name || null,
            at: storyTime,
            evidenceRefs,
            recordedAt: iso,
        };
        sceneExt.activities = appendActivity(sceneExt.activities, entry);
        if (character) {
            const participants = isPlainObject(sceneExt.participants) ? { ...sceneExt.participants } : {};
            const existing = participants[character.key] || {};
            participants[character.key] = {
                ...existing,
                characterId: character.id || existing.characterId || null,
                characterName: character.name,
                activities: appendActivity(existing.activities, entry),
            };
            sceneExt.participants = participants;
        }
        sceneExt.updatedAt = iso;
        const mergedEvidence = mergeRecordEvidence(scene, evidenceList);
        const updated = this.canonical.updateRecord(scene, {
            sourceEvidence: mergedEvidence,
            extensions: { ...(isPlainObject(scene.extensions) ? scene.extensions : {}), scene: sceneExt },
        }, { now, reason: params.reason || 'scene activity', changedBy: 'scene' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, scene: updated, activity: entry };
    }

    recordObservationBoundary(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const scene = this._getScene(workingDoc, params.sceneId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const sceneExt = deepClone(scene.extensions.scene);
        const participants = isPlainObject(sceneExt.participants) ? { ...sceneExt.participants } : {};
        const existing = participants[character.key] || {};
        const observation = {
            canObserve: params.canObserve === undefined ? null : params.canObserve,
            canHear: params.canHear === undefined ? null : params.canHear,
            visibility: params.visibility || 'unknown',
            distance: params.distance || existing.observation?.distance || 'unknown',
            barriers: Array.isArray(params.barriers) ? uniqueStrings(params.barriers) : [],
            context: String(params.context ?? ''),
            evidenceRefs,
            recordedAt: iso,
        };
        participants[character.key] = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            presence: existing.presence || 'unknown',
            present: Boolean(existing.present),
            observation,
            history: appendHistory(existing.history, {
                at: iso,
                action: 'observation_boundary',
                canObserve: observation.canObserve,
                canHear: observation.canHear,
                visibility: observation.visibility,
                evidenceRefs,
            }),
        };
        sceneExt.participants = participants;
        sceneExt.updatedAt = iso;
        const mergedEvidence = mergeRecordEvidence(scene, evidenceList);
        const updated = this.canonical.updateRecord(scene, {
            sourceEvidence: mergedEvidence,
            extensions: { ...(isPlainObject(scene.extensions) ? scene.extensions : {}), scene: sceneExt },
        }, { now, reason: params.reason || 'observation boundary', changedBy: 'scene' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, scene: updated, participant: participants[character.key] };
    }

    canCharacterObserve(scene, character) {
        const participant = findParticipant(scene, character);
        if (!participant) {
            return {
                canObserve: null,
                canHear: null,
                visibility: 'unknown',
                distance: 'unknown',
                barriers: [],
                context: '',
                presence: 'unknown',
                present: false,
                reason: 'not in scene',
            };
        }
        const observation = isPlainObject(participant.observation) ? participant.observation : defaultObservation(participant.presence);
        return {
            ...deepClone(observation),
            presence: participant.presence,
            present: Boolean(participant.present),
            reason: participant.present ? null : `presence:${participant.presence}`,
        };
    }

    recordObservationKnowledge(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const scene = this._getScene(workingDoc, params.sceneId);
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const storyTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (storyTime?.status === 'invalid') throw new NexusError('Invalid observation story time', { code: ErrorCodes.VALIDATION_ERROR });
        const participant = findParticipant(scene, character);
        if (!participant) return { doc: workingDoc, granted: false, reason: 'character is not in scene' };
        if (!['physically_present', 'remotely_communicating'].includes(participant.presence)) {
            return { doc: workingDoc, granted: false, reason: `presence:${participant.presence}` };
        }
        const observation = isPlainObject(participant.observation) ? participant.observation : defaultObservation(participant.presence);
        const text = evidenceList.map(item => item.excerpt || '').join(' ');
        const explicitObserved = params.observed === true || params.heard === true || params.received === true || params.discovered === true;
        const textObserved = /\b(saw|sees|watched|witnessed|observed|heard|hears|listened|overheard|received|read|discovered|found out|learned)\b/i.test(text);
        if (!explicitObserved && !textObserved) {
            return { doc: workingDoc, granted: false, reason: 'no observation evidence' };
        }
        if (participant.presence === 'physically_present' && observation.canObserve === false && observation.canHear === false && !params.received && !params.discovered) {
            return { doc: workingDoc, granted: false, reason: 'observation blocked' };
        }
        if (participant.presence === 'remotely_communicating' && observation.canHear === false && !params.received && !params.discovered) {
            return { doc: workingDoc, granted: false, reason: 'remote communication blocked' };
        }
        const acquisitionMethod = params.acquisitionMethod
            || (params.heard ? 'overhearing' : (participant.presence === 'remotely_communicating' ? 'conversation' : 'direct_observation'));
        const result = this.epistemic.recordKnowledge(workingDoc, {
            secretRecordId: params.recordId,
            character,
            acquisitionMethod,
            evidence: evidenceList,
            context: {
                sceneId: scene.id,
                locationId: scene.extensions.scene.locationId,
                ...(isPlainObject(params.context) ? params.context : {}),
            },
            storyTime: params.storyTime,
            now,
        });
        return { doc: result.doc, granted: true, record: result.record, state: result.state };
    }

    resolveSceneReference(doc, mention, { contextEntityIds = [] } = {}) {
        const result = this.identity.resolveMention(doc, mention, { contextEntityIds });
        if (result.status === 'resolved') {
            return {
                status: 'resolved',
                entityId: result.entityId,
                entity: this.canonical.getRecordById(doc, result.entityId),
                presence: 'unknown',
            };
        }
        if (result.status === 'ambiguous') {
            return { status: 'ambiguous', entityId: null, candidates: result.candidates, presence: 'unknown' };
        }
        return { status: 'unresolved', entityId: null, candidates: [], presence: 'unknown' };
    }

    getScenePresence(scene, character) {
        const participant = findParticipant(scene, character);
        if (!participant) {
            return {
                presence: 'unknown',
                present: false,
                observation: defaultObservation('unknown'),
                evidenceRefs: [],
                activities: [],
                history: [],
            };
        }
        return deepClone(participant);
    }

    getSceneParticipants(scene, { presence = 'physically_present' } = {}) {
        const participants = scene?.extensions?.scene?.participants;
        if (!isPlainObject(participants)) return [];
        return Object.values(participants)
            .filter(participant => isPlainObject(participant) && (!presence || participant.presence === presence))
            .map(participant => deepClone(participant));
    }

    getCurrentScene(doc, { chatId = null } = {}) {
        return this._getCurrentSceneRecord(doc, chatId);
    }

    getScene(doc, sceneId) {
        return this._getScene(doc, sceneId);
    }

    listScenes(doc, { chatId = null, status = null } = {}) {
        if (!Array.isArray(doc?.records)) return [];
        return doc.records.filter(record => {
            if (record?.type !== 'event' || !isPlainObject(record.extensions?.scene)) return false;
            if (chatId && record.extensions.scene.chatId !== chatId) return false;
            if (status && record.extensions.scene.status !== status) return false;
            return true;
        });
    }

    getOverlappingScenes(doc, sceneId) {
        const scene = this._getScene(doc, sceneId);
        const others = this.listScenes(doc).filter(record => record.id !== scene.id);
        const overlapping = [];
        const uncertain = [];
        for (const other of others) {
            const comparison = this.temporal.compareRecords(doc, scene.id, other.id);
            if (['overlaps', 'during', 'contains', 'same_time'].includes(comparison.relation)) {
                overlapping.push({
                    sceneId: other.id,
                    relation: comparison.relation,
                    uncertain: Boolean(comparison.uncertain),
                    confidence: comparison.confidence,
                });
            } else if (comparison.relation === 'unknown' && comparison.uncertain) {
                uncertain.push({ sceneId: other.id, reason: comparison.reason });
            }
        }
        return { overlapping, uncertain };
    }

    getSceneTimeline(doc, { chatId = null } = {}) {
        const scenes = this.listScenes(doc, { chatId });
        const entries = scenes.map(scene => ({
            sceneId: scene.id,
            title: scene.title,
            locationId: scene.extensions.scene.locationId,
            status: scene.extensions.scene.status,
            startedAt: scene.extensions.scene.startedAt,
            endedAt: scene.extensions.scene.endedAt,
            temporal: this.temporal.getTemporalDimensions(scene),
        }));
        const ordering = this.temporal.orderRecords(doc, scenes.map(scene => scene.id));
        return { entries, ...ordering };
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createSceneModule() {
    return defineModule({
        id: 'scene.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Scene awareness, character presence, observation boundaries and transitions',
        dependencies: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service'],
        provides: ['scene.service'],
        requires: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service'],
        init(ctx) {
            const engine = new SceneEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                epistemic: ctx.getService('epistemic.service'),
                temporal: ctx.getService('temporal.service'),
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            ctx.provide('scene.service', engine);
        },
        dispose(ctx) {
            if (ctx.hasService('scene.service')) ctx.getService('scene.service').dispose();
        },
    });
}
