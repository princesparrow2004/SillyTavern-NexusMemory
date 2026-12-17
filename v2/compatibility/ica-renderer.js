import { findIcaNameMatches, normalizeIcaSettings, resolveIcaCharacterSettings } from './ica-settings.js';

function messageAllowed(message, scope) {
    if (!message || message.is_system || message.isSystem) return false;
    const user = message.is_user === true || message.isUser === true;
    return scope === 'both' || (scope === 'user' && user) || (scope === 'assistant' && !user);
}

function messageText(message) {
    return String(message?.mes ?? message?.message ?? message?.text ?? message?.content ?? '');
}

export function getIcaDisplayMatches(chat, index, characters, settings, sceneContext = null) {
    const source = Array.isArray(chat) ? chat : [];
    const current = source[index];
    const normalized = normalizeIcaSettings(settings);
    if (!current) return [];
    const matches = findIcaNameMatches(messageText(current), characters, normalized).filter(match => !match.ambiguous);
    const counts = new Map();
    const inMessage = new Set();
    const result = [];
    for (const match of matches) {
        const character = characters.find(item => String(item.id) === String(match.characterId)) || { id: match.characterId, name: match.characterName };
        const local = resolveIcaCharacterSettings(normalized, character);
        if (!local.enabled || !messageAllowed(current, local.messageScope)) continue;
        if (local.displayFrequency === 'active_scene' && sceneContext?.activeCharNames instanceof Set) {
            const active = [...sceneContext.activeCharNames].some(name => String(name).trim().toLocaleLowerCase() === String(character.name || '').trim().toLocaleLowerCase());
            if (!active) continue;
        }
        let previous = counts.get(match.characterId);
        if (previous === undefined) {
            previous = 0;
            for (let i = 0; i < index; i++) {
                if (!messageAllowed(source[i], local.messageScope)) continue;
                const prior = findIcaNameMatches(messageText(source[i]), [character], normalized);
                previous += prior.filter(item => !item.ambiguous).length;
            }
        }
        const occurrence = previous + 1;
        let display = true;
        if (local.displayFrequency === 'first') display = previous === 0;
        else if (local.displayFrequency === 'once-per-message') display = !inMessage.has(match.characterId);
        else if (local.displayFrequency === 'every-nth') display = occurrence % Math.max(1, Number(local.everyNth) || 1) === 0;
        inMessage.add(match.characterId);
        counts.set(match.characterId, occurrence);
        if (display) result.push({ ...match, settings: local });
    }
    return result;
}

function textNodes(root, doc) {
    const nodes = [];
    if (typeof doc.createTreeWalker === 'function') {
        const walker = doc.createTreeWalker(root, 4);
        let node;
        while ((node = walker.nextNode())) {
            let parent = node.parentElement;
            let ignored = false;
            while (parent && parent !== root) {
                if (parent.dataset?.nmIcaAvatar || ['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE'].includes(parent.tagName)) {
                    ignored = true;
                    break;
                }
                parent = parent.parentElement;
            }
            if (!ignored && node.data) nodes.push(node);
        }
        return nodes;
    }
    return nodes;
}

function bytesOf(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
}

export class IcaInlineRenderer {
    constructor({ platform, assetStore, logger = null } = {}) {
        this.platform = platform;
        this.assetStore = assetStore;
        this.logger = logger;
        this.urls = new Map();
        this.assets = new Map();
        this.assetVersions = new Map();
        this.renderVersions = new Map();
        this.renderSequence = 0;
    }

    async _assetsFor(chatId) {
        const id = String(chatId || 'default');
        if (this.assets.has(id)) return this.assets.get(id);
        if (!this.assetVersions.has(id)) this.assetVersions.set(id, 0);
        const version = this.assetVersions.get(id);
        const records = await this.assetStore?.listAssets?.(id) || [];
        if (this.assetVersions.get(id) !== version) return this._assetsFor(id);
        const assets = records.filter(asset => asset?.kind === 'ica-image' && asset.data);
        this.assets.set(id, assets);
        return assets;
    }

    invalidateAssets(chatId = null) {
        const ids = chatId === null || chatId === undefined
            ? [...new Set([...this.assets.keys(), ...this.assetVersions.keys()])]
            : [String(chatId)];
        const doc = this.platform?.getDocument?.();
        const URLApi = doc?.defaultView?.URL || globalThis.URL;
        for (const id of ids) {
            this.assetVersions.set(id, (this.assetVersions.get(id) || 0) + 1);
            for (const key of this.renderVersions.keys()) if (key.startsWith(id + ':')) this.renderVersions.delete(key);
            const assets = this.assets.get(id) || [];
            for (const asset of assets) {
                const key = asset.key || asset.assetId;
                const url = this.urls.get(key);
                if (!url) continue;
                try { URLApi?.revokeObjectURL?.(url); } catch { /* ignore */ }
                this.urls.delete(key);
            }
            this.assets.delete(id);
        }
    }

