import { SettingsRepository } from './config/settings.js';
import { IndexedDbMemoryStore } from './persistence/indexeddb-memory-store.js';
import { createSillyTavernPlatformAdapter, createSillyTavernSettingsAdapter, createSillyTavernGenerationAdapter } from './platform/sillytavern/context-adapter.js';
import { GenerationProviderRegistry, StructuredMemoryExtractor } from './application/extraction/structured-memory-extractor.js';
import { IngestionService } from './application/ingestion/ingestion-service.js';
import { IngestionScheduler } from './application/ingestion/ingestion-scheduler.js';
import { WkwIncrementalEngine } from './application/extraction/wkw-incremental-engine.js';
import { RecordReconciler } from './application/reconciliation/record-reconciler.js';
import { MemoryRetriever } from './application/retrieval/memory-retriever.js';
import { MemoryContextInjector } from './application/retrieval/context-injector.js';
import { AvatarRegistry } from './compatibility/ica/avatar-registry.js';
import { InlineAvatarRenderer } from './compatibility/ica/inline-renderer.js';
import { IcaAssetPackageImporter } from './compatibility/ica/asset-package-importer.js';
import { LorebookSyncService } from './compatibility/lorebook/lorebook-sync-service.js';
import { SettingsPanel } from './ui/settings-panel.js';
import { IcaImportPanel } from './ui/ica-import-panel.js';
import { migrateLegacyIcaSettings } from './migration/legacy-ica-migration.js';
import { createMemoryDocument, validateMemoryDocument } from './domain/memory-document.js';

function logger(enabled) {
    return {
        debug: (...args) => { if (enabled()) console.debug('[Nexus Memory]', ...args); },
        info: (...args) => { if (enabled()) console.info('[Nexus Memory]', ...args); },
        warn: (...args) => console.warn('[Nexus Memory]', ...args),
        error: (...args) => console.error('[Nexus Memory]', ...args),
    };
}

function createSceneContext(platform, store) {
    return async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id) return null;
        const state = await store.loadEngineState(scope.id, 'scene-context');
        const roster = platform.getCharacterRoster();
        const allowed = new Set(roster.map(character => character.id));
        const latest = new Map();
        for (const item of Array.isArray(state?.states) ? state.states : []) {
            if (!allowed.has(String(item.characterId))) continue;
            const previous = latest.get(String(item.characterId));
            if (!previous || Number(item.observedAt) >= Number(previous.observedAt)) latest.set(String(item.characterId), item);
        }
        return {
            activeCharacterIds: new Set([...latest].filter(([, item]) => item.presence === 'present' && item.physicalPresence === true).map(([id]) => id)),
            remoteCharacterIds: new Set([...latest].filter(([, item]) => item.presence === 'remote').map(([id]) => id)),
        };
    };
}

async function loadOrCreateDocument(store, scopeId) {
    const existing = await store.loadDocument(scopeId);
    if (existing) {
        validateMemoryDocument(existing);
        return existing;
    }
    const created = createMemoryDocument({ kind: 'chat', id: scopeId });
    await store.saveDocument(scopeId, created, { revision: 1, snapshot: true });
    return created;
}

function reconcileIntoStore({ store, reconciler, getSettings, logger: log }) {
    return async (scopeId, candidates) => {
        if (!Array.isArray(candidates) || !candidates.length) return { created: 0, merged: 0, unchanged: 0, conflicts: 0 };
        const document = await loadOrCreateDocument(store, scopeId);
        const result = reconciler.reconcile(document, candidates, getSettings());
        await store.saveDocument(scopeId, result.document, {
            revision: result.document.revision,
            snapshot: result.document.revision % Math.max(1, Number(getSettings().storage?.autoSnapshotEvery) || 5) === 0,
        });
        if (result.conflicts.length) log.warn('Memory conflicts require review', { scopeId, count: result.conflicts.length });
        return result.stats;
    };
}

