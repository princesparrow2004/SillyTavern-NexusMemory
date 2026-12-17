import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { sleep } from '../core/async.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { hashContent } from '../ingestion/evidence.js';
import { GenerationConfigGuard } from './generation-config.js';
import { IcaCompatibility } from './ica.js';
import { IcaInlineRenderer } from './ica-renderer.js';
import { LorebookSyncService } from './lorebook.js';
import { applyV1SettingsToConfig } from '../migration/v1-settings.js';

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

function messageText(message) {
    if (!isPlainObject(message)) return '';
    return String(message.mes ?? message.message ?? message.text ?? message.content ?? '');
}

export class SillyTavernIntegration {
    constructor({
        platform = null,
        retrieval = null,
        prompt = null,
        jobs = null,
        handlers = null,
        ingestion = null,
        wkw = null,
        store = null,
        canonical = null,
        compatibility = null,
        views = null,
        scene = null,
        identity = null,
        epistemic = null,
        config = null,
        logger = createLogger({ name: 'nexus:integration', level: 'silent' }),
        events = null,
        clock = Date.now,
        worldInfo = null,
        icaDecorator = null,
        enableIca = null,
        registerGlobalInterceptor = false,
    } = {}) {
        this.platform = platform;
        this.retrieval = retrieval;
        this.prompt = prompt;
        this.jobs = jobs;
        this.handlers = handlers;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.store = store;
        this.canonical = canonical;
        this.compatibility = compatibility;
        this.views = views;
        this.scene = scene;
        this.identity = identity;
        this.epistemic = epistemic;
        this.config = config;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
        this.registerGlobalInterceptor = Boolean(registerGlobalInterceptor);
        const integrationConfig = config?.get?.('integration') || {};
        this.enableIca = enableIca !== null ? Boolean(enableIca) : Boolean(integrationConfig.enableIca);
        this.autoIngest = integrationConfig.autoIngest !== false;
        this.autoDynamicWiki = integrationConfig.autoDynamicWiki !== false;
        this.autoCharacterStates = integrationConfig.autoCharacterStates !== false;
        this.autoWkw = integrationConfig.autoWkw !== false;
        this.autoContext = integrationConfig.autoContext !== false;
        this.autoLorebook = integrationConfig.autoLorebook !== false;
        this.contextRefreshDebounceMs = Math.max(0, Number.isFinite(integrationConfig.contextRefreshDebounceMs) ? integrationConfig.contextRefreshDebounceMs : 100);
        this.maxSeenEvents = Math.max(10, Number.isInteger(integrationConfig.maxSeenEvents) ? integrationConfig.maxSeenEvents : 500);
        this.eventDedupeTtlMs = Math.max(0, Number.isFinite(integrationConfig.eventDedupeTtlMs) ? integrationConfig.eventDedupeTtlMs : 60000);
        this._listeners = [];
        this._registeredEventNames = [];
        this._busUnsubscribers = [];
        this._epochs = new Map();
        this._queues = new Map();
        this._pending = new Set();
        this._seenEvents = new Map();
        this._refreshTimers = new Map();
        this._icaReprocessTimer = null;
        this._lastContexts = new Map();
        this._started = false;
        this._activeChatId = null;
        this._generationGuard = new GenerationConfigGuard(platform);
        this._icaRenderer = new IcaInlineRenderer({ platform, assetStore: store?.indexedDB || null, logger });
        this._ica = new IcaCompatibility({
            compatibility, identity, epistemic, assetStore: store?.indexedDB || null, config,
            decorator: typeof icaDecorator === 'function' ? icaDecorator : args => this._renderIcaMessage(args),
            logger,
        });
        this._lorebook = new LorebookSyncService({ platform, compatibility, views, worldInfo, config, logger });
    }

    _getEpoch(chatId) {
        return this._epochs.get(String(chatId)) || 0;
    }

    _bumpEpoch(chatId) {
        const key = String(chatId);
        const next = this._getEpoch(key) + 1;
        this._epochs.set(key, next);
        return next;
    }

    _isCurrent(chatId, epoch) {
        return this._getEpoch(chatId) === epoch;
    }

    _getChatId(payload = null) {
        // The live SillyTavern context is authoritative. Event payloads can carry
        // placeholder or stale IDs (including "default") during application startup.
        const activeChatId = typeof this.platform?.getChatId === 'function'
            ? String(this.platform.getChatId() || '').trim()
            : '';
        if (!activeChatId || activeChatId.toLowerCase() === 'default') return '';

        if (payload && typeof payload === 'object' && payload.chatId) {
            const eventChatId = String(payload.chatId).trim();
            if (eventChatId && eventChatId !== activeChatId) return '';
        }
        return activeChatId;
    }