    _assetUrl(asset) {
        if (!asset) return '';
        if (typeof asset.url === 'string' && (asset.url.startsWith('/') || asset.url.startsWith('http://') || asset.url.startsWith('https://') || asset.url.startsWith('blob:') || asset.url.startsWith('data:image/'))) return asset.url;
        const assetKey = asset.key || asset.assetId;
        if (this.urls.has(assetKey)) return this.urls.get(assetKey);
        const bytes = bytesOf(asset.data);
        const doc = this.platform?.getDocument?.();
        const BlobCtor = doc?.defaultView?.Blob || globalThis.Blob;
        const URLApi = doc?.defaultView?.URL || globalThis.URL;
        if (!bytes || typeof BlobCtor !== 'function' || typeof URLApi?.createObjectURL !== 'function') return '';
        const url = URLApi.createObjectURL(new BlobCtor([bytes], { type: asset.mimeType || 'image/png' }));
        this.urls.set(assetKey, url);
        return url;
    }

    _selectAsset(assets, character, settings) {
        const own = assets.filter(asset => ['character_avatar', 'intimacy_portrait'].includes(asset.assetType)
            && String(asset.characterName || '').trim().toLocaleLowerCase() === String(character.name || '').trim().toLocaleLowerCase());
        const legacyUrl = typeof settings.defaultAvatar?.url === 'string' ? settings.defaultAvatar.url.trim() : '';
        const legacyAsset = legacyUrl
            ? { assetId: settings.defaultAvatarAssetId || settings.defaultAssetId || 'legacy-default', assetType: 'character_avatar', characterName: character.name, url: legacyUrl }
            : null;
        if (legacyAsset && !settings.defaultAvatarAssetId && !settings.defaultAssetId) return legacyAsset;
        if (!own.length) return legacyAsset;
        if (settings.preferAlt) {
            const alt = own.find(asset => asset.assetType === 'intimacy_portrait')
                || own.find(asset => /^(alt|intimacy|intimate|affection)$/i.test(String(asset.label || '')));
            if (alt) return alt;
        }
        if (settings.avatarMode !== 'default-only') {
            const mapped = (settings.imageMappings || []).find(item => item.label === settings.variantMode);
            if (mapped) {
                const selected = own.find(asset => asset.assetId === mapped.assetId);
                if (selected) return selected;
            }
        }
        const defaultId = settings.defaultAvatarAssetId || settings.defaultAssetId || settings.defaultAvatar?.assetId;
        if (defaultId) {
            const selected = own.find(asset => asset.assetId === defaultId);
            if (selected) return selected;
        }
        if (legacyAsset) return legacyAsset;
        return own.length === 1 ? own[0] : null;
    }

    _messageElement(payload, index, doc) {
        if (payload?.messageElement?.querySelector) return payload.messageElement;
        if (payload?.element?.querySelector) return payload.element;
        const selector = Number.isInteger(index) && index >= 0 ? '.mes[mesid="' + index + '"]' : '';
        return selector ? doc.querySelector(selector) : null;
    }

