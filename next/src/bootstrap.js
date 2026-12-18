/**
 * SillyTavern loads the extension-root stylesheet from manifest.json, not
 * nested module stylesheets. Load the Next presentation stylesheet explicitly.
 */
export function ensureNextStylesheet(document = globalThis.document) {
    if (!document?.head) return null;
    const stylesheetUrl = new URL('../style.css', import.meta.url);
    stylesheetUrl.searchParams.set('v', '3.0.0-dev.1');
    let link = document.getElementById('nexus-memory-next-stylesheet');
    if (!link) {
        link = document.createElement('link');
        link.id = 'nexus-memory-next-stylesheet';
        link.rel = 'stylesheet';
        document.head.appendChild(link);
    }
    if (link.href !== stylesheetUrl.href) link.href = stylesheetUrl.href;
    return link;
}

import { SettingsRepository } from './config/settings.js';
import { IndexedDbMemoryStore } from './persistence/indexeddb-memory-store.js';
import { createSillyTavernPlatformAdapter, createSillyTavernSettingsAdapter, createSillyTavernGenerationAdapter } from './platform/sillytavern/context-adapter.js';
import { GenerationProviderRegistry, StructuredMemoryExtractor } from './application/extraction/structured-memory-extractor.js';
import { IngestionService } from './application/ingestion/ingestion-service.js';
import { IngestionScheduler } from './application/ingestion/ingestion-scheduler.js';
import { DurableJobRunner } from './application/jobs/durable-job-runner.js';
import { WkwIncrementalEngine } from './application/extraction/wkw-incremental-engine.js';
import { RecordReconciler } from './application/reconciliation/record-reconciler.js';
import { EntityIdentityResolver } from './application/reconciliation/entity-identity-resolver.js';
import { MemoryRetriever } from './application/retrieval/memory-retriever.js';
import { MemoryContextInjector } from './application/retrieval/context-injector.js';
import { AvatarRegistry } from './compatibility/ica/avatar-registry.js';
import { InlineAvatarRenderer } from './compatibility/ica/inline-renderer.js';
import { IcaAssetPackageImporter } from './compatibility/ica/asset-package-importer.js';
import { LorebookSyncService } from './compatibility/lorebook/lorebook-sync-service.js';
import { createSillyTavernLorebookAdapter } from './platform/sillytavern/lorebook-adapter.js';
import { SettingsPanel } from './ui/settings-panel.js';
import { IcaImportPanel } from './ui/ica-import-panel.js';
import { MemoryDashboard } from './ui/memory-dashboard.js';
import { migrateLegacyIcaSettings } from './migration/legacy-ica-migration.js';
import { createMemoryDocument, createMemoryRecord, MemoryTypeRegistry, validateMemoryDocument } from './domain/memory-document.js';
import { SceneContextEngine } from './application/scene/scene-context-engine.js';
import { createMemoryPackage, createMemoryPackageFromScenarioNif, exportScenarioNif, previewMemoryPackage, importMemoryPackage } from './application/interchange/memory-package.js';
import { createMemoryPackageFromV1Backup, normalizeV1BackupSnapshot } from './migration/v1-backup-migration.js';
import { NextSlashCommands } from './compatibility/slash-commands.js';

function logger(enabled) {
    return {
        debug: (...args) => { if (enabled()) console.debug('[Nexus Memory]', ...args); },
        info: (...args) => { if (enabled()) console.info('[Nexus Memory]', ...args); },
        warn: (...args) => console.warn('[Nexus Memory]', ...args),
        error: (...args) => console.error('[Nexus Memory]', ...args),
    };
}