    _getChat() {
        try {
            const chat = this.platform?.getChat?.();
            return Array.isArray(chat) ? chat : [];
        } catch {
            return [];
        }
    }

    _resolveMessageIndex(payload, chat) {
        let raw = payload;
        if (payload && typeof payload === 'object') {
            raw = payload.messageId ?? payload.id ?? payload.mesid ?? payload.index ?? payload.messageIndex;
        }
        if (raw === undefined || raw === null || String(raw).trim() === '') return chat.length ? chat.length - 1 : null;
        const value = Number(raw);
        if (!Number.isFinite(value)) return null;
        return Math.trunc(value);
    }

    _getMessageAt(payload, chat) {
        if (payload && typeof payload === 'object' && isPlainObject(payload.message)) {
            const index = this._resolveMessageIndex(payload, chat);
            return { index, message: payload.message };
        }
        const index = this._resolveMessageIndex(payload, chat);
        if (index === null || index < 0 || index >= chat.length) return { index, message: null };
        return { index, message: chat[index] };
    }

    _eventKey(type, payload, chatId, snapshot = null) {
        const chat = this._getChat();
        const resolved = snapshot || this._getMessageAt(payload, chat);
        const index = resolved.index;
        const message = resolved.message;
        const explicit = payload && typeof payload === 'object'
            ? (typeof payload.messageId === 'string' ? payload.messageId : (typeof payload.id === 'string' ? payload.id : ''))
            : '';
        const swipeId = message?.swipe_id ?? message?.swipeId ?? null;
        return `${type}|${chatId}|${chat.length}|${index ?? ''}|${explicit}|${hashContent(messageText(message))}|${swipeId ?? ''}`;
    }

    _isDuplicateEvent(key) {
        const now = this.clock();
        for (const [seenKey, seenAt] of this._seenEvents) {
            if (now - seenAt > this.eventDedupeTtlMs) this._seenEvents.delete(seenKey);
        }
        if (this._seenEvents.has(key)) return true;
        this._seenEvents.set(key, now);
        while (this._seenEvents.size > this.maxSeenEvents) {
            const oldest = this._seenEvents.keys().next().value;
            this._seenEvents.delete(oldest);
        }
        return false;
    }

    _track(promise) {
        if (!promise || typeof promise.then !== 'function') return promise;
        this._pending.add(promise);
        promise.finally(() => this._pending.delete(promise)).catch(() => {});
        return promise;
    }

    _enqueue(chatId, task) {
        const key = String(chatId);
        const previous = this._queues.get(key) || Promise.resolve();
        const next = previous.catch(() => {}).then(task);
        this._queues.set(key, next.catch(() => {}));
        this._track(next);
        return next;
    }

    async waitForIdle({ timeoutMs = 0, includeDebounced = false } = {}) {
        const startedAt = this.clock();
        const wait = async () => {
            while (true) {
                if (this._pending.size) {
                    await Promise.allSettled([...this._pending]);
                    continue;
                }
                if (this._refreshTimers.size) {
                    await sleep(2);
                    continue;
                }
                if (!this.jobs) return;
                const stats = this.jobs.getStats();
                const busy = stats.runningNow > 0 || stats.queued > 0 || stats.retrying > 0 || (includeDebounced && stats.debounced > 0);
                if (!busy) return;
                await sleep(2);
            }
        };
        if (!timeoutMs || timeoutMs <= 0) return wait();
        return Promise.race([
            wait(),
            new Promise((_, reject) => setTimeout(() => reject(new NexusError('Timed out waiting for SillyTavern integration idle', { code: ErrorCodes.OPERATION_TIMEOUT })), timeoutMs)),
        ]);
    }

    _getActiveCharacters() {
        const ctx = typeof this.platform?.getContext === 'function' ? (this.platform.getContext() || {}) : {};
        const names = [];
        if (ctx.name2) names.push(ctx.name2);
        const group = ctx.group || (Array.isArray(ctx.groups) ? ctx.groups.find(item => item?.id === ctx.groupId) : null);
        if (group && Array.isArray(group.members)) {
            for (const member of group.members) {
                if (typeof member === 'string') {
                    const character = Array.isArray(ctx.characters) ? ctx.characters.find(item => item?.avatar === member || item?.name === member) : null;
                    names.push(character?.name || member.replace(/\.(png|webp|jpe?g)$/i, ''));
                } else if (member?.name) {
                    names.push(member.name);
                }
            }
        }
        if (Array.isArray(ctx.characters) && ctx.characterId !== undefined && ctx.characters[ctx.characterId]?.name) {
            names.push(ctx.characters[ctx.characterId].name);
        }
        return uniqueStrings(names);
    }

