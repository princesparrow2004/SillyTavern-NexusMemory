import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';

export const LOREBOOK_DEFAULTS = Object.freeze({
    enabled: false,
    syncWiki: true,
    syncIndexTimeline: true,
    syncStates: true,
    syncChapters: true,
    syncSecrets: false,
    overwriteExisting: true,
    scanDepth: 4,
    targetName: '<Char> - Nexus Memory',
    lorebookPerTierMapping: true,
    perTier: {
        chapters: { constant: false, order: 40, depth: 6, position: 0 },
        pinned: { constant: true, order: 95, depth: 4, position: 0 },
        recaps: { constant: false, order: 60, depth: 4, position: 1 },
        states: { constant: true, order: 80, depth: 2, position: 0 },
        secrets: { constant: false, order: 75, depth: 3, position: 4 },
        wiki: { constant: false, order: 50, depth: 4, position: 1 },
        timeline: { constant: false, order: 35, depth: 6, position: 1 },
    },
});

export const LOREBOOK_CONFIG_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        enabled: { type: 'boolean' },
        syncWiki: { type: 'boolean' },
        syncIndexTimeline: { type: 'boolean' },
        syncStates: { type: 'boolean' },
        syncChapters: { type: 'boolean' },
        syncSecrets: { type: 'boolean' },
        overwriteExisting: { type: 'boolean' },
        scanDepth: { type: 'integer', min: 0, max: 1000 },
        targetName: { type: 'string', minLength: 1 },
        lorebookPerTierMapping: { type: 'boolean' },
        perTier: { type: 'object' },
    },
    required: [
        'enabled',
        'syncWiki',
        'syncIndexTimeline',
        'syncStates',
        'syncChapters',
        'syncSecrets',
        'overwriteExisting',
        'scanDepth',
        'targetName',
        'lorebookPerTierMapping',
        'perTier',
    ],
});

function sanitizeWorldInfoName(name) {
    return String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
}

function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

function isOwnedEntry(entry) {
    if (!isPlainObject(entry)) return false;
    if (typeof entry.extensions?.nexusMemoryId === 'string' && entry.extensions.nexusMemoryId.trim()) return true;
    return String(entry.comment || '').startsWith('[NM:');
}

function entryOwnedId(entry) {
    if (!isPlainObject(entry)) return null;
    if (typeof entry.extensions?.nexusMemoryId === 'string' && entry.extensions.nexusMemoryId.trim()) return entry.extensions.nexusMemoryId.trim();
    const match = String(entry.comment || '').match(/^\[NM:([^\]]+)\]/);
    return match ? match[1] : null;
}

export class LorebookSyncService {
    constructor({ platform = null, compatibility = null, views = null, worldInfo = null, config = null, logger = null } = {}) {
        this.platform = platform;
        this.compatibility = compatibility;
        this.views = views;
        this.worldInfo = worldInfo;
        this.config = config;
        this.logger = logger;
    }

    _getWorldInfoApi() {
        if (this.worldInfo) return this.worldInfo;
        if (typeof this.platform?.getWorldInfoApi === 'function') {
            const api = this.platform.getWorldInfoApi();
            if (api) return api;
        }
        const globalApi = {
            loadWorldInfo: globalThis.loadWorldInfo,
            saveWorldInfo: globalThis.saveWorldInfo,
            createNewWorldInfo: globalThis.createNewWorldInfo,
            world_names: globalThis.world_names,
        };
        if (typeof globalApi.loadWorldInfo === 'function' && typeof globalApi.saveWorldInfo === 'function') return globalApi;
        throw new NexusError('SillyTavern world-info API is not available', { code: ErrorCodes.NOT_INITIALIZED });
    }

    resolveBookName(settings = {}, context = {}) {
        const charName = context.name2 || context.characterName || context.groupName || context.group?.name || 'Chat';
        const rawBookName = String(settings.targetName || '<Char> - Nexus Memory')
            .replace(/<Char>|\{\{char\}\}/gi, charName);
        return sanitizeWorldInfoName(rawBookName) || `${sanitizeWorldInfoName(charName) || 'Chat'} - Nexus Memory`;
    }

