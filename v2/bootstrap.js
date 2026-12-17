import { createLogger } from './core/logger.js';
import { createEventBus } from './core/events.js';
import { AsyncOperationManager } from './core/async.js';
import { ConfigStore } from './core/config.js';
import { NexusKernel } from './core/kernel.js';
import { deepMerge } from './core/validation.js';
import { createMemoryDomainModule } from './domain/memory.js';
import { createCanonicalModelModule } from './domain/canonical/module.js';
import { createEntityIdentityModule } from './domain/identity/module.js';
import { createIngestionModule } from './ingestion/ingestion-service.js';
import { createWkwModule } from './wkw/wkw-engine.js';
import { createEpistemicModule } from './epistemic/epistemic-engine.js';
import { createTemporalModule } from './temporal/temporal-engine.js';
import { createSceneModule } from './scene/scene-engine.js';
import { createViewsModule } from './views/view-engine.js';
import { WKW_DEFAULTS, WKW_SETTINGS_SCHEMA } from './wkw/settings.js';
import { MemoryStorageAdapter } from './persistence/storage.js';
import { createChatMemoryModule } from './persistence/chat-memory.js';
import { createCanonicalPersistenceModule } from './persistence/canonical-store.js';
import { createNifModule } from './interchange/nif.js';
import { createJobsModule } from './jobs/job-scheduler.js';
import { createJobHandlersModule } from './jobs/job-handlers.js';
import { createExtractionModule } from './extraction/extraction-service.js';
import { createAiBackendModule, AI_DEFAULTS, AI_CONFIG_SCHEMA } from './extraction/ai-backend.js';
import { createReconciliationModule } from './reconciliation/reconciliation-service.js';
import { createRetrievalModule, RETRIEVAL_DEFAULTS, RETRIEVAL_CONFIG_SCHEMA } from './retrieval/retrieval-service.js';
import { createPromptModule } from './prompt/prompt-service.js';
import { createUiModule } from './ui/ui-service.js';
import { createV1CompatibilityModule } from './compatibility/v1-bridge.js';
import { createSillyTavernIntegrationModule } from './compatibility/sillytavern-integration.js';
import { createV1MigrationModule } from './migration/v1-migration.js';
import { createSlashCommandsModule } from './compatibility/slash-commands.js';
import { LOREBOOK_DEFAULTS, LOREBOOK_CONFIG_SCHEMA } from './compatibility/lorebook.js';
import { ICA_DEFAULTS, ICA_CONFIG_SCHEMA } from './compatibility/ica-settings.js';

export const V2_DEFAULTS = Object.freeze({
    version: 2,
    enabled: true,
    debugLogging: false,
    storage: {
        namespace: 'nexusMemoryV2',
        maxSnapshots: 5,
        autoSnapshotEvery: 5,
    },
    ui: {
        autoMount: false,
        templateName: 'settings',
        targetSelector: '#extensions_settings2',
        rootId: 'nexus-memory-v2-settings',
    },
    prompt: {
        defaultPlacement: 0,
        defaultDepth: 0,
        defaultRole: 0,
        staticPlacement: 0,
        staticDepth: 12,
        dynamicPlacement: 1,
        dynamicDepth: 2,
    },
    retrieval: RETRIEVAL_DEFAULTS,
    integration: {
        enabled: true,
        autoIngest: true,
        autoDynamicWiki: true,
        autoCharacterStates: true,
        autoWkw: true,
        autoContext: true,
        autoLorebook: true,
        autoReconcile: true,
        enableIca: false,
        contextRefreshDebounceMs: 100,
        maxSeenEvents: 500,
        eventDedupeTtlMs: 60000,
    },
    compatibility: {
        preserveV1: true,
        v1SettingsApplied: false,
        v1SettingsAppliedAt: '',
    },
    ai: AI_DEFAULTS,
    lorebook: LOREBOOK_DEFAULTS,
    ica: ICA_DEFAULTS,
    wkw: WKW_DEFAULTS,
    jobs: {
        wkwDebounceMs: 15000,
        concurrency: 1,
        maxRetries: 3,
        retryDelayMs: 1000,
        maxBackoffMs: 30000,
        jobTimeoutMs: 0,
        maxCompletedJobs: 200,
    },
});

