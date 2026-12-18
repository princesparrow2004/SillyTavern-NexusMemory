const RECORD_TYPES = new Set(['fact', 'entity', 'event', 'rule', 'state']);
const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg', 'gif', 'avif']);

function plainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value)
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
}
function normalizePath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').replace(/^\/+/, '');
}
function decodeJson(entry) {
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(entry.data);
        const value = JSON.parse(text);
        return plainObject(value) ? value : null;
    } catch { return null; }
}
function normalizeName(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ').trim();
}
function displayName(value) {
    return String(value || '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ').trim().split(' ').map(part => part ? part[0].toLocaleUpperCase() + part.slice(1) : '').join(' ');
}
function recordsFromNif(nif) {
    const records = Array.isArray(nif?.document?.records) ? nif.document.records
        : (Array.isArray(nif?.records) ? nif.records : []);
    const accepted = [], skipped = [];
    for (const record of records) {
        if (!plainObject(record) || !RECORD_TYPES.has(String(record.type || '').toLowerCase())
            || (record.id !== undefined && (typeof record.id !== 'string' || !record.id.trim()))) {
            skipped.push(record);
            continue;
        }
        accepted.push(structuredClone(record));
    }
    return { accepted, skipped };
}
function findManifestEntry(entries, path) {
    const wanted = normalizePath(path).toLowerCase();
    return entries.find(entry => normalizePath(entry.name).toLowerCase() === wanted) || null;
}
function assetOwner(asset, path, candidates) {
    const explicit = asset?.characterName ?? asset?.ownerCharacter ?? asset?.character ?? asset?.owner
        ?? asset?.metadata?.characterName ?? asset?.metadata?.ownerCharacter;
    const target = normalizeName(explicit);
    if (target) {
        const exact = candidates.filter(item => item.keys.includes(target));
        if (exact.length === 1) return { name: exact[0].name, key: exact[0].key, reason: 'manifest-owner' };
        if (exact.length > 1) return { name: null, key: null, reason: 'ambiguous-manifest-owner' };
        return { name: displayName(explicit), key: target, reason: 'manifest-owner-unmatched' };
    }
    let stem = normalizePath(path).split('/').pop() || '';
    stem = stem.replace(/\.[^.]+$/, '');
    stem = stem.replace(/^(?:intimacy|portrait|avatar|character)[_-]+/i, '');
    const normalized = normalizeName(stem);
    const exact = candidates.filter(item => item.keys.includes(normalized));
    if (exact.length === 1) return { name: exact[0].name, key: exact[0].key, reason: 'filename-exact' };
    if (exact.length > 1) return { name: null, key: null, reason: 'ambiguous-filename' };
    if (normalized && normalized.length >= 3) return { name: displayName(stem), key: normalized, reason: 'filename-owner' };
    return { name: null, key: null, reason: 'owner-unknown' };
}
function collectIcaAssets(entries, icaManifest, records) {
    const entityCandidates = records.filter(record => record.type === 'entity' && record.name)
        .map(record => ({ name: String(record.name), key: normalizeName(record.name), keys: [normalizeName(record.name),
            ...(Array.isArray(record.aliases) ? record.aliases.map(normalizeName) : [])].filter(Boolean) }));
    const assets = Array.isArray(icaManifest?.assets) ? icaManifest.assets : [];
    const descriptors = assets.length ? assets : entries
        .filter(entry => /\.(png|webp|jpe?g|gif|avif)$/i.test(entry.name)
            && /(^|\/)ica\/assets\/characters\//i.test(normalizePath(entry.name)))
        .map(entry => ({ path: entry.name, assetType: 'character_avatar' }));
    const mapped = [], skipped = [];
    for (const descriptor of descriptors) {
        if (!plainObject(descriptor)) { skipped.push({ reason: 'invalid-asset-descriptor' }); continue; }
        const path = normalizePath(descriptor.path || descriptor.file || descriptor.filename);
        const extension = (path.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
        if (!path || !IMAGE_EXTENSIONS.has(extension)) { skipped.push({ path, reason: 'unsupported-image' }); continue; }
        const entry = findManifestEntry(entries, path);
        if (!entry) { skipped.push({ path, reason: 'asset-file-missing' }); continue; }
        const owner = assetOwner(descriptor, path, entityCandidates);
        if (!owner.name) { skipped.push({ path, reason: owner.reason }); continue; }
        mapped.push({
            path, characterName: owner.name, characterKey: owner.key,
            assetType: descriptor.assetType || descriptor.category || 'character_avatar',
            category: descriptor.category || 'character',
            mimeType: descriptor.mimeType || descriptor.mime || 'application/octet-stream',
            label: descriptor.label || owner.name, sourceUrl: descriptor.sourceUrl || '',
            data: new Uint8Array(entry.data)
        });
    }
    return { mapped, skipped };
}
export function inspectMasterImport(entries, fileName = 'package.zip') {
    if (!Array.isArray(entries) || !entries.length) throw new Error('The selected package contains no readable files.');
    const normalized = entries.map(entry => ({ name: normalizePath(entry.name), data: entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || []) }));
    const jsonEntries = normalized.map(entry => ({ entry, value: decodeJson(entry) })).filter(item => item.value);
    const rootManifestEntry = findManifestEntry(normalized, 'manifest.json');
    const icaManifestEntry = findManifestEntry(normalized, 'ica/manifest.json');
    const rootManifest = rootManifestEntry ? decodeJson(rootManifestEntry) : null;
    const icaManifest = icaManifestEntry ? decodeJson(icaManifestEntry) : null;
    let nifEntry = null, nif = null, backupEntry = null, backup = null;
    for (const item of jsonEntries) {
        if (!nif && (item.value.format === 'nexus-interchange' || item.value.format === 'NIF'
            || item.value.format === 'nexus-nif' || item.value.nifVersion !== undefined)) {
            nifEntry = item.entry; nif = item.value;
        }
        if (!backup && (plainObject(item.value.chatMemory)
            || (plainObject(item.value.settings) && Object.keys(item.value.settings).length > 0)
            || (plainObject(item.value.inlineAvatars) && Object.keys(item.value.inlineAvatars).length > 0))) {
            backupEntry = item.entry; backup = item.value;
        }
    }
    if (!nif && rootManifest?.files) {
        const path = rootManifest.files.nexusMemoryNif || rootManifest.files.nif;
        if (typeof path === 'string') {
            nifEntry = findManifestEntry(normalized, path);
            if (nifEntry) nif = decodeJson(nifEntry);
        }
    }
    const nifResult = nif ? recordsFromNif(nif) : { accepted: [], skipped: [] };
    const characters = nifResult.accepted.filter(record => record.type === 'entity' && record.entityType === 'character');
    const ica = collectIcaAssets(normalized, icaManifest, characters);
    const importerExtension = nif?.document?.extensions?.scenarioImporter || nif?.extensions?.scenarioImporter || {};
    const nifPackage = nif ? {
        packageKey: String(nif.integrity?.checksum || nif.checksum || (nif.source?.url || '') + '|' + (nif.source?.scenarioName || '')),
        source: structuredClone(nif.source || {}), metadata: structuredClone(nif.document?.metadata || nif.metadata || {}),
        generator: structuredClone(nif.generator || {}), checkpoints: structuredClone(Array.isArray(nif.checkpoints) ? nif.checkpoints : []),
        settings: plainObject(nif.settings) ? structuredClone(nif.settings) : {},
        lorebook: plainObject(nif.lorebook) ? structuredClone(nif.lorebook) : {},
        integrity: structuredClone(nif.integrity || {}),
        scenarioImporter: {
            packageVersion: importerExtension.packageVersion || null,
            sourceExportMeta: structuredClone(importerExtension.sourceExportMeta || {}),
            characterCard: structuredClone(importerExtension.characterCard || null),
            sourceEntryCount: importerExtension.sourceEntryCount ?? null
        }
    } : null;
    const backupSettings = backup && plainObject(backup.settings) ? backup.settings : null;
    const backupMemory = backup && plainObject(backup.chatMemory) ? backup.chatMemory : null;
    const settings = backupSettings;
    const detected = [];
    if (nif) detected.push('NIF');
    if (backup) detected.push('V1 backup');
    if (icaManifest || ica.mapped.length) detected.push('ICA portrait pack');
    if (rootManifest) detected.push('Scenario Importer package manifest');
    if (!detected.length) throw new Error('Unrecognized package. Select a Scenario Importer ZIP, NIF JSON, V1 backup JSON, or ICA portrait ZIP.');
    return {
        fileName, detected, rootManifest, icaManifest, nif, nifFileName: nifEntry?.name || null,
        records: nifResult.accepted, skippedRecords: nifResult.skipped, nifPackage,
        backup, backupFileName: backupEntry?.name || null, backupMemory, settings,
        inlineAvatars: backup && plainObject(backup.inlineAvatars) ? backup.inlineAvatars : null,
        portraits: ica.mapped, skippedPortraits: ica.skipped,
        counts: {
            records: nifResult.accepted.length,
            byType: Object.fromEntries([...RECORD_TYPES].map(type => [type, nifResult.accepted.filter(record => record.type === type).length])),
            skippedRecords: nifResult.skipped.length,
            portraits: ica.mapped.length,
            skippedPortraits: ica.skipped.length,
            settingsKeys: settings ? Object.keys(settings).length : 0,
            hasMemoryBackup: Boolean(backupMemory)
        },
        packageKind: nif && backup ? 'combined' : nif ? 'nif' : backup ? 'v1-backup' : 'ica'
    };
}
export function mergeImportedRecords(existing, incoming) {
    const result = Array.isArray(existing) ? structuredClone(existing) : [];
    const ids = new Set(result.map(record => String(record?.id || '')).filter(Boolean));
    let imported = 0, duplicates = 0;
    for (const record of incoming || []) {
        const id = String(record?.id || '');
        if (id && ids.has(id)) { duplicates++; continue; }
        result.push(structuredClone(record));
        if (id) ids.add(id);
        imported++;
    }
    return { records: result, imported, duplicates };
}
