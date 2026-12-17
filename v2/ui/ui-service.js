import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { UiController } from './controller.js';

export class UiService {
    constructor({
        platform = null,
        logger = createLogger({ name: 'nexus:ui', level: 'silent' }),
        events = createEventBus({ logger }),
        config = null,
        kernel = null,
        getService = null,
        controllerFactory = null,
        clock = Date.now,
        controllerOptions = {},
    } = {}) {
        this.platform = platform;
        this.logger = logger;
        this.events = events;
        this.config = config;
        this.kernel = kernel;
        this.getService = getService;
        this.controllerFactory = controllerFactory;
        this.clock = clock;
        this.controllerOptions = controllerOptions;
        this._mounted = false;
        this._mountInfo = null;
        this._controller = null;
    }

    isMounted() {
        return this._mounted;
    }

    getMountInfo() {
        return this._mountInfo ? { ...this._mountInfo } : null;
    }

    getController() {
        return this._controller;
    }

    _requirePlatform() {
        if (!this.platform || typeof this.platform.renderTemplate !== 'function' || typeof this.platform.appendSettingsHtml !== 'function') {
            throw new NexusError('UI platform is not available', { code: ErrorCodes.UI_FAILED });
        }
        return this.platform;
    }

    _getDocument() {
        try {
            if (typeof this.platform?.getDocument === 'function') return this.platform.getDocument();
        } catch {
            /* ignore */
        }
        return this.platform?.document || globalThis.document || null;
    }

    async _bindController(rootId) {
        const doc = this._getDocument();
        if (!doc || typeof doc.getElementById !== 'function') return null;
        const root = doc.getElementById(rootId) || (typeof doc.querySelector === 'function' ? doc.querySelector(`#${rootId}`) : null);
        if (!root) return null;
        const Factory = this.controllerFactory || UiController;
        const controller = new Factory({
            root,
            document: doc,
            platform: this.platform,
            config: this.config,
            kernel: this.kernel,
            events: this.events,
            logger: this.logger,
            getService: this.getService,
            clock: this.clock,
            ...this.controllerOptions,
        });
        this._controller = controller;
        try {
            await controller.start();
        } catch (error) {
            this.logger.warn('Failed to start UI controller', { error });
            await this.events.emit('ui:error', { error });
        }
        return controller;
    }

    async mount({ templateName = 'settings', targetSelector = '#extensions_settings2', rootId = 'nexus-memory-v2-settings' } = {}) {
        if (this._mounted) return false;
        const platform = this._requirePlatform();
        let html;
        try {
            html = await platform.renderTemplate(templateName);
        } catch (error) {
            throw new NexusError(`Failed to render UI template "${templateName}": ${error?.message || error}`, {
                code: ErrorCodes.UI_FAILED,
                cause: error instanceof Error ? error : null,
            });
        }
        if (typeof html !== 'string' || !html.trim()) {
            throw new NexusError(`UI template "${templateName}" returned empty content`, { code: ErrorCodes.UI_FAILED });
        }
        try {
            await platform.appendSettingsHtml(html, targetSelector);
        } catch (error) {
            throw new NexusError(`Failed to mount UI template "${templateName}": ${error?.message || error}`, {
                code: ErrorCodes.UI_FAILED,
                cause: error instanceof Error ? error : null,
            });
        }
        this._mounted = true;
        this._mountInfo = { templateName, targetSelector, rootId };
        await this._bindController(rootId);
        await this.events.emit('ui:mounted', { ...this._mountInfo });
        return true;
    }

    async refresh(options = {}) {
        if (!this._controller) return false;
        return this._controller.refresh(options);
    }

    async unmount() {
        if (!this._mounted) return false;
        const info = this._mountInfo;
        if (this._controller) {
            try {
                await this._controller.dispose();
            } catch (error) {
                this.logger.warn('Failed to dispose UI controller', { error });
            }
            this._controller = null;
        }
        if (this.platform && typeof this.platform.removeElement === 'function') {
            try {
                await this.platform.removeElement(info.rootId);
            } catch (error) {
                this.logger.warn('Failed to remove UI root element', { error });
            }
        }
        this._mounted = false;
        this._mountInfo = null;
        await this.events.emit('ui:unmounted', { ...info });
        return true;
    }
}

export function createUiModule({ autoMount = null } = {}) {
    return defineModule({
        id: 'ui.service',
        layer: 'ui',
        version: '2.0.0',
        description: 'Settings UI mounting, canonical dashboard, views, editors and lifecycle',
        dependencies: [
            'domain.memory',
            'persistence.chat-memory',
            'extraction.service',
            'reconciliation.service',
            'retrieval.service',
            'prompt.service',
        ],
        provides: ['ui.service'],
        requires: ['prompt.service'],
        init(ctx) {
            const service = new UiService({
                platform: ctx.platform,
                logger: ctx.logger,
                events: ctx.events,
                config: ctx.config,
                kernel: ctx.kernel,
                clock: ctx.clock,
                getService: name => (ctx.hasService(name) ? ctx.getService(name) : null),
            });
            ctx.provide('ui.service', service);
        },
        async start(ctx) {
            const service = ctx.getService('ui.service');
            const shouldMount = autoMount === null ? Boolean(ctx.config?.get('ui.autoMount')) : Boolean(autoMount);
            if (!shouldMount) return;
            await service.mount({
                templateName: ctx.config?.get('ui.templateName') || 'settings',
                targetSelector: ctx.config?.get('ui.targetSelector') || '#extensions_settings2',
                rootId: ctx.config?.get('ui.rootId') || 'nexus-memory-v2-settings',
            });
        },
        async stop(ctx) {
            await ctx.getService('ui.service').unmount();
        },
    });
}
