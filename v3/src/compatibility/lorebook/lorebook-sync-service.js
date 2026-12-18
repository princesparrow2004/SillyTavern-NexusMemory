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
                syncHash: stableHash({ title: record.title, content: text }),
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
        const existingEntries = Array.isArray(existing) ? existing : [];
        const byRecordId = new Map(existingEntries.map(entry => [
            String(entry?.extensions?.nexusMemoryNext?.recordId || ''), entry,
        ]).filter(([id]) => id));
        const recordsById = new Map(document.records.map(record => [String(record.id), record]));
        const conflictIds = new Set();
        const conflicts = [];
        if (direction === 'bidirectional') {
            for (const [recordId, entry] of byRecordId) {
                const record = recordsById.get(recordId);
                if (!record || record.lifecycle !== 'active' || !records.some(item => String(item.id) === recordId)) continue;
                const metadata = entry?.extensions?.nexusMemoryNext || {};
                const memoryText = typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {});
                const memoryHash = stableHash({ title: record.title, content: memoryText });
                const lorebookHash = stableHash({ title: String(entry.comment || entry.key?.[0] || ''), content: String(entry.content || '') });
                const baseHash = String(metadata.syncHash || '');
                const bothChanged = baseHash
                    ? memoryHash !== baseHash && lorebookHash !== baseHash && memoryHash !== lorebookHash
                    : memoryHash !== lorebookHash;
                if (bothChanged) {
                    conflictIds.add(recordId);
                    conflicts.push({
                        action: 'conflict', recordId, title: record.title || entry.comment || 'Memory record',
                        reason: 'Both memory and Lorebook content changed since the last shared version.',
                    });
                }
            }
        }
        const outgoingActions = direction === 'lorebook-to-memory' ? [] : records.map(record => {
            if (conflictIds.has(String(record.id))) return null;
            const current = byRecordId.get(record.id) || null;
            if (direction === 'bidirectional' && current) {
                const metadata = current?.extensions?.nexusMemoryNext || {};
                const memoryText = typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {});
                const memoryHash = stableHash({ title: record.title, content: memoryText });
                const lorebookHash = stableHash({ title: String(current.comment || current.key?.[0] || ''), content: String(current.content || '') });
                const baseHash = String(metadata.syncHash || '');
                if (baseHash && memoryHash === baseHash && lorebookHash !== baseHash) return null;
                if (memoryHash === lorebookHash && baseHash !== memoryHash) {
                    return {
                        action: 'update', recordId: record.id,
                        entry: toLorebookEntry(record, current), metadataOnly: true,
                    };
                }
            }
            const next = toLorebookEntry(record, current);
            const unchanged = current && current.content === next.content
                && JSON.stringify(current.key || []) === JSON.stringify(next.key || [])
                && current.comment === next.comment;
            return { action: unchanged ? 'unchanged' : current ? 'update' : 'create', recordId: record.id, entry: next };
        }).filter(item => item && item.action !== 'unchanged');

        const incomingActions = direction === 'memory-to-lorebook' ? [] : existingEntries
            .filter(entry => entry && entry.enabled !== false && String(entry.content || '').trim())
            .map(entry => {
                const managedId = String(entry?.extensions?.nexusMemoryNext?.recordId || '');
                const recordId = managedId || 'lorebook-entry-' + String(entry.uid ?? stableHash(entry));
                if (conflictIds.has(recordId)) return null;
                const current = recordsById.get(recordId) || null;
                const entryType = current?.type || entry?.extensions?.nexusMemoryNext?.recordType || 'fact';
                if (!allowed.has(categoryByType[entryType])) return null;
                const title = String(entry.comment || entry.key?.[0] || 'Lorebook entry').replace(/^\\[[^\\]]+\\]\\s*/, '').trim();
                const content = String(entry.content || '');
                if (direction === 'bidirectional' && managedId && current) {
                    const metadata = entry?.extensions?.nexusMemoryNext || {};
                    const memoryText = typeof current.content === 'string' ? current.content : JSON.stringify(current.content ?? {});
                    const memoryHash = stableHash({ title: current.title, content: memoryText });
                    const lorebookHash = stableHash({ title, content });
                    const baseHash = String(metadata.syncHash || '');
                    if (memoryHash === lorebookHash || (baseHash && memoryHash !== baseHash && lorebookHash === baseHash)) {
                        return { action: 'unchanged', recordId };
                    }
                }
                const unchanged = current && current.title === title && current.content === content;
                return { action: unchanged ? 'unchanged' : current ? 'update' : 'create', recordId, title, content, uid: entry.uid, managedId, entry };
            }).filter(item => item && item.action !== 'unchanged');

        const deletions = [];
        if (direction !== 'lorebook-to-memory') {
            const activeIds = new Set(document.records.filter(record => record.lifecycle === 'active').map(record => String(record.id)));
            for (const [recordId, entry] of byRecordId) {
                const metadata = entry?.extensions?.nexusMemoryNext || {};
                if (metadata.managed !== true || String(metadata.scopeId || '') !== scope || activeIds.has(recordId)) continue;
                const record = recordsById.get(recordId);
                if (!allowed.has(categoryByType[record?.type || metadata.recordType || 'fact'])) continue;
                const baseHash = String(metadata.syncHash || '');
                const lorebookHash = stableHash({
                    title: String(entry.comment || entry.key?.[0] || ''),
                    content: String(entry.content || ''),
                });
                const memoryHash = record ? stableHash({
                    title: record.title,
                    content: typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {}),
                }) : '';
                const deletionChanged = baseHash ? lorebookHash !== baseHash : (!record || lorebookHash !== memoryHash);
                if (deletionChanged && direction === 'bidirectional') {
                    conflictIds.add(recordId);
                    conflicts.push({
                        action: 'delete-conflict', recordId, title: record?.title || entry.comment || 'Deleted memory',
                        reason: 'The memory record is no longer active, but its Lorebook entry was edited after the last sync.',
                    });
                    continue;
                }
                deletions.push({ recordId, uid: entry.uid, title: String(entry.comment || record?.title || recordId) });
            }
        }
        const actions = [
            ...outgoingActions.map(item => ({ ...item, direction: 'memory-to-lorebook' })),
            ...incomingActions.map(item => ({ ...item, direction: 'lorebook-to-memory' })),
            ...deletions.map(item => ({ action: 'delete', direction: 'memory-to-lorebook', recordId: item.recordId, title: item.title })),
            ...conflicts.map(item => ({ ...item, direction: 'bidirectional' })),
        ];
        const token = stableHash({
            scope, direction,
            actions: actions.map(item => [item.direction, item.action, item.recordId, item.entry?.content || item.content || item.reason || '']),
        });
        const createdAt = this.now();
        this.previews.set(token, {
            scope, direction, bookName, actions: outgoingActions, incomingActions, deletions, conflicts,
            document: structuredClone(document), createdAt,
        });
        return {
            scopeId: scope, direction, bookName, createdAt, token,
            actions: actions.map(item => ({ action: item.action, direction: item.direction, recordId: item.recordId, title: item.entry?.comment || item.title })),
            unchanged: Math.max(0, records.length + (direction === 'memory-to-lorebook' ? 0 : (existing || []).length) - actions.length),
            requiresConfirmation: true,
            conflicts: conflicts.map(({ action, recordId, title, reason }) => ({ action, recordId, title, reason })),
            deletions: deletions.length,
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
        for (const conflict of stored.conflicts || []) {
            results.push({ recordId: conflict.recordId, direction: 'bidirectional', status: 'conflict', reason: conflict.reason });
        }
        for (const action of stored.actions) {
            if (action.action === 'update' && settings.overwriteExisting === false) {
                results.push({ recordId: action.recordId, direction: 'memory-to-lorebook', status: 'skipped-existing' });
                continue;
            }
            await this.adapter.upsertEntry(action.entry);
            results.push({ recordId: action.recordId, direction: 'memory-to-lorebook', status: action.action === 'create' ? 'created' : 'updated' });
        }
        for (const deletion of stored.deletions || []) {
            if (typeof this.adapter.deleteEntryByRecordId !== 'function') {
                results.push({ recordId: deletion.recordId, direction: 'memory-to-lorebook', status: 'delete-unsupported' });
                continue;
            }
            const deleted = await this.adapter.deleteEntryByRecordId(deletion.recordId);
            results.push({ recordId: deletion.recordId, direction: 'memory-to-lorebook', status: deleted ? 'deleted' : 'already-missing' });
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
            if (action.managedId && typeof this.adapter.upsertEntry === 'function') {
                const syncedRecord = importedDocument.records.find(record => String(record.id) === String(action.recordId));
                if (syncedRecord) await this.adapter.upsertEntry(toLorebookEntry(syncedRecord, action.entry || null));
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
            deleted: results.filter(item => item.status === 'deleted').length,
            conflicts: results.filter(item => item.status === 'conflict').length,
            results,
        };
    }
}

export const lorebookSyncInternals = Object.freeze({ toLorebookEntry, entryKey, stableHash });
