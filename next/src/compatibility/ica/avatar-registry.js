const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function normalizeName(value) {
    return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function bytesOf(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return null;
}

function sniffImageType(value) {
    const bytes = bytesOf(value);
    if (!bytes) return '';
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes.length >= 6) {
        const header = String.fromCharCode(...bytes.subarray(0, 6));
        if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
    }
    return '';
}

function safeImageUrl(value, { allowRemoteUrls = false } = {}) {
    if (typeof value !== 'string') return '';
    const url = value.trim();
    if (!url || url.length > 2_000_000) return '';
    if (/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=\r\n]+$/i.test(url)) return url;
    if (url.startsWith('/') && !url.startsWith('//') && !url.includes('\\')) return url;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith('//')
        && !url.includes('\\') && !url.split('/').includes('..')) return url;
    if (allowRemoteUrls && /^https:\/\//i.test(url)) return url;
    return '';
}

function variantKey(value) {
    return value === 'alternate' || value === 'alt' ? 'alternate' : 'default';
}

function assetMatchesCharacter(asset, character) {
    const id = String(character?.id ?? character?.characterId ?? '');
    const name = normalizeName(character?.name ?? character?.characterName ?? '');
    return (id && String(asset.characterId ?? '') === id)
        || (name && normalizeName(asset.characterName) === name);
}

export class AvatarRegistry {
    constructor({
        assetStore,
        maxImageBytes = 12 * 1024 * 1024,
        allowRemoteUrls = false,
        resolveNativeAvatar = () => '',
        now = () => Date.now(),
    } = {}) {
        if (!assetStore || typeof assetStore.putAsset !== 'function' || typeof assetStore.listAssets !== 'function') {
            throw new TypeError('AvatarRegistry requires a scoped asset store');
        }
        this.assetStore = assetStore;
        this.maxImageBytes = Math.max(1024, Number(maxImageBytes) || 12 * 1024 * 1024);
        this.allowRemoteUrls = allowRemoteUrls === true;
        this.resolveNativeAvatar = resolveNativeAvatar;
        this.now = now;
    }

    async importLegacySettings(scopeId, legacySettings = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('A chat scope ID is required for legacy avatar import');
        const characters = legacySettings?.characters;
        if (!characters || typeof characters !== 'object' || Array.isArray(characters)) {
            return { imported: 0, ignored: 0, warnings: ['No legacy character avatar settings were found.'] };
        }
        let imported = 0;
        let ignored = 0;
        const warnings = [];
        for (const [characterId, character] of Object.entries(characters)) {
            if (!character || typeof character !== 'object') { ignored += 1; continue; }
            const characterName = String(character.name ?? '').trim();
            if (!characterName) { ignored += 1; continue; }
            for (const [legacySlot, variant] of [['defaultAvatar', 'default'], ['altAvatar', 'alternate']]) {
                const source = character[legacySlot];
                if (!source || typeof source !== 'object') continue;
                const url = safeImageUrl(source.url, { allowRemoteUrls: this.allowRemoteUrls });
                if (!url) {
                    ignored += 1;
                    warnings.push('Skipped an unsupported or unsafe legacy image URL for ' + characterName + '.');
                    continue;
                }
                const assetId = 'legacy-avatar:' + characterId + ':' + variant;
                await this.assetStore.putAsset(scope, assetId, {
                    kind: 'avatar',
                    assetType: 'character_avatar',
                    characterId: String(characterId),
                    characterName,
                    variant,
                    url,
                    mimeType: String(source.mimeType || '').slice(0, 100),
                    filename: String(source.filename || '').slice(0, 255),
                    legacyStorageType: String(source.storageType || '').slice(0, 50),
                    legacyHash: String(source.hash || '').slice(0, 100),
                    importedAt: this.now(),
                });
                imported += 1;
            }
        }
        return { imported, ignored, warnings };
    }

    async addImage(scopeId, character, variant, input, { filename = '', label = '' } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('A chat scope ID is required');
        const characterId = String(character?.id ?? character?.characterId ?? '').trim();
        const characterName = String(character?.name ?? character?.characterName ?? '').trim();
        if (!characterId && !characterName) throw new TypeError('A character ID or name is required');
        const bytes = bytesOf(input);
        if (!bytes || !bytes.length) throw new TypeError('Image bytes are required');
        if (bytes.byteLength > this.maxImageBytes) throw new RangeError('Image exceeds the configured size limit');
        const mimeType = sniffImageType(bytes);
        if (!IMAGE_TYPES.has(mimeType)) throw new TypeError('Unsupported or invalid image file');
        const normalizedVariant = variantKey(variant);
        const assetId = 'avatar:' + (characterId || normalizeName(characterName)) + ':' + normalizedVariant;
        await this.assetStore.putAsset(scope, assetId, {
            kind: 'avatar',
            assetType: 'character_avatar',
            characterId,
            characterName,
            variant: normalizedVariant,
            mimeType,
            data: bytes,
            filename: String(filename).slice(0, 255),
            label: String(label).slice(0, 100),
            importedAt: this.now(),
        });
        return assetId;
    }

    async resolve(scopeId, character, variant = 'default') {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('A chat scope ID is required');
        const assets = await this.assetStore.listAssets(scope);
        const matches = assets.filter(asset => ['avatar', 'ica-image'].includes(asset?.kind) && assetMatchesCharacter(asset, character));
        const preferred = variantKey(variant);
        const sort = list => list.sort((a, b) => {
            if (a.isPrimary === true && b.isPrimary !== true) return -1;
            if (b.isPrimary === true && a.isPrimary !== true) return 1;
            return Number(b.importedAt || 0) - Number(a.importedAt || 0);
        });
        const selected = sort(matches.filter(asset => asset.variant === preferred))[0]
            || sort(matches.filter(asset => asset.variant === 'default' || !asset.variant))[0]
            || null;
        if (selected) return { ...selected };
        const nativeUrl = safeImageUrl(this.resolveNativeAvatar(character), { allowRemoteUrls: this.allowRemoteUrls });
        return nativeUrl ? {
            kind: 'native-avatar',
            characterId: String(character?.id ?? character?.characterId ?? ''),
            characterName: String(character?.name ?? ''),
            variant: 'default',
            url: nativeUrl,
        } : null;
    }
}

export const avatarInternals = Object.freeze({ normalizeName, sniffImageType, safeImageUrl });