    _tiersFromViews(doc, storyId, includeGlobal = false) {
        if (!this.views || !doc || !storyId) return null;
        const wikiView = this.views.getView(doc, 'dynamic_wiki', { storyId, includeGlobal });
        const statesView = this.views.getView(doc, 'character_states', { storyId, includeGlobal });
        const chaptersView = this.views.getView(doc, 'chapter_archives', { storyId, includeGlobal });
        const pinnedView = this.views.getView(doc, 'pinned_canon', { storyId, includeGlobal });
        const secretsView = this.views.getView(doc, 'secrets', { storyId, includeGlobal });
        const recapsView = this.views.getView(doc, 'rolling_recaps', { storyId, includeGlobal });
        const wiki = [
            ...(wikiView.sections?.entities || []).map(entry => ({
                id: entry.recordId,
                name: entry.name,
                aliases: entry.aliases || [],
                keywords: [],
                content: entry.description || entry.name,
            })),
            ...(wikiView.sections?.facts || []).map(entry => ({
                id: entry.recordId,
                name: entry.subjectName || 'Fact',
                aliases: [],
                keywords: [],
                content: entry.statement,
            })),
            ...(wikiView.sections?.rules || []).map(entry => ({
                id: entry.recordId,
                name: entry.name,
                aliases: [],
                keywords: [],
                content: entry.description || entry.name,
            })),
        ];
        const states = (statesView.currentStates || []).map(entry => ({
            id: entry.recordId,
            character: entry.subjectName || entry.subjectId,
            content: `${entry.stateType}: ${typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value ?? '')}${entry.description ? ` — ${entry.description}` : ''}`,
        }));
        const chapters = (chaptersView.chapters || []).map(entry => ({
            id: entry.recordId,
            title: entry.title,
            chapterNum: entry.sequence,
            tags: entry.tags || [],
            content: entry.summary || entry.title,
        }));
        const pinned = (pinnedView.entries || []).map(entry => ({
            id: entry.recordId,
            title: entry.title,
            category: entry.protection?.level || 'canon',
            content: entry.text || entry.title,
        }));
        const secrets = (secretsView.secrets || []).map(entry => ({
            id: entry.recordId,
            title: entry.fact,
            keywords: [],
            knownBy: entry.knownBy || [],
            unknownTo: entry.unknownTo || [],
        }));
        const recaps = (recapsView.sections?.recaps || []).map(entry => ({
            id: entry.recordId,
            title: entry.title,
            content: entry.text,
        }));
        return { wiki, states, chapters, pinned, secrets, recaps };
    }

    collectTiers({ source = 'auto', doc = null, storyId = null, includeGlobal = false } = {}) {
        if (source !== 'views' && this.compatibility) {
            const memory = this.compatibility.readV1ChatMemory?.();
            if (memory && isPlainObject(memory.tiers)) {
                return { tiers: memory.tiers, source: 'v1' };
            }
        }
        if (doc && storyId && this.views) {
            const tiers = this._tiersFromViews(doc, storyId, includeGlobal);
            if (tiers) return { tiers, source: 'views' };
        }
        return { tiers: { wiki: [], states: [], chapters: [], pinned: [], secrets: [], recaps: [] }, source: 'empty' };
    }