    async render({ chatId, payload, message, index, chat, settings, characters = [], sceneContext = null } = {}) {
        const normalized = normalizeIcaSettings(settings);
        if (!normalized.enabled) return false;
        const doc = this.platform?.getDocument?.();
        if (!doc?.createElement || !doc?.createTreeWalker) return false;
        const messageElement = this._messageElement(payload, index, doc);
        const root = messageElement?.querySelector?.('.mes_text') || messageElement?.querySelector?.('.mes_text p') || null;
        if (!root) return false;
        const renderKey = String(chatId || 'default') + ':' + String(index);
        const renderToken = ++this.renderSequence;
        this.renderVersions.set(renderKey, renderToken);
        this._removeFromRoot(root);
        const activeChatId = this.platform?.getChatId?.();
        const allAssets = await this._assetsFor(String(chatId || 'default'));
        if (this.renderVersions.get(renderKey) !== renderToken) return false;
        if (root.isConnected === false || (typeof doc.contains === 'function' && !doc.contains(root))) return false;
        if (activeChatId && String(activeChatId) !== String(chatId || 'default')) return false;
        const inferred = allAssets.map(asset => asset.characterName).filter(Boolean);
        const characterMap = new Map();
        for (const item of characters || []) {
            const name = typeof item === 'string' ? item : item?.name;
            const id = typeof item === 'string' ? item : (item?.id || name);
            if (name) characterMap.set(String(id), { id: String(id), name: String(name) });
        }
        for (const [id, item] of Object.entries(normalized.characters)) {
            if (item?.name) characterMap.set(String(id), { id: String(id), name: item.name });
        }
        for (const name of inferred) {
            if (![...characterMap.values()].some(item => item.name.toLocaleLowerCase() === String(name).toLocaleLowerCase())) {
                characterMap.set(String(name), { id: String(name), name: String(name) });
            }
        }
        const list = [...characterMap.values()];
        const display = getIcaDisplayMatches(chat || [], Number.isInteger(index) ? index : -1, list, normalized, sceneContext);
        if (!display.length) return false;
        const assetsByCharacter = new Map();
        for (const match of display) {
            const content = messageText(message).toLocaleLowerCase();
            const keywords = String(match.settings.intimacyKeywords || '').split(/[,;\n]/).map(value => value.trim().toLocaleLowerCase()).filter(Boolean);
            const preferAlt = match.settings.variantStrategy === 'alt'
                || (match.settings.variantStrategy === 'auto' && keywords.some(keyword => content.includes(keyword)));
            const asset = this._selectAsset(allAssets, { name: match.characterName }, { ...match.settings, preferAlt });
            if (asset) assetsByCharacter.set(match.characterId, asset);
        }
        const nodes = textNodes(root, doc);
        // Match against the exact rendered text-node stream. SillyTavern/Markdown may
        // split or transform source text, so raw message offsets can otherwise miss
        // names in speaker tags, brackets, or formatted narration.
        const renderedText = nodes.map(node => String(node.data || '')).join('');
        const renderChat = Array.isArray(chat) ? chat.slice() : [];
        if (Number.isInteger(index) && index >= 0 && renderChat[index]) {
            renderChat[index] = { ...renderChat[index], mes: renderedText };
        }
        const displayMatches = getIcaDisplayMatches(renderChat, Number.isInteger(index) ? index : -1, list, normalized, sceneContext);
        let inserted = 0;
        let textOffset = 0;
        for (const node of nodes) {
            const source = String(node.data || '');
            const nodeStart = textOffset;
            const nodeEnd = nodeStart + source.length;
            textOffset = nodeEnd;
            const localMatches = displayMatches.filter(match => match.start >= nodeStart && match.end <= nodeEnd
                && source.slice(match.start - nodeStart, match.end - nodeStart).toLocaleLowerCase() === match.matchedText.toLocaleLowerCase());
            for (const match of localMatches.sort((a, b) => b.start - a.start)) {
                const localStart = match.start - nodeStart;
                const localEnd = match.end - nodeStart;
                const asset = assetsByCharacter.get(match.characterId);
                const url = this._assetUrl(asset);
                if (!url || typeof node.splitText !== 'function') continue;
                const afterStart = node.splitText(localStart);
                afterStart.splitText(localEnd - localStart);
                const image = doc.createElement('img');
                image.src = url;
                image.alt = '';
                image.setAttribute('aria-hidden', 'true');
                image.dataset.nmIcaAvatar = 'true';
                image.dataset.nmIcaChat = String(chatId || 'default');
                image.dataset.nmIcaCharacter = String(match.characterId);
                image.dataset.nmIcaMessage = String(index);
                const avatarSize = Math.max(8, Math.min(1024, Number(match.settings.avatarSize) || 22));
                image.style.width = avatarSize + 'px';
                image.style.height = avatarSize + 'px';
                image.style.objectFit = 'cover';
                image.style.verticalAlign = 'middle';
                image.style.marginInlineEnd = '0.25em';
                image.style.borderRadius = match.settings.avatarShape === 'circle' ? '50%' : match.settings.avatarShape === 'rounded' ? '0.35em' : '0';
                afterStart.parentNode.insertBefore(image, afterStart);
                inserted++;
            }
        }
        return inserted > 0;
    }

    _removeFromRoot(root) {
        for (const image of root.querySelectorAll?.('[data-nm-ica-avatar="true"]') || []) image.remove();
        root.normalize?.();
    }

    cleanupChat(chatId) {
        const doc = this.platform?.getDocument?.();
        for (const image of doc?.querySelectorAll?.('[data-nm-ica-avatar="true"]') || []) {
            if (image.dataset?.nmIcaChat === String(chatId)) image.remove();
        }
        doc?.querySelector?.('#chat')?.normalize?.();
        this.invalidateAssets(String(chatId));
    }

    cleanup() {
        const doc = this.platform?.getDocument?.();
        for (const image of doc?.querySelectorAll?.('[data-nm-ica-avatar="true"]') || []) image.remove();
        doc?.querySelector?.('#chat')?.normalize?.();
        const URLApi = doc?.defaultView?.URL || globalThis.URL;
        for (const url of this.urls.values()) {
            try { URLApi?.revokeObjectURL?.(url); } catch { /* ignore */ }
        }
        this.urls.clear();
        this.assets.clear();
        this.assetVersions.clear();
        this.renderVersions.clear();
    }
}
