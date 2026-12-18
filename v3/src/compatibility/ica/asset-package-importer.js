const DEFAULT_LIMITS = Object.freeze({
    maxArchiveBytes: 64 * 1024 * 1024,
    maxEntryBytes: 12 * 1024 * 1024,
    maxEntries: 500,
    maxTotalUncompressedBytes: 64 * 1024 * 1024,
    maxMetadataBytes: 2 * 1024 * 1024,
});

function bytesOf(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw new TypeError('Expected binary file data');
}

function readU32BE(bytes, offset) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
}

function readU32LE(bytes, offset) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function readU16LE(bytes, offset) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function decodeBase64(text) {
    const normalized = String(text || '').replace(/\s+/g, '');
    if (!normalized || typeof atob !== 'function') throw new TypeError('Base64 decoding is unavailable');
    const binary = atob(normalized);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function inflate(bytes, maxOutputBytes, format) {
    if (typeof DecompressionStream !== 'function') throw new Error('Compressed image metadata or ZIP entries are not supported by this browser');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxOutputBytes) {
                await reader.cancel();
                throw new RangeError('ZIP entry exceeds the configured uncompressed size limit');
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        output.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return output;
}

function inflateRaw(bytes, maxOutputBytes) {
    return inflate(bytes, maxOutputBytes, 'deflate-raw');
}

function inflateZlib(bytes, maxOutputBytes) {
    return inflate(bytes, maxOutputBytes, 'deflate');
}

function parseJsonCandidate(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
}

async function decodePngText(bytes, limits) {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 33 || !signature.every((value, index) => bytes[index] === value)) {
        throw new TypeError('File is not a valid PNG image');
    }
    const metadata = {};
    let offset = 8;
    let chunks = 0;
    while (offset + 12 <= bytes.length) {
        const length = readU32BE(bytes, offset);
        if (length > limits.maxMetadataBytes && length > limits.maxEntryBytes) throw new RangeError('PNG chunk is too large');
        const type = decodeUtf8(bytes.subarray(offset + 4, offset + 8));
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > bytes.length) throw new TypeError('PNG chunk extends beyond file bounds');
        const data = bytes.subarray(dataStart, dataEnd);
        if ((type === 'tEXt' || type === 'iTXt') && length > limits.maxMetadataBytes) {
            throw new RangeError('PNG character metadata exceeds the configured size limit');
        }
        if (type === 'tEXt') {
            const separator = data.indexOf(0);
            if (separator > 0) {
                const key = decodeUtf8(data.subarray(0, separator));
                const value = decodeUtf8(data.subarray(separator + 1));
                if (key === 'chara' || key === 'ccv3') metadata[key] = value;
            }
        } else if (type === 'iTXt') {
            const first = data.indexOf(0);
            if (first > 0) {
                const key = decodeUtf8(data.subarray(0, first));
                if (key === 'chara' || key === 'ccv3') {
                    let cursor = first + 1;
                    const compressed = data[cursor++] === 1;
                    cursor += 1;
                    const languageEnd = data.indexOf(0, cursor);
                    if (languageEnd < 0) throw new TypeError('Malformed PNG international text chunk');
                    cursor = languageEnd + 1;
                    const translatedEnd = data.indexOf(0, cursor);
                    if (translatedEnd < 0) throw new TypeError('Malformed PNG international text chunk');
                    cursor = translatedEnd + 1;
                    const payload = data.subarray(cursor);
                    const decoded = compressed ? await inflateZlib(payload, limits.maxMetadataBytes) : payload;
                    metadata[key] = decodeUtf8(decoded);
                }
            }
        }
        offset = dataEnd + 4;
        chunks += 1;
        if (type === 'IEND') break;
        if (chunks > 100000) throw new RangeError('PNG contains too many chunks');
    }
    let card = parseJsonCandidate(metadata.ccv3);
    if (!card && metadata.chara) {
        try { card = parseJsonCandidate(decodeUtf8(decodeBase64(metadata.chara))); } catch { /* malformed card metadata */ }
    }
    if (!card && metadata.ccv3) card = parseJsonCandidate(metadata.ccv3);
    if (!card) throw new TypeError('PNG does not contain supported character-card metadata');
    const data = card.data && typeof card.data === 'object' ? card.data : card;
    const name = String(data.name || card.name || '').trim();
    if (!name) throw new TypeError('Character card metadata has no character name');
    return { name, description: String(data.description || '').slice(0, 20000), metadata: card, image: bytes.slice(), mimeType: 'image/png' };
}

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function findEocd(bytes) {
    const min = Math.max(0, bytes.length - 22 - 65535);
    for (let offset = bytes.length - 22; offset >= min; offset -= 1) {
        if (readU32LE(bytes, offset) === 0x06054b50) return offset;
    }
    return -1;
}

