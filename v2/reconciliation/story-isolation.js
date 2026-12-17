import { isPlainObject } from '../core/validation.js';

export function getRecordStoryScope(record) {
    const scope = isPlainObject(record?.scope) ? record.scope : {};
    const kind = typeof scope.kind === 'string' ? scope.kind.toLowerCase() : '';
    const id = scope.id !== undefined && scope.id !== null ? String(scope.id).trim() : '';
    const metadata = isPlainObject(scope.metadata) ? scope.metadata : {};
    if ((kind === 'story' || kind === 'chat') && id) {
        return {
            valid: true,
            visibility: 'story',
            storyId: id,
            owner: scope.owner || metadata.owner || id,
            shared: false,
            reason: null,
        };
    }
    if (kind === 'global' && (scope.shared === true || metadata.shared === true)) {
        return {
            valid: true,
            visibility: 'global',
            storyId: null,
            owner: 'global',
            shared: true,
            reason: null,
        };
    }
    return {
        valid: false,
        visibility: 'invalid',
        storyId: null,
        owner: null,
        shared: false,
        reason: kind === 'global' ? 'global scope requires explicit shared designation' : 'missing or invalid story scope',
    };
}

export function normalizeStoryScope({ storyId = null, owner = null, visibility = 'story', shared = false, label = '' } = {}) {
    if (visibility === 'global') {
        if (shared !== true) {
            return { ok: false, reason: 'global scope requires explicit shared designation' };
        }
        return {
            ok: true,
            scope: {
                kind: 'global',
                id: null,
                label: label || 'Global',
                metadata: { owner: 'global', shared: true },
            },
        };
    }
    const id = String(storyId ?? '').trim();
    if (!id) return { ok: false, reason: 'story scope requires a storyId' };
    return {
        ok: true,
        scope: {
            kind: 'story',
            id,
            label: label || id,
            metadata: { owner: owner || id, shared: false },
        },
    };
}

export function filterRecordsByStory(doc, storyId, { includeGlobal = false } = {}) {
    const id = String(storyId ?? '').trim();
    if (!id || !Array.isArray(doc?.records)) return [];
    return doc.records.filter(record => {
        const scope = getRecordStoryScope(record);
        if (!scope.valid) return false;
        if (scope.visibility === 'global') return includeGlobal;
        return scope.storyId === id;
    });
}

export function getStoryRecord(doc, storyId, recordId, { includeGlobal = false } = {}) {
    return filterRecordsByStory(doc, storyId, { includeGlobal }).find(record => record.id === recordId) || null;
}

function recordSearchText(record) {
    return [
        record?.title,
        record?.statement,
        record?.summary,
        record?.name,
        record?.claim,
        record?.description,
        record?.extensions?.wkw?.fact,
    ].filter(value => typeof value === 'string').join(' ').toLowerCase();
}

export function searchStoryRecords(doc, storyId, query, { includeGlobal = false } = {}) {
    const needle = String(query ?? '').trim().toLowerCase();
    const records = filterRecordsByStory(doc, storyId, { includeGlobal });
    if (!needle) return records;
    return records.filter(record => recordSearchText(record).includes(needle));
}

export function getStoryWkwRecords(doc, storyId, { includeGlobal = false } = {}) {
    return filterRecordsByStory(doc, storyId, { includeGlobal })
        .filter(record => record?.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw));
}

export function getStoryScenes(doc, storyId, { includeGlobal = false } = {}) {
    return filterRecordsByStory(doc, storyId, { includeGlobal })
        .filter(record => record?.type === 'event' && isPlainObject(record.extensions?.scene));
}

export function getStoryTimeline(doc, storyId, { includeGlobal = false } = {}, services = {}) {
    const { temporal } = services;
    if (!temporal) return { entries: [], ordered: [], groups: [], unresolved: [], conflicts: [] };
    const filteredDoc = { ...doc, records: filterRecordsByStory(doc, storyId, { includeGlobal }) };
    return temporal.getTimeline(filteredDoc);
}

export function buildStoryCharacterContext(doc, storyId, character, { includeGlobal = false, includeObjectiveCanon = false } = {}, services = {}) {
    const { epistemic } = services;
    if (!epistemic) return { character, characterKnowledge: [], objectiveCanon: [], text: '', tokens: 0 };
    const filteredDoc = { ...doc, records: filterRecordsByStory(doc, storyId, { includeGlobal }) };
    return epistemic.buildCharacterContext(filteredDoc, character, { includeObjectiveCanon });
}

export function verifyStoryIsolation(doc, storyId, { otherStoryIds = [] } = {}, services = {}) {
    const { epistemic, temporal } = services;
    const storyRecords = filterRecordsByStory(doc, storyId, { includeGlobal: false });
    const accessibleRecords = filterRecordsByStory(doc, storyId, { includeGlobal: true });
    const globalRecords = accessibleRecords.filter(record => getRecordStoryScope(record).visibility === 'global');
    const invalidScopeRecordIds = (Array.isArray(doc?.records) ? doc.records : [])
        .filter(record => !getRecordStoryScope(record).valid)
        .map(record => record.id);
    const leaks = [];
    const storyIds = new Set(storyRecords.map(record => record.id));
    for (const otherStoryId of Array.isArray(otherStoryIds) ? otherStoryIds : []) {
        if (!otherStoryId || otherStoryId === storyId) continue;
        const otherRecords = filterRecordsByStory(doc, otherStoryId, { includeGlobal: false });
        for (const record of otherRecords) {
            if (storyIds.has(record.id)) leaks.push({ type: 'record-overlap', recordId: record.id, otherStoryId });
        }
        const searchIds = new Set(searchStoryRecords(doc, storyId, '', { includeGlobal: false }).map(record => record.id));
        for (const record of otherRecords) {
            if (searchIds.has(record.id)) leaks.push({ type: 'search-leak', recordId: record.id, otherStoryId });
        }
        const wkwIds = new Set(getStoryWkwRecords(doc, storyId, { includeGlobal: false }).map(record => record.id));
        for (const record of otherRecords) {
            if (wkwIds.has(record.id)) leaks.push({ type: 'wkw-leak', recordId: record.id, otherStoryId });
        }
        const sceneIds = new Set(getStoryScenes(doc, storyId, { includeGlobal: false }).map(record => record.id));
        for (const record of otherRecords) {
            if (sceneIds.has(record.id)) leaks.push({ type: 'scene-leak', recordId: record.id, otherStoryId });
        }
        if (temporal) {
            const timeline = getStoryTimeline(doc, storyId, { includeGlobal: false }, { temporal });
            const timelineIds = new Set(timeline.entries.map(entry => entry.recordId));
            for (const record of otherRecords) {
                if (timelineIds.has(record.id)) leaks.push({ type: 'timeline-leak', recordId: record.id, otherStoryId });
            }
        }
        if (epistemic) {
            const context = buildStoryCharacterContext(doc, storyId, { id: null, name: 'IsolationProbe' }, { includeGlobal: false, includeObjectiveCanon: true }, { epistemic });
            const contextIds = new Set([
                ...context.characterKnowledge.map(entry => entry.recordId),
                ...context.objectiveCanon.map(entry => entry.recordId),
            ]);
            for (const record of otherRecords) {
                if (contextIds.has(record.id)) leaks.push({ type: 'context-leak', recordId: record.id, otherStoryId });
            }
        }
    }
    return {
        ok: leaks.length === 0,
        storyId,
        storyRecordIds: storyRecords.map(record => record.id),
        globalRecordIds: globalRecords.map(record => record.id),
        invalidScopeRecordIds,
        leaks,
    };
}
