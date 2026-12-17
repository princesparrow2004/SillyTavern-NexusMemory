import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { isPlainObject } from '../core/validation.js';
import { filterRecordsByStory } from '../reconciliation/story-isolation.js';
import { VIEW_NAMES, VIEW_DEPENDENCIES } from './constants.js';
import { computeView } from './view-builders.js';

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function characterKey(character) {
    if (!character) return '';
    if (isPlainObject(character)) return String(character.id || character.name || character.characterName || '').toLowerCase();
    return String(character).toLowerCase();
}

function emptyView(viewName, storyId, warning) {
    return {
        view: viewName,
        storyId: storyId || null,
        generatedAt: new Date().toISOString(),
        entries: [],
        sections: {},
        warnings: warning ? [warning] : [],
    };
}

export class ViewProjectionEngine {
    constructor({ canonical, identity, ingestion = null, wkw = null, epistemic = null, temporal = null, scene = null, reconciliation = null, logger = null, events = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.epistemic = epistemic;
        this.temporal = temporal;
        this.scene = scene;
        this.reconciliation = reconciliation;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
        this._cache = new Map();
    }

    _services() {
        return {
            canonical: this.canonical,
            identity: this.identity,
            ingestion: this.ingestion,
            wkw: this.wkw,
            epistemic: this.epistemic,
            temporal: this.temporal,
            scene: this.scene,
            reconciliation: this.reconciliation,
        };
    }

    _viewKey(viewName, options = {}) {
        return `${viewName}|${characterKey(options.character)}|${Boolean(options.includeGlobal)}|${options.includeHistorical !== false}|${Boolean(options.includeObjectiveCanon)}`;
    }

    _syncCache(doc, storyId, includeGlobal) {
        const records = filterRecordsByStory(doc, storyId, { includeGlobal });
        const currentRevisions = new Map(records.map(record => [
            record.id,
            `${record.revision?.number ?? 1}|${record.lifecycle?.status ?? 'active'}|${JSON.stringify(record.scope)}`,
        ]));
        const currentTypes = new Map(records.map(record => [record.id, record.type]));
        let cache = this._cache.get(storyId);
        if (!cache) {
            cache = {
                docRef: doc,
                includeGlobal,
                recordRevisions: currentRevisions,
                recordTypes: currentTypes,
                views: new Map(),
                status: 'ready',
                lastUpdatedAt: isoNow(this.clock()),
                error: null,
            };
            this._cache.set(storyId, cache);
            return { cache, changedTypes: new Set(Object.values(VIEW_DEPENDENCIES).flat()), changed: true };
        }
        if (cache.docRef === doc && cache.includeGlobal === includeGlobal) {
            return { cache, changedTypes: new Set(), changed: false };
        }
        const changedTypes = new Set();
        const changedIds = [];
        for (const [id, revision] of currentRevisions) {
            if (cache.recordRevisions.get(id) !== revision) {
                changedTypes.add(currentTypes.get(id));
                changedIds.push(id);
            }
        }
        for (const [id, type] of cache.recordTypes) {
            if (!currentRevisions.has(id)) {
                changedTypes.add(type);
                changedIds.push(id);
            }
        }
        cache.docRef = doc;
        cache.includeGlobal = includeGlobal;
        cache.recordRevisions = currentRevisions;
        cache.recordTypes = currentTypes;
        cache.lastUpdatedAt = isoNow(this.clock());
        if (changedTypes.size) {
            for (const viewName of VIEW_NAMES) {
                if (!VIEW_DEPENDENCIES[viewName].some(type => changedTypes.has(type))) continue;
                for (const key of [...cache.views.keys()]) {
                    if (key.startsWith(`${viewName}|`)) cache.views.delete(key);
                }
            }
        }
        return { cache, changedTypes, changedIds, changed: changedTypes.size > 0 };
    }

    getView(doc, viewName, options = {}) {
        if (!VIEW_NAMES.includes(viewName)) {
            throw new NexusError(`Unknown memory view "${viewName}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { viewName } });
        }
        const storyId = String(options.storyId ?? '').trim();
        if (!storyId) return emptyView(viewName, null, 'storyId is required; views never default to global.');
        const includeGlobal = Boolean(options.includeGlobal);
        const { cache } = this._syncCache(doc, storyId, includeGlobal);
        const key = this._viewKey(viewName, options);
        if (cache.views.has(key)) return cache.views.get(key);
        const result = computeView(doc, viewName, { ...options, storyId, includeGlobal }, this._services());
        cache.views.set(key, result);
        return result;
    }

    getAllViews(doc, options = {}) {
        const views = {};
        for (const viewName of VIEW_NAMES) views[viewName] = this.getView(doc, viewName, options);
        return views;
    }

    updateViews(doc, { storyId, changedRecordIds = [], includeGlobal = false, failView = null, now = null } = {}) {
        const id = String(storyId ?? '').trim();
        if (!id) return { ok: false, error: 'storyId is required', updatedViews: [] };
        const existing = this._cache.get(id);
        const records = filterRecordsByStory(doc, id, { includeGlobal });
        const recordMap = new Map(records.map(record => [record.id, record]));
        const changedTypes = new Set((Array.isArray(changedRecordIds) ? changedRecordIds : [])
            .map(recordId => recordMap.get(recordId)?.type)
            .filter(Boolean));
        if (!changedTypes.size && existing) {
            return { ok: true, updatedViews: [], cached: true };
        }
        const affectedViews = VIEW_NAMES.filter(viewName => VIEW_DEPENDENCIES[viewName].some(type => changedTypes.has(type)));
        const pendingViews = new Map(existing?.views || []);
        try {
            for (const viewName of affectedViews) {
                if (failView === viewName) throw new Error(`Simulated projection failure: ${viewName}`);
                for (const key of [...pendingViews.keys()]) {
                    if (key.startsWith(`${viewName}|`)) pendingViews.delete(key);
                }
                const result = computeView(doc, viewName, { storyId: id, includeGlobal }, this._services());
                pendingViews.set(this._viewKey(viewName, { storyId: id, includeGlobal }), result);
            }
            const currentRevisions = new Map(records.map(record => [
                record.id,
                `${record.revision?.number ?? 1}|${record.lifecycle?.status ?? 'active'}|${JSON.stringify(record.scope)}`,
            ]));
            const currentTypes = new Map(records.map(record => [record.id, record.type]));
            this._cache.set(id, {
                docRef: doc,
                includeGlobal,
                recordRevisions: currentRevisions,
                recordTypes: currentTypes,
                views: pendingViews,
                status: 'ready',
                lastUpdatedAt: isoNow(now ?? this.clock()),
                error: null,
            });
            return { ok: true, updatedViews: affectedViews, cached: false };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (existing) {
                existing.status = 'failed';
                existing.error = message;
                existing.lastUpdatedAt = isoNow(now ?? this.clock());
                this._cache.set(id, existing);
            } else {
                this._cache.set(id, {
                    docRef: doc,
                    includeGlobal,
                    recordRevisions: new Map(),
                    recordTypes: new Map(),
                    views: new Map(),
                    status: 'failed',
                    lastUpdatedAt: isoNow(now ?? this.clock()),
                    error: message,
                });
            }
            return { ok: false, error: message, updatedViews: [], recovered: false, previousCachePreserved: Boolean(existing) };
        }
    }

    recoverViews(doc, { storyId, includeGlobal = false, now = null } = {}) {
        const id = String(storyId ?? '').trim();
        if (!id) return { ok: false, error: 'storyId is required', rebuilt: 0 };
        this._cache.delete(id);
        const { cache } = this._syncCache(doc, id, includeGlobal);
        const views = {};
        for (const viewName of VIEW_NAMES) {
            const result = computeView(doc, viewName, { storyId: id, includeGlobal }, this._services());
            cache.views.set(this._viewKey(viewName, { storyId: id, includeGlobal }), result);
            views[viewName] = result;
        }
        cache.status = 'ready';
        cache.error = null;
        cache.lastUpdatedAt = isoNow(now ?? this.clock());
        return { ok: true, rebuilt: VIEW_NAMES.length, views };
    }

    invalidateViews(storyId = null) {
        if (storyId) this._cache.delete(String(storyId));
        else this._cache.clear();
    }

    getProjectionStatus(storyId) {
        const cache = this._cache.get(String(storyId));
        if (!cache) {
            return { storyId: String(storyId), status: 'empty', cachedViews: [], recordCount: 0, lastUpdatedAt: null, error: null };
        }
        return {
            storyId: String(storyId),
            status: cache.status,
            cachedViews: [...cache.views.keys()],
            recordCount: cache.recordRevisions.size,
            lastUpdatedAt: cache.lastUpdatedAt,
            error: cache.error,
        };
    }

    computeView(doc, viewName, options = {}) {
        return computeView(doc, viewName, options, this._services());
    }

    dispose() {
        this._cache.clear();
    }
}

export function createViewsModule() {
    return defineModule({
        id: 'views.service',
        layer: 'ui',
        version: '2.0.0',
        description: 'Six memory views projected from canonical records with incremental caching',
        dependencies: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service', 'scene.service', 'reconciliation.service'],
        provides: ['views.service'],
        requires: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service', 'scene.service', 'reconciliation.service'],
        init(ctx) {
            const engine = new ViewProjectionEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                epistemic: ctx.getService('epistemic.service'),
                temporal: ctx.getService('temporal.service'),
                scene: ctx.getService('scene.service'),
                reconciliation: ctx.getService('reconciliation.service'),
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            ctx.provide('views.service', engine);
        },
        dispose(ctx) {
            if (ctx.hasService('views.service')) ctx.getService('views.service').dispose();
        },
    });
}
