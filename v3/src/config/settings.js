const DEFAULT_SETTINGS = {
    schemaVersion: 1,
    general: {
        enabled: true,
        debugLogging: false,
        startupMode: 'automatic',
    },
    ingestion: {
        automatic: true,
        includeUserMessages: false,
        processEdits: true,
        processSwipes: true,
        processDeletions: true,
        triggerMode: 'message-count',
        triggerEveryMessages: 4,
        debounceMs: 15000,
        batchSize: 20,
        maxPendingMessages: 1000,
        fullScanOnChatLoad: false,
        autoExtractLagMessages: 4,
    },
    extraction: {
        enabled: true,
        providerId: 'active-platform',
        connectionMode: 'active-platform',
        connectionProfileId: '',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
        apiKey: '',
        temperature: 0.2,
        maxOutputTokens: 1600,
        maxInputTokens: 12000,
        maxInputMessages: 50,
        maxRecordsPerRun: 100,
        timeoutMs: 30000,
        maxRetries: 1,
        retryDelayMs: 500,
        categories: {
            entities: true,
            facts: true,
            events: true,
            relationships: true,
            characterStates: true,
            secrets: true,
            rules: true,
            chapters: true,
            recaps: true,
        },
    },
    wkw: {
        enabled: true,
        triggerEveryMessages: 4,
        batchSize: 4,
        maxContextMessages: 80,
        maxFactsPerRun: 100,
        maxTrackedMessages: 10000,
        incremental: true,
        preserveCharacterBoundaries: true,
    },
    scene: {
        enabled: true,
        requireEvidence: true,
        includeRemote: true,
        maxTrackedStates: 500,
    },
    retrieval: {
        enabled: true,
        maxTokens: 1800,
        position: 1,
        depth: 4,
        scan: false,
        staticTokens: 600,
        dynamicTokens: 1200,
        maxRecords: 50,
        minConfidence: 0.2,
        recentMessageWindow: 10,
        includeGlobalMemory: false,
        includeUncertain: true,
        explainSelections: false,
        ranking: {
            relevance: 0.45,
            recency: 0.2,
            confidence: 0.2,
            importance: 0.15,
        },
    },
    reconciliation: {
        automatic: true,
        autoClosePriorIntervals: false,
        autoMergeEntities: false,
        duplicateThreshold: 0.92,
        requireConfirmationForConflicts: true,
        preserveManualEdits: true,
        protectPinnedCanon: true,
    },
    storage: {
        maxSnapshots: 8,
        autoSnapshotEvery: 5,
        maxAssetBytes: 33554432,
        maxTotalAssetBytes: 268435456,
    },
    jobs: {
        concurrency: 1,
        maxRetries: 3,
        retryDelayMs: 1000,
        maxBackoffMs: 30000,
        timeoutMs: 120000,
        maxCompletedJobs: 200,
        maxQueueLength: 500,
    },
    ica: {
        enabled: true,
        displayFrequency: 'every',
        everyNth: 2,
        messageScope: 'both',
        nameMatch: 'first-and-full',
        caseSensitive: false,
        exactWordMatch: true,
        avatarSize: 36,
        avatarWidth: 36,
        avatarHeight: 36,
        avatarShape: 'circle',
        avatarMode: 'default-only',
        variantMode: 'default',
        defaultAvatarAssetId: '',
        variantStrategy: 'default',
        defaultImageSource: 'character-avatar',
        showNameHighlight: false,
        maxImageBytes: 12582912,
        maxArchiveBytes: 67108864,
        maxZipEntries: 500,
        maxTotalUncompressedBytes: 67108864,
        maxMetadataBytes: 2097152,
        allowRemoteImages: false,
        characters: {},
    },
    interchange: {
        includeAssets: false,
        defaultImportMode: 'merge',
        maxPackageBytes: 134217728,
    },
    lorebook: {
        enabled: false,
        worldName: '',
        syncDirection: 'memory-to-lorebook',
        autoSync: false,
        requirePreview: true,
        overwriteExisting: false,
        syncCategories: ['entities', 'facts', 'rules', 'recaps'],
    },
    ui: {
        pageSize: 50,
    },
    prompts: {
        extraction: '',
    },
    extensions: {},
};

