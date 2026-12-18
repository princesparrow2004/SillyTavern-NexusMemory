export const MEMORY_VIEW_NAMES = Object.freeze([
    'rolling_recaps',
    'chapter_archives',
    'dynamic_wiki',
    'character_states',
    'secrets',
    'pinned_canon',
]);

const VIEW_DEPENDENCIES = Object.freeze({
    rolling_recaps: new Set(['recap', 'event', 'relationship', 'state', 'knowledge_claim', 'fact']),
    chapter_archives: new Set(['chapter', 'recap', 'event']),
    dynamic_wiki: new Set(['entity', 'relationship', 'fact', 'event', 'rule']),
    character_states: new Set(['state', 'entity', 'knowledge_claim']),
    secrets: new Set(['knowledge_claim', 'fact', 'event']),
    pinned_canon: new Set(['entity', 'fact', 'event', 'relationship', 'knowledge_claim', 'state', 'rule', 'recap', 'chapter']),
});

function isPinned(record) {
    const protection = record?.protection || {};
    const reconciliation = record?.extensions?.reconciliation || {};
    return protection.pinned === true || protection.manual === true || protection.locked === true
        || ['canon', 'pinned', 'manual', 'locked', 'protected'].includes(protection.level)
        || reconciliation.pinned === true || reconciliation.manualProtected === true
        || Boolean(reconciliation.fieldLocks && Object.keys(reconciliation.fieldLocks).length);
}

function isSecret(record) {
    return record?.protection?.level === 'secret'
        || record?.extensions?.secret === true
        || record?.extensions?.classification === 'secret'
        || record?.extensions?.secretClassification === true
        || (record?.type === 'knowledge_claim' && Boolean(record?.extensions?.wkw));
}

function hasEvidence(record) {
    return (Array.isArray(record?.sourceEvidence) && record.sourceEvidence.length > 0) || isPinned(record);
}

function recordSignature(record) {
    // Include epistemic, temporal, scene, protection and evidence data. A changed
    // evidence edge must invalidate dependent projections even if content/revision
    // was not updated by a legacy importer.
    return JSON.stringify([
        record?.id, record?.type, record?.revision, record?.lifecycle,
        record?.title, record?.content, record?.summary, record?.sequence,
        record?.tags, record?.sourceEvidence, record?.knowledge, record?.scene,
        record?.temporal, record?.truthStatus, record?.protection,
        record?.extensions?.reconciliation, record?.extensions?.secret,
        record?.extensions?.classification, record?.metadata,
    ]);
}

function buildView(records, name, storyId) {
    const entries = records.filter(record => {
        if (!hasEvidence(record)) return false;
        if (name === 'secrets') return isSecret(record);
        if (name === 'pinned_canon') return isPinned(record);
        if (!VIEW_DEPENDENCIES[name].has(record.type)) return false;
        if (name === 'chapter_archives') return true;
        return record.lifecycle === undefined || record.lifecycle === 'active';
    });
    return {
        view: name,
        storyId,
        generatedAt: new Date().toISOString(),
        entries,
        count: entries.length,
    };
}

export class MemoryViewProjectionCache {
    constructor({ maxStories = 100 } = {}) {
        this.maxStories = Math.max(1, Math.trunc(Number(maxStories) || 100));
        this.stories = new Map();
    }

    getViews(document, scopeId) {
        const storyId = String(scopeId ?? '').trim();
        if (!storyId || String(document?.scope?.id ?? '') !== storyId) {
            return Object.fromEntries(MEMORY_VIEW_NAMES.map(name => [name, {
                view: name, storyId: storyId || null, entries: [], count: 0,
                warning: 'A matching story scope is required.',
            }]));
        }
        const records = Array.isArray(document.records)
            ? document.records.filter(record => record?.scope?.id === storyId)
            : [];
        const signatures = new Map(records.map(record => [String(record.id), recordSignature(record)]));
        const types = new Map(records.map(record => [String(record.id), record.type]));
        let state = this.stories.get(storyId);
        if (!state) {
            state = { signatures: new Map(), types: new Map(), orderedIds: [], views: new Map(), status: 'ready' };
            this.stories.set(storyId, state);
        }
        const changedTypes = new Set();
        const orderedIds = records.map(record => String(record.id));
        const orderChanged = state.orderedIds.length > 0 && JSON.stringify(state.orderedIds) !== JSON.stringify(orderedIds);
        if (orderChanged) for (const typesForView of Object.values(VIEW_DEPENDENCIES)) for (const type of typesForView) changedTypes.add(type);
        for (const [id, signature] of signatures) {
            if (state.signatures.get(id) !== signature) {
                changedTypes.add(types.get(id));
                if (state.types.has(id)) changedTypes.add(state.types.get(id));
            }
        }
        for (const [id, type] of state.types) {
            if (!signatures.has(id)) changedTypes.add(type);
        }
        if (!state.views.size) {
            for (const name of MEMORY_VIEW_NAMES) state.views.set(name, buildView(records, name, storyId));
        } else if (changedTypes.size) {
            for (const name of MEMORY_VIEW_NAMES) {
                if ([...VIEW_DEPENDENCIES[name]].some(type => changedTypes.has(type))) {
                    state.views.set(name, buildView(records, name, storyId));
                }
            }
        }
        state.signatures = signatures;
        state.types = types;
        state.orderedIds = orderedIds;
        state.recordCount = records.length;
        state.lastUpdatedAt = Date.now();
        this.stories.delete(storyId);
        this.stories.set(storyId, state);
        while (this.stories.size > this.maxStories) this.stories.delete(this.stories.keys().next().value);
        return Object.fromEntries(state.views);
    }

    getStatus(scopeId) {
        const id = String(scopeId ?? '');
        const state = this.stories.get(id);
        return state ? {
            storyId: id,
            status: state.status,
            recordCount: state.recordCount || 0,
            cachedViews: [...state.views.keys()],
            lastUpdatedAt: state.lastUpdatedAt || null,
        } : { storyId: id, status: 'empty', recordCount: 0, cachedViews: [], lastUpdatedAt: null };
    }

    invalidate(scopeId = null) {
        if (scopeId === null || scopeId === undefined) this.stories.clear();
        else this.stories.delete(String(scopeId));
    }
}

export function projectMemoryViews(document, scopeId) {
    return new MemoryViewProjectionCache({ maxStories: 1 }).getViews(document, scopeId);
}