function normalizeCharacterName(value) {
    return String(value || '').normalize('NFKC').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
        .replace(/\b\p{L}/gu, letter => letter.toLocaleUpperCase());
}

function inferFilenameIdentity(path) {
    let stem = String(path || '').split('/').pop().replace(/\.[^.]+$/, '');
    let variant = 'default';
    for (const [pattern, value] of [[/^(?:intimacy|intimate)[_-]+/i, 'intimacy'], [/^(?:alternate|alternative|alt)[_-]+/i, 'alternate'], [/^(?:default|normal|portrait)[_-]+/i, 'default']]) {
        if (pattern.test(stem)) { stem = stem.replace(pattern, ''); variant = value; break; }
    }
    return { characterName: normalizeCharacterName(stem), variant };
}


function collectManifestAssetMetadata(value, output = new Map()) {
    if (Array.isArray(value)) {
        for (const item of value) collectManifestAssetMetadata(item, output);
        return output;
    }
    if (!value || typeof value !== 'object') return output;
    let path = typeof value.path === 'string' ? value.path.split(String.fromCharCode(92)).join('/') : '';
    if (path.startsWith('./')) path = path.slice(2);
    const extension = path.toLowerCase().split('.').pop();
    if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(extension)) {
        output.set(path, {
            characterName: String(value.characterName || value.character || ''),
            assetType: String(value.assetType || value.kind || value.type || ''),
            category: String(value.category || ''),
            variant: String(value.variant || ''),
            label: String(value.label || ''),
        });
    }
    for (const child of Object.values(value)) collectManifestAssetMetadata(child, output);
    return output;
}

