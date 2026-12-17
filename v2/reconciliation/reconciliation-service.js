import { ErrorCodes, NexusError, isAbortError, toNexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager } from '../core/async.js';
import { assertFunction, assertNonEmptyString, assertPlainObject } from '../core/validation.js';
import { CanonReconciliationEngine } from './canon-reconciliation.js';

export class ReconciliationService {
    constructor({
        logger = createLogger({ name: 'nexus:reconciliation', level: 'silent' }),
        events = createEventBus({ logger }),
        async = new AsyncOperationManager({ logger }),
        domain = null,
    } = {}) {
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.domain = domain;
        this._strategies = new Map();
    }

    registerStrategy(strategy) {
        assertPlainObject(strategy, 'reconciliation strategy');
        const id = assertNonEmptyString(strategy.id, 'strategy.id');
        assertFunction(strategy.reconcile, `strategy "${id}".reconcile`);
        if (strategy.supports !== undefined) assertFunction(strategy.supports, `strategy "${id}".supports`);
        if (this._strategies.has(id)) {
            throw new NexusError(`Reconciliation strategy "${id}" is already registered`, { code: ErrorCodes.ALREADY_REGISTERED, details: { strategyId: id } });
        }
        const record = {
            id,
            supports: strategy.supports || (() => true),
            reconcile: strategy.reconcile,
        };
        this._strategies.set(id, record);
        return () => this._strategies.delete(id);
    }

    listStrategies() {
        return [...this._strategies.keys()];
    }

    async reconcile(candidate, context = {}, { signal = null, timeoutMs = 0, strategyId = null, failFast = false } = {}) {
        const selected = [];
        if (strategyId) {
            const strategy = this._strategies.get(strategyId);
            if (!strategy) throw new NexusError(`Unknown reconciliation strategy "${strategyId}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { strategyId } });
            selected.push(strategy);
        } else {
            for (const strategy of this._strategies.values()) {
                let supported = false;
                try {
                    supported = Boolean(await strategy.supports(candidate, context));
                } catch (error) {
                    this.logger.warn(`Reconciliation strategy "${strategy.id}" supports() failed`, { error });
                    supported = false;
                }
                if (supported) selected.push(strategy);
            }
        }
        const decisions = [];
        const errors = [];
        await this.events.emit('reconciliation:started', { candidate, strategyIds: selected.map(item => item.id) });
        for (const strategy of selected) {
            await this.events.emit('reconciliation:strategy:started', { strategyId: strategy.id });
            try {
                const decision = await this.async.run(`reconciliation:${strategy.id}`, opSignal => strategy.reconcile(candidate, context, { signal: opSignal, logger: this.logger, domain: this.domain }), { signal, timeoutMs });
                decisions.push({ strategyId: strategy.id, decision });
                await this.events.emit('reconciliation:strategy:completed', { strategyId: strategy.id, decision });
            } catch (error) {
                if (isAbortError(error) || signal?.aborted) {
                    await this.events.emit('reconciliation:failed', { strategyId: strategy.id, error });
                    throw error;
                }
                const wrapped = toNexusError(error, { code: ErrorCodes.RECONCILIATION_FAILED });
                errors.push({ strategyId: strategy.id, error: wrapped });
                await this.events.emit('reconciliation:strategy:failed', { strategyId: strategy.id, error: wrapped });
                if (failFast) {
                    await this.events.emit('reconciliation:failed', { strategyId: strategy.id, error: wrapped });
                    throw wrapped;
                }
            }
        }
        const report = { decisions, errors, strategyIds: selected.map(item => item.id) };
        await this.events.emit('reconciliation:completed', report);
        return report;
    }

    dispose() {
        this._strategies.clear();
    }
}

export function createReconciliationModule() {
    return defineModule({
        id: 'reconciliation.service',
        layer: 'reconciliation',
        version: '2.0.0',
        description: 'Reconciliation pipeline, strategy registry and canonical reconciliation engine',
        dependencies: ['domain.memory', 'domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service', 'scene.service'],
        provides: ['reconciliation.service'],
        requires: ['domain.memory', 'domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service', 'temporal.service', 'scene.service'],
        init(ctx) {
            const service = new ReconciliationService({
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                domain: ctx.getService('domain.memory'),
            });
            const canonicalEngine = new CanonReconciliationEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                epistemic: ctx.getService('epistemic.service'),
                temporal: ctx.getService('temporal.service'),
                scene: ctx.getService('scene.service'),
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            service.canonical = canonicalEngine;
            const methods = [
                'reconcileRecord',
                'reconcileAlias',
                'reconcileDuplicateEntities',
                'reconcileDisclosure',
                'reconcileKnowledgeCorrection',
                'reconcileTemporal',
                'reconcileStateExpiry',
                'assignStoryScope',
                'shareRecordToGlobal',
                'copyRecordToStory',
                'getStoryIsolationReport',
                'filterRecordsByStory',
                'getStoryRecord',
                'searchStoryRecords',
                'getStoryWkwRecords',
                'getStoryScenes',
                'getStoryTimeline',
                'buildStoryCharacterContext',
                'verifyStoryIsolation',
                'getRecordStoryScope',
            ];
            for (const name of methods) service[name] = canonicalEngine[name].bind(canonicalEngine);
            ctx.provide('reconciliation.service', service);
        },
        dispose(ctx) {
            if (ctx.hasService('reconciliation.service')) {
                const service = ctx.getService('reconciliation.service');
                if (service.canonical) service.canonical.dispose();
                service.dispose();
            }
        },
    });
}