    _getRecentMessages(limit = 10) {
        const chat = this._getChat();
        return chat.slice(-Math.max(0, limit)).map(message => ({
            name: message?.name || '',
            is_user: Boolean(message?.is_user),
            mes: messageText(message),
        }));
    }

    async _loadDoc(chatId) {
        if (!this.store || typeof this.store.load !== 'function') return null;
        try {
            return await this.store.load(chatId, { now: this.clock() });
        } catch (error) {
            this.logger.warn('Failed to load canonical document for integration', { chatId, error });
            return null;
        }
    }

    _subscribeBus() {
        if (!this.events || typeof this.events.on !== 'function') return;
        const refresh = payload => {
            const chatId = payload?.chatId ? String(payload.chatId) : null;
            if (!chatId || chatId !== this._activeChatId) return;
            this._scheduleContextRefresh(chatId);
        };
        this._busUnsubscribers.push(this.events.on('ingestion:completed', refresh));
        this._busUnsubscribers.push(this.events.on('wkw:completed', refresh));
        this._busUnsubscribers.push(this.events.on('reconciliation:completed', refresh));
        const onJobCompleted = payload => {
            const type = payload?.type;
            if (!['ingestion.ingestChat', 'ingestion.ingestMessage', 'wkw.extract', 'reconciliation.reconcile', 'recap.generate'].includes(type)) return;
            const job = this.jobs?.getJob?.(payload.jobId);
            const chatId = job?.payload?.chatId ? String(job.payload.chatId) : (job?.scopeKey ? String(job.scopeKey) : this._activeChatId);
            if (!chatId || chatId !== this._activeChatId) return;
            this._scheduleContextRefresh(chatId);
            this._scheduleLorebookSync(chatId);
        };
        this._busUnsubscribers.push(this.events.on('jobs:completed', onJobCompleted));
        const onMigrationCompleted = payload => {
            const chatId = payload?.chatId ? String(payload.chatId) : this._activeChatId;
            if (!chatId || chatId !== this._activeChatId) return;
            this._scheduleContextRefresh(chatId);
            this._scheduleLorebookSync(chatId);
        };
        this._busUnsubscribers.push(this.events.on('migration:completed', onMigrationCompleted));
    }

    _isLorebookEnabled() {
        const v1Settings = this.compatibility?.readV1Settings?.() || {};
        const configLorebook = this.config?.get?.('lorebook') || {};
        return v1Settings?.lorebook?.enabled === true || configLorebook.enabled === true;
    }

    _scheduleLorebookSync(chatId) {
        if (!this.autoLorebook || !chatId || !this._isLorebookEnabled()) return;
        const key = String(chatId);
        const epoch = this._getEpoch(key);
        void this._enqueue(key, async () => {
            if (!this._isCurrent(key, epoch)) return;
            const doc = await this._loadDoc(key);
            if (!doc && !this.compatibility?.hasV1Data?.()) return;
            try {
                const result = await this._lorebook.sync({
                    doc,
                    storyId: key,
                    source: 'views',
                    includeGlobal: false,
                    removeStale: false,
                    silent: true,
                });
                await this.events?.emit?.('integration:lorebook:synced', { chatId: key, result });
            } catch (error) {
                this.logger.warn('Automatic lorebook sync failed', { chatId: key, error });
            }
        }).catch(error => this.logger.warn('Automatic lorebook sync scheduling failed', { chatId: key, error }));
    }

