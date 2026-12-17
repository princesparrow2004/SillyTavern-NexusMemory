import { applyAvatarDisplayPolicy, findCharacterMentions } from './matching.js';

function hash(value) {
    const text = String(value ?? '');
    let result = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        result ^= text.charCodeAt(index);
        result = Math.imul(result, 16777619);
    }
    return (result >>> 0).toString(16);
}

function characterSettings(character, settings) {
    const map = settings?.characters && typeof settings.characters === 'object' ? settings.characters : {};
    const id = String(character?.id ?? character?.characterId ?? '');
    const name = String(character?.name ?? '');
    const local = map[id] || map[name] || Object.values(map).find(item =>
        String(item?.name || '').trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase()) || {};
    return { ...character, ...local, id: id || local.id, name: name || local.name };
}

function isSkippedTextNode(node) {
    const parent = node?.parentElement;
    if (!parent) return true;
    return Boolean(parent.closest(
        'code, pre, a, script, style, textarea, input, select, button, [contenteditable="true"], .nm-next-ica-wrap'
    ));
}

function chooseAvatarVariant(character, messageText, globalSettings) {
    const avatarMode = character.avatarMode || globalSettings.avatarMode || 'default-only';
    if (character.defaultAvatarsOnly === true) return 'default';
    if (avatarMode !== 'mapped' && character.defaultAvatarsOnly !== false) return 'default';
    const strategy = character.variantStrategy || globalSettings.variantStrategy || 'default';
    const mappings = Array.isArray(character.imageMappings) ? character.imageMappings : [];
    if (strategy === 'triggered') {
        const text = String(messageText || '').normalize('NFKC').toLocaleLowerCase();
        const matches = mappings.map(mapping => {
            const triggers = Array.isArray(mapping.triggers) ? mapping.triggers
                : Array.isArray(mapping.keywords) ? mapping.keywords
                    : typeof mapping.triggers === 'string' ? mapping.triggers.split(/[,;\n]/) : [];
            const matched = triggers.map(value => String(value || '').trim()).filter(Boolean)
                .filter(value => text.includes(value.normalize('NFKC').toLocaleLowerCase()));
            return { mapping, matched };
        }).filter(item => item.matched.length)
            .sort((a, b) => (Number(b.mapping.priority) || 0) - (Number(a.mapping.priority) || 0)
                || Math.max(...b.matched.map(value => value.length)) - Math.max(...a.matched.map(value => value.length)));
        if (matches[0]) return matches[0].mapping.label || 'default';
    }
    return character.variantMode || globalSettings.variantMode || 'default';
}

function initialFor(name) {
    return String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toLocaleUpperCase() || '?';
}

export class InlineAvatarRenderer {
    constructor({
        document = globalThis.document,
        avatarRegistry,
        createObjectURL = blob => URL.createObjectURL(blob),
        revokeObjectURL = url => URL.revokeObjectURL(url),
        logger = null,
    } = {}) {
        if (!document) throw new Error('A DOM document is required for ICA rendering');
        if (!avatarRegistry || typeof avatarRegistry.resolve !== 'function') {
            throw new TypeError('InlineAvatarRenderer requires an AvatarRegistry');
        }
        this.document = document;
        this.avatarRegistry = avatarRegistry;
        this.createObjectURL = createObjectURL;
        this.revokeObjectURL = revokeObjectURL;
        this.logger = logger;
        this.objectUrls = new Set();
        this.objectUrlByAssetId = new Map();
        this.activeScopeId = null;
        this.occurrenceCounts = new Map();
    }

    _unwrap(textElement) {
        for (const wrapper of [...textElement.querySelectorAll('.nm-next-ica-wrap')]) {
            const label = wrapper.querySelector('.nm-next-ica-name');
            const text = this.document.createTextNode(label?.textContent || '');
            wrapper.replaceWith(text);
        }
        textElement.normalize?.();
        if (textElement.dataset) delete textElement.dataset.nmNextIcaSignature;
    }

    _signature(text, characters, settings, sceneContext) {
        return hash(JSON.stringify({
            text,
            settings,
            characters: characters.map(character => [
                character.id, character.name, character.aliases, character.enabled,
            ]),
            active: [...(sceneContext?.activeCharacterIds || [])].sort(),
        }));
    }