export const V2_CONFIG_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        version: { type: 'integer', min: 1 },
        enabled: { type: 'boolean' },
        debugLogging: { type: 'boolean' },
        storage: {
            type: 'object',
            properties: {
                namespace: { type: 'string', minLength: 1 },
                maxSnapshots: { type: 'integer', min: 1, max: 100 },
                autoSnapshotEvery: { type: 'integer', min: 0, max: 1000 },
            },
            required: ['namespace', 'maxSnapshots', 'autoSnapshotEvery'],
        },
        ui: {
            type: 'object',
            properties: {
                autoMount: { type: 'boolean' },
                templateName: { type: 'string', minLength: 1 },
                targetSelector: { type: 'string', minLength: 1 },
                rootId: { type: 'string', minLength: 1 },
            },
            required: ['autoMount', 'templateName', 'targetSelector', 'rootId'],
        },
        prompt: {
            type: 'object',
            properties: {
                defaultPlacement: { type: 'integer' },
                defaultDepth: { type: 'integer', min: 0 },
                defaultRole: { type: 'integer' },
                staticPlacement: { type: 'integer' },
                staticDepth: { type: 'integer', min: 0 },
                dynamicPlacement: { type: 'integer' },
                dynamicDepth: { type: 'integer', min: 0 },
            },
            required: ['defaultPlacement', 'defaultDepth', 'defaultRole'],
        },
        retrieval: RETRIEVAL_CONFIG_SCHEMA,
        integration: {
            type: 'object',
            properties: {
                enabled: { type: 'boolean' },
                autoIngest: { type: 'boolean' },
                autoDynamicWiki: { type: 'boolean' },
                autoCharacterStates: { type: 'boolean' },
                autoWkw: { type: 'boolean' },
                autoContext: { type: 'boolean' },
                autoLorebook: { type: 'boolean' },
                autoReconcile: { type: 'boolean' },
                enableIca: { type: 'boolean' },
                contextRefreshDebounceMs: { type: 'integer', min: 0, max: 60000 },
                maxSeenEvents: { type: 'integer', min: 10, max: 100000 },
                eventDedupeTtlMs: { type: 'integer', min: 0, max: 3600000 },
            },
            required: ['enabled', 'autoIngest', 'autoDynamicWiki', 'autoCharacterStates', 'autoWkw', 'autoContext', 'autoLorebook', 'autoReconcile', 'enableIca', 'contextRefreshDebounceMs', 'maxSeenEvents', 'eventDedupeTtlMs'],
        },
        compatibility: {
            type: 'object',
            properties: {
                preserveV1: { type: 'boolean' },
                v1SettingsApplied: { type: 'boolean' },
                v1SettingsAppliedAt: { type: 'string' },
            },
            required: ['preserveV1'],
        },
        ai: AI_CONFIG_SCHEMA,
        lorebook: LOREBOOK_CONFIG_SCHEMA,
        ica: ICA_CONFIG_SCHEMA,
        wkw: WKW_SETTINGS_SCHEMA,
        jobs: {
            type: 'object',
            properties: {
                wkwDebounceMs: { type: 'integer', min: 0, max: 600000 },
                concurrency: { type: 'integer', min: 1, max: 16 },
                maxRetries: { type: 'integer', min: 0, max: 20 },
                retryDelayMs: { type: 'integer', min: 0, max: 600000 },
                maxBackoffMs: { type: 'integer', min: 0, max: 3600000 },
                jobTimeoutMs: { type: 'integer', min: 0, max: 3600000 },
                maxCompletedJobs: { type: 'integer', min: 1, max: 10000 },
            },
            required: ['wkwDebounceMs', 'concurrency', 'maxRetries', 'retryDelayMs', 'maxBackoffMs', 'jobTimeoutMs', 'maxCompletedJobs'],
        },
    },
    required: ['version', 'enabled', 'debugLogging', 'storage', 'ui', 'prompt', 'retrieval', 'integration', 'compatibility', 'ai', 'lorebook', 'ica', 'wkw', 'jobs'],
});

export function createNexusV2(options = {}) {
    const logger = options.logger || createLogger({ name: 'nexus-v2', level: options.debug ? 'debug' : 'info' });
    const events = options.events || createEventBus({ logger });
    const async = options.async || new AsyncOperationManager({ logger });
    const platform = options.platform || null;
    const clock = options.clock || Date.now;
    const defaults = deepMerge(V2_DEFAULTS, options.defaults || {});
    if (options.namespace) defaults.storage.namespace = options.namespace;
    const settingsStorage = options.storage || platform?.settingsStorage || null;
    const chatAdapter = options.chatAdapter || platform?.chatStorage || new MemoryStorageAdapter();
    const canonicalAdapter = options.canonicalAdapter || platform?.canonicalStorage || new MemoryStorageAdapter();
    const indexedDBAdapter = options.indexedDB || platform?.indexedDB || null;
    const jobAdapter = options.jobAdapter || indexedDBAdapter || new MemoryStorageAdapter();
    const config = options.config || new ConfigStore({
        defaults,
        schema: V2_CONFIG_SCHEMA,
        storage: settingsStorage,
        namespace: defaults.storage.namespace,
        logger,
        migrations: options.migrations || [],
        strict: Boolean(options.strictConfig),
    });
    const kernel = new NexusKernel({ logger, config, events, async, platform, clock });

    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createChatMemoryModule({ adapter: chatAdapter, namespace: defaults.storage.namespace }));
    kernel.register(createCanonicalPersistenceModule({
        adapter: canonicalAdapter,
        indexedDB: indexedDBAdapter,
        namespace: defaults.storage.namespace,
        maxSnapshots: defaults.storage.maxSnapshots,
        autoSnapshotEvery: defaults.storage.autoSnapshotEvery,
    }));
    kernel.register(createNifModule());
    kernel.register(createJobsModule({
        adapter: jobAdapter,
        namespace: defaults.storage.namespace,
        concurrency: options.jobConcurrency,
        maxRetries: options.jobMaxRetries,
        retryDelayMs: options.jobRetryDelayMs,
        maxBackoffMs: options.jobMaxBackoffMs,
        jobTimeoutMs: options.jobTimeoutMs,
    }));
    kernel.register(createExtractionModule());
    kernel.register(createAiBackendModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createViewsModule());
    kernel.register(createJobHandlersModule());
    kernel.register(createRetrievalModule());
    kernel.register(createPromptModule());
    kernel.register(createUiModule({ autoMount: options.autoMount ?? null }));
    kernel.register(createV1CompatibilityModule());
    kernel.register(createSillyTavernIntegrationModule());
    kernel.register(createV1MigrationModule());
    kernel.register(createSlashCommandsModule());

    const app = {
        kernel,
        config,
        events,
        async,
        logger,
        platform,
        async boot() {
            await config.load();
            await kernel.boot();
            return app;
        },
        async shutdown() {
            return kernel.dispose();
        },
        async reset() {
            return kernel.reset();
        },
        getService(name) {
            return kernel.getService(name);
        },
        getStatus() {
            return kernel.getStatus();
        },
        healthCheck() {
            return kernel.healthCheck();
        },
    };

    return app;
}