    _registerListeners() {
        const eventTypes = this.platform?.getEventTypes?.() || this.platform?.getContext?.()?.eventTypes || {};
        if (!eventTypes || typeof eventTypes !== 'object') return;
        const mappings = [
            ['MESSAGE_RECEIVED', payload => this._onMessageEvent('received', payload)],
            ['MESSAGE_SENT', payload => this._onMessageEvent('sent', payload)],
            ['MESSAGE_EDITED', payload => this._onMessageEvent('edited', payload)],
            ['MESSAGE_UPDATED', payload => this._onMessageEvent('edited', payload)],
            ['MESSAGE_DELETED', payload => this._onMessageEvent('deleted', payload)],
            ['MESSAGE_SWIPED', payload => this._onMessageEvent('swiped', payload)],
            ['MESSAGE_REGENERATED', payload => this._onMessageEvent('regenerated', payload)],
            ['CHAT_CHANGED', payload => this._onChatChanged(payload)],
            ['CHAT_LOADED', payload => this._onChatLoaded(payload)],
            ['GENERATION_STARTED', payload => this._onGenerationEvent('started', payload)],
            ['GENERATION_ENDED', payload => this._onGenerationEvent('ended', payload)],
            ['GENERATION_STOPPED', payload => this._onGenerationEvent('stopped', payload)],
            ['SETTINGS_UPDATED', payload => this._onSettingsUpdated(payload)],
            ['EXTENSION_SETTINGS_LOADED', payload => this._onSettingsUpdated(payload)],
            ['APP_READY', payload => this._onSettingsUpdated(payload)],
            ['CHARACTER_MESSAGE_RENDERED', payload => this._onMessageRendered(payload)],
            ['USER_MESSAGE_RENDERED', payload => this._onMessageRendered(payload)],
        ];
        const seen = new Set();
        for (const [key, handler] of mappings) {
            const eventName = eventTypes[key];
            if (!eventName || seen.has(eventName)) continue;
            seen.add(eventName);
            try {
                const unbind = this.platform.on(eventName, handler);
                if (typeof unbind === 'function') this._listeners.push(unbind);
                this._registeredEventNames.push(eventName);
            } catch (error) {
                this.logger.warn(`Failed to register SillyTavern event "${eventName}"`, { error });
            }
        }
    }

    _unregisterListeners() {
        for (const unbind of this._listeners.splice(0)) {
            try { unbind(); } catch { /* ignore */ }
        }
        this._registeredEventNames = [];
    }

    _onMessageEvent(type, payload) {
        const chatId = this._getChatId(payload);
        if (!chatId) {
            this.logger.warn('Ignoring chat event because SillyTavern has no active chat ID', { type });
            return;
        }
        const epoch = this._getEpoch(chatId);
        const chat = this._getChat();
        const resolved = this._getMessageAt(payload, chat);
        const snapshot = { index: resolved.index, message: resolved.message ? deepClone(resolved.message) : null };
        const keyType = type === 'regenerated' ? 'swiped' : type;
        const key = this._eventKey(keyType, payload, chatId, snapshot);
        if (this._isDuplicateEvent(key)) return;
        void this._enqueue(chatId, async () => {
            if (!this._isCurrent(chatId, epoch)) return;
            await this._processMessageEvent(type, payload, chatId, epoch, key, snapshot);
        }).catch(error => this.logger.warn('Message event processing failed', { type, chatId, error }));
    }

    _automaticRecordTypes() {
        // Read live settings so changing either switch takes effect without
        // requiring the SillyTavern extension to be restarted.
        const settings = this.config?.get?.('integration') || {};
        const autoDynamicWiki = settings.autoDynamicWiki !== false;
        const autoCharacterStates = settings.autoCharacterStates !== false;
        const recordTypes = [];
        if (autoDynamicWiki) recordTypes.push('fact', 'event', 'relationship', 'rule');
        if (autoCharacterStates) recordTypes.push('knowledge_claim', 'state');
        return recordTypes;
    }

    async _processMessageEvent(type, payload, chatId, epoch, key, snapshot = null) {
        if (!this.autoIngest || !this.jobs) return;
        const resolved = snapshot || this._getMessageAt(payload, this._getChat());
        const index = resolved.index;
        const message = resolved.message;
        if (type !== 'deleted' && !message) return;
        const explicitId = payload && typeof payload === 'object' && typeof payload.messageId === 'string' ? payload.messageId : undefined;
        const event = {
            type,
            index,
            messageId: explicitId,
            message: type === 'deleted' ? undefined : message,
        };
        const job = await this.jobs.enqueue('ingestion.ingestMessage', {
            chatId,
            event,
            storyId: chatId,
            includeGlobal: false,
            options: { recordTypes: this._automaticRecordTypes() },
        }, {
            dedupeKey: `ingest:${chatId}:${key}`,
            orderingKey: `ingest:${chatId}`,
            scopeKey: chatId,
        });
        if (!this._isCurrent(chatId, epoch)) return;
        if (this.autoWkw && this.handlers?.scheduleWkwExtraction && job && !['failed', 'cancelled'].includes(job.status)) {
            this.handlers.scheduleWkwExtraction({ chatId, usePlatformChat: true, storyId: chatId }, {
                dependsOn: [job.id],
                scopeKey: chatId,
            });
        }
    }

