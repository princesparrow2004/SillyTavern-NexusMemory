function words(value) {
    return new Set(String(value ?? '').normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
}

function lexicalRelevance(record, query, indexedWords = null) {
    const queryWords = words(query);
    if (!queryWords.size) return 0;
    const recordWords = indexedWords || words([
        record.title,
        typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? ''),
        ...(Array.isArray(record.tags) ? record.tags : []),
    ].join(' '));
    let matches = 0;
    for (const word of queryWords) if (recordWords.has(word)) matches += 1;
    return matches / queryWords.size;
}

function knowledgeAllowed(record, characterId, includeUnknown = false) {
    const knowledge = record.knowledge;
    if (!knowledge || knowledge.visibility === 'unknown') return includeUnknown && !characterId;
    if (knowledge.visibility === 'public') return true;
    if (knowledge.visibility !== 'character-specific' || !characterId) return false;
    if (knowledge.notKnownBy?.includes(String(characterId))) return false;
    return knowledge.knownBy?.includes(String(characterId)) === true;
}

function recordText(record) {
    const content = typeof record.content === 'string'
        ? record.content
        : JSON.stringify(record.content ?? {});
    return [record.title, content].filter(Boolean).join(': ').trim();
}

function normalizedWeights(input = {}) {
    const weights = {
        relevance: Math.max(0, Number(input.relevance) || 0),
        recency: Math.max(0, Number(input.recency) || 0),
        confidence: Math.max(0, Number(input.confidence) || 0),
        importance: Math.max(0, Number(input.importance) || 0),
    };
    const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
    if (!total) return { relevance: 0.4, recency: 0.2, confidence: 0.2, importance: 0.2 };
    for (const key of Object.keys(weights)) weights[key] /= total;
    return weights;
}

function scoreRecord(record, query, settings, now, indexedWords = null) {
    const relevance = lexicalRelevance(record, query, indexedWords);
    const ageDays = Math.max(0, (now - Number(record.updatedAt || record.createdAt || now)) / 86400000);
    const recency = 1 / (1 + ageDays / 30);
    const confidence = Math.max(0, Math.min(1, Number(record.confidence) || 0));
    const importance = Math.max(0, Math.min(1, Number(record.metadata?.importance) || 0));
    const weights = normalizedWeights(settings.ranking);
    const score = relevance * weights.relevance
        + recency * weights.recency
        + confidence * weights.confidence
        + importance * weights.importance;
    return { score, relevance, recency, confidence, importance };
}

export class MemoryRetriever {
    constructor({ tokenCounter = null, now = () => Date.now() } = {}) {
        this.tokenCounter = tokenCounter;
        this.now = now;
        this.indexes = new Map();
    }

    _indexSignature(document, scopeId) {
        const records = (Array.isArray(document?.records) ? document.records : [])
            .filter(record => record?.scope?.id === scopeId);
        // Document/record revisions are bumped by the persistence layer. Avoid
        // serializing full memory text on every retrieval turn just to validate cache freshness.
        return JSON.stringify([
            document?.revision ?? null,
            records.length,
            records.map(record => [record.id, record.revision, record.updatedAt, record.lifecycle]),
        ]);
    }

