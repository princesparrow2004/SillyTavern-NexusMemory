import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { assertNonEmptyString, assertPlainObject, deepClone } from '../core/validation.js';

export class PromptService {
    constructor({
        platform = null,
        logger = createLogger({ name: 'nexus:prompt', level: 'silent' }),
        events = createEventBus({ logger }),
        defaults = {},
    } = {}) {
        this.platform = platform;
        this.logger = logger;
        this.events = events;
        this.defaults = {
            placement: Number.isFinite(defaults.placement) ? defaults.placement : 0,
            depth: Number.isFinite(defaults.depth) ? defaults.depth : 0,
            role: Number.isFinite(defaults.role) ? defaults.role : 0,
        };
        this._slots = new Map();
    }

    _normalizeSlot(slot) {
        assertPlainObject(slot, 'prompt slot');
        return {
            text: String(slot.text ?? ''),
            placement: Number.isFinite(slot.placement) ? slot.placement : this.defaults.placement,
            depth: Number.isFinite(slot.depth) ? slot.depth : this.defaults.depth,
            scan: Boolean(slot.scan),
            role: Number.isFinite(slot.role) ? slot.role : this.defaults.role,
        };
    }

    _requirePlatform() {
        if (!this.platform || typeof this.platform.setExtensionPrompt !== 'function') {
            throw new NexusError('Prompt platform is not available', { code: ErrorCodes.PROMPT_FAILED });
        }
        return this.platform;
    }

    setSlot(key, slot) {
        const slotKey = assertNonEmptyString(key, 'prompt slot key');
        const normalized = this._normalizeSlot(slot);
        this._slots.set(slotKey, normalized);
        void this.events.emit('prompt:slot:set', { key: slotKey, slot: deepClone(normalized) });
        return deepClone(normalized);
    }

    getSlot(key) {
        const slot = this._slots.get(key);
        return slot ? deepClone(slot) : null;
    }

    listSlots() {
        return [...this._slots.entries()].map(([key, slot]) => ({ key, ...deepClone(slot) }));
    }

    async applySlot(key) {
        const slot = this._slots.get(key);
        if (!slot) return false;
        const platform = this._requirePlatform();
        await platform.setExtensionPrompt(key, slot.text, slot.placement, slot.depth, slot.scan, slot.role);
        await this.events.emit('prompt:slot:applied', { key });
        return true;
    }

    async applyAll() {
        const keys = [...this._slots.keys()];
        for (const key of keys) await this.applySlot(key);
        return keys.length;
    }

    async clearSlot(key) {
        const slot = this._slots.get(key);
        if (!slot) return false;
        const platform = this._requirePlatform();
        await platform.setExtensionPrompt(key, '', slot.placement, slot.depth, slot.scan, slot.role);
        this._slots.delete(key);
        await this.events.emit('prompt:slot:cleared', { key });
        return true;
    }

    async clearAll() {
        const keys = [...this._slots.keys()];
        for (const key of keys) await this.clearSlot(key);
        return keys.length;
    }

    async dispose() {
        try {
            await this.clearAll();
        } catch (error) {
            this.logger.warn('Failed to clear prompt slots during dispose', { error });
        }
        this._slots.clear();
    }
}

export function createPromptModule() {
    return defineModule({
        id: 'prompt.service',
        layer: 'prompt',
        version: '2.0.0',
        description: 'Prompt slot management and SillyTavern prompt integration',
        dependencies: ['retrieval.service'],
        provides: ['prompt.service'],
        requires: ['retrieval.service'],
        init(ctx) {
            const promptConfig = ctx.config?.get('prompt') || {};
            const service = new PromptService({
                platform: ctx.platform,
                logger: ctx.logger,
                events: ctx.events,
                defaults: {
                    placement: promptConfig.defaultPlacement,
                    depth: promptConfig.defaultDepth,
                    role: promptConfig.defaultRole,
                },
            });
            ctx.provide('prompt.service', service);
        },
        dispose(ctx) {
            if (ctx.hasService('prompt.service')) return ctx.getService('prompt.service').dispose();
        },
    });
}
