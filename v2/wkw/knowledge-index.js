import { isPlainObject } from '../core/validation.js';

const STOPWORDS = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'of', 'to',
    'in', 'on', 'at', 'for', 'and', 'or', 'but', 'with', 'as', 'by', 'from', 'that',
    'this', 'it', 'its', 'he', 'she', 'they', 'them', 'their', 'his', 'her', 'you',
    'i', 'we', 'our', 'your', 'my', 'me', 'not', 'no', 'yes', 'do', 'does', 'did',
    'can', 'could', 'should', 'would', 'will', 'may', 'might', 'must', 'have', 'has',
    'had', 'about', 'into', 'over', 'under', 'after', 'before', 'between', 'than',
]);

export function normalizeFact(text) {
    return String(text ?? '')
        .toLowerCase()
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function tokenizeFact(text) {
    const normalized = normalizeFact(text);
    if (!normalized) return [];
    return normalized.split(' ').filter(token => token.length >= 2 && !STOPWORDS.has(token));
}

export function estimateTokens(text) {
    const value = String(text ?? '');
    if (!value) return 0;
    return Math.ceil(value.length / 4);
}

export function getWkwFact(record) {
    if (!isPlainObject(record)) return '';
    return String(record.extensions?.wkw?.fact ?? record.claim ?? '').trim();
}

export function buildKnowledgeIndex(doc) {
    const index = {
        recordsById: new Map(),
        recordIndexById: new Map(),
        byNormalizedFact: new Map(),
        tokenIndex: new Map(),
        tokensById: new Map(),
    };
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return index;
    doc.records.forEach((record, recordIndex) => {
        if (!isPlainObject(record) || record.type !== 'knowledge_claim') return;
        indexRecord(index, record, recordIndex);
    });
    return index;
}

export function indexRecord(index, record, recordIndex) {
    if (!isPlainObject(record) || record.type !== 'knowledge_claim') return;
    const fact = getWkwFact(record);
    const normalized = normalizeFact(fact);
    const tokens = tokenizeFact(fact);
    index.recordsById.set(record.id, record);
    index.recordIndexById.set(record.id, recordIndex);
    if (normalized) index.byNormalizedFact.set(normalized, record.id);
    index.tokensById.set(record.id, tokens);
    for (const token of tokens) {
        let postings = index.tokenIndex.get(token);
        if (!postings) {
            postings = new Set();
            index.tokenIndex.set(token, postings);
        }
        postings.add(record.id);
    }
}

export function updateIndexedRecord(index, record, recordIndex) {
    if (!isPlainObject(record) || record.type !== 'knowledge_claim') return;
    const previous = index.recordsById.get(record.id);
    if (previous) {
        const previousFact = normalizeFact(getWkwFact(previous));
        if (previousFact && index.byNormalizedFact.get(previousFact) === record.id) index.byNormalizedFact.delete(previousFact);
        const previousTokens = index.tokensById.get(record.id) || [];
        for (const token of previousTokens) {
            const postings = index.tokenIndex.get(token);
            if (!postings) continue;
            postings.delete(record.id);
            if (!postings.size) index.tokenIndex.delete(token);
        }
    }
    indexRecord(index, record, recordIndex);
}

export function formatKnowledgeRecord(record) {
    const wkw = isPlainObject(record?.extensions?.wkw) ? record.extensions.wkw : {};
    const knownBy = Array.isArray(wkw.knownBy) && wkw.knownBy.length ? wkw.knownBy.join(', ') : 'none';
    const unknownTo = Array.isArray(wkw.unknownTo) && wkw.unknownTo.length ? wkw.unknownTo.join(', ') : 'none';
    return `- [${record.id}] ${getWkwFact(record)} (knownBy: ${knownBy}; unknownTo: ${unknownTo})`;
}

export function findRelevantKnowledge(index, { facts = [], contextText = '', limit = 20, tokenBudget = Infinity } = {}) {
    if (!index || !(index.recordsById instanceof Map)) return { records: [], summaries: [], tokens: 0 };
    const scores = new Map();
    const addScore = (recordId, amount) => {
        if (!recordId) return;
        scores.set(recordId, (scores.get(recordId) || 0) + amount);
    };
    for (const fact of Array.isArray(facts) ? facts : []) {
        const normalized = normalizeFact(fact);
        if (!normalized) continue;
        const exactId = index.byNormalizedFact.get(normalized);
        if (exactId) addScore(exactId, 10);
        for (const token of tokenizeFact(fact)) {
            const postings = index.tokenIndex.get(token);
            if (!postings) continue;
            for (const recordId of postings) addScore(recordId, 1);
        }
    }
    for (const token of tokenizeFact(contextText)) {
        const postings = index.tokenIndex.get(token);
        if (!postings) continue;
        for (const recordId of postings) addScore(recordId, 1);
    }
    const ranked = [...scores.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([recordId, score]) => ({ recordId, score }));
    const records = [];
    const summaries = [];
    let usedTokens = 0;
    const maxRecords = Math.max(0, Number.isInteger(limit) ? limit : 20);
    const budget = Number.isFinite(tokenBudget) ? Math.max(0, tokenBudget) : Infinity;
    for (const entry of ranked) {
        if (records.length >= maxRecords) break;
        const record = index.recordsById.get(entry.recordId);
        if (!record) continue;
        const summary = formatKnowledgeRecord(record);
        const tokens = estimateTokens(summary);
        if (usedTokens + tokens > budget) continue;
        records.push(record);
        summaries.push(summary);
        usedTokens += tokens;
    }
    return { records, summaries, tokens: usedTokens };
}
