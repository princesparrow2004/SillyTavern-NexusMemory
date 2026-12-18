import { createMemoryRecord } from '../../domain/memory-document.js';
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
    constructor({ adapter, getSettings = () => ({}), onImport = async () => {}, now = () => Date.now() } = {}) {
        if (!adapter || typeof adapter.listEntries !== 'function' || typeof adapter.upsertEntry !== 'function') {
            throw new TypeError('Lorebook adapter must provide listEntries() and upsertEntry(entry)');
        }
        this.adapter = adapter;
        this.getSettings = getSettings;
        this.onImport = onImport;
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
        const scope = String(scopeId ?? document?.scope?.id ?? '').trim();
        if (!scope || document?.scope?.id !== scope) throw new Error('Lorebook sync scope does not match the active memory document');
        const allowed = new Set(Array.isArray(settings.syncCategories)
            ? settings.syncCategories : ['entities', 'facts', 'rules', 'recaps']);
        const categoryByType = { entity: 'entities', fact: 'facts', event: 'events', relationship: 'relationships', state: 'characterStates', knowledge_claim: 'secrets', rule: 'rules', chapter: 'chapters', recap: 'recaps' };
        const records = document.records.filter(record => record.lifecycle === 'active' && allowed.has(categoryByType[record.type]));
        const bookName = typeof this.adapter.getBookName === 'function' ? String(this.adapter.getBookName() || '') : '';
        const existing = await this.adapter.listEntries();
        const byRecordId = new Map((Array.isArray(existing) ? existing : []).map(entry => [
            String(entry?.extensions?.nexusMemoryNext?.recordId || ''), entry,
        ]).filter(([id]) => id));
        const outgoingActions = direction === 'lorebook-to-memory' ? [] : records.map(record => {
            const current = byRecordId.get(record.id) || null;
            const next = toLorebookEntry(record, current);
            const unchanged = current && current.content === next.content
                && JSON.stringify(current.key || []) === JSON.stringify(next.key || [])
                && current.comment === next.comment;
            return { action: unchanged ? 'unchanged' : current ? 'update' : 'create', recordId: record.id, entry: next };
        }).filter(item => item.action !== 'unchanged');
        const recordsById = new Map(document.records.map(record => [record.id, record]));
        const incomingActions = direction === 'memory-to-lorebook' ? [] : (Array.isArray(existing) ? existing : [])
            .filter(entry => entry && entry.enabled !== false && String(entry.content || '').trim())
            .map(entry => {
                const managedId = String(entry?.extensions?.nexusMemoryNext?.recordId || '');
                const recordId = managedId || 'lorebook-entry-' + String(entry.uid ?? stableHash(entry));
                const current = recordsById.get(recordId) || null;
                const title = String(entry.comment || entry.key?.[0] || 'Lorebook entry').replace(/^\[[^\]]+\]\s*/, '').trim();
                const content = String(entry.content || '');
                const unchanged = current && current.title === title && current.content === content;
                return { action: unchanged ? 'unchanged' : current ? 'update' : 'create', recordId, title, content, uid: entry.uid, managedId };
            }).filter(item => item.action !== 'unchanged');
        const actions = [
            ...outgoingActions.map(item => ({ ...item, direction: 'memory-to-lorebook' })),
            ...incomingActions.map(item => ({ ...item, direction: 'lorebook-to-memory' })),
        ];
        const token = stableHash({ scope, direction, actions: actions.map(item => [item.direction, item.action, item.recordId, item.entry?.content || item.content]) });
        const createdAt = this.now();
        this.previews.set(token, { scope, direction, bookName, actions: outgoingActions, incomingActions, document: structuredClone(document), createdAt });
        return {
            scopeId: scope, direction, bookName, createdAt, token,
            actions: actions.map(item => ({ action: item.action, direction: item.direction, recordId: item.recordId, title: item.entry?.comment || item.title })),
            unchanged: Math.max(0, records.length + (direction === 'memory-to-lorebook' ? 0 : (existing || []).length) - actions.length),
            requiresConfirmation: true,
        };
    }

    async apply(preview, { confirmed = false } = {}) {
        const settings = this.getSettings().lorebook || {};
        if (settings.enabled !== true) throw new Error('Lorebook synchronization is disabled');
        if (confirmed !== true) throw new Error('Lorebook changes require explicit confirmation');
        if (!preview?.token) throw new TypeError('A valid preview token is required');
        const stored = this.previews.get(String(preview.token));
        if (!stored) throw new Error('Preview is missing or expired; create a new preview');
        if (stored.createdAt !== preview.createdAt || stored.scope !== preview.scopeId) throw new Error('Preview does not match the confirmed destination scope');
        const currentScope = String(this.adapter.getActiveScopeId?.() || stored.scope);
        if (currentScope !== stored.scope) throw new Error('Active story changed after preview; no lorebook entries were written');
        if (stored.bookName && typeof this.adapter.getBookName === 'function'
            && String(this.adapter.getBookName() || '') !== stored.bookName) throw new Error('The selected lorebook changed after preview; no entries were written');
        const results = [];
        for (const action of stored.actions) {
            if (action.action === 'update' && settings.overwriteExisting === false) {
                results.push({ recordId: action.recordId, direction: 'memory-to-lorebook', status: 'skipped-existing' });
                continue;
            }
            await this.adapter.upsertEntry(action.entry);
            results.push({ recordId: action.recordId, direction: 'memory-to-lorebook', status: action.action === 'create' ? 'created' : 'updated' });
        }
        const importedDocument = stored.document;
        for (const action of stored.incomingActions || []) {
            const current = importedDocument.records.find(record => record.id === action.recordId);
            if (current && settings.overwriteExisting === false) {
                results.push({ recordId: action.recordId, direction: 'lorebook-to-memory', status: 'skipped-existing' });
                continue;
            }
            const sourceEvidence = [{
                kind: 'direct_statement',
                messageId: 'lorebook-entry-' + String(action.uid ?? action.recordId),
                excerpt: action.content.slice(0, 500),
                custom: true,
                metadata: { source: 'SillyTavern Lorebook', lorebookName: stored.bookName || '' },
            }];
            if (current) {
                current.title = action.title;
                current.content = action.content;
                current.sourceEvidence = sourceEvidence;
                current.revision = Math.max(1, Number(current.revision) || 1) + 1;
                current.updatedAt = this.now();
                results.push({ recordId: action.recordId, direction: 'lorebook-to-memory', status: 'updated' });
            } else {
                importedDocument.records.push(createMemoryRecord({
                    id: action.recordId, type: 'fact', title: action.title, content: action.content,
                    confidence: 0.8, sourceEvidence, knowledge: { visibility: 'unknown' },
                    metadata: { importedFromLorebook: stored.bookName || '' },
                }, importedDocument.scope, { now: this.now }));
                results.push({ recordId: action.recordId, direction: 'lorebook-to-memory', status: 'created' });
            }
        }
        if ((stored.incomingActions || []).length) {
            importedDocument.revision += 1;
            importedDocument.updatedAt = this.now();
            await this.onImport(importedDocument, stored.scope);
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