const RULES = {
    'schemaVersion': { type: 'integer', min: 1, max: 1000 },
    'general.enabled': { type: 'boolean' },
    'general.debugLogging': { type: 'boolean' },
    'general.startupMode': { type: 'enum', values: ['automatic', 'manual'] },
    'ingestion.automatic': { type: 'boolean' },
    'ingestion.includeUserMessages': { type: 'boolean' },
    'ingestion.processEdits': { type: 'boolean' },
    'ingestion.processSwipes': { type: 'boolean' },
    'ingestion.processDeletions': { type: 'boolean' },
    'ingestion.triggerMode': { type: 'enum', values: ['message-count', 'debounce', 'manual'] },
    'ingestion.triggerEveryMessages': { type: 'integer', min: 1, max: 500 },
    'ingestion.debounceMs': { type: 'integer', min: 100, max: 3600000 },
    'ingestion.batchSize': { type: 'integer', min: 1, max: 500 },
    'ingestion.maxPendingMessages': { type: 'integer', min: 1, max: 100000 },
    'ingestion.fullScanOnChatLoad': { type: 'boolean' },
    'ingestion.autoExtractLagMessages': { type: 'integer', min: 0, max: 100 },
    'extraction.enabled': { type: 'boolean' },
    'extraction.providerId': { type: 'enum', values: ['active-platform'] },
    'extraction.connectionMode': { type: 'enum', values: ['active-platform', 'connection-manager', 'openai-compatible', 'gemini-rest'] },
    'extraction.connectionProfileId': { type: 'string', maxLength: 200 },
    'extraction.endpointUrl': { type: 'string', maxLength: 2048 },
    'extraction.model': { type: 'string', maxLength: 200 },
    'extraction.apiKey': { type: 'string', maxLength: 4096 },
    'extraction.temperature': { type: 'number', min: 0, max: 2 },
    'extraction.maxOutputTokens': { type: 'integer', min: 128, max: 65536 },
    'extraction.maxInputTokens': { type: 'integer', min: 256, max: 65536 },
    'extraction.maxInputMessages': { type: 'integer', min: 1, max: 500 },
    'extraction.maxRecordsPerRun': { type: 'integer', min: 1, max: 10000 },
    'extraction.timeoutMs': { type: 'integer', min: 1000, max: 600000 },
    'extraction.maxRetries': { type: 'integer', min: 0, max: 20 },
    'extraction.retryDelayMs': { type: 'integer', min: 100, max: 600000 },
    'wkw.enabled': { type: 'boolean' },
    'wkw.triggerEveryMessages': { type: 'integer', min: 1, max: 500 },
    'wkw.batchSize': { type: 'integer', min: 1, max: 500 },
    'wkw.maxContextMessages': { type: 'integer', min: 1, max: 10000 },
    'wkw.maxFactsPerRun': { type: 'integer', min: 1, max: 10000 },
    'wkw.maxTrackedMessages': { type: 'integer', min: 100, max: 100000 },
    'wkw.incremental': { type: 'boolean' },
    'wkw.preserveCharacterBoundaries': { type: 'boolean' },
    'scene.enabled': { type: 'boolean' },
    'scene.requireEvidence': { type: 'boolean' },
    'scene.includeRemote': { type: 'boolean' },
    'scene.maxTrackedStates': { type: 'integer', min: 1, max: 10000 },
    'retrieval.enabled': { type: 'boolean' },
    'retrieval.maxTokens': { type: 'integer', min: 64, max: 32768 },
    'retrieval.position': { type: 'integer', min: 0, max: 10 },
    'retrieval.depth': { type: 'integer', min: 0, max: 100 },
    'retrieval.scan': { type: 'boolean' },
    'retrieval.staticTokens': { type: 'integer', min: 0, max: 32768 },
    'retrieval.dynamicTokens': { type: 'integer', min: 0, max: 32768 },
    'retrieval.maxRecords': { type: 'integer', min: 1, max: 1000 },
    'retrieval.minConfidence': { type: 'number', min: 0, max: 1 },
    'retrieval.recentMessageWindow': { type: 'integer', min: 0, max: 1000 },
    'retrieval.includeGlobalMemory': { type: 'boolean' },
    'retrieval.includeUncertain': { type: 'boolean' },
    'retrieval.explainSelections': { type: 'boolean' },
    'retrieval.ranking.relevance': { type: 'number', min: 0, max: 1 },
    'retrieval.ranking.recency': { type: 'number', min: 0, max: 1 },
    'retrieval.ranking.confidence': { type: 'number', min: 0, max: 1 },
    'retrieval.ranking.importance': { type: 'number', min: 0, max: 1 },
    'reconciliation.automatic': { type: 'boolean' },
    'reconciliation.autoClosePriorIntervals': { type: 'boolean' },
    'reconciliation.autoMergeEntities': { type: 'boolean' },
    'reconciliation.duplicateThreshold': { type: 'number', min: 0, max: 1 },
    'reconciliation.requireConfirmationForConflicts': { type: 'boolean' },
    'reconciliation.preserveManualEdits': { type: 'boolean' },
    'reconciliation.protectPinnedCanon': { type: 'boolean' },
    'storage.maxSnapshots': { type: 'integer', min: 1, max: 100 },
    'storage.autoSnapshotEvery': { type: 'integer', min: 1, max: 10000 },
    'storage.maxAssetBytes': { type: 'integer', min: 1024, max: 134217728 },
    'storage.maxTotalAssetBytes': { type: 'integer', min: 1048576, max: 2147483648 },
    'jobs.concurrency': { type: 'integer', min: 1, max: 16 },
    'jobs.maxRetries': { type: 'integer', min: 0, max: 20 },
    'jobs.retryDelayMs': { type: 'integer', min: 100, max: 600000 },
    'jobs.maxBackoffMs': { type: 'integer', min: 100, max: 3600000 },
    'jobs.timeoutMs': { type: 'integer', min: 1000, max: 3600000 },
    'jobs.maxCompletedJobs': { type: 'integer', min: 0, max: 10000 },
    'jobs.maxQueueLength': { type: 'integer', min: 1, max: 100000 },
    'ica.enabled': { type: 'boolean' },
    'ica.displayFrequency': { type: 'enum', values: ['every', 'first', 'once-per-message', 'every-nth', 'active-scene'] },
    'ica.everyNth': { type: 'integer', min: 1, max: 100 },
    'ica.messageScope': { type: 'enum', values: ['both', 'assistant', 'user'] },
    'ica.nameMatch': { type: 'enum', values: ['first', 'first-only', 'full', 'first/full', 'last', 'last-only', 'first-and-full', 'first-and-last', 'all', 'aliases-only', 'custom'] },
    'ica.caseSensitive': { type: 'boolean' },
    'ica.exactWordMatch': { type: 'boolean' },
    'ica.avatarSize': { type: 'integer', min: 12, max: 256 },
    'ica.avatarWidth': { type: 'integer', min: 12, max: 256 },
    'ica.avatarHeight': { type: 'integer', min: 12, max: 256 },
    'ica.avatarShape': { type: 'enum', values: ['circle', 'rounded', 'square'] },
    'ica.avatarMode': { type: 'enum', values: ['default-only', 'mapped'] },
    'ica.variantMode': { type: 'string', maxLength: 100 },
    'ica.defaultAvatarAssetId': { type: 'string', maxLength: 200 },
    'ica.variantStrategy': { type: 'enum', values: ['default', 'mapped', 'triggered', 'contextual'] },
    'ica.defaultImageSource': { type: 'enum', values: ['character-avatar', 'imported-assets', 'manual-only'] },
    'ica.showNameHighlight': { type: 'boolean' },
    'ica.maxImageBytes': { type: 'integer', min: 1024, max: 67108864 },
    'ica.maxArchiveBytes': { type: 'integer', min: 1024, max: 536870912 },
    'ica.maxZipEntries': { type: 'integer', min: 1, max: 10000 },
    'ica.maxTotalUncompressedBytes': { type: 'integer', min: 1024, max: 536870912 },
    'ica.maxMetadataBytes': { type: 'integer', min: 1024, max: 16777216 },
    'ica.allowRemoteImages': { type: 'boolean' },
    'interchange.includeAssets': { type: 'boolean' },
    'interchange.defaultImportMode': { type: 'enum', values: ['merge', 'replace'] },
    'interchange.maxPackageBytes': { type: 'integer', min: 1024, max: 536870912 },
    'lorebook.enabled': { type: 'boolean' },
    'lorebook.syncDirection': { type: 'enum', values: ['memory-to-lorebook', 'lorebook-to-memory', 'bidirectional'] },
    'lorebook.autoSync': { type: 'boolean' },
    'lorebook.worldName': { type: 'string', maxLength: 200 },
    'lorebook.overwriteExisting': { type: 'boolean' },
    'ui.pageSize': { type: 'integer', min: 5, max: 500 },
};

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function merge(base, incoming) {
    const result = clone(base);
    if (!isObject(incoming)) return result;
    for (const [key, value] of Object.entries(incoming)) {
        if (isObject(value) && isObject(result[key])) result[key] = merge(result[key], value);
        else if (value !== undefined) result[key] = clone(value);
    }
    return result;
}