export async function createNexusMemoryNext({
    sillyTavern = globalThis.SillyTavern,
    document = globalThis.document,
    indexedDB = globalThis.indexedDB,
    logger: suppliedLogger = null,
} = {}) {
    if (!sillyTavern?.getContext) throw new Error('SillyTavern extension context is unavailable');
    if (!document) throw new Error('Browser document is unavailable');

    const platform = createSillyTavernPlatformAdapter({ sillyTavern });
    const settingsRepository = new SettingsRepository({ adapter: createSillyTavernSettingsAdapter({ sillyTavern }) });
    await settingsRepository.load();
    const getSettings = () => settingsRepository.get();
    const log = suppliedLogger || logger(() => getSettings().general?.debugLogging === true);
    const settings = getSettings();
    const store = new IndexedDbMemoryStore({
        indexedDB,
        maxSnapshots: settings.storage.maxSnapshots,
    });
    await store.open();

    const generation = createSillyTavernGenerationAdapter({ sillyTavern });
    const providers = new GenerationProviderRegistry();
    providers.register('active-platform', generation);
    const extractor = new StructuredMemoryExtractor({
        providers,
        getSettings,
        tokenCounter: text => generation.countTokens(text),
    });
    const reconciler = new RecordReconciler();
    const applyCandidates = reconcileIntoStore({ store, reconciler, getSettings, logger: log });
    const roster = () => platform.getCharacterRoster();

    const ingestion = new IngestionService({
        platform,
        store,
        getSettings,
        extractMessage: async (message, context) => extractor.extract([message], {
            scopeId: context.scopeId,
            selectedMessageIds: [message.id],
            characterRoster: roster(),
        }),
        applyExtraction: async (extraction, message, context) => applyCandidates(context.scopeId, extraction.records),
        retractMessage: async (messageId, context) => {
            const document = await store.loadDocument(context.scopeId);
            if (!document) return;
            let changed = false;
            for (const record of document.records) {
                const evidence = record.sourceEvidence || [];
                const nextEvidence = evidence.filter(item => String(item.messageId) !== String(messageId));
                if (nextEvidence.length === evidence.length) continue;
                record.sourceEvidence = nextEvidence;
                record.revision += 1;
                record.updatedAt = Date.now();
                if (!nextEvidence.length && !record.protection?.manual && !record.protection?.pinned) {
                    record.lifecycle = 'archived';
                }
                changed = true;
            }
            if (changed) {
                document.revision += 1;
                document.updatedAt = Date.now();
                await store.saveDocument(context.scopeId, document, { revision: document.revision, snapshot: true });
            }
        },
    });
    const scheduler = new IngestionScheduler({
        service: ingestion,
        getSettings,
        onStatus: status => log.debug('Ingestion status', status),
    });
    scheduler.start(platform);

    const wkw = new WkwIncrementalEngine({
        platform,
        store,
        getSettings,
        extract: (messages, context) => extractor.extract(messages, {
            scopeId: context.scopeId,
            selectedMessageIds: context.selectedMessageIds,
            characterRoster: roster(),
            maxFactsPerRun: context.maxFactsPerRun,
        }),
        apply: (extraction, context) => applyCandidates(context.scopeId, extraction.records),
    });

    const retriever = new MemoryRetriever({
        tokenCounter: text => generation.countTokens(text),
    });
    const sceneContext = createSceneContext(platform, store);
    const contextInjector = new MemoryContextInjector({
        platform,
        store,
        retriever,
        getSettings,
        getSceneContext: () => sceneContext(),
        logger: log,
    });

    const avatarRegistry = new AvatarRegistry({
        assetStore: store,
        maxImageBytes: settings.ica.maxImageBytes,
        resolveNativeAvatar: character => {
            const context = sillyTavern.getContext();
            if (character?.nativeAvatarUrl) return character.nativeAvatarUrl;
            const id = character?.avatarId;
            if (!id || id === 'none') return '';
            return typeof context.getThumbnailUrl === 'function'
                ? context.getThumbnailUrl('avatar', id)
                : 'characters/' + id;
        },
    });
    const icaImporter = new IcaAssetPackageImporter({
        avatarRegistry,
        limits: { maxEntryBytes: settings.ica.maxImageBytes },
        logger: log,
    });
    const renderer = new InlineAvatarRenderer({ document, avatarRegistry, logger: log });

    const lorebook = new LorebookSyncService({
        adapter: {
            listEntries: async () => {
                const context = sillyTavern.getContext();
                if (typeof context.getWorldInfoEntries === 'function') return context.getWorldInfoEntries();
                throw new Error('This SillyTavern build does not expose a supported world-info read adapter');
            },
            upsertEntry: async entry => {
                const context = sillyTavern.getContext();
                if (typeof context.upsertWorldInfoEntry === 'function') return context.upsertWorldInfoEntry(entry);
                throw new Error('This SillyTavern build does not expose a supported world-info write adapter');
            },
            getActiveScopeId: () => platform.getActiveScope()?.id || null,
        },
        getSettings,
    });

    const context = () => sillyTavern.getContext();
    const renderIca = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id || getSettings().ica.enabled === false) {
            renderer.cleanup();
            return 0;
        }
        const snapshot = platform.getTranscriptSnapshot();
        const elements = [...document.querySelectorAll('#chat .mes')];
        return renderer.renderAll({
            scopeId: scope.id,
            messages: snapshot.messages,
            messageElements: elements,
            characters: platform.getCharacterRoster(),
            settings: getSettings().ica,
            sceneContext: await sceneContext() || {},
        });
    };

    const unsubs = [];
    const subscribe = (type, callback) => {
        if (!type) return;
        const eventSource = context().eventSource;
        if (typeof eventSource?.on !== 'function') return;
        eventSource.on(type, callback);
        unsubs.push(() => eventSource.off?.(type, callback));
    };
    const eventTypes = context().eventTypes || context().event_types || {};
    const refreshPrompt = () => void contextInjector.refresh().catch(error => log.warn('Memory prompt refresh failed', error));
    for (const key of ['MESSAGE_RECEIVED', 'MESSAGE_SENT', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'CHAT_CHANGED', 'CHAT_LOADED']) {
        subscribe(eventTypes[key], refreshPrompt);
    }
    for (const key of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'CHAT_CHANGED', 'CHAT_LOADED']) {
        subscribe(eventTypes[key], () => void renderIca().catch(error => log.warn('ICA render failed', error)));
    }
    subscribe(eventTypes.CHAT_CHANGED, () => {
        void migrateLegacyIcaSettings({
            context: context(),
            settingsRepository,
            platform,
            store,
            avatarRegistry,
        }).catch(error => log.warn('Legacy ICA migration failed', error));
    });

    let mutationFrame = null;
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => {
        if (mutationFrame !== null) return;
        mutationFrame = requestAnimationFrame(() => {
            mutationFrame = null;
            void renderIca().catch(error => log.warn('ICA observer render failed', error));
        });
    }) : null;
    const chatElement = document.querySelector('#chat');
    if (observer && chatElement) observer.observe(chatElement, { childList: true, subtree: true });

    const panel = new SettingsPanel({
        document,
        repository: settingsRepository,
        actions: {
            ingestNow: () => ingestion.ingest(),
            fullScan: () => ingestion.ingest({ forceFullScan: true }),
            wkwNow: () => wkw.run({ force: true }),
            refreshAvatars: () => renderIca(),
        },
    });
    panel.mount();
    const icaImportPanel = new IcaImportPanel({
        document,
        container: panel.root,
        importer: icaImporter,
        getScope: () => platform.getActiveScope()?.id || null,
        getCharacters: roster,
        onStatus: result => log.info('ICA photo import completed', result),
    });
    icaImportPanel.mount();

    await migrateLegacyIcaSettings({
        context: context(),
        settingsRepository,
        platform,
        store,
        avatarRegistry,
    });
    await renderIca();
    await contextInjector.refresh().catch(error => log.warn('Initial context refresh failed', error));

    let stopped = false;
    return {
        platform,
        settingsRepository,
        store,
        ingestion,
        scheduler,
        wkw,
        extractor,
        retriever,
        contextInjector,
        avatarRegistry,
        icaImporter,
        renderer,
        lorebook,
        panel,
        icaImportPanel,
        async destroy() {
            if (stopped) return;
            stopped = true;
            scheduler.stop();
            for (const unsubscribe of unsubs.splice(0)) {
                try { unsubscribe(); } catch { /* cleanup */ }
            }
            observer?.disconnect();
            if (mutationFrame !== null) cancelAnimationFrame(mutationFrame);
            renderer.cleanup();
            contextInjector.clear();
            icaImportPanel.unmount();
            panel.unmount();
            await store.close();
        },
    };
}