    async _imageUrl(asset) {
        if (typeof asset?.url === 'string' && asset.url) return asset.url;
        const data = asset?.data;
        if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) return '';
        const key = String(asset.assetId || asset.filename || '');
        if (key && this.objectUrlByAssetId.has(key)) return this.objectUrlByAssetId.get(key);
        const mimeType = String(asset.mimeType || 'image/png');
        const blob = new Blob([data], { type: mimeType });
        const url = this.createObjectURL(blob);
        if (url) {
            this.objectUrls.add(url);
            if (key) this.objectUrlByAssetId.set(key, url);
        }
        return url;
    }

    async _renderTextNode(node, { scopeId, characters, settings, isUser, seenCharacters, occurrenceCounts, activeCharacterIds }) {
        const text = node.nodeValue || '';
        if (!text.trim()) return false;
        const matches = findCharacterMentions(text, characters, {
            nameMatch: settings.nameMatch,
            caseSensitive: settings.caseSensitive,
            exactWordMatch: settings.exactWordMatch,
        });
        if (!matches.length) return false;
        const visible = applyAvatarDisplayPolicy(matches, settings, {
            isUser,
            seenCharacters,
            occurrenceCounts,
            activeCharacterIds,
        });
        if (!visible.length) return false;

        const prepared = [];
        for (const match of visible) {
            const character = characters.find(item => String(item.id) === match.characterId);
            if (!character) continue;
            try {
                const variant = chooseAvatarVariant(character, text, settings);
                const sourcePriority = character.defaultImageSource || character.avatarSourcePriority || settings.defaultImageSource || 'character-avatar';
                const asset = await this.avatarRegistry.resolve(scopeId, character, variant, { sourcePriority });
                const url = asset ? await this._imageUrl(asset) : '';
                prepared.push({ ...match, url, character });
            } catch (error) {
                this.logger?.warn?.('ICA avatar resolution failed', { characterId: match.characterId, error });
            }
        }
        if (!prepared.length) return false;

        const fragment = this.document.createDocumentFragment();
        let cursor = 0;
        for (const match of prepared) {
            if (match.start > cursor) fragment.appendChild(this.document.createTextNode(text.slice(cursor, match.start)));
            const wrapper = this.document.createElement('span');
            wrapper.className = 'nm-next-ica-wrap';
            const placeholder = this.document.createElement('span');
            placeholder.className = 'nm-next-ica-placeholder';
            placeholder.textContent = '';
            placeholder.dataset.initials = initialFor(match.characterName);
            const avatarWidth = Math.max(12, Math.min(256, Number(match.character.avatarWidth || settings.avatarWidth || settings.avatarSize) || 36));
            const avatarHeight = Math.max(12, Math.min(256, Number(match.character.avatarHeight || settings.avatarHeight || settings.avatarSize) || 36));
            placeholder.style.width = avatarWidth + 'px';
            placeholder.style.height = avatarHeight + 'px';
            placeholder.setAttribute('aria-hidden', 'true');
            wrapper.appendChild(placeholder);

            if (match.url) {
                const image = this.document.createElement('img');
                image.className = 'nm-next-ica-avatar nm-next-ica-shape-' + (['circle', 'rounded', 'square'].includes(settings.avatarShape) ? settings.avatarShape : 'circle');
                image.style.width = avatarWidth + 'px';
                image.style.height = avatarHeight + 'px';
                image.src = match.url;
                image.alt = '';
                image.loading = 'lazy';
                image.decoding = 'async';
                image.referrerPolicy = 'no-referrer';
                image.setAttribute('aria-hidden', 'true');
                image.addEventListener('load', () => { placeholder.hidden = true; }, { once: true });
                image.addEventListener('error', () => { image.hidden = true; placeholder.hidden = false; }, { once: true });
                wrapper.appendChild(image);
            }
            const label = this.document.createElement('span');
            label.className = settings.showNameHighlight ? 'nm-next-ica-name nm-next-ica-highlight' : 'nm-next-ica-name';
            label.textContent = match.matchedText;
            wrapper.appendChild(label);
            fragment.appendChild(wrapper);
            cursor = match.end;
        }
        if (cursor < text.length) fragment.appendChild(this.document.createTextNode(text.slice(cursor)));
        node.parentNode.replaceChild(fragment, node);
        return true;
    }

    async renderMessage({
        scopeId,
        messageElement,
        message = {},
        characters = [],
        settings = {},
        sceneContext = {},
        occurrenceCounts = null,
        force = false,
    } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope || !messageElement) return false;
        const textElement = messageElement.querySelector('.mes_text');
        if (!textElement) return false;
        const isUser = message.isUser === true || message.is_user === true
            || messageElement.getAttribute('is_user') === 'true';
        const messageScope = settings.messageScope || 'both';
        if (settings.enabled === false || (messageScope === 'assistant' && isUser)
            || (messageScope === 'user' && !isUser) || messageElement.getAttribute('is_system') === 'true') {
            this._unwrap(textElement);
            return false;
        }

        if (this.activeScopeId && this.activeScopeId !== scope) this.cleanup();
        const configuredCharacters = (Array.isArray(characters) ? characters : []).map(character => characterSettings(character, settings));
        const sourceText = textElement.textContent || '';
        const signature = this._signature(sourceText, configuredCharacters, settings, sceneContext);
        if (!force && textElement.dataset?.nmNextIcaSignature === signature) return false;
        this._unwrap(textElement);
        const walker = this.document.createTreeWalker(textElement, this.document.defaultView?.NodeFilter?.SHOW_TEXT ?? 4);
        const nodes = [];
        let node;
        while ((node = walker.nextNode())) if (!isSkippedTextNode(node)) nodes.push(node);
        const seenCharacters = new Set();
        const messageCounts = occurrenceCounts instanceof Map
            ? occurrenceCounts
            : (this.activeScopeId === scope ? this.occurrenceCounts : new Map());
        const activeCharacterIds = sceneContext.activeCharacterIds instanceof Set
            ? sceneContext.activeCharacterIds
            : null;
        let changed = false;
        for (const textNode of nodes) {
            if (!textNode.parentNode) continue;
            changed = await this._renderTextNode(textNode, {
                scopeId: scope,
                characters: configuredCharacters,
                settings,
                isUser,
                seenCharacters,
                occurrenceCounts: messageCounts,
                activeCharacterIds,
            }) || changed;
        }
        if (textElement.dataset) textElement.dataset.nmNextIcaSignature = signature;
        this.activeScopeId = scope;
        if (messageCounts !== this.occurrenceCounts) this.occurrenceCounts = messageCounts;
        return changed;
    }

    async renderAll({ scopeId, messages = [], messageElements = null, characters = [], settings = {}, sceneContext = {}, force = false } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) return 0;
        if (this.activeScopeId && this.activeScopeId !== scope) this.cleanup();
        const elements = messageElements ? [...messageElements] : [...this.document.querySelectorAll('#chat .mes')];
        const configuredCharacters = (Array.isArray(characters) ? characters : []).map(character => characterSettings(character, settings));
        const counts = new Map();
        const countBefore = [];
        for (let domIndex = 0; domIndex < elements.length; domIndex += 1) {
            const element = elements[domIndex];
            const rawIndex = element.getAttribute('mesid') ?? element.dataset?.mesid;
            const index = rawIndex !== null && rawIndex !== undefined && rawIndex !== ''
                && Number.isInteger(Number(rawIndex)) ? Number(rawIndex) : domIndex;
            const message = messages[index] || {};
            countBefore.push(new Map(counts));
            const isUser = message.isUser === true || message.is_user === true || element.getAttribute('is_user') === 'true';
            const messageScope = settings.messageScope || 'both';
            if (settings.enabled === false || (messageScope === 'assistant' && isUser)
                || (messageScope === 'user' && !isUser) || element.getAttribute('is_system') === 'true') continue;
            const matches = findCharacterMentions(String(message.text ?? message.mes ?? message.content ?? ''),
                configuredCharacters, {
                    nameMatch: settings.nameMatch,
                    caseSensitive: settings.caseSensitive,
                    exactWordMatch: settings.exactWordMatch,
                });
            for (const match of matches) {
                if ((settings.displayFrequency === 'active-scene' || settings.displayFrequency === 'active_scene')
                    && (!(sceneContext.activeCharacterIds instanceof Set) || !sceneContext.activeCharacterIds.has(match.characterId))) continue;
                counts.set(match.characterId, (counts.get(match.characterId) || 0) + 1);
            }
        }
        let rendered = 0;
        for (let domIndex = 0; domIndex < elements.length; domIndex += 1) {
            const element = elements[domIndex];
            const rawIndex = element.getAttribute('mesid') ?? element.dataset?.mesid;
            const index = rawIndex !== null && rawIndex !== undefined && rawIndex !== ''
                && Number.isInteger(Number(rawIndex)) ? Number(rawIndex) : domIndex;
            const message = messages[index] || {};
            if (await this.renderMessage({
                scopeId: scope,
                messageElement: element,
                message,
                characters,
                settings,
                sceneContext,
                occurrenceCounts: countBefore[domIndex],
                force,
            })) rendered += 1;
        }
        this.activeScopeId = scope;
        this.occurrenceCounts = counts;
        return rendered;
    }

    cleanup({ scopeId = null } = {}) {
        if (scopeId && this.activeScopeId && String(scopeId) !== this.activeScopeId) return false;
        const root = this.document.querySelector('#chat') || this.document;
        for (const textElement of root.querySelectorAll('.mes_text')) this._unwrap(textElement);
        for (const url of this.objectUrls) {
            try { this.revokeObjectURL(url); } catch { /* ignore revoked URLs */ }
        }
        this.objectUrls.clear();
        this.objectUrlByAssetId.clear();
        this.occurrenceCounts.clear();
        this.activeScopeId = null;
        return true;
    }
}
