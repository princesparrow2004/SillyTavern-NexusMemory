import { deepClone, isPlainObject } from '../core/validation.js';
import {
    ESTABLISHED_EVIDENCE_KINDS,
    EVIDENCE_CONFIDENCE,
    EVIDENCE_KINDS,
    UNCONFIRMED_EVIDENCE_KINDS,
} from './constants.js';

const RUMOUR_RE = /\b(rumou?r|rumou?rs|they say|people say|i heard|heard that|it is said|word is|supposedly|allegedly|reportedly)\b/i;
const SPECULATION_RE = /\b(maybe|perhaps|might|could be|possibly|i think|i guess|i wonder|i suspect|not sure|unsure)\b/i;
const INFERENCE_RE = /\b(therefore|thus|hence|must be|must have|clearly|obviously|evidently|seems?|appears?|apparently|likely|probably|in conclusion|so it seems)\b/i;
const OBSERVED_ACTION_RE = /\b(opened|closed|attacked|arrived|left|entered|exited|took|gave|found|lost|killed|defeated|met|spoke|went|traveled|travelled|broke|built|destroyed|stole|bought|sold|married|betrayed|saved|rescued|helped|fought|won|visited|returned|escaped|fled|looked|picked|dropped|used|created|summoned|cast)\b/i;
const CANON_MARKER_RE = /\[(?:user\s+)?canon\]/i;

export function hashContent(text) {
    const value = String(text ?? '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(36)}_${value.length}`;
}

export function getMessageText(message) {
    if (typeof message === 'string') return message;
    if (!isPlainObject(message)) return '';
    const direct = [message.mes, message.message, message.text, message.content].find(value => typeof value === 'string');
    if (direct !== undefined) return direct;
    if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id) && typeof message.swipes[message.swipe_id] === 'string') {
        return message.swipes[message.swipe_id];
    }
    return '';
}

function parseTimestampValue(value) {
    if (value instanceof Date) {
        const time = value.getTime();
        return Number.isFinite(time) ? value.toISOString() : null;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : value;
        const date = new Date(ms);
        return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        if (/^\d+$/.test(trimmed)) return parseTimestampValue(Number(trimmed));
        const parsed = Date.parse(trimmed);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
    }
    return null;
}

export function extractGenuineTimestamp(message) {
    if (!isPlainObject(message)) return null;
    const candidates = [
        message.send_date,
        message.timestamp,
        message.createdAt,
        message.created_at,
        message.extra?.timestamp,
        message.extra?.send_date,
    ];
    for (const candidate of candidates) {
        const parsed = parseTimestampValue(candidate);
        if (parsed) return parsed;
    }
    return null;
}

export function getSpeakerAttribution(message) {
    if (!isPlainObject(message)) {
        return { name: 'Unknown', isUser: false, isSystem: false, entityId: null };
    }
    const isUser = Boolean(message.is_user ?? message.isUser);
    const isSystem = Boolean(message.is_system ?? message.isSystem);
    const rawName = message.name || message.speaker || message.character || (isUser ? 'User' : isSystem ? 'System' : 'Unknown');
    const name = String(rawName ?? '').trim() || 'Unknown';
    return { name, isUser, isSystem, entityId: null };
}

export function classifyEvidenceKind(text, message = {}, options = {}) {
    const value = String(text ?? '');
    const messageId = options.messageId ?? message?.id ?? message?.messageId ?? null;
    const confirmedIds = options.userConfirmedCanonIds;
    const confirmedById = confirmedIds instanceof Set
        ? confirmedIds.has(messageId)
        : Array.isArray(confirmedIds) && confirmedIds.includes(messageId);
    if (options.userConfirmedCanon === true
        || confirmedById
        || message?.isUserConfirmedCanon === true
        || message?.canon === true
        || message?.extra?.nexusCanon === true
        || message?.extra?.canon === true
        || CANON_MARKER_RE.test(value)) {
        return 'user_confirmed_canon';
    }
    if (RUMOUR_RE.test(value)) return 'rumour';
    if (SPECULATION_RE.test(value)) return 'speculation';
    if (INFERENCE_RE.test(value)) return 'inference';
    const isUser = Boolean(message?.is_user ?? message?.isUser);
    if (!isUser && OBSERVED_ACTION_RE.test(value)) return 'observed_event';
    return 'direct_statement';
}

