import { ErrorCodes, NexusError, isAbortError, toNexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager } from '../core/async.js';
import { assertFunction, assertNonEmptyString, assertPlainObject } from '../core/validation.js';

export class ExtractionService {
    constructor({
        logger = createLogger({ name: 'nexus:extraction', level: 'silent' }),
        events = createEventBus({ logger }),
        async = new AsyncOperationManager({ logger }),
        domain = null,
    } = {}) {
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.domain = domain;
        this._extractors = new Map();
    }

    registerExtractor(extractor) {
        assertPlainObject(extractor, 'extractor');
        const id = assertNonEmptyString(extractor.id, 'extractor.id');
        assertFunction(extractor.extract, `extractor "${id}".extract`);
        if (extractor.supports !== undefined) assertFunction(extractor.supports, `extractor "${id}".supports`);
        if (extractor.validate !== undefined) assertFunction(extractor.validate, `extractor "${id}".validate`);
        if (this._extractors.has(id)) {
            throw new NexusError(`Extractor "${id}" is already registered`, { code: ErrorCodes.ALREADY_REGISTERED, details: { extractorId: id } });
        }
        const record = {
            id,
            supports: extractor.supports || (() => true),
            extract: extractor.extract,
            validate: extractor.validate || null,
        };
        this._extractors.set(id, record);
        return () => this._extractors.delete(id);
    }

    listExtractors() {
        return [...this._extractors.keys()];
    }

    async extract(request, { signal = null, timeoutMs = 0, extractorId = null, failFast = false } = {}) {
        const selected = [];
        if (extractorId) {
            const extractor = this._extractors.get(extractorId);
            if (!extractor) throw new NexusError(`Unknown extractor "${extractorId}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { extractorId } });
            selected.push(extractor);
        } else {
            for (const extractor of this._extractors.values()) {
                let supported = false;
                try {
                    supported = Boolean(await extractor.supports(request));
                } catch (error) {
                    this.logger.warn(`Extractor "${extractor.id}" supports() failed`, { error });
                    supported = false;
                }
                if (supported) selected.push(extractor);
            }
        }
        const results = [];
        const errors = [];
        await this.events.emit('extraction:started', { request, extractorIds: selected.map(item => item.id) });
        for (const extractor of selected) {
            await this.events.emit('extraction:extractor:started', { extractorId: extractor.id });
            try {
                const result = await this.async.run(`extraction:${extractor.id}`, opSignal => extractor.extract(request, { signal: opSignal, logger: this.logger, domain: this.domain }), { signal, timeoutMs });
                if (extractor.validate) {
                    const validation = await extractor.validate(result, request);
                    if (validation === false) throw new NexusError(`Extractor "${extractor.id}" returned an invalid result`, { code: ErrorCodes.VALIDATION_ERROR });
                    if (typeof validation === 'string' && validation) throw new NexusError(validation, { code: ErrorCodes.VALIDATION_ERROR });
                }
                results.push({ extractorId: extractor.id, result });
                await this.events.emit('extraction:extractor:completed', { extractorId: extractor.id, result });
            } catch (error) {
                if (isAbortError(error) || signal?.aborted) {
                    await this.events.emit('extraction:failed', { extractorId: extractor.id, error });
                    throw error;
                }
                const wrapped = toNexusError(error, { code: ErrorCodes.EXTRACTION_FAILED });
                errors.push({ extractorId: extractor.id, error: wrapped });
                await this.events.emit('extraction:extractor:failed', { extractorId: extractor.id, error: wrapped });
                if (failFast) {
                    await this.events.emit('extraction:failed', { extractorId: extractor.id, error: wrapped });
                    throw wrapped;
                }
            }
        }
        const report = { results, errors, extractorIds: selected.map(item => item.id) };
        await this.events.emit('extraction:completed', report);
        return report;
    }

    dispose() {
        this._extractors.clear();
    }
}

export function createExtractionModule() {
    return defineModule({
        id: 'extraction.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Extraction pipeline and extractor registry',
        dependencies: ['domain.memory'],
        provides: ['extraction.service'],
        requires: ['domain.memory'],
        init(ctx) {
            const service = new ExtractionService({
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                domain: ctx.getService('domain.memory'),
            });
            ctx.provide('extraction.service', service);
        },
        dispose(ctx) {
            if (ctx.hasService('extraction.service')) ctx.getService('extraction.service').dispose();
        },
    });
}
