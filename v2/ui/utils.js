import { deepClone, getByPath, isPlainObject, setByPath } from '../core/validation.js';

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatValue(value, { maxLength = 0 } = {}) {
    if (value === undefined) return '';
    if (value === null) return 'null';
    if (typeof value === 'string') return maxLength > 0 && value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
        const text = JSON.stringify(value, null, 2);
        return maxLength > 0 && text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
    } catch {
        return String(value);
    }
}

export function formatDate(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) {
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toISOString() : String(value);
    }
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
        return value;
    }
    return formatValue(value);
}

export function truncate(text, maxLength = 240) {
    const value = String(text ?? '');
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength)}…`;
}

function compactMemoryTitle(value) {
    const source = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!source) return '';
    const sentence = source.split(/(?<=[.!?])\s+/)[0] || source;
    const stop = new Set(['the', 'a', 'an', 'has', 'have', 'had', 'is', 'are', 'was', 'were', 'been', 'being', 'to', 'of', 'in', 'on', 'at', 'and', 'that', 'which', 'who', 'with', 'by', 'for', 'from', 'their', 'them', 'they', 'it', 'its', 'as', 'after', 'before']);
    const words = sentence.replace(/[^\p{L}\p{N}'’-]+/gu, ' ').split(/\s+/).filter(word => word && !stop.has(word.toLocaleLowerCase()));
    const compact = words.slice(0, 7).map(word => word.charAt(0).toLocaleUpperCase() + word.slice(1)).join(' ').replace(/[.!?;:,]+$/g, '');
    const result = compact || sentence;
    return result.length > 64 ? result.slice(0, 61).trimEnd() + '…' : result;
}

export function recordTitle(record) {
    if (!isPlainObject(record)) return '';
    if (typeof record.shortTitle === 'string' && record.shortTitle.trim()) return record.shortTitle.trim();
    if (typeof record.name === 'string' && record.name.trim()) return record.name.trim();
    const raw = String(record.title || record.statement || record.claim || record.fact || record.summary || record.description || record.text || record.extensions?.wkw?.fact || record.id || '').trim();
    if (!raw) return '';
    const comparison = String(record.statement || record.claim || record.fact || record.summary || record.description || record.text || record.extensions?.wkw?.fact || '').trim();
    if (raw.length <= 64 && raw.toLocaleLowerCase() !== comparison.toLocaleLowerCase()) return raw;
    return compactMemoryTitle(raw);
}

export function recordText(record) {
    if (!isPlainObject(record)) return '';
    return String(
        record.description
        || record.summary
        || record.statement
        || record.claim
        || record.extensions?.wkw?.fact
        || record.title
        || record.name
        || '',
    );
}

export function recordSearchText(record) {
    if (!isPlainObject(record)) return '';
    const parts = [
        record.id,
        record.type,
        record.title,
        record.name,
        record.statement,
        record.claim,
        record.summary,
        record.description,
        record.recordId,
        record.text,
        record.fact,
        record.subjectName,
        record.fromName,
        record.toName,
        record.characterName,
        record.relationshipType,
        record.stateType,
        record.extensions?.wkw?.fact,
        record.extensions?.wkw?.knownBy?.join?.(' '),
        record.extensions?.wkw?.unknownTo?.join?.(' '),
        record.subjectId,
        record.holderId,
        record.fromId,
        record.toId,
        record.locationId,
        Array.isArray(record.participants) ? record.participants.join(' ') : '',
        Array.isArray(record.aliases) ? record.aliases.join(' ') : '',
        Array.isArray(record.tags) ? record.tags.join(' ') : '',
        Array.isArray(record.knownBy) ? record.knownBy.join(' ') : '',
        Array.isArray(record.unknownTo) ? record.unknownTo.join(' ') : '',
        Array.isArray(record.suspectedBy) ? record.suspectedBy.join(' ') : '',
    ];
    return parts.filter(Boolean).join(' ').toLowerCase();
}

export function matchesSearch(record, search) {
    const needle = String(search ?? '').trim().toLowerCase();
    if (!needle) return true;
    return recordSearchText(record).includes(needle);
}

export function parseListInput(value) {
    if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
    return String(value ?? '')
        .split(/[,;\n]/)
        .map(item => item.trim())
        .filter(Boolean);
}

export function parseJsonInput(value, { fallback = undefined, label = 'JSON' } = {}) {
    const text = String(value ?? '').trim();
    if (!text) return fallback;
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`${label} is not valid JSON: ${error?.message || error}`);
    }
}

export function parseAnyInput(value) {
    const text = String(value ?? '').trim();
    if (!text) return '';
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

export function parseNumberInput(value, { fallback = undefined } = {}) {
    const text = String(value ?? '').trim();
    if (!text) return fallback;
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error(`Expected a number but received "${text}"`);
    return number;
}

export function getPathValue(source, path) {
    return getByPath(source, path);
}

export function setPathValue(target, path, value) {
    setByPath(target, path, value);
    return target;
}

export function cloneValue(value) {
    return deepClone(value);
}

export function safeJson(value) {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}
