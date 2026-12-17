import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';

export function createSillyTavernPlatform(st = {}) {
    const getContext = () => {
        try {
            return typeof st.getContext === 'function' ? (st.getContext() || {}) : {};
        } catch {
            return {};
        }
    };

    const platform = {
        getContext,
        getEventSource() {
            const ctx = getContext();
            return ctx.eventSource || st.eventSource || null;
        },
        getEventTypes() {
            const ctx = getContext();
            return ctx.eventTypes || st.event_types || null;
        },
        getExtensionSettings() {
            const ctx = getContext();
            return ctx.extensionSettings || st.extension_settings || {};
        },
        getChatMetadata() {
            const ctx = getContext();
            return ctx.chatMetadata || st.chat_metadata || {};
        },
        getChat() {
            const ctx = getContext();
            return Array.isArray(ctx.chat) ? ctx.chat : (Array.isArray(st.chat) ? st.chat : []);
        },
        getChatId() {
            const ctx = getContext();
            const value = ctx.chatId ?? st.chatId;
            return typeof value === 'string' && value.trim() ? value.trim() : '';
        },
        getPromptTypes() {
            const ctx = getContext();
            return ctx.extensionPromptTypes || st.extension_prompt_types || { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 };
        },
        getWorldInfoApi() {
            if (st.worldInfo) return st.worldInfo;
            const ctx = getContext();
            if (ctx.worldInfo) return ctx.worldInfo;
            if (typeof st.loadWorldInfo === 'function' && typeof st.saveWorldInfo === 'function') {
                return {
                    loadWorldInfo: st.loadWorldInfo,
                    saveWorldInfo: st.saveWorldInfo,
                    createNewWorldInfo: st.createNewWorldInfo,
                    world_names: st.world_names,
                };
            }
            return null;
        },
        async saveChatMetadata() {
            const ctx = getContext();
            if (typeof ctx.saveMetadata === 'function') return ctx.saveMetadata();
            if (typeof st.saveChatConditional === 'function') return st.saveChatConditional();
            return false;
        },
        saveSettings() {
            const ctx = getContext();
            if (typeof ctx.saveSettingsDebounced === 'function') return ctx.saveSettingsDebounced();
            if (typeof st.saveSettingsDebounced === 'function') return st.saveSettingsDebounced();
            return false;
        },
        async setExtensionPrompt(key, text, placement, depth, scan, role) {
            const ctx = getContext();
            const fn = typeof ctx.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : st.setExtensionPrompt;
            if (typeof fn !== 'function') {
                throw new NexusError('SillyTavern setExtensionPrompt is not available', { code: ErrorCodes.PROMPT_FAILED });
            }
            return fn(key, text, placement, depth, scan, role);
        },
        async renderTemplate(templateName) {
            if (typeof st.renderExtensionTemplateAsync !== 'function') {
                throw new NexusError('SillyTavern renderExtensionTemplateAsync is not available', { code: ErrorCodes.UI_FAILED });
            }
            const folder = st.extFolder || 'third-party/SillyTavern-NexusMemory';
            return st.renderExtensionTemplateAsync(folder, templateName);
        },
        async appendSettingsHtml(html, targetSelector) {
            const doc = st.document || globalThis.document;
            if (!doc || typeof doc.querySelector !== 'function') {
                throw new NexusError('Document is not available for UI mounting', { code: ErrorCodes.UI_FAILED });
            }
            const target = doc.querySelector(targetSelector) || doc.querySelector('#extensions_settings');
            if (!target) {
                throw new NexusError(`UI mount target "${targetSelector}" was not found`, { code: ErrorCodes.UI_FAILED });
            }
            target.insertAdjacentHTML('beforeend', html);
            return target;
        },
        async removeElement(id) {
            const doc = st.document || globalThis.document;
            const element = doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
            if (element && typeof element.remove === 'function') element.remove();
            return Boolean(element);
        },
        hasElement(id) {
            const doc = st.document || globalThis.document;
            return Boolean(doc && typeof doc.getElementById === 'function' && doc.getElementById(id));
        },
        getLocalStorage() {
            return st.localStorage || globalThis.localStorage || null;
        },
        getDocument() {
            return st.document || globalThis.document || null;
        },
        on(eventName, handler) {
            const source = platform.getEventSource();
            if (!source || typeof source.on !== 'function') {
                throw new NexusError('SillyTavern event source is not available', { code: ErrorCodes.LIFECYCLE_ERROR });
            }
            source.on(eventName, handler);
            return () => {
                try {
                    if (typeof source.removeListener === 'function') source.removeListener(eventName, handler);
                    else if (typeof source.off === 'function') source.off(eventName, handler);
                } catch {
                    /* ignore */
                }
            };
        },
        notify(level, message) {
            try {
                const toastr = globalThis.toastr;
                if (toastr && typeof toastr[level] === 'function') toastr[level](String(message || ''), 'Nexus Memory');
            } catch {
                /* ignore */
            }
        },
    };

    return platform;
}

