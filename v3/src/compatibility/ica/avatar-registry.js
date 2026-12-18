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

function decodeBase64Image(value, maxImageBytes) {
    const match = String(value || '').match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([a-z0-9+/=\r\n]+)$/i);
    if (!match) return null;
    const encoded = match[2].replace(/\s+/g, '');
    if (!encoded || Math.ceil(encoded.length * 3 / 4) > maxImageBytes + 2) return null;
    if (typeof atob !== 'function') return null;
    try {
        const binary = atob(encoded);
        if (binary.length > maxImageBytes) return null;
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        const detected = sniffImageType(bytes);
        if (detected !== match[1].toLowerCase()) return null;
        return { url: 'data:' + detected + ';base64,' + encoded, mimeType: detected, bytes };
    } catch {
        return null;
    }
}

function safeImageUrl(value, { allowRemoteUrls = false, maxImageBytes = 12 * 1024 * 1024 } = {}) {
    if (typeof value !== 'string') return '';
    const url = value.trim();
    if (!url || url.length > 2_000_000 || /[\u0000-\u001f\u007f]/.test(url)) return '';
    if (url.startsWith('data:')) return decodeBase64Image(url, maxImageBytes)?.url || '';
    if (allowRemoteUrls && /^https:\/\//i.test(url)) return url;
    if (url.startsWith('//') || url.includes('\\')) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
        const path = url.split(/[?#]/, 1)[0];
        try {
            if (path.split('/').some(segment => decodeURIComponent(segment) === '..')) return '';
        } catch { return ''; }
        return url;
    }
    return '';
}

function variantKey(value) {
    const raw = String(value ?? 'default').trim();
    if (!raw || raw.toLocaleLowerCase() === 'default') return 'default';
    if (['alternate', 'alt'].includes(raw.toLocaleLowerCase())) return 'alternate';
    return 'mapped:' + raw.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 80);
}

function legacyImageSource(source, allowRemoteUrls, maxImageBytes) {
    if (typeof source === 'string') {
        const url = safeImageUrl(source, { allowRemoteUrls });
        if (!url) return null;
        const data = url.startsWith('data:') ? decodeBase64Image(url, maxImageBytes) : null;
        return data ? { url: data.url, mimeType: data.mimeType } : { url, mimeType: '' };
    }
    if (!source || typeof source !== 'object') return null;
    const bytes = bytesOf(source.data ?? source.bytes);
    if (bytes?.length) {
        if (bytes.byteLength > maxImageBytes) return null;
        const mimeType = sniffImageType(bytes);
        if (!IMAGE_TYPES.has(mimeType)) return null;
        return { data: bytes, mimeType };
    }
    let url = source.url || source.dataUrl || source.dataURL
        || (typeof source.data === 'string' ? source.data : '');
    const mimeType = String(source.mimeType || source.type || 'image/png').toLowerCase();
    if (!url && typeof source.base64 === 'string' && IMAGE_TYPES.has(mimeType)) {
        url = 'data:' + mimeType + ';base64,' + source.base64.replace(/\s+/g, '');
    }
    const safeUrl = safeImageUrl(url, { allowRemoteUrls, maxImageBytes });
    return safeUrl ? { url: safeUrl, mimeType: safeUrl.startsWith('data:') ? safeUrl.slice(5, safeUrl.indexOf(';')) : mimeType } : null;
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
        const uploaded = legacySettings.uploadedAssets && typeof legacySettings.uploadedAssets === 'object'
            ? legacySettings.uploadedAssets : {};
        let imported = 0;
        let ignored = 0;
        const warnings = [];
        for (const [characterId, character] of Object.entries(characters)) {
            if (!character || typeof character !== 'object') { ignored += 1; continue; }
            const characterName = String(character.name ?? '').trim();
            if (!characterName) { ignored += 1; continue; }
            const references = [
                ['default', character.defaultAvatar || null, character.defaultAvatarAssetId || character.defaultAssetId || character.defaultAvatar?.assetId, 'default'],
                ['alternate', character.altAvatar || null, character.altAvatarAssetId || character.altAssetId || character.altAvatar?.assetId, 'alternate'],
                ...(Array.isArray(character.imageMappings) ? character.imageMappings.slice(0, 200).map(mapping => [
                    String(mapping?.label || mapping?.name || 'mapped'),
                    mapping,
                    mapping?.assetId,
                    String(mapping?.label || mapping?.name || 'mapped'),
                ]) : []),
            ];
            for (const [label, directSource, referencedId, variant] of references) {
                const directResolved = legacyImageSource(directSource, this.allowRemoteUrls, this.maxImageBytes);
                const source = directResolved ? directSource : (referencedId ? uploaded[referencedId] : null);
                if (!source) {
                    if (directSource || referencedId) {
                        ignored += 1;
                        warnings.push('Skipped an unsupported, oversized or unsafe legacy image for ' + characterName + '.');
                    }
                    continue;
                }
                const resolvedSource = directResolved || legacyImageSource(source, this.allowRemoteUrls, this.maxImageBytes);
                if (!resolvedSource) {
                    ignored += 1;
                    warnings.push('Skipped an unsupported, oversized or unsafe legacy image for ' + characterName + '.');
                    continue;
                }
                const assetId = 'legacy-avatar:' + characterId + ':' + variantKey(variant);
                await this.assetStore.putAsset(scope, assetId, {
                    kind: 'avatar',
                    assetType: 'character_avatar',
                    characterId: String(characterId),
                    characterName,
                    variant: variantKey(variant),
                    label: String(label || '').slice(0, 100),
                    legacyAssetId: String(referencedId || source.assetId || ''),
                    ...resolvedSource,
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

    async resolve(scopeId, character, variant = 'default', { sourcePriority = 'character-avatar' } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('A chat scope ID is required');
        const assets = await this.assetStore.listAssets(scope);
        const matches = assets.filter(asset => ['avatar', 'ica-image'].includes(asset?.kind) && assetMatchesCharacter(asset, character));
        const settings = character && typeof character === 'object' ? character : {};
        const mappedMode = settings.avatarMode === 'mapped' || settings.defaultAvatarsOnly === false;
        const requestedVariant = String(variant || 'default');
        const effectiveVariant = requestedVariant !== 'default'
            ? requestedVariant : (settings.variantMode || 'default');
        let preferred = variantKey(mappedMode ? effectiveVariant : 'default');
        if (mappedMode && effectiveVariant && effectiveVariant !== 'default') {
            const mapping = (Array.isArray(settings.imageMappings) ? settings.imageMappings : [])
                .find(item => String(item.label || '').toLocaleLowerCase() === effectiveVariant.toLocaleLowerCase());
            if (mapping?.assetId) {
                const mapped = matches.find(asset => asset.assetId === mapping.assetId || asset.legacyAssetId === mapping.assetId);
                if (mapped) return { ...mapped };
            }
            preferred = variantKey(effectiveVariant);
        }
        const defaultAssetId = String(settings.defaultAvatarAssetId || settings.defaultAssetId || settings.defaultAvatar?.assetId || '');
        const sort = list => list.sort((a, b) => {
            if (a.isPrimary === true && b.isPrimary !== true) return -1;
            if (b.isPrimary === true && a.isPrimary !== true) return 1;
            return Number(b.importedAt || 0) - Number(a.importedAt || 0);
        });
        const byId = defaultAssetId ? matches.find(asset => asset.assetId === defaultAssetId || asset.legacyAssetId === defaultAssetId) : null;
        const selected = byId
            || sort(matches.filter(asset => asset.variant === preferred || asset.label === String(variant)))[0]
            || sort(matches.filter(asset => asset.variant === 'default' || !asset.variant))[0]
            || null;
        const nativeUrl = safeImageUrl(this.resolveNativeAvatar(character), { allowRemoteUrls: this.allowRemoteUrls, maxImageBytes: this.maxImageBytes });
        const nativeAsset = nativeUrl ? {
            kind: 'native-avatar',
            characterId: String(character?.id ?? character?.characterId ?? ''),
            characterName: String(character?.name ?? ''),
            variant: 'default',
            url: nativeUrl,
        } : null;
        const legacyUrl = safeImageUrl(settings.defaultAvatar?.url, { allowRemoteUrls: this.allowRemoteUrls, maxImageBytes: this.maxImageBytes });
        const legacyAsset = legacyUrl ? {
            kind: 'legacy-avatar',
            assetType: 'character_avatar',
            characterId: String(settings.id || settings.characterId || ''),
            characterName: String(settings.name || ''),
            variant: 'default',
            url: legacyUrl,
        } : null;
        const priority = ['character-avatar', 'imported-assets', 'manual-only'].includes(sourcePriority)
            ? sourcePriority : 'character-avatar';
        if (priority === 'manual-only') return selected ? { ...selected } : null;
        if (priority === 'character-avatar' && preferred === 'default' && effectiveVariant === 'default') {
            return nativeAsset || (selected ? { ...selected } : null) || legacyAsset;
        }
        return (selected ? { ...selected } : null) || nativeAsset || legacyAsset;
    }
}

export const avatarInternals = Object.freeze({ normalizeName, sniffImageType, safeImageUrl });
