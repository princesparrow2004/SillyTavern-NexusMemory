import { ErrorCodes, NexusError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';
import { RECORD_TYPES } from '../domain/canonical/constants.js';
import { normalizeV1BackupSnapshot } from '../migration/v1-migration.js';
import { getPrimaryCharacterAvatarAssignments, parseIcaPackage } from '../compatibility/ica-package.js';
import { parseRecordEditorFields } from './editors.js';
import {
    VIEW_LABELS,
    renderMain,
    renderModal,
    renderNav,
    renderRecordEditor,
    renderRecordInspector,
    renderRecordsList,
    renderStatus,
    renderViewContent,
    renderWkwEditor,
    renderWkwList,
} from './render.js';
import { escapeHtml, matchesSearch, parseListInput, safeJson } from './utils.js';

function renderSummaryKpis(summary, raw, label = 'View raw JSON details') {
    const entries = summary && typeof summary === 'object' && !Array.isArray(summary) ? Object.entries(summary) : [['Result', summary]];
    const humanize = key => String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\\b\\w/g, c => c.toUpperCase());
    const cards = entries.filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value) || Array.isArray(value)).map(([key, value]) => {
        const display = Array.isArray(value) ? value.length : value === null ? '—' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;
        return `<div class="nmv2-kpi"><span>${escapeHtml(humanize(key))}</span><strong>${escapeHtml(display)}</strong></div>`;
    }).join('');
    return `<div class="nmv2-kpi-grid">${cards || '<div class="nmv2-hint">No summary metrics were returned.</div>'}</div><details class="nmv2-section"><summary>${escapeHtml(label)}</summary><pre class="nmv2-pre">${escapeHtml(safeJson(raw ?? summary ?? {}))}</pre></details>`;
}

