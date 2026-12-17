import { deepClone, isPlainObject } from '../core/validation.js';
import { normalizeIcaSettings } from './ica-settings.js';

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

function characterName(value) {
    if (!value) return '';
    if (typeof value === 'string') return value.trim();
    if (isPlainObject(value)) return String(value.name || value.characterName || value.id || '').trim();
    return '';
}

function findSceneRecord(doc, chatId, sceneId = null) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return null;
    const pointer = sceneId || doc.extensions?.sceneState?.currentSceneId || null;
    if (pointer) {
        const record = doc.records.find(item => item?.id === pointer && item?.type === 'event' && isPlainObject(item.extensions?.scene));
        if (record) return record;
    }
    const scenes = doc.records.filter(record => record?.type === 'event'
        && isPlainObject(record.extensions?.scene)
        && record.extensions.scene.status === 'active'
        && (!chatId || record.extensions.scene.chatId === chatId));
    return scenes.length ? scenes[scenes.length - 1] : null;
}

export class IcaCompatibility {
    constructor({ compatibility = null, identity = null, epistemic = null, assetStore = null, config = null, decorator = null, logger = null } = {}) {
        this.compatibility = compatibility;
        this.identity = identity;
        this.epistemic = epistemic;
        this.assetStore = assetStore;
        this.config = config;
        this.decorator = typeof decorator === 'function' ? decorator : null;
        this.logger = logger;
    }

    async getAssets(chatId, { assetType = null, category = null } = {}) {
        if (!this.assetStore || typeof this.assetStore.listAssets !== 'function') return [];
        const assets = await this.assetStore.listAssets(String(chatId || 'default'));
        return (Array.isArray(assets) ? assets : []).filter(asset => asset?.kind === 'ica-image'
            && (!assetType || asset.assetType === assetType)
            && (!category || String(asset.category || '').toLowerCase() === String(category).toLowerCase()));
    }

    async getAsset(chatId, assetId) {
        if (!assetId) return null;
        const assets = await this.getAssets(chatId);
        const matches = assets.filter(asset => asset.assetId === assetId);
        matches.sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')));
        return matches[0] || null;
    }

    getSettingsNamespace() {
        return 'nexusMemoryInlineAvatars';
    }

    getSettings() {
        const configured = this.config?.get?.('ica');
        if (isPlainObject(configured)) return normalizeIcaSettings(configured);
        const legacy = this.compatibility?.readV1InlineAvatars?.();
        return isPlainObject(legacy) ? normalizeIcaSettings(legacy) : normalizeIcaSettings();
    }

    isEnabled() {
        return this.getSettings().enabled === true;
    }

    getSceneContext(doc, { chatId = null, activeCharacters = [], recentMessages = [], sceneId = null } = {}) {
        const activeCharNames = new Set();
        const sceneCharNames = new Set();
        for (const character of Array.isArray(activeCharacters) ? activeCharacters : []) {
            const name = characterName(character);
            if (name) {
                activeCharNames.add(name);
                sceneCharNames.add(name);
            }
        }
        const recent = Array.isArray(recentMessages) ? recentMessages : [];
        for (const message of recent) {
            if (!isPlainObject(message)) continue;
            if (message.is_user || message.isUser) continue;
            const name = characterName(message.name || message.speaker);
            if (name) activeCharNames.add(name);
        }
        const scene = findSceneRecord(doc, chatId, sceneId);
        if (scene) {
            const participants = isPlainObject(scene.extensions?.scene?.participants) ? scene.extensions.scene.participants : {};
            for (const participant of Object.values(participants)) {
                if (!isPlainObject(participant)) continue;
                const name = characterName(participant.characterName || participant.characterId);
                if (!name) continue;
                sceneCharNames.add(name);
                if (participant.present || participant.presence === 'physically_present') activeCharNames.add(name);
            }
        }
        const combinedRecent = recent
            .map(message => `${message?.name || ''}: ${message?.mes || message?.text || message?.content || ''}`)
            .join('\n')
            .toLowerCase();
        return { activeCharNames, sceneCharNames, combinedRecent };
    }

    getCharacterKnowledgeContext(doc, character) {
        if (!this.epistemic || typeof this.epistemic.getCharacterKnowledgeView !== 'function') return [];
        try {
            return this.epistemic.getCharacterKnowledgeView(doc, character);
        } catch {
            return [];
        }
    }

    async decorateMessage(args = {}) {
        if (!this.decorator) return false;
        try {
            return await this.decorator(args);
        } catch (error) {
            this.logger?.warn?.('ICA decorator failed', { error });
            return false;
        }
    }
}
