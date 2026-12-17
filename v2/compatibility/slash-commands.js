import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { isPlainObject } from '../core/validation.js';

function normalizeSlashArg(value) {
    if (Array.isArray(value)) return value.join(' ').trim();
    return String(value ?? '').trim();
}

const HELP_TEXT = 'Nexus Memory v2 commands: /nm help | status | ingest | wkw | recap | sync | migrate | preview | reset | reconcile <recordId> [json] (or /nm-clip <text>)';

export class SlashCommandService {
    constructor({
        platform = null,
        jobs = null,
        handlers = null,
        integration = null,
        migration = null,
        store = null,
        canonical = null,
        retrieval = null,
        prompt = null,
        config = null,
        logger = createLogger({ name: 'nexus:slash', level: 'silent' }),
        clock = Date.now,
    } = {}) {
        this.platform = platform;
        this.jobs = jobs;
        this.handlers = handlers;
        this.integration = integration;
        this.migration = migration;
        this.store = store;
        this.canonical = canonical;
        this.retrieval = retrieval;
        this.prompt = prompt;
        this.config = config;
        this.logger = logger;
        this.clock = clock;
        this._registered = [];
        this._registeredNames = [];
        this._registeredWith = null;
    }

    _getContext() {
        try {
            return typeof this.platform?.getContext === 'function' ? (this.platform.getContext() || {}) : {};
        } catch {
            return {};
        }
    }

    _getChatId() {
        try {
            return String(this.platform?.getChatId?.() || 'default');
        } catch {
            return 'default';
        }
    }

    _notify(level, message) {
        try {
            this.platform?.notify?.(level, message);
        } catch {
            /* ignore */
        }
    }

    _makeArgument(ctx, description, required) {
        if (!ctx.SlashCommandArgument || !ctx.ARGUMENT_TYPE || typeof ctx.SlashCommandArgument.fromProps !== 'function') return [];
        return [ctx.SlashCommandArgument.fromProps({
            description,
            typeList: [ctx.ARGUMENT_TYPE.STRING],
            isRequired: Boolean(required),
        })];
    }

    register() {
        if (this._registeredNames.length) return true;
        const ctx = this._getContext();
        if (ctx.SlashCommandParser && ctx.SlashCommand && typeof ctx.SlashCommandParser.addCommandObject === 'function' && typeof ctx.SlashCommand.fromProps === 'function') {
            const nmCommand = ctx.SlashCommand.fromProps({
                name: 'nm',
                callback: async (_named, value) => await this.handleNm(value),
                returns: 'Nexus Memory command result',
                splitUnnamedArgument: false,
                unnamedArgumentList: this._makeArgument(ctx, 'Subcommand and arguments (help, status, ingest, wkw, recap, sync, migrate, preview, reset, reconcile)', false),
                helpString: 'Nexus Memory v2 commands. Run /nm help for options.',
            });
            const clipCommand = ctx.SlashCommand.fromProps({
                name: 'nm-clip',
                callback: async (_named, value) => await this.handleClip(value),
                returns: 'Clip extraction result',
                splitUnnamedArgument: false,
                unnamedArgumentList: this._makeArgument(ctx, 'Text to extract into Nexus Memory', true),
                helpString: 'Quick-extract canonical memory facts from a pasted or piped clip.',
            });
            ctx.SlashCommandParser.addCommandObject(nmCommand);
            ctx.SlashCommandParser.addCommandObject(clipCommand);
            this._registered = [{ name: 'nm', command: nmCommand }, { name: 'nm-clip', command: clipCommand }];
            this._registeredNames = ['nm', 'nm-clip'];
            this._registeredWith = 'parser';
            return true;
        }
        if (typeof ctx.registerSlashCommand === 'function') {
            ctx.registerSlashCommand('nm', async (_args, value) => await this.handleNm(value), [], 'Nexus Memory v2 commands (/nm help)', true, true);
            ctx.registerSlashCommand('nm-clip', async (_args, value) => await this.handleClip(value), [], 'Quick-extract canonical memory facts (/nm-clip <text>)', true, true);
            this._registeredNames = ['nm', 'nm-clip'];
            this._registeredWith = 'registerSlashCommand';
            return true;
        }
        return false;
    }

