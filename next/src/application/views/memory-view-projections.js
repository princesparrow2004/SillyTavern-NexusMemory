export const MEMORY_VIEW_NAMES = Object.freeze([
    'rolling_recaps',
    'chapter_archives',
    'dynamic_wiki',
    'character_states',
    'secrets',
    'pinned_canon',
]);

const VIEW_TYPES = Object.freeze({
    rolling_recaps: new Set(['recap', 'event', 'relationship', 'state', 'knowledge_claim', 'fact']),
    chapter_archives: new Set(['chapter', 'recap', 'event']),
    dynamic_wiki: new Set(['entity', 'relationship', 'fact', 'event', 'rule']),
    character_states: new Set(['state', 'entity', 'knowledge_claim']),
});

function isPinned(record) {
    const protection = record?.protection || {};
    const reconciliation = record?.extensions?.reconciliation || {};
    return protection.pinned === true || protection.manual === true
        || ['canon', 'pinned', 'manual', 'locked', 'protected'].includes(protection.level)
        || reconciliation.pinned === true || reconciliation.manualProtected === true
        || (reconciliation.fieldLocks && Object.keys(reconciliation.fieldLocks).length > 0);
}

function isSecret(record) {
    return record?.protection?.level === 'secret'
        || record?.extensions?.secret === true
        || record?.extensions?.classification === 'secret'
        || record?.extensions?.secretClassification === true
        || (record?.type === 'knowledge_claim' && Boolean(record?.extensions?.wkw));
}

export function projectMemoryViews(document, scopeId) {
    const storyId = String(scopeId ?? '').trim();
    if (!storyId || String(document?.scope?.id ?? '') !== storyId) {
        return Object.fromEntries(MEMORY_VIEW_NAMES.map(name => [name, { view: name, storyId: storyId || null, entries: [], warning: 'A matching story scope is required.' }]));
    }
    const records = Array.isArray(document.records) ? document.records.filter(record => record?.scope?.id === storyId) : [];
    const views = {};
    for (const name of MEMORY_VIEW_NAMES) {
        const entries = records.filter(record => {
            if (name === 'secrets') return isSecret(record);
            if (name === 'pinned_canon') return isPinned(record);
            return VIEW_TYPES[name].has(record.type);
        });
        views[name] = {
            view: name,
            storyId,
            generatedAt: new Date().toISOString(),
            entries,
            count: entries.length,
        };
    }
    return views;
}
