import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { normalizeChatMemory } from '../domain/memory.js';

export class V1Compatibility {
    constructor({ platform = null } = {}) {
        this.platform = platform;
    }

    readV1Settings() {
        const ext = this.platform?.getExtensionSettings?.();
        const raw = ext?.nexusMemory;
        return isPlainObject(raw) ? deepClone(raw) : null;
    }

    readV1ChatMemory() {
        const meta = this.platform?.getChatMetadata?.();
        const raw = meta?.nexusMemory;
        return isPlainObject(raw) ? normalizeChatMemory(raw) : null;
    }

    readV1WkwData() {
        const meta = this.platform?.getChatMetadata?.();
        const raw = meta?.whoKnowsWhat;
        if (!isPlainObject(raw)) return null;
        return {
            lastProcessedMsgIdx: Number.isInteger(raw.lastProcessedMsgIdx) ? raw.lastProcessedMsgIdx : -1,
            lastProcessedMsgHash: typeof raw.lastProcessedMsgHash === 'string' ? raw.lastProcessedMsgHash : 'empty',
            items: Array.isArray(raw.items) ? raw.items.filter(isPlainObject).map(deepClone) : [],
        };
    }

    readV1WkwSettings() {
        const ext = this.platform?.getExtensionSettings?.();
        const raw = ext?.whoKnowsWhat;
        return isPlainObject(raw) ? deepClone(raw) : null;
    }

    readV1InlineAvatars() {
        const ext = this.platform?.getExtensionSettings?.();
        const raw = ext?.nexusMemoryInlineAvatars;
        return isPlainObject(raw) ? deepClone(raw) : null;
    }

    hasV1Data() {
        return Boolean(this.readV1Settings() || this.readV1ChatMemory() || this.readV1WkwData() || this.readV1WkwSettings() || this.readV1InlineAvatars());
    }

    getV1Snapshot() {
        return {
            settings: this.readV1Settings(),
            chatMemory: this.readV1ChatMemory(),
            wkwData: this.readV1WkwData(),
            wkwSettings: this.readV1WkwSettings(),
            inlineAvatars: this.readV1InlineAvatars(),
        };
    }
}

export function createV1CompatibilityModule() {
    return defineModule({
        id: 'compatibility.v1',
        layer: 'compatibility',
        version: '2.0.0',
        description: 'Read-only compatibility access to v1 data',
        dependencies: ['domain.memory'],
        provides: ['compatibility.v1'],
        requires: ['domain.memory'],
        init(ctx) {
            ctx.provide('compatibility.v1', new V1Compatibility({ platform: ctx.platform }));
        },
    });
}