    _onChatChanged(payload) {
        const newChatId = this._getChatId(payload);
        const oldChatId = this._activeChatId;
        if (oldChatId) this._bumpEpoch(oldChatId);
        this._bumpEpoch(newChatId);
        this._activeChatId = newChatId;
        for (const chatId of [oldChatId, newChatId].filter(Boolean)) {
            const timer = this._refreshTimers.get(chatId);
            if (timer) {
                clearTimeout(timer);
                this._refreshTimers.delete(chatId);
            }
            this._lastContexts.delete(chatId);
        }
        if (oldChatId && oldChatId !== newChatId) {
            this._icaRenderer?.cleanupChat(oldChatId);
            this.jobs?.clearDebounceTimers?.(oldChatId);
            if (this.jobs?.handleChatChange) this._track(this.jobs.handleChatChange(oldChatId));
        }
        this._track(this._clearPromptSlots());
        this._scheduleIcaReprocess(newChatId, 100);
        if (this.autoContext) this._scheduleContextRefresh(newChatId);
        void this.events?.emit?.('integration:chat-changed', { chatId: newChatId, previousChatId: oldChatId });
    }

    _onChatLoaded(payload) {
        const chatId = this._getChatId(payload);
        if (!chatId) {
            this.logger.warn('Ignoring chat-loaded event because SillyTavern has no active chat ID');
            return;
        }
        this._scheduleIcaReprocess(chatId, 100);
        const epoch = this._getEpoch(chatId);
        const chat = this._getChat();
        const snapshotHash = hashContent(JSON.stringify(chat.map(message => [message?.name, message?.is_user, messageText(message), message?.swipe_id])));
        const key = `chat:loaded|${chatId}|${snapshotHash}`;
        if (this._isDuplicateEvent(key)) return;
        void this._enqueue(chatId, async () => {
            if (!this._isCurrent(chatId, epoch)) return;
            if (this.autoIngest && this.jobs) {
                const job = await this.jobs.enqueue('ingestion.ingestChat', {
                    chatId,
                    usePlatformChat: true,
                    storyId: chatId,
                    includeGlobal: false,
                    options: { recordTypes: this._automaticRecordTypes() },
                }, {
                    dedupeKey: `ingest:${chatId}:load:${snapshotHash}`,
                    orderingKey: `ingest:${chatId}`,
                    scopeKey: chatId,
                });
                if (!this._isCurrent(chatId, epoch)) return;
                if (this.autoWkw && this.handlers?.scheduleWkwExtraction && job && !['failed', 'cancelled'].includes(job.status)) {
                    this.handlers.scheduleWkwExtraction({ chatId, usePlatformChat: true, storyId: chatId }, {
                        dependsOn: [job.id],
                        scopeKey: chatId,
                    });
                }
            }
            if (this.autoContext) this._scheduleContextRefresh(chatId);
        }).catch(error => this.logger.warn('Chat load processing failed', { chatId, error }));
    }

    _onGenerationEvent(phase, payload) {
        const chatId = this._getChatId(payload);
        const epoch = this._getEpoch(chatId);
        if (phase === 'started') {
            void this._enqueue(chatId, async () => {
                if (!this._isCurrent(chatId, epoch)) return;
                await this.refreshContext({ chatId, apply: true });
            }).catch(error => this.logger.warn('Generation context refresh failed', { chatId, error }));
        } else if (this.autoContext) {
            this._scheduleContextRefresh(chatId);
        }
    }

    _onSettingsUpdated(payload) {
        const chatId = this._getChatId(payload);
        if (!this._ica.isEnabled()) this._icaRenderer?.cleanupChat(chatId);
        else this._scheduleIcaReprocess(chatId, 80);
        if (this.autoContext) this._scheduleContextRefresh(chatId);
    }

    _scheduleIcaReprocess(chatId, delay = 80) {
        if (this._icaReprocessTimer) clearTimeout(this._icaReprocessTimer);
        const targetChatId = String(chatId || this._getChatId());
        this._icaReprocessTimer = setTimeout(() => {
            this._icaReprocessTimer = null;
            if (targetChatId !== String(this._getChatId())) return;
            this._track(this._reprocessIcaMessages(targetChatId).catch(error => {
                this.logger.warn('ICA chat re-render failed', { chatId: targetChatId, error });
            }));
        }, Math.max(0, delay));
    }

