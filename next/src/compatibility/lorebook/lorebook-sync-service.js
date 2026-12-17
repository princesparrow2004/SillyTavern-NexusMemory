function normalize(value) {
    return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase();
}

function stableHash(value) {
    let hash = 2166136261;
    const text = JSON.stringify(value);
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function entryKey(entry) {
    return normalize(entry?.extensions?.nexusMemoryNext?.recordId || entry?.key || entry?.comment || entry?.name);
}

function toLorebookEntry(record, existing = null) {
    const text = typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {});
    return {
        uid: existing?.uid,
        key: [record.title, ...(Array.isArray(record.metadata?.aliases) ? record.metadata.aliases : [])].filter(Boolean),
        comment: record.title,
        content: text,
        enabled: existing?.enabled !== false,
        constant: false,
        selective: true,
        order: Number(existing?.order) || 100,
        extensions: {
            ...(existing?.extensions || {}),
            nexusMemoryNext: {
                ...(existing?.extensions?.nexusMemoryNext || {}),
                recordId: record.id,
                recordType: record.type,
                confidence: record.confidence,
                sourceEvidence: record.sourceEvidence,
                scopeId: record.scope.id,
                managed: true,
            },
        },
    };
}

export class LorebookSyncService {
    constructor({ adapter, getSettings = () => ({}), now = () => Date.now() } = {}) {
        if (!adapter || typeof adapter.listEntries !== 'function' || typeof adapter.upsertEntry !== 'function') {
            throw new TypeError('Lorebook adapter must provide listEntries() and upsertEntry(entry)');
        }
        this.adapter = adapter;
        this.getSettings = getSettings;
        this.now = now;
        this.previews = new Map();
    }

    async preview(document, { scopeId, mode = null } = {}) {
        const settings = this.getSettings().lorebook || {};
        if (settings.enabled !== true) return { disabled: true, actions: [], token: null };
        const direction = mode || settings.syncDirection || 'memory-to-lorebook';
        if (!['memory-to-lorebook', 'lorebook-to-memory', 'bidirectional'].includes(direction)) {
            throw new TypeError('Unsupported lorebook sync direction');
        }
        if (direction !== 'memory-to-lorebook') {
            return { direction, unsupported: true, actions: [], warnings: ['Only memory-to-lorebook synchronization is implemented. No reverse or bidirectional writes will be attempted.'] };
        }
        const scope = String(scopeId ?? document?.scope?.id ?? '').trim();
        if (!scope || document?.scope?.id !== scope) throw new Error('Lorebook sync scope does not match the active memory document');
        const allowed = new Set(Array.isArray(settings.syncCategories)
            ? settings.syncCategories : ['entities', 'facts', 'rules', 'recaps']);
        const categoryByType = { entity: 'entities', fact: 'facts', event: 'events', relationship: 'relationships', state: 'characterStates', knowledge_claim: 'secrets', rule: 'rules', chapter: 'chapters', recap: 'recaps' };
        const records = document.records.filter(record => record.lifecycle === 'active'
            && allowed.has(categoryByType[record.type]));
        const bookName = typeof this.adapter.getBookName === 'function' ? String(this.adapter.getBookName() || '') : '';
        const existing = await this.adapter.listEntries();
        const byRecordId = new Map((Array.isArray(existing) ? existing : []).map(entry => [
            String(entry?.extensions?.nexusMemoryNext?.recordId || ''),
            entry,
        ]).filter(([id]) => id));
        const actions = records.map(record => {
            const current = byRecordId.get(record.id) || null;
            const next = toLorebookEntry(record, current);
            const unchanged = current && current.content === next.content
                && JSON.stringify(current.key || []) === JSON.stringify(next.key || [])
                && current.comment === next.comment;
            return { action: unchanged ? 'unchanged' : current ? 'update' : 'create', recordId: record.id, entry: next };
        }).filter(item => item.action !== 'unchanged');
        const token = stableHash({ scope, direction, actions: actions.map(item => [item.action, item.recordId, item.entry.content]) });
        const createdAt = this.now();
        this.previews.set(token, { scope, direction, bookName, actions, createdAt });
        return {
            scopeId: scope,
            direction,
            bookName,
            createdAt,
            token,
            actions: actions.map(item => ({ action: item.action, recordId: item.recordId, title: item.entry.comment })),
            unchanged: records.length - actions.length,
            requiresConfirmation: settings.requirePreview !== false,
        };
    }

    async apply(preview, { confirmed = false } = {}) {
        const settings = this.getSettings().lorebook || {};
        if (settings.enabled !== true) throw new Error('Lorebook synchronization is disabled');
        if (confirmed !== true) throw new Error('Lorebook changes require explicit confirmation');
        if (!preview?.token) throw new TypeError('A valid preview token is required');
        const stored = this.previews.get(String(preview.token));
        if (!stored) throw new Error('Preview is missing or expired; create a new preview');
        if (stored.createdAt !== preview.createdAt || stored.scope !== preview.scopeId) {
            throw new Error('Preview does not match the confirmed destination scope');
        }
        const currentScope = String(this.adapter.getActiveScopeId?.() || stored.scope);
        if (currentScope !== stored.scope) throw new Error('Active story changed after preview; no lorebook entries were written');
        if (stored.bookName && typeof this.adapter.getBookName === 'function'
            && String(this.adapter.getBookName() || '') !== stored.bookName) {
            throw new Error('The selected lorebook changed after preview; no entries were written');
        }
        const results = [];
        for (const action of stored.actions) {
            if (action.action === 'update' && settings.overwriteExisting === false) {
                results.push({ recordId: action.recordId, status: 'skipped-existing' });
                continue;
            }
            await this.adapter.upsertEntry(action.entry);
            results.push({ recordId: action.recordId, status: action.action === 'create' ? 'created' : 'updated' });
        }
        this.previews.delete(String(preview.token));
        return {
            scopeId: stored.scope,
            written: results.filter(item => item.status === 'created' || item.status === 'updated').length,
            results,
        };
    }
}

export const lorebookSyncInternals = Object.freeze({ toLorebookEntry, entryKey, stableHash });
