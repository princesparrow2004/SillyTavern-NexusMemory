import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { assertNonEmptyString, deepClone, isPlainObject } from '../core/validation.js';
import { assertStorageAdapter, MemoryStorageAdapter } from './storage.js';

export class ChatMemoryStore {
    constructor({ adapter = new MemoryStorageAdapter(), namespace = 'nexusMemoryV2', logger = createLogger({ name: 'nexus:chat-memory', level: 'silent' }) } = {}) {
        this.adapter = assertStorageAdapter(adapter, 'chat memory adapter');
        this.namespace = namespace;
        this.logger = logger;
    }

    _key(chatId) {
        assertNonEmptyString(chatId, 'chatId');
        return `${this.namespace}:chat:${chatId}`;
    }

    async load(chatId) {
        const key = this._key(chatId);
        let raw = null;
        try {
            raw = await this.adapter.read(key);
        } catch (error) {
            throw new NexusError(`Failed to load chat memory for "${chatId}": ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
        const domain = this._domain;
        if (domain && typeof domain.normalizeChatMemory === 'function') return domain.normalizeChatMemory(raw);
        return isPlainObject(raw) ? deepClone(raw) : null;
    }

    async save(chatId, memory) {
        const key = this._key(chatId);
        const domain = this._domain;
        const normalized = domain && typeof domain.normalizeChatMemory === 'function' ? domain.normalizeChatMemory(memory) : deepClone(memory);
        if (domain && typeof domain.validateChatMemory === 'function') {
            const result = domain.validateChatMemory(normalized);
            if (!result.ok) {
                throw new NexusError('Chat memory failed validation before save', {
                    code: ErrorCodes.VALIDATION_ERROR,
                    details: { errors: result.errors },
                });
            }
        }
        try {
            await this.adapter.write(key, normalized);
        } catch (error) {
            throw new NexusError(`Failed to save chat memory for "${chatId}": ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
        return normalized;
    }

    async update(chatId, updater) {
        if (typeof updater !== 'function') throw new NexusError('Chat memory updater must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const current = await this.load(chatId);
        const next = await updater(current);
        return this.save(chatId, next);
    }

    async remove(chatId) {
        const key = this._key(chatId);
        if (typeof this.adapter.remove === 'function') {
            await this.adapter.remove(key);
            return true;
        }
        await this.adapter.write(key, null);
        return true;
    }

    async listChatIds() {
        if (typeof this.adapter.keys !== 'function') return [];
        const keys = await this.adapter.keys();
        const prefix = `${this.namespace}:chat:`;
        return keys.filter(key => typeof key === 'string' && key.startsWith(prefix)).map(key => key.slice(prefix.length));
    }

    async has(chatId) {
        const key = this._key(chatId);
        const raw = await this.adapter.read(key);
        return raw !== null && raw !== undefined;
    }
}

export function createChatMemoryModule({ adapter = new MemoryStorageAdapter(), namespace = 'nexusMemoryV2' } = {}) {
    return defineModule({
        id: 'persistence.chat-memory',
        layer: 'persistence',
        version: '2.0.0',
        description: 'Chat memory persistence store',
        dependencies: ['domain.memory'],
        provides: ['persistence.chat-memory'],
        requires: ['domain.memory'],
        init(ctx) {
            const domain = ctx.getService('domain.memory');
            const store = new ChatMemoryStore({ adapter, namespace, logger: ctx.logger });
            store._domain = domain;
            ctx.provide('persistence.chat-memory', store);
        },
    });
}