    unregister() {
        if (!this._registeredNames.length) return false;
        const ctx = this._getContext();
        if (this._registeredWith === 'parser' && ctx.SlashCommandParser) {
            const parser = ctx.SlashCommandParser;
            for (const { name, command } of this._registered) {
                try {
                    if (typeof parser.removeCommandObject === 'function') parser.removeCommandObject(name);
                    else if (typeof parser.removeCommand === 'function') parser.removeCommand(name);
                    else if (parser.commands && typeof parser.commands.delete === 'function') parser.commands.delete(name);
                    else if (parser.commandObjects && typeof parser.commandObjects.delete === 'function') parser.commandObjects.delete(name);
                } catch {
                    /* ignore */
                }
                void command;
            }
        }
        this._registered = [];
        this._registeredNames = [];
        this._registeredWith = null;
        return true;
    }

    getRegisteredCommands() {
        return [...this._registeredNames];
    }

    async _loadDoc(chatId) {
        if (!this.store || typeof this.store.load !== 'function') return null;
        try {
            return await this.store.load(chatId, { now: this.clock() });
        } catch {
            return null;
        }
    }

    async _enqueueIngest(chatId) {
        if (!this.jobs) throw new NexusError('Job scheduler is not available', { code: ErrorCodes.NOT_INITIALIZED });
        const job = await this.jobs.enqueue('ingestion.ingestChat', {
            chatId,
            usePlatformChat: true,
            storyId: chatId,
            includeGlobal: false,
        }, {
            dedupeKey: `slash:ingest:${chatId}`,
            orderingKey: `ingest:${chatId}`,
            scopeKey: chatId,
        });
        if (this.handlers?.scheduleWkwExtraction && this.config?.get?.('integration.autoWkw') !== false) {
            this.handlers.scheduleWkwExtraction({ chatId, usePlatformChat: true, storyId: chatId }, {
                dependsOn: [job.id],
                scopeKey: chatId,
            });
        }
        return job;
    }

    async _enqueueWkw(chatId) {
        if (!this.jobs) throw new NexusError('Job scheduler is not available', { code: ErrorCodes.NOT_INITIALIZED });
        return this.jobs.enqueue('wkw.extract', {
            chatId,
            usePlatformChat: true,
            storyId: chatId,
            includeGlobal: false,
        }, {
            dedupeKey: `slash:wkw:${chatId}`,
            orderingKey: `wkw:${chatId}`,
            scopeKey: chatId,
        });
    }

    async _enqueueRecap(chatId) {
        if (!this.jobs) throw new NexusError('Job scheduler is not available', { code: ErrorCodes.NOT_INITIALIZED });
        return this.jobs.enqueue('recap.generate', {
            chatId,
            storyId: chatId,
            includeGlobal: false,
        }, {
            dedupeKey: `slash:recap:${chatId}`,
            orderingKey: `recap:${chatId}`,
            scopeKey: chatId,
        });
    }