    buildIndex(document, scopeId) {
        const scope = String(scopeId ?? '').trim();
        if (!scope || String(document?.scope?.id ?? '') !== scope) {
            throw new TypeError('Search indexing requires a matching story-scoped memory document');
        }
        const records = (Array.isArray(document.records) ? document.records : []).filter(record => record?.scope?.id === scope);
        const recordWords = new Map();
        const inverted = new Map();
        for (const record of records) {
            const tokens = words([record.title, typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? ''), ...(record.tags || [])].join(' '));
            recordWords.set(String(record.id), tokens);
            for (const token of tokens) {
                if (!inverted.has(token)) inverted.set(token, new Set());
                inverted.get(token).add(String(record.id));
            }
        }
        const index = {
            signature: this._indexSignature(document, scope),
            recordWords,
            inverted,
            recordsIndexed: records.length,
            termsIndexed: inverted.size,
            builtAt: this.now(),
        };
        this.indexes.set(scope, index);
        return { scopeId: scope, recordsIndexed: index.recordsIndexed, termsIndexed: index.termsIndexed, builtAt: index.builtAt };
    }

    _getIndex(document, scopeId) {
        const scope = String(scopeId);
        const existing = this.indexes.get(scope);
        const signature = this._indexSignature(document, scope);
        return existing?.signature === signature ? existing : (this.buildIndex(document, scope), this.indexes.get(scope));
    }

    getIndexStatus(scopeId) {
        const index = this.indexes.get(String(scopeId));
        return index ? { scopeId: String(scopeId), recordsIndexed: index.recordsIndexed, termsIndexed: index.termsIndexed, builtAt: index.builtAt } : null;
    }

    invalidateIndex(scopeId = null) {
        if (scopeId === null || scopeId === undefined) this.indexes.clear();
        else this.indexes.delete(String(scopeId));
    }

    async _countTokens(text) {
        if (this.tokenCounter) {
            try {
                const count = await this.tokenCounter(text);
                if (count !== null && count !== undefined && Number.isFinite(Number(count)) && Number(count) >= 0) return Math.ceil(Number(count));
            } catch { /* use deterministic conservative fallback */ }
        }
        return Math.max(1, Math.ceil(String(text).length / 4));
    }

    async retrieve({
        documents = [],
        scopeId,
        characterId = null,
        query = '',
        sceneContext = null,
        settings = {},
    } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('Retrieval requires an explicit active chat scope');
        const maxTokens = Math.max(64, Math.trunc(Number(settings.maxTokens) || 1800));
        const rawStatic = Number(settings.staticTokens);
        const staticBudget = Math.min(maxTokens, Math.max(0, Math.trunc(Number.isFinite(rawStatic) ? rawStatic : 600)));
        const rawDynamic = Number(settings.dynamicTokens);
        const dynamicBudget = Math.min(maxTokens - staticBudget, Math.max(0,
            Math.trunc(Number.isFinite(rawDynamic) ? rawDynamic : (maxTokens - staticBudget))));
        const maxRecords = Math.max(1, Math.trunc(Number(settings.maxRecords) || 50));
        const minConfidence = Math.max(0, Math.min(1, Number(settings.minConfidence) || 0));
        const includeUncertain = settings.includeUncertain !== false;
        const includeGlobal = settings.includeGlobalMemory === true;
        const now = this.now();
        const candidates = [];

        for (const document of Array.isArray(documents) ? documents : []) {
            const documentScope = document?.scope;
            const isGlobal = documentScope?.kind === 'global' && documentScope?.shared === true;
            if (isGlobal ? !includeGlobal : documentScope?.id !== scope) continue;
            const indexScopeId = String(documentScope?.id ?? scope);
            const searchIndex = this._getIndex(document, indexScopeId);
            for (const record of Array.isArray(document.records) ? document.records : []) {
                if (record.lifecycle !== 'active') continue;
                if (!knowledgeAllowed(record, characterId, settings.includeUnknownKnowledge === true)) continue;
                const confidence = Number(record.confidence);
                if (!includeUncertain && confidence < Math.max(0.5, minConfidence)) continue;
                if (confidence < minConfidence) continue;
                if (Array.isArray(record.scene?.activeCharacterIds)) {
                    if (!(sceneContext?.activeCharacterIds instanceof Set)) continue;
                    const active = sceneContext.activeCharacterIds;
                    if (!record.scene.activeCharacterIds.some(id => active.has(String(id)))) continue;
                }
                const score = scoreRecord(record, query, settings, now, searchIndex.recordWords.get(String(record.id)) || null);
                candidates.push({ record, score, isStatic: record.protection?.pinned === true || record.protection?.manual === true });
            }
        }

        candidates.sort((a, b) => Number(b.isStatic) - Number(a.isStatic) || b.score.score - a.score.score);
        const selected = [];
        let staticUsed = 0;
        let dynamicUsed = 0;
        let totalUsed = 0;
        let omitted = 0;
        for (const candidate of candidates) {
            if (selected.length >= maxRecords) { omitted += 1; continue; }
            const text = recordText(candidate.record);
            const tokens = await this._countTokens(text);
            const budget = candidate.isStatic ? staticBudget : dynamicBudget;
            const used = candidate.isStatic ? staticUsed : dynamicUsed;
            if (tokens > budget - used || tokens > maxTokens - totalUsed) {
                omitted += 1;
                continue;
            }
            selected.push({
                record: candidate.record,
                tokens,
                score: candidate.score.score,
                reason: settings.explainSelections ? {
                    relevance: candidate.score.relevance,
                    recency: candidate.score.recency,
                    confidence: candidate.score.confidence,
                    importance: candidate.score.importance,
                    pinned: candidate.isStatic,
                } : undefined,
            });
            if (candidate.isStatic) staticUsed += tokens;
            else dynamicUsed += tokens;
            totalUsed += tokens;
        }
        return {
            scopeId: scope,
            characterId: characterId ? String(characterId) : null,
            records: selected,
            contextText: selected.map(item => recordText(item.record)).join('\n'),
            tokens: totalUsed,
            staticTokens: staticUsed,
            dynamicTokens: dynamicUsed,
            omitted,
        };
    }
}