function getPath(object, path) {
    return path.split('.').reduce((value, key) => value?.[key], object);
}

function setPath(object, path, value) {
    const parts = path.split('.');
    let target = object;
    for (const part of parts.slice(0, -1)) {
        if (!isObject(target[part])) target[part] = {};
        target = target[part];
    }
    target[parts.at(-1)] = value;
}

function normalizeValue(value, fallback, rule) {
    if (!rule) return value;
    if (rule.type === 'boolean') return typeof value === 'boolean' ? value : fallback;
    if (rule.type === 'string') return typeof value === 'string' ? value.slice(0, rule.maxLength) : fallback;
    if (rule.type === 'enum') return rule.values.includes(value) ? value : fallback;
    if (rule.type === 'integer' || rule.type === 'number') {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return fallback;
        const bounded = Math.min(rule.max, Math.max(rule.min, numeric));
        return rule.type === 'integer' ? Math.round(bounded) : bounded;
    }
    return fallback;
}

export function normalizeSettings(input = {}) {
    const result = merge(DEFAULT_SETTINGS, input);
    // Preserve profiles selected by the first Next Connection Manager selector.
    if (isObject(input?.extraction)
        && !Object.prototype.hasOwnProperty.call(input.extraction, 'connectionMode')
        && String(input.extraction.connectionProfileId || '').trim()) {
        result.extraction.connectionMode = 'connection-manager';
    }
    for (const [path, rule] of Object.entries(RULES)) {
        const fallback = getPath(DEFAULT_SETTINGS, path);
        setPath(result, path, normalizeValue(getPath(result, path), fallback, rule));
    }
    if (!isObject(result.extensions)) result.extensions = {};
    if (!isObject(result.migrations)) result.migrations = { v1IcaSettingsMapped: false };
    if (typeof result.migrations.v1IcaSettingsMapped !== 'boolean') result.migrations.v1IcaSettingsMapped = false;
    if (!isObject(result.ica.characters)) result.ica.characters = {};
    if (result.ica.displayFrequency === 'active_scene') result.ica.displayFrequency = 'active-scene';
    if (result.ica.messageScope === 'ai') result.ica.messageScope = 'assistant';
    for (const character of Object.values(result.ica.characters)) {
        if (!isObject(character)) continue;
        if (typeof character.defaultAvatarsOnly === 'boolean') {
            character.avatarMode = character.defaultAvatarsOnly ? 'default-only' : 'mapped';
        }
        if (character.displayFrequency === 'active_scene') character.displayFrequency = 'active-scene';
        if (character.messageScope === 'ai') character.messageScope = 'assistant';
    }
    if (!isObject(result.extraction.categories)) result.extraction.categories = clone(DEFAULT_SETTINGS.extraction.categories);
    for (const key of Object.keys(DEFAULT_SETTINGS.extraction.categories)) {
        if (typeof result.extraction.categories[key] !== 'boolean') {
            result.extraction.categories[key] = DEFAULT_SETTINGS.extraction.categories[key];
        }
    }
    if (!Array.isArray(result.lorebook.syncCategories)) result.lorebook.syncCategories = [...DEFAULT_SETTINGS.lorebook.syncCategories];
    result.lorebook.requirePreview = true;
    if (result.retrieval.staticTokens + result.retrieval.dynamicTokens > result.retrieval.maxTokens) {
        const total = result.retrieval.staticTokens + result.retrieval.dynamicTokens;
        const scale = result.retrieval.maxTokens / total;
        result.retrieval.staticTokens = Math.floor(result.retrieval.staticTokens * scale);
        result.retrieval.dynamicTokens = result.retrieval.maxTokens - result.retrieval.staticTokens;
    }
    return result;
}