    async sync({
        silent = false,
        source = 'auto',
        doc = null,
        storyId = null,
        includeGlobal = false,
        removeStale = false,
        context = null,
        settingsOverride = null,
        tiersOverride = null,
    } = {}) {
        const api = this._getWorldInfoApi();
        const v1Settings = this.compatibility?.readV1Settings?.() || {};
        const configLorebook = this.config?.get?.('lorebook') || {};
        const settings = settingsOverride || deepMerge(configLorebook, isPlainObject(v1Settings.lorebook) ? v1Settings.lorebook : {});
        const activeContext = context || (typeof this.platform?.getContext === 'function' ? (this.platform.getContext() || {}) : {});
        const bookName = this.resolveBookName(settings, activeContext);
        const worldNames = Array.isArray(api.world_names) ? api.world_names : [];
        let createdBook = false;
        if (!worldNames.includes(bookName)) {
            if (typeof api.createNewWorldInfo !== 'function') {
                throw new NexusError('SillyTavern createNewWorldInfo is not available', { code: ErrorCodes.NOT_INITIALIZED });
            }
            await api.createNewWorldInfo(bookName, { interactive: false });
            createdBook = true;
            if (Array.isArray(api.world_names) && !api.world_names.includes(bookName)) api.world_names.push(bookName);
        }
        let wiData = await api.loadWorldInfo(bookName);
        if (!isPlainObject(wiData)) wiData = { entries: {} };
        if (!isPlainObject(wiData.entries)) wiData.entries = {};

        const collected = tiersOverride
            ? { tiers: tiersOverride, source: 'provided' }
            : this.collectTiers({ source, doc, storyId, includeGlobal });
        const tiers = collected.tiers || {};
        const scanDepth = Math.max(0, Number(settings.scanDepth ?? 4));
        const overwriteExisting = settings.overwriteExisting !== false;
        const useTierMap = settings.lorebookPerTierMapping !== undefined
            ? Boolean(settings.lorebookPerTierMapping)
            : (v1Settings.lorebookPerTierMapping !== false);
        const ownedIds = new Set();
        let synced = 0;
        let created = 0;
        let updated = 0;
        let skipped = 0;
        let removed = 0;
        let duplicatesRemoved = 0;

        const findMatches = nmId => Object.entries(wiData.entries)
            .filter(([, entry]) => isPlainObject(entry) && (entry.extensions?.nexusMemoryId === nmId || String(entry.comment || '').startsWith(`[NM:${nmId}]`)));

        const upsertEntry = (nmId, tierKey, comment, keys, content) => {
            ownedIds.add(nmId);
            const matches = findMatches(nmId);
            if (matches.length > 1) {
                for (const [key] of matches.slice(1)) {
                    delete wiData.entries[key];
                    duplicatesRemoved++;
                }
            }
            const foundPair = matches[0] || null;
            if (foundPair && !overwriteExisting) {
                skipped++;
                return false;
            }
            const existingKey = foundPair ? foundPair[0] : null;
            const existing = foundPair ? foundPair[1] : null;
            const uidNum = existing && existing.uid !== undefined
                ? existing.uid
                : Math.max(-1, ...Object.keys(wiData.entries).map(Number).filter(Number.isFinite)) + 1;
            const targetKey = existingKey || String(uidNum);
            const tierCfg = useTierMap ? (settings.perTier?.[tierKey] || {}) : {};
            const nextEntry = {
                ...(existing || {}),
                uid: uidNum,
                key: keys.length ? keys : [comment],
                keysecondary: existing?.keysecondary || [],
                comment: `[${tierKey.toUpperCase()}] ${comment}`,
                content,
                constant: Boolean(tierCfg.constant ?? false),
                vectorized: false,
                selective: true,
                selectiveLogic: 0,
                addMemo: true,
                order: Number(tierCfg.order ?? 50),
                position: useTierMap ? Number(tierCfg.position ?? 0) : 0,
                role: existing?.role ?? 0,
                depth: Number(tierCfg.depth ?? 4),
                disable: false,
                scanDepth,
                probability: 100,
                useProbability: true,
                extensions: { ...(existing?.extensions || {}), nexusMemoryId: nmId, tier: tierKey },
            };
            if (existing && JSON.stringify(existing) === JSON.stringify(nextEntry)) {
                skipped++;
                return false;
            }
            wiData.entries[targetKey] = nextEntry;
            if (existing) updated++;
            else created++;
            synced++;
            return true;
        };

        if (settings.syncWiki !== false) {
            for (const w of Array.isArray(tiers.wiki) ? tiers.wiki : []) {
                const keys = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
                upsertEntry(w.id, 'wiki', w.name, keys, w.content);
            }
        }
        if (settings.syncStates !== false) {
            for (const st of Array.isArray(tiers.states) ? tiers.states : []) {
                upsertEntry(st.id, 'states', `${st.character} State`, [st.character], st.content);
            }
        }
        if (settings.syncChapters !== false) {
            for (const ch of Array.isArray(tiers.chapters) ? tiers.chapters : []) {
                const keys = [ch.title, `Chapter ${ch.chapterNum || ''}`, ...(ch.tags || [])].filter(Boolean);
                upsertEntry(ch.id, 'chapters', ch.title, keys, ch.content);
            }
        }
        for (const p of Array.isArray(tiers.pinned) ? tiers.pinned : []) {
            upsertEntry(p.id, 'pinned', p.title, [p.title, p.category || 'Canon'], p.content);
        }
        if (settings.syncSecrets === true) {
            for (const sc of Array.isArray(tiers.secrets) ? tiers.secrets : []) {
                const keys = [sc.title, ...(sc.keywords || []), ...(sc.knownBy || [])].filter(Boolean);
                const body = `[Secret metadata]\nTitle: ${sc.title}\nKnownBy: ${(sc.knownBy || []).join(', ') || 'None'}\nUnknownTo: ${(sc.unknownTo || []).join(', ') || 'Others'}`;
                upsertEntry(sc.id, 'secrets', sc.title, keys, body);
            }
        }
        if (settings.syncIndexTimeline !== false) {
            const timelineLines = [
                ...(Array.isArray(tiers.chapters) ? tiers.chapters : []).map(c => `Chapter ${c.chapterNum || ''}: ${c.title} — ${c.content}`),
                ...(Array.isArray(tiers.recaps) ? tiers.recaps : []).map(r => `Recap (${r.title}): ${r.content}`),
            ];
            if (timelineLines.length) {
                const charName = activeContext.name2 || activeContext.characterName || activeContext.groupName || 'Chat';
                upsertEntry('nm_timeline_index', 'timeline', 'Index & Timeline', ['timeline', 'history', 'index', charName], timelineLines.join('\n'));
            }
        }
        if (removeStale) {
            for (const [key, entry] of Object.entries(wiData.entries)) {
                if (!isOwnedEntry(entry)) continue;
                const ownedId = entryOwnedId(entry);
                if (!ownedId || ownedIds.has(ownedId)) continue;
                delete wiData.entries[key];
                removed++;
            }
        }
        const changed = synced > 0 || removed > 0 || duplicatesRemoved > 0;
        if (changed) await api.saveWorldInfo(bookName, wiData, true);
        return {
            bookName,
            synced,
            created,
            updated,
            skipped,
            removed,
            duplicatesRemoved,
            createdBook,
            changed,
            source: collected.source,
            ownedIds: [...ownedIds],
            silent: Boolean(silent),
        };
    }

    async removeOwnedEntry(bookName, nmId) {
        const api = this._getWorldInfoApi();
        const wiData = await api.loadWorldInfo(bookName);
        if (!isPlainObject(wiData) || !isPlainObject(wiData.entries)) return 0;
        let removed = 0;
        for (const [key, entry] of Object.entries(wiData.entries)) {
            if (!isOwnedEntry(entry)) continue;
            if (entryOwnedId(entry) !== nmId) continue;
            delete wiData.entries[key];
            removed++;
        }
        if (removed > 0) await api.saveWorldInfo(bookName, wiData, true);
        return removed;
    }

    async getOwnedEntries(bookName) {
        const api = this._getWorldInfoApi();
        const wiData = await api.loadWorldInfo(bookName);
        if (!isPlainObject(wiData) || !isPlainObject(wiData.entries)) return [];
        return Object.entries(wiData.entries)
            .filter(([, entry]) => isOwnedEntry(entry))
            .map(([key, entry]) => ({ key, id: entryOwnedId(entry), entry: deepClone(entry) }));
    }
}