    async _reprocessIcaMessages(chatId = this._getChatId()) {
        const id = String(chatId || this._getChatId());
        if (id !== String(this._getChatId())) return false;
        if (!this._ica.isEnabled()) {
            this._icaRenderer?.cleanupChat(id);
            return false;
        }
        const docElement = this.platform?.getDocument?.();
        if (!docElement?.querySelectorAll) return false;
        const chat = this._getChat();
        const messageElements = [...docElement.querySelectorAll('#chat .mes')];
        if (!messageElements.length) return false;
        const canonicalDoc = await this._loadDoc(id);
        if (id !== String(this._getChatId())) return false;
        const sceneContext = this._ica.getSceneContext(canonicalDoc, {
            chatId: id,
            activeCharacters: this._getActiveCharacters(),
            recentMessages: this._getRecentMessages(),
        });
        const settings = this._ica.getSettings();
        let rendered = 0;
        for (let domIndex = 0; domIndex < messageElements.length; domIndex++) {
            const element = messageElements[domIndex];
            const rawIndex = element.getAttribute?.('mesid') ?? element.dataset?.mesid;
            const parsedIndex = rawIndex === null || rawIndex === undefined || rawIndex === '' ? NaN : Number(rawIndex);
            const index = Number.isInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < chat.length ? parsedIndex : domIndex;
            if (!chat[index]) continue;
            const decorated = await this._ica.decorateMessage({
                chatId: id,
                payload: { messageElement: element, index },
                sceneContext,
                settings,
                doc: canonicalDoc,
            });
            if (decorated) rendered++;
            if (id !== String(this._getChatId())) return false;
        }
        return rendered;
    }

    async refreshIca({ chatId = null, invalidateAssets = true } = {}) {
        const id = String(chatId || this._getChatId());
        if (invalidateAssets) this._icaRenderer?.invalidateAssets(id);
        return this._reprocessIcaMessages(id);
    }

    async _renderIcaMessage({ chatId, payload, settings, sceneContext } = {}) {
        const chat = this._getChat();
        const resolved = this._getMessageAt(payload, chat);
        if (!resolved.message || !Number.isInteger(resolved.index)) return false;
        return this._icaRenderer.render({
            chatId,
            payload,
            message: resolved.message,
            index: resolved.index,
            chat,
            settings,
            sceneContext,
            characters: this._getActiveCharacters(),
        });
    }

    _onMessageRendered(payload) {
        if (!this._ica.isEnabled() && !this._ica.decorator) return;
        const chatId = this._getChatId(payload);
        const epoch = this._getEpoch(chatId);
        // Render events may fire again after SillyTavern replaces a message node.
        // The DOM decorator is idempotent, so do not suppress legitimate re-renders.
        void this._enqueue(chatId, async () => {
            if (!this._isCurrent(chatId, epoch)) return;
            const doc = await this._loadDoc(chatId);
            const sceneContext = this._ica.getSceneContext(doc, {
                chatId,
                activeCharacters: this._getActiveCharacters(),
                recentMessages: this._getRecentMessages(),
            });
            const settings = this._ica.getSettings();
            const decorated = await this._ica.decorateMessage({ chatId, payload, sceneContext, settings, doc });
            if (decorated) void this.events?.emit?.('integration:ica:decorated', { chatId, payload });
        }).catch(error => this.logger.warn('ICA render processing failed', { chatId, error }));
    }

    _scheduleContextRefresh(chatId, { immediate = false } = {}) {
        if (!this.autoContext || !chatId) return;
        const key = String(chatId);
        const existing = this._refreshTimers.get(key);
        if (existing) {
            clearTimeout(existing);
            this._refreshTimers.delete(key);
        }
        const epoch = this._getEpoch(key);
        if (immediate) {
            void this._enqueue(key, async () => {
                if (!this._isCurrent(key, epoch)) return;
                await this.refreshContext({ chatId: key, apply: true });
            }).catch(error => this.logger.warn('Context refresh failed', { chatId: key, error }));
            return;
        }
        const timer = setTimeout(() => {
            this._refreshTimers.delete(key);
            void this._enqueue(key, async () => {
                if (!this._isCurrent(key, epoch)) return;
                await this.refreshContext({ chatId: key, apply: true });
            }).catch(error => this.logger.warn('Context refresh failed', { chatId: key, error }));
        }, this.contextRefreshDebounceMs);
        this._refreshTimers.set(key, timer);
    }