export class SettingsRepository {
    constructor({ adapter, defaults = DEFAULT_SETTINGS } = {}) {
        if (!adapter || typeof adapter.read !== 'function' || typeof adapter.write !== 'function') {
            throw new TypeError('Settings adapter must provide read() and write(value)');
        }
        this.adapter = adapter;
        this.defaults = defaults;
        this.current = null;
        this.listeners = new Set();
        this.writeQueue = Promise.resolve();
    }

    async load() {
        const stored = await this.adapter.read();
        const combined = merge(this.defaults, stored);
        if (isObject(stored?.extraction)
            && !Object.prototype.hasOwnProperty.call(stored.extraction, 'connectionMode')
            && String(stored.extraction.connectionProfileId || '').trim()) {
            combined.extraction.connectionMode = 'connection-manager';
        }
        this.current = normalizeSettings(combined);
        return clone(this.current);
    }

    get(path = null) {
        if (!this.current) throw new Error('SettingsRepository.load() must be called first');
        return clone(path ? getPath(this.current, path) : this.current);
    }

    async update(patch) {
        if (!this.current) throw new Error('SettingsRepository.load() must be called first');
        this.current = normalizeSettings(merge(this.current, patch));
        const snapshot = clone(this.current);
        this.writeQueue = this.writeQueue.catch(() => {}).then(() => this.adapter.write(snapshot));
        await this.writeQueue;
        for (const listener of [...this.listeners]) {
            try { listener(clone(snapshot)); } catch { /* isolate settings observers */ }
        }
        return snapshot;
    }

    subscribe(listener) {
        if (typeof listener !== 'function') throw new TypeError('listener must be a function');
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
}

export const settingsDefaults = Object.freeze(clone(DEFAULT_SETTINGS));
export const settingsRules = Object.freeze(clone(RULES));
