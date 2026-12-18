function resolveBookName(context, settings) {
    const configured = String(settings?.lorebook?.worldName || '').trim();
    if (configured) return configured;
    return String(context?.chatMetadata?.world_info || '').trim();
}

function nextUid(entries) {
    const used = new Set(Object.keys(entries || {}).map(value => Number(value)).filter(Number.isInteger));
    let uid = 0;
    while (used.has(uid)) uid += 1;
    return uid;
}

function normalizeEntry(entry) {
    return {
        ...entry,
        key: Array.isArray(entry.key) ? entry.key : entry.key ? [String(entry.key)] : [],
        keysecondary: Array.isArray(entry.keysecondary) ? entry.keysecondary : [],
        comment: String(entry.comment || ''),
        content: String(entry.content || ''),
        constant: entry.constant === true,
        selective: entry.selective !== false,
        order: Number(entry.order) || 100,
        position: Number(entry.position) || 0,
        disable: entry.disable === true,
    };
}

export function createSillyTavernLorebookAdapter({ sillyTavern, getSettings = () => ({}) } = {}) {
    if (!sillyTavern || typeof sillyTavern.getContext !== 'function') {
        throw new TypeError('SillyTavern lorebook adapter requires getContext()');
    }

    const getBook = async ({ create = false } = {}) => {
        const context = sillyTavern.getContext();
        const name = resolveBookName(context, getSettings());
        if (!name) throw new Error('Select a chat-bound lorebook or configure a lorebook name before syncing');
        if (typeof context.loadWorldInfo !== 'function' || typeof context.saveWorldInfo !== 'function') {
            throw new Error('This SillyTavern version does not expose loadWorldInfo/saveWorldInfo');
        }
        let data = await context.loadWorldInfo(name);
        if (!data && create) {
            data = { entries: {} };
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('The selected SillyTavern lorebook could not be loaded');
        }
        if (!data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) data.entries = {};
        return { context, name, data };
    };

    return {
        async listEntries() {
            const { data } = await getBook();
            return Object.values(data.entries).filter(entry => entry && typeof entry === 'object').map(normalizeEntry);
        },

        async deleteEntryByRecordId(recordId) {
            const { context, name, data } = await getBook();
            const id = String(recordId ?? '');
            if (!id) throw new TypeError('A stable memory record ID is required to delete a managed Lorebook entry');
            const key = Object.keys(data.entries).find(entryKey =>
                String(data.entries[entryKey]?.extensions?.nexusMemoryNext?.recordId || '') === id
                && data.entries[entryKey]?.extensions?.nexusMemoryNext?.managed === true);
            if (key === undefined) return false;
            delete data.entries[key];
            await context.saveWorldInfo(name, data, true);
            return true;
        },

        async upsertEntry(entry) {
            const { context, name, data } = await getBook();
            const recordId = String(entry?.extensions?.nexusMemoryNext?.recordId || '');
            if (!recordId) throw new TypeError('Nexus Memory lorebook entry is missing its stable record ID');
            const existingKey = Object.keys(data.entries).find(key => {
                const current = data.entries[key];
                return String(current?.extensions?.nexusMemoryNext?.recordId || '') === recordId;
            });
            const uid = existingKey === undefined ? nextUid(data.entries) : Number(existingKey);
            const current = existingKey === undefined ? null : data.entries[existingKey];
            const next = normalizeEntry({
                ...(current || {}),
                ...entry,
                uid,
                key: Array.isArray(entry.key) ? entry.key : [String(entry.key || entry.comment || recordId)],
                extensions: {
                    ...(current?.extensions || {}),
                    ...(entry.extensions || {}),
                    nexusMemoryNext: {
                        ...(current?.extensions?.nexusMemoryNext || {}),
                        ...(entry.extensions?.nexusMemoryNext || {}),
                        recordId,
                        managed: true,
                    },
                },
            });
            data.entries[uid] = next;
            await context.saveWorldInfo(name, data, true);
            return next;
        },

        getActiveScopeId() {
            const context = sillyTavern.getContext();
            const id = context.chatId ?? context.chat_id ?? context.chat?.id ?? '';
            return id === null || id === undefined || String(id).trim() === '' ? null : String(id);
        },

        getBookName() {
            return resolveBookName(sillyTavern.getContext(), getSettings());
        },
    };
}