    async _clearPromptSlots() {
        if (!this.prompt) return;
        for (const key of ['nexus_memory_v2_static', 'nexus_memory_v2_dynamic']) {
            try {
                await this.prompt.clearSlot(key);
            } catch {
                /* ignore */
            }
        }
    }

    async refreshContext({ chatId = null, query = null, characters = null, sceneId = null, includeGlobal = undefined, budgets = undefined, apply = true, doc = null } = {}) {
        const id = String(chatId || this._activeChatId || this._getChatId());
        const loadedDoc = doc || await this._loadDoc(id);
        const activeCharacters = Array.isArray(characters) ? characters : this._getActiveCharacters();
        const recentMessages = this._getRecentMessages();
        const effectiveQuery = query !== null && query !== undefined
            ? String(query)
            : recentMessages.map(message => message.mes).filter(Boolean).join('\n');
        const context = this.retrieval.buildContext(loadedDoc, {
            storyId: id,
            chatId: id,
            query: effectiveQuery,
            characters: activeCharacters,
            sceneId,
            includeGlobal,
            budgets,
            recentMessages,
            now: this.clock(),
        });
        if (apply && this.prompt) {
            const promptConfig = this.config?.get?.('prompt') || {};
            const staticPlacement = Number.isFinite(promptConfig.staticPlacement) ? promptConfig.staticPlacement : (Number.isFinite(promptConfig.defaultPlacement) ? promptConfig.defaultPlacement : 0);
            const staticDepth = Number.isFinite(promptConfig.staticDepth) ? promptConfig.staticDepth : (Number.isFinite(promptConfig.defaultDepth) ? promptConfig.defaultDepth : 0);
            const dynamicPlacement = Number.isFinite(promptConfig.dynamicPlacement) ? promptConfig.dynamicPlacement : 1;
            const dynamicDepth = Number.isFinite(promptConfig.dynamicDepth) ? promptConfig.dynamicDepth : 2;
            const role = Number.isFinite(promptConfig.defaultRole) ? promptConfig.defaultRole : 0;
            if (context.static.text) {
                this.prompt.setSlot('nexus_memory_v2_static', { text: context.static.text, placement: staticPlacement, depth: staticDepth, role });
                await this.prompt.applySlot('nexus_memory_v2_static');
            } else {
                await this.prompt.clearSlot('nexus_memory_v2_static');
            }
            if (context.dynamic.text) {
                this.prompt.setSlot('nexus_memory_v2_dynamic', { text: context.dynamic.text, placement: dynamicPlacement, depth: dynamicDepth, role });
                await this.prompt.applySlot('nexus_memory_v2_dynamic');
            } else {
                await this.prompt.clearSlot('nexus_memory_v2_dynamic');
            }
        }
        this._lastContexts.set(id, deepClone(context));
        while (this._lastContexts.size > 10) {
            const oldest = this._lastContexts.keys().next().value;
            this._lastContexts.delete(oldest);
        }
        const guard = this._generationGuard.verify();
        if (!guard.unchanged) {
            this.logger.error('Generation configuration changed during context refresh', { changedKeys: guard.changedKeys });
            void this.events?.emit?.('integration:generation-config:changed', { changedKeys: guard.changedKeys });
        }
        return context;
    }

    async handleGeneration(options = {}) {
        return this.refreshContext({ ...options, apply: options.apply !== false });
    }

    getLastContext(chatId = null) {
        const id = String(chatId || this._activeChatId || this._getChatId());
        const context = this._lastContexts.get(id);
        return context ? deepClone(context) : null;
    }

    getIcaSceneContext(doc, options = {}) {
        return this._ica.getSceneContext(doc, options);
    }

    getIcaSettings() {
        return this._ica.getSettings();
    }

    getIcaAssets(chatId = null, filters = {}) {
        return this._ica.getAssets(String(chatId || this._getChatId()), filters);
    }

    getIcaAsset(assetId, chatId = null) {
        return this._ica.getAsset(String(chatId || this._getChatId()), assetId);
    }

    getIcaCharacterKnowledge(doc, character) {
        return this._ica.getCharacterKnowledgeContext(doc, character);
    }

    syncLorebook(options = {}) {
        return this._lorebook.sync(options);
    }

    getGenerationConfigSnapshot() {
        return this._generationGuard.snapshot();
    }

    verifyGenerationConfigUnchanged() {
        return this._generationGuard.verify();
    }

    getRegisteredEvents() {
        return [...this._registeredEventNames];
    }

