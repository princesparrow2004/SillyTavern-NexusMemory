import { extractClaimsFromMessage } from '../ingestion/extraction.js';
import { normalizeFact } from './knowledge-index.js';
import { buildWkwExtractionPrompt } from './prompt.js';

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

export function defaultWkwExtractor({ batch = [], chatId = null } = {}) {
    const itemsByFact = new Map();
    for (const descriptor of batch) {
        const message = descriptor.message;
        const speaker = descriptor.speaker || { name: 'Unknown', isUser: false, isSystem: false };
        const candidates = extractClaimsFromMessage(message, {
            messageId: descriptor.id,
            messageIndex: descriptor.index,
            chatId,
            speaker,
            timestamp: descriptor.timestamp,
            messageRevision: descriptor.revision,
            contentHash: descriptor.contentHash,
            swipeId: descriptor.swipeId,
            isUser: descriptor.isUser,
            isSystem: descriptor.isSystem,
        });
        for (const candidate of candidates) {
            let fact = '';
            let knownBy = [];
            let unknownTo = [];
            let suspectedBy = [];
            let knowledgeCategory = candidate.recordType;
            let acquisitionMethod = 'message_extraction';
            if (candidate.recordType === 'knowledge_claim') {
                fact = candidate.data.claim;
                const holder = candidate.data.holderName;
                if (candidate.data.knowledgeState === 'unknown') unknownTo = [holder];
                else if (candidate.data.knowledgeState === 'suspected') suspectedBy = [holder];
                else knownBy = [holder];
                knowledgeCategory = 'knowledge_claim';
                acquisitionMethod = 'statement';
            } else {
                fact = candidate.data.statement
                    || candidate.data.title
                    || candidate.data.description
                    || candidate.data.name
                    || candidate.data.claim
                    || candidate.data.value
                    || '';
                const speakerName = String(speaker.name || '').trim();
                if (speakerName && !['Narrator', 'System', 'Unknown'].includes(speakerName)) knownBy = [speakerName];
            }
            const cleanFact = String(fact ?? '').trim();
            if (!cleanFact) continue;
            const normalized = normalizeFact(cleanFact);
            if (!normalized) continue;
            const existing = itemsByFact.get(normalized);
            if (existing) {
                existing.knownBy = uniqueStrings([...existing.knownBy, ...knownBy]);
                existing.unknownTo = uniqueStrings([...existing.unknownTo, ...unknownTo]);
                existing.suspectedBy = uniqueStrings([...existing.suspectedBy, ...suspectedBy]);
                existing.sourceEvidence.push(candidate.evidence);
                existing.confidence = Math.max(existing.confidence, candidate.confidence);
                if (candidate.establishedTruth) existing.establishedTruth = true;
                continue;
            }
            itemsByFact.set(normalized, {
                fact: cleanFact,
                knownBy: uniqueStrings(knownBy),
                unknownTo: uniqueStrings(unknownTo),
                suspectedBy: uniqueStrings(suspectedBy),
                falseBeliefs: [],
                hidingFrom: [],
                knowledgeCategory,
                acquisitionMethod,
                confidence: candidate.confidence,
                evidenceKind: candidate.evidenceKind,
                establishedTruth: candidate.establishedTruth,
                sourceEvidence: [candidate.evidence],
            });
        }
    }
    return [...itemsByFact.values()];
}


export function createAiWkwExtractor(aiBackend, { logger = null } = {}) {
    return async function aiWkwExtractor(args = {}) {
        const fallback = () => defaultWkwExtractor(args);
        if (!aiBackend || typeof aiBackend.generateJson !== 'function') return fallback();
        if (typeof aiBackend.isFeatureEnabled === 'function' && !aiBackend.isFeatureEnabled('wkw')) return fallback();
        if (typeof aiBackend.isAvailable === 'function' && !aiBackend.isAvailable()) return fallback();
        try {
            const prompt = buildWkwExtractionPrompt(args);
            const parsed = await aiBackend.generateJson({
                messages: [
                    { role: 'system', content: 'You are a precise JSON knowledge extractor. Output strict JSON only.' },
                    { role: 'user', content: prompt },
                ],
                maxTokens: args.settings?.maxOutputTokens,
                signal: args.signal,
            });
            if (Array.isArray(parsed)) return parsed;
            if (Array.isArray(parsed?.items)) return parsed.items;
            return [];
        } catch (error) {
            if (args.signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') throw error;
            logger?.warn?.('AI WKW extraction failed; falling back to deterministic extraction', { error });
            if (aiBackend.config?.get?.('ai.fallbackToRules') === false) throw error;
            return fallback();
        }
    };
}