export function buildEvidence({
    kind,
    messageId,
    messageIndex = null,
    chatId = null,
    speaker = 'Unknown',
    speakerId = null,
    timestamp = null,
    excerpt = '',
    confidence = null,
    messageRevision = 1,
    contentHash = '',
    swipeId = null,
    isUser = false,
    isSystem = false,
} = {}) {
    const evidenceKind = EVIDENCE_KINDS.includes(kind) ? kind : 'direct_statement';
    const safeConfidence = Number.isFinite(confidence)
        ? Math.min(1, Math.max(0, confidence))
        : EVIDENCE_CONFIDENCE[evidenceKind];
    return {
        kind: evidenceKind,
        ref: messageId ? `message:${messageId}` : 'message:unknown',
        messageId: messageId ?? null,
        messageIndex: Number.isInteger(messageIndex) ? messageIndex : null,
        chatId: chatId ?? null,
        speaker: String(speaker ?? 'Unknown'),
        speakerId: speakerId ?? null,
        timestamp: timestamp ?? null,
        excerpt: String(excerpt ?? '').slice(0, 500),
        confidence: safeConfidence,
        metadata: {
            contentHash: contentHash || '',
            messageRevision: Number.isInteger(messageRevision) ? messageRevision : 1,
            swipeId: swipeId ?? null,
            isUser: Boolean(isUser),
            isSystem: Boolean(isSystem),
        },
    };
}

export function getEvidenceProfile(record) {
    const evidence = Array.isArray(record?.sourceEvidence) ? record.sourceEvidence : [];
    const activeEvidence = evidence.filter(item => isPlainObject(item) && !item.retracted);
    const kinds = [...new Set(activeEvidence.map(item => item.kind).filter(kind => EVIDENCE_KINDS.includes(kind)))];
    const hasEstablishedEvidence = kinds.some(kind => ESTABLISHED_EVIDENCE_KINDS.includes(kind));
    const hasUnconfirmedEvidence = kinds.some(kind => UNCONFIRMED_EVIDENCE_KINDS.includes(kind));
    const epistemic = isPlainObject(record?.extensions?.epistemic) ? record.extensions.epistemic : {};
    const establishedTruth = record?.lifecycle?.status === 'active'
        && hasEstablishedEvidence
        && epistemic.establishedTruth !== false;
    const confidences = activeEvidence.map(item => (Number.isFinite(item.confidence) ? item.confidence : 0));
    const confidence = confidences.length ? Math.max(...confidences) : (Number.isFinite(record?.confidence) ? record.confidence : 0);
    return {
        kinds,
        hasEstablishedEvidence,
        hasUnconfirmedEvidence,
        establishedTruth,
        confidence,
        activeEvidenceCount: activeEvidence.length,
        retractedEvidenceCount: evidence.length - activeEvidence.length,
    };
}

export function isEstablishedTruth(record) {
    return getEvidenceProfile(record).establishedTruth;
}

export function isUnconfirmedEvidence(record) {
    const profile = getEvidenceProfile(record);
    return profile.hasUnconfirmedEvidence && !profile.hasEstablishedEvidence;
}

export function evidenceKey(evidence) {
    return `${evidence?.messageId ?? ''}|${evidence?.metadata?.messageRevision ?? ''}|${evidence?.kind ?? ''}|${evidence?.excerpt ?? ''}`;
}

export function mergeEvidence(existingEvidence, newEvidence) {
    const list = Array.isArray(existingEvidence) ? existingEvidence.filter(isPlainObject).map(deepClone) : [];
    const key = evidenceKey(newEvidence);
    if (list.some(item => !item.retracted && evidenceKey(item) === key)) return list;
    list.push(deepClone(newEvidence));
    return list;
}

export function computeEpistemic(evidenceList, fallbackKind = null) {
    const active = (Array.isArray(evidenceList) ? evidenceList : []).filter(item => isPlainObject(item) && !item.retracted);
    const kinds = [...new Set(active.map(item => item.kind).filter(kind => EVIDENCE_KINDS.includes(kind)))];
    const hasEstablished = kinds.some(kind => ESTABLISHED_EVIDENCE_KINDS.includes(kind));
    const establishedTruth = hasEstablished && active.some(item => ESTABLISHED_EVIDENCE_KINDS.includes(item.kind) && (Number.isFinite(item.confidence) ? item.confidence : 0) >= 0.6);
    const confidences = active.map(item => (Number.isFinite(item.confidence) ? item.confidence : 0));
    const confidence = confidences.length ? Math.max(...confidences) : 0;
    return {
        kind: fallbackKind || kinds[0] || 'direct_statement',
        establishedTruth,
        requiresConfirmation: !establishedTruth,
        evidenceKinds: kinds,
        confidence,
    };
}