    async start() {
        if (this._started) return this;
        this._started = true;
        this._activeChatId = this._getChatId();
        this._generationGuard.capture();
        if (this.config && this.compatibility) {
            try {
                await applyV1SettingsToConfig({
                    config: this.config,
                    compatibility: this.compatibility,
                    logger: this.logger,
                    now: this.clock(),
                });
            } catch (error) {
                this.logger.warn('Automatic v1 settings application failed', { error });
            }
        }
        this._subscribeBus();
        this._registerListeners();
        if (this.registerGlobalInterceptor && typeof globalThis !== 'undefined') {
            globalThis.nexusMemoryV2GenerateInterceptor = async (_chat, _contextSize, _abort, type) => {
                try {
                    await this.handleGeneration({ type });
                } catch (error) {
                    this.logger.warn('Generation interceptor failed', { error });
                }
            };
        }
        void this.events?.emit?.('integration:started', { chatId: this._activeChatId, events: this.getRegisteredEvents() });
        return this;
    }

    async stop({ cleanupJobs = false } = {}) {
        if (!this._started) return { stopped: false };
        this._started = false;
        this._unregisterListeners();
        if (this._icaReprocessTimer) clearTimeout(this._icaReprocessTimer);
        this._icaReprocessTimer = null;
        this._icaRenderer?.cleanup();
        for (const unsubscribe of this._busUnsubscribers.splice(0)) {
            try { unsubscribe(); } catch { /* ignore */ }
        }
        for (const timer of this._refreshTimers.values()) clearTimeout(timer);
        this._refreshTimers.clear();
        if (this._activeChatId) this.jobs?.clearDebounceTimers?.(this._activeChatId);
        await this._clearPromptSlots();
        this._lastContexts.clear();
        this._seenEvents.clear();
        if (cleanupJobs && this.handlers?.cleanup) {
            try { await this.handlers.cleanup({ cancelAll: true, reason: 'integration-disabled' }); } catch { /* ignore */ }
        }
        if (this.registerGlobalInterceptor && typeof globalThis !== 'undefined' && globalThis.nexusMemoryV2GenerateInterceptor) {
            delete globalThis.nexusMemoryV2GenerateInterceptor;
        }
        void this.events?.emit?.('integration:stopped', { chatId: this._activeChatId });
        return { stopped: true };
    }

    async cleanup() {
        return this.stop({ cleanupJobs: true });
    }

    async dispose() {
        await this.stop({ cleanupJobs: true });
        this._queues.clear();
        this._pending.clear();
        this._seenEvents.clear();
        this._epochs.clear();
        this._lastContexts.clear();
    }
}

export function createSillyTavernIntegrationModule() {
    const dependencies = [
        'domain.canonical',
        'domain.identity',
        'persistence.canonical',
        'jobs.service',
        'jobs.handlers',
        'ingestion.service',
        'wkw.service',
        'epistemic.service',
        'temporal.service',
        'scene.service',
        'reconciliation.service',
        'views.service',
        'retrieval.service',
        'prompt.service',
        'compatibility.v1',
    ];
    return defineModule({
        id: 'integration.sillytavern',
        layer: 'compatibility',
        version: '2.0.0',
        description: 'Native SillyTavern lifecycle integration, context injection, ICA compatibility, lorebook sync and generation config protection',
        dependencies,
        provides: ['integration.sillytavern'],
        requires: dependencies,
        init(ctx) {
            const integration = new SillyTavernIntegration({
                platform: ctx.platform,
                retrieval: ctx.getService('retrieval.service'),
                prompt: ctx.getService('prompt.service'),
                jobs: ctx.getService('jobs.service'),
                handlers: ctx.getService('jobs.handlers'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                store: ctx.getService('persistence.canonical'),
                canonical: ctx.getService('domain.canonical'),
                compatibility: ctx.getService('compatibility.v1'),
                views: ctx.getService('views.service'),
                scene: ctx.getService('scene.service'),
                identity: ctx.getService('domain.identity'),
                epistemic: ctx.getService('epistemic.service'),
                config: ctx.config,
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
                worldInfo: ctx.platform?.getWorldInfoApi?.() || null,
            });
            ctx.provide('integration.sillytavern', integration);
        },
        async start(ctx) {
            if (ctx.hasService('integration.sillytavern')) await ctx.getService('integration.sillytavern').start();
        },
        async stop(ctx) {
            if (ctx.hasService('integration.sillytavern')) await ctx.getService('integration.sillytavern').stop();
        },
        async dispose(ctx) {
            if (ctx.hasService('integration.sillytavern')) await ctx.getService('integration.sillytavern').dispose();
        },
    });
}