    async handleNm(rawArgs = '') {
        const parts = normalizeSlashArg(rawArgs).split(/\s+/).filter(Boolean);
        const sub = (parts[0] || 'help').toLowerCase();
        const arg = parts.slice(1).join(' ');
        const chatId = this._getChatId();
        try {
            switch (sub) {
                case 'help':
                    return HELP_TEXT;
                case 'status': {
                    const stats = this.jobs?.getStats?.() || {};
                    const status = {
                        chatId,
                        enabled: this.config?.get?.('enabled') !== false,
                        ai: this.config?.get?.('ai') || null,
                        jobs: { queued: stats.queued || 0, running: stats.running || 0, completed: stats.completed || 0, failed: stats.failed || 0 },
                    };
                    return JSON.stringify(status);
                }
                case 'ingest':
                case 'scan': {
                    const job = await this._enqueueIngest(chatId);
                    const msg = `Ingestion queued (${job.id}).`;
                    this._notify('info', msg);
                    return msg;
                }
                case 'wkw':
                case 'extract': {
                    const job = await this._enqueueWkw(chatId);
                    const msg = `WKW extraction queued (${job.id}).`;
                    this._notify('info', msg);
                    return msg;
                }
                case 'recap': {
                    const job = await this._enqueueRecap(chatId);
                    const msg = `Recap generation queued (${job.id}).`;
                    this._notify('info', msg);
                    return msg;
                }
                case 'sync':
                case 'lorebook': {
                    if (!this.integration) throw new NexusError('SillyTavern integration is not available', { code: ErrorCodes.NOT_INITIALIZED });
                    const doc = await this._loadDoc(chatId);
                    const result = await this.integration.syncLorebook({
                        doc,
                        storyId: chatId,
                        source: 'views',
                        includeGlobal: false,
                        removeStale: false,
                    });
                    const msg = `Synced ${result.synced} entries to "${result.bookName}".`;
                    this._notify('success', msg);
                    return msg;
                }
                case 'migrate': {
                    if (!this.migration) throw new NexusError('v1 migration service is not available', { code: ErrorCodes.NOT_INITIALIZED });
                    const result = await this.migration.migrate({ chatId, apply: true, preserveRaw: true });
                    const msg = `Migration ${result.applied ? 'applied' : 'previewed'}: ${result.summary?.mappedEntryCount ?? 0} mapped, ${result.summary?.preservedEntryCount ?? 0} preserved.`;
                    this._notify('success', msg);
                    return msg;
                }
                case 'preview': {
                    if (!this.retrieval) throw new NexusError('Retrieval service is not available', { code: ErrorCodes.NOT_INITIALIZED });
                    const doc = await this._loadDoc(chatId);
                    const context = this.retrieval.buildContext(doc, {
                        storyId: chatId,
                        chatId,
                        query: arg,
                        characters: [],
                        includeGlobal: false,
                        now: this.clock(),
                    });
                    return `Context preview: ${context.tokens ?? 0} tokens (static ${context.static?.tokens ?? 0}, dynamic ${context.dynamic?.tokens ?? 0}).`;
                }
                case 'reset': {
                    if (!this.store) throw new NexusError('Canonical persistence is not available', { code: ErrorCodes.NOT_INITIALIZED });
                    const doc = await this._loadDoc(chatId);
                    if (doc && typeof this.store.createSnapshot === 'function') {
                        try {
                            await this.store.createSnapshot(chatId, doc, { label: 'pre-slash-reset', reason: 'slash-reset', now: this.clock() });
                        } catch {
                            /* best effort */
                        }
                    }
                    if (typeof this.store.remove === 'function') await this.store.remove(chatId);
                    const msg = 'Chat memory reset.';
                    this._notify('info', msg);
                    return msg;
                }
                case 'reconcile': {
                    if (!this.jobs) throw new NexusError('Job scheduler is not available', { code: ErrorCodes.NOT_INITIALIZED });
                    const recordId = parts[1];
                    if (!recordId) throw new NexusError('Usage: /nm reconcile <recordId> [json proposed fields]', { code: ErrorCodes.VALIDATION_ERROR });
                    const rawJson = parts.slice(2).join(' ');
                    let proposed = {};
                    if (rawJson) {
                        try {
                            proposed = JSON.parse(rawJson);
                        } catch (error) {
                            throw new NexusError(`Invalid reconciliation JSON: ${error?.message || error}`, { code: ErrorCodes.VALIDATION_ERROR });
                        }
                        if (!isPlainObject(proposed)) throw new NexusError('Reconciliation proposed fields must be a JSON object', { code: ErrorCodes.VALIDATION_ERROR });
                    }
                    const job = await this.jobs.enqueue('reconciliation.reconcile', {
                        chatId,
                        storyId: chatId,
                        params: {
                            recordId,
                            operation: 'update',
                            proposed,
                            actor: 'user',
                            reason: 'slash command',
                        },
                    }, {
                        dedupeKey: `slash:reconcile:${chatId}:${recordId}`,
                        orderingKey: `reconcile:${chatId}`,
                        scopeKey: chatId,
                    });
                    const msg = `Reconciliation queued (${job.id}).`;
                    this._notify('info', msg);
                    return msg;
                }
                default:
                    return HELP_TEXT;
            }
        } catch (error) {
            const message = error?.message || String(error);
            this._notify('error', message);
            return `Error: ${message}`;
        }
    }