export function createSillyTavernSettingsStorage(platform, { namespace = 'nexusMemoryV2', backupKey = 'nm_v2_settings_backup' } = {}) {
    const readBackup = () => {
        try {
            const storage = platform.getLocalStorage();
            if (!storage || typeof storage.getItem !== 'function') return null;
            const raw = storage.getItem(backupKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return isPlainObject(parsed) ? parsed : null;
        } catch {
            return null;
        }
    };

    return {
        async read() {
            const ext = platform.getExtensionSettings();
            const existing = isPlainObject(ext?.[namespace]) ? ext[namespace] : null;
            const backup = readBackup();
            if (existing && backup) return deepMerge(backup, existing);
            return existing || backup || null;
        },
        async write(data) {
            const ext = platform.getExtensionSettings();
            if (isPlainObject(ext)) ext[namespace] = deepClone(data);
            try {
                const storage = platform.getLocalStorage();
                if (storage && typeof storage.setItem === 'function') storage.setItem(backupKey, JSON.stringify(data));
            } catch {
                /* backup is best effort */
            }
            await platform.saveSettings();
            return true;
        },
    };
}

export function createSillyTavernChatAdapter(platform, { namespace = 'nexusMemoryV2' } = {}) {
    const resolveExpectedChatId = key => {
        if (typeof key !== 'string' || !key) return null;
        const chatMatch = key.match(/:chat:(.+)$/);
        if (chatMatch) return chatMatch[1];
        const canonicalMatch = key.match(/:canonical:(.+?)(?::backup)?$/);
        return canonicalMatch ? canonicalMatch[1] : null;
    };

    const assertActiveChat = key => {
        const expectedChatId = resolveExpectedChatId(key);
        if (!expectedChatId) return;
        const activeChatId = typeof platform.getChatId === 'function' ? platform.getChatId() : '';
        if (!activeChatId) {
            throw new NexusError('Cannot access chat metadata without an active SillyTavern chat ID', { code: ErrorCodes.STORAGE_ERROR });
        }
        if (String(activeChatId) !== expectedChatId) {
            throw new NexusError(`Refusing to access chat metadata for "${expectedChatId}" while "${activeChatId}" is active`, {
                code: ErrorCodes.STORAGE_ERROR,
                details: { expectedChatId, activeChatId },
            });
        }
    };

    return {
        async read(key) {
            assertActiveChat(key);
            const meta = platform.getChatMetadata();
            return isPlainObject(meta?.[namespace]) ? deepClone(meta[namespace]) : null;
        },
        async write(key, value) {
            assertActiveChat(key);
            const meta = platform.getChatMetadata();
            if (!isPlainObject(meta)) throw new NexusError('Chat metadata is not available', { code: ErrorCodes.STORAGE_ERROR });
            meta[namespace] = deepClone(value);
            const saved = await platform.saveChatMetadata();
            if (saved === false) throw new NexusError('Failed to save chat metadata', { code: ErrorCodes.STORAGE_ERROR });
            return true;
        },
        async remove(key) {
            assertActiveChat(key);
            const meta = platform.getChatMetadata();
            if (isPlainObject(meta)) delete meta[namespace];
            const saved = await platform.saveChatMetadata();
            if (saved === false) throw new NexusError('Failed to save chat metadata', { code: ErrorCodes.STORAGE_ERROR });
            return true;
        },
        async keys() {
            const chatId = typeof platform.getChatId === 'function' ? platform.getChatId() : '';
            if (!chatId) return [];
            const meta = platform.getChatMetadata();
            if (!isPlainObject(meta?.[namespace])) return [];
            return [`${namespace}:chat:${chatId}`];
        },
    };
}

export function bindSillyTavernEvents(platform, events, mappings = []) {
    const unbinders = [];
    for (const mapping of mappings) {
        if (!mapping || typeof mapping.eventName !== 'string' || typeof mapping.nexusEvent !== 'string') continue;
        const unbind = platform.on(mapping.eventName, payload => {
            void events.emit(mapping.nexusEvent, payload);
        });
        unbinders.push(unbind);
    }
    return () => {
        for (const unbind of unbinders.splice(0)) {
            try { unbind(); } catch { /* ignore */ }
        }
    };
}
