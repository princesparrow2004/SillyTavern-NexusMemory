import { deepClone, isPlainObject } from '../core/validation.js';
import {
    EVIDENCE_CONFIDENCE,
    EVIDENCE_KINDS,
    ESTABLISHED_EVIDENCE_KINDS,
} from '../ingestion/constants.js';
import {
    buildEvidence,
    classifyEvidenceKind,
    extractGenuineTimestamp,
    getMessageText,
    getSpeakerAttribution,
    hashContent,
} from '../ingestion/evidence.js';

const RECORD_TYPES = new Set(['fact', 'event', 'relationship', 'knowledge_claim', 'state', 'rule']);

function normalizeKey(text) {
    return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function uniqueStrings(values) {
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

function toStringArray(value) {
    if (Array.isArray(value)) return uniqueStrings(value);
    if (typeof value === 'string') return uniqueStrings(value.split(/[,;\n]/));
    return [];
}

function clampConfidence(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(1, Math.max(0, number));
}

export function buildIngestionPrompt({ message, context = {} } = {}) {
    const text = getMessageText(message);
    const speaker = context.speaker || getSpeakerAttribution(message);
    const characters = Array.isArray(context.characters) ? context.characters.filter(Boolean) : [];
    return [
        'You extract structured canonical memory claims from a single story message.',
        'Return strict JSON only: {"claims":[...]}.',
        'Each claim must use one of these recordType values: fact, event, relationship, knowledge_claim, state, rule.',
        'Claim shapes:',
        '- fact: {"recordType":"fact","data":{"statement":"...","subjectName":"...","predicate":"...","value":"...","qualifiers":{}},"evidenceKind":"direct_statement","confidence":0.8}',
        '- event: {"recordType":"event","data":{"title":"...","description":"...","participantNames":["..."],"locationName":"...","occurredAt":null,"outcome":""},"evidenceKind":"observed_event","confidence":0.85}',
        '- relationship: {"recordType":"relationship","data":{"fromName":"...","toName":"...","relationshipType":"...","description":"..."},"evidenceKind":"direct_statement","confidence":0.8}',
        '- knowledge_claim: {"recordType":"knowledge_claim","data":{"claim":"...","holderName":"...","subjectName":"...","knowledgeState":"known|unknown|suspected|believed|disbelieved","truthStatus":"true|false|unknown|disputed"},"evidenceKind":"direct_statement","confidence":0.8}',
        '- state: {"recordType":"state","data":{"subjectName":"...","stateType":"location|mood|status|...","value":"...","description":"..."},"evidenceKind":"direct_statement","confidence":0.8}',
        '- rule: {"recordType":"rule","data":{"name":"...","description":"...","ruleType":"world_rule","conditions":[],"effects":[],"enforcement":"soft"},"evidenceKind":"direct_statement","confidence":0.8}',
        'evidenceKind must be one of: direct_statement, observed_event, inference, speculation, rumour, user_confirmed_canon.',
        'Do not invent facts. Only extract claims supported by the message. Return {"claims":[]} when nothing is extractable.',
        `Speaker: ${speaker.name}${speaker.isUser ? ' (user)' : ''}`,
        `Message ID: ${context.messageId ?? ''}`,
        `Chat ID: ${context.chatId ?? ''}`,
        characters.length ? `Known characters: ${characters.join(', ')}` : '',
        'Message:',
        text,
    ].filter(Boolean).join('\n');
}

function normalizeClaimData(recordType, rawData) {
    const data = isPlainObject(rawData) ? rawData : {};
    if (recordType === 'fact') {
        const statement = String(data.statement ?? data.text ?? data.value ?? '').trim();
        if (!statement) return null;
        return {
            statement,
            subjectName: String(data.subjectName ?? data.subject ?? '').trim(),
            predicate: String(data.predicate ?? '').trim(),
            value: data.value ?? '',
            qualifiers: isPlainObject(data.qualifiers) ? deepClone(data.qualifiers) : {},
        };
    }
    if (recordType === 'event') {
        const title = String(data.title ?? data.description ?? data.statement ?? '').trim();
        if (!title) return null;
        return {
            title,
            description: String(data.description ?? title).trim(),
            participantNames: toStringArray(data.participantNames ?? data.participants),
            locationName: String(data.locationName ?? data.location ?? '').trim(),
            occurredAt: data.occurredAt ?? null,
            outcome: String(data.outcome ?? '').trim(),
        };
    }
    if (recordType === 'relationship') {
        const fromName = String(data.fromName ?? data.from ?? '').trim();
        const toName = String(data.toName ?? data.to ?? '').trim();
        const relationshipType = String(data.relationshipType ?? data.type ?? '').trim();
        if (!fromName || !toName || !relationshipType) return null;
        return {
            fromName,
            toName,
            relationshipType,
            description: String(data.description ?? '').trim(),
        };
    }
    if (recordType === 'knowledge_claim') {
        const claim = String(data.claim ?? data.fact ?? data.statement ?? '').trim();
        if (!claim) return null;
        return {
            claim,
            holderName: String(data.holderName ?? data.holder ?? '').trim(),
            subjectName: String(data.subjectName ?? data.subject ?? '').trim(),
            knowledgeState: String(data.knowledgeState ?? 'known').trim() || 'known',
            truthStatus: String(data.truthStatus ?? 'unknown').trim() || 'unknown',
        };
    }
    if (recordType === 'state') {
        const subjectName = String(data.subjectName ?? data.subject ?? data.character ?? '').trim();
        const value = data.value ?? data.description ?? '';
        if (!subjectName || value === '' || value === null || value === undefined) return null;
        return {
            subjectName,
            stateType: String(data.stateType ?? 'status').trim() || 'status',
            value,
            description: String(data.description ?? '').trim(),
        };
    }
    if (recordType === 'rule') {
        const name = String(data.name ?? data.title ?? data.description ?? '').trim();
        if (!name) return null;
        return {
            name,
            description: String(data.description ?? name).trim(),
            ruleType: String(data.ruleType ?? 'world_rule').trim() || 'world_rule',
            conditions: toStringArray(data.conditions),
            effects: toStringArray(data.effects),
            enforcement: String(data.enforcement ?? 'soft').trim() || 'soft',
        };
    }
    return null;
}

function claimKeyFor(recordType, data) {
    if (recordType === 'fact') return `fact:${normalizeKey(data.statement)}`;
    if (recordType === 'event') return `event:${normalizeKey(data.title)}`;
    if (recordType === 'relationship') return `relationship:${normalizeKey(data.fromName)}:${normalizeKey(data.toName)}:${normalizeKey(data.relationshipType)}`;
    if (recordType === 'knowledge_claim') return `knowledge:${normalizeKey(data.holderName)}:${normalizeKey(data.claim)}`;
    if (recordType === 'state') return `state:${normalizeKey(data.stateType)}:${normalizeKey(data.subjectName)}:${normalizeKey(data.value)}`;
    if (recordType === 'rule') return `rule:${normalizeKey(data.name)}`;
    return `${recordType}:${normalizeKey(JSON.stringify(data))}`;
}

export function normalizeAiIngestionClaims(claims, context = {}) {
    const message = context.message || {};
    const text = getMessageText(message);
    const speaker = context.speaker || getSpeakerAttribution(message);
    const messageId = context.messageId ?? message?.id ?? message?.messageId ?? null;
    const messageIndex = Number.isInteger(context.messageIndex) ? context.messageIndex : null;
    const chatId = context.chatId ?? null;
    const timestamp = context.timestamp !== undefined ? context.timestamp : extractGenuineTimestamp(message);
    const messageRevision = Number.isInteger(context.messageRevision) ? context.messageRevision : 1;
    const contentHash = context.contentHash || hashContent(text);
    const swipeId = context.swipeId ?? message?.swipe_id ?? message?.swipeId ?? null;
    const isUser = Boolean(context.isUser ?? message?.is_user ?? message?.isUser);
    const isSystem = Boolean(context.isSystem ?? message?.is_system ?? message?.isSystem);
    const options = context.options || {};
    const messageKind = classifyEvidenceKind(text, message, { ...options, messageId });
    const out = [];
    for (const raw of Array.isArray(claims) ? claims : []) {
        if (!isPlainObject(raw)) continue;
        const recordType = String(raw.recordType ?? raw.type ?? '').trim();
        if (!RECORD_TYPES.has(recordType)) continue;
        const data = normalizeClaimData(recordType, raw.data ?? raw);
        if (!data) continue;
        let evidenceKind = EVIDENCE_KINDS.includes(raw.evidenceKind) ? raw.evidenceKind : classifyEvidenceKind(text, message, { ...options, messageId });
        if (messageKind === 'user_confirmed_canon') evidenceKind = 'user_confirmed_canon';
        const confidence = clampConfidence(raw.confidence, EVIDENCE_CONFIDENCE[evidenceKind]);
        const establishedTruth = ESTABLISHED_EVIDENCE_KINDS.includes(evidenceKind) && confidence >= 0.6;
        const evidence = buildEvidence({
            kind: evidenceKind,
            messageId,
            messageIndex,
            chatId,
            speaker: speaker.name,
            speakerId: speaker.entityId || null,
            timestamp,
            excerpt: String(raw.excerpt ?? text).slice(0, 500),
            confidence,
            messageRevision,
            contentHash,
            swipeId,
            isUser,
            isSystem,
        });
        out.push({
            recordType,
            data,
            claimKey: String(raw.claimKey ?? '').trim() || claimKeyFor(recordType, data),
            evidence,
            evidenceKind,
            confidence,
            establishedTruth,
        });
    }
    return out;
}

export async function extractClaimsWithAi(aiBackend, { message, context = {}, logger = null } = {}) {
    if (!aiBackend || typeof aiBackend.generateJson !== 'function') return null;
    if (typeof aiBackend.isFeatureEnabled === 'function' && !aiBackend.isFeatureEnabled('ingestion')) return null;
    if (typeof aiBackend.isAvailable === 'function' && !aiBackend.isAvailable()) return null;
    try {
        const prompt = buildIngestionPrompt({ message, context });
        const parsed = await aiBackend.generateJson({
            messages: [
                { role: 'system', content: 'You are a precise structured JSON memory extractor. Output strict JSON only.' },
                { role: 'user', content: prompt },
            ],
            maxTokens: context.maxTokens,
            signal: context.signal,
        });
        const claims = Array.isArray(parsed)
            ? parsed
            : (Array.isArray(parsed?.claims) ? parsed.claims : (Array.isArray(parsed?.items) ? parsed.items : []));
        return normalizeAiIngestionClaims(claims, context);
    } catch (error) {
        if (context.signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') throw error;
        logger?.warn?.('AI ingestion extraction failed; falling back to deterministic extraction', { error });
        return aiBackend.config?.get?.('ai.fallbackToRules') === false ? [] : null;
    }
}

export function buildRecapPrompt({ events = [], relationships = [], developments = [], recentMessages = [], storyId = '', sequence = 1 } = {}) {
    const lines = [
        ...events.map(entry => entry.text || entry.title || '').filter(Boolean),
        ...relationships.map(entry => entry.title || entry.text || '').filter(Boolean),
        ...developments.map(entry => entry.text || entry.title || '').filter(Boolean),
    ].slice(0, 40);
    const transcript = recentMessages
        .slice(-12)
        .map(message => `${message.name || (message.is_user ? 'User' : 'Character')}: ${message.mes || message.message || ''}`)
        .filter(line => line.trim())
        .join('\n');
    return [
        'You write concise rolling recaps for a long-form story continuity engine.',
        'Return strict JSON only: {"title":"...","summary":"...","tags":["..."]}.',
        'Preserve chronology, promises, consequences, and unresolved threads. Do not invent events.',
        `Story: ${storyId}`,
        `Recap sequence: ${sequence}`,
        lines.length ? `Canonical recap material:\n${lines.join('\n')}` : 'Canonical recap material: (none)',
        transcript ? `Recent messages:\n${transcript}` : '',
    ].filter(Boolean).join('\n\n');
}

export function normalizeAiRecap(parsed, fallback = {}) {
    const data = isPlainObject(parsed?.recap) ? parsed.recap : (isPlainObject(parsed) ? parsed : {});
    const summary = String(data.summary ?? data.content ?? data.text ?? '').trim();
    const title = String(data.title ?? '').trim();
    if (!summary && !title) return null;
    return {
        title: title || fallback.title || `Recap ${fallback.sequence ?? 1}`,
        summary: summary || title,
        tags: toStringArray(data.tags),
    };
}

export function buildReconciliationPrompt({ record, params = {} } = {}) {
    const recordSummary = {
        id: record?.id,
        type: record?.type,
        lifecycle: record?.lifecycle,
        protection: record?.protection,
        confidence: record?.confidence,
        sourceEvidence: Array.isArray(record?.sourceEvidence) ? record.sourceEvidence.slice(-5) : [],
        data: deepClone(record || {}),
    };
    return [
        'You reconcile a proposed memory update against an existing canonical record.',
        'Return strict JSON only: {"operation":"update|correction|retcon|disprove|supersede","proposed":{...},"confidence":0.0,"reason":"...","evidenceKind":"direct_statement|observed_event|inference|speculation|rumour|user_confirmed_canon"}.',
        'Only propose fields that are supported by the supplied evidence. Never change story scope.',
        'If the proposal is unsupported or conflicts with protected canon, return the same operation with an empty proposed object and explain why.',
        `Requested operation: ${params.operation || 'update'}`,
        `Requested reason: ${params.reason || ''}`,
        `Requested proposed fields: ${JSON.stringify(params.proposed || {})}`,
        `Evidence: ${JSON.stringify(Array.isArray(params.evidence) ? params.evidence : [])}`,
        `Existing record: ${JSON.stringify(recordSummary)}`,
    ].join('\n');
}

export function normalizeAiReconciliation(parsed, params = {}) {
    const data = isPlainObject(parsed?.reconciliation) ? parsed.reconciliation : (isPlainObject(parsed) ? parsed : {});
    const operation = ['update', 'correction', 'retcon', 'disprove', 'supersede'].includes(data.operation)
        ? data.operation
        : (params.operation || 'update');
    const proposed = isPlainObject(data.proposed) ? deepClone(data.proposed) : {};
    const confidence = Number.isFinite(Number(data.confidence)) ? Math.min(1, Math.max(0, Number(data.confidence))) : params.confidence;
    const reason = String(data.reason ?? params.reason ?? '').trim();
    const evidenceKind = EVIDENCE_KINDS.includes(data.evidenceKind) ? data.evidenceKind : null;
    return { operation, proposed, confidence, reason, evidenceKind };
}

export async function aiReconcileParams(aiBackend, { record, params = {}, logger = null, signal = null } = {}) {
    if (!aiBackend || typeof aiBackend.generateJson !== 'function') return params;
    if (typeof aiBackend.isFeatureEnabled === 'function' && !aiBackend.isFeatureEnabled('reconciliation')) return params;
    if (typeof aiBackend.isAvailable === 'function' && !aiBackend.isAvailable()) return params;
    if (!record) return params;
    try {
        const prompt = buildReconciliationPrompt({ record, params });
        const parsed = await aiBackend.generateJson({
            messages: [
                { role: 'system', content: 'You are a precise canonical memory reconciliation engine. Output strict JSON only.' },
                { role: 'user', content: prompt },
            ],
            signal,
        });
        const normalized = normalizeAiReconciliation(parsed, params);
        const evidence = Array.isArray(params.evidence) && params.evidence.length
            ? params.evidence
            : (normalized.evidenceKind ? [buildEvidence({
                kind: normalized.evidenceKind,
                messageId: `ai:reconcile:${record.id}`,
                chatId: record.scope?.id ?? null,
                speaker: 'AI reconciliation',
                excerpt: normalized.reason || 'AI reconciliation proposal',
                confidence: normalized.confidence ?? EVIDENCE_CONFIDENCE[normalized.evidenceKind],
            })] : []);
        return {
            ...params,
            operation: normalized.operation,
            proposed: { ...(isPlainObject(params.proposed) ? params.proposed : {}), ...normalized.proposed },
            confidence: normalized.confidence ?? params.confidence,
            reason: normalized.reason || params.reason,
            evidence,
        };
    } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') throw error;
        logger?.warn?.('AI reconciliation failed; using deterministic reconciliation', { error });
        return params;
    }
}