function createSceneContext(platform, store, sceneEngine, getSettings) {
    return async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id || getSettings().scene?.enabled === false) return null;
        const state = await store.loadEngineState(scope.id, 'scene-context');
        return sceneEngine.buildContext(state?.states || [], {
            characterRoster: platform.getCharacterRoster(),
            includeRemote: getSettings().scene?.includeRemote !== false,
        });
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
        if (getSettings().scene?.enabled !== false) {
            const validMessageIds = new Set(candidates.flatMap(record => (record.sourceEvidence || []).map(item => String(item.messageId || '')).filter(Boolean)));
            const states = [];
            for (const record of candidates) {
                const metadata = record?.metadata || {};
                const presence = metadata.scenePresence || metadata.presence;
                const characterId = metadata.characterId || metadata.subjectId;
                if (record?.type !== 'state' || !presence || !characterId) continue;
                try {
                    states.push(sceneEngine.createState({
                        characterId,
                        presence,
                        physicalPresence: metadata.physicalPresence === true,
                        location: metadata.location,
                        sceneId: metadata.sceneId,
                        sourceEvidence: record.sourceEvidence,
                        confidence: record.confidence,
                    }, { validMessageIds }));
                } catch (error) {
                    log.warn('Scene state rejected', { scopeId, recordId: record.id, error });
                }
            }
            if (states.length) {
                const current = await store.loadEngineState(scopeId, 'scene-context') || { version: 1, scopeId, states: [] };
                const combined = [...(Array.isArray(current.states) ? current.states : []), ...states];
                const maxStates = Math.max(1, Number(getSettings().scene?.maxTrackedStates) || 500);
                await store.saveEngineState(scopeId, 'scene-context', {
                    version: 1,
                    scopeId,
                    states: combined.slice(-maxStates),
                    updatedAt: Date.now(),
                });
            }
        }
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
    ensureNextStylesheet(document);

    const platform = createSillyTavernPlatformAdapter({ sillyTavern });
    const settingsRepository = new SettingsRepository({ adapter: createSillyTavernSettingsAdapter({ sillyTavern }) });
    await settingsRepository.load();
    const getSettings = () => settingsRepository.get();
    const log = suppliedLogger || logger(() => getSettings().general?.debugLogging === true);
    const settings = getSettings();
    const store = new IndexedDbMemoryStore({
        indexedDB,
        maxSnapshots: settings.storage.maxSnapshots,
        maxAssetBytes: settings.storage.maxAssetBytes,
        maxTotalAssetBytes: settings.storage.maxTotalAssetBytes,
    });
    await store.open();

    const generation = createSillyTavernGenerationAdapter({ sillyTavern });
    const providers = new GenerationProviderRegistry();
    // The provider ID remains stable for existing settings; the selected Connection
    // Manager profile is resolved dynamically so profile changes need no re-bootstrap.
    providers.register('active-platform', {
        generateRaw: args => {
            const config = getSettings().extraction || {};
            const mode = String(config.connectionMode || 'active-platform');
            if (mode === 'connection-manager') {
                const profileId = String(config.connectionProfileId || '').trim();
                if (!profileId) throw new Error('Select a SillyTavern Connection Manager profile in Settings before extracting.');
                return generation.generateWithConnectionProfile(profileId, args);
            }
            if (mode === 'openai-compatible' || mode === 'gemini-rest') {
                return generation.generateWithDirectBackend(config, args);
            }
            return generation.generateRaw(args);
        },
        getCapabilities: () => generation.getCapabilities(),
    });
    const extractor = new StructuredMemoryExtractor({
        providers,
        getSettings,
        tokenCounter: text => generation.countTokens(text),
    });
    const reconciler = new RecordReconciler();
    const identityResolver = new EntityIdentityResolver();
    const sceneEngine = new SceneContextEngine({
        requireEvidence: getSettings().scene?.requireEvidence !== false,
    });
    const applyCandidates = reconcileIntoStore({ store, reconciler, getSettings, logger: log });
    const roster = () => platform.getCharacterRoster();
    const canonicalEntitiesForScope = async scopeId => {
        const document = await store.loadDocument(String(scopeId || ''));
        return (document?.records || []).filter(record => record.type === 'entity' && record.lifecycle === 'active');
    };
    let dashboard = null;

    let currentManualEngine = null;
    const ingestion = new IngestionService({
        platform,
        store,
        getSettings,
        extractMessage: async (message, context) => extractor.extract([message], {
            scopeId: context.scopeId,
            canonicalEntities: await canonicalEntitiesForScope(context.scopeId),
            selectedMessageIds: [message.id],
            enabledCategories: context.enabledCategories,
            characterRoster: roster(),
        }),
        applyExtraction: async (extraction, message, context) => applyCandidates(context.scopeId, extraction.records),
        onProgress: progress => panel?.setExtractionProgress({ ...progress, engine: currentManualEngine || 'Memory scan' }),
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
    let wkwEngine = null;
    let jobRunner = null;
    const scheduler = new IngestionScheduler({
        service: ingestion,
        getSettings,
        onStatus: status => {
            log.debug('Ingestion status', status);
            if (status.state === 'completed') void dashboard?.refresh().catch(error => log.warn('Dashboard refresh failed', error));
            if (status.state === 'completed' && getSettings().lorebook?.enabled === true && getSettings().lorebook?.autoSync === true) {
                void syncLorebook({ automatic: true }).catch(error => log.warn('Automatic Lorebook sync failed', error));
            }
            if (status.state === 'completed' && wkwEngine && getSettings().wkw?.enabled !== false) {
                const scopeId = status.scopeId;
                if (jobRunner && scopeId) {
                    void jobRunner.enqueue(scopeId, 'wkw', { force: false, automatic: true })
                        .then(() => jobRunner.runAvailable(scopeId, { maxJobs: 1 }))
                        .catch(error => log.warn('Automatic WKW job failed', error));
                } else {
                    void wkwEngine.run({ automatic: true }).catch(error => log.warn('Automatic WKW extraction failed', error));
                }
            }
        },
    });

    const wkw = new WkwIncrementalEngine({
        platform,
        store,
        getSettings,
        extract: async (messages, context) => extractor.extract(messages, {
            scopeId: context.scopeId,
            canonicalEntities: await canonicalEntitiesForScope(context.scopeId),
            selectedMessageIds: context.selectedMessageIds,
            enabledCategories: ['secrets'],
            characterRoster: roster(),
            maxFactsPerRun: context.maxFactsPerRun,
        }),
        apply: (extraction, context) => applyCandidates(context.scopeId, extraction.records),
    });

    wkwEngine = wkw;
    jobRunner = new DurableJobRunner({
        store,
        getSettings,
        onStatus: status => {
            log.debug('Durable job status', status);
            if (status.state === 'completed') void dashboard?.refresh().catch(error => log.warn('Dashboard refresh failed', error));
        },
    });
    jobRunner.register('ingestion', async (payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before the queued ingestion job started');
        return ingestion.ingest({ scopeId: context.scopeId, forceFullScan: payload.forceFullScan === true });
    });
    jobRunner.register('wkw', async (payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before the queued WKW job started');
        return wkw.run({ scopeId: context.scopeId, force: payload.force === true, automatic: payload.automatic === true });
    });

    jobRunner.register('recap', async (_payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before recap generation started');
        const snapshot = platform.getTranscriptSnapshot();
        const ids = snapshot.messages.map(message => String(message.id));
        if (!ids.length) throw new Error('There are no chat messages to summarize');
        const extraction = await extractor.extract(snapshot.messages, {
            scopeId: context.scopeId,
            canonicalEntities: await canonicalEntitiesForScope(context.scopeId),
            selectedMessageIds: ids,
            enabledCategories: ['recaps'],
            characterRoster: roster(),
        });
        const stats = await applyCandidates(context.scopeId, extraction.records);
        await dashboard?.refresh();
        return { generated: extraction.records.filter(record => record.type === 'recap').length, stats, warnings: extraction.warnings };
    });
    jobRunner.register('chapter-merge', async (payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before chapter merging started');
        const ids = [...new Set((Array.isArray(payload.recordIds) ? payload.recordIds : []).map(String))];
        if (ids.length < 2) throw new Error('Select at least two chapter record IDs to merge');
        const document = await loadOrCreateDocument(store, context.scopeId);
        const selected = ids.map(id => document.records.find(record => record.id === id));
        if (selected.some(record => !record || record.type !== 'chapter' || record.lifecycle !== 'active')) {
            throw new Error('Every selected record must be an active chapter in the current story');
        }
        const chapters = selected.sort((a, b) => Number(a.sequence ?? 0) - Number(b.sequence ?? 0));
        const primary = chapters[0];
        const evidence = new Map();
        for (const chapter of chapters) for (const item of chapter.sourceEvidence || []) evidence.set(JSON.stringify(item), item);
        primary.content = chapters.map(chapter => String(chapter.content ?? chapter.summary ?? '')).filter(Boolean).join('\\n\\n');
        primary.sourceEvidence = [...evidence.values()];
        primary.metadata = { ...(primary.metadata || {}), chapterMerge: { mergedRecordIds: ids, mergedAt: Date.now() } };
        primary.revision = Math.max(1, Number(primary.revision) || 1) + 1;
        primary.updatedAt = Date.now();
        for (const chapter of chapters.slice(1)) {
            chapter.lifecycle = 'archived';
            chapter.metadata = { ...(chapter.metadata || {}), mergedInto: primary.id };
            chapter.revision = Math.max(1, Number(chapter.revision) || 1) + 1;
            chapter.updatedAt = Date.now();
        }
        document.revision += 1;
        document.updatedAt = Date.now();
        await store.saveDocument(context.scopeId, document, { revision: document.revision, snapshot: true });
        await dashboard?.refresh();
        return { merged: chapters.length - 1, primaryRecordId: primary.id, preservedEvidence: primary.sourceEvidence.length };
    });
    const runDurableJob = async (type, payload = {}) => {
        const scopeId = platform.getActiveScope()?.id;
        if (!scopeId) throw new Error('Open a chat before starting a memory job');
        const queued = await jobRunner.enqueue(scopeId, type, payload);
        const results = await jobRunner.runAvailable(scopeId);
        const completed = results.find(item => item.job.id === queued.id);
        if (!completed) throw new Error('The queued memory job could not be started');
        if (completed.error) throw completed.error;
        if (type === 'ingestion') {
            const result = completed.result || {};
            const extracted = Number(result.added || 0) + Number(result.edited || 0);
            const failures = Array.isArray(result.failed) ? result.failed.length : 0;
            const deferred = Number(result.deferred || 0);
            return { ...result, summary: 'Memory scan finished: ' + extracted + ' messages extracted'
                + (failures ? ', ' + failures + ' failed' : '')
                + (deferred ? ', ' + deferred + ' deferred' : '') + '.' };
        }
        return completed.result;
    };
    const syncSchedulerState = current => {
        if (current.general?.enabled !== false && current.general?.startupMode !== 'manual') {
            scheduler.start(platform);
            platform.start();
        } else {
            scheduler.stop();
            platform.stop();
        }
    };
    syncSchedulerState(getSettings());

    const retriever = new MemoryRetriever({
        tokenCounter: text => generation.countTokens(text),
    });
    const sceneContext = createSceneContext(platform, store, sceneEngine, getSettings);
    const contextInjector = new MemoryContextInjector({
        platform,
        store,
        retriever,
        getSettings,
        getSceneContext: () => sceneContext(),
        getContext: () => sillyTavern.getContext(),
        logger: log,
    });

    const avatarRegistry = new AvatarRegistry({
        assetStore: store,
        maxImageBytes: settings.ica.maxImageBytes,
        allowRemoteUrls: settings.ica.allowRemoteImages === true,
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
        limits: {
            maxArchiveBytes: settings.ica.maxArchiveBytes,
            maxEntryBytes: settings.ica.maxImageBytes,
            maxEntries: settings.ica.maxZipEntries,
            maxTotalUncompressedBytes: settings.ica.maxTotalUncompressedBytes,
            maxMetadataBytes: settings.ica.maxMetadataBytes,
        },
        logger: log,
    });
    const renderer = new InlineAvatarRenderer({ document, avatarRegistry, logger: log });
    const unsubscribeSettings = settingsRepository.subscribe(next => {
        syncSchedulerState(next);
        store.maxSnapshots = next.storage.maxSnapshots;
        store.maxAssetBytes = next.storage.maxAssetBytes;
        store.maxTotalAssetBytes = next.storage.maxTotalAssetBytes;
        avatarRegistry.maxImageBytes = next.ica.maxImageBytes;
        avatarRegistry.allowRemoteUrls = next.ica.allowRemoteImages === true;
        Object.assign(icaImporter.limits, {
            maxArchiveBytes: next.ica.maxArchiveBytes,
            maxEntryBytes: next.ica.maxImageBytes,
            maxEntries: next.ica.maxZipEntries,
            maxTotalUncompressedBytes: next.ica.maxTotalUncompressedBytes,
            maxMetadataBytes: next.ica.maxMetadataBytes,
        });
        sceneEngine.requireEvidence = next.scene.requireEvidence !== false;
    });

    const lorebook = new LorebookSyncService({
        adapter: createSillyTavernLorebookAdapter({ sillyTavern, getSettings }),
        getSettings,
        onImport: async (nextDocument, scopeId) => {
            await store.saveDocument(scopeId, nextDocument, { revision: nextDocument.revision, snapshot: true });
            await dashboard?.refresh();
            await contextInjector.refresh();
        },
    });

    const context = () => sillyTavern.getContext();
    const renderIca = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id || getSettings().general?.enabled === false || getSettings().ica.enabled === false) {
            renderer.cleanup();
            return 0;
        }
        const snapshot = platform.getTranscriptSnapshot();
        const elements = [...document.querySelectorAll('#chat .mes')];
        const nativeRoster = platform.getCharacterRoster();
        const storyCharacters = Object.entries(getSettings().ica?.characters || {}).map(([key, value]) => ({
            id: String(value?.id || 'story:' + key),
            name: String(value?.name || key.replace(/[-_]+/g, ' ')),
            aliases: Array.isArray(value?.customNames) ? value.customNames : [],
            customNames: Array.isArray(value?.customNames) ? value.customNames : [],
            enabled: value?.enabled !== false,
            nameMatch: value?.nameMatch || undefined,
            variantMode: value?.variantMode || 'default',
            avatarMode: 'mapped',
        }));
        const byName = new Map(nativeRoster.map(character => [character.name.normalize('NFKC').toLocaleLowerCase(), character]));
        for (const character of storyCharacters) {
            const key = character.name.normalize('NFKC').toLocaleLowerCase();
            byName.set(key, { ...(byName.get(key) || {}), ...character });
        }
        return renderer.renderAll({
            scopeId: scope.id,
            messages: snapshot.messages,
            messageElements: elements,
            characters: [...byName.values()],
            settings: getSettings().ica,
            sceneContext: await sceneContext() || {},
        });
    };

    const unsubscribeIcaSettings = settingsRepository.subscribe(() => {
        void renderIca().catch(error => log.warn('ICA settings refresh failed', error));
    });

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
        void dashboard?.refresh().catch(error => log.warn('Memory dashboard refresh failed', error));
        void migrateLegacyIcaSettings({
            context: context(),
            settingsRepository,
            platform,
            store,
            avatarRegistry,
        }).then(() => icaImportPanel?.refreshSavedPortraits?.())
            .catch(error => log.warn('Legacy ICA migration or portrait refresh failed', error));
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

    const syncLorebook = async ({ automatic = false } = {}) => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before syncing the lorebook');
        const doc = await loadOrCreateDocument(store, scope.id);
        const preview = await lorebook.preview(doc, { scopeId: scope.id });
        if (preview.disabled) throw new Error('Lorebook synchronization is disabled in settings');
        if (preview.unsupported) throw new Error(preview.warnings?.join(' ') || 'This lorebook sync mode is not supported');
        if (automatic && getSettings().lorebook?.autoSync !== true) return { skipped: true, reason: 'Automatic Lorebook sync is disabled' };
        const summary = 'Lorebook: ' + preview.bookName
            + '\nChanges: ' + preview.actions.length
            + '\nDeletions: ' + Number(preview.deletions || 0)
            + '\nConflicts requiring direction choice: ' + (preview.conflicts?.length || 0)
            + '\nUnchanged: ' + preview.unchanged + '\n\nApply safe changes?';
        if (!automatic && (typeof globalThis.confirm !== 'function' || !globalThis.confirm(summary))) return { cancelled: true, preview };
        const result = await lorebook.apply(preview, { confirmed: true });
        return {
            ...result,
            summary: 'Lorebook sync completed: ' + result.written + ' written, '
                + result.deleted + ' deleted, ' + result.conflicts + ' conflicts left unresolved.',
        };
    };

    const exportMemory = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before exporting memory');
        const memory = await loadOrCreateDocument(store, scope.id);
        const assets = await store.listAssets(scope.id);
        const pkg = createMemoryPackage(memory, {
            assets,
            includeAssets: getSettings().interchange?.includeAssets === true,
            maxAssetBytes: getSettings().ica?.maxImageBytes,
            sourceLabel: 'Nexus Memory export',
        });
        const serialized = JSON.stringify(pkg);
        const blob = new Blob([serialized], { type: 'application/json' });
        const packageLimit = getSettings().interchange?.maxPackageBytes || 134217728;
        if (blob.size > packageLimit) throw new RangeError('Export package exceeds the configured file size limit; disable asset inclusion or raise the limit');
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'nexus-memory-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        anchor.click();
        URL.revokeObjectURL(url);
        return { records: pkg.payload.records.length, assets: pkg.payload.assets.length, warnings: pkg.warnings };
    };

    const exportNif = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before exporting a NIF backup');
        const memory = await loadOrCreateDocument(store, scope.id);
        const nif = exportScenarioNif(memory, { now: Date.now() });
        const blob = new Blob([JSON.stringify(nif, null, 2)], { type: 'application/json' });
        const packageLimit = getSettings().interchange?.maxPackageBytes || 134217728;
        if (blob.size > packageLimit) throw new RangeError('NIF export exceeds the configured file size limit');
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'nexus-memory-' + new Date().toISOString().replace(/[:.]/g, '-') + '.nif.json';
        anchor.click();
        URL.revokeObjectURL(url);
        return { records: nif.document.records.length, format: nif.format, checksum: nif.checksum };
    };

    const importMemory = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before importing a package or backup');
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zip,.json,.nif.json,application/json,application/zip';
        const filePromise = new Promise(resolve => {
            input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
            input.addEventListener('cancel', () => resolve(null), { once: true });
        });
        input.click();
        const file = await filePromise;
        if (!file) return { cancelled: true };
        const packageLimit = getSettings().interchange?.maxPackageBytes || 134217728;
        if (file.size > packageLimit) throw new RangeError('Import file exceeds the configured size limit');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
        const destination = await loadOrCreateDocument(store, scope.id);
        const configuredMode = getSettings().interchange?.defaultImportMode || 'merge';
        const chooseMode = () => {
            const choice = typeof globalThis.prompt === 'function'
                ? globalThis.prompt('Choose memory import mode: merge or replace', configuredMode)
                : configuredMode;
            if (!choice) return null;
            const mode = String(choice).trim().toLowerCase();
            if (!['merge', 'replace'].includes(mode)) throw new TypeError('Import mode must be merge or replace');
            return mode;
        };
        const packageFromLegacyRecords = (raw, sourceLabel) => {
            const records = Array.isArray(raw?.records) ? raw.records
                : (Array.isArray(raw?.memories) ? raw.memories
                    : (Array.isArray(raw?.data?.records) ? raw.data.records
                        : (Array.isArray(raw?.backup?.records) ? raw.backup.records : null)));
            if (!records) return null;
            const staging = createMemoryDocument({ kind: 'story', id: 'import-staging' });
            const typeRegistry = new MemoryTypeRegistry();
            const warnings = [];
            for (const item of records) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    warnings.push('Skipped a malformed legacy memory record');
                    continue;
                }
                try {
                    const content = item.content ?? item.description ?? item.statement ?? item.value ?? item.claim ?? '';
                    const evidence = Array.isArray(item.sourceEvidence) ? item.sourceEvidence : [];
                    const sourceEvidence = evidence.map(entry => ({
                        kind: ['direct_statement', 'observed_event', 'inference', 'speculation', 'rumour', 'user_confirmed_canon'].includes(entry?.kind) ? entry.kind : 'direct_statement',
                        excerpt: String(entry?.excerpt || ''),
                        custom: true,
                        metadata: entry?.metadata && typeof entry.metadata === 'object' ? entry.metadata : {},
                    }));
                    if (!sourceEvidence.length && String(content).trim()) sourceEvidence.push({
                        kind: 'direct_statement', excerpt: String(content).slice(0, 2000), metadata: { source: 'Legacy memory backup' },
                    });
                    const record = createMemoryRecord({
                        id: String(item.id || item.recordId || '').trim() || undefined,
                        type: typeRegistry.has(String(item.type || item.category || 'fact').toLowerCase()) ? String(item.type || item.category || 'fact').toLowerCase() : 'fact',
                        title: String(item.title || item.name || item.label || item.id || 'Imported memory').slice(0, 500),
                        content,
                        sourceEvidence,
                        confidence: item.confidence ?? 1,
                        lifecycle: item.lifecycle?.status || item.lifecycle || 'active',
                        temporalValidity: item.temporalValidity || {},
                        protection: item.protection || {},
                        knowledge: item.knowledge || {},
                        metadata: { ...(item.metadata || {}), importedFrom: 'Legacy memory backup' },
                        extensions: item.extensions || {},
                    }, staging.scope);
                    staging.records.push(record);
                } catch (error) {
                    warnings.push('Skipped legacy record: ' + String(error?.message || error));
                }
            }
            if (!staging.records.length && records.length) throw new TypeError('Legacy backup contains no compatible memory records');
            const result = createMemoryPackage(staging, { sourceLabel });
            result.warnings = [...(result.warnings || []), ...warnings];
            const { checksum: ignored, warnings: ignoredWarnings, ...unsigned } = result;
            let hash = 2166136261;
            const text = JSON.stringify(unsigned);
            for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
            result.checksum = (hash >>> 0).toString(16).padStart(8, '0');
            return result;
        };
        const parseJson = data => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
        const detectJsonPayload = (raw, sourceLabel) => {
            if (raw?.format === 'nexus-memory-package' && raw?.payload) return { pkg: raw, label: sourceLabel };
            const nifFormat = String(raw?.format || raw?.nifFormat || '');
            if (['nexus-interchange', 'NIF', 'nif', 'nexus-nif'].includes(nifFormat)) {
                // Pass the original NIF object through unchanged. Its checksum
                // covers the original document structure; normalizing document.records
                // before validation invalidates otherwise-valid root-level-record NIFs.
                return { pkg: createMemoryPackageFromScenarioNif(raw, { sourceLabel }), label: sourceLabel };
            }
            if (normalizeV1BackupSnapshot(raw)) {
                const v1Backup = createMemoryPackageFromV1Backup(raw, {
                    scope: { kind: 'story', id: 'v1-import-staging' }, sourceLabel,
                });
                return { pkg: v1Backup, label: sourceLabel };
            }
            const legacy = packageFromLegacyRecords(raw, sourceLabel);
            if (legacy) return { pkg: legacy, label: sourceLabel };
            return null;
        };
        let pkg = null;
        let packageName = file.name;
        let scenarioPackage = false;
        let portraitEntries = [];
        if (isZip) {
            const zipEntries = await icaImporter.inspectPackageZip(bytes);
            const byPath = new Map(zipEntries.map(entry => [entry.name.replace(/\\/g, '/').replace(/^\.?\//, ''), entry]));
            const parsedJson = [];
            for (const entry of zipEntries.filter(entry => /\.json$/i.test(entry.name))) {
                try { parsedJson.push({ entry, value: parseJson(entry.data) }); } catch { /* optional non-JSON entries are ignored */ }
            }
            // Scenario Importer has emitted two v2 package-manifest shapes:
            // the original array-based scenario-importer-package and the
            // nexus-memory-ica-package manifest whose files are named paths.
            // Recognise both; do not rely solely on the embedded NIF filename.
            // Keep the root package manifest and nested ICA manifest distinct. The
            // root manifest is the package inventory; the ICA manifest describes
            // portrait assets. ZIP entry order must not decide which inventory wins.
            const scenarioManifests = parsedJson.filter(item => item.value && typeof item.value === 'object'
                && ['scenario-importer-package', 'nexus-memory-ica-package'].includes(item.value.format)
                && (Array.isArray(item.value.files) || (item.value.files && typeof item.value.files === 'object')));
            const scenarioManifest = scenarioManifests.find(item => item.value.format === 'scenario-importer-package')
                || scenarioManifests.find(item => item.value.format === 'nexus-memory-ica-package');
            const manifest = scenarioManifest?.value || null;
            if (scenarioManifests.length) {
                scenarioPackage = true;
                packageName = String(manifest?.scenario?.name || file.name);
            }
            // Merge both supported manifest inventories. The root array is
            // authoritative for package contents, while the ICA object may
            // provide an additional NIF path in older/newer package variants.
            const manifestFiles = scenarioManifests.flatMap(({ value }) => Array.isArray(value.files) ? value.files
                : Object.entries(value.files || {}).map(([key, path]) => ({ path, kind: key })));
            const declaredNif = manifestFiles.filter(item => item && typeof item.path === 'string'
                && (/nif/i.test(String(item.kind || '')) || /\.nif\.json$/i.test(item.path)));
            const nifCandidates = [
                ...declaredNif.map(item => byPath.get(item.path.replace(/\\/g, '/').replace(/^\.?\//, ''))).filter(Boolean),
                ...zipEntries.filter(entry => /\.nif\.json$/i.test(entry.name)),
                ...parsedJson.filter(item => ['nexus-interchange', 'NIF', 'nif', 'nexus-nif'].includes(String(item.value?.format || item.value?.nifFormat || '')) && (Array.isArray(item.value?.document?.records) || Array.isArray(item.value?.records))).map(item => item.entry),
            ];
            const nifEntry = [...new Map(nifCandidates.map(entry => [entry.name, entry])).values()][0];
            if (nifEntry) {
                const detectedNif = detectJsonPayload(parseJson(nifEntry.data), packageName);
                if (!detectedNif) throw new TypeError('ZIP contains an unsupported NIF payload');
                pkg = detectedNif.pkg;
            } else {
                const embeddedPackage = parsedJson.find(item => item.value?.format === 'nexus-memory-package' && item.value?.payload);
                if (embeddedPackage) pkg = embeddedPackage.value;
            }
            portraitEntries = await icaImporter.previewZip(bytes, roster());
            if (!pkg && !portraitEntries.length) throw new TypeError('ZIP does not contain a supported memory backup or character portrait assets');
        } else {
            const raw = parseJson(bytes);
            const detected = detectJsonPayload(raw, file.name);
            if (!detected) throw new TypeError('Unrecognized JSON file. Expected a Nexus Memory backup, NIF document, or supported legacy memory-record export.');
            pkg = detected.pkg;
        }
        const mode = pkg ? chooseMode() : 'merge';
        if (pkg && !mode) return { cancelled: true };
        const preview = pkg ? previewMemoryPackage(pkg, destination, { mode }) : null;
        const memorySummary = pkg
            ? 'Records in file: ' + preview.sourceRecords + '\nNew records: ' + preview.newRecords
                + '\nID collisions: ' + preview.idConflicts.length + '\nImport mode: ' + mode
            : null;
        const performImport = async assignments => {
            const activeScope = platform.getActiveScope();
            if (!activeScope?.id || activeScope.id !== scope.id) throw new Error('Active chat changed; import cancelled to protect story scope');
            let memoryResult = { added: [], conflicts: [], warnings: [] };
            let persistedDocument = await loadOrCreateDocument(store, scope.id);
            if (pkg) {
                memoryResult = importMemoryPackage(pkg, destination, { mode });
                if (scenarioPackage) {
                    memoryResult.document.extensions = {
                        ...memoryResult.document.extensions,
                        scenarioImporter: {
                            ...(memoryResult.document.extensions.scenarioImporter || {}),
                            packageName,
                            importedAt: Date.now(),
                            packageMetadata: pkg.payload.scenarioImporter || {},
                        },
                    };
                }
                await store.saveDocument(scope.id, memoryResult.document, { revision: memoryResult.document.revision, snapshot: true });
                persistedDocument = await store.loadDocument(scope.id);
                if (!persistedDocument
                    || persistedDocument.scope?.id !== scope.id
                    || persistedDocument.revision !== memoryResult.document.revision
                    || persistedDocument.records.length !== memoryResult.document.records.length
                    || persistedDocument.records.some((record, index) => record.id !== memoryResult.document.records[index]?.id)) {
                    throw new Error('Memory import persistence verification failed; the library was not refreshed.');
                }
            }
            let assetsImported = 0;
            let rejectedAssets = 0;
            if (isZip && portraitEntries.length) {
                const imported = await icaImporter.importZip(scope.id, bytes, Array.isArray(assignments) ? assignments : [], roster(), { selectedOnly: true });
                assetsImported = imported.imported;
                rejectedAssets = imported.results.filter(item => item.status !== 'imported').length;
                if (rejectedAssets) log.warn('Some ICA portrait assets were skipped or rejected', imported.results.filter(item => item.status !== 'imported'));
            }
            await dashboard?.refresh();
            await icaImportPanel?.refreshSavedPortraits?.();
            await contextInjector.refresh();
            const recordsImported = memoryResult.added.length;
            const summary = 'Imported ' + recordsImported + ' memory records and ' + assetsImported + ' character portraits.';
            panel?.setStatus(summary);
            return {
                added: recordsImported,
                conflicts: memoryResult.conflicts.length,
                warnings: [...(memoryResult.warnings || []), ...(pkg?.warnings || [])],
                assetsImported,
                rejectedAssets,
                scenarioPackage,
                persistedRecords: persistedDocument.records.length,
                summary,
            };
        };
        if (isZip && portraitEntries.length) {
            await icaImportPanel.openMasterZipPreview({
                bytes,
                entries: portraitEntries,
                memorySummary,
                onImport: performImport,
            });
            return { previewReady: true, memoryRecords: preview?.sourceRecords || 0, portraits: portraitEntries.length, summary: 'Package preview ready.' };
        }
        const confirmation = (scenarioPackage ? 'Scenario Importer package preview' : 'Memory backup preview')
            + '\nSource: ' + packageName
            + '\nMode: ' + mode
            + '\nRecords: ' + preview.sourceRecords
            + '\nNew records: ' + preview.newRecords
            + '\nID collisions: ' + preview.idConflicts.length
            + '\n\nContinue?';
        if (typeof globalThis.confirm !== 'function' || !globalThis.confirm(confirmation)) return { cancelled: true, preview };
        return performImport([]);
    };

    const refreshAfterWorkspaceClear = async () => {
        contextInjector.clear();
        await dashboard?.refresh();
        await icaImportPanel?.refreshSavedPortraits?.();
        await renderIca();
        await contextInjector.refresh().catch(error => log.warn('Context refresh after data reset failed', error));
    };
    const clearCurrentChat = async () => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before clearing its Nexus Memory data');
        const confirmed = typeof globalThis.confirm === 'function'
            && globalThis.confirm('Permanently clear all Nexus Memory records, ICA portraits, snapshots and queued jobs for the currently open chat? Other chats and extension settings will be kept.');
        if (!confirmed) return { cancelled: true, summary: 'Clear current chat cancelled.' };
        scheduler.stop();
        const result = await store.clearWorkspaceData({ scopeId: scope.id });
        syncSchedulerState(getSettings());
        await refreshAfterWorkspaceClear();
        return {
            ...result,
            summary: 'Cleared current chat: ' + result.counts.documents + ' memory documents, '
                + result.counts.assets + ' ICA assets, ' + result.counts.snapshots + ' snapshots and '
                + result.counts.jobs + ' jobs. Extension settings were kept.',
        };
    };
    const clearAllStories = async () => {
        const confirmed = typeof globalThis.confirm === 'function'
            && globalThis.confirm('DANGER: This will permanently delete Nexus Memory data for EVERY chat, including memory documents, ICA portraits, snapshots, jobs and stored engine metadata. Extension settings and SillyTavern chat transcripts will NOT be deleted. Continue?');
        if (!confirmed) return { cancelled: true, summary: 'Clear all stories cancelled.' };
        const phrase = typeof globalThis.prompt === 'function'
            ? globalThis.prompt('To confirm permanent deletion, type CLEAR ALL STORIES exactly.')
            : null;
        if (phrase !== 'CLEAR ALL STORIES') return { cancelled: true, summary: 'Confirmation phrase did not match; no data was deleted.' };
        scheduler.stop();
        const result = await store.clearWorkspaceData();
        syncSchedulerState(getSettings());
        await refreshAfterWorkspaceClear();
        return {
            ...result,
            summary: 'Cleared all stories: ' + result.scopeCount + ' chat scopes, '
                + result.counts.documents + ' memory documents, ' + result.counts.assets
                + ' ICA assets, ' + result.counts.snapshots + ' snapshots, '
                + result.counts.jobs + ' jobs and ' + result.counts.metadata
                + ' metadata entries. Extension settings and chat transcripts were kept.',
        };
    };

    const runManualExtraction = async ({ engines = [], selection = {} } = {}) => {
        const scope = platform.getActiveScope();
        if (!scope?.id) throw new Error('Open a chat before manual extraction');
        const messages = platform.getTranscriptSnapshot().messages || [];
        let selected = [];
        if (selection.mode === 'first') selected = messages.slice(0, Math.max(0, Math.trunc(Number(selection.count) || 0)));
        else if (selection.mode === 'last') selected = messages.slice(-Math.max(0, Math.trunc(Number(selection.count) || 0)));
        else if (selection.mode === 'custom') {
            const first = Math.max(1, Math.trunc(Number(selection.start) || 1));
            const last = Math.min(messages.length, Math.trunc(Number(selection.end) || 0));
            selected = last >= first ? messages.slice(first - 1, last) : [];
        }
        const ids = selected.map(message => message.id);
        if (!ids.length) throw new Error('The selected message range is empty');
        const chosen = [...new Set(engines.map(String))];
        const valid = new Set(['dynamicWiki','characterStates','wkw']);
        if (!chosen.length || chosen.some(item => !valid.has(item))) throw new TypeError('Choose valid extraction engines');
        const categoryMap = {
            dynamicWiki: ['entities','facts','events','relationships','rules','chapters','recaps'],
            characterStates: ['characterStates'],
        };
        const results = {};
        let completedWork = 0;
        let failedWork = 0;
        let skippedWork = 0;
        let recordsExtracted = 0;
        let recordsCreated = 0;
        let recordsMerged = 0;
        let emptyExtractions = 0;
        const totalWork = ids.length * chosen.length;
        for (const engine of chosen) {
            currentManualEngine = engine;
            let engineCompleted = 0;
            let engineFailed = 0;
            let engineSkipped = 0;
            try {
                if (engine === 'wkw') {
                    let processed = 0; let result = null;
                    const maxPasses = Math.ceil(ids.length / Math.max(1, Number(getSettings().wkw?.batchSize) || 4)) + 1;
                    for (let pass = 0; pass < maxPasses; pass += 1) {
                        result = await wkw.run({ scopeId: scope.id, force: true, selectedMessageIds: ids });
                        if (!result?.processed) break;
                        processed += result.processed;
                        panel?.setExtractionProgress({ state:'running', engine, completed:processed, attempted:processed, total:ids.length, failed:0 });
                        if (!result.backlog) break;
                    }
                    results[engine] = { processed, result };
                    recordsExtracted += Math.max(0, Number(result?.recordsExtracted) || 0);
                    recordsCreated += Math.max(0, Number(result?.recordsCreated) || 0);
                    recordsMerged += Math.max(0, Number(result?.recordsMerged) || 0);
                    emptyExtractions += Math.max(0, Number(result?.emptyExtractions) || 0);
                    engineCompleted = Math.min(ids.length, processed);
                    engineSkipped = Math.max(0, ids.length - engineCompleted);
                } else {
                    const result = await ingestion.ingest({ scopeId:scope.id, selectedMessageIds:ids, enabledCategories:categoryMap[engine] });
                    results[engine] = result;
                    recordsExtracted += Math.max(0, Number(result.recordsExtracted) || 0);
                    recordsCreated += Math.max(0, Number(result.recordsCreated) || 0);
                    recordsMerged += Math.max(0, Number(result.recordsMerged) || 0);
                    emptyExtractions += Math.max(0, Number(result.emptyExtractions) || 0);
                    engineCompleted = Math.min(ids.length, Number(result.added || 0) + Number(result.edited || 0));
                    engineFailed = Math.min(ids.length - engineCompleted, Array.isArray(result.failed) ? result.failed.length : 0);
                    results[engine].failureReasons = (Array.isArray(result.failed) ? result.failed : []).map(item => ({ messageId: item.id, stage: item.stage, reason: item.message }));
                    engineSkipped = Math.max(0, ids.length - engineCompleted - engineFailed);
                }
            } catch (error) {
                results[engine] = { error:String(error?.message || error) };
                engineFailed = ids.length;
            }
            completedWork += engineCompleted;
            failedWork += engineFailed;
            skippedWork += engineSkipped;
            panel?.setExtractionProgress({
                state: 'running', engine,
                completed: completedWork,
                attempted: Math.min(totalWork, completedWork + failedWork + skippedWork),
                total: totalWork, failed: failedWork, skipped: skippedWork,
                recordsExtracted, recordsCreated, recordsMerged, emptyExtractions,
            });
        }
        currentManualEngine = null;
        const labels = { dynamicWiki:'Dynamic Wiki', characterStates:'Character States', wkw:'WKW' };
        const summaries = chosen.map(engine => {
            const result = results[engine] || {};
            if (result.error) return labels[engine] + ': failed (' + result.error + ')';
            const count = engine === 'wkw' ? Number(result.processed || 0) : Number(result.added || 0) + Number(result.edited || 0);
            const failed = Array.isArray(result.failed) ? result.failed.length : 0;
            const reasons = Array.isArray(result.failureReasons) ? result.failureReasons : (Array.isArray(result.failed) ? result.failed : []).map(item => ({ messageId: item.id, stage: item.stage, reason: item.message }));
            const detail = reasons.length ? ' — ' + reasons.map(item => [item.messageId ? 'message ' + item.messageId : '', item.stage || '', item.reason || 'Unknown failure'].filter(Boolean).join(' / ')).join('; ') : '';
            const recordDetail = engine === 'wkw' ? '' : '; ' + Number(result.recordsExtracted || 0) + ' records returned, '
                + Number(result.recordsCreated || 0) + ' created, ' + Number(result.recordsMerged || 0) + ' merged'
                + (Number(result.emptyExtractions || 0) ? '; ' + Number(result.emptyExtractions) + ' messages produced no records' : '');
            return labels[engine] + ': ' + count + ' messages processed' + recordDetail + (failed ? ', ' + failed + ' failed' + detail : '');
        });
        const failedEngines = chosen.filter(engine => results[engine]?.error || results[engine]?.failed?.length);
        panel?.setExtractionProgress({
            state: failedEngines.length || failedWork ? 'completed-with-errors' : 'completed',
            engine: 'Manual extraction',
            completed: completedWork,
            attempted: Math.min(totalWork, completedWork + failedWork + skippedWork),
            total: totalWork,
            failed: failedWork,
            skipped: skippedWork,
            recordsExtracted, recordsCreated, recordsMerged, emptyExtractions,
            failureReasons: chosen.flatMap(engine => {
                const result = results[engine] || {};
                if (result.error) return [{ engine, reason: result.error }];
                return (Array.isArray(result.failed) ? result.failed : []).map(item => ({
                    engine, messageId: item.id, stage: item.stage, reason: item.message,
                }));
            }),
        });
        return { results, summary:'Manual extraction finished. ' + summaries.join('; ') + '.' };
    };

    const panel = new SettingsPanel({
        document,
        repository: settingsRepository,
        getTranscriptCount: () => platform.getTranscriptSnapshot().messages.length,
        getConnectionProfiles: () => generation.getConnectionProfiles(),
        actions: {
            testConnection: () => generation.testConfiguredConnection(getSettings().extraction || {}),
            manualExtraction: runManualExtraction,
            generateRecap: () => runDurableJob('recap'),
            mergeChapters: async () => {
                const raw = typeof globalThis.prompt === 'function'
                    ? globalThis.prompt('Enter at least two chapter record IDs separated by commas') : '';
                if (!raw) return { cancelled: true };
                const recordIds = String(raw).split(',').map(value => value.trim()).filter(Boolean);
                return runDurableJob('chapter-merge', { recordIds });
            },
            indexMemory: () => runDurableJob('indexing'),
            inspectJobs: async () => {
                const scopeId = platform.getActiveScope()?.id;
                if (!scopeId) throw new Error('Open a chat before inspecting memory jobs');
                const jobs = await store.listJobs(scopeId, { limit: 20 });
                return { summary: jobs.length ? jobs.map(job => job.type + ': ' + job.status + ' (' + job.id + ')').join(' · ') : 'No recent memory jobs.' };
            },
            cancelJob: async () => {
                const scopeId = platform.getActiveScope()?.id;
                if (!scopeId) throw new Error('Open a chat before cancelling a memory job');
                const id = typeof globalThis.prompt === 'function' ? globalThis.prompt('Enter the memory job ID to cancel') : '';
                if (!id) return { cancelled: true };
                const result = await jobRunner.cancel(scopeId, String(id).trim());
                if (!result) throw new Error('No active job with that ID was found');
                return { summary: 'Cancelled memory job ' + id + '.' };
            },
            ingestNow: () => runDurableJob('ingestion', { forceFullScan: false }),
            fullScan: () => runDurableJob('ingestion', { forceFullScan: true }),
            wkwNow: () => runDurableJob('wkw', { force: true }),
            refreshAvatars: () => renderIca(),
            exportMemory,
            exportNif,
            importMemory,
            syncLorebook,
            clearCurrentChat,
            clearAllStories,
        },
    });
    panel.mount();
    const icaImportPanel = new IcaImportPanel({
        document,
        container: panel.getTabContainer('portraits'),
        importer: icaImporter,
        getScope: () => platform.getActiveScope()?.id || null,
        getCharacters: () => {
            const native = roster();
            const custom = Object.entries(getSettings().ica?.characters || {}).map(([key, value]) => ({
                id: String(value?.id || 'story:' + key), name: String(value?.name || key.replace(/[-_]+/g, ' ')),
            }));
            return [...native, ...custom.filter(item => !native.some(existing => existing.name.normalize('NFKC').toLocaleLowerCase() === item.name.normalize('NFKC').toLocaleLowerCase()))];
        },
        settingsRepository,
        onStatus: result => log.info('ICA photo import completed', result),
        onProgress: progress => panel.setOperationProgress(progress),
        onMasterImport: () => panel.actions.importMemory(),
    });
    icaImportPanel.mount();
    dashboard = new MemoryDashboard({
        document,
        container: panel.getTabContainer('memories'),
        store,
        getScope: () => platform.getActiveScope()?.id || null,
        getSettings,
        identityResolver,
        runReconciliation: () => runDurableJob('reconciliation'),
        onStatus: status => {
            log.debug('Memory dashboard action', status);
            panel?.setOperationProgress({
                state: status.error ? 'failed' : status.state || 'completed',
                operation: 'Reconciliation', completed: status.error ? 0 : 1,
                attempted: 1, total: 1, failed: status.error ? 1 : 0, unit: 'steps',
                detail: status.error ? String(status.error) : 'Reconciliation completed.',
            });
        },
        onStats: stats => panel.setOverviewStats(stats),
    });
    dashboard.mount();
    jobRunner.register('reconciliation', async (_payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before reconciliation started');
        return dashboard._reconcileDuplicateEntities();
    });
    jobRunner.register('view-refresh', async (_payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before view refresh started');
        await dashboard.refresh();
        return { refreshed: true, scopeId: context.scopeId };
    });
    jobRunner.register('maintenance', async (_payload, context) => {
        const settings = getSettings().jobs || {};
        const pruned = await store.pruneCompletedJobs(context.scopeId, Math.max(0, Math.trunc(Number(settings.maxCompletedJobs) || 200)));
        return { pruned, scopeId: context.scopeId };
    });
    jobRunner.register('indexing', async (_payload, context) => {
        if (platform.getActiveScope()?.id !== context.scopeId) throw new Error('Active story changed before search indexing started');
        const document = await loadOrCreateDocument(store, context.scopeId);
        const result = retriever.buildIndex(document, context.scopeId);
        await store.saveEngineState(context.scopeId, 'memory-search-index', {
            version: 1,
            ...result,
            documentRevision: document.revision,
        });
        return {
            ...result,
            summary: 'Search index rebuilt: ' + result.recordsIndexed + ' records and ' + result.termsIndexed + ' search terms.',
        };
    });

    await migrateLegacyIcaSettings({
        context: context(),
        settingsRepository,
        platform,
        store,
        avatarRegistry,
    });
    await icaImportPanel.refreshSavedPortraits();
    await renderIca();
    await contextInjector.refresh().catch(error => log.warn('Initial context refresh failed', error));

    const slashCommands = new NextSlashCommands({
        getHostContext: () => sillyTavern.getContext(),
        getStatus: async () => {
            const scope = platform.getActiveScope();
            const doc = scope?.id ? await store.loadDocument(scope.id) : null;
            return {
                scopeId: scope?.id || null,
                enabled: getSettings().general?.enabled !== false,
                records: doc?.records?.length || 0,
                commands: ['nm', 'nm-clip'],
            };
        },
        notify: (level, message) => context().toastr?.[level]?.(message),
        actions: {
            ingest: () => runDurableJob('ingestion', { forceFullScan: true }),
            wkw: () => runDurableJob('wkw', { force: true }),
            recap: () => runDurableJob('recap'),
            sync: () => syncLorebook(),
            migrate: () => importMemory(),
            reset: () => clearCurrentChat(),
            reconcile: async (recordId, proposed = {}) => {
                const scope = platform.getActiveScope();
                if (!scope?.id) throw new Error('Open a chat before reconciling memory');
                if (!proposed || typeof proposed !== 'object' || Array.isArray(proposed)) throw new TypeError('Proposed fields must be a JSON object');
                const allowed = new Set(['title', 'content', 'confidence', 'knowledge', 'metadata', 'tags']);
                const entries = Object.entries(proposed);
                if (!entries.length) throw new TypeError('Provide at least one supported field to reconcile');
                for (const [key, value] of entries) {
                    if (!allowed.has(key)) throw new TypeError('Field cannot be changed through slash reconciliation: ' + key);
                    if ((key === 'title' || key === 'content') && typeof value !== 'string') throw new TypeError(key + ' must be text');
                    if (key === 'confidence' && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1)) throw new TypeError('confidence must be between 0 and 1');
                    if (key === 'knowledge' && (!value || typeof value !== 'object' || Array.isArray(value))) throw new TypeError('knowledge must be an object');
                    if (key === 'metadata' && (!value || typeof value !== 'object' || Array.isArray(value))) throw new TypeError('metadata must be an object');
                    if (key === 'tags' && (!Array.isArray(value) || value.some(item => typeof item !== 'string'))) throw new TypeError('tags must be an array of strings');
                }
                const document = await loadOrCreateDocument(store, scope.id);
                const record = document.records.find(item => String(item.id) === String(recordId));
                if (!record) throw new Error('Memory record not found: ' + recordId);
                for (const [key, value] of entries) record[key] = structuredClone(value);
                record.revision = Math.max(1, Number(record.revision) || 1) + 1;
                record.updatedAt = Date.now();
                document.revision += 1;
                document.updatedAt = Date.now();
                await store.saveDocument(scope.id, document, { revision: document.revision, snapshot: true });
                await dashboard?.refresh();
                return { recordId: record.id, updatedFields: entries.map(([key]) => key) };
            },
            preview: async query => {
                const result = await contextInjector.refresh();
                return { refreshed: true, query: String(query || ''), result: result ?? null };
            },
            clip: async text => {
                const scope = platform.getActiveScope();
                if (!scope?.id) throw new Error('Open a chat before extracting a clip');
                const messageId = 'slash-clip-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
                const extraction = await extractor.extract([{
                    id: messageId,
                    name: 'User supplied clip',
                    text: String(text),
                    isUser: false,
                }], {
                    scopeId: scope.id,
                    canonicalEntities: await canonicalEntitiesForScope(scope.id),
                    selectedMessageIds: [messageId],
                    characterRoster: roster(),
                });
                const stats = await applyCandidates(scope.id, extraction.records);
                await dashboard?.refresh();
                return { extracted: extraction.records.length, stats };
            },
        },
    });
    slashCommands.register();

    let stopped = false;
    return {
        platform,
        settingsRepository,
        store,
        ingestion,
        scheduler,
        jobRunner,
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
        dashboard,
        slashCommands,
        async destroy() {
            if (stopped) return;
            stopped = true;
            unsubscribeSettings();
            unsubscribeIcaSettings();
            slashCommands.unregister();
            scheduler.stop();
            platform.stop();
            for (const unsubscribe of unsubs.splice(0)) {
                try { unsubscribe(); } catch { /* cleanup */ }
            }
            observer?.disconnect();
            if (mutationFrame !== null) cancelAnimationFrame(mutationFrame);
            renderer.cleanup();
            contextInjector.clear();
            dashboard.unmount();
            icaImportPanel.unmount();
            panel.unmount();
            await store.close();
        },
    };
}