function icaCharacterSettingsKey(name) {
    const encoded = [...String(name || '')].map(character => character.codePointAt(0).toString(16)).join('_');
    return 'ica_character_' + (encoded || 'unknown');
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

function scopeKind(record) {
    const scope = isPlainObject(record?.scope) ? record.scope : {};
    const kind = typeof scope.kind === 'string' ? scope.kind.toLowerCase() : '';
    const id = scope.id !== undefined && scope.id !== null ? String(scope.id).trim() : '';
    const metadata = isPlainObject(scope.metadata) ? scope.metadata : {};
    if ((kind === 'story' || kind === 'chat') && id) return 'story';
    if (kind === 'global' && (scope.shared === true || metadata.shared === true)) return 'global';
    return 'invalid';
}

function recordHasConflict(record) {
    const conflicts = record?.extensions?.reconciliation?.conflicts;
    return Array.isArray(conflicts) && conflicts.length > 0;
}

function recordIsProtected(record) {
    const protection = isPlainObject(record?.protection) ? record.protection : {};
    return Boolean(protection.locked || protection.pinned || (protection.level && protection.level !== 'none'));
}

function recordCharacterText(record) {
    const parts = [
        record?.holderId,
        record?.subjectId,
        record?.fromId,
        record?.toId,
        record?.locationId,
        record?.name,
        ...(Array.isArray(record?.aliases) ? record.aliases : []),
        ...(Array.isArray(record?.participants) ? record.participants : []),
        ...(Array.isArray(record?.extensions?.wkw?.knownBy) ? record.extensions.wkw.knownBy : []),
        ...(Array.isArray(record?.extensions?.wkw?.unknownTo) ? record.extensions.wkw.unknownTo : []),
        ...(Array.isArray(record?.extensions?.wkw?.suspectedBy) ? record.extensions.wkw.suspectedBy : []),
    ];
    const states = record?.extensions?.wkw?.characterStates;
    if (isPlainObject(states)) {
        for (const [key, state] of Object.entries(states)) {
            parts.push(key, state?.characterId, state?.characterName);
        }
    }
    return parts.filter(Boolean).join(' ').toLowerCase();
}

export class UiController {
    constructor({
        root,
        document = null,
        platform = null,
        config = null,
        kernel = null,
        events = null,
        logger = createLogger({ name: 'nexus:ui', level: 'silent' }),
        getService = null,
        services = null,
        clock = Date.now,
        matchMedia = null,
        requestAnimationFrame = null,
        cancelAnimationFrame = null,
        setTimeout = null,
        clearTimeout = null,
        download = null,
        confirm = null,
        fileReader = null,
    } = {}) {
        if (!root) throw new NexusError('UI root element is required', { code: ErrorCodes.UI_FAILED });
        this.root = root;
        this.document = document || root.ownerDocument || globalThis.document || null;
        this.platform = platform;
        this.config = config;
        this.kernel = kernel;
        this.events = events;
        this.logger = logger;
        this.getService = getService;
        this.services = services;
        this.clock = clock;
        this.matchMedia = matchMedia;
        this.requestAnimationFrame = requestAnimationFrame;
        this.cancelAnimationFrame = cancelAnimationFrame;
        this.setTimeout = setTimeout;
        this.clearTimeout = clearTimeout;
        this.download = download;
        this.confirm = confirm;
        this.fileReader = fileReader;
        this.state = {
            nav: 'dashboard',
            viewName: 'rolling_recaps',
            chatId: null,
            storyId: null,
            includeGlobal: false,
            includeHistorical: true,
            includeObjectiveCanon: false,
            character: '',
            viewSearch: '',
            viewLimit: 100,
            recordSearch: '',
            recordType: 'all',
            recordLifecycle: 'all',
            recordProtection: 'all',
            recordScope: 'all',
            recordCharacter: '',
            recordMinConfidence: '',
            recordConflictsOnly: false,
            recordLimit: 50,
            selectedRecordId: null,
            editingRecordId: null,
            editingRecordType: null,
            wkwSearch: '',
            wkwLimit: 50,
            wkwEditingId: null,
            compact: false,
            lastError: null,
            lastSuccess: null,
            modal: null,
        };
        this._doc = null;
        this._chatId = null;
        this._started = false;
        this._disposed = false;
        this._busy = new Set();
        this._unsubscribers = [];
        this._timers = new Set();
        this._raf = null;
        this._pendingRender = null;
        this._regionHtml = new Map();
        this._lastAction = '';
        this._snapshots = [];
        this._jobsRecent = [];
        this._v1Summary = null;
        this._icaSettings = null;
        this._settingInputValues = new WeakMap();
        this._icaScene = null;
        this._icaAssets = [];
        this._migrationPreview = null;
        this._migrationBackup = null;
        this._lastExport = null;
        this._lastImportPreview = null;
        this._lastPromptPreview = null;
        this._successTimer = null;
        this._bound = {
            click: event => this._onRootClick(event),
            change: event => this._onRootChange(event),
            input: event => this._onRootInput(event),
            keydown: event => this._onRootKeydown(event),
            documentKeydown: event => this._onDocumentKeydown(event),
        };
    }

    _service(name) {
        if (name === 'config' && this.config) return this.config;
        if (name === 'kernel' && this.kernel) return this.kernel;
        if (this.services && Object.prototype.hasOwnProperty.call(this.services, name)) return this.services[name];
        if (typeof this.getService === 'function') {
            try {
                return this.getService(name);
            } catch {
                return null;
            }
        }
        return null;
    }

    _requireService(name) {
        const service = this._service(name);
        if (!service) throw new NexusError(`Service "${name}" is not available`, { code: ErrorCodes.SERVICE_NOT_FOUND, details: { service: name } });
        return service;
    }

    _currentChatId() {
        try {
            const platformChatId = typeof this.platform?.getChatId === 'function'
                ? String(this.platform.getChatId() || '').trim()
                : '';
            if (platformChatId && platformChatId.toLowerCase() !== 'default') return platformChatId;
        } catch {
            /* ignore */
        }
        const stateChatId = String(this.state.chatId || '').trim();
        return stateChatId && stateChatId.toLowerCase() !== 'default' ? stateChatId : '';
    }

    _storyId() {
        return String(this.state.storyId || this._currentChatId());
    }

    _recentMessages() {
        try {
            const chat = typeof this.platform?.getChat === 'function' ? this.platform.getChat() : [];
            return (Array.isArray(chat) ? chat : []).slice(-10).map(message => ({
                name: message?.name || '',
                is_user: Boolean(message?.is_user),
                mes: message?.mes ?? message?.message ?? message?.text ?? message?.content ?? '',
            }));
        } catch {
            return [];
        }
    }

    _activeCharacters() {
        try {
            const ctx = typeof this.platform?.getContext === 'function' ? (this.platform.getContext() || {}) : {};
            const names = [];
            if (ctx.name2) names.push(ctx.name2);
            if (Array.isArray(ctx.characters) && ctx.characterId !== undefined && ctx.characters[ctx.characterId]?.name) names.push(ctx.characters[ctx.characterId].name);
            return uniqueStrings(names);
        } catch {
            return [];
        }
    }

    _prefersReducedMotion() {
        try {
            const matcher = this.matchMedia || this.document?.defaultView?.matchMedia || globalThis.matchMedia;
            if (typeof matcher === 'function') return Boolean(matcher('(prefers-reduced-motion: reduce)')?.matches);
        } catch {
            /* ignore */
        }
        return false;
    }

    _scrollTo(selector, { block = 'center' } = {}) {
        const element = this.root.querySelector(selector) || this.document?.querySelector?.(selector) || null;
        if (!element || typeof element.scrollIntoView !== 'function') return false;
        const behavior = this._prefersReducedMotion() ? 'auto' : 'smooth';
        try {
            element.scrollIntoView({ behavior, block, inline: 'nearest' });
        } catch {
            /* ignore layout/scroll failures */
        }
        return true;
    }

    _setTimeout(fn, ms) {
        const setter = this.setTimeout || globalThis.setTimeout;
        const id = setter(() => {
            this._timers.delete(id);
            if (!this._disposed) fn();
        }, ms);
        this._timers.add(id);
        return id;
    }

    _clearTimeout(id) {
        if (id === null || id === undefined) return;
        const clearer = this.clearTimeout || globalThis.clearTimeout;
        try { clearer(id); } catch { /* ignore */ }
        this._timers.delete(id);
    }

    _scheduleRender(fn) {
        this._pendingRender = fn;
        if (this._raf !== null) return;
        const raf = this.requestAnimationFrame || (typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame.bind(globalThis) : null);
        const run = () => {
            this._raf = null;
            const pending = this._pendingRender;
            this._pendingRender = null;
            if (!pending || this._disposed) return;
            try {
                pending();
            } catch (error) {
                this._showError(error);
            }
        };
        if (raf) {
            this._raf = raf(run);
        } else {
            this._raf = this._setTimeout(run, 0);
        }
    }

    async flush() {
        if (this._raf !== null) {
            const cancel = this.cancelAnimationFrame || (typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
            if (cancel) {
                try { cancel(this._raf); } catch { /* ignore */ }
            } else {
                this._clearTimeout(this._raf);
            }
            this._raf = null;
        }
        const pending = this._pendingRender;
        this._pendingRender = null;
        if (pending && !this._disposed) {
            try { pending(); } catch (error) { this._showError(error); }
        }
        await Promise.resolve();
    }

    async start() {
        if (this._started || this._disposed) return this;
        this._started = true;
        this.root.addEventListener('click', this._bound.click);
        this.root.addEventListener('change', this._bound.change);
        this.root.addEventListener('input', this._bound.input);
        this.root.addEventListener('keydown', this._bound.keydown);
        if (this.document && typeof this.document.addEventListener === 'function') {
            this.document.addEventListener('keydown', this._bound.documentKeydown);
        }
        this._subscribeEvents();
        await this.refresh({ reloadDoc: true });
        return this;
    }

    async dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this._started = false;
        try { this.root.removeEventListener('click', this._bound.click); } catch { /* ignore */ }
        try { this.root.removeEventListener('change', this._bound.change); } catch { /* ignore */ }
        try { this.root.removeEventListener('input', this._bound.input); } catch { /* ignore */ }
        try { this.root.removeEventListener('keydown', this._bound.keydown); } catch { /* ignore */ }
        if (this.document && typeof this.document.removeEventListener === 'function') {
            try { this.document.removeEventListener('keydown', this._bound.documentKeydown); } catch { /* ignore */ }
        }
        for (const unsubscribe of this._unsubscribers.splice(0)) {
            try { unsubscribe(); } catch { /* ignore */ }
        }
        for (const timer of [...this._timers]) this._clearTimeout(timer);
        this._timers.clear();
        if (this._raf !== null) {
            const cancel = this.cancelAnimationFrame || (typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
            if (cancel) {
                try { cancel(this._raf); } catch { /* ignore */ }
            } else {
                this._clearTimeout(this._raf);
            }
            this._raf = null;
        }
        this._pendingRender = null;
        this._regionHtml.clear();
        this._busy.clear();
        this._doc = null;
        this._snapshots = [];
        this._jobsRecent = [];
        this._v1Summary = null;
        this._icaSettings = null;
        this._icaScene = null;
        this._icaAssets = [];
        this._migrationPreview = null;
        this._migrationBackup = null;
        this._lastImportPreview = null;
        this._lastPromptPreview = null;
        this.state.modal = null;
    }

    _subscribeEvents() {
        if (!this.events || typeof this.events.on !== 'function') return;
        const names = [
            'jobs:enqueued',
            'jobs:completed',
            'jobs:failed',
            'jobs:cancelled',
            'jobs:progress',
            'jobs:checkpoint',
            'ingestion:completed',
            'wkw:completed',
            'migration:progress',
            'migration:completed',
            'migration:failed',
            'integration:chat-changed',
            'integration:generation-config:changed',
        ];
        for (const name of names) {
            try {
                const unsubscribe = this.events.on(name, payload => this._onBusEvent(name, payload));
                if (typeof unsubscribe === 'function') this._unsubscribers.push(unsubscribe);
            } catch {
                /* ignore */
            }
        }
    }

    _onBusEvent(event, payload) {
        if (this._disposed) return;
        if (event === 'integration:chat-changed') {
            void this.handleChatChanged(payload?.chatId).catch(error => this._showError(error));
            return;
        }
        if (event === 'migration:progress') {
            this._lastAction = `Migration ${payload?.phase || ''} ${payload?.percent ?? ''}%`.trim();
            this._renderStatusOnly();
            return;
        }
        if (event === 'integration:generation-config:changed') {
            this._showError('Generation configuration changed during context refresh.');
            return;
        }
        if (event === 'jobs:progress' || event === 'jobs:checkpoint') {
            this._lastAction = `Job ${payload?.jobId || ''} progress updated`.trim();
            void this._refreshAuxData().then(() => {
                if (this.state.nav === 'tools') this._renderMain();
                else this._renderStatusOnly();
            }).catch(error => this._showError(error));
            return;
        }
        if (['jobs:enqueued', 'jobs:completed', 'jobs:failed', 'jobs:cancelled', 'ingestion:completed', 'wkw:completed', 'migration:completed', 'migration:failed'].includes(event)) {
            this._lastAction = event;
            this._scheduleRender(() => { void this._refreshAfterEvent(); });
        }
    }

    async _refreshAfterEvent() {
        if (this._disposed) return;
        try {
            await this._loadDoc({ force: true });
            await this._refreshAuxData();
            this._renderChrome();
            if (this.state.nav === 'dashboard' || this.state.nav === 'tools' || VIEW_LABELS[this.state.nav]) {
                this._renderMain();
            } else if (this.state.nav === 'records') {
                this._renderRecordsListRegion();
                this._renderRecordInspectorRegion();
            } else if (this.state.nav === 'wkw') {
                this._renderWkwListRegion();
            } else {
                this._renderStatusOnly();
            }
        } catch (error) {
            this._showError(error);
        }
    }

    async handleChatChanged(chatId = null) {
        if (this._disposed) return;
        this._chatId = null;
        this._doc = null;
        this.state.chatId = chatId ? String(chatId) : null;
        this.state.storyId = chatId ? String(chatId) : null;
        this.state.selectedRecordId = null;
        this.state.editingRecordId = null;
        this.state.editingRecordType = null;
        this.state.wkwEditingId = null;
        this.state.modal = null;
        this._migrationPreview = null;
        this._migrationBackup = null;
        this._lastImportPreview = null;
        this._lastPromptPreview = null;
        this._regionHtml.clear();
        this._invalidateCaches();
        await this._loadDoc({ force: true });
        await this._refreshAuxData();
        this._renderChrome();
        this._renderMain();
    }

    _invalidateCaches() {
        const storyId = this._storyId();
        const views = this._service('views.service');
        const retrieval = this._service('retrieval.service');
        try { views?.invalidateViews?.(storyId); } catch { /* ignore */ }
        try { retrieval?.invalidateCache?.(); } catch { /* ignore */ }
    }

    async _loadDoc({ force = false } = {}) {
        const canonical = this._service('domain.canonical');
        const store = this._service('persistence.canonical');
        const chatId = this._currentChatId();
        if (this._chatId !== chatId) {
            this._chatId = chatId;
            this.state.chatId = chatId;
            this.state.storyId = chatId;
            this.state.selectedRecordId = null;
            this.state.editingRecordId = null;
            this.state.editingRecordType = null;
            this.state.wkwEditingId = null;
            this._doc = null;
            this._snapshots = [];
            this._migrationPreview = null;
            this._migrationBackup = null;
            this._lastImportPreview = null;
            this._lastPromptPreview = null;
            this._regionHtml.clear();
            this._invalidateCaches();
        }
        if (!force && this._doc) return this._doc;
        let doc = null;
        // SillyTavern can mount extensions before a chat is active. Never turn
        // that state into a synthetic "default" storage key.
        if (!chatId) {
            doc = canonical?.createCanonicalDocument
                ? canonical.createCanonicalDocument({ metadata: { chatId: '' } }, { now: this.clock() })
                : { schemaVersion: 1, records: [], metadata: { chatId: '' }, extensions: {} };
            this._doc = doc;
            return doc;
        }
        if (store && typeof store.load === 'function') {
            try {
                doc = await store.load(chatId);
            } catch (error) {
                if (typeof store.loadWithRecovery === 'function') {
                    const recovered = await store.loadWithRecovery(chatId);
                    doc = recovered?.doc || null;
                } else {
                    throw error;
                }
            }
        }
        if (!doc) {
            doc = canonical?.createCanonicalDocument
                ? canonical.createCanonicalDocument({ metadata: { chatId } }, { now: this.clock() })
                : { schemaVersion: 1, records: [], metadata: { chatId }, extensions: {} };
        }
        this._doc = doc;
        if (chatId) {
            try { store?.setActiveChat?.(chatId); } catch { /* ignore */ }
        }
        return doc;
    }

    async _saveDoc(doc, { reason = 'ui' } = {}) {
        const canonical = this._requireService('domain.canonical');
        const store = this._requireService('persistence.canonical');
        const validation = canonical.validateCanonicalDocument(doc);
        if (!validation.ok) {
            throw new NexusError('Canonical document failed validation', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        const chatId = this._currentChatId();
        if (!chatId) throw new NexusError('Open a SillyTavern chat before saving memory.', { code: ErrorCodes.STORAGE_ERROR });
        const saved = await store.save(chatId, doc, { now: this.clock(), reason });
        this._doc = saved || doc;
        this._invalidateCaches();
        return this._doc;
    }

    _replaceRecord(doc, record) {
        const index = doc.records.findIndex(item => item.id === record.id);
        if (index >= 0) doc.records[index] = record;
        else doc.records.push(record);
        return doc;
    }

    _getRecord(recordId) {
        return Array.isArray(this._doc?.records) ? this._doc.records.find(record => record.id === recordId) || null : null;
    }

    _migrationState(doc = this._doc) {
        const migration = this._service('migration.v1');
        if (migration && typeof migration.getMigrationState === 'function') {
            try { return migration.getMigrationState(doc); } catch { /* ignore */ }
        }
        return isPlainObject(doc?.extensions?.v1?.migration) ? deepClone(doc.extensions.v1.migration) : null;
    }

    _jobsSummary() {
        const jobs = this._service('jobs.service');
        let stats = { started: false, total: 0, queued: 0, running: 0, retrying: 0, completed: 0, failed: 0, cancelled: 0, runningNow: 0, debounced: 0 };
        if (jobs && typeof jobs.getStats === 'function') {
            try { stats = { ...stats, ...jobs.getStats() }; } catch { /* ignore */ }
        }
        return { ...stats, recent: this._jobsRecent };
    }

    _computeCounts(doc) {
        const records = Array.isArray(doc?.records) ? doc.records : [];
        const byType = {};
        for (const type of RECORD_TYPES) byType[type] = 0;
        let active = 0;
        let protectedCount = 0;
        let conflicts = 0;
        for (const record of records) {
            if (record?.type && Object.prototype.hasOwnProperty.call(byType, record.type)) byType[record.type]++;
            if ((record?.lifecycle?.status || 'active') === 'active') active++;
            if (recordIsProtected(record)) protectedCount++;
            if (recordHasConflict(record)) conflicts++;
        }
        return { total: records.length, active, protected: protectedCount, conflicts, byType };
    }

    _computeViewCounts(doc, storyId) {
        const views = this._service('views.service');
        const counts = {};
        const records = Array.isArray(doc?.records) ? doc.records : [];
        const storyRecords = records.filter(record => {
            const scope = record?.scope || {};
            const kind = String(scope.kind || '').toLowerCase();
            if (kind === 'story' || kind === 'chat') return String(scope.id || '') === String(storyId || '');
            if (kind === 'global') return this.state.includeGlobal === true && (scope.shared === true || scope.metadata?.shared === true);
            return false;
        });
        const wikiTypes = new Set(['entity', 'relationship', 'fact', 'event', 'rule']);
        counts.dynamic_wiki = storyRecords.filter(record => wikiTypes.has(record?.type)).length;
        counts.character_states = storyRecords.filter(record => record?.type === 'state').length;
        for (const viewName of Object.keys(VIEW_LABELS)) {
            if (viewName === 'dynamic_wiki' || viewName === 'character_states') continue;
            if (!views || typeof views.getView !== 'function') {
                counts[viewName] = 0;
                continue;
            }
            try {
                const view = views.getView(doc, viewName, {
                    storyId,
                    includeGlobal: this.state.includeGlobal,
                    includeHistorical: this.state.includeHistorical,
                    includeObjectiveCanon: this.state.includeObjectiveCanon,
                    character: this.state.character || null,
                });
                counts[viewName] = Array.isArray(view?.entries) ? view.entries.length : 0;
            } catch {
                counts[viewName] = 0;
            }
        }
        return counts;
    }

    _computeStatus(doc = this._doc) {
        const kernel = this._service('kernel');
        let healthy = true;
        try {
            const health = kernel?.healthCheck?.();
            if (health && typeof health.healthy === 'boolean') healthy = health.healthy;
        } catch {
            healthy = false;
        }
        const views = this._service('views.service');
        let viewStatus = 'empty';
        try {
            const status = views?.getProjectionStatus?.(this._storyId());
            if (status?.status) viewStatus = status.status;
        } catch {
            viewStatus = 'unknown';
        }
        const jobs = this._jobsSummary();
        const migration = this._migrationState(doc);
        const activeExtractionJob = jobs.recent.find(job =>
            job?.type === 'memory.manualExtract'
            && ['queued', 'running', 'retrying'].includes(job.status)
            && (job.payload?.chatId === this._currentChatId() || job.scopeKey === this._currentChatId())
        ) || null;
        const extractionCheckpoint = isPlainObject(activeExtractionJob?.checkpoint) ? activeExtractionJob.checkpoint : {};
        const extractionRange = activeExtractionJob?.payload?.messageRange || {};
        const extractionTotal = Number.isFinite(extractionCheckpoint.total) && extractionCheckpoint.total > 0
            ? extractionCheckpoint.total
            : (Number.isInteger(extractionRange.start) && Number.isInteger(extractionRange.end) && extractionRange.end >= extractionRange.start
                ? extractionRange.end - extractionRange.start + 1 : 0);
        const manualExtraction = activeExtractionJob ? {
            processed: Number.isFinite(extractionCheckpoint.processed) ? extractionCheckpoint.processed : 0,
            total: extractionTotal,
            stage: extractionCheckpoint.stage || activeExtractionJob.status,
        } : null;
        let chatName = '';
        try {
            const context = this.platform?.getContext?.() || {};
            chatName = String(context.name2 || context.characters?.[context.characterId]?.name || '').trim();
        } catch {
            chatName = '';
        }
        return {
            healthy,
            chatName,
            recordCount: Array.isArray(doc?.records) ? doc.records.length : 0,
            viewStatus,
            jobs,
            manualExtraction,
            migrationStatus: migration?.status || null,
            hasV1: Boolean(this._v1Summary?.hasV1Data),
            busy: this._busy.size > 0,
            lastAction: this._lastAction,
        };
    }

    _filterRecords(records) {
        const state = this.state;
        const search = String(state.recordSearch || '').trim().toLowerCase();
        const character = String(state.recordCharacter || '').trim().toLowerCase();
        const minConfidence = state.recordMinConfidence === '' || state.recordMinConfidence === null || state.recordMinConfidence === undefined
            ? null
            : Number(state.recordMinConfidence);
        const filtered = (Array.isArray(records) ? records : []).filter(record => {
            if (state.recordType !== 'all' && record.type !== state.recordType) return false;
            if (state.recordLifecycle !== 'all' && (record.lifecycle?.status || 'active') !== state.recordLifecycle) return false;
            if (state.recordProtection !== 'all' && (record.protection?.level || 'none') !== state.recordProtection) return false;
            if (state.recordScope !== 'all' && scopeKind(record) !== state.recordScope) return false;
            if (state.recordConflictsOnly && !recordHasConflict(record)) return false;
            if (Number.isFinite(minConfidence) && Number(record.confidence ?? 0) < minConfidence) return false;
            if (character && !recordCharacterText(record).includes(character)) return false;
            if (search && !matchesSearch(record, search)) return false;
            return true;
        });
        return filtered.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.id).localeCompare(String(b.id)));
    }

    _getCurrentView() {
        const views = this._service('views.service');
        if (!views || typeof views.getView !== 'function') return null;
        const viewName = VIEW_LABELS[this.state.nav] ? this.state.nav : this.state.viewName;
        try {
            return views.getView(this._doc, viewName, {
                storyId: this._storyId(),
                includeGlobal: this.state.includeGlobal,
                includeHistorical: this.state.includeHistorical,
                includeObjectiveCanon: this.state.includeObjectiveCanon,
                character: this.state.character || null,
            });
        } catch (error) {
            return { view: viewName, entries: [], warnings: [error?.message || String(error)] };
        }
    }

    _buildContext() {
        const doc = this._doc || { schemaVersion: 1, records: [], metadata: {}, extensions: {} };
        const filteredRecords = this._filterRecords(doc.records);
        const selectedRecord = this.state.selectedRecordId ? doc.records.find(record => record.id === this.state.selectedRecordId) || null : null;
        const editingRecord = this.state.editingRecordId ? doc.records.find(record => record.id === this.state.editingRecordId) || null : null;
        const wkwRecords = doc.records.filter(record => record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw));
        const wkwEditingRecord = this.state.wkwEditingId && this.state.wkwEditingId !== 'new'
            ? doc.records.find(record => record.id === this.state.wkwEditingId) || null
            : null;
        return {
            doc,
            view: this._getCurrentView(),
            filteredRecords,
            filteredTotal: filteredRecords.length,
            selectedRecord,
            editingRecord,
            wkwRecords,
            wkwEditingRecord,
            counts: this._computeCounts(doc),
            viewCounts: this.state.nav === 'dashboard' ? this._computeViewCounts(doc, this._storyId()) : {},
            status: this._computeStatus(doc),
            config: this.config?.get?.() || {},
            ai: (() => {
                try {
                    const service = this._requireService('extraction.ai');
                    return { status: service.getStatus(), profiles: service.getConnectionProfiles() };
                } catch {
                    return { status: {}, profiles: [] };
                }
            })(),
            v1Summary: this._v1Summary,
            migrationState: this._migrationState(doc),
            snapshots: this._snapshots,
            jobs: this._jobsSummary(),
            icaSettings: this._icaSettings,
            icaScene: this._icaScene,
            icaAssets: this._icaAssets,
            lastExport: this._lastExport,
            lastImportPreview: this._lastImportPreview,
        };
    }

    _setRegion(selector, html) {
        const key = `region:${selector}`;
        if (this._regionHtml.get(key) === html) return;
        const element = this.root.querySelector(selector);
        if (!element) return;
        element.innerHTML = html;
        this._regionHtml.set(key, html);
    }

    _setMainHtml(html) {
        if (this._regionHtml.get('main') === html) return;
        const main = this.root.querySelector('[data-nmv2-main]');
        if (!main) return;
        main.innerHTML = html;
        this._regionHtml.set('main', html);
        for (const key of [...this._regionHtml.keys()]) {
            if (key.startsWith('region:')) this._regionHtml.delete(key);
        }
    }

    _renderChrome() {
        this.root.classList.toggle('nmv2-compact', Boolean(this.state.compact));
        this.root.classList.toggle('nmv2-busy', this._busy.size > 0);
        this._setRegion('[data-nmv2-nav]', renderNav(this.state));
        const status = this._computeStatus();
        const aiProfile = this._service('extraction.ai')?.getStatus?.()?.profile?.name || '';
        this._setRegion('[data-nmv2-status]', renderStatus({ ...status, connectionProfileName: aiProfile }));
        this._renderBanners();
        this._renderModal();
        const dot = this.root.querySelector('[data-nmv2-status-dot]');
        if (dot) {
            const status = this._computeStatus();
            dot.classList.remove('nmv2-ok', 'nmv2-warn', 'nmv2-danger');
            dot.classList.add(status.healthy ? (status.busy ? 'nmv2-warn' : 'nmv2-ok') : 'nmv2-danger');
        }
        const compactButton = this.root.querySelector('[data-action="toggle-compact"]');
        if (compactButton) compactButton.textContent = this.state.compact ? 'Comfort' : 'Compact';
    }

    _renderStatusOnly() {
        const status = this._computeStatus();
        const aiProfile = this._service('extraction.ai')?.getStatus?.()?.profile?.name || '';
        this._setRegion('[data-nmv2-status]', renderStatus({ ...status, connectionProfileName: aiProfile }));
        const dot = this.root.querySelector('[data-nmv2-status-dot]');
        if (dot) {
            const status = this._computeStatus();
            dot.classList.remove('nmv2-ok', 'nmv2-warn', 'nmv2-danger');
            dot.classList.add(status.healthy ? (status.busy ? 'nmv2-warn' : 'nmv2-ok') : 'nmv2-danger');
        }
    }

    _renderBanners() {
        const error = this.root.querySelector('[data-nmv2-error]');
        const errorText = this.root.querySelector('[data-nmv2-error-text]');
        if (error) error.hidden = !this.state.lastError;
        if (errorText) errorText.textContent = this.state.lastError || '';
        const success = this.root.querySelector('[data-nmv2-success]');
        const successText = this.root.querySelector('[data-nmv2-success-text]');
        if (success) success.hidden = !this.state.lastSuccess;
        if (successText) successText.textContent = this.state.lastSuccess || '';
    }

    _openModal({ title = '', body = '', actions = [] } = {}) {
        this.state.modal = { title, body, actions };
        this._renderModal();
    }

    _renderModal() {
        const layer = this.root.querySelector('[data-nmv2-modal]');
        if (!layer) return;
        if (!this.state.modal) {
            layer.hidden = true;
            layer.innerHTML = '';
            this._regionHtml.delete('modal');
            return;
        }
        layer.hidden = false;
        const html = renderModal(this.state.modal);
        if (this._regionHtml.get('modal') !== html) {
            layer.innerHTML = html;
            this._regionHtml.set('modal', html);
        }
    }

    _renderMain() {
        const ctx = this._buildContext();
        this._setMainHtml(renderMain(this.state, ctx));
    }

    _renderViewContentRegion() {
        const view = this._getCurrentView();
        this._setRegion('[data-region="view-content"]', renderViewContent(view, this.state));
    }

    _renderRecordsListRegion() {
        const records = this._filterRecords(this._doc?.records || []);
        this._setRegion('[data-region="records-list"]', renderRecordsList(records, records.length, this.state));
    }

    _renderRecordInspectorRegion() {
        const record = this.state.selectedRecordId ? this._getRecord(this.state.selectedRecordId) : null;
        this._setRegion('[data-region="record-inspector"]', renderRecordInspector(record, this._doc, this.state));
    }

    _renderRecordEditorRegion() {
        const record = this.state.editingRecordId ? this._getRecord(this.state.editingRecordId) : null;
        const html = this.state.editingRecordId !== null || this.state.editingRecordType
            ? renderRecordEditor(record, this.state.editingRecordType, this._doc, this.state)
            : '';
        this._setRegion('[data-region="record-editor"]', html);
    }

    _renderWkwListRegion() {
        const records = (this._doc?.records || []).filter(record => record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw));
        this._setRegion('[data-region="wkw-list"]', renderWkwList(records, this.state));
    }

    _renderWkwEditorRegion() {
        const record = this.state.wkwEditingId && this.state.wkwEditingId !== 'new' ? this._getRecord(this.state.wkwEditingId) : null;
        this._setRegion('[data-region="wkw-editor"]', renderWkwEditor(record, this.state));
    }

    _showError(error) {
        const message = error?.message || String(error || 'Unknown error');
        this.state.lastError = message;
        this.logger?.warn?.('UI action failed', { error });
        try { this.platform?.notify?.('error', message); } catch { /* ignore */ }
        this._renderBanners();
    }

    _showSuccess(message) {
        this.state.lastSuccess = String(message || '');
        if (this._successTimer !== null) this._clearTimeout(this._successTimer);
        this._successTimer = this._setTimeout(() => {
            this._successTimer = null;
            this.state.lastSuccess = null;
            this._renderBanners();
        }, 5000);
        this._renderBanners();
    }

    _clearError() {
        this.state.lastError = null;
        this._renderBanners();
    }

    _clearSuccess() {
        this.state.lastSuccess = null;
        if (this._successTimer !== null) {
            this._clearTimeout(this._successTimer);
            this._successTimer = null;
        }
        this._renderBanners();
    }

    _confirm(message) {
        const confirmFn = this.confirm || globalThis.confirm;
        if (typeof confirmFn === 'function') return Boolean(confirmFn(message));
        return true;
    }

    _downloadText(filename, text, mime = 'application/json') {
        if (typeof this.download === 'function') {
            this.download({ filename, text, mime });
            return true;
        }
        const doc = this.document;
        const BlobCtor = globalThis.Blob;
        const URLApi = globalThis.URL;
        if (!doc || typeof doc.createElement !== 'function' || typeof BlobCtor !== 'function' || !URLApi || typeof URLApi.createObjectURL !== 'function') {
            throw new NexusError('Download is not available in this environment', { code: ErrorCodes.UI_FAILED });
        }
        const blob = new BlobCtor([text], { type: mime });
        const url = URLApi.createObjectURL(blob);
        const anchor = doc.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = 'none';
        (doc.body || doc.documentElement || doc).appendChild(anchor);
        try { anchor.click(); } catch { /* ignore */ }
        try { anchor.remove(); } catch { /* ignore */ }
        try { URLApi.revokeObjectURL(url); } catch { /* ignore */ }
        return true;
    }

    async _readFileBytes(file) {
        if (!file) throw new NexusError('No file selected', { code: ErrorCodes.VALIDATION_ERROR });
        if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer());
        if (typeof globalThis.FileReader === 'function') {
            return new Promise((resolve, reject) => {
                const reader = new globalThis.FileReader();
                reader.onload = () => resolve(new Uint8Array(reader.result));
                reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
                reader.readAsArrayBuffer(file);
            });
        }
        throw new NexusError('Binary file reading is not available', { code: ErrorCodes.UI_FAILED });
    }

    async _readFileText(file) {
        if (!file) throw new NexusError('No file selected', { code: ErrorCodes.VALIDATION_ERROR });
        if (typeof file.text === 'function') return file.text();
        if (typeof this.fileReader === 'function') return this.fileReader(file);
        if (typeof globalThis.FileReader === 'function') {
            return new Promise((resolve, reject) => {
                const reader = new globalThis.FileReader();
                reader.onload = () => resolve(String(reader.result ?? ''));
                reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
                reader.readAsText(file);
            });
        }
        throw new NexusError('File reading is not available', { code: ErrorCodes.UI_FAILED });
    }

    async _refreshAuxData() {
        const chatId = this._currentChatId();
        const store = this._service('persistence.canonical');
        const jobs = this._service('jobs.service');
        const compatibility = this._service('compatibility.v1');
        const integration = this._service('integration.sillytavern');
        if (chatId && store && typeof store.listSnapshots === 'function') {
            try { this._snapshots = await store.listSnapshots(chatId); } catch { this._snapshots = []; }
        } else {
            this._snapshots = [];
        }
        if (jobs && typeof jobs.listJobs === 'function') {
            try {
                const all = jobs.listJobs();
                this._jobsRecent = all.slice(-20).reverse();
            } catch {
                this._jobsRecent = [];
            }
        } else {
            this._jobsRecent = [];
        }
        if (compatibility && typeof compatibility.getV1Snapshot === 'function') {
            try {
                const snapshot = compatibility.getV1Snapshot();
                const settings = isPlainObject(snapshot?.settings) ? snapshot.settings : null;
                const wkwSettings = isPlainObject(snapshot?.wkwSettings) ? snapshot.wkwSettings : null;
                const inlineAvatars = isPlainObject(snapshot?.inlineAvatars) ? snapshot.inlineAvatars : null;
                this._v1Summary = {
                    hasV1Data: typeof compatibility.hasV1Data === 'function' ? Boolean(compatibility.hasV1Data()) : Boolean(settings || snapshot?.chatMemory || snapshot?.wkwData || wkwSettings || inlineAvatars),
                    settings,
                    wkwSettings,
                    chatMemory: snapshot?.chatMemory || null,
                    wkwData: snapshot?.wkwData || null,
                    inlineAvatars,
                    wkwItemCount: Array.isArray(snapshot?.wkwData?.items) ? snapshot.wkwData.items.length : 0,
                    inlineAvatarCount: isPlainObject(inlineAvatars?.characters) ? Object.keys(inlineAvatars.characters).length : 0,
                    lorebookTarget: settings?.lorebook?.targetName || '',
                    lorebookEnabled: Boolean(settings?.lorebook?.enabled),
                };
            } catch {
                this._v1Summary = null;
            }
        } else {
            this._v1Summary = null;
        }
        if (chatId && store?.indexedDB && (typeof store.indexedDB.listAssetMetadata === 'function' || typeof store.indexedDB.listAssets === 'function')) {
            try {
                const assets = await (typeof store.indexedDB.listAssetMetadata === 'function' ? store.indexedDB.listAssetMetadata(chatId) : store.indexedDB.listAssets(chatId));
                this._icaAssets = assets.filter(asset => asset?.kind === 'ica-image').map(asset => ({
                    assetId: asset.assetId, label: asset.label, category: asset.category,
                    assetType: asset.assetType, characterName: asset.characterName,
                    mimeType: asset.mimeType, size: asset.size, importedAt: asset.importedAt,
                }));
            } catch { this._icaAssets = []; }
        } else {
            this._icaAssets = [];
        }
        if (integration) {
            try { this._icaSettings = typeof integration.getIcaSettings === 'function' ? integration.getIcaSettings() : null; } catch { this._icaSettings = null; }
            try {
                this._icaScene = typeof integration.getIcaSceneContext === 'function'
                    ? integration.getIcaSceneContext(this._doc, { chatId, activeCharacters: this._activeCharacters(), recentMessages: this._recentMessages() })
                    : null;
            } catch {
                this._icaScene = null;
            }
        } else {
            this._icaSettings = null;
            this._icaScene = null;
        }
    }

    async refresh({ reloadDoc = true } = {}) {
        if (this._disposed) return false;
        await this._loadDoc({ force: reloadDoc });
        await this._refreshAuxData();
        this._renderChrome();
        this._renderMain();
        return true;
    }

    _onRootClick(event) {
        if (this._disposed) return;
        const target = event?.target;
        if (!target) return;
        const modalLayer = this.root.querySelector('[data-nmv2-modal]');
        if (modalLayer && target === modalLayer) {
            this._closeModal();
            return;
        }
        const modalAction = typeof target.closest === 'function' ? target.closest('[data-modal-action]') : null;
        if (modalAction) {
            void this._handleModalAction(modalAction.dataset.modalAction).catch(error => this._showError(error));
            return;
        }
        const actionElement = typeof target.closest === 'function' ? target.closest('[data-action]') : null;
        if (!actionElement) return;
        const action = actionElement.dataset.action;
        if (!action) return;
        void this._handleAction(action, actionElement, event).catch(error => this._showError(error));
    }

    _onRootChange(event) {
        if (this._disposed) return;
        const target = event?.target;
        if (!target || typeof target.closest !== 'function') return;
        const setting = target.closest('[data-setting]');
        if (setting) {
            const token = setting.type === 'checkbox' ? Boolean(setting.checked) : String(setting.value ?? '');
            if (this._settingInputValues.get(setting) === token) return;
            void this._handleSettingChange(setting).catch(error => this._showError(error));
            return;
        }
        const editorType = target.closest('[data-editor-type]');
        if (editorType) {
            this.state.editingRecordType = editorType.value || 'entity';
            this._renderRecordEditorRegion();
            this._scrollTo('#nm-ed-title') || this._scrollTo('#nmv2-record-editor');
            return;
        }
        const fileInput = target.closest('[data-file="import-json"]');
        if (fileInput) {
            const file = fileInput.files?.[0];
            if (file) {
                void this._handleImportJsonFile(file).catch(error => this._showError(error));
            }
            try { fileInput.value = ''; } catch { /* ignore */ }
            return;
        }
        const filter = target.closest('[data-filter]');
        if (filter) {
            this._handleFilterChange(filter);
        }
    }

    _onRootInput(event) {
        if (this._disposed) return;
        const target = event?.target;
        if (!target || typeof target.closest !== 'function') return;
        const setting = target.closest('[data-setting]');
        if (setting && setting.tagName === 'INPUT' && (setting.type === 'text' || setting.dataset.settingType === 'string')) {
            const token = String(setting.value ?? '');
            if (this._settingInputValues.get(setting) !== token) {
                void this._handleSettingChange(setting).catch(error => this._showError(error));
            }
            return;
        }
        const filter = target.closest('[data-filter]');
        if (!filter) return;
        const name = filter.dataset.filter;
        if (name === 'view-search') {
            this.state.viewSearch = filter.value || '';
            this.state.viewLimit = 100;
            this._scheduleRender(() => this._renderViewContentRegion());
        } else if (name === 'record-search') {
            this.state.recordSearch = filter.value || '';
            this.state.recordLimit = 50;
            this._scheduleRender(() => this._renderRecordsListRegion());
        } else if (name === 'wkw-search') {
            this.state.wkwSearch = filter.value || '';
            this.state.wkwLimit = 50;
            this._scheduleRender(() => this._renderWkwListRegion());
        }
    }

    _onRootKeydown(event) {
        if (this._disposed) return;
        if (event?.key === 'Escape' && this.state.modal) {
            this._closeModal();
            return;
        }
        if (event?.key === 'Enter' || event?.key === ' ') {
            const target = event.target;
            const roleButton = target && typeof target.closest === 'function' ? target.closest('[role="button"]') : null;
            if (roleButton) {
                event.preventDefault?.();
                const action = roleButton.dataset.action;
                if (action) void this._handleAction(action, roleButton, event).catch(error => this._showError(error));
            }
        }
    }

    _onDocumentKeydown(event) {
        if (this._disposed) return;
        if (event?.key === 'Escape' && this.state.modal) this._closeModal();
    }

    _handleFilterChange(element) {
        const name = element.dataset.filter;
        const value = element.type === 'checkbox' ? Boolean(element.checked) : element.value;
        if (name === 'view-search') {
            this.state.viewSearch = value || '';
            this.state.viewLimit = 100;
            this._renderViewContentRegion();
        } else if (name === 'view-character') {
            this.state.character = value || '';
            this.state.viewLimit = 100;
            this._renderViewContentRegion();
        } else if (name === 'view-include-global') {
            this.state.includeGlobal = Boolean(value);
            this.state.viewLimit = 100;
            this._renderViewContentRegion();
        } else if (name === 'view-include-historical') {
            this.state.includeHistorical = Boolean(value);
            this.state.viewLimit = 100;
            this._renderViewContentRegion();
        } else if (name === 'view-include-objective') {
            this.state.includeObjectiveCanon = Boolean(value);
            this.state.viewLimit = 100;
            this._renderViewContentRegion();
        } else if (name === 'record-search') {
            this.state.recordSearch = value || '';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-type') {
            this.state.recordType = value || 'all';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-lifecycle') {
            this.state.recordLifecycle = value || 'all';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-protection') {
            this.state.recordProtection = value || 'all';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-scope') {
            this.state.recordScope = value || 'all';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-character') {
            this.state.recordCharacter = value || '';
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-min-confidence') {
            this.state.recordMinConfidence = value;
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'record-conflicts-only') {
            this.state.recordConflictsOnly = Boolean(value);
            this.state.recordLimit = 50;
            this._renderRecordsListRegion();
        } else if (name === 'wkw-search') {
            this.state.wkwSearch = value || '';
            this.state.wkwLimit = 50;
            this._renderWkwListRegion();
        }
    }

    async _handleSettingChange(element) {
        const path = element.dataset.setting;
        if (!path) return;
        const type = element.dataset.settingType || 'string';
        let value;
        if (type === 'boolean') value = Boolean(element.checked);
        else if (type === 'number') {
            if (String(element.value ?? '').trim() === '') value = undefined;
            else {
                const number = Number(element.value);
                if (!Number.isFinite(number)) throw new NexusError(`Setting "${path}" requires a number`, { code: ErrorCodes.CONFIG_ERROR });
                value = number;
            }
        } else if (type === 'json') {
            try { value = JSON.parse(String(element.value || '[]')); }
            catch { throw new NexusError(`Setting "${path}" requires valid JSON`, { code: ErrorCodes.CONFIG_ERROR }); }
            if (!Array.isArray(value)) throw new NexusError(`Setting "${path}" must be a JSON array`, { code: ErrorCodes.CONFIG_ERROR });
        } else value = String(element.value ?? '');
        const config = this._requireService('config');
        try {
            config.set(path, value);
            await config.save();
            this._settingInputValues.set(element, type === 'boolean' ? Boolean(element.checked) : String(element.value ?? ''));
            if (path === 'ica' || path.startsWith('ica.')) {
                const integration = this._service('integration.sillytavern');
                if (typeof integration?.refreshIca === 'function') await integration.refreshIca({ chatId: this._currentChatId(), invalidateAssets: false });
                try { this._icaSettings = integration?.getIcaSettings?.() || null; } catch { this._icaSettings = null; }
            }
            this._lastAction = `Saved ${path}`;
            this._showSuccess(`Saved ${path}.`);
            this._renderStatusOnly();
        } catch (error) {
            this._showError(error);
            if (this.state.nav === 'settings') this._renderMain();
        }
    }

    async _handleAction(action, element) {
        const recordId = element?.dataset?.recordId || null;
        const syncActions = new Set([
            'nav', 'dismiss-error', 'dismiss-success', 'toggle-compact', 'close-modal',
            'select-record', 'new-record-from-select', 'edit-record', 'cancel-edit',
            'clear-record-filters', 'record-load-more', 'view-load-more', 'wkw-load-more',
            'wkw-new', 'wkw-edit', 'wkw-cancel',
        ]);
        if (syncActions.has(action)) {
            await this._handleSyncAction(action, element, recordId);
            return;
        }
        const key = `${action}:${recordId || element?.dataset?.nav || ''}`;
        if (this._busy.has(key)) return;
        this._busy.add(key);
        this._renderStatusOnly();
        try {
            await this._handleAsyncAction(action, element, recordId);
        } catch (error) {
            this._showError(error);
        } finally {
            this._busy.delete(key);
            this._renderStatusOnly();
        }
    }

    async _handleSyncAction(action, element, recordId) {
        if (action === 'nav') {
            await this._handleNav(element?.dataset?.nav);
            return;
        }
        if (action === 'dismiss-error') {
            this._clearError();
            return;
        }
        if (action === 'dismiss-success') {
            this._clearSuccess();
            return;
        }
        if (action === 'toggle-compact') {
            this.state.compact = !this.state.compact;
            this._renderChrome();
            return;
        }
        if (action === 'close-modal') {
            this._closeModal();
            return;
        }
        if (action === 'select-record') {
            await this._handleSelectRecord(recordId);
            return;
        }
        if (action === 'new-record-from-select') {
            const select = this.root.querySelector('[data-editor-new-type]');
            await this._handleNewRecord(select?.value || 'entity');
            return;
        }
        if (action === 'edit-record') {
            await this._handleEditRecord(recordId, element);
            return;
        }
        if (action === 'cancel-edit') {
            this.state.editingRecordId = null;
            this.state.editingRecordType = null;
            this._renderRecordEditorRegion();
            return;
        }
        if (action === 'clear-record-filters') {
            this.state.recordSearch = '';
            this.state.recordType = 'all';
            this.state.recordLifecycle = 'all';
            this.state.recordProtection = 'all';
            this.state.recordScope = 'all';
            this.state.recordCharacter = '';
            this.state.recordMinConfidence = '';
            this.state.recordConflictsOnly = false;
            this.state.recordLimit = 50;
            this._renderMain();
            return;
        }
        if (action === 'record-load-more') {
            this.state.recordLimit += 50;
            this._renderRecordsListRegion();
            return;
        }
        if (action === 'view-load-more') {
            this.state.viewLimit += 100;
            this._renderViewContentRegion();
            return;
        }
        if (action === 'wkw-load-more') {
            this.state.wkwLimit += 50;
            this._renderWkwListRegion();
            return;
        }
        if (action === 'wkw-new') {
            await this._handleWkwNew();
            return;
        }
        if (action === 'wkw-edit') {
            await this._handleWkwEdit(recordId, element);
            return;
        }
        if (action === 'wkw-cancel') {
            this.state.wkwEditingId = null;
            this._renderWkwEditorRegion();
        }
    }

    async _handleAsyncAction(action, element, recordId) {
        switch (action) {
            case 'refresh':
                await this._handleRefresh();
                return;
            case 'ingest-chat':
                await this._handleIngestChat();
                return;
            case 'run-wkw':
                await this._handleRunWkw();
                return;
            case 'generate-recap':
                await this._handleGenerateRecap();
                return;
            case 'merge-recaps-chapter':
                await this._handleMergeRecapsChapter();
                return;
            case 'rebuild-indexes':
                await this._handleRebuildIndexes();
                return;
            case 'maintenance':
                await this._handleMaintenance();
                return;
            case 'create-snapshot':
                await this._handleCreateSnapshot();
                return;
            case 'validate-stored':
                await this._handleValidateStored();
                return;
            case 'preview-prompt':
                await this._handlePreviewPrompt();
                return;
            case 'sync-lorebook':
                await this._handleSyncLorebook();
                return;
            case 'refresh-views':
                await this._handleRefreshViews();
                return;
            case 'export-nif':
                await this._handleExportNif();
                return;
            case 'export-json':
                await this._handleExportJson();
                return;
            case 'import-json':
                await this._handleImportJsonAction();
                return;
            case 'migration-preview':
                await this._handleMigrationPreview();
                return;
            case 'migration-apply':
                await this._handleMigrationApply();
                return;
            case 'migration-rollback':
                await this._handleMigrationRollback();
                return;
            case 'migration-recover':
                await this._handleMigrationRecover();
                return;
            case 'reset-chat':
                await this._handleResetChat();
                return;
            case 'save-record':
                await this._handleSaveRecord();
                return;
            case 'delete-record':
                await this._handleDeleteRecord(recordId);
                return;
            case 'transition-lifecycle':
                await this._handleTransitionLifecycle(recordId, element?.dataset?.status);
                return;
            case 'set-protection':
                await this._handleSetProtection(recordId, element?.dataset?.level);
                return;
            case 'merge-entity':
                await this._handleMergeEntity(recordId);
                return;
            case 'wkw-save':
                await this._handleWkwSave();
                return;
            case 'wkw-delete':
                await this._handleWkwDelete(recordId);
                return;
            case 'test-ai-connection':
                await this._handleTestAiConnection();
                return;
            case 'settings-save':
                await this._handleSettingsSave();
                return;
            case 'settings-reset':
                await this._handleSettingsReset();
                return;
            case 'cancel-pending-jobs':
                await this._handleCancelPendingJobs();
                return;
            case 'clear-completed-jobs':
                await this._handleClearCompletedJobs();
                return;
            case 'recover-jobs':
                await this._handleRecoverJobs();
                return;
            case 'refresh-snapshots':
                await this._handleRefreshSnapshots();
                return;
            case 'restore-snapshot':
                await this._handleRestoreSnapshot(element?.dataset?.snapshotId);
                return;
            case 'delete-snapshot':
                await this._handleDeleteSnapshot(element?.dataset?.snapshotId);
                return;
            case 'refresh-v1':
                await this._handleRefreshV1();
                return;
            case 'refresh-ica':
                await this._handleRefreshIca();
                return;
            case 'refresh-jobs':
                await this._handleRefreshJobs();
                return;
            default:
                throw new NexusError(`Unknown UI action "${action}"`, { code: ErrorCodes.UI_FAILED });
        }
    }

    async _handleNav(nav) {
        if (!nav) return;
        this.state.nav = nav;
        if (VIEW_LABELS[nav]) {
            this.state.viewName = nav;
            this.state.viewLimit = 100;
        }
        this.state.editingRecordId = null;
        this.state.editingRecordType = null;
        this.state.wkwEditingId = null;
        await this._loadDoc();
        await this._refreshAuxData();
        this._renderChrome();
        this._renderMain();
    }

    async _handleSelectRecord(recordId) {
        if (!recordId) return;
        await this._loadDoc();
        this.state.selectedRecordId = recordId;
        this.state.editingRecordId = null;
        this.state.editingRecordType = null;
        this.state.nav = 'records';
        this._renderChrome();
        this._renderMain();
        this._scrollTo('[data-region="record-inspector"]', { block: 'start' });
    }

    async _handleNewRecord(type) {
        await this._loadDoc();
        this.state.nav = 'records';
        this.state.selectedRecordId = null;
        this.state.editingRecordId = null;
        this.state.editingRecordType = RECORD_TYPES.includes(type) ? type : 'entity';
        this._renderChrome();
        this._renderMain();
        this._scrollTo('#nm-ed-title') || this._scrollTo('#nmv2-record-editor');
    }

    async _handleEditRecord(recordId, triggerElement = null) {
        await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        this.state.nav = 'records';
        this.state.selectedRecordId = recordId;
        this.state.editingRecordId = recordId;
        this.state.editingRecordType = record.type;
        const anchor = triggerElement?.closest?.('.nmv2-card')
            || [...(this.root.querySelectorAll?.('.nmv2-card[data-record-id], .nmv2-card[data-action="select-record"]') || [])]
                .find(item => String(item.dataset?.recordId || '') === String(recordId));
        this._renderChrome();
        this._renderRecordEditorRegion();
        const region = this.root.querySelector('[data-region="record-editor"]');
        if (anchor?.parentNode && typeof anchor.parentNode.insertBefore === 'function' && region) {
            anchor.parentNode.insertBefore(region, anchor.nextSibling);
            anchor.classList.add('nmv2-editor');
        } else {
            this._renderMain();
        }
        // Keep the current scroll position; the editor is placed beside its entry.
    }

    async _handleSaveRecord() {
        const canonical = this._requireService('domain.canonical');
        const doc = await this._loadDoc();
        const container = this.root.querySelector('#nmv2-record-editor-fields') || this.root.querySelector('#nmv2-record-editor');
        if (!container) throw new NexusError('Record editor is not available', { code: ErrorCodes.UI_FAILED });
        const editing = this.state.editingRecordId ? this._getRecord(this.state.editingRecordId) : null;
        const type = editing?.type || this.state.editingRecordType || 'entity';
        const changes = parseRecordEditorFields(container, type, { existingRecord: editing });
        let savedRecord;
        if (editing) {
            savedRecord = canonical.updateRecord(editing, changes, { now: this.clock(), reason: 'ui edit', changedBy: 'ui' });
            this._replaceRecord(doc, savedRecord);
        } else {
            const chatId = this._currentChatId();
            const scope = isPlainObject(changes.scope) ? deepClone(changes.scope) : { kind: 'story', id: chatId, label: chatId, metadata: { owner: chatId, shared: false } };
            if (!scope.kind) scope.kind = 'story';
            if (scope.kind === 'story' || scope.kind === 'chat') {
                if (!scope.id) scope.id = chatId;
                scope.metadata = { ...(isPlainObject(scope.metadata) ? scope.metadata : {}), owner: scope.metadata?.owner || scope.id, shared: false };
            } else if (scope.kind === 'global') {
                scope.shared = Boolean(scope.shared);
                scope.metadata = { ...(isPlainObject(scope.metadata) ? scope.metadata : {}), owner: 'global', shared: scope.shared };
            }
            const base = {
                type,
                scope,
                sourceEvidence: [{ kind: 'direct_statement', ref: 'ui:manual', excerpt: 'Manual entry via Nexus Memory v2 UI', confidence: 0.8 }],
                confidence: 0.8,
                lifecycle: { status: 'active' },
                protection: { level: 'none', locked: false },
                revision: { number: 1 },
                metadata: {},
                extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
                commitments: [],
            };
            const data = deepMerge(base, changes);
            data.type = type;
            if (type === 'knowledge_claim') {
                const wkw = isPlainObject(data.extensions?.wkw) ? deepClone(data.extensions.wkw) : {};
                const fact = String(wkw.fact || data.claim || '').trim();
                if (fact) {
                    wkw.fact = fact;
                    wkw.normalizedFact = fact.toLowerCase();
                }
                if (!Array.isArray(wkw.knownBy)) wkw.knownBy = [];
                if (!Array.isArray(wkw.unknownTo)) wkw.unknownTo = [];
                if (!Array.isArray(wkw.suspectedBy)) wkw.suspectedBy = [];
                if (!Array.isArray(wkw.hidingFrom)) wkw.hidingFrom = [];
                if (!Array.isArray(wkw.falseBeliefs)) wkw.falseBeliefs = [];
                if (!isPlainObject(wkw.characterStates)) wkw.characterStates = {};
                if (!Array.isArray(wkw.disclosureHistory)) wkw.disclosureHistory = [];
                data.extensions = { ...(isPlainObject(data.extensions) ? data.extensions : {}), wkw };
            }
            savedRecord = canonical.createRecord(type, data, { now: this.clock() });
            doc.records.push(savedRecord);
        }
        await this._saveDoc(doc, { reason: editing ? 'ui-edit-record' : 'ui-create-record' });
        this.state.selectedRecordId = savedRecord.id;
        this.state.editingRecordId = null;
        this.state.editingRecordType = null;
        this._lastAction = `Saved ${savedRecord.type} ${savedRecord.id}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Saved ${savedRecord.type} ${savedRecord.id}.`);
    }

    async _handleDeleteRecord(recordId) {
        if (!recordId) return;
        if (!this._confirm(`Delete record ${recordId}?`)) return;
        const doc = await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        doc.records = doc.records.filter(item => item.id !== recordId);
        await this._saveDoc(doc, { reason: 'ui-delete-record' });
        if (this.state.selectedRecordId === recordId) this.state.selectedRecordId = null;
        if (this.state.editingRecordId === recordId) {
            this.state.editingRecordId = null;
            this.state.editingRecordType = null;
        }
        if (this.state.wkwEditingId === recordId) this.state.wkwEditingId = null;
        this._lastAction = `Deleted ${recordId}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Deleted ${recordId}.`);
    }

    async _handleTransitionLifecycle(recordId, status) {
        if (!recordId || !status) return;
        const canonical = this._requireService('domain.canonical');
        const doc = await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        const updated = canonical.transitionLifecycle(record, status, { now: this.clock(), reason: 'ui lifecycle transition', changedBy: 'ui' });
        this._replaceRecord(doc, updated);
        await this._saveDoc(doc, { reason: 'ui-lifecycle' });
        this._lastAction = `Lifecycle ${recordId} → ${status}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Lifecycle updated to ${status}.`);
    }

    async _handleSetProtection(recordId, level) {
        if (!recordId || !level) return;
        const canonical = this._requireService('domain.canonical');
        const doc = await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        const protection = { ...(isPlainObject(record.protection) ? record.protection : {}), level };
        if (level === 'locked') {
            protection.locked = true;
            protection.pinned = false;
        } else if (level === 'canon') {
            protection.pinned = true;
            protection.locked = false;
        } else if (level === 'none') {
            protection.locked = false;
            protection.pinned = false;
        } else {
            protection.locked = false;
            protection.pinned = false;
        }
        const updated = canonical.updateRecord(record, { protection }, { now: this.clock(), reason: 'ui protection', changedBy: 'ui' });
        this._replaceRecord(doc, updated);
        await this._saveDoc(doc, { reason: 'ui-protection' });
        this._lastAction = `Protection ${recordId} → ${level}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Protection set to ${level}.`);
    }

    async _handleMergeEntity(sourceId) {
        if (!sourceId) return;
        const identity = this._requireService('domain.identity');
        const doc = await this._loadDoc();
        const select = this.root.querySelector('[data-merge-target]');
        const targetId = select?.value;
        if (!targetId || targetId === sourceId) throw new NexusError('Choose a different target entity to merge into', { code: ErrorCodes.VALIDATION_ERROR });
        const merged = identity.mergeEntities(doc, sourceId, targetId, { now: this.clock(), reason: 'ui merge', mergedBy: 'ui' });
        await this._saveDoc(merged, { reason: 'ui-merge-entity' });
        if (this.state.selectedRecordId === sourceId) this.state.selectedRecordId = targetId;
        if (this.state.editingRecordId === sourceId) {
            this.state.editingRecordId = null;
            this.state.editingRecordType = null;
        }
        this._lastAction = `Merged ${sourceId} into ${targetId}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Merged ${sourceId} into ${targetId}.`);
    }

    async _handleWkwNew() {
        await this._loadDoc();
        this.state.nav = 'wkw';
        this.state.wkwEditingId = 'new';
        this._renderChrome();
        this._renderMain();
        this._scrollTo('#wkw-edit-fact');
    }

    async _handleWkwEdit(recordId, triggerElement = null) {
        await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        this.state.nav = 'wkw';
        this.state.wkwEditingId = recordId;
        const anchor = triggerElement?.closest?.('.nmv2-card')
            || [...(this.root.querySelectorAll?.('.nmv2-card') || [])]
                .find(item => [...(item.querySelectorAll?.('[data-record-id]') || [])].some(button => String(button.dataset?.recordId || '') === String(recordId)));
        this._renderChrome();
        this._renderWkwEditorRegion();
        const region = this.root.querySelector('[data-region="wkw-editor"]');
        if (anchor?.parentNode && typeof anchor.parentNode.insertBefore === 'function' && region) {
            anchor.parentNode.insertBefore(region, anchor.nextSibling);
            anchor.classList.add('nmv2-editor');
        } else {
            this._renderMain();
        }
        // Keep the user's scroll position and place the editor directly after its entry.
    }

    async _handleWkwSave() {
        const canonical = this._requireService('domain.canonical');
        const doc = await this._loadDoc();
        const fact = String(this.root.querySelector('#wkw-edit-fact')?.value || '').trim();
        if (!fact) throw new NexusError('Enter a fact or secret.', { code: ErrorCodes.VALIDATION_ERROR });
        const knownBy = parseListInput(this.root.querySelector('#wkw-edit-knownby')?.value || '');
        const unknownTo = parseListInput(this.root.querySelector('#wkw-edit-unknownto')?.value || '');
        const suspectedBy = parseListInput(this.root.querySelector('#wkw-edit-suspectedby')?.value || '');
        const hidingFrom = parseListInput(this.root.querySelector('#wkw-edit-hidingfrom')?.value || '');
        const falseBeliefs = String(this.root.querySelector('#wkw-edit-falsebeliefs')?.value || '')
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean)
            .map(line => {
                const index = line.indexOf(':');
                if (index > 0) return { character: line.slice(0, index).trim(), belief: line.slice(index + 1).trim() };
                return { character: line, belief: '' };
            });
        const truthStatus = this.root.querySelector('#wkw-edit-truthstatus')?.value || 'unknown';
        const protectionLevel = this.root.querySelector('#wkw-edit-protection')?.value || 'secret';
        const editingId = this.root.querySelector('#wkw-edit-entry-id')?.value || (this.state.wkwEditingId !== 'new' ? this.state.wkwEditingId : '');
        const existing = editingId ? this._getRecord(editingId) : null;
        let savedRecord;
        if (existing) {
            const wkw = isPlainObject(existing.extensions?.wkw) ? deepClone(existing.extensions.wkw) : {};
            wkw.fact = fact;
            wkw.normalizedFact = fact.toLowerCase();
            wkw.knownBy = knownBy;
            wkw.unknownTo = unknownTo;
            wkw.suspectedBy = suspectedBy;
            wkw.hidingFrom = hidingFrom;
            wkw.falseBeliefs = falseBeliefs;
            const characterStates = isPlainObject(wkw.characterStates) ? { ...wkw.characterStates } : {};
            const ensureState = (name, patch) => {
                const key = String(name).toLowerCase();
                characterStates[key] = { ...(isPlainObject(characterStates[key]) ? characterStates[key] : {}), characterName: name, ...patch };
            };
            for (const name of knownBy) ensureState(name, { knows: true, doesNotKnow: false });
            for (const name of unknownTo) ensureState(name, { doesNotKnow: true, knows: false });
            for (const name of suspectedBy) ensureState(name, { suspects: true });
            for (const name of hidingFrom) ensureState(name, { conceals: true });
            wkw.characterStates = characterStates;
            if (!Array.isArray(wkw.disclosureHistory)) wkw.disclosureHistory = [];
            const extensions = { ...(isPlainObject(existing.extensions) ? existing.extensions : {}), wkw };
            savedRecord = canonical.updateRecord(existing, {
                claim: fact,
                truthStatus,
                protection: { ...(isPlainObject(existing.protection) ? existing.protection : {}), level: protectionLevel },
                extensions,
            }, { now: this.clock(), reason: 'ui wkw edit', changedBy: 'ui' });
            this._replaceRecord(doc, savedRecord);
        } else {
            const chatId = this._currentChatId();
            const characterStates = {};
            const addState = (name, patch) => {
                const key = String(name).toLowerCase();
                characterStates[key] = { characterName: name, ...(characterStates[key] || {}), ...patch };
            };
            for (const name of knownBy) addState(name, { knows: true, doesNotKnow: false });
            for (const name of unknownTo) addState(name, { doesNotKnow: true, knows: false });
            for (const name of suspectedBy) addState(name, { suspects: true });
            for (const name of hidingFrom) addState(name, { conceals: true });
            savedRecord = canonical.createRecord('knowledge_claim', {
                claim: fact,
                knowledgeState: knownBy.length ? 'known' : 'unknown',
                truthStatus,
                scope: { kind: 'story', id: chatId, label: chatId, metadata: { owner: chatId, shared: false } },
                sourceEvidence: [{ kind: 'direct_statement', ref: 'ui:wkw', excerpt: fact, confidence: 0.8 }],
                confidence: 0.8,
                lifecycle: { status: 'active' },
                protection: { level: protectionLevel, locked: false },
                revision: { number: 1 },
                metadata: { createdBy: 'ui-wkw' },
                extensions: {
                    wkw: {
                        fact,
                        normalizedFact: fact.toLowerCase(),
                        knownBy,
                        unknownTo,
                        suspectedBy,
                        hidingFrom,
                        falseBeliefs,
                        characterStates,
                        disclosureHistory: [],
                        publicStatus: 'private',
                    },
                    epistemic: {
                        kind: 'direct_statement',
                        establishedTruth: truthStatus === 'true',
                        requiresConfirmation: truthStatus !== 'true',
                        evidenceKinds: ['direct_statement'],
                    },
                },
            }, { now: this.clock() });
            doc.records.push(savedRecord);
        }
        await this._saveDoc(doc, { reason: 'ui-wkw-save' });
        this.state.wkwEditingId = null;
        this._lastAction = `Saved WKW ${savedRecord.id}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess('WKW entry saved.');
    }

    async _handleWkwDelete(recordId) {
        if (!recordId) return;
        if (!this._confirm(`Delete WKW entry ${recordId}?`)) return;
        const doc = await this._loadDoc();
        const record = this._getRecord(recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
        doc.records = doc.records.filter(item => item.id !== recordId);
        await this._saveDoc(doc, { reason: 'ui-wkw-delete' });
        if (this.state.wkwEditingId === recordId) this.state.wkwEditingId = null;
        if (this.state.selectedRecordId === recordId) this.state.selectedRecordId = null;
        this._lastAction = `Deleted WKW ${recordId}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess('WKW entry deleted.');
    }

    async _handleTestAiConnection() {
        const ai = this._requireService('extraction.ai');
        const result = await ai.testConnection();
        const model = result.model ? ` (model: ${result.model})` : '';
        this._lastAction = `AI connection verified: ${result.profile}`;
        this._showSuccess(`AI connection successful using "${result.profile}"${model}.`);
        this._renderMain();
    }

    async _handleSettingsSave() {
        const config = this._requireService('config');
        await config.save();
        this._lastAction = 'Settings saved';
        this._showSuccess('Settings saved.');
        this._renderStatusOnly();
    }

    async _handleSettingsReset() {
        if (!this._confirm('Reset v2 settings to defaults?')) return;
        const config = this._requireService('config');
        config.reset();
        await config.save();
        this._lastAction = 'Settings reset';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Settings reset to defaults.');
    }

    async _handleRefresh() {
        await this._loadDoc({ force: true });
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = 'Refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Refreshed.');
    }

    async _handleRefreshViews() {
        this._invalidateCaches();
        await this._loadDoc({ force: true });
        await this._refreshAuxData();
        this._lastAction = 'Views refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Views and retrieval cache refreshed.');
    }

    async _handleIngestChat() {
        const jobs = this._requireService('jobs.service');
        const chatId = this._currentChatId();
        const job = await jobs.enqueue('ingestion.ingestChat', {
            chatId,
            usePlatformChat: true,
            storyId: chatId,
            includeGlobal: false,
        }, {
            dedupeKey: `ui:ingest:${chatId}`,
            orderingKey: `ingest:${chatId}`,
            scopeKey: chatId,
        });
        this._lastAction = `Ingestion queued ${job.id}`;
        await this._refreshAuxData();
        this._renderChrome();
        if (this.state.nav === 'dashboard' || this.state.nav === 'tools') this._renderMain();
        this._showSuccess(`Ingestion queued (${job.id}).`);
        return job;
    }

    async _handleRunWkw() {
        const chat = typeof this.platform?.getChat === 'function' ? this.platform.getChat() : [];
        const total = Array.isArray(chat) ? chat.length : 0;
        if (!total) throw new NexusError('There are no chat messages available to extract.', { code: ErrorCodes.VALIDATION_ERROR });
        const body = `
            <div class="nmv2-hint">Choose the memory categories to extract. Select one, several, or all three.</div>
            <label class="nmv2-field"><span>Extraction mode</span><select class="nmv2-select" data-modal-field="manual-mode"><option value="all">All memory categories</option><option value="dynamic_wiki">Dynamic Wiki only</option><option value="character_states">Character States only</option><option value="wkw">WKW only</option><option value="custom">Custom combination</option></select></label>
            <div class="nmv2-section"><label class="nmv2-check"><input type="checkbox" value="dynamic_wiki" data-modal-category checked><span>Dynamic Wiki</span></label><label class="nmv2-check"><input type="checkbox" value="character_states" data-modal-category checked><span>Character States</span></label><label class="nmv2-check"><input type="checkbox" value="wkw" data-modal-category checked><span>WKW</span></label></div>
            <label class="nmv2-field"><span>Message range</span><select class="nmv2-select" data-modal-field="manual-range"><option value="last">Last N messages</option><option value="first">First N messages</option><option value="custom">Custom start and end</option></select></label>
            <label class="nmv2-field"><span>Number of messages (1–${total})</span><input class="nmv2-input" type="number" min="1" max="${total}" step="1" value="${total}" data-modal-field="manual-count" inputmode="numeric"></label>
            <div class="nmv2-row"><label class="nmv2-field"><span>Start message (1-based)</span><input class="nmv2-input" type="number" min="1" max="${total}" step="1" value="1" data-modal-field="manual-start" inputmode="numeric"></label>
            <label class="nmv2-field"><span>End message (1-based)</span><input class="nmv2-input" type="number" min="1" max="${total}" step="1" value="${total}" data-modal-field="manual-end" inputmode="numeric"></label></div>
            <div class="nmv2-hint">Available messages: ${total}. Manual extraction processes the selected range in bounded batches.</div>`;
        this._openModal({
            title: 'Manual Memory Extraction',
            body,
            actions: [{ label: 'Extract messages', action: 'run-manual-extraction', variant: 'primary' }, { label: 'Cancel', action: 'close' }],
        });
        return true;
    }

    async _handleManualWkwFromModal() {
        const chat = typeof this.platform?.getChat === 'function' ? this.platform.getChat() : [];
        const total = Array.isArray(chat) ? chat.length : 0;
        const mode = this.root.querySelector('[data-modal-field="manual-range"]')?.value || 'last';
        const rawCount = Number(this.root.querySelector('[data-modal-field="manual-count"]')?.value);
        if (mode !== 'custom' && (!Number.isSafeInteger(rawCount) || rawCount < 1)) {
            throw new NexusError('Enter a positive whole number of messages.', { code: ErrorCodes.VALIDATION_ERROR });
        }
        if (!total) throw new NexusError('There are no chat messages available to extract.', { code: ErrorCodes.VALIDATION_ERROR });
        let start;
        let end;
        if (mode === 'custom') {
            const rawStart = Number(this.root.querySelector('[data-modal-field="manual-start"]')?.value);
            const rawEnd = Number(this.root.querySelector('[data-modal-field="manual-end"]')?.value);
            if (!Number.isSafeInteger(rawStart) || !Number.isSafeInteger(rawEnd) || rawStart < 1 || rawEnd < rawStart || rawEnd > total) {
                throw new NexusError(`Enter a valid inclusive message range from 1 to ${total}.`, { code: ErrorCodes.VALIDATION_ERROR });
            }
            start = rawStart - 1;
            end = rawEnd - 1;
        } else {
            const count = Math.min(rawCount, total);
            start = mode === 'first' ? 0 : total - count;
            end = mode === 'first' ? count - 1 : total - 1;
        }
        const count = end - start + 1;
        const extractionMode = this.root.querySelector('[data-modal-field="manual-mode"]')?.value || 'all';
        const categories = extractionMode === 'all' ? ['dynamic_wiki', 'character_states', 'wkw']
            : extractionMode === 'custom'
                ? [...(this.root.querySelectorAll('[data-modal-category]') || [])].filter(input => input.checked).map(input => input.value)
                : [extractionMode];
        if (!categories.length || categories.some(category => !['dynamic_wiki', 'character_states', 'wkw'].includes(category))) {
            throw new NexusError('Select at least one valid memory category.', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const chatId = this._currentChatId();
        const jobs = this._requireService('jobs.service');
        this._closeModal();
        const job = await jobs.enqueue('memory.manualExtract', {
            chatId, usePlatformChat: true, storyId: chatId, includeGlobal: false, categories,
            messageRange: { start, end },
        }, {
            dedupeKey: `ui:manual-extract:${chatId}:${start}:${end}:${categories.slice().sort().join(',')}:${this.clock()}`,
            orderingKey: `manual-extract:${chatId}`,
            scopeKey: chatId,
        });
        const categoryLabels = {
            dynamic_wiki: 'Dynamic Wiki',
            character_states: 'Character States',
            wkw: 'WKW',
        };
        const selectedCategories = categories.map(category => categoryLabels[category] || category);
        this._lastAction = `Manual extraction queued · ${selectedCategories.join(' · ')} · ${count} messages`;
        await this._refreshAuxData();
        this._renderChrome();
        if (this.state.nav === 'dashboard' || this.state.nav === 'tools') this._renderMain();
        this._showSuccess(`Manual extraction queued: ${selectedCategories.join(', ')} · ${count} messages.`);
        return job;
    }

    async _handleGenerateRecap() {
        const jobs = this._requireService('jobs.service');
        const chatId = this._currentChatId();
        const job = await jobs.enqueue('recap.generate', {
            chatId,
            storyId: chatId,
            includeGlobal: false,
        }, {
            dedupeKey: `ui:recap:${chatId}`,
            orderingKey: `recap:${chatId}`,
            scopeKey: chatId,
        });
        this._lastAction = `Recap queued ${job.id}`;
        await this._refreshAuxData();
        this._renderChrome();
        if (this.state.nav === 'dashboard' || this.state.nav === 'tools') this._renderMain();
        this._showSuccess(`Recap generation queued (${job.id}).`);
        return job;
    }

    async _handleMergeRecapsChapter() {
        const canonical = this._requireService('domain.canonical');
        const doc = await this._loadDoc();
        const storyId = this._storyId();
        const recaps = doc.records.filter(record => record.type === 'recap'
            && (record.lifecycle?.status || 'active') === 'active'
            && scopeKind(record) === 'story'
            && record.scope?.id === storyId);
        if (!recaps.length) throw new NexusError('No active recaps to merge for this story.', { code: ErrorCodes.VALIDATION_ERROR });
        const existingChapters = doc.records.filter(record => record.type === 'chapter');
        const sequence = Math.max(0, ...existingChapters.map(record => Number(record.sequence) || 0)) + 1;
        const summary = recaps.map(record => record.summary || record.title || '').filter(Boolean).join('\n\n');
        const recapIds = recaps.map(record => record.id);
        const eventIds = uniqueStrings(recaps.flatMap(record => Array.isArray(record.eventIds) ? record.eventIds : []));
        const sourceEvidence = [];
        const seen = new Set();
        for (const recap of recaps) {
            for (const evidence of Array.isArray(recap.sourceEvidence) ? recap.sourceEvidence : []) {
                const key = `${evidence.ref || ''}|${evidence.messageId || ''}|${evidence.kind || ''}|${evidence.excerpt || ''}`;
                if (seen.has(key)) continue;
                seen.add(key);
                sourceEvidence.push(deepClone(evidence));
            }
        }
        const chapter = canonical.createRecord('chapter', {
            title: `Chapter ${sequence}`,
            summary: summary || `Merged ${recaps.length} recaps`,
            recapIds,
            eventIds,
            sequence,
            tags: ['merged'],
            scope: { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } },
            sourceEvidence: sourceEvidence.length ? sourceEvidence : [{ kind: 'direct_statement', ref: 'ui:merge-recaps', excerpt: 'Merged recaps into chapter', confidence: 0.8 }],
            confidence: 0.8,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: { createdBy: 'ui', mergedRecapIds: recapIds },
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: this.clock() });
        doc.records.push(chapter);
        await this._saveDoc(doc, { reason: 'ui-merge-recaps-chapter' });
        this._lastAction = `Created chapter ${chapter.id}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Created chapter ${chapter.id} from ${recaps.length} recap(s).`);
        return chapter;
    }

    async _handleRebuildIndexes() {
        const jobs = this._requireService('jobs.service');
        const chatId = this._currentChatId();
        const job = await jobs.enqueue('indexing.rebuild', { chatId }, { dedupeKey: `ui:index:${chatId}`, scopeKey: chatId });
        this._lastAction = `Index rebuild queued ${job.id}`;
        await this._refreshAuxData();
        this._renderChrome();
        if (this.state.nav === 'dashboard' || this.state.nav === 'tools') this._renderMain();
        this._showSuccess(`Index rebuild queued (${job.id}).`);
        return job;
    }

    async _handleMaintenance() {
        const jobs = this._requireService('jobs.service');
        const chatId = this._currentChatId();
        const job = await jobs.enqueue('maintenance.run', { chatId }, { dedupeKey: `ui:maintenance:${chatId}`, scopeKey: chatId });
        this._lastAction = `Maintenance queued ${job.id}`;
        await this._refreshAuxData();
        this._renderChrome();
        if (this.state.nav === 'dashboard' || this.state.nav === 'tools') this._renderMain();
        this._showSuccess(`Maintenance queued (${job.id}).`);
        return job;
    }

    async _handleCreateSnapshot() {
        const store = this._requireService('persistence.canonical');
        const doc = await this._loadDoc();
        const snapshot = await store.createSnapshot(this._currentChatId(), doc, { label: 'manual-ui', reason: 'ui', now: this.clock() });
        await this._refreshAuxData();
        this._lastAction = `Snapshot ${snapshot.id}`;
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess(`Snapshot created (${snapshot.id}).`);
        return snapshot;
    }

    async _handleValidateStored() {
        const store = this._requireService('persistence.canonical');
        const result = await store.validateStored(this._currentChatId(), { now: this.clock() });
        this._openModal({
            title: 'Stored data validation',
            body: `<div class="nmv2-hint">${result.ok ? 'Stored canonical data is valid.' : 'Stored canonical data has errors.'}</div><pre class="nmv2-pre">${escapeHtml(safeJson(result))}</pre>`,
            actions: [{ label: 'Close', action: 'close' }],
        });
        this._lastAction = result.ok ? 'Validation passed' : 'Validation failed';
        this._renderStatusOnly();
        return result;
    }

    async _handlePreviewPrompt() {
        const retrieval = this._requireService('retrieval.service');
        const doc = await this._loadDoc();
        const context = retrieval.buildContext(doc, {
            storyId: this._storyId(),
            chatId: this._currentChatId(),
            query: this.state.viewSearch || '',
            characters: this.state.character ? [this.state.character] : this._activeCharacters(),
            includeGlobal: this.state.includeGlobal,
            recentMessages: this._recentMessages(),
            now: this.clock(),
        });
        this._lastPromptPreview = context;
        const metadata = context.metadata || {};
        const body = `
            <div class="nmv2-hint">Static tokens: ${context.static?.tokens ?? 0} • Dynamic tokens: ${context.dynamic?.tokens ?? 0} • Total tokens: ${context.tokens ?? 0}</div>
            <div class="nmv2-hint">Included: ${metadata.includedCount ?? 0} • Excluded: ${metadata.excludedCount ?? 0} • Conflicts: ${metadata.conflictCount ?? 0}</div>
            <div class="nmv2-section-title"><span>Static context</span></div>
            <pre class="nmv2-pre">${escapeHtml(context.static?.text || '(empty)')}</pre>
            <div class="nmv2-section-title"><span>Dynamic context</span></div>
            <pre class="nmv2-pre">${escapeHtml(context.dynamic?.text || '(empty)')}</pre>
            <details class="nmv2-section"><summary>Retrieval metadata</summary><pre class="nmv2-pre">${escapeHtml(safeJson(metadata))}</pre></details>`;
        this._openModal({
            title: 'Prompt context preview',
            body,
            actions: [{ label: 'Close', action: 'close' }],
        });
        this._lastAction = 'Prompt preview generated';
        this._renderStatusOnly();
        return context;
    }

    async _handleSyncLorebook() {
        const integration = this._requireService('integration.sillytavern');
        const doc = await this._loadDoc();
        const result = await integration.syncLorebook({
            doc,
            storyId: this._storyId(),
            source: 'views',
            includeGlobal: this.state.includeGlobal,
            removeStale: false,
        });
        this._lastAction = 'Lorebook synced';
        this._renderStatusOnly();
        this._openModal({
            title: 'Lorebook synchronization',
            body: `<div class="nmv2-hint">Lorebook synchronization completed.</div>${renderSummaryKpis(result.summary || result, result, 'View raw JSON details')}`,
            actions: [{ label: 'Close', action: 'close' }],
        });
        this._showSuccess('Lorebook synchronized.');
        return result;
    }

    async _handleExportNif() {
        const nif = this._requireService('interchange.nif');
        const store = this._service('persistence.canonical');
        const chatId = this._currentChatId();
        const doc = await this._loadDoc();
        const settings = this.config?.get?.() || {};
        let exported;
        if (store && typeof store.load === 'function') {
            try {
                exported = await nif.exportFromStore(chatId, { settings, kind: 'backup', now: this.clock() });
            } catch (error) {
                if (/No canonical document/.test(error?.message || '')) {
                    exported = nif.export({ document: doc, settings, kind: 'backup' }, { now: this.clock() });
                } else {
                    throw error;
                }
            }
        } else {
            exported = nif.export({ document: doc, settings, kind: 'backup' }, { now: this.clock() });
        }
        const text = nif.serialize(exported);
        const filename = `nexus-memory-v2-${chatId}-${this.clock()}.nif.json`;
        this._downloadText(filename, text, 'application/json');
        this._lastExport = { filename, format: 'NIF', checksum: exported.checksum || null };
        this._lastAction = `Exported NIF ${filename}`;
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess(`Exported NIF (${filename}).`);
        return exported;
    }

    async _handleExportJson() {
        const doc = await this._loadDoc();
        const chatId = this._currentChatId();
        const text = JSON.stringify(doc, null, 2);
        const filename = `nexus-memory-v2-${chatId}-${this.clock()}.json`;
        this._downloadText(filename, text, 'application/json');
        this._lastExport = { filename, format: 'canonical-json', checksum: null };
        this._lastAction = `Exported canonical JSON ${filename}`;
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess(`Exported canonical JSON (${filename}).`);
        return doc;
    }

    async _handleImportJsonAction() {
        let input = this.root.querySelector('[data-file="import-json"]');
        if (!input) {
            this.state.nav = 'tools';
            this._renderChrome();
            this._renderMain();
            input = this.root.querySelector('[data-file="import-json"]');
        }
        if (!input) throw new NexusError('Import file input is not available', { code: ErrorCodes.UI_FAILED });
        if (typeof input.click === 'function') input.click();
        return true;
    }

    async _handleImportJsonFile(file) {
        if (/\.zip$/i.test(String(file?.name || '')) || /application\/zip/i.test(String(file?.type || ''))) {
            const pkg = parseIcaPackage(await this._readFileBytes(file));
            const doc = await this._loadDoc();
            const nif = this._requireService('interchange.nif');
            const preview = nif.previewImport(pkg.nif, { existingDocument: doc });
            if (!preview.ok) throw new NexusError('ICA package NIF preview failed', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: preview.errors } });
            this._lastImportPreview = { kind: 'ica', package: pkg, preview };
            const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : [];
            const assetSummary = pkg.icaManifest.assets.map(({ data, ...asset }) => asset);
            const body = '<div class="nmv2-hint">Scenario: ' + escapeHtml(pkg.summary.scenarioName) + ' • ' + pkg.summary.recordCount + ' canonical records • ' + pkg.summary.assetCount + ' ICA image assets • ' + pkg.summary.packageFileCount + ' package files.</div>'
                + '<div class="nmv2-hint">Memory will be imported using the selected merge policy. Card PNG/JSON, World Info and ICA images will be stored in this chat\'s private asset store. The active character card, lorebook and extension settings will not be changed.</div>'
                + (pkg.summary.captureStoppedEarly ? '<div class="nmv2-hint">The exporter stopped image capture early; available assets are still importable.</div>' : '')
                + '<div class="nmv2-grid"><label class="nmv2-field"><span>Memory import mode</span><select class="nmv2-select" data-modal-field="import-mode"><option value="merge">Merge</option><option value="replace">Replace</option></select></label>'
                + '<label class="nmv2-field"><span>Conflict policy</span><select class="nmv2-select" data-modal-field="import-conflict-policy"><option value="preserve">Preserve existing</option><option value="incoming">Use incoming</option><option value="skip">Skip conflicts</option><option value="error">Error on conflict</option></select></label></div>'
                + (preview.warnings?.length ? '<div class="nmv2-hint">' + escapeHtml(preview.warnings.join(' ')) + '</div>' : '')
                + '<details class="nmv2-section" open><summary>Memory conflicts (' + conflicts.length + ')</summary><pre class="nmv2-pre">' + escapeHtml(safeJson(conflicts)) + '</pre></details>'
                + '<details class="nmv2-section"><summary>Memory import plan</summary><pre class="nmv2-pre">' + escapeHtml(safeJson(preview.importPlan || {})) + '</pre></details>'
                + '<details class="nmv2-section"><summary>ICA asset manifest</summary><pre class="nmv2-pre">' + escapeHtml(safeJson(assetSummary)) + '</pre></details>';
            this._openModal({ title: 'ICA scenario package preview', body, actions: [{ label: 'Import Package', action: 'apply-import', variant: 'primary' }, { label: 'Cancel', action: 'close' }] });
            this._lastAction = 'ICA package previewed';
            this._renderStatusOnly();
            return preview;
        }
        const text = await this._readFileText(file);
        return this._previewImportText(text);
    }

    async _previewImportText(text) {
        let parsed;
        try {
            parsed = JSON.parse(String(text ?? ''));
        } catch (error) {
            throw new NexusError(`Import file is not valid JSON: ${error?.message || error}`, { code: ErrorCodes.VALIDATION_ERROR });
        }
        const doc = await this._loadDoc();
        const isNif = isPlainObject(parsed) && (parsed.format === 'nexus-interchange' || parsed.nifFormat || parsed.formatVersion !== undefined);
        if (isNif) {
            const nif = this._requireService('interchange.nif');
            const preview = nif.previewImport(parsed, { existingDocument: doc });
            if (!preview.ok) {
                throw new NexusError('NIF import preview failed', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: preview.errors } });
            }
            this._lastImportPreview = { kind: 'nif', parsed, preview };
            const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : [];
            const body = `
                <div class="nmv2-hint">NIF import preview: ${preview.summary?.recordCount ?? 0} record(s), ${conflicts.length} conflict(s).</div>
                <div class="nmv2-grid">
                    <label class="nmv2-field"><span>Import mode</span><select class="nmv2-select" data-modal-field="import-mode"><option value="merge">Merge</option><option value="replace">Replace</option></select></label>
                    <label class="nmv2-field"><span>Conflict policy</span><select class="nmv2-select" data-modal-field="import-conflict-policy"><option value="preserve">Preserve existing</option><option value="incoming">Use incoming</option><option value="skip">Skip conflicts</option><option value="error">Error on conflict</option></select></label>
                </div>
                ${preview.warnings?.length ? `<div class="nmv2-hint">${escapeHtml(preview.warnings.join(' '))}</div>` : ''}
                <details class="nmv2-section" open><summary>Conflicts (${conflicts.length})</summary><pre class="nmv2-pre">${escapeHtml(safeJson(conflicts))}</pre></details>
                <details class="nmv2-section"><summary>Import plan</summary><pre class="nmv2-pre">${escapeHtml(safeJson(preview.importPlan || {}))}</pre></details>`;
            this._openModal({
                title: 'NIF import preview',
                body,
                actions: [{ label: 'Apply Import', action: 'apply-import', variant: 'primary' }, { label: 'Cancel', action: 'close' }],
            });
            this._lastAction = 'NIF import previewed';
            this._renderStatusOnly();
            return preview;
        }
        const legacySnapshot = normalizeV1BackupSnapshot(parsed);
        if (legacySnapshot) {
            const migration = this._requireService('migration.v1');
            const preview = migration.preview({ chatId: this._currentChatId(), snapshot: legacySnapshot, existingDocument: doc, preserveRaw: true });
            if (!preview.ok) throw new NexusError('Legacy v1 backup preview failed', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: preview.errors } });
            this._lastImportPreview = { kind: 'v1', snapshot: legacySnapshot, preview };
            const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : [];
            const body = `
                <div class="nmv2-hint">Legacy v1 backup detected: ${preview.summary?.sourceEntryCount ?? 0} source entries, ${preview.summary?.mappedEntryCount ?? 0} mapped, ${preview.summary?.preservedEntryCount ?? 0} preserved, ${conflicts.length} conflict(s).</div>
                <div class="nmv2-grid">
                    <label class="nmv2-field"><span>Import mode</span><select class="nmv2-select" data-modal-field="import-mode"><option value="merge">Merge (recommended)</option><option value="replace">Replace current chat memory</option></select></label>
                    <label class="nmv2-field"><span>Conflict policy</span><select class="nmv2-select" data-modal-field="import-conflict-policy"><option value="preserve">Preserve existing</option><option value="incoming">Use incoming</option><option value="skip">Skip conflicts</option><option value="error">Error on conflict</option></select></label>
                </div>
                ${preview.warnings?.length ? `<div class="nmv2-hint">${escapeHtml(preview.warnings.join(' '))}</div>` : ''}
                <details class="nmv2-section" open><summary>Migration conflicts (${conflicts.length})</summary><pre class="nmv2-pre">${escapeHtml(safeJson(conflicts))}</pre></details>
                <details class="nmv2-section"><summary>Record mapping</summary><pre class="nmv2-pre">${escapeHtml(safeJson(preview.mapping || []))}</pre></details>`;
            this._openModal({ title: 'Legacy v1 backup migration preview', body, actions: [{ label: 'Migrate Backup', action: 'apply-import', variant: 'primary' }, { label: 'Cancel', action: 'close' }] });
            this._lastAction = 'Legacy v1 backup previewed';
            this._renderStatusOnly();
            return preview;
        }
        const canonical = this._requireService('domain.canonical');
        const validation = canonical.validateCanonicalDocument(parsed);
        if (!validation.ok) {
            throw new NexusError('Canonical JSON import failed validation', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors } });
        }
        this._lastImportPreview = { kind: 'canonical', parsed, validation };
        const body = `
            <div class="nmv2-hint">Canonical document import: ${parsed.records?.length ?? 0} record(s).</div>
            ${validation.warnings?.length ? `<div class="nmv2-hint">${escapeHtml(validation.warnings.join(' '))}</div>` : ''}
            <pre class="nmv2-pre">${escapeHtml(safeJson({ schemaVersion: parsed.schemaVersion, records: parsed.records?.length ?? 0, metadata: parsed.metadata || {} }))}</pre>`;
        this._openModal({
            title: 'Canonical JSON import preview',
            body,
            actions: [{ label: 'Apply Import', action: 'apply-import', variant: 'primary' }, { label: 'Cancel', action: 'close' }],
        });
        this._lastAction = 'Canonical JSON import previewed';
        this._renderStatusOnly();
        return validation;
    }

    _hashImportBytes(bytes) {
        let hash = 0x811c9dc5;
        for (const byte of bytes || []) {
            hash ^= byte;
            hash = Math.imul(hash, 0x01000193);
        }
        return (hash >>> 0).toString(36);
    }

    _hashImportText(value) {
        let hash = 0x811c9dc5;
        const text = String(value || '');
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return (hash >>> 0).toString(36);
    }

    async _applyImportFromModal() {
        const pending = this._lastImportPreview;
        if (!pending) throw new NexusError('No import preview is available', { code: ErrorCodes.VALIDATION_ERROR });
        const chatId = this._currentChatId();
        const doc = await this._loadDoc();
        if (pending.kind === 'v1') {
            const migration = this._requireService('migration.v1');
            const store = this._service('persistence.canonical');
            const mode = this.root.querySelector('[data-modal-field="import-mode"]')?.value || 'merge';
            const conflictPolicy = this.root.querySelector('[data-modal-field="import-conflict-policy"]')?.value || 'preserve';
            if (store && typeof store.createSnapshot === 'function' && doc) {
                try { await store.createSnapshot(chatId, doc, { label: 'pre-v1-backup-import', reason: 'v1-backup-import', now: this.clock() }); } catch { /* best effort */ }
            }
            const result = await migration.migrate({ chatId, snapshot: pending.snapshot, existingDocument: doc, apply: true, preserveRaw: true, mode, conflictPolicy, onProgress: payload => { this._lastAction = `Legacy migration ${payload.phase || ''} ${payload.percent ?? ''}%`.trim(); this._renderStatusOnly(); } });
            this._migrationBackup = result.backup || null;
            this._doc = null;
            await this._loadDoc({ force: true });
        } else if (pending.kind === 'ica') {
            const store = this._service('persistence.canonical');
            const nif = this._requireService('interchange.nif');
            const indexedDB = store?.indexedDB;
            if (!indexedDB || typeof indexedDB.putAsset !== 'function' || typeof indexedDB.listAssets !== 'function') {
                throw new NexusError('ICA package assets require Nexus Memory IndexedDB storage. Enable IndexedDB in SillyTavern and try again.', { code: ErrorCodes.STORAGE_ERROR });
            }
            const mode = this.root.querySelector('[data-modal-field="import-mode"]')?.value || 'merge';
            const conflictPolicy = this.root.querySelector('[data-modal-field="import-conflict-policy"]')?.value || 'preserve';
            const existingAssets = await (typeof indexedDB.listAssetMetadata === 'function' ? indexedDB.listAssetMetadata(chatId) : indexedDB.listAssets(chatId));
            const existingKeys = new Set(existingAssets.map(asset => asset.key));
            const packageText = JSON.stringify(pending.package.packageManifest);
            const encoder = new TextEncoder();
            const cardJsonBytes = encoder.encode(JSON.stringify(pending.package.cardJson));
            const worldInfoBytes = encoder.encode(JSON.stringify(pending.package.worldInfo));
            const stableManifest = {
                scenario: pending.package.packageManifest.scenario,
                files: pending.package.packageManifest.files,
                icaScenario: pending.package.icaManifest.scenario,
                icaFiles: pending.package.icaManifest.files,
                assets: pending.package.assets.map(({ data, ...asset }) => asset),
            };
            const nifBytes = pending.package.files.get(pending.package.icaManifest.files.nexusMemoryNif);
            const packageFingerprint = JSON.stringify(stableManifest)
                + [pending.package.cardPng, cardJsonBytes, worldInfoBytes, nifBytes, ...pending.package.assets.map(asset => asset.data)]
                    .map(bytes => this._hashImportBytes(bytes)).join('|');
            const packageId = 'ica_pkg_' + this._hashImportText(packageFingerprint);
            const packageAssets = [
                ...pending.package.assets.map(asset => ({
                    key: chatId + ':ica:' + packageId + ':' + asset.id, chatId, kind: 'ica-image', packageId,
                    assetId: asset.id, path: asset.path, label: asset.label || asset.id,
                    category: asset.category || '', assetType: asset.assetType || 'lore_image',
                    characterName: asset.characterName || '', mimeType: asset.mimeType,
                    sourceUrl: asset.sourceUrl || '', size: asset.data.byteLength, data: asset.data,
                })),
                { key: chatId + ':ica:' + packageId + ':card-png', chatId, kind: 'ica-card-png', packageId, path: pending.package.cardPngPath, mimeType: 'image/png', size: pending.package.cardPng.byteLength, data: pending.package.cardPng },
                { key: chatId + ':ica:' + packageId + ':card-json', chatId, kind: 'ica-card-json', packageId, path: pending.package.cardJsonPath, mimeType: 'application/json', size: cardJsonBytes.byteLength, data: cardJsonBytes },
                { key: chatId + ':ica:' + packageId + ':world-info', chatId, kind: 'ica-world-info', packageId, path: pending.package.worldInfoPath, mimeType: 'application/json', size: worldInfoBytes.byteLength, data: worldInfoBytes },
                { key: chatId + ':ica:' + packageId + ':package-manifest', chatId, kind: 'ica-package-manifest', packageId, mimeType: 'application/json', data: encoder.encode(packageText) },
                { key: chatId + ':ica:' + packageId + ':ica-manifest', chatId, kind: 'ica-asset-manifest', packageId, mimeType: 'application/json', data: encoder.encode(JSON.stringify(pending.package.icaManifest)) },
            ];
            const pendingAssets = packageAssets.filter(asset => !existingKeys.has(asset.key));
            const writtenKeys = [];
            try {
                await nif.importToStore(chatId, pending.package.nif, { mode, conflictPolicy, existingDocument: doc, now: this.clock(), targetStoryId: chatId });
                for (const asset of pendingAssets) {
                    await indexedDB.putAsset({ ...asset, importedAt: new Date(this.clock()).toISOString() });
                    writtenKeys.push(asset.key);
                }
                const config = this._requireService('config');
                const icaConfig = config.get('ica') || {};
                const characters = { ...(icaConfig.characters || {}) };
                for (const assignment of getPrimaryCharacterAvatarAssignments(pending.package.assets)) {
                    const existingKey = Object.keys(characters).find(key => String(characters[key]?.name || key).trim().toLocaleLowerCase() === assignment.characterName.toLocaleLowerCase());
                    const key = existingKey && !existingKey.includes('.') ? existingKey : icaCharacterSettingsKey(assignment.characterName);
                    if (existingKey && existingKey !== key) {
                        characters[key] = { ...characters[existingKey] };
                        delete characters[existingKey];
                    }
                    const current = characters[key] || {};
                    if (current.defaultAvatarAssetId || current.defaultAssetId || current.defaultAvatar?.assetId || current.defaultAvatar?.url) continue;
                    characters[key] = {
                        ...current,
                        id: current.id || key,
                        name: assignment.characterName,
                        defaultAvatarAssetId: assignment.assetId,
                        defaultAssetId: assignment.assetId,
                        defaultAvatar: { ...(current.defaultAvatar || {}), assetId: assignment.assetId },
                    };
                }
                config.set('ica.characters', characters);
                await config.save();
                const integration = this._service('integration.sillytavern');
                if (typeof integration?.refreshIca === 'function') await integration.refreshIca({ chatId, invalidateAssets: true });
                this._doc = null;
                await this._loadDoc({ force: true });
                this._lastAction = 'Imported ICA package ' + packageId;
                this._icaImportResult = { packageId, storedAssets: pendingAssets.length, existingAssets: packageAssets.length - pendingAssets.length };
            } catch (error) {
                for (const key of writtenKeys) {
                    try { await indexedDB.deleteAsset(key); } catch { /* best-effort rollback */ }
                }
                try { await store.save(chatId, doc, { now: this.clock(), reason: 'ica-package-import-rollback' }); } catch { /* best-effort canonical rollback */ }
                throw error;
            }
        } else if (pending.kind === 'nif') {
            const nif = this._requireService('interchange.nif');
            const store = this._service('persistence.canonical');
            const mode = this.root.querySelector('[data-modal-field="import-mode"]')?.value || 'merge';
            const conflictPolicy = this.root.querySelector('[data-modal-field="import-conflict-policy"]')?.value || 'preserve';
            if (store && typeof nif.importToStore === 'function') {
                await nif.importToStore(chatId, pending.parsed, { mode, conflictPolicy, existingDocument: doc, now: this.clock(), targetStoryId: chatId });
                this._doc = null;
                await this._loadDoc({ force: true });
            } else {
                const result = nif.import(pending.parsed, { existingDocument: doc, mode, conflictPolicy, now: this.clock(), targetStoryId: chatId });
                await this._saveDoc(result.document, { reason: 'ui-import-nif' });
            }
        } else {
            const store = this._service('persistence.canonical');
            if (store && typeof store.createSnapshot === 'function' && doc) {
                try { await store.createSnapshot(chatId, doc, { label: 'pre-ui-import', reason: 'ui-import', now: this.clock() }); } catch { /* best effort */ }
            }
            await this._saveDoc(deepClone(pending.parsed), { reason: 'ui-import-canonical' });
        }
        this._lastImportPreview = null;
        this._closeModal();
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = 'Import applied';
        this._renderChrome();
        this._renderMain();
        this._showSuccess(pending.kind === 'ica'
            ? 'ICA package imported: ' + (this._icaImportResult?.storedAssets ?? 0) + ' new asset files stored; ' + (this._icaImportResult?.existingAssets ?? 0) + ' already present.'
            : 'Import applied.');
    }

    async _handleMigrationPreview() {
        const migration = this._requireService('migration.v1');
        const doc = await this._loadDoc();
        const preview = migration.preview({ chatId: this._currentChatId(), existingDocument: doc, preserveRaw: true });
        this._migrationPreview = preview;
        const body = `
            <div class="nmv2-hint">${preview.ok ? 'Migration preview is valid.' : 'Migration preview has errors.'}</div>
            ${renderSummaryKpis(preview.summary || {}, preview, 'View raw JSON details')}
            ${preview.warnings?.length ? `<div class="nmv2-hint">${escapeHtml(preview.warnings.join(' '))}</div>` : ''}
            ${preview.errors?.length ? `<div class="nmv2-hint">${escapeHtml(preview.errors.join(' '))}</div>` : ''}
            <details class="nmv2-section"><summary>Conflicts (${preview.conflicts?.length || 0})</summary><pre class="nmv2-pre">${escapeHtml(safeJson(preview.conflicts || []))}</pre></details>`;
        this._openModal({
            title: 'v1 migration preview',
            body,
            actions: [{ label: 'Apply Migration', action: 'migration-apply', variant: 'primary' }, { label: 'Close', action: 'close' }],
        });
        this._lastAction = 'Migration previewed';
        this._renderStatusOnly();
        return preview;
    }

    async _handleMigrationApply() {
        if (!this._confirm('Apply v1 migration to the canonical v2 document for this chat?')) return;
        const migration = this._requireService('migration.v1');
        const doc = await this._loadDoc();
        const result = await migration.migrate({
            chatId: this._currentChatId(),
            existingDocument: doc,
            apply: true,
            preserveRaw: true,
            onProgress: payload => {
                this._lastAction = `Migration ${payload.phase || ''} ${payload.percent ?? ''}%`.trim();
                this._renderStatusOnly();
            },
        });
        this._migrationBackup = result.backup || null;
        this._doc = null;
        await this._loadDoc({ force: true });
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = 'Migration applied';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('v1 migration applied.');
        this._openModal({
            title: 'Migration result',
            body: `<div class="nmv2-hint">Migration completed successfully.</div>${renderSummaryKpis(result.summary || result.stats || { recordsCreated: this._doc?.records?.length || 0 }, result, 'View raw JSON details')}`,
            actions: [{ label: 'Close', action: 'close' }],
        });
        return result;
    }

    async _handleMigrationRollback() {
        const migration = this._requireService('migration.v1');
        if (!this._migrationBackup) throw new NexusError('No migration backup is available in this session. Run migration first.', { code: ErrorCodes.VALIDATION_ERROR });
        if (!this._confirm('Rollback the last v1 migration?')) return;
        const result = await migration.rollback(this._migrationBackup, { chatId: this._currentChatId(), now: this.clock() });
        this._migrationBackup = null;
        this._doc = null;
        await this._loadDoc({ force: true });
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = 'Migration rolled back';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Migration rolled back.');
        return result;
    }

    async _handleMigrationRecover() {
        const migration = this._requireService('migration.v1');
        const result = await migration.recover({ chatId: this._currentChatId(), now: this.clock() });
        this._doc = null;
        await this._loadDoc({ force: true });
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = `Migration recovery: ${result.status || 'unknown'}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Migration recovery: ${result.status || 'unknown'}.`);
        return result;
    }

    async _handleResetChat() {
        if (!this._confirm('Reset Nexus Memory v2 for this chat? A snapshot will be created first when available.')) return;
        const store = this._requireService('persistence.canonical');
        const chatId = this._currentChatId();
        const doc = await this._loadDoc();
        if (store && typeof store.createSnapshot === 'function' && doc) {
            try { await store.createSnapshot(chatId, doc, { label: 'pre-reset', reason: 'ui-reset', now: this.clock() }); } catch { /* best effort */ }
        }
        await store.remove(chatId);
        this._doc = null;
        this._invalidateCaches();
        await this._loadDoc({ force: true });
        await this._refreshAuxData();
        this._lastAction = 'Chat reset';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Chat memory reset.');
    }

    async _handleCancelPendingJobs() {
        const jobs = this._requireService('jobs.service');
        const chatId = this._currentChatId();
        const all = jobs.listJobs();
        let cancelled = 0;
        for (const job of all) {
            if (['completed', 'failed', 'cancelled'].includes(job.status)) continue;
            if (job.payload?.chatId !== chatId && job.scopeKey !== chatId) continue;
            await jobs.cancel(job.id, 'ui-cancel');
            cancelled++;
        }
        await this._refreshAuxData();
        this._lastAction = `Cancelled ${cancelled} job(s)`;
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess(`Cancelled ${cancelled} pending job(s).`);
        return cancelled;
    }

    async _handleClearCompletedJobs() {
        const jobs = this._requireService('jobs.service');
        const removed = await jobs.clearCompleted({ olderThanMs: 0 });
        await this._refreshAuxData();
        this._lastAction = `Cleared ${removed} job(s)`;
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess(`Cleared ${removed} completed job(s).`);
        return removed;
    }

    async _handleRecoverJobs() {
        const jobs = this._requireService('jobs.service');
        const stats = await jobs.recover();
        await this._refreshAuxData();
        this._lastAction = 'Jobs recovered';
        this._renderChrome();
        if (this.state.nav === 'tools' || this.state.nav === 'dashboard') this._renderMain();
        this._showSuccess('Jobs recovered.');
        return stats;
    }

    async _handleRefreshSnapshots() {
        await this._refreshAuxData();
        this._lastAction = 'Snapshots refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Snapshots refreshed.');
    }

    async _handleRestoreSnapshot(snapshotId) {
        if (!snapshotId) return;
        if (!this._confirm(`Restore snapshot ${snapshotId}?`)) return;
        const store = this._requireService('persistence.canonical');
        const chatId = this._currentChatId();
        const doc = await store.loadSnapshot(chatId, snapshotId, { now: this.clock() });
        await this._saveDoc(doc, { reason: 'ui-restore-snapshot' });
        this._invalidateCaches();
        await this._refreshAuxData();
        this._lastAction = `Restored snapshot ${snapshotId}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Snapshot ${snapshotId} restored.`);
    }

    async _handleDeleteSnapshot(snapshotId) {
        if (!snapshotId) return;
        if (!this._confirm(`Delete snapshot ${snapshotId}?`)) return;
        const store = this._requireService('persistence.canonical');
        await store.deleteSnapshot(this._currentChatId(), snapshotId);
        await this._refreshAuxData();
        this._lastAction = `Deleted snapshot ${snapshotId}`;
        this._renderChrome();
        this._renderMain();
        this._showSuccess(`Snapshot ${snapshotId} deleted.`);
    }

    async _handleRefreshV1() {
        await this._refreshAuxData();
        this._lastAction = 'v1 data refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('v1 compatibility data refreshed.');
    }

    async _handleRefreshIca() {
        await this._refreshAuxData();
        this._lastAction = 'ICA compatibility refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('ICA compatibility data refreshed.');
    }

    async _handleRefreshJobs() {
        await this._refreshAuxData();
        this._lastAction = 'Jobs refreshed';
        this._renderChrome();
        this._renderMain();
        this._showSuccess('Jobs refreshed.');
    }

    _openModal(modal) {
        this.state.modal = modal;
        this._renderModal();
    }

    _closeModal() {
        this.state.modal = null;
        this._renderModal();
    }

    async _handleModalAction(action) {
        if (action === 'close' || action === 'migration-preview-close' || action === 'prompt-preview-close' || action === 'validate-close') {
            this._closeModal();
            return;
        }
        if (action === 'apply-import') {
            await this._applyImportFromModal();
            return;
        }
        if (action === 'run-manual-extraction') {
            await this._handleManualWkwFromModal();
            return;
        }
        if (action === 'migration-apply') {
            this._closeModal();
            await this._handleMigrationApply();
            return;
        }
        this._closeModal();
    }
}