    async handleClip(rawText = '') {
        const text = normalizeSlashArg(rawText);
        if (!text) return 'Error: Provide text to /nm-clip <text>.';
        const chatId = this._getChatId();
        try {
            if (!this.jobs) throw new NexusError('Job scheduler is not available', { code: ErrorCodes.NOT_INITIALIZED });
            const chat = typeof this.platform?.getChat === 'function' ? this.platform.getChat() : [];
            const index = Array.isArray(chat) ? chat.length : 0;
            const job = await this.jobs.enqueue('ingestion.ingestMessage', {
                chatId,
                storyId: chatId,
                includeGlobal: false,
                event: {
                    type: 'received',
                    index,
                    message: { name: 'Clip', is_user: true, mes: text },
                },
            }, {
                dedupeKey: `slash:clip:${chatId}:${index}:${text.slice(0, 48)}`,
                orderingKey: `ingest:${chatId}`,
                scopeKey: chatId,
            });
            if (this.handlers?.scheduleWkwExtraction && this.config?.get?.('integration.autoWkw') !== false) {
                this.handlers.scheduleWkwExtraction({ chatId, usePlatformChat: true, storyId: chatId }, {
                    dependsOn: [job.id],
                    scopeKey: chatId,
                });
            }
            const msg = `Clip queued (${job.id}).`;
            this._notify('success', msg);
            return msg;
        } catch (error) {
            const message = error?.message || String(error);
            this._notify('error', message);
            return `Error: ${message}`;
        }
    }
}

export function createSlashCommandsModule() {
    const dependencies = [
        'integration.sillytavern',
        'jobs.service',
        'jobs.handlers',
        'migration.v1',
        'persistence.canonical',
        'domain.canonical',
        'retrieval.service',
        'prompt.service',
    ];
    return defineModule({
        id: 'compatibility.slash-commands',
        layer: 'compatibility',
        version: '2.0.0',
        description: 'SillyTavern slash commands for Nexus Memory v2',
        dependencies,
        provides: ['compatibility.slash-commands'],
        requires: dependencies,
        init(ctx) {
            const service = new SlashCommandService({
                platform: ctx.platform,
                jobs: ctx.getService('jobs.service'),
                handlers: ctx.getService('jobs.handlers'),
                integration: ctx.getService('integration.sillytavern'),
                migration: ctx.getService('migration.v1'),
                store: ctx.getService('persistence.canonical'),
                canonical: ctx.getService('domain.canonical'),
                retrieval: ctx.getService('retrieval.service'),
                prompt: ctx.getService('prompt.service'),
                config: ctx.config,
                logger: ctx.logger,
                clock: ctx.clock,
            });
            ctx.provide('compatibility.slash-commands', service);
        },
        async start(ctx) {
            if (ctx.hasService('compatibility.slash-commands')) ctx.getService('compatibility.slash-commands').register();
        },
        async stop(ctx) {
            if (ctx.hasService('compatibility.slash-commands')) ctx.getService('compatibility.slash-commands').unregister();
        },
        async dispose(ctx) {
            if (ctx.hasService('compatibility.slash-commands')) ctx.getService('compatibility.slash-commands').unregister();
        },
    });
}