function collectManifestImagePaths(value, key = '', output = new Set(), inheritedCharacterContext = false) {
    const keySignalsCharacter = /(?:character|portrait|avatar)/i.test(key);
    if (typeof value === 'string') {
        if (/\.(?:png|jpe?g|webp|gif)$/i.test(value) && (inheritedCharacterContext || keySignalsCharacter)) {
            output.add(value.replace(/\\/g, '/').replace(/^\.?\//, ''));
        }
        return output;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectManifestImagePaths(item, key, output, inheritedCharacterContext || keySignalsCharacter);
        return output;
    }
    if (value && typeof value === 'object') {
        const typeHint = [value.type, value.kind, value.category, value.assetType].filter(Boolean).join(' ');
        const objectSignalsCharacter = /(?:character|portrait|avatar)/i.test(typeHint)
            || Boolean(value.characterId || value.characterName || value.portrait || value.avatar);
        const context = inheritedCharacterContext || keySignalsCharacter || objectSignalsCharacter;
        for (const [childKey, child] of Object.entries(value)) {
            collectManifestImagePaths(child, childKey, output, context);
        }
    }
    return output;
}

function normalizeAssetPath(path) {
    return String(path || '').split(String.fromCharCode(92)).join('/')
        .replace(/^\.\//, '').split('/').filter(Boolean).join('/');
}

function findManifestAssetMetadata(manifestAssets, entryPath) {
    const normalized = normalizeAssetPath(entryPath);
    if (manifestAssets.has(normalized)) return manifestAssets.get(normalized);
    const suffixMatches = [...manifestAssets.entries()].filter(([path]) => {
        const candidate = normalizeAssetPath(path);
        return normalized.endsWith('/' + candidate) || candidate.endsWith('/' + normalized);
    });
    if (suffixMatches.length === 1) return suffixMatches[0][1];
    if (suffixMatches.length > 1) return {};
    const basename = normalized.split('/').pop();
    const basenameMatches = [...manifestAssets.entries()].filter(([path]) => normalizeAssetPath(path).split('/').pop() === basename);
    return basenameMatches.length === 1 ? basenameMatches[0][1] : {};
}

function hasMeaningfulFilenameIdentity(value) {
    const normalized = normalizeCharacterName(value);
    const tokens = normalized.toLocaleLowerCase().split(' ');
    const generic = ['portrait', 'image', 'avatar', 'character', 'asset', 'photo', 'cover'];
    return Boolean(normalized) && !(generic.includes(tokens[0]) && tokens.slice(1).every(token => /^\d+$/.test(token)));
}

function isCharacterPortraitPath(path) {
    const normalized = String(path || '').replace(/\\/g, '/').toLocaleLowerCase();
    return /(?:^|\/)characters\/(?:[^/]+\/)*[^/]+\.(?:png|jpe?g|webp|gif)$/i.test(normalized);
}

function isDefaultCharacterPortrait(path, metadata = {}) {
    const classification = [metadata.assetType, metadata.category, metadata.label].join(' ');
    return isCharacterPortraitPath(path) && !/(?:^|[^a-z])(?:dom|scene)(?:$|[^a-z])/i.test(classification);
}

function safeZipPath(path) {
    const normalized = String(path || '').replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || /[\u0000-\u001f\u007f]/.test(normalized)) return false;
    return !normalized.split('/').some(part => part === '..' || part === '.');
}

export class IcaAssetPackageImporter {
    constructor({ avatarRegistry, limits = {}, logger = null } = {}) {
        if (!avatarRegistry || typeof avatarRegistry.addImage !== 'function') throw new TypeError('A scoped avatar registry is required');
        this.avatarRegistry = avatarRegistry;
        this.limits = { ...DEFAULT_LIMITS, ...limits };
        this.logger = logger;
    }

    async inspectPngCard(input) {
        const bytes = bytesOf(input);
        if (bytes.byteLength > this.limits.maxArchiveBytes) throw new RangeError('PNG card exceeds the configured file size limit');
        return decodePngText(bytes, this.limits);
    }

    async inspectZip(input, { includeNonImages = false } = {}) {
        const bytes = bytesOf(input);
        if (bytes.byteLength > this.limits.maxArchiveBytes) throw new RangeError('ZIP package exceeds the configured archive size limit');
        const eocd = findEocd(bytes);
        if (eocd < 0 || eocd + 22 > bytes.length) throw new TypeError('Invalid ZIP archive');
        const entryCount = readU16LE(bytes, eocd + 10);
        const centralSize = readU32LE(bytes, eocd + 12);
        const centralOffset = readU32LE(bytes, eocd + 16);
        if (entryCount > this.limits.maxEntries || centralOffset + centralSize > eocd) throw new RangeError('ZIP directory exceeds configured limits');
        const entries = [];
        const manifestPaths = new Set();
        const manifestAssets = new Map();
        let totalUncompressed = 0;
        let cursor = centralOffset;
        for (let index = 0; index < entryCount; index += 1) {
            if (cursor + 46 > bytes.length || readU32LE(bytes, cursor) !== 0x02014b50) throw new TypeError('Invalid ZIP central directory');
            const flags = readU16LE(bytes, cursor + 8);
            const method = readU16LE(bytes, cursor + 10);
            const expectedCrc = readU32LE(bytes, cursor + 16);
            const compressedSize = readU32LE(bytes, cursor + 20);
            const uncompressedSize = readU32LE(bytes, cursor + 24);
            const nameLength = readU16LE(bytes, cursor + 28);
            const extraLength = readU16LE(bytes, cursor + 30);
            const commentLength = readU16LE(bytes, cursor + 32);
            const localOffset = readU32LE(bytes, cursor + 42);
            const nameStart = cursor + 46;
            const nameEnd = nameStart + nameLength;
            if (nameEnd + extraLength + commentLength > bytes.length) throw new TypeError('ZIP directory entry is out of bounds');
            const name = decodeUtf8(bytes.subarray(nameStart, nameEnd));
            cursor = nameEnd + extraLength + commentLength;
            if (name.endsWith('/') || !safeZipPath(name)) continue;
            if (flags & 1) throw new TypeError('Encrypted ZIP entries are not supported');
            totalUncompressed += uncompressedSize;
            if (uncompressedSize > this.limits.maxEntryBytes || compressedSize > this.limits.maxArchiveBytes
                || totalUncompressed > this.limits.maxTotalUncompressedBytes) throw new RangeError('ZIP entries exceed configured limits');
            if (![0, 8].includes(method)) continue;
            if (localOffset + 30 > bytes.length || readU32LE(bytes, localOffset) !== 0x04034b50) throw new TypeError('Invalid ZIP local file header');
            const localNameLength = readU16LE(bytes, localOffset + 26);
            const localExtraLength = readU16LE(bytes, localOffset + 28);
            const dataStart = localOffset + 30 + localNameLength + localExtraLength;
            const dataEnd = dataStart + compressedSize;
            if (dataEnd > bytes.length) throw new TypeError('ZIP entry data is out of bounds');
            const compressed = bytes.subarray(dataStart, dataEnd);
            const data = method === 0 ? compressed.slice() : await inflateRaw(compressed, this.limits.maxEntryBytes);
            if (data.byteLength !== uncompressedSize) throw new TypeError('ZIP entry size mismatch');
            if (crc32(data) !== expectedCrc) throw new TypeError('ZIP entry checksum validation failed');
            if (/\.json$/i.test(name) && /(?:^|\/)(?:manifest|package|metadata)\.json$/i.test(name)
                && data.byteLength <= this.limits.maxMetadataBytes) {
                try {
                    const manifest = JSON.parse(decodeUtf8(data));
                    for (const path of collectManifestImagePaths(manifest)) manifestPaths.add(path);
                    for (const [path, metadata] of collectManifestAssetMetadata(manifest)) manifestAssets.set(path, metadata);
                } catch { /* malformed optional manifest is ignored; folder filtering remains active */ }
                if (includeNonImages) entries.push({ name, data, size: data.byteLength });
                continue;
            }
            if (!includeNonImages && !/\.(png|jpe?g|webp|gif)$/i.test(name)) continue;
            entries.push({ name, data, size: data.byteLength });
        }
        Object.defineProperty(entries, 'manifestPaths', { value: manifestPaths, enumerable: false });
        Object.defineProperty(entries, 'manifestAssets', { value: manifestAssets, enumerable: false });
        return entries;
    }

    async inspectPackageZip(input) {
        return this.inspectZip(input, { includeNonImages: true });
    }

    async previewZip(input, characters = []) {
        const allEntries = await this.inspectZip(input);
        const manifestPaths = allEntries.manifestPaths || new Set();
        const entries = allEntries.filter(entry => isCharacterPortraitPath(entry.name) || manifestPaths.has(entry.name.replace(/\\/g, '/').replace(/^\.?\//, '')));
        const roster = Array.isArray(characters) ? characters : [];
        return entries.map(entry => {
            const inferred = inferFilenameIdentity(entry.name);
            const entryPath = normalizeAssetPath(entry.name);
            const manifest = findManifestAssetMetadata(allEntries.manifestAssets || new Map(), entryPath);
            const manifestName = normalizeCharacterName(manifest.characterName || '');
            // A descriptive character filename is the asset's own identity. Manifest metadata
            // is a fallback, never an override that can silently cross-assign another character.
            const filenameIsIdentifiable = hasMeaningfulFilenameIdentity(inferred.characterName);
            const inferredCharacterName = filenameIsIdentifiable ? inferred.characterName : manifestName;
            const identityConflict = Boolean(filenameIsIdentifiable && manifestName
                && inferredCharacterName.toLocaleLowerCase() !== manifestName.toLocaleLowerCase());
            const resolvedName = inferredCharacterName || manifestName;
            const assetKind = (manifest.assetType + ' ' + manifest.category).toLocaleLowerCase();
            const suggestedVariant = manifest.variant || (/intimacy|intimate/.test(assetKind) ? 'intimacy' : inferred.variant);
            const matches = roster.filter(character => normalizeCharacterName(character.name).toLocaleLowerCase()
                === resolvedName.toLocaleLowerCase());
            return {
                ...entry,
                defaultIncluded: isDefaultCharacterPortrait(entry.name, manifest),
                inferredCharacterName: resolvedName,
                suggestedVariant,
                suggestedCharacterId: matches.length === 1 ? String(matches[0].id) : null,
                suggestedCharacterName: matches.length === 1 ? String(matches[0].name) : resolvedName,
                identityConflict,
                manifestCharacterName: manifestName || '',
                ambiguous: matches.length > 1,
                unmatched: matches.length === 0,
            };
        });
    }

    async importZip(scopeId, input, assignments = [], characters = [], { selectedOnly = false } = {}) {
        const preview = await this.previewZip(input, characters);
        const roster = new Map((Array.isArray(characters) ? characters : []).map(character => [String(character.id), character]));
        const assignmentMap = new Map((Array.isArray(assignments) ? assignments : [])
            .filter(item => item && item.entryName && (item.characterId || item.characterName))
            .map(item => [String(item.entryName), item]));
        const results = [];
        const entriesToImport = selectedOnly ? preview.filter(entry => assignmentMap.has(String(entry.name))) : preview;
        for (const entry of entriesToImport) {
            const assignment = assignmentMap.get(entry.name);
            const assignedName = normalizeCharacterName(assignment?.characterName || '');
            let character = assignedName
                ? [...roster.values()].find(item => normalizeCharacterName(item.name).toLocaleLowerCase() === assignedName.toLocaleLowerCase())
                : null;
            const characterId = assignment?.characterId || entry.suggestedCharacterId;
            if (!character && !assignedName && characterId) character = roster.get(String(characterId));
            if (!character) {
                const name = assignedName || normalizeCharacterName(entry.inferredCharacterName);
                if (name) character = { id: 'story:' + name.toLocaleLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-'), name };
            }
            if (!character) { results.push({ entryName: entry.name, status: 'unassigned' }); continue; }
            try {
                const variant = normalizeCharacterName(assignment?.variant || entry.suggestedVariant || 'default').toLocaleLowerCase();
                const assetId = await this.avatarRegistry.addImage(scopeId, character, variant, entry.data, { filename: entry.name, label: variant });
                results.push({ entryName: entry.name, characterId: String(character.id || ''), characterName: character.name, variant, assetId, status: 'imported' });
            } catch (error) { results.push({ entryName: entry.name, status: 'rejected', reason: String(error?.message || error) }); }
        }
        return { results, imported: results.filter(item => item.status === 'imported').length };
    }

    async importStandaloneImage(scopeId, input, characterId, characters = [], variant = 'default', filename = '', characterName = '') {
        const roster = Array.isArray(characters) ? characters : [];
        const cleanName = normalizeCharacterName(characterName);
        const character = roster.find(item => String(item.id) === String(characterId))
            || (cleanName ? { id: 'story:' + cleanName.toLocaleLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-'), name: cleanName } : null);
        if (!character) throw new Error('Enter a character name before importing this image');
        const bytes = bytesOf(input);
        const assetId = await this.avatarRegistry.addImage(scopeId, character, variant, bytes, { filename });
        return { status: 'imported', characterId: String(character.id), assetId, variant };
    }

    async importPngCard(scopeId, input, characterId = null, characters = [], characterName = '') {
        const card = await this.inspectPngCard(input);
        const roster = Array.isArray(characters) ? characters : [];
        const matches = characterId
            ? roster.filter(character => String(character.id) === String(characterId))
            : roster.filter(character => String(character.name || '').normalize('NFKC').toLocaleLowerCase()
                === card.name.normalize('NFKC').toLocaleLowerCase());
        const cleanName = normalizeCharacterName(characterName);
        const character = matches.length === 1 ? matches[0]
            : (cleanName ? { id: 'story:' + cleanName.toLocaleLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-'), name: cleanName } : null);
        if (!character) return { status: matches.length ? 'ambiguous' : 'unmatched', cardName: card.name, candidates: matches.map(item => ({ id: item.id, name: item.name })) };
        const assetId = await this.avatarRegistry.addImage(scopeId, character, 'default', card.image, { filename: card.name + '.png', label: 'PNG character card' });
        return { status: 'imported', cardName: card.name, characterId: String(character.id), assetId };
    }
}

export const icaPackageImporterInternals = Object.freeze({ safeZipPath, findEocd, decodePngText, crc32, collectManifestImagePaths, collectManifestAssetMetadata, isCharacterPortraitPath, isDefaultCharacterPortrait, normalizeAssetPath, findManifestAssetMetadata, hasMeaningfulFilenameIdentity });
