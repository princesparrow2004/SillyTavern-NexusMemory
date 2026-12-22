import { eventSource, event_types, chat, chat_metadata, saveSettingsDebounced, setExtensionPrompt, extension_prompt_types } from '../../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, createNewWorldInfo, world_names, world_info, selected_world_info } from '../../../world-info.js';
/* Inlined from v4/scoped-storage.js — retained as part of the single-file runtime. */
const DB_NAME = 'nexus-memory-v4';
const DB_VERSION = 1;
const STORY_STORE = 'stories';
const SCHEMA_VERSION = 1;

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
    });
}

function openScopedDatabase(indexedDBImpl = globalThis.indexedDB) {
    if (!indexedDBImpl?.open) {
        return Promise.reject(new Error('IndexedDB is unavailable in this browser context.'));
    }
    return new Promise((resolve, reject) => {
        const request = indexedDBImpl.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORY_STORE)) {
                const store = db.createObjectStore(STORY_STORE, { keyPath: 'scopeKey' });
                store.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => db.close();
            resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('Unable to open Nexus Memory storage.'));
        request.onblocked = () => reject(new Error('Nexus Memory storage upgrade is blocked by another open tab. Close other SillyTavern tabs and retry.'));
    });
}

async function loadStoryData(scopeKey, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    const db = await openScopedDatabase(indexedDBImpl);
    try {
        const tx = db.transaction(STORY_STORE, 'readonly');
        const result = await requestResult(tx.objectStore(STORY_STORE).get(scopeKey));
        return result || null;
    } finally {
        db.close();
    }
}

async function saveStoryData(scopeKey, patch, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Story storage patch must be an object.');
    const db = await openScopedDatabase(indexedDBImpl);
    try {
        const tx = db.transaction(STORY_STORE, 'readwrite');
        const store = tx.objectStore(STORY_STORE);
        let next = null;
        const getRequest = store.get(scopeKey);
        getRequest.onsuccess = () => {
            next = {
                ...(getRequest.result || {}),
                ...patch,
                scopeKey,
                schemaVersion: SCHEMA_VERSION,
                updatedAt: Date.now(),
            };
            store.put(next);
        };
        await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve(next);
            tx.onerror = () => reject(tx.error || new Error('Nexus Memory story transaction failed.'));
            tx.onabort = () => reject(tx.error || new Error('Nexus Memory story transaction was aborted.'));
            getRequest.onerror = () => reject(getRequest.error || new Error('Unable to read the current story record.'));
        });
        return next;
    } finally {
        db.close();
    }
}

async function migrateLegacyStory(scopeKey, legacyData, indexedDBImpl = globalThis.indexedDB) {
    if (!scopeKey) throw new Error('A stable chat/story scope key is required.');
    const hasLegacy = Boolean(legacyData && (legacyData.memory || legacyData.wkw));
    if (!hasLegacy) {
        const existing = await loadStoryData(scopeKey, indexedDBImpl);
        return { migrated: false, reason: existing ? 'already-present' : 'no-legacy-data', record: existing };
    }

    // One read-write transaction prevents two tabs from overwriting each other's
    // first migration and fills only missing V1 sections in an existing V4 row.
    const db = await openScopedDatabase(indexedDBImpl);
    let changed = false;
    let record = null;
    try {
        const tx = db.transaction(STORY_STORE, 'readwrite');
        const store = tx.objectStore(STORY_STORE);
        const getRequest = store.get(scopeKey);
        getRequest.onsuccess = () => {
            const current = getRequest.result || {};
            record = { ...current, scopeKey, schemaVersion: SCHEMA_VERSION };
            if (!record.memory && legacyData.memory) {
                record.memory = legacyData.memory;
                changed = true;
            }
            if (!record.wkw && legacyData.wkw) {
                record.wkw = legacyData.wkw;
                changed = true;
            }
            if (current.migration?.source === 'v1-chat-metadata-or-backup' && current.migration.verified !== true) {
                changed = true;
            }
            if (changed) {
                record.migration = {
                    ...(current.migration || {}),
                    source: 'v1-chat-metadata-or-backup',
                    completedAt: Date.now(),
                    verified: false,
                };
                record.updatedAt = Date.now();
                store.put(record);
            }
        };
        await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error || new Error('Legacy memory migration transaction failed.'));
            tx.onabort = () => reject(tx.error || new Error('Legacy memory migration transaction was aborted.'));
            getRequest.onerror = () => reject(getRequest.error || new Error('Unable to inspect the existing story record.'));
        });
    } finally {
        db.close();
    }

    if (!changed) return { migrated: false, reason: 'already-present', record };
    const verified = await loadStoryData(scopeKey, indexedDBImpl);
    if (!verified || verified.scopeKey !== scopeKey
        || (legacyData.memory && !verified.memory)
        || (legacyData.wkw && !verified.wkw)) {
        throw new Error('Legacy memory migration could not be verified. The original chat_metadata data was left untouched.');
    }
    await saveStoryData(scopeKey, {
        migration: {
            ...(verified.migration || {}),
            source: 'v1-chat-metadata-or-backup',
            completedAt: verified.migration?.completedAt || Date.now(),
            verified: true,
        },
    }, indexedDBImpl);
    const finalRecord = await loadStoryData(scopeKey, indexedDBImpl);
    if (!finalRecord?.migration?.verified) {
        throw new Error('Legacy memory migration marker could not be verified. The original chat_metadata data was left untouched.');
    }
    return { migrated: true, reason: 'verified', record: finalRecord };
}

function buildStoryScopeKey(context = {}, metadata = {}) {
    const chatId = context.chatId ?? context.chat_id ?? metadata.chat_id ?? metadata.chatId;
    if (chatId === undefined || chatId === null || String(chatId).trim() === '') return null;
    const groupId = context.groupId ?? context.group_id ?? '';
    const kind = groupId ? 'group' : 'chat';
    return `nm-v4:${kind}:${encodeURIComponent(String(groupId || ''))}:${encodeURIComponent(String(chatId))}`;
}


/* Inlined from v4/master-import.js — retained as part of the single-file runtime. */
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
function normalizeImportedName(value) {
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
    const cleanExplicit = stripIcaOwnerPrefix(explicit);
    const target = normalizeImportedName(cleanExplicit);
    if (target) {
        const exact = candidates.filter(item => item.keys.includes(target));
        if (exact.length === 1) return { name: exact[0].name, key: exact[0].key, reason: 'manifest-owner' };
        if (exact.length > 1) return { name: null, key: null, reason: 'ambiguous-manifest-owner' };
        return { name: displayName(cleanExplicit), key: target, reason: 'manifest-owner-unmatched' };
    }
    let stem = normalizePath(path).split('/').pop() || '';
    stem = stem.replace(/\.[^.]+$/, '');
    stem = stripIcaOwnerPrefix(stem);
    const normalized = normalizeImportedName(stem);
    const exact = candidates.filter(item => item.keys.includes(normalized));
    if (exact.length === 1) return { name: exact[0].name, key: exact[0].key, reason: 'filename-exact' };
    if (exact.length > 1) return { name: null, key: null, reason: 'ambiguous-filename' };
    if (normalized && normalized.length >= 3) return { name: displayName(stem), key: normalized, reason: 'filename-owner' };
    return { name: null, key: null, reason: 'owner-unknown' };
}
function collectIcaAssets(entries, icaManifest, records) {
    const entityCandidates = records.filter(record => record.type === 'entity' && record.name)
        .map(record => ({ name: String(record.name), key: normalizeImportedName(record.name), keys: [normalizeImportedName(record.name),
            ...(Array.isArray(record.aliases) ? record.aliases.map(normalizeImportedName) : [])].filter(Boolean) }));
    const assets = Array.isArray(icaManifest?.assets) ? icaManifest.assets : [];
    const descriptors = assets.length ? assets : entries
        .filter(entry => /\.(png|webp|jpe?g|gif|avif)$/i.test(entry.name)
            && /(^|\/)ica\/assets\/characters\//i.test(normalizePath(entry.name)))
        .map(entry => {
            const base = normalizePath(entry.name).split('/').pop() || '';
            const secondary = /^(?:intimacy|intimate|alt|secondary)[_-]/i.test(base);
            return { path: entry.name, assetType: secondary ? 'intimacy_portrait' : 'character_avatar' };
        });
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
        const filename = path.split('/').pop() || '';
        const secondary = /^(?:intimacy|intimate|alt|secondary)[_-]/i.test(filename)
            || /intimacy|intimate|alt|secondary/i.test(String(descriptor.assetType || descriptor.category || ''));
        mapped.push({
            path, characterName: owner.name, characterKey: owner.key,
            assetType: secondary ? 'intimacy_portrait' : (descriptor.assetType || descriptor.category || 'character_avatar'),
            category: descriptor.category || 'character',
            mimeType: descriptor.mimeType || descriptor.mime || 'application/octet-stream',
            label: descriptor.label || owner.name, sourceUrl: descriptor.sourceUrl || '',
            data: new Uint8Array(entry.data)
        });
    }
    return { mapped, skipped };
}
function inspectMasterImport(entries, fileName = 'package.zip') {
    if (!Array.isArray(entries) || !entries.length) throw new Error('The selected package contains no readable files.');
    const normalized = entries.map(entry => ({ name: normalizePath(entry.name), data: entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data || []) }));
    const jsonEntries = normalized.map(entry => ({ entry, value: decodeJson(entry) })).filter(item => item.value);
    const rootManifestEntry = findManifestEntry(normalized, 'manifest.json');
    const icaManifestEntry = findManifestEntry(normalized, 'ica/manifest.json');
    const rootManifest = rootManifestEntry ? decodeJson(rootManifestEntry) : null;
    const icaManifest = icaManifestEntry ? decodeJson(icaManifestEntry) : null;
    let nifEntry = null, nif = null, backupEntry = null, backup = null, exporterEntry = null, exporterData = null, exporterRecords = [], exporterPortraits = [];
    for (const item of jsonEntries) {
        if (!nif && (item.value.format === 'nexus-interchange' || item.value.format === 'NIF'
            || item.value.format === 'nexus-nif' || item.value.nifVersion !== undefined)) {
            nifEntry = item.entry; nif = item.value;
        }
        if (!exporterEntry && isScenarioExporterJson(item.value)) {
            exporterEntry = item.entry;
            exporterData = item.value;
            exporterRecords = scenarioExporterRecordsFromData(item.value);
            exporterPortraits = scenarioExporterPortraitsFromData(item.value);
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
    const importedRecords = [...nifResult.accepted, ...exporterRecords];
    const characters = importedRecords.filter(record => record.type === 'entity' && (/^(character|characters|npc|npcs|person|people|creature|creatures)$/.test(String(record.entityType || record.attributes?.sourceCategory || '').toLowerCase()) || ['player', 'character'].includes(String(record.attributes?.role || '').toLowerCase())));
    const ica = collectIcaAssets(normalized, icaManifest, characters);
    const allPortraits = [...ica.mapped, ...exporterPortraits];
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
    if (exporterEntry) detected.push('Scenario Exporter v6.1 JSON');
    if (backup) detected.push('V1 backup');
    if (icaManifest || ica.mapped.length) detected.push('ICA portrait pack');
    if (rootManifest) detected.push('Scenario Importer package manifest');
    if (!detected.length) throw new Error('Unrecognized package. Select a Scenario Importer ZIP, NIF JSON, V1 backup JSON, or ICA portrait ZIP.');
    return {
        fileName, detected, rootManifest, icaManifest, nif, nifFileName: nifEntry?.name || null,
        exporterFileName: exporterEntry?.name || null, records: importedRecords, skippedRecords: nifResult.skipped, nifPackage,
        backup, backupFileName: backupEntry?.name || null, backupMemory, settings,
        inlineAvatars: backup && plainObject(backup.inlineAvatars) ? backup.inlineAvatars : null,
        portraits: allPortraits, skippedPortraits: ica.skipped,
        counts: {
            records: importedRecords.length,
            byType: Object.fromEntries([...RECORD_TYPES].map(type => [type, importedRecords.filter(record => record.type === type).length])),
            skippedRecords: nifResult.skipped.length,
            portraits: allPortraits.length,
            skippedPortraits: ica.skipped.length,
            settingsKeys: settings ? Object.keys(settings).length : 0,
            hasMemoryBackup: Boolean(backupMemory)
        },
        packageKind: nif && backup ? 'combined' : nif ? 'nif' : exporterEntry ? 'scenario-exporter' : backup ? 'v1-backup' : 'ica'
    };
}
function mergeImportedRecords(existing, incoming) {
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


function scenarioExporterItemText(item) {
    return String(item?.description || item?.content || item?.secret || item?.entry || item?.text
        || item?.value || item?.details || item?.backstory || item?.summary || '').trim();
}
function scenarioExporterItemTitle(item) {
    return String(item?.name || item?.title || item?.displayName || item?.entryName
        || (typeof item?.key === 'string' ? item.key : '') || '').trim();
}
function stableImportHash(value) {
    let hash = 2166136261;
    const input = String(value || '');
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}
function isScenarioExporterJson(data) {
    return plainObject(data) && plainObject(data.exportMeta)
        && (data.exportMeta.version !== undefined)
        && (data.fullLoreAndCharacters !== undefined || data.openedModalLore !== undefined || data.apiPackets !== undefined);
}
function scenarioExporterRecordsFromData(data) {
    if (!isScenarioExporterJson(data)) return [];
    const collected = [], seenObjects = new WeakSet(), seenContent = new Set();
    const push = (item, source) => {
        if (!plainObject(item)) return;
        const name = scenarioExporterItemTitle(item);
        const statement = scenarioExporterItemText(item);
        if (!name && !statement) return;
        const key = (name.toLowerCase() + '::' + statement.slice(0, 220).toLowerCase());
        if (seenContent.has(key)) return;
        seenContent.add(key);
        collected.push({ item, name: name || statement.slice(0, 72) || 'Exporter Entry', statement, source });
    };
    const full = data.fullLoreAndCharacters;
    if (Array.isArray(full)) full.forEach(item => push(item, 'fullLoreAndCharacters'));
    else if (plainObject(full)) Object.values(full).forEach(item => push(item, 'fullLoreAndCharacters'));
    if (Array.isArray(data.openedModalLore)) data.openedModalLore.forEach(item => push(item, 'openedModalLore'));
    const visit = (value, parentKey = '', depth = 0) => {
        if (!value || typeof value !== 'object' || depth > 8 || seenObjects.has(value)) return;
        seenObjects.add(value);
        if (Array.isArray(value)) {
            for (const child of value) visit(child, parentKey, depth + 1);
            return;
        }
        const name = scenarioExporterItemTitle(value);
        const statement = scenarioExporterItemText(value);
        const hasLoreMarkers = Boolean(value.category || value.triggers || value.keys
            || value.importance !== undefined || value.isAlwaysActive !== undefined
            || /lore|character|entries|story|world|npc|cast/i.test(parentKey));
        if (hasLoreMarkers && (name || statement)) push(value, 'apiPackets');
        for (const [key, child] of Object.entries(value)) {
            if (child && typeof child === 'object') visit(child, key, depth + 1);
        }
    };
    if (Array.isArray(data.apiPackets)) {
        for (const packet of data.apiPackets) visit(packet?.data ?? packet, '', 0);
    }
    // Keep direct Scenario Exporter JSON imports aligned with the NIF builder's
    // category vocabulary. Secret-like categories always retain explicit protection.
    const root = plainObject(data.scenarioRoot) ? data.scenarioRoot : {};
    const rootFields = [
        ['Tagline', root.tagline, 'Lore'], ['Description', root.description, 'Lore'],
        ['Scenario', root.scenario, 'World'], ['Personality', root.personality, 'Canon'],
        ['Character Definition', root.definition, 'Canon'], ['System Prompt', root.systemPrompt, 'Canon'],
        ['Rules', root.rules, 'Rules'], ['Plot Components', root.plotComponents, 'Plot'],
        ['Example Dialogue', root.example_dialogs, 'Example'],
        ['Opening / Greeting', root.customGreeting || root.greeting || root.first_message, 'Opening'],
    ];
    const rootText = value => {
        if (typeof value === 'string') return value.trim();
        if (Array.isArray(value)) return value.map(rootText).filter(Boolean).join('\\n\\n');
        if (plainObject(value)) return ['title','name','content','text','description','summary','body','prompt','scenario']
            .map(key => value[key]).filter(v => typeof v === 'string' && v.trim()).join('\\n\\n');
        return '';
    };
    for (const [name, value, category] of rootFields) {
        const statement = rootText(value);
        if (!statement) continue;
        const key = name.toLowerCase() + '::' + statement.slice(0, 220).toLowerCase();
        if (seenContent.has(key)) continue;
        seenContent.add(key);
        collected.push({ item: { name, category, source_key: 'scenario-root-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-') }, name, statement, source: 'scenarioRoot' });
    }
    return collected.map(({ item, name, statement, source }) => {
        const category = String(item.category || item.type || '').trim();
        const categoryKey = category.toLowerCase();
        const isSecret = /secret|hidden|clue|mystery|classified|spoiler/.test(categoryKey);
        const type = isSecret ? 'fact'
            : /^(character|characters|npc|npcs|person|people|individual|cast|protagonist|antagonist|creature|creatures|species|location|locations|place|places|region|city|town|country|building|landmark|district|faction|factions|guild|organization|organizations|organisation|organisations|clan|house|order)$/.test(categoryKey) ? 'entity'
                : /rule|law|policy|protocol|doctrine|regulation|restriction|mechanic|guideline|system/.test(categoryKey) ? 'rule'
                    : /event|history|incident|chronology/.test(categoryKey) ? 'event'
                        : /state|status/.test(categoryKey) ? 'state' : 'fact';
        const id = String(item.id || item.source_key || item.sourceKey
            || ('scenario-exporter-v6.1-' + stableImportHash(source + '|' + name + '|' + statement)));
        const record = {
            id, type, name, statement, category: category || 'Lore',
            source_key: item.source_key ?? item.sourceKey ?? item.id ?? id,
            aliases: Array.isArray(item.aliases) ? structuredClone(item.aliases) : [],
            keywords: Array.isArray(item.keys) ? structuredClone(item.keys)
                : Array.isArray(item.triggers) ? structuredClone(item.triggers)
                    : Array.isArray(item.keywords) ? structuredClone(item.keywords) : [],
            scope: item.scope ?? null,
            evidence: item.evidence ?? null,
            provenance: item.provenance ?? { source: 'Scenario Exporter', collection: source, version: String(data.exportMeta.version) },
            metadata: { source: 'Scenario Exporter', collection: source, exportVersion: String(data.exportMeta.version) },
            attributes: plainObject(item.attributes) ? structuredClone(item.attributes) : {},
            importance: item.importance,
            pinned: item.isAlwaysActive === true || item.pinned === true,
        };
        if (type === 'entity') record.entityType = categoryKey || 'entity';
        if (isSecret) record.protection = { level: 'secret' };
        if (Array.isArray(item.knownBy)) record.knownBy = structuredClone(item.knownBy);
        if (Array.isArray(item.unknownTo)) record.unknownTo = structuredClone(item.unknownTo);
        if (Array.isArray(item.actors)) record.actors = structuredClone(item.actors);
        return record;
    });
}

function scenarioExporterPortraitsFromData(data) {
    if (!isScenarioExporterJson(data)) return [];
    const raw = data.resolvedImages;
    const items = Array.isArray(raw) ? raw : plainObject(raw) ? Object.values(raw) : [];
    const portraits = [], seen = new Set();
    for (const item of items) {
        if (!plainObject(item)) continue;
        const label = String(item.label || item.name || item.title || '').trim();
        const match = label.match(/^\s*\[(character|intimacy)\]\s*(.+)$/i);
        if (!match) continue;
        const characterName = match[2].trim();
        const url = String(item.url || item.src || item.image || '').trim();
        if (!characterName || !/^https?:\/\//i.test(url)) continue;
        const slotType = match[1].toLowerCase() === 'intimacy' ? 'intimacy_portrait' : 'character_avatar';
        const key = normalizeImportedName(characterName) + '|' + slotType + '|' + url;
        if (seen.has(key)) continue;
        seen.add(key);
        const ext = (url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
        portraits.push({
            id: 'scenario-exporter-image-' + stableImportHash(key),
            path: url,
            url,
            characterName,
            characterKey: normalizeImportedName(characterName),
            assetType: slotType,
            category: match[1].toLowerCase(),
            mimeType: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? 'image/' + ext : 'image/*',
            sourceUrl: url,
            label,
        });
    }
    return portraits;
}

function normalizeImportedText(record) {
    return String(record?.statement || record?.content || record?.description || record?.fact
        || record?.text || record?.summary || record?.value || '').trim();
}
function isRawImportedId(value) {
    const text = String(value || '').trim();
    return !text || /^(?:fact|entity|event|rule|state|secret|nif)[_-][a-z0-9_-]+$/i.test(text)
        || /^(?:fact|entity|event|rule|state|secret)[_-]?[a-z0-9]{5,}$/i.test(text);
}
function inferImportedSecretKnownBy(record, secretText = '') {
    const names = [];
    const add = value => {
        const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]|\s+and\s+/i) : [];
        for (const item of values) {
            const clean = String(item || '').replace(/^\s*(?:and|or)\s+/i, '').trim().replace(/[.;]+$/, '');
            if (clean && clean.length <= 100 && !/^(?:none|unknown|nobody|everyone|the reader|the narrator)$/i.test(clean)) names.push(clean);
        }
    };
    // Ownership/subject fields identify whose secret this is; they do not establish
    // that the subject knows it. Only explicit knowledge lists or textual evidence count.
    add(record?.knownBy);
    const text = String(secretText || '');
    const patterns = [
        /\bknown\s+by\s*[:—-]?\s*([^\n.;]+)/gi,
        /\bknown\s+to\s*[:—-]?\s*([^\n.;]+)/gi,
        /\b(?:revealed|disclosed|confided)\s+to\s+([^\n.;]+)/gi,
        /\b(?:told|informed)\s+([^\n.;]+?)\s+(?:about|that|of)\b/gi,
        /\b(?:witnessed|overheard)\s+by\s+([^\n.;]+)/gi,
    ];
    for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(text))) add(match[1].replace(/\s+(?:who|but|although)\b.*$/i, ''));
    }
    const seen = new Set();
    return names.filter(name => {
        const key = normalizeImportedName(name);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
function normalizeImportedSecretTitle(record, content = normalizeImportedText(record)) {
    const candidates = [
        record?.title, record?.name, record?.displayName, record?.label, record?.attributes?.name,
        ...(Array.isArray(record?.keys) ? record.keys : []),
        record?.summary,
    ];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const value = candidate.trim();
        if (value && !isRawImportedId(value) && !/^(?:secret|hidden truth|unknown)$/i.test(value)) return value.slice(0, 120);
    }
    const firstSentence = String(content || '').split(/(?<=[.!?])\s+/u)[0]?.trim() || '';
    if (firstSentence && !isRawImportedId(firstSentence)) return firstSentence.slice(0, 120);
    return 'Undisclosed Secret';
}
function splitStructuredSections(content) {
    const text = String(content || '').replace(/\r\n?/g, '\n');
    const matches = [...text.matchAll(/『\s*([^』]+?)\s*』/gu)];
    if (!matches.length) return { main: text.trim(), sections: new Map() };
    const sections = new Map();
    let main = text.slice(0, matches[0].index).trim();
    for (let i = 0; i < matches.length; i++) {
        const name = matches[i][1].trim().toUpperCase();
        const from = matches[i].index + matches[i][0].length;
        const to = i + 1 < matches.length ? matches[i + 1].index : text.length;
        const value = text.slice(from, to).trim();
        if (value) sections.set(name, (sections.get(name) ? sections.get(name) + '\n\n' : '') + value);
    }
    return { main, sections };
}
function sectionValue(sections, names) {
    for (const name of names) {
        const value = sections.get(name);
        if (value) return value.trim();
    }
    return '';
}
function recordPrimaryText(record, content = normalizeImportedText(record)) {
    const { main, sections } = splitStructuredSections(content);
    const opening = String(record?.summary || '').trim()
        || String(main || '').split(/\n\s*\n/u)[0]?.slice(0, 900) || '';
    return [record?.name, record?.title, record?.label, opening,
        [...sections.keys()].join(' ')].filter(Boolean).join(' ').toLowerCase();
}
function recordSourceCategory(record) {
    const projected = Boolean(record?.importedRecordKey || record?.sourceRecordId);
    return String(record?.entityType || record?.attributes?.sourceCategory
        || (!projected ? record?.category : '') || '').trim().toLowerCase();
}
function isScenarioGreetingTemplate(record, content = normalizeImportedText(record)) {
    const title = String(record?.name || record?.title || record?.label || '').toLowerCase();
    const opening = String(content || '').slice(0, 1800).toLowerCase();
    return /choose your start|choose a starting point|select your start|pick your start|start menu|scenario greeting|greeting (?:template|prompt)|interactive (?:start|opening) menu|select one of the following|choose one of the following starts/.test(title + ' ' + opening);
}
function isNonLoreCardMetadata(record, content = normalizeImportedText(record)) {
    if (isScenarioGreetingTemplate(record, content)) return true;
    const title = String(record?.name || record?.title || record?.label || '').trim().toLowerCase();
    const opening = String(content || '').slice(0, 2200);
    const titleSignals = /(?:^|[\s:_-])(?:readme|card description|front page|character sheet template|usage guide|card instructions)(?:$|[\s:_-])/.test(title);
    const oocSignals = /\b(?:OOC|out of character)\b|recommended model|model recommendation|model settings|prompt(?:ing)? tips|usage tips|how to use (?:this )?(?:card|character)|instructions for (?:the )?(?:model|user)|roleplay instructions|author instructions/i.test(opening);
    const templateLines = [...opening.matchAll(/^\s*(?:Name|Age|Appearance|Personality|Biography|History|Skills|Background|Scenario|Goals|Personality Traits)\s*:\s*(.*?)\s*$/gim)];
    const placeholderValues = templateLines.filter(match => !match[1]
        || /^(?:\[.*\]|\{.*\}|<.*>|tbd|todo|n\/a|insert\b|fill in\b|your .*)$/i.test(match[1].trim()));
    const blankTemplate = templateLines.length >= 3
        && placeholderValues.length >= Math.max(2, Math.ceil(templateLines.length * 0.6))
        && (/\b(?:template|blank sheet|character sheet|fill in|placeholder)\b/i.test(title + ' ' + opening)
            || titleSignals);
    if (blankTemplate) return true;
    if (oocSignals && (titleSignals || /recommended model|model recommendation|model settings|usage tips|prompt(?:ing)? tips|how to use|instructions for the model|roleplay instructions|author instructions/i.test(opening))) return true;
    if (titleSignals && /(?:recommended model|model recommendation|OOC|out of character|prompt tips|usage tips|blank character sheet)/i.test(opening)) return true;
    return false;
}
function isCharacterProfile(record, content = normalizeImportedText(record)) {
    const sourceCategory = recordSourceCategory(record);
    const headings = String(content || '').toUpperCase();
    const profileFields = [...String(content || '').matchAll(/(?:^|\n)\s*(?:Name|Age|Appearance|Personality|Biography|History|Skills|Affinity|Focus|Hall)\s*:\s*(.+?)\s*$/gim)];
    const explicitProfile = /『\s*(PROFILE|APPEARANCE)\s*』/u.test(headings) || profileFields.length >= 2;
    const relationshipSlice = /relationship/.test(String(record?.category || '').toLowerCase())
        || /—\s*relationships$/i.test(String(record?.name || record?.title || ''));
    if (relationshipSlice && !explicitProfile) return false;
    const intimateSlice = /intimate/.test(String(record?.category || '').toLowerCase())
        || /—\s*intimate profile$/i.test(String(record?.name || record?.title || ''));
    if (intimateSlice && !explicitProfile) return false;
    if (record?.semanticCategory === 'Intimate Profile') return false;
    return /^(?:character|characters|npc|npcs|person|people|individual|protagonist|antagonist)$/.test(sourceCategory)
        || explicitProfile;
}
const WIKI_CATEGORY_SET = new Set([
    'Entity', 'Location', 'Event', 'Faction', 'Rule', 'Schedule & Routine',
    'Culture & Customs', 'Relationship', 'Item & Artifact', 'History',
    'Worldbuilding', 'Magic & Tech', 'Intimate Profile',
]);
function canonicalWikiCategory(value) {
    const raw = String(value || '').trim().toLocaleLowerCase();
    return [...WIKI_CATEGORY_SET].find(category => category.toLocaleLowerCase() === raw) || '';
}
function categoryFromStructuredMetadata(record) {
    const type = String(record?.type || record?.recordType || '').trim().toLowerCase();
    if (type === 'event') return 'Event';
    if (type === 'rule') return 'Rule';
    const source = recordSourceCategory(record);
    const exact = {
        character: 'Entity', characters: 'Entity', npc: 'Entity', npcs: 'Entity',
        person: 'Entity', people: 'Entity', individual: 'Entity', protagonist: 'Entity', antagonist: 'Entity',
        creature: 'Entity', creatures: 'Entity', species: 'Entity', cast: 'Entity',
        location: 'Location', place: 'Location', region: 'Location', city: 'Location', town: 'Location',
        country: 'Location', building: 'Location', landmark: 'Location', district: 'Location',
        continent: 'Location', geography: 'Location', 'physical place': 'Location',
        faction: 'Faction', guild: 'Faction', organization: 'Faction', organisation: 'Faction',
        clan: 'Faction', house: 'Faction', religion: 'Faction', faith: 'Faction', order: 'Faction',
        alliance: 'Faction', coalition: 'Faction', syndicate: 'Faction',
        rule: 'Rule', rules: 'Rule', law: 'Rule', laws: 'Rule', policy: 'Rule', policies: 'Rule',
        protocol: 'Rule', doctrine: 'Rule', regulation: 'Rule', restriction: 'Rule',
        item: 'Item & Artifact', artifact: 'Item & Artifact', artefact: 'Item & Artifact',
        weapon: 'Item & Artifact', relic: 'Item & Artifact', equipment: 'Item & Artifact',
        object: 'Item & Artifact', tool: 'Item & Artifact',
        history: 'History', historical: 'History', chronology: 'History',
        'past events': 'History', 'historical lore': 'History',
        magic: 'Magic & Tech', technology: 'Magic & Tech', tech: 'Magic & Tech',
        spell: 'Magic & Tech', spells: 'Magic & Tech', alchemy: 'Magic & Tech',
        biology: 'Magic & Tech', physiology: 'Magic & Tech', anatomy: 'Magic & Tech',
        treatment: 'Magic & Tech', 'power system': 'Magic & Tech',
        relationship: 'Relationship', relationships: 'Relationship', kinship: 'Relationship',
        family: 'Relationship', marriage: 'Relationship', friendship: 'Relationship',
        rivalry: 'Relationship', romance: 'Relationship',
        schedule: 'Schedule & Routine', routine: 'Schedule & Routine',
        timetable: 'Schedule & Routine', 'schedule & routine': 'Schedule & Routine',
        culture: 'Culture & Customs', customs: 'Culture & Customs',
        'culture & customs': 'Culture & Customs',
        'intimate profile': 'Intimate Profile', intimate_profile: 'Intimate Profile',
        intimate: 'Intimate Profile', 'private profile': 'Intimate Profile',
        private_profile: 'Intimate Profile',
    };
    return exact[source] || '';
}
function classifyImportedWikiCategory(record) {
    const content = normalizeImportedText(record);
    if (isNonLoreCardMetadata(record, content)) return null;

    // A semantic decision produced by the full-entry classifier is authoritative.
    const semantic = canonicalWikiCategory(record?.semanticCategory);
    if (semantic) return semantic;

    // Source schema types and explicit category metadata are structured provenance,
    // not words mined from the title, body, aliases or keyword list.
    const sourceCategory = categoryFromStructuredMetadata(record);
    if (sourceCategory) return sourceCategory;

    const explicit = canonicalWikiCategory(record?.category);
    if (explicit) return explicit;

    // Character profile layout is structural evidence. The contents of its fields
    // (including a field named History) do not change the profile's category.
    if (isCharacterProfile(record, content)) return 'Entity';

    const { sections } = splitStructuredSections(content);
    if (sections.has('RELATIONSHIPS') || sections.has('CONNECTIONS')) return 'Relationship';

    // No reliable semantic decision is available. Never guess from isolated words.
    return 'Worldbuilding';
}
function conciseImportedTitle(value, maxLength = 64) {
    let title = String(value || '').replace(/^\s*(?:fact|lore|entry|information|details?)\s*[:—-]\s*/i, '').replace(/\s+/g, ' ').trim();
    title = title.replace(/[.!?]+$/u, '').trim();
    if (title.length <= maxLength) return title;
    const clipped = title.slice(0, maxLength + 1);
    const boundary = clipped.lastIndexOf(' ');
    return (boundary >= Math.floor(maxLength * 0.55) ? clipped.slice(0, boundary) : clipped.slice(0, maxLength)).replace(/[,:;—-]+$/u, '').trim();
}
function normalizeImportedTitle(record, content) {
    const semanticTitle = typeof record?.semanticTitle === 'string' ? record.semanticTitle.trim() : '';
    if (semanticTitle && !isRawImportedId(semanticTitle)) return conciseImportedTitle(semanticTitle, 56) || 'Imported Knowledge';

    const text = String(content || '').trim();
    const candidates = [record?.name, record?.title, record?.label, record?.displayName, record?.attributes?.name];
    if (importedRecordTier(record) === 'secrets') return normalizeImportedSecretTitle(record, content);
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const value = candidate.trim();
        if (!value || isRawImportedId(value) || /^(?:fact|lore|entry|imported record|unknown|untitled)$/i.test(value)) continue;
        const normalizedCandidate = value.toLocaleLowerCase().replace(/\s+/g, ' ');
        const normalizedBody = text.toLocaleLowerCase().replace(/\s+/g, ' ');
        const duplicatesBody = normalizedBody && (normalizedCandidate === normalizedBody
            || (normalizedCandidate.length > 100 && normalizedBody.startsWith(normalizedCandidate.slice(0, 100))));
        if (!duplicatesBody && value.length <= 72) return conciseImportedTitle(value, 56);
    }

    // Do not turn a long opening sentence into a pseudo-title. A short lead before
    // a colon is useful; otherwise use a neutral label until semantic naming runs.
    const firstLine = text.split(/\n/u)[0]?.trim() || '';
    const colonLead = firstLine.split(/:\s+/u)[0]?.trim() || '';
    if (colonLead.length >= 8 && colonLead.length <= 56) return conciseImportedTitle(colonLead, 56);
    return 'Imported Knowledge';
}
function normalizeImportedKey(record) {
    const raw = record?.id !== undefined && record?.id !== null && String(record.id).trim()
        ? String(record.id) : JSON.stringify(record);
    return 'nif:' + stableImportHash(raw);
}
function importedRecordTier(record) {
    const type = String(record?.type || '').toLowerCase();
    const protection = String(record?.protection?.level || record?.protectionLevel || '').toLowerCase();
    const explicitCanon = protection === 'canon' || record?.pinned === true
        || record?.isPinned === true || record?.metadata?.pinned === true;
    if (protection === 'secret') return 'secrets';
    if (type === 'state') return 'states';
    if (type === 'event') return 'wiki';
    if (type === 'entity' || type === 'fact' || type === 'rule') return explicitCanon ? 'pinned' : 'wiki';
    return null;
}
function projectImportedRecords(memory, records) {
    const next = plainObject(memory) ? structuredClone(memory) : {};
    if (!plainObject(next.tiers)) next.tiers = {};
    for (const tier of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
        if (!Array.isArray(next.tiers[tier])) next.tiers[tier] = [];
    }
    const entityNames = new Map();
    for (const record of records || []) {
        if (String(record?.type || '').toLowerCase() === 'entity' && record?.id && record?.name) entityNames.set(String(record.id), String(record.name));
    }
    const recordsByKey = new Map((records || []).filter(plainObject).map(record => [normalizeImportedKey(record), record]));
    const sourceFor = entry => entry?.importedRecordKey ? recordsByKey.get(String(entry.importedRecordKey)) : null;
    let removedNonLore = 0;
    next.tiers.wiki = next.tiers.wiki.filter(entry => {
        if (!plainObject(entry) || entry.manualEdited) return true;
        const source = sourceFor(entry);
        const content = normalizeImportedText(source || entry) || String(entry.content || '');
        if (!isNonLoreCardMetadata(source || entry, content)) return true;
        removedNonLore++;
        return false;
    });
    const makeDerived = (entry, suffix, fields) => ({
        ...structuredClone(entry), ...fields,
        id: String(entry.id || 'nif_entry') + '_' + suffix,
        importedRecordKey: String(entry.importedRecordKey || entry.sourceRecordId || entry.id || 'legacy') + ':' + suffix,
        sourceRecordKeys: [...new Set([...(entry.sourceRecordKeys || []), ...(entry.importedRecordKey ? [entry.importedRecordKey] : [])])],
        manualEdited: false,
    });
    let movedEvents = 0, healedSecrets = 0, healedWikiTitles = 0, reclassifiedWiki = 0;
    let splitRelationships = 0, splitSecrets = 0, splitSemanticEntries = 0, consolidatedStates = 0, removedStateBio = 0, dedupedSecrets = 0, dedupedEntityBiographies = 0;
    const secretsBeforeProjection = next.tiers.secrets.length;
    // Split legacy character cards into independently-owned sections. The base Wiki
    // entry keeps biography only; derived entries receive stable section-specific keys.
    const relationshipKeys = new Set(next.tiers.wiki.filter(e => String(e?.category || '') === 'Relationship')
        .map(e => String(e.importedRecordKey || '')));
    const intimateKeys = new Set(next.tiers.wiki.filter(e => String(e?.category || '') === 'Intimate Profile')
        .map(e => String(e.importedRecordKey || '')));
    const secretKeys = new Set(next.tiers.secrets.map(e => String(e?.importedRecordKey || '')));
    for (const entry of [...next.tiers.wiki]) {
        if (!plainObject(entry)) continue;
        const source = sourceFor(entry);
        const original = normalizeImportedText(source || entry) || String(entry.content || '');
        const { main, sections } = splitStructuredSections(original);
        const relationships = sectionValue(sections, ['RELATIONSHIPS', 'CONNECTIONS']);
        const intimateText = sectionValue(sections, ['INTIMATE PROFILE', 'INTIMATE']);
        const secretText = sectionValue(sections, ['SECRETS']);
        const character = isCharacterProfile(source || entry, original);
        const semanticSegments = !character && !entry.manualEdited && Array.isArray((source || entry).semanticSegments)
            && (source || entry).semanticSegments.length > 1
            && (source || entry).semanticSegments.every(part => plainObject(part) && typeof part.content === 'string'
                && typeof part.title === 'string' && part.title.trim()
                && canonicalWikiCategory(part.category))
            && (source || entry).semanticSegments.map(part => part.content).join('') === original
            ? (source || entry).semanticSegments : null;
        if (semanticSegments) {
            const index = next.tiers.wiki.indexOf(entry);
            const baseKey = String(entry.importedRecordKey || entry.sourceRecordId || entry.id || 'legacy');
            const derived = semanticSegments.map((part, partIndex) => ({
                ...structuredClone(entry),
                id: String(entry.id || 'wiki_entry') + '_semantic_' + partIndex,
                importedRecordKey: entry.importedRecordKey ? baseKey + ':semantic:' + partIndex : undefined,
                sourceRecordKeys: [...new Set([...(entry.sourceRecordKeys || []), ...(entry.importedRecordKey ? [entry.importedRecordKey] : [])])],
                name: conciseImportedTitle(part.title, 56) || 'Imported Knowledge',
                category: canonicalWikiCategory(part.category),
                content: part.content,
                aliases: partIndex === 0 ? structuredClone(entry.aliases || []) : [],
                keywords: partIndex === 0 ? structuredClone(entry.keywords || []) : [],
                semanticSegments: undefined,
                manualEdited: false,
            }));
            if (index >= 0) next.tiers.wiki.splice(index, 1, ...derived);
            splitSemanticEntries += derived.length;
            continue;
        }
        if (character) {
            const profileSection = sectionValue(sections, ['PROFILE', 'APPEARANCE', 'BIOGRAPHY']);
            const cleanBiography = original.split(/『\s*(?:RELATIONSHIPS|CONNECTIONS|SECRETS|INTIMATE PROFILE|INTIMATE)\s*』/u)[0].trim() || (profileSection ? '『PROFILE』\n' + profileSection : main);
            if (cleanBiography && entry.content !== cleanBiography) entry.content = cleanBiography;
            if (entry.category !== 'Entity' && !entry.manualEdited) { entry.category = 'Entity'; reclassifiedWiki++; }
            if (relationships) {
                const derivedKey = String(entry.importedRecordKey || entry.id) + ':relationships';
                if (!relationshipKeys.has(derivedKey)) {
                    next.tiers.wiki.push(makeDerived(entry, 'relationships', {
                        name: String(source?.name || entry.name || 'Character') + ' — Relationships',
                        category: 'Relationship', entityType: undefined, content: relationships, aliases: [], keywords: [],
                    }));
                    relationshipKeys.add(derivedKey); splitRelationships++;
                }
            }
            if (intimateText) {
                const derivedKey = String(entry.importedRecordKey || entry.id) + ':intimate';
                if (!intimateKeys.has(derivedKey)) {
                    next.tiers.wiki.push(makeDerived(entry, 'intimate', {
                        name: String(source?.name || entry.name || 'Character') + ' — Intimate Profile',
                        category: 'Intimate Profile', entityType: undefined, content: intimateText,
                        knownBy: inferImportedSecretKnownBy(source || entry, intimateText),
                        aliases: [], keywords: [],
                    }));
                    intimateKeys.add(derivedKey);
                }
            }
            if (secretText) {
                const derivedKey = String(entry.importedRecordKey || entry.id) + ':secrets';
                const alreadySlicedSecret = next.tiers.secrets.some(item =>
                    String(item?.importedRecordKey || '') === derivedKey
                    || (entry.importedRecordKey && String(item?.importedRecordKey || '') === String(entry.importedRecordKey))
                    || (entry.sourceRecordId && item?.sourceRecordId === entry.sourceRecordId));
                if (!secretKeys.has(derivedKey) && !alreadySlicedSecret) {
                    next.tiers.secrets.push(makeDerived(entry, 'secrets', {
                        title: normalizeImportedSecretTitle({ name: source?.name || entry.name }, secretText),
                        secret: secretText, content: undefined,
                        ownerCharacter: String(source?.name || entry.name || ''),
                        knownBy: inferImportedSecretKnownBy(source || entry, secretText),
                        unknownTo: Array.isArray(source?.unknownTo) ? structuredClone(source.unknownTo) : [],
                        severity: source?.severity || 'medium',
                    }));
                    secretKeys.add(derivedKey); splitSecrets++;
                }
            }
        }
        const currentTitle = String(entry.name || entry.title || '').trim();
        const normalizedTitle = currentTitle.toLocaleLowerCase().replace(/\s+/g, ' ');
        const normalizedBody = String(entry.content || original || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
        const copiedBodyTitle = normalizedTitle && normalizedBody
            && (normalizedTitle === normalizedBody || (currentTitle.length > 80 && normalizedBody.startsWith(normalizedTitle)));
        if (!entry.manualEdited && (isRawImportedId(currentTitle) || currentTitle.length > 64 || copiedBodyTitle)) {
            const repaired = normalizeImportedTitle(source || entry, entry.content || original);
            if (repaired && repaired !== currentTitle && !isRawImportedId(repaired)) { entry.name = repaired; healedWikiTitles++; }
        }
        if (!entry.manualEdited && !character) {
            // Derived semantic slices retain the original source key. Resolve that
            // source for classification only; never use its full text to re-split
            // every derived slice during projection.
            const classificationSource = source || (entry.sourceRecordKeys || [])
                .map(key => recordsByKey.get(String(key))).find(Boolean);
            const semanticPart = Array.isArray(classificationSource?.semanticSegments)
                ? classificationSource.semanticSegments.find(part => part?.content === String(entry.content || ''))
                : null;
            const savedSemanticCategory = canonicalWikiCategory(classificationSource?.semanticCategory);
            const category = entry.category === 'Relationship' && /—\s*Relationships$/i.test(String(entry.name || ''))
                ? 'Relationship'
                : entry.category === 'Intimate Profile' && /—\s*Intimate Profile$/i.test(String(entry.name || ''))
                    ? 'Intimate Profile'
                    : semanticPart
                        ? canonicalWikiCategory(semanticPart.category)
                        : savedSemanticCategory
                            ? savedSemanticCategory
                            : classifyImportedWikiCategory(classificationSource
                                ? { ...classificationSource, name: classificationSource.name || entry.name, content: entry.content || original }
                                : { ...entry, content: entry.content || original });
            if (category && entry.category !== category) { entry.category = category; reclassifiedWiki++; }
        }
        // Relationship entries must contain only their relationship slice.
        if (entry.category === 'Relationship' && !character) {
            const rel = relationships || (sectionValue(splitStructuredSections(entry.content).sections, ['RELATIONSHIPS', 'CONNECTIONS']));
            if (rel && entry.content !== rel) entry.content = rel;
        }
    }
    // Existing imported event recaps are moved to Wiki; transcript recaps are untouched.
    next.tiers.recaps = next.tiers.recaps.filter(entry => {
        if (!entry?.importedRecordKey || String(entry.type || '').toLowerCase() !== 'event') return true;
        const source = sourceFor(entry) || entry;
        const content = normalizeImportedText(source) || entry.content || '';
        next.tiers.wiki.push({ ...entry, name: normalizeImportedTitle(source, content), category: 'Event', content,
            date: source.date ?? source.eventDate ?? source.metadata?.date ?? entry.date });
        movedEvents++; return false;
    });
    // Repair standalone secret titles and backfill legacy knowledge ownership.
    let healedSecretKnowledge = 0;
    for (const secret of next.tiers.secrets) {
        if (!plainObject(secret)) continue;
        const source = sourceFor(secret);
        const secretText = String(secret.secret || secret.content || normalizeImportedText(source || {}) || '');
        const owner = secret.ownerCharacter || source?.ownerCharacter || source?.characterName || source?.subjectName
            || source?.subject || source?.owner || source?.character
            || (source && isCharacterProfile(source, secretText) ? source.name : '')
            || (/:secrets$/i.test(String(secret.importedRecordKey || '')) ? secret.name : '');
        const inferred = inferImportedSecretKnownBy(source || secret, secretText);
        const prior = Array.isArray(secret.knownBy) ? secret.knownBy : [];
        const mergedKnownBy = [...new Map([...prior, ...inferred].map(name => [normalizeImportedName(name), name])).values()];
        if (JSON.stringify(prior) !== JSON.stringify(mergedKnownBy)) { secret.knownBy = mergedKnownBy; healedSecretKnowledge++; }
        if (owner && !secret.ownerCharacter) { secret.ownerCharacter = String(owner); healedSecretKnowledge++; }
        if (!secret || !isRawImportedId(secret.title)) continue;
        secret.title = normalizeImportedSecretTitle(source || { keys: secret.keys, summary: secret.summary }, secret.secret || normalizeImportedText(source || {}));
        healedSecrets++;
    }
    // Remove duplicate copies of the exact same source secret slice while preserving
    // distinct secrets that happen to originate in the same source card.
    const seenSecretSlices = new Set();
    next.tiers.secrets = next.tiers.secrets.filter(secret => {
        const sourceKey = String(secret?.sourceRecordId || secret?.importedRecordKey || secret?.id || '');
        const value = String(secret?.secret || secret?.content || '').trim();
        const key = sourceKey + '|' + stableImportHash(value);
        if (!value || seenSecretSlices.has(key)) { dedupedSecrets++; return false; }
        seenSecretSlices.add(key);
        return true;
    });
    splitSecrets = Math.max(0, next.tiers.secrets.length - secretsBeforeProjection);

    // Character States: remove static character-profile cards and merge fragmented
    // imported state rows into one row per character, combining only mutable fields.
    const stateByCharacter = new Map();
    const retainedStates = [];
    const stateRowsBefore = next.tiers.states.length;
    let stateMetadataHealed = 0;
    const stateFieldNames = ['rank', 'status', 'money', 'resources', 'location', 'currentLocation', 'physicalCondition', 'condition', 'mood', 'inventory', 'goals'];
    const stateLabel = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    for (const state of next.tiers.states) {
        if (!plainObject(state)) continue;
        const source = sourceFor(state);
        const raw = normalizeImportedText(source || state) || String(state.content || '');
        if (!state.manualEdited && isNonLoreCardMetadata(source || state, raw)) { removedNonLore++; continue; }
        if (isCharacterProfile(source || state, raw) || /『\s*(?:PROFILE|APPEARANCE|BIOGRAPHY)\s*』/u.test(raw.toUpperCase())) {
            // Move legacy full biographies out of Character States and into their proper Wiki slice.
            const { main, sections } = splitStructuredSections(raw);
            const profileSection = sectionValue(sections, ['PROFILE', 'APPEARANCE', 'BIOGRAPHY']);
            const biography = raw.split(/『\s*(?:RELATIONSHIPS|CONNECTIONS|SECRETS)\s*』/u)[0].trim() || (profileSection ? '『PROFILE』\n' + profileSection : main);
            const baseKey = String(state.importedRecordKey || state.id || 'legacy-state-bio');
            const characterName = String(source?.name || state.character || state.name || 'Character');
            if (biography && !next.tiers.wiki.some(item => item.importedRecordKey === baseKey || item.sourceRecordId === state.sourceRecordId)) {
                next.tiers.wiki.push({
                    ...structuredClone(state), id: String(state.id || 'state-bio') + '_entity',
                    name: characterName, category: 'Entity', content: biography,
                    importedRecordKey: baseKey, manualEdited: false,
                });
            }
            const relationships = sectionValue(sections, ['RELATIONSHIPS', 'CONNECTIONS']);
            if (relationships && !next.tiers.wiki.some(item => item.importedRecordKey === baseKey + ':relationships')) {
                next.tiers.wiki.push({
                    ...structuredClone(state), id: String(state.id || 'state-bio') + '_relationships',
                    name: characterName + ' — Relationships', category: 'Relationship', content: relationships,
                    importedRecordKey: baseKey + ':relationships', manualEdited: false,
                });
            }
            const secretText = sectionValue(sections, ['SECRETS']);
            if (secretText && !next.tiers.secrets.some(item => item.importedRecordKey === baseKey + ':secrets')) {
                next.tiers.secrets.push({
                    ...structuredClone(state), id: String(state.id || 'state-bio') + '_secrets',
                    title: normalizeImportedSecretTitle({ name: characterName }, secretText), secret: secretText,
                    content: undefined, ownerCharacter: characterName, knownBy: inferImportedSecretKnownBy(source || state, secretText),
                    importedRecordKey: baseKey + ':secrets', manualEdited: false,
                });
            }
            removedStateBio++;
            continue;
        }
        const character = String(state.character || source?.subjectName || source?.characterName
            || source?.attributes?.character || source?.name || 'Unknown Character').trim();
        const key = stateLabel(character);
        if (!key) continue;
        let target = stateByCharacter.get(key);
        if (!target) {
            target = { ...state, character, content: '', sourceRecordKeys: [...(state.sourceRecordKeys || [])] };
            stateByCharacter.set(key, target); retainedStates.push(target);
        }
        for (const field of stateFieldNames) {
            const value = state[field] ?? source?.[field] ?? source?.attributes?.[field];
            if (value !== undefined && value !== null && value !== '') {
                const targetField = field === 'currentLocation' ? 'location' : field === 'physicalCondition' || field === 'condition' ? 'physicalCondition' : field;
                if (targetField === 'money' || targetField === 'resources') target[targetField] = String(value);
                else target[targetField] = value;
            }
        }
        const fragments = [raw].filter(Boolean).filter(value => !/^\s*(?:Name|Age|Appearance|Personality|History|Skills|Affinity|Focus|Hall)\s*:/im.test(value));
        const current = String(target.content || '').trim();
        const nextFragment = fragments.join('\n').trim();
        if (nextFragment && !current.includes(nextFragment)) target.content = [current, nextFragment].filter(Boolean).join('\n\n');
        const keys = [...(state.sourceRecordKeys || []), ...(state.importedRecordKey ? [state.importedRecordKey] : [])];
        const priorSourceKeys = target.sourceRecordKeys || [];
        target.sourceRecordKeys = [...new Set([...priorSourceKeys, ...keys])];
        if (target.sourceRecordKeys.length !== priorSourceKeys.length) stateMetadataHealed++;
        if (!target.importedRecordKey && state.importedRecordKey) { target.importedRecordKey = state.importedRecordKey; stateMetadataHealed++; }
    }
    next.tiers.states = retainedStates;
    consolidatedStates = Math.max(0, stateRowsBefore - retainedStates.length) + stateMetadataHealed;
    const projected = new Set();
    for (const list of Object.values(next.tiers)) for (const entry of Array.isArray(list) ? list : []) {
        if (entry?.importedRecordKey) projected.add(String(entry.importedRecordKey));
        for (const key of entry?.sourceRecordKeys || []) projected.add(String(key));
    }
    let imported = 0, alreadyProjected = 0, skipped = 0;
    const now = Date.now();
    for (const record of records || []) {
        if (!plainObject(record)) { skipped++; continue; }
        const tier = importedRecordTier(record);
        const originalContent = normalizeImportedText(record);
        if (isNonLoreCardMetadata(record, originalContent)) { skipped++; continue; }
        const { main, sections } = splitStructuredSections(originalContent);
        const character = isCharacterProfile(record, originalContent);
        const relationships = character ? sectionValue(sections, ['RELATIONSHIPS', 'CONNECTIONS']) : '';
        const intimateText = character ? sectionValue(sections, ['INTIMATE PROFILE', 'INTIMATE']) : '';
        const secretText = character ? sectionValue(sections, ['SECRETS']) : '';
        const profileSection = sectionValue(sections, ['PROFILE', 'APPEARANCE', 'BIOGRAPHY']);
        const content = character ? originalContent.split(/『\s*(?:RELATIONSHIPS|CONNECTIONS|SECRETS|INTIMATE PROFILE|INTIMATE)\s*』/u)[0].trim() : originalContent;
        if (!tier || (!originalContent && tier !== 'states')) { skipped++; continue; }
        if (tier === 'wiki' && classifyImportedWikiCategory(record) === null) { skipped++; continue; }
        const key = normalizeImportedKey(record);
        if (projected.has(key)) { alreadyProjected++; continue; }
        const title = normalizeImportedTitle(record, content);
        const originalId = record.id === undefined || record.id === null ? '' : String(record.id);
        const common = { ...structuredClone(record), id: 'nif_' + stableImportHash(key), importedRecordKey: key,
            sourceRecordId: originalId, source_key: record.source_key ?? record.sourceKey ?? record.metadata?.source_key ?? record.metadata?.sourceEntryId ?? record.metadata?.sourceEntryName ?? null,
            scope: record.scope ?? null, evidence: record.evidence ?? record.sourceEvidence ?? null,
            provenance: record.provenance ?? record.metadata?.provenance ?? record.extensions?.scenarioImporter?.sourceEntry ?? record.metadata ?? null,
            msgIndex: 0, timestamp: now, manualEdited: false, status: 'active' };
        if (character && tier === 'wiki') {
            next.tiers.wiki.push({ ...common, name: title, category: classifyImportedWikiCategory(record) || 'Entity', content, aliases: Array.isArray(record.aliases) ? structuredClone(record.aliases) : [],
                keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords) : [], knownBy: Array.isArray(record.knownBy) ? structuredClone(record.knownBy) : [], pinned: false });
            if (relationships) next.tiers.wiki.push({ ...common, id: common.id + '_relationships', importedRecordKey: key + ':relationships',
                name: String(record.name || title) + ' — Relationships', category: 'Relationship', entityType: undefined, content: relationships, aliases: [], keywords: [], pinned: false });
            if (intimateText) next.tiers.wiki.push({ ...common, id: common.id + '_intimate', importedRecordKey: key + ':intimate',
                name: String(record.name || title) + ' — Intimate Profile', category: 'Intimate Profile', entityType: undefined, content: intimateText,
                knownBy: inferImportedSecretKnownBy(record, intimateText), aliases: [], keywords: [], pinned: false });
            if (secretText) next.tiers.secrets.push({ ...common, id: common.id + '_secrets', importedRecordKey: key + ':secrets',
                title: normalizeImportedSecretTitle({ name: record.name }, secretText), secret: secretText, content: undefined,
                ownerCharacter: String(record.name || title),
                knownBy: inferImportedSecretKnownBy(record, secretText),
                unknownTo: Array.isArray(record.unknownTo) ? structuredClone(record.unknownTo) : [],
                severity: record.severity || 'medium', suspectedBy: [], falseBeliefs: [], hidingFrom: [] });
        } else if (tier === 'wiki') {
            const semanticSegments = Array.isArray(record.semanticSegments) && record.semanticSegments.length > 1
                && record.semanticSegments.every(part => plainObject(part) && typeof part.content === 'string'
                    && typeof part.title === 'string' && part.title.trim()
                    && canonicalWikiCategory(part.category))
                && record.semanticSegments.map(part => part.content).join('') === content
                ? record.semanticSegments : null;
            if (semanticSegments) {
                semanticSegments.forEach((part, index) => {
                    const segmentKey = key + ':semantic:' + index;
                    if (projected.has(segmentKey)) return;
                    next.tiers.wiki.push({ ...common,
                        id: common.id + '_semantic_' + index,
                        importedRecordKey: segmentKey,
                        sourceRecordKeys: [...new Set([...(common.sourceRecordKeys || []), key])],
                        name: conciseImportedTitle(part.title, 56) || 'Imported Knowledge',
                        category: canonicalWikiCategory(part.category),
                        content: part.content,
                        aliases: index === 0 && Array.isArray(record.aliases) ? structuredClone(record.aliases) : [],
                        keywords: index === 0 && Array.isArray(record.keywords) ? structuredClone(record.keywords) : [],
                        knownBy: Array.isArray(record.knownBy) ? structuredClone(record.knownBy) : [],
                        pinned: false,
                    });
                    projected.add(segmentKey);
                });
            } else {
                next.tiers.wiki.push({ ...common, name: title, category: classifyImportedWikiCategory(record), content,
                    aliases: Array.isArray(record.aliases) ? structuredClone(record.aliases) : [],
                    keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords) : [], knownBy: Array.isArray(record.knownBy) ? structuredClone(record.knownBy) : [], pinned: false });
            }
        } else if (tier === 'pinned') {
            next.tiers.pinned.push({ ...common, title, content, category: classifyImportedWikiCategory(record) === 'Entity' ? (record.category || 'Canon') : classifyImportedWikiCategory(record), pinned: true });
        } else if (tier === 'recaps') {
            const actors = Array.isArray(record.actors) ? structuredClone(record.actors) : Array.isArray(record.participants) ? structuredClone(record.participants) : [];
            next.tiers.wiki.push({ ...common, name: title, category: 'Event', content, aliases: [], keywords: [], actors, pinned: false });
        } else if (tier === 'states') {
            const attrs = plainObject(record.attributes) ? record.attributes : {};
            const subject = record.subjectName || record.characterName || entityNames.get(String(record.subjectId || '')) || attrs.character || attrs.name || record.subject || title;
            const stateType = String(record.stateType || record.metadata?.stateType || '').toLowerCase().replace(/[\s-]+/g, '_');
            const stateValue = String(record.value ?? content ?? '');
            const parsedState = {};
            for (const match of String(content || '').matchAll(/^\s*(Rank|Status|Money|Resources|Current Location|Location|Physical Condition|Condition|Mood|Inventory|Goals)\s*:\s*(.+?)\s*$/gim)) {
                const label = match[1].toLowerCase().replace(/\s+/g, '');
                const keyName = label === 'currentlocation' ? 'currentLocation'
                    : label === 'physicalcondition' || label === 'condition' ? 'physicalCondition'
                    : label;
                parsedState[keyName] = match[2].trim();
            }
            const stateFieldValue = field => record[field] ?? attrs[field] ?? parsedState[field]
                ?? (stateType === field.toLowerCase().replace(/[\s-]+/g, '_') ? stateValue : '');
            const stateKey = stateLabel(subject);
            let stateEntry = next.tiers.states.find(item => stateLabel(item.character) === stateKey);
            if (!stateEntry) {
                stateEntry = { ...common, character: String(subject), content: '', sourceRecordKeys: [] };
                next.tiers.states.push(stateEntry);
            }
            const fieldMap = { rank: 'rank', status: 'status', money: 'money', resources: 'resources', location: 'location',
                currentLocation: 'location', physicalCondition: 'physicalCondition', condition: 'physicalCondition',
                mood: 'mood', inventory: 'inventory', goals: 'goals' };
            for (const [field, targetField] of Object.entries(fieldMap)) {
                const value = stateFieldValue(field);
                if (value !== undefined && value !== null && value !== '') stateEntry[targetField] = value;
            }
            stateEntry.sourceRecordKeys = [...new Set([...(stateEntry.sourceRecordKeys || []), key])];
            if (!stateEntry.importedRecordKey) stateEntry.importedRecordKey = key;
        } else if (tier === 'secrets') {
            next.tiers.secrets.push({ ...common, title, secret: content,
                ownerCharacter: String(record.ownerCharacter || record.characterName || record.subjectName || record.subject || record.owner || record.character || ''),
                knownBy: inferImportedSecretKnownBy(record, content),
                unknownTo: Array.isArray(record.unknownTo) ? structuredClone(record.unknownTo) : [], severity: record.severity || 'medium',
                keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords) : [], suspectedBy: [], falseBeliefs: [], hidingFrom: [] });
        }
        projected.add(key);
        imported++;
    }
    const entityDedupe = dedupeImportedEntityBiographies(next.tiers.wiki);
    next.tiers.wiki = entityDedupe.entries;
    dedupedEntityBiographies = entityDedupe.deduped;
    const wikiDedupe = dedupeImportedWikiEntries(next.tiers.wiki);
    next.tiers.wiki = wikiDedupe.entries;
    const dedupedDynamicWikiEntries = wikiDedupe.deduped;
    return { memory: next, imported, alreadyProjected, skipped, movedEvents, healedSecrets, healedSecretKnowledge, healedWikiTitles, reclassifiedWiki,
        splitRelationships, splitSecrets, splitSemanticEntries, consolidatedStates, removedStateBio, dedupedSecrets, dedupedEntityBiographies, dedupedDynamicWikiEntries, removedNonLore,
        changed: imported > 0 || movedEvents > 0 || healedSecrets > 0 || healedSecretKnowledge > 0 || healedWikiTitles > 0 || reclassifiedWiki > 0
            || splitRelationships > 0 || splitSecrets > 0 || splitSemanticEntries > 0 || consolidatedStates > 0 || removedStateBio > 0 || dedupedSecrets > 0 || dedupedEntityBiographies > 0 || dedupedDynamicWikiEntries > 0 || removedNonLore > 0 };
}

function dedupeImportedEntityBiographies(entries) {
    const output = [];
    const byIdentity = new Map();
    let deduped = 0;
    const appendUniqueText = (left, right) => {
        const parts = [];
        const seen = new Set();
        for (const block of [left, right].flatMap(value => String(value || '').split(/\n\s*\n/u))) {
            const clean = block.trim();
            const key = normalizeImportedName(clean);
            if (!clean || !key || seen.has(key)) continue;
            seen.add(key);
            parts.push(clean);
        }
        return parts.join('\n\n');
    };
    const mergeArray = (left, right) => {
        const result = Array.isArray(left) ? [...left] : [];
        const seen = new Set(result.map(value => normalizeImportedName(value)));
        for (const value of Array.isArray(right) ? right : []) {
            const key = normalizeImportedName(value);
            if (key && !seen.has(key)) { result.push(value); seen.add(key); }
        }
        return result;
    };
    for (const entry of entries || []) {
        if (!plainObject(entry) || entry.category !== 'Entity' || entry.manualEdited
            || !(entry.importedRecordKey || entry.sourceRecordId || entry.source_key || /^nif_/i.test(String(entry.id || '')))) {
            output.push(entry);
            continue;
        }
        const rawName = String(entry.name || entry.title || '').replace(/\s+(?:biography|profile)$/i, '').trim();
        const identity = normalizeImportedName(rawName);
        if (!identity) { output.push(entry); continue; }
        const existing = byIdentity.get(identity);
        if (!existing) {
            const copy = { ...entry, name: rawName, sourceRecordKeys: mergeArray(entry.sourceRecordKeys, [entry.importedRecordKey].filter(Boolean)) };
            byIdentity.set(identity, copy);
            output.push(copy);
            continue;
        }
        existing.content = appendUniqueText(existing.content, entry.content);
        existing.aliases = mergeArray(existing.aliases, entry.aliases);
        existing.keywords = mergeArray(existing.keywords, entry.keywords);
        existing.knownBy = mergeArray(existing.knownBy, entry.knownBy);
        existing.sourceRecordKeys = mergeArray(existing.sourceRecordKeys,
            [...(entry.sourceRecordKeys || []), entry.importedRecordKey].filter(Boolean));
        existing.sourceRecordIds = mergeArray(existing.sourceRecordIds, [entry.sourceRecordId].filter(Boolean));
        existing.sourceKeys = mergeArray(existing.sourceKeys, [entry.source_key].filter(Boolean));
        const provenance = entry.provenance;
        if (provenance && JSON.stringify(provenance) !== JSON.stringify(existing.provenance)) {
            existing.provenanceSources = mergeArray(existing.provenanceSources, [JSON.stringify(provenance)]);
        }
        deduped++;
    }
    return { entries: output, deduped };
}

function stripIcaOwnerPrefix(value) {
    return String(value || '').normalize('NFKC').trim()
        .replace(/^(?:(?:intimacy|alternate|secondary|alt|character|portrait|avatar)[ _-]+)+/i, '')
        .replace(/\s+/g, ' ').trim();
}
function dedupeImportedWikiEntries(entries) {
    const output = [];
    const candidates = [];
    let deduped = 0;
    const arrayFields = ['aliases', 'keywords', 'knownBy', 'sourceRecordKeys', 'sourceRecordIds', 'sourceKeys'];
    const addUnique = (left, right) => {
        const values = Array.isArray(left) ? [...left] : [];
        const seen = new Set(values.map(value => normalizeImportedName(value)));
        for (const value of Array.isArray(right) ? right : []) {
            const key = normalizeImportedName(value);
            if (key && !seen.has(key)) { values.push(value); seen.add(key); }
        }
        return values;
    };
    const contentKey = entry => normalizeImportedName(entry?.content || '');
    const titleKey = entry => normalizeImportedName(entry?.name || entry?.title || '');
    const tokens = value => new Set(normalizeImportedName(value).split(' ').filter(token => token.length > 2));
    const similarity = (left, right) => {
        const a = tokens(left), b = tokens(right);
        if (a.size < 8 || b.size < 8) return 0;
        let overlap = 0;
        for (const token of a) if (b.has(token)) overlap++;
        return overlap / (a.size + b.size - overlap);
    };
    const imported = entry => !entry?.manualEdited && Boolean(entry?.importedRecordKey || entry?.sourceRecordId
        || entry?.source_key || /^nif_/i.test(String(entry?.id || '')));
    const sourceKeys = entry => new Set([
        entry?.importedRecordKey, entry?.sourceRecordId, entry?.source_key,
        ...(Array.isArray(entry?.sourceRecordKeys) ? entry.sourceRecordKeys : []),
        ...(Array.isArray(entry?.sourceRecordIds) ? entry.sourceRecordIds : []),
        ...(Array.isArray(entry?.sourceKeys) ? entry.sourceKeys : []),
    ].filter(value => value !== undefined && value !== null && String(value).trim()).map(String));
    const mergeInto = (keep, duplicate) => {
        const oldContent = String(keep.content || '').trim();
        const newContent = String(duplicate.content || '').trim();
        if (newContent.length > oldContent.length && !oldContent.includes(newContent)) {
            keep.content = [oldContent, newContent].filter(Boolean).join('\n\n');
        } else if (newContent && !oldContent.includes(newContent)) {
            keep.content = [oldContent, newContent].filter(Boolean).join('\n\n');
        }
        if (String(duplicate.name || '').length > String(keep.name || '').length && !keep.name) keep.name = duplicate.name;
        for (const field of arrayFields) keep[field] = addUnique(keep[field], duplicate[field]);
        keep.sourceRecordKeys = addUnique(keep.sourceRecordKeys, [duplicate.importedRecordKey].filter(Boolean));
        keep.sourceRecordIds = addUnique(keep.sourceRecordIds, [duplicate.sourceRecordId].filter(Boolean));
        keep.sourceKeys = addUnique(keep.sourceKeys, [duplicate.source_key].filter(Boolean));
        if ((!keep.evidence || (Array.isArray(keep.evidence) && !keep.evidence.length)) && duplicate.evidence) keep.evidence = structuredClone(duplicate.evidence);
        else if (duplicate.evidence && JSON.stringify(keep.evidence) !== JSON.stringify(duplicate.evidence)) {
            keep.evidenceSources = addUnique(keep.evidenceSources, [JSON.stringify(duplicate.evidence)]);
        }
        if (!keep.provenance && duplicate.provenance) keep.provenance = structuredClone(duplicate.provenance);
        else if (duplicate.provenance && JSON.stringify(keep.provenance) !== JSON.stringify(duplicate.provenance)) {
            keep.provenanceSources = addUnique(keep.provenanceSources, [JSON.stringify(duplicate.provenance)]);
        }
        if (!keep.scope && duplicate.scope) keep.scope = structuredClone(duplicate.scope);
        if (!keep.sourceRecordId && duplicate.sourceRecordId) keep.sourceRecordId = duplicate.sourceRecordId;
        if (!keep.source_key && duplicate.source_key) keep.source_key = duplicate.source_key;
        const generic = new Set(['Worldbuilding', 'Lore', 'General']);
        if (generic.has(String(keep.category || '')) && duplicate.category && !generic.has(String(duplicate.category))) keep.category = duplicate.category;
        keep.pinned = Boolean(keep.pinned || duplicate.pinned);
        keep.status = keep.status || duplicate.status;
    };
    for (const entry of entries || []) {
        if (!plainObject(entry) || !imported(entry)) {
            output.push(entry);
            continue;
        }
        const title = titleKey(entry), body = contentKey(entry), keys = sourceKeys(entry);
        let match = null;
        for (const candidate of candidates) {
            const sameSource = candidate.entry.category === entry.category && [...keys].some(key => candidate.keys.has(key));
            const sameTitle = title.length >= 5 && title === candidate.title;
            const sameContent = body.length >= 20 && body === candidate.body;
            const nearContent = body.length >= 60 && candidate.body.length >= 60 && similarity(entry.content, candidate.entry.content) >= 0.88;
            if (sameSource || sameTitle || sameContent || nearContent) { match = candidate; break; }
        }
        if (!match) {
            const copy = structuredClone(entry);
            copy.sourceRecordKeys = addUnique(copy.sourceRecordKeys, [copy.importedRecordKey].filter(Boolean));
            copy.sourceRecordIds = addUnique(copy.sourceRecordIds, [copy.sourceRecordId].filter(Boolean));
            copy.sourceKeys = addUnique(copy.sourceKeys, [copy.source_key].filter(Boolean));
            output.push(copy);
            candidates.push({ entry: copy, title, body, keys });
            continue;
        }
        mergeInto(match.entry, entry);
        for (const key of keys) match.keys.add(key);
        match.title = titleKey(match.entry);
        match.body = contentKey(match.entry);
        deduped++;
    }
    return { entries: output, deduped };
}

function normalizeIcaName(value) {
    return stripIcaOwnerPrefix(value).toLocaleLowerCase()
        .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function pruneIcaSecondaryCharacterEntries(characters) {
    if (!plainObject(characters)) return 0;
    let pruned = 0;
    const stripSecondaryPrefix = value => String(value || '').normalize('NFKC').trim()
        .replace(/^(?:(?:intimacy|alternate|secondary|alt)[ _-]+)+/i, '')
        .replace(/\s+/g, ' ').trim();
    const safeAliases = values => [...new Set((Array.isArray(values) ? values : String(values || '').split(/[,;]/))
        .map(value => String(value || '').trim())
        .filter(value => value && !/^(?:(?:intimacy|intimate|alternate|secondary|alt)(?:[ _-]+|$))/i.test(value)))];
    for (const [duplicateId, duplicate] of Object.entries({ ...characters })) {
        if (!plainObject(duplicate)) continue;
        const cleanName = stripSecondaryPrefix(duplicate.name);
        if (!cleanName || cleanName === String(duplicate.name || '').trim()) continue;
        const target = Object.entries(characters).find(([id, entry]) => id !== duplicateId
            && normalizeIcaName(entry?.name) === normalizeIcaName(cleanName));
        if (target) {
            const base = target[1];
            const secondary = duplicate.altAvatar?.url ? duplicate.altAvatar : duplicate.defaultAvatar?.url ? duplicate.defaultAvatar : null;
            if (secondary && !base.altAvatar?.url) base.altAvatar = structuredClone(secondary);
            base.aliases = safeAliases([...(Array.isArray(base.aliases) ? base.aliases : String(base.aliases || '').split(/[,;]/)),
                ...(Array.isArray(duplicate.aliases) ? duplicate.aliases : String(duplicate.aliases || '').split(/[,;]/))])
                .filter(value => normalizeIcaName(value) !== normalizeIcaName(duplicate.name));
            delete characters[duplicateId];
        } else {
            duplicate.name = cleanName;
            duplicate.aliases = safeAliases(duplicate.aliases);
            if (duplicate.defaultAvatar?.url && !duplicate.altAvatar?.url) {
                duplicate.altAvatar = structuredClone(duplicate.defaultAvatar);
                duplicate.defaultAvatar = null;
            }
        }
        pruned++;
    }
    return pruned;
}

function planImportedIcaAssignments(existingCharacters, assets) {
    const characters = plainObject(existingCharacters) ? existingCharacters : {};
    const occupied = new Set();
    for (const entry of Object.values(characters)) {
        const name = normalizeIcaName(entry?.name);
        if (!name) continue;
        if (entry?.defaultAvatar?.url) occupied.add(name + '|default');
        if (entry?.altAvatar?.url) occupied.add(name + '|alt');
    }
    const assignments = [], skipped = [];
    for (const asset of assets || []) {
        if (!plainObject(asset)) { skipped.push({ asset, reason: 'invalid-asset' }); continue; }
        const type = String(asset.assetType || asset.category || '').toLowerCase();
        if (!/character_avatar|intimacy_portrait|intimacy|avatar/.test(type)) {
            skipped.push({ asset, reason: 'non-character-asset' }); continue;
        }
        const name = String(asset.characterName || '').trim();
        const key = normalizeIcaName(name);
        if (!key) { skipped.push({ asset, reason: 'missing-character-owner' }); continue; }
        const slot = /intimacy|alt|secondary/.test(type) ? 'alt' : 'default';
        const slotKey = key + '|' + slot;
        if (occupied.has(slotKey)) { skipped.push({ asset, reason: 'slot-already-occupied' }); continue; }
        occupied.add(slotKey);
        assignments.push({ asset, characterName: name, slot });
    }
    return { assignments, skipped };
}


/* Inlined from v4/identity-grounding.js — retained as part of the single-file runtime. */
function normalizeIdentityLabel(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function identityValues(value) {
    if (Array.isArray(value)) return value.map(item => String(item || '').trim()).filter(Boolean);
    return value == null || value === '' ? [] : [String(value).trim()].filter(Boolean);
}

function overlaps(left = [], right = []) {
    const set = new Set(left.map(normalizeIdentityLabel).filter(Boolean));
    return right.some(value => set.has(normalizeIdentityLabel(value)));
}

function hasConflictingIdentityKeys(left = {}, right = {}) {
    const leftSources = identityValues(left.sourceKeys || left.sourceRecordKeys);
    const rightSources = identityValues(right.sourceKeys || right.sourceRecordKeys);
    const leftIca = identityValues(left.icaKeys || left.icaCharacterKeys);
    const rightIca = identityValues(right.icaKeys || right.icaCharacterKeys);
    const sharedStableKey = overlaps(leftSources, rightSources) || overlaps(leftIca, rightIca);
    if (sharedStableKey) return false;
    const comparableSourceKeys = leftSources.length && rightSources.length;
    const comparableIcaKeys = leftIca.length && rightIca.length;
    return Boolean(comparableSourceKeys || comparableIcaKeys);
}

/** Resolve stable imported/ICA keys first, then exact names and unique first/surnames. */
function resolveIdentityReference(candidate, entities = []) {
    const reference = typeof candidate === 'string' ? { name: candidate } : (candidate && typeof candidate === 'object' ? candidate : {});
    const sourceKeys = identityValues(reference.sourceKeys || reference.sourceRecordKeys || reference.sourceKey || reference.source_key);
    const icaKeys = identityValues(reference.icaKeys || reference.icaCharacterKeys || reference.icaKey || reference.characterKey);
    const rows = (Array.isArray(entities) ? entities : []).filter(Boolean);
    const byStableKey = rows.filter(entity =>
        (sourceKeys.length && overlaps(sourceKeys, entity.sourceKeys || []))
        || (icaKeys.length && overlaps(icaKeys, entity.icaKeys || [])));
    if (byStableKey.length === 1) return { status: 'resolved', reason: 'stable-source-or-ica-key', entity: byStableKey[0] };
    if (byStableKey.length > 1) return { status: 'ambiguous', reason: 'duplicate-stable-identity-key', entity: null };

    const key = normalizeIdentityLabel(reference.name || reference.character || reference.title || '');
    if (!key) return { status: 'unresolved', reason: 'empty-reference', entity: null };
    const sameName = rows.filter(entity =>
        [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].some(value => normalizeIdentityLabel(value) === key));
    if ((sourceKeys.length || icaKeys.length) && sameName.some(entity => hasConflictingIdentityKeys(
        { sourceKeys, icaKeys }, entity))) {
        const compatible = sameName.filter(entity => !hasConflictingIdentityKeys({ sourceKeys, icaKeys }, entity));
        if (!compatible.length) return { status: 'ambiguous', reason: 'name-collides-with-different-stable-identity', entity: null };
    }
    const exact = sameName.filter(entity => !(sourceKeys.length || icaKeys.length)
        || !hasConflictingIdentityKeys({ sourceKeys, icaKeys }, entity));
    if (exact.length === 1) return { status: 'resolved', reason: 'exact-name-or-alias', entity: exact[0] };
    if (exact.length > 1) return { status: 'ambiguous', reason: 'duplicate-exact-identity', entity: null };
    if (sourceKeys.length || icaKeys.length) return { status: 'unresolved', reason: 'stable-key-not-found', entity: null };
    if (key.split(' ').length !== 1) return { status: 'unresolved', reason: 'no-exact-match', entity: null };
    const partial = rows.filter(entity =>
        [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].some(value => {
            const parts = normalizeIdentityLabel(value).split(' ');
            return parts.length > 1 && (parts[0] === key || parts[parts.length - 1] === key);
        }));
    if (partial.length === 1) return { status: 'resolved', reason: 'unique-first-or-surname', entity: partial[0] };
    if (partial.length > 1) return { status: 'ambiguous', reason: 'non-unique-first-or-surname', entity: null };
    return { status: 'unresolved', reason: 'no-exact-match', entity: null };
}

/** Build canonical entities without collapsing same-name records with conflicting imported identity keys. */
function buildWorkspaceIdentityContext(memory = {}, icaSettings = {}) {
    const entities = [];
    const add = (name, aliases = [], sourceKeys = [], icaKeys = []) => {
        const clean = String(name || '').trim();
        if (!clean) return;
        const incoming = {
            name: clean,
            aliases: identityValues(aliases),
            sourceKeys: identityValues(sourceKeys),
            icaKeys: identityValues(icaKeys),
        };
        const key = normalizeIdentityLabel(clean);
        const matches = entities.filter(item => normalizeIdentityLabel(item.name) === key);
        const existing = matches.find(item => !hasConflictingIdentityKeys(item, incoming));
        if (existing) {
            for (const value of incoming.aliases) if (!existing.aliases.some(old => normalizeIdentityLabel(old) === normalizeIdentityLabel(value))) existing.aliases.push(value);
            for (const value of incoming.sourceKeys) if (!existing.sourceKeys.includes(value)) existing.sourceKeys.push(value);
            for (const value of incoming.icaKeys) if (!existing.icaKeys.includes(value)) existing.icaKeys.push(value);
        } else {
            entities.push(incoming);
        }
    };
    for (const entry of (Array.isArray(memory?.tiers?.wiki) ? memory.tiers.wiki : [])) {
        if (!entry || String(entry.category || '').toLowerCase() !== 'entity') continue;
        add(entry.name, entry.aliases, [
            ...(Array.isArray(entry.sourceRecordKeys) ? entry.sourceRecordKeys : []),
            ...(Array.isArray(entry.sourceKeys) ? entry.sourceKeys : []),
            entry.source_key, entry.sourceKey, entry.sourceRecordId,
        ], [
            ...(Array.isArray(entry.icaCharacterKeys) ? entry.icaCharacterKeys : []),
            entry.icaKey, entry.characterKey,
        ]);
    }
    for (const state of (Array.isArray(memory?.tiers?.states) ? memory.tiers.states : [])) {
        add(state?.character, state?.aliases, state?.sourceRecordKeys || state?.sourceKeys || [], state?.icaCharacterKeys || state?.icaKeys || []);
    }
    const chars = icaSettings?.characters && typeof icaSettings.characters === 'object' ? Object.entries(icaSettings.characters) : [];
    for (const [id, entry] of chars) {
        if (!entry || typeof entry !== 'object') continue;
        const aliases = String(entry.aliases || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
        add(entry.name, aliases, [], [id, entry.characterKey, entry.icaKey].filter(Boolean));
    }
    return entities.slice(0, 500);
}

/** Card/scenario titles are metadata, never identity evidence by themselves. */
function assessCharacterIdentityCandidate(candidate, {
    character_card_title = '', scenario_title = '', explicitCharacterIdentity = false,
} = {}) {
    const value = normalizeIdentityLabel(candidate);
    if (!value) return { accepted: false, reason: 'empty-candidate' };
    if (explicitCharacterIdentity) return { accepted: true, reason: 'explicit-character-identity' };
    const titleKeys = [character_card_title, scenario_title].map(normalizeIdentityLabel).filter(Boolean);
    if (titleKeys.includes(value)) return { accepted: false, reason: 'matches-card-or-scenario-title' };
    return { accepted: true, reason: 'not-a-title-only-candidate' };
}



const MODULE_NAME = 'nexusMemory';
function detectExtFolder() {
    try {
        const url = new URL(import.meta.url);
        const marker = '/scripts/extensions/';
        const idx = url.pathname.indexOf(marker);
        if (idx >= 0) {
            return decodeURIComponent(url.pathname.slice(idx + marker.length)).replace(/\/[^/]+$/, '');
        }
    } catch { /* fallback */ }
    return 'third-party/SillyTavern-NexusMemory';
}
const EXT_FOLDER = detectExtFolder();
const LS_BACKUP_KEY = 'nm_settings_backup';

const WKW_MODULE_NAME = 'whoKnowsWhat';
let scopedStorageReady = Promise.resolve();
let pendingMasterImportPreview = null;
let settingsMountObserver = null;

// Debounce delay (ms) for automatic WKW extraction. The timer restarts on every
// qualifying message event so extraction only starts after the conversation has
// been quiet for the full interval. Manual scans are intentionally unaffected.
const WKW_AUTO_DEBOUNCE_MS = 15000;

let __nmBooted = false;
let __nmActive = false;
let __nmEventsRegistered = false;
let __nmCommandsRegistered = false;
const nmEventHandlers = [];

let __wkwBooted = false;
let __wkwEventsRegistered = false;
let __wkwSettingsBound = false;
let __wkwSettingsRetryTimer = null;
let wkwHandlers = null;

const runtime = {
    busy: false,
    paused: false,
    stopRequested: false,
    queueCount: 0,
    statusText: 'Idle',
    lastError: '',
    lastTierStats: {},
    lastStaticTokens: 0,
    lastDynamicTokens: 0,
    keyIndexMap: { fast: 0, heavy: 0, clip: 0, fallback: 0 },
    inspectorTab: 'recaps',
    inspectorSearch: '',
    inspectorWikiCategory: 'All',
    dedupTier: 'wiki',
    dupThreshold: 0.65,
    dupCandidates: [],
    aiConflicts: [],
    editingItem: null,
    pendingDiff: null,
    rescanQueued: false,
    chatEpoch: 0,
    activeAbortController: null,
    auditBusy: false,
};

const wkwRuntime = {
    busy: false,
    chatEpoch: 0,
    activeAbortController: null,
    scanRunId: 0,
    scanTimer: null,
    statusText: 'Idle',
    lastError: '',
    pendingScan: false,
    lorebookPeople: [],
    lorebookScopeSig: '',
    entryEditor: { id: null, fact: '', knownBy: '', suspectedBy: '', unknownTo: '' },
    debug: null,
    debugChatVersion: 0,
};

let wkwPromptCache = { text: '', itemsSig: '', presentSig: '', settingsSig: '', depth: 0, role: 0 };

function invalidateWkwPromptCache() {
    wkwPromptCache = { text: '', itemsSig: '', presentSig: '', settingsSig: '', depth: 0, role: 0 };
}
function getWkwDebugScopeKey() {
    try {
        const key = getScopedStoryKey();
        if (key) return String(key) + '|debug-session:' + String(wkwRuntime.debugChatVersion || 0);
    } catch { /* fall back to a transcript fingerprint when chat metadata is incomplete */ }
    const chat = getActiveChat();
    const meta = getActiveChatMetadata();
    const ctx = getActiveContext();
    const metaId = meta?.chat_id || meta?.chatId || meta?.file_name || meta?.fileName || meta?.id
        || ctx?.chatId || ctx?.chatName || '';
    if (metaId) return 'fallback:' + String(metaId);
    const first = chat[0] || {};
    const last = chat[chat.length - 1] || {};
    return 'fallback:' + hashString(JSON.stringify([
        chat.length, first.send_date || '', first.name || '', hashString(first.mes || ''),
        last.send_date || '', last.name || '', hashString(last.mes || ''),
    ])) + '|debug-session:' + String(wkwRuntime.debugChatVersion || 0);
}

function createWkwDebugState(scopeKey) {
    return {
        scopeKey: String(scopeKey || ''),
        lastInjectedText: '',
        lastInjectedAt: 0,
        injectionEnabled: false,
        injectionReason: 'No WKW injection recorded for this chat yet.',
        lastExtraction: null,
        lastEdit: null,
    };
}

function getWkwDebugState() {
    const scopeKey = getWkwDebugScopeKey();
    if (!wkwRuntime.debug || wkwRuntime.debug.scopeKey !== scopeKey) {
        wkwRuntime.debug = createWkwDebugState(scopeKey);
    }
    return wkwRuntime.debug;
}

function resetWkwDebugState() {
    wkwRuntime.debug = createWkwDebugState(getWkwDebugScopeKey());
    refreshWkwDebugPanel();
}

function beginWkwDebugScan(mode) {
    const state = getWkwDebugState();
    const scan = {
        scopeKey: state.scopeKey,
        mode: String(mode || 'WKW scan'),
        startedAt: Date.now(),
        finishedAt: 0,
        status: 'running',
        accepted: 0,
        created: 0,
        updated: 0,
        duplicates: 0,
        rejected: 0,
        failedBatches: 0,
        rejectionReasons: {},
    };
    state.lastExtraction = scan;
    refreshWkwDebugPanel();
    return scan;
}

function recordWkwDebugRejection(scan, reason, count = 1) {
    if (!scan || !reason) return;
    const key = String(reason).slice(0, 120);
    const amount = Math.max(1, Math.min(100000, Number(count) || 1));
    scan.rejected += amount;
    scan.rejectionReasons[key] = (scan.rejectionReasons[key] || 0) + amount;
}

function recordWkwDebugAcceptance(scan, kind = 'created') {
    if (!scan) return;
    scan.accepted++;
    if (kind === 'updated') scan.updated++;
    else scan.created++;
}

function finishWkwDebugScan(scan, status = null) {
    if (!scan) return;
    scan.finishedAt = Date.now();
    if (status) scan.status = status;
    else if (scan.status === 'running') scan.status = 'finished';
    const state = getWkwDebugState();
    // A scan that finishes after a chat switch must never populate the new chat's panel.
    if (scan.scopeKey !== state.scopeKey) return;
    state.lastExtraction = {
        ...scan,
        rejectionReasons: { ...(scan.rejectionReasons || {}) },
    };
    refreshWkwDebugPanel();
}

function recordWkwDebugEditFailure(trigger, error) {
    const state = getWkwDebugState();
    state.lastEdit = {
        trigger: String(trigger || 'message-change'),
        at: Date.now(),
        summary: 'Reconciliation failed; WKW prompt was cleared. ' + String(error?.message || error || 'Unknown error'),
    };
    refreshWkwDebugPanel();
}

function refreshWkwDebugPanel() {
    if (typeof document === 'undefined') return;
    const state = getWkwDebugState();
    const injectionMeta = document.getElementById('wkw-debug-injection-meta');
    const injectedText = document.getElementById('wkw-debug-injected-text');
    const scanSummary = document.getElementById('wkw-debug-scan-summary');
    const scanReasons = document.getElementById('wkw-debug-scan-reasons');
    const editSummary = document.getElementById('wkw-debug-edit-summary');

    if (injectionMeta) {
        const when = state.lastInjectedAt ? new Date(state.lastInjectedAt).toLocaleString() : 'not recorded';
        const budgetCuts = Object.entries(runtime.lastTierStats || {})
            .filter(([, stat]) => Number(stat?.droppedCount) > 0)
            .map(([tier, stat]) => {
                const categories = Object.entries(stat?.droppedByCategory || {})
                    .map(([category, names]) => `${category}: ${names.length} [${names.slice(0, 10).join(', ')}]`);
                const detail = categories.length ? categories.join('; ')
                    : (stat.droppedNames || []).slice(0, 10).join(', ');
                return `${tier}: ${stat.droppedCount} dropped [${detail}]`;
            });
        injectionMeta.textContent = state.injectionReason + (state.lastInjectedAt ? ' • ' + when : '')
            + (budgetCuts.length ? ' • Prompt budget cuts — ' + budgetCuts.join(' | ') : ' • Prompt budget cuts — none recorded');
    }
    if (injectedText) {
        injectedText.textContent = state.lastInjectedText || '(No WKW prompt text is currently recorded for this chat.)';
    }
    if (scanSummary) {
        const scan = state.lastExtraction;
        scanSummary.textContent = scan
            ? [
                scan.mode, scan.status,
                'accepted ' + scan.accepted,
                'rejected ' + scan.rejected,
                'created ' + scan.created,
                'updated ' + scan.updated,
                'duplicates ' + scan.duplicates,
                'failed batches ' + scan.failedBatches,
            ].join(' • ')
            : 'No WKW extraction has been recorded for this chat.';
    }
    if (scanReasons) {
        const reasons = Object.entries(state.lastExtraction?.rejectionReasons || {})
            .map(([reason, count]) => count + ' × ' + reason);
        scanReasons.textContent = reasons.length ? reasons.join('\n') : 'No rejected items or knowledge events recorded.';
    }
    if (editSummary) {
        const edit = state.lastEdit;
        editSummary.textContent = edit
            ? [edit.trigger, edit.summary, edit.at ? new Date(edit.at).toLocaleString() : ''].filter(Boolean).join(' • ')
            : 'No message edit or source reconciliation recorded for this chat.';
    }
}


const TIER_COLORS = {
    chapters: '#38bdf8',
    pinned: '#facc15',
    recaps: '#34d399',
    states: '#c084fc',
    secrets: '#fb7185',
    wiki: '#fb923c',
};

const TIER_LABELS = {
    recaps: 'Rolling Recaps',
    chapters: 'Chapter Archives',
    wiki: 'Dynamic Wiki',
    states: 'Character States',
    secrets: 'Secrets & Known By',
    pinned: 'Pinned Canon',
};

const PRESET_TEMPLATES = {
    compact: {
        extraction: [
            'Extract ultra-compact factual memory JSON from the transcript.',
            'Characters in chat: {{CHARACTERS}}',
            '{{SIDE_PROMPTS}}',
            'Existing Memory Summary:\n{{EXISTING_MEMORY}}',
            'Transcript:\n{{TRANSCRIPT}}',
            'Return strict JSON with keys: recaps (array of {title,content,actors}), wiki (array of {name,category,aliases,keywords,content,knownBy,facts,segments}), states (array of {character,location,mood,status,inventory,relationships,goals,content}), secrets (array of {title,secret,knownBy,unknownTo,severity,keywords,suspectedBy,falseBeliefs,hidingFrom,facts}), pinned (array of {title,content,category}).',
            'For each Wiki item, read the complete content. Set segments to null for one coherent memory. Only split independent subjects; each segment must contain title, category and an exact verbatim portion of content, and concatenating segment content in order must reproduce the original content exactly. Otherwise use segments:null.',
            'For Wiki and Secrets entries, include facts as an array of {key,value} pairs for explicit, durable claims in the entry. Use stable generic keys for comparable relations (for example affiliation, residence, occupation, identity, relationship, ownership, status); use the same key for the same relation across updates. Do not invent facts or turn unrelated details into contradictions. Omit temporary scene details.',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation. Keep every line terse.',
        ].join('\n\n'),
        merge: [
            'Merge these Rolling Recaps into ONE concise Chapter Archive JSON object.',
            'Existing Recaps:\n{{RECAPS}}',
            'Return JSON: {"chapter":{"title":"...","content":"...","tags":["..."]}}',
        ].join('\n\n'),
        clip: [
            'Extract compact canonical facts from this clip into JSON ({recaps, wiki, states, secrets, pinned}).',
            'For each Wiki item, read the complete content. Set segments to null for one coherent memory. Only split independent subjects; each segment must contain title, category and an exact verbatim portion of content, and concatenating segment content in order must reproduce the original content exactly. Otherwise use segments:null.',
            'For Wiki and Secrets entries, include facts as an array of {key,value} pairs for explicit, durable claims in the entry. Use stable generic keys for comparable relations (for example affiliation, residence, occupation, identity, relationship, ownership, status); use the same key for the same relation across updates. Do not invent facts or turn unrelated details into contradictions. Omit temporary scene details.',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation.',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
    balanced: {
        extraction: [
            'You are the Nexus Memory archivist. Extract clear, accurate long-term memory updates from the new chat messages.',
            'Known Characters: {{CHARACTERS}}',
            'Epistemic Rule: Track who witnessed each fact or secret accurately in knownBy and unknownTo; record suspectedBy, falseBeliefs, and hidingFrom for epistemic isolation.',
            '{{SIDE_PROMPTS}}',
            'Existing Memory:\n{{EXISTING_MEMORY}}',
            'New Transcript:\n{{TRANSCRIPT}}',
            'Respond with valid JSON ONLY: {"recaps":[{"title":"","content":"","actors":[]}],"wiki":[{"name":"","category":"","aliases":[],"keywords":[],"content":"","knownBy":[],"facts":[],"segments":null}],"states":[{"character":"","location":"","mood":"","status":"","inventory":"","relationships":"","goals":"","content":""}],"secrets":[{"title":"","secret":"","knownBy":[],"unknownTo":[],"severity":"medium","keywords":[],"suspectedBy":[],"falseBeliefs":[{"character":"","belief":""}],"hidingFrom":[],"facts":[]}],"pinned":[{"title":"","content":"","category":""}]}',
            'For each Wiki item, read the complete content. Set segments to null for one coherent memory. Only split independent subjects; each segment must contain title, category and an exact verbatim portion of content, and concatenating segment content in order must reproduce the original content exactly. Otherwise use segments:null.',
            'For Wiki and Secrets entries, include facts as an array of {key,value} pairs for explicit, durable claims in the entry. Use stable generic keys for comparable relations (for example affiliation, residence, occupation, identity, relationship, ownership, status); use the same key for the same relation across updates. Do not invent facts or turn unrelated details into contradictions. Omit temporary scene details.',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation.',
        ].join('\n\n'),
        merge: [
            'Condense the following Rolling Recaps into a cohesive Chapter Archive entry preserving key plot turns, promises, and consequences.',
            'Recaps:\n{{RECAPS}}',
            'Return JSON ONLY: {"chapter":{"title":"","content":"","tags":[]}}',
        ].join('\n\n'),
        clip: [
            'Parse the following manual memory clip into structured Nexus Memory JSON ({recaps, wiki, states, secrets, pinned}).',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation.',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
    rich: {
        extraction: [
            'You are a high-precision continuity archivist. Preserve EXACT numbers, quantities, currency, dates, distances, injuries, cooldowns, inventory counts, quotes, and causal chains.',
            'Known Characters: {{CHARACTERS}}',
            'Epistemic Rule: Record exact witnesses in knownBy and excluded parties in unknownTo; record suspectedBy, falseBeliefs, and hidingFrom for epistemic isolation.',
            '{{SIDE_PROMPTS}}',
            'Existing Memory:\n{{EXISTING_MEMORY}}',
            'New Transcript:\n{{TRANSCRIPT}}',
            'Respond with valid JSON ONLY: {"recaps":[{"title":"","content":"","actors":[]}],"wiki":[{"name":"","category":"","aliases":[],"keywords":[],"content":"","knownBy":[],"facts":[],"segments":null}],"states":[{"character":"","location":"","mood":"","status":"","inventory":"","relationships":"","goals":"","content":""}],"secrets":[{"title":"","secret":"","knownBy":[],"unknownTo":[],"severity":"high","keywords":[],"suspectedBy":[],"falseBeliefs":[{"character":"","belief":""}],"hidingFrom":[],"facts":[]}],"pinned":[{"title":"","content":"","category":""}]}',
            'For each Wiki item, read the complete content. Set segments to null for one coherent memory. Only split independent subjects; each segment must contain title, category and an exact verbatim portion of content, and concatenating segment content in order must reproduce the original content exactly. Otherwise use segments:null.',
            'For Wiki and Secrets entries, include facts as an array of {key,value} pairs for explicit, durable claims. Use stable generic relation keys consistently across updates; do not invent facts or treat unrelated details as contradictions.',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation.',
        ].join('\n\n'),
        merge: [
            'Synthesize these Rolling Recaps into a richly detailed Chapter Archive retaining exact numbers, item counts, injuries, debts, oaths, and timeline order.',
            'Recaps:\n{{RECAPS}}',
            'Return JSON ONLY: {"chapter":{"title":"","content":"","tags":[]}}',
        ].join('\n\n'),
        clip: [
            'Extract detailed, exact-number structured memory JSON ({recaps, wiki, states, secrets, pinned}) from this clip.',
            'PINNED CANON: only durable, consequential facts that matter for future story continuity — major revelations or confirmed secrets, lasting character or relationship changes, important promises or irreversible decisions, established world rules and major historical facts.',
            'Do NOT pin: routine actions, temporary events, minor advice/observations/conversations, one-off demonstrations, ordinary scene descriptions, or unconfirmed rumours and speculation.',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
};

function makeDefaultBackend(mode = 'A', temp = 0.2, maxTokens = 1600, extra = {}) {
    return {
        enabled: true,
        mode,
        profileId: '',
        modelOverride: '',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: '',
        apiKeys: '',
        temperature: temp,
        maxTokens,
        cacheSessionKey: '',
        disableThinking: true,
        geminiBlockNone: true,
        ...extra,
    };
}

const DEFAULT_SETTINGS = {
    enabled: true,
    enableInjection: true,
    autoExtract: true,
    autoRunOnAi: true,
    autoRunOnUser: false,
    autoApply: true,
    autoReconcile: true,
    autoMergeChapters: true,
    cacheLockMode: true,
    sharedSceneEpistemic: true,
    knowledgeBoundaries: true,
    includeHidden: false,
    omitHiddenSecrets: true,
    autoHideSummarized: false,
    preserveManualEdits: true,
    skipEmptyBatches: true,
    spoilerGuard: true,
    autoTuneBudgets: true,
    lorebookPerTierMapping: true,
    debugLogging: false,
    canonFactGuard: true,
    strictCanonGrounding: true,
    autoUpdatePinnedCanon: true,
    shortTermKeptMsgs: 8,
    extractionBatchSize: 6,
    chapterMergeThreshold: 5,
    cacheLockHoldTurns: 8,
    lookbackWindowMsgs: 10,
    staticPlacement: 0,
    staticDepth: 12,
    dynamicDepth: 2,
    injectionRole: 0,
    filterWikiByRecentMention: true,
    filterSecretsByPresentChars: true,
    injectionZone: {
        chapters: 'static',
        pinned: 'static',
        recaps: 'dynamic',
        states: 'dynamic',
        secrets: 'dynamic',
        wiki: 'static',
    },
    detailPreset: 'balanced',
    sidePrompts: {
        relationships: true,
        inventory: true,
        quests: true,
        causalChain: true,
        custom: '',
    },
    templates: {
        extraction: PRESET_TEMPLATES.balanced.extraction,
        merge: PRESET_TEMPLATES.balanced.merge,
        clip: PRESET_TEMPLATES.balanced.clip,
    },
    regexStripper: '<think>[\\s\\S]*?<\\/think>\n<thought>[\\s\\S]*?<\\/thought>',
    budgets: {
        chapters: 1400,
        pinned: 900,
        recaps: 1200,
        states: 900,
        secrets: 700,
        wiki: 1200,
    },
    backends: {
        fast: makeDefaultBackend('A', 0.2, 1600),
        heavy: makeDefaultBackend('A', 0.25, 2400),
        clip: makeDefaultBackend('A', 0.15, 1200),
        fallback: makeDefaultBackend('C_ST', 0.2, 1500, { enabled: true }),
    },
    lorebook: {
        enabled: false,
        syncWiki: true,
        syncIndexTimeline: true,
        syncStates: true,
        syncChapters: true,
        syncSecrets: false,
        overwriteExisting: true,
        scanDepth: 4,
        targetName: '<Char> - Nexus Memory',
        perTier: {
            chapters: { constant: false, order: 40, depth: 6, position: 0 },
            pinned: { constant: true, order: 95, depth: 4, position: 0 },
            recaps: { constant: false, order: 60, depth: 4, position: 1 },
            states: { constant: true, order: 80, depth: 2, position: 0 },
            secrets: { constant: false, order: 75, depth: 3, position: 4 },
            wiki: { constant: false, order: 50, depth: 4, position: 1 },
            timeline: { constant: false, order: 35, depth: 6, position: 1 },
        },
    },
};

const WKW_DEFAULT_SETTINGS = {
    enablePromptInjection: true,
    autoExtractOnAi: true,
    autoExtractOnUser: false,
    filterByPresentChars: true,
    hideUnknownFacts: true,
    maxOutputTokens: 1600,
    batchSize: 4,
    lookbackWindow: 8,
    maxTokenBudget: 2000,
    injectionDepth: 2,
    connectionProfileId: '',
};

function deepClone(obj) {
    return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function isPlainObj(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(target, source) {
    const out = isPlainObj(target) ? deepClone(target) : {};
    if (!isPlainObj(source)) return out;
    for (const key of Object.keys(source)) {
        const sv = source[key];
        if (isPlainObj(sv) && isPlainObj(out[key])) {
            out[key] = deepMerge(out[key], sv);
        } else if (sv !== undefined) {
            out[key] = Array.isArray(sv) ? deepClone(sv) : sv;
        }
    }
    return out;
}

function uid(prefix = 'nm') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function estimateTokens(text) {
    if (!text) return 0;
    return Math.ceil(String(text).length / 3.8);
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textContainsTerm(haystackLower, term) {
    const t = String(term || '').trim().toLowerCase();
    if (!t || !haystackLower) return false;
    if (/^[a-z0-9_ ]+$/i.test(t)) {
        try {
            const re = new RegExp(`(^|[^a-z0-9_])${escapeRegex(t)}($|[^a-z0-9_])`, 'i');
            return re.test(haystackLower);
        } catch {
            return haystackLower.includes(t);
        }
    }
    return haystackLower.includes(t);
}

function hashString(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
}

function tokenizeWords(text) {
    return new Set(
        String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter(w => w.length > 2 || /^\d+$/.test(w)),
    );
}

function jaccardSim(a, b) {
    const setA = tokenizeWords(a);
    const setB = tokenizeWords(b);
    if (!setA.size && !setB.size) return 1;
    if (!setA.size || !setB.size) return 0;
    let inter = 0;
    for (const w of setA) {
        if (setB.has(w)) inter++;
    }
    return inter / (setA.size + setB.size - inter);
}

function getByPath(obj, path) {
    return String(path).split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), obj);
}

function setByPath(obj, path, value) {
    const parts = String(path).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        if (!isPlainObj(cur[parts[i]])) cur[parts[i]] = {};
        cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
}

function getActiveContext() {
    try {
        return getContext() || {};
    } catch {
        return {};
    }
}

function getActiveChat() {
    const ctx = getActiveContext();
    return Array.isArray(ctx.chat) ? ctx.chat : (Array.isArray(chat) ? chat : []);
}

function getActiveChatMetadata() {
    const ctx = getActiveContext();
    return isPlainObj(ctx.chatMetadata) ? ctx.chatMetadata : chat_metadata;
}

function getScopedStoryKey() {
    const ctx = getActiveContext();
    const key = buildStoryScopeKey(ctx, getActiveChatMetadata());
    if (!key) throw new Error('Cannot determine a stable SillyTavern chat ID. Scoped memory storage is paused to prevent cross-chat data leakage.');
    return key;
}

async function hydrateImportedIcaAssets(assets, importedRecords = [], sourceStoryKey = '') {
    const settings = getInlineAvatarSettings();
    const plan = planImportedIcaAssignments(settings.characters || {}, assets || []);
    let assigned = 0, failed = 0;
    const recordByName = new Map();
    for (const record of importedRecords || []) {
        if (record?.type !== 'entity' || !record.name) continue;
        recordByName.set(normalizeCharacterMatchKey(record.name), record);
    }
    for (const item of plan.assignments) {
        const asset = item.asset;
        const bytes = asset.data instanceof Uint8Array ? asset.data : new Uint8Array(asset.data || []);
        const path = String(asset.path || asset.filename || asset.url || 'portrait.png');
        const externalUrl = !bytes.length && /^https?:\/\//i.test(String(asset.url || ''));
        if (!bytes.length && !externalUrl) { failed++; continue; }
        let ext = (path.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
        if (ext === 'jpeg') ext = 'jpg';
        if (bytes.length && !ICA_SUPPORTED_IMAGE_EXTS.has(ext)) {
            debugLog('Skipping unsupported imported ICA portrait format:', path);
            failed++;
            continue;
        }
        const char = upsertIcaCharacter(item.characterName);
        if (!char) { failed++; continue; }
        if (sourceStoryKey) {
            const owners = new Set(Array.isArray(char.entry.importedStoryKeys) ? char.entry.importedStoryKeys : []);
            owners.add(sourceStoryKey);
            char.entry.importedStoryKeys = [...owners];
            if (char.created) char.entry.importedOnly = true;
        }
        const sourceEntity = recordByName.get(normalizeCharacterMatchKey(item.characterName));
        if (sourceEntity && Array.isArray(sourceEntity.aliases)) {
            const aliases = new Set(parseCommaList(char.entry.aliases || '').map(normalizeCharacterMatchKey));
            for (const alias of sourceEntity.aliases) {
                const clean = String(alias || '').trim();
                const key = normalizeCharacterMatchKey(clean);
                if (clean && key && !aliases.has(key)) {
                    char.entry.aliases = [char.entry.aliases, clean].filter(Boolean).join(', ');
                    aliases.add(key);
                }
            }
        }
        const slotKey = item.slot === 'alt' ? 'altAvatar' : 'defaultAvatar';
        if (char.entry[slotKey]?.url) continue;
        try {
            const stem = path.split('/').pop().split(/[?#]/)[0].replace(/\.[^.]+$/, '') || item.characterName;
            const uploaded = externalUrl
                ? { ok: true, url: String(asset.url), storageType: 'external-ref', filename: asset.label || stem }
                : await uploadPersistentImage(bytes, ext, stem, item.characterName);
            if (!uploaded?.ok) {
                failed++;
                addPendingZipAsset({
                    filename: stem + '.' + ext, ext, bytes, variant: item.slot,
                    suggestedCharId: char.id, suggestedName: item.characterName,
                    reason: uploaded?.error || 'Imported portrait upload failed',
                });
                continue;
            }
            await assignImageToCharacterSlot(char.id, item.slot, uploaded, { manual: false, confirmOverwrite: false, sourceStoryKey });
            assigned++;
        } catch (error) {
            failed++;
            debugLog('Imported ICA portrait hydration failed:', item.characterName, path, error?.message || error);
        }
    }
    persistInlineAvatarSettings(false);
    renderInlineAvatarManagerUI();
    renderIcaZipTrayUI();
    if (settings.enabled) scheduleIcaReprocess({ force: true });
    return { assigned, failed, skipped: plan.skipped.length };
}

const SEMANTIC_CLASSIFICATION_VERSION = 5;
const SEMANTIC_WIKI_CATEGORIES = [
    'Entity', 'Location', 'Event', 'Faction', 'Rule', 'Schedule & Routine',
    'Culture & Customs', 'Relationship', 'Item & Artifact', 'History',
    'Worldbuilding', 'Magic & Tech', 'Intimate Profile',
];
function normalizeSemanticCategory(rawCategory) {
    const raw = String(rawCategory || '').trim();
    if (!raw) return '';
    const lower = raw.toLowerCase().replace(/\s+/g, ' ');
    const exact = SEMANTIC_WIKI_CATEGORIES.find(c => c.toLowerCase() === lower);
    if (exact) return exact;
    const aliases = {
        character: 'Entity', characters: 'Entity', npc: 'Entity', npcs: 'Entity', person: 'Entity', people: 'Entity', creature: 'Entity', creatures: 'Entity',
        locations: 'Location', place: 'Location', places: 'Location', region: 'Location', setting: 'Worldbuilding',
        events: 'Event', incident: 'Event', factions: 'Faction', organization: 'Faction', organisation: 'Faction', group: 'Faction',
        rules: 'Rule', law: 'Rule', laws: 'Rule', schedule: 'Schedule & Routine', routine: 'Schedule & Routine', routines: 'Schedule & Routine',
        culture: 'Culture & Customs', customs: 'Culture & Customs', relationships: 'Relationship',
        item: 'Item & Artifact', items: 'Item & Artifact', artifact: 'Item & Artifact', artifacts: 'Item & Artifact', artefact: 'Item & Artifact',
        historical: 'History', lore: 'Worldbuilding', world: 'Worldbuilding', general: 'Worldbuilding',
        magic: 'Magic & Tech', tech: 'Magic & Tech', technology: 'Magic & Tech',
        intimate: 'Intimate Profile', 'intimate profiles': 'Intimate Profile', 'private profile': 'Intimate Profile',
    };
    return aliases[lower] || '';
}
function parseSemanticClassificationResponse(raw) {
    const text = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<thought>[\s\S]*?<\/thought>/gi, '')
        .trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/u, '').trim();
    const tryParse = v => { try { return JSON.parse(v); } catch {} try { return JSON.parse(v.replace(/,\s*([}\]])/g, '$1')); } catch { return null; } };
    const direct = tryParse(text);
    if (Array.isArray(direct)) return { records: direct };
    if (direct && typeof direct === 'object') return direct;
    const f = text.indexOf('{'), l = text.lastIndexOf('}');
    if (f >= 0 && l > f) { const o = tryParse(text.slice(f, l + 1)); if (o && typeof o === 'object') return o; }
    const salvaged = salvageJsonArrayByKey(text, 'records');
    return salvaged.length ? { records: salvaged } : null;
}
function semanticRecordText(record) {
    const parts = [], seen = new Set();
    const append = (label, value) => {
        if (value === undefined || value === null || value === '') return;
        const t = typeof value === 'string' ? value.trim() : (typeof value === 'object' ? JSON.stringify(value) : String(value));
        if (!t || seen.has(t)) return;
        seen.add(t);
        parts.push(label ? label + ': ' + t : t);
    };
    for (const f of ['statement', 'content', 'description', 'fact', 'text', 'summary', 'details', 'backstory', 'value',
        'attributes', 'stateType', 'subjectName', 'characterName', 'subject', 'ownerCharacter', 'actors', 'participants',
        'date', 'eventDate', 'location', 'mood', 'status', 'inventory', 'goals', 'relationships', 'entityType']) append(f, record?.[f]);
    if (!parts.length) append('Record title', record?.name || record?.title || record?.label || record?.displayName);
    return parts.join('\n\n') || 'No descriptive content or semantic fields were supplied for this imported record.';
}
async function invokeBackendWithTimeout(roleKey, messages, opts = {}, timeoutMs = 120000) {
    let tid; const controller = typeof AbortController === 'function' ? new AbortController() : null;
    try {
        return await Promise.race([
            invokeBackend(roleKey, messages, { ...opts, ...(controller ? { signal: controller.signal } : {}) }),
            new Promise((_, rej) => { tid = setTimeout(() => { controller?.abort(); rej(new Error(`Semantic classification request timed out after ${Math.round(timeoutMs / 1000)} seconds.`)); }, timeoutMs); }),
        ]);
    } finally { if (tid) clearTimeout(tid); }
}
async function classifyImportedRecordsSemantically(records, { retryUnclassified = false, onProgress = null, storyContext = null } = {}) {
    const source = Array.isArray(records) ? records : [];
    const result = source.map(r => r && typeof r === 'object' ? deepClone(r) : r);
    const pending = [];
    for (let i = 0; i < result.length; i++) {
        const record = result[i];
        if (!record || typeof record !== 'object') continue;
        if (Number(record.semanticClassificationVersion || 0) >= SEMANTIC_CLASSIFICATION_VERSION) continue;
        if (!retryUnclassified && record.semanticClassificationStatus === 'unavailable' && Number(record.semanticClassificationAttemptVersion || 0) >= SEMANTIC_CLASSIFICATION_VERSION) continue;
        const content = semanticRecordText(record);
        if (!content) continue;
        const sourceId = String(record.id || record.source_key || ('record-' + i));
        pending.push({ index: i, record, content, id: sourceId, requestId: sourceId + '::' + i });
    }
    if (!pending.length) return { records: result, classified: 0, failed: 0 };
    const ctx = storyContext && typeof storyContext === 'object' ? storyContext : {};
    const guide = [
        'Return valid JSON only: {"records":[{"id":"...","category":"...","title":"...","segments":null}]}',
        'Allowed categories: ' + SEMANTIC_WIKI_CATEGORIES.join(', ') + '.',
        'Entity: person/character/creature/species. Location: physical place/region/building. Event: discrete occurrence/incident in story timeline. History: retrospective background before the story. Faction: organized group/order/guild. Rule: specific binding law/regulation. Schedule & Routine: recurring timetable/duty. Culture & Customs: traditions/rituals/social norms. Relationship: interpersonal bond/rivalry/kinship. Item & Artifact: distinct object/relic/tool. Magic & Tech: mechanics of magic/spells/technology. Intimate Profile: private character facets (hidden physical traits like scars/birthmarks/anatomy, private romantic/sexual orientation or preferences, personal intimate habits; keep plot secrets in Secrets). Worldbuilding: broad setting/social/economic/geographic systems.',
        'Read the ENTIRE fullContent and use story context. Concise title <= 56 chars. Use segments=null unless multiple genuinely distinct categories appear (verbatim contiguous slices reproducing fullContent). Do not split character profiles.',
        'Shared story context: ' + JSON.stringify({ characterCard: ctx.characterCard || '', openingMessage: ctx.openingMessage || '' }),
    ].join('\n\n');
    let done = 0;
    const report = d => { if (typeof onProgress === 'function') try { onProgress({ ...d, classified: done, failed: 0 }); } catch {} };
    const runPass = async (items, size) => {
        const unresolved = [], totalBatches = Math.ceil(items.length / size);
        for (let off = 0; off < items.length; off += size) {
            const batch = items.slice(off, off + size), bNum = Math.floor(off / size) + 1;
            report({ batch: bNum, totalBatches, completed: done, total: pending.length, status: 'request' });
            const payload = batch.map(it => ({ id: it.requestId, sourceId: it.id, sourceType: String(it.record.type || it.record.recordType || ''), title: String(it.record.name || it.record.title || it.record.label || ''), fullContent: it.content }));
            try {
                const raw = await invokeBackendWithTimeout('heavy', [
                    { role: 'system', content: 'You are a high-precision semantic archivist. Classify by central subject and purpose, never by isolated words or source type.' },
                    { role: 'user', content: guide + '\n\nInput records:\n\n' + JSON.stringify(payload) },
                ], { jsonMode: true, minMaxTokens: 4096 }, 120000);
                const parsed = parseSemanticClassificationResponse(raw);
                if (!Array.isArray(parsed?.records)) throw new Error('No records array');
                const byReq = new Map(), bySrc = new Map(), srcCnt = new Map();
                for (const d of parsed.records) {
                    if (!d || typeof d !== 'object') continue;
                    const k = String(d.id ?? d.requestId ?? '').trim(); if (k) byReq.set(k, d);
                    const sk = String(d.sourceId ?? '').trim(); if (sk && !bySrc.has(sk)) bySrc.set(sk, d);
                }
                for (const it of batch) srcCnt.set(it.id, (srcCnt.get(it.id) || 0) + 1);
                for (let bi = 0; bi < batch.length; bi++) {
                    const it = batch[bi];
                    let dec = byReq.get(it.requestId) || (srcCnt.get(it.id) === 1 ? (byReq.get(it.id) || bySrc.get(it.id)) : null);
                    if (!dec && parsed.records.length === batch.length) dec = parsed.records[bi];
                    const cat = normalizeSemanticCategory(dec?.category);
                    if (!dec || !cat) { unresolved.push(it); continue; }
                    it.record.semanticCategory = cat;
                    if (typeof dec.title === 'string' && dec.title.trim() && dec.title.trim().length <= 56 && dec.title.trim().length < it.content.length * 0.8) it.record.semanticTitle = dec.title.trim();
                    const segs = dec.segments;
                    if (Array.isArray(segs) && segs.length > 1 && segs.every(p => p && typeof p.content === 'string' && typeof p.title === 'string' && p.title.trim() && p.title.trim().length <= 56 && normalizeSemanticCategory(p.category)) && segs.map(p => p.content).join('') === it.content) {
                        it.record.semanticSegments = segs.map(p => ({ title: p.title.trim(), category: normalizeSemanticCategory(p.category), content: p.content }));
                    } else delete it.record.semanticSegments;
                    it.record.semanticClassificationVersion = SEMANTIC_CLASSIFICATION_VERSION;
                    it.record.semanticClassificationAttemptVersion = SEMANTIC_CLASSIFICATION_VERSION;
                    it.record.semanticClassificationStatus = 'complete';
                    done++;
                }
                report({ batch: bNum, totalBatches, completed: done, total: pending.length, status: 'complete' });
            } catch (err) {
                unresolved.push(...batch);
                debugLog('Semantic batch failed (retrying smaller):', err?.message || err);
                report({ batch: bNum, totalBatches, completed: done, total: pending.length, status: 'failed', error: err?.message || String(err) });
            }
        }
        return unresolved;
    };
    let rem = await runPass(pending, 8);
    if (rem.length) rem = await runPass(rem, 3);
    if (rem.length) rem = await runPass(rem, 1);
    for (const it of rem) {
        delete it.record.semanticCategory; delete it.record.semanticTitle; delete it.record.semanticSegments;
        it.record.semanticClassificationAttemptVersion = SEMANTIC_CLASSIFICATION_VERSION;
        it.record.semanticClassificationStatus = 'unavailable';
    }
    return { records: result, classified: done, failed: rem.length };
}
async function hydrateScopedStoryFromIndexedDB() {
    // SillyTavern can boot the extension before a chat is selected. That is an
    // expected idle state, not a storage failure; defer hydration until CHAT_CHANGED.
    let scopeKey;
    try {
        scopeKey = getScopedStoryKey();
    } catch (err) {
        if (/Cannot determine a stable SillyTavern chat ID/.test(err?.message || '')) {
            return { scopeKey: null, migrated: false, hasRecord: false, idle: true };
        }
        throw err;
    }
    const hydrationEpoch = runtime.chatEpoch;
    const meta = getActiveChatMetadata();
    const legacy = {
        memory: isPlainObj(meta[MODULE_NAME]) ? deepClone(meta[MODULE_NAME]) : null,
        wkw: isPlainObj(meta[WKW_MODULE_NAME]) ? deepClone(meta[WKW_MODULE_NAME]) : null,
    };
    const migration = await migrateLegacyStory(scopeKey, legacy);
    if (hydrationEpoch !== runtime.chatEpoch) return { scopeKey, cancelled: true, hasRecord: false };
    const record = migration.record || await loadStoryData(scopeKey);
    if (migration.migrated) {
        debugLog('Migrated or completed V1 chat_metadata migration into scoped IndexedDB:', scopeKey);
    }
    if (record?.memory && isPlainObj(record.memory)) meta[MODULE_NAME] = deepClone(record.memory);
    if (record?.wkw && isPlainObj(record.wkw)) meta[WKW_MODULE_NAME] = deepClone(record.wkw);

    // Heal older imports whose NIF records were persisted but never projected
    // into the V1 arrays consumed by Inspector, Wiki, prompts and token bars.
    const storedImportedRecords = Array.isArray(record?.importedRecords) ? record.importedRecords : [];
    const importedCount = storedImportedRecords.length;
    const memoryBeforeClassification = getChatMemory();
    const legacyWikiForClassification = (Array.isArray(memoryBeforeClassification?.tiers?.wiki) ? memoryBeforeClassification.tiers.wiki : [])
        .filter(entry => entry && typeof entry === 'object' && !entry.manualEdited
            && !entry.importedRecordKey
            && Number(entry.semanticClassificationVersion || 0) < SEMANTIC_CLASSIFICATION_VERSION
            && Number(entry.semanticClassificationAttemptVersion || 0) < SEMANTIC_CLASSIFICATION_VERSION)
        .map(entry => ({
            id: String(entry.id || ''),
            semanticMemoryEntryId: String(entry.id || ''),
            type: 'fact',
            name: String(entry.name || ''),
            statement: String(entry.content || ''),
            ...(entry.category ? { category: entry.category } : {}),
        })).filter(entry => entry.statement.trim());
    const semantic = await classifyImportedRecordsSemantically([...storedImportedRecords, ...legacyWikiForClassification], {
        storyContext: buildSemanticStoryContext(),
    });
    if (hydrationEpoch !== runtime.chatEpoch) return { scopeKey, cancelled: true, hasRecord: Boolean(record) };
    const importedRecords = semantic.records.slice(0, importedCount);
    for (const classified of semantic.records.slice(importedCount)) {
        const target = memoryBeforeClassification.tiers.wiki.find(entry => String(entry?.id || '') === classified.semanticMemoryEntryId);
        if (!target) continue;
        if (classified.semanticClassificationVersion === SEMANTIC_CLASSIFICATION_VERSION) {
            target.semanticCategory = classified.semanticCategory;
            target.semanticTitle = classified.semanticTitle;
            target.semanticSegments = classified.semanticSegments;
            target.semanticClassificationVersion = SEMANTIC_CLASSIFICATION_VERSION;
            target.semanticClassificationAttemptVersion = SEMANTIC_CLASSIFICATION_VERSION;
            target.semanticClassificationStatus = 'complete';
        } else {
            // Never preserve an old heuristic category when semantic analysis is
            // unavailable. Use the neutral bucket rather than falling back to words.
            delete target.semanticCategory;
            delete target.semanticTitle;
            delete target.semanticSegments;
            target.category = 'Worldbuilding';
            target.semanticClassificationAttemptVersion = SEMANTIC_CLASSIFICATION_VERSION;
            target.semanticClassificationStatus = 'unavailable';
        }
    }
    const projection = projectImportedRecords(memoryBeforeClassification, importedRecords);
    if (projection.changed || semantic.classified || semantic.failed) {
        meta[MODULE_NAME] = projection.memory;
        await saveStoryData(scopeKey, {
            memory: projection.memory,
            importedRecords,
            importedProjection: {
                lastProjectedAt: new Date().toISOString(),
                projectedRecordCount: projection.imported,
                movedScenarioEvents: projection.movedEvents,
                healedSecretTitles: projection.healedSecrets,
                healedWikiTitles: projection.healedWikiTitles,
                reclassifiedWikiEntries: projection.reclassifiedWiki,
            },
        });
    }

    // Stored portrait bytes are authoritative for this chat. Bind them to the
    // existing ICA character manager without replacing manually assigned slots.
    if (hydrationEpoch !== runtime.chatEpoch) return { scopeKey, cancelled: true, hasRecord: Boolean(record) };
    await hydrateImportedIcaAssets(record?.icaAssets || [], importedRecords, scopeKey);
    refreshWkwEntryList();
    injectWkwPrompt();
    return { scopeKey, migrated: Boolean(record?.migration?.verified), hasRecord: Boolean(record),
        projectedRecords: projection.imported, alreadyProjectedRecords: projection.alreadyProjected };
}

async function persistScopedMemoryPatch(patch) {
    const scopeKey = getScopedStoryKey();
    const snapshot = {};
    if (Object.prototype.hasOwnProperty.call(patch, 'memory')) snapshot.memory = deepClone(patch.memory);
    if (Object.prototype.hasOwnProperty.call(patch, 'wkw')) snapshot.wkw = deepClone(patch.wkw);
    return await saveStoryData(scopeKey, snapshot);
}

function getActiveExtensionSettings() {
    const ctx = getActiveContext();
    return isPlainObj(ctx.extensionSettings) ? ctx.extensionSettings : extension_settings;
}

function saveActiveSettings() {
    const ctx = getActiveContext();
    if (typeof ctx.saveSettingsDebounced === 'function') {
        ctx.saveSettingsDebounced();
    } else {
        saveSettingsDebounced();
    }
}

function applyExtensionPrompt(key, text, placement, depth, scan, role) {
    const ctx = getActiveContext();
    const fn = typeof ctx.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : setExtensionPrompt;
    fn(key, text, placement, depth, scan, role);
}

function getPromptTypes() {
    const ctx = getActiveContext();
    return ctx.extensionPromptTypes || extension_prompt_types || { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 };
}

function getEventSource() {
    const ctx = getActiveContext();
    return ctx.eventSource || eventSource;
}

function getEventTypes() {
    const ctx = getActiveContext();
    return ctx.eventTypes || event_types;
}

function stripThinkingAndRegex(text) {
    let out = String(text || '');
    const rawPatterns = String(getSettings().regexStripper || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const pat of rawPatterns) {
        try {
            const cleanPat = pat.replace(/^\/(.+)\/[gimuy]*$/, '$1');
            const re = new RegExp(cleanPat, 'gi');
            out = out.replace(re, '');
        } catch (err) {
            debugLog('Invalid stripper regex skipped:', pat, err?.message);
        }
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
}

function isStatusTrackerLine(line) {
    const t = String(line || '').trim();
    if (!t) return false;
    if ((t.match(/\|/g) || []).length >= 2) return true;
    if (/\|/.test(t) && (t.match(/[\p{L}][\p{L}\p{N} _/()'.-]*\s*[:=]\s*[^|;]+/gu) || []).length >= 2) return true;
    const emojiLead = /^\p{Extended_Pictographic}/u.test(t);
    if (emojiLead && (/[|;=]/.test(t) || /:\s*\S/.test(t))) return true;
    if (/^\[[\s\S]*\]$/.test(t) && (/[|;=]/.test(t) || /:\s*\S/.test(t) || /\p{Extended_Pictographic}/u.test(t))) return true;
    return false;
}

function parseStatusKeyValuePairs(blockText) {
    const pairs = [];
    const cleaned = String(blockText || '')
        .replace(/^\s*\[|\]\s*$/g, '')
        .trim();
    if (!cleaned) return pairs;
    const seen = new Set();
    const segments = cleaned.split(/\s*[|;•]\s*/).map(s => s.trim()).filter(Boolean);
    const pairRe = /^([\p{L}][\p{L}\p{N} _/()'.-]{0,48}?)\s*[:=]\s*(.+)$/u;
    for (const rawSeg of segments) {
        const seg = rawSeg.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').trim();
        const m = seg.match(pairRe);
        if (!m) continue;
        const key = m[1].trim();
        const value = m[2].trim();
        if (!key || !value) continue;
        const dedupKey = `${key.toLowerCase()}::${value.toLowerCase()}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        pairs.push({ key, value });
    }
    return pairs;
}

function formatStatusTrackers(parsed) {
    const pairs = Array.isArray(parsed) ? [] : (parsed?.pairs || parsed?.trackers?.pairs || []);
    const tags = Array.isArray(parsed) ? [] : (parsed?.tags || parsed?.trackers?.tags || []);
    const parts = [];
    if (pairs.length) {
        parts.push('Key: Value Pairs:\n' + pairs.map(p => `- ${p.key}: ${p.value}`).join('\n'));
    }
    if (tags.length) {
        parts.push('Standalone Tags:\n' + tags.map(t => `- <${t.tag || 'status'}> ${String(t.content || '').replace(/\s+/g, ' ').trim()}`).join('\n'));
    }
    return parts.join('\n\n');
}

function parseAndStripStatusHeaders(text) {
    const raw = String(text ?? '');
    const tags = [];
    const pairs = [];
    const pairKeys = new Set();
    const tagKeys = new Set();

    const addTag = (tag, content, rawBlock = '') => {
        const body = String(content || '').trim();
        if (!body) return;
        const dedup = `${tag}::${body.toLowerCase()}`;
        if (tagKeys.has(dedup)) return;
        tagKeys.add(dedup);
        tags.push({ tag, content: body, raw: rawBlock || body });
    };

    let working = raw.replace(/<(status|tracker)\b[^>]*>([\s\S]*?)<\/\1>/gi, (match, tag, content) => {
        addTag(String(tag || 'status').toLowerCase(), content, match);
        return '\n';
    });

    const lines = working.split(/\r?\n/);
    const trackerLineIdx = new Set();

    let first = 0;
    while (first < lines.length && !lines[first].trim()) first++;
    let i = first;
    while (i < lines.length) {
        if (!lines[i].trim()) {
            let k = i;
            while (k < lines.length && !lines[k].trim()) k++;
            if (k < lines.length && isStatusTrackerLine(lines[k])) { i = k; continue; }
            break;
        }
        if (isStatusTrackerLine(lines[i])) { trackerLineIdx.add(i); i++; }
        else break;
    }

    let last = lines.length - 1;
    while (last >= 0 && !lines[last].trim()) last--;
    let j = last;
    while (j >= 0) {
        if (!lines[j].trim()) {
            let k = j;
            while (k >= 0 && !lines[k].trim()) k--;
            if (k >= 0 && isStatusTrackerLine(lines[k])) { j = k; continue; }
            break;
        }
        if (isStatusTrackerLine(lines[j])) { trackerLineIdx.add(j); j--; }
        else break;
    }

    const narrativeLines = [];
    for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        if (!trackerLineIdx.has(idx)) {
            narrativeLines.push(line);
            continue;
        }
        const linePairs = parseStatusKeyValuePairs(line);
        if (linePairs.length) {
            for (const p of linePairs) {
                const dedup = `${p.key.toLowerCase()}::${p.value.toLowerCase()}`;
                if (pairKeys.has(dedup)) continue;
                pairKeys.add(dedup);
                pairs.push(p);
            }
        } else {
            const content = line.trim().replace(/^\s*\[|\]\s*$/g, '').trim();
            if (content) addTag('status', content, line.trim());
        }
    }

    const cleanedText = narrativeLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const trackers = { pairs, tags };
    return {
        text: cleanedText,
        cleanedText,
        pairs,
        tags,
        trackers,
        statusTrackers: formatStatusTrackers(trackers),
    };
}

function extractPlayerSheetBlock(description) {
    const raw = String(description || '');
    const marker = /\[Player Character Sheet\]/i.exec(raw);
    if (!marker) return { sheet: '', pairs: [] };
    const start = marker.index + marker[0].length;
    let rest = raw.slice(start).replace(/^\s*\r?\n?/, '');
    const nextHeader = rest.search(/\r?\n\s*\[[A-Za-z][^\]]{0,60}\]\s*(?:\r?\n|$)/);
    if (nextHeader >= 0) rest = rest.slice(0, nextHeader);
    const sheet = rest.trim();
    return { sheet, pairs: parseKeyValueLines(sheet) };
}

function parseKeyValueLines(text) {
    const pairs = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        const m = t.match(/^([^:]{1,48}):\s*(.+)$/);
        if (m) pairs.push({ key: m[1].trim(), value: m[2].trim() });
    }
    return pairs;
}

function readCardField(card, key) {
    if (!card) return '';
    const val = card[key] ?? card.data?.[key];
    return typeof val === 'string' ? val : '';
}

function buildSemanticStoryContext(importedCard = null) {
    const trim = (value, limit) => String(value || '').trim().slice(0, limit);
    const card = isPlainObj(importedCard) ? importedCard : null;
    let characterCard = '';
    if (typeof importedCard === 'string') {
        characterCard = trim(importedCard, 12000);
    } else if (card) {
        const fields = [
            ['Name', readCardField(card, 'name')],
            ['Description', readCardField(card, 'description')],
            ['Personality', readCardField(card, 'personality')],
            ['Scenario', readCardField(card, 'scenario')],
            ['First Message', readCardField(card, 'first_mes') || readCardField(card, 'firstMessage')],
        ].filter(([, value]) => String(value || '').trim());
        characterCard = trim(fields.map(([label, value]) => label + ':\n' + value).join('\n\n'), 12000);
        if (!characterCard) characterCard = trim(JSON.stringify(card), 12000);
    } else {
        const active = extractActiveCardCanon();
        const fields = [
            ['Name', active.name],
            ['Description', active.description],
            ['Personality', active.personality],
            ['Scenario', active.scenario],
        ].filter(([, value]) => String(value || '').trim());
        characterCard = trim(fields.map(([label, value]) => label + ':\n' + value).join('\n\n'), 12000);
    }
    const activeContext = getActiveContext();
    const activeCanon = extractActiveCardCanon();
    const characterCardTitle = trim(readCardField(card, 'title') || activeContext.characterCardTitle || activeContext.character_card_title || '', 180);
    const scenarioTitle = trim(activeContext.scenarioTitle || activeContext.scenario_title
        || activeContext.chatMetadata?.scenarioTitle || activeContext.chatMetadata?.scenario_title || '', 180);
    const workspaceEntities = buildWorkspaceIdentityContext(getChatMemory(), getInlineAvatarSettings());
    const first = getActiveChat().find(message => message
        && typeof (message.mes ?? message.content ?? message.text) === 'string'
        && String(message.mes ?? message.content ?? message.text).trim());
    const openingText = first ? String(first.mes ?? first.content ?? first.text).trim() : '';
    const openingMessage = trim((first?.name ? String(first.name) + ':\n' : '') + openingText, 8000);
    return {
        characterCard, openingMessage,
        character_card_title: characterCardTitle,
        scenario_title: scenarioTitle,
        character_card_identity: trim(readCardField(card, 'name') || activeCanon.name, 180),
        workspaceEntities,
    };
}

function extractActiveCardCanon() {
    const ctx = getActiveContext();
    let card = null;
    const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
    if (chars.length) {
        const idx = Number(ctx.characterId ?? ctx.chid ?? 0);
        if (Number.isFinite(idx) && chars[idx]) card = chars[idx];
        if (!card && ctx.name2) card = chars.find(c => c?.name === ctx.name2) || null;
    }
    if (!card && isPlainObj(ctx.card)) card = ctx.card;
    if (!card && isPlainObj(ctx.character)) card = ctx.character;

    const description = readCardField(card, 'description');
    const personality = readCardField(card, 'personality');
    const scenario = readCardField(card, 'scenario');
    const playerInfo = extractPlayerSheetBlock(description);
    return {
        name: readCardField(card, 'name') || ctx.name2 || '',
        description,
        personality,
        scenario,
        playerSheet: playerInfo.sheet,
        playerSheetPairs: playerInfo.pairs,
        hasCard: Boolean(card),
        hasPlayerSheet: Boolean(playerInfo.sheet),
    };
}

function getPlayerSheetField(pairs, keys) {
    const wanted = keys.map(k => k.toLowerCase());
    const hit = (pairs || []).find(p => wanted.includes(String(p.key || '').toLowerCase()));
    return hit ? hit.value : '';
}

function seedInitialCanonFromActiveCard(mem = null) {
    const m = mem && isPlainObj(mem) ? mem : getChatMemory();
    if (!isPlainObj(m.tiers) || m.initialCanonSeeded === true) return false;
    if (Number(m.lastProcessedMsgIdx ?? -1) >= 0) return false;
    const canon = extractActiveCardCanon();
    if (!canon.hasCard && !canon.hasPlayerSheet) return false;

    let changed = false;
    const playerName = getPlayerSheetField(canon.playerSheetPairs, ['name', 'character', 'player', 'persona', 'mc'])
        || getActiveContext().name1
        || 'Player';

    if (canon.playerSheet && !m.tiers.states.length) {
        const pairs = canon.playerSheetPairs || [];
        const content = pairs.length
            ? pairs.map(p => `${p.key}: ${p.value}`).join(' | ')
            : canon.playerSheet;
        m.tiers.states.push({
            id: uid('sta'),
            character: playerName,
            location: getPlayerSheetField(pairs, ['location', 'place', 'setting', 'where']),
            mood: getPlayerSheetField(pairs, ['mood', 'emotion', 'demeanor', 'attitude']),
            status: getPlayerSheetField(pairs, ['status', 'condition', 'health', 'hp', 'rank', 'class', 'tier']),
            inventory: getPlayerSheetField(pairs, ['inventory', 'items', 'gear', 'equipment', 'belongings', 'gold', 'money', 'currency']),
            relationships: getPlayerSheetField(pairs, ['relationship', 'relationships', 'allies', 'bond', 'bonds', 'family']),
            goals: getPlayerSheetField(pairs, ['goal', 'goals', 'objective', 'objectives', 'motivation', 'ambition', 'quest']),
            content,
            msgIndex: -1,
            timestamp: Date.now(),
            pinned: false,
            manualEdited: true,
        });
        changed = true;
    }

    if (canon.playerSheet && !m.tiers.pinned.some(p => String(p?.category || '').toLowerCase() === 'player canon')) {
        m.tiers.pinned.push({
            id: uid('pin'),
            title: `${playerName} — Player Canon`,
            content: canon.playerSheet,
            category: 'Player Canon',
            msgIndex: -1,
            timestamp: Date.now(),
            pinned: true,
            manualEdited: true,
        });
        changed = true;
    }

    const cardParts = [];
    if (canon.description) cardParts.push(canon.description);
    if (canon.personality) cardParts.push(`Personality: ${canon.personality}`);
    if (canon.scenario) cardParts.push(`Scenario: ${canon.scenario}`);
    if (cardParts.length && !m.tiers.pinned.some(p => String(p?.category || '').toLowerCase() === 'character canon')) {
        m.tiers.pinned.push({
            id: uid('pin'),
            title: `${canon.name || 'Active Character'} — Card Canon`,
            content: cardParts.join('\n'),
            category: 'Character Canon',
            msgIndex: -1,
            timestamp: Date.now(),
            pinned: true,
            manualEdited: true,
        });
        changed = true;
    }
    return changed;
}

function dedupeFactPairs(pairs) {
    const seen = new Set();
    return (Array.isArray(pairs) ? pairs : []).filter(pair => {
        if (!isPlainObj(pair) || typeof pair.key !== 'string' || typeof pair.value !== 'string') return true;
        const key = normalizeFactKey(pair.key);
        const value = normalizeFactValue(pair.value);
        if (!key || !value) return true;
        const identity = `${key}::${value}`;
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
    });
}

function extractFactPairs(text) {
    const out = [];
    const re = /(?:^|[\n|;•])\s*([\p{L}][\p{L}\p{N} _/()'.-]{0,48}?)\s*[:=]\s*([^|\n;•]+)/gu;
    let m;
    const raw = String(text || '');
    while ((m = re.exec(raw)) !== null) {
        const key = m[1].trim();
        const value = m[2].trim();
        if (key && value) out.push({ key, value });
    }
    return dedupeFactPairs(out);
}

// Safely hydrate reconciliation facts from legacy entries without rewriting their
// original prose. Only explicit key/value lines are promoted; inferred natural-language
// claims are deliberately left untouched.
function hydrateLegacyFactMetadata(tier, entry) {
    if (!['wiki', 'secrets'].includes(tier) || !isPlainObj(entry)) return entry;
    const text = String(tier === 'secrets' ? (entry.secret || '') : (entry.content || ''));
    const parsed = extractFactPairs(text).filter(pair => {
        const key = normalizeFactKey(pair.key);
        // These are knowledge/protection metadata, not propositions about the subject.
        return !['knownby', 'unknownto', 'suspectedby', 'hidingfrom', 'falsebeliefs',
            'severity', 'keywords', 'aliases', 'category', 'segments'].includes(key);
    });
    if (!parsed.length) return entry;
    if (!Array.isArray(entry.facts)) entry.facts = [];
    entry.facts = dedupeFactPairs([...entry.facts, ...parsed]);
    return entry;
}

// Generic relation aliases only. Keep ambiguous concepts separate and preserve
// the original key text in stored/displayed facts.
const FACT_KEY_ALIASES = {
    home: 'residence',
    dwelling: 'residence',
    placeofresidence: 'residence',
    job: 'occupation',
    profession: 'occupation',
    birthdate: 'dateofbirth',
    placeofbirth: 'birthplace',
    haircolour: 'haircolor',
    eyecolour: 'eyecolor',
    givenname: 'firstname',
    firstgivenname: 'firstname',
    surname: 'lastname',
    familyname: 'lastname',
};

function normalizeFactKey(key) {
    const normalized = String(key || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    return Object.prototype.hasOwnProperty.call(FACT_KEY_ALIASES, normalized)
        ? FACT_KEY_ALIASES[normalized]
        : normalized;
}

function normalizeFactValue(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/[\u2018\u2019\u201c\u201d]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[\[(]+|[\]).,;:!?]+$/g, '')
        .trim();
}

function factValuesConflict(a, b) {
    const na = normalizeFactValue(a);
    const nb = normalizeFactValue(b);
    if (!na || !nb) return false;

    const stripNeg = value => value.replace(/^(?:not|no|never|without)\s+/, '');
    const sa = stripNeg(na);
    const sb = stripNeg(nb);
    const aNegated = sa !== na;
    const bNegated = sb !== nb;
    const sameUnderlyingClaim = sa === sb || sa.includes(sb) || sb.includes(sa);

    // Check polarity before the containment shortcut: "not wounded" contains
    // "wounded", but the two statements assert opposite things.
    if (aNegated !== bNegated && sameUnderlyingClaim) return true;

    if (na === nb || na.includes(nb) || nb.includes(na)) return false;
    if ((aNegated || bNegated) && sameUnderlyingClaim) return true;
    return true;
}

// Reconciliation compares values only when both entries explicitly identify the
// same fact key. Different keys are complementary details, not contradictions.
// Unstructured prose is deliberately treated as insufficient evidence of a conflict.
function reconcileFactPairsConflict(existingText, candidateText, existingFacts = [], candidateFacts = []) {
    const normalizePairs = facts => dedupeFactPairs((Array.isArray(facts) ? facts : [])
        .filter(fact => isPlainObj(fact) && typeof fact.key === 'string' && typeof fact.value === 'string')
        .map(fact => ({ key: fact.key.trim(), value: fact.value.trim() }))
        .filter(fact => fact.key && fact.value));
    const existingPairs = [...extractFactPairs(existingText), ...normalizePairs(existingFacts)];
    const candidatePairs = [...extractFactPairs(candidateText), ...normalizePairs(candidateFacts)];
    if (!existingPairs.length || !candidatePairs.length) return false;

    const existingByKey = new Map();
    for (const pair of existingPairs) {
        const key = normalizeFactKey(pair.key);
        if (!key) continue;
        if (!existingByKey.has(key)) existingByKey.set(key, []);
        existingByKey.get(key).push(pair.value);
    }

    for (const candidate of candidatePairs) {
        const key = normalizeFactKey(candidate.key);
        if (!key || !existingByKey.has(key)) continue;
        for (const previousValue of existingByKey.get(key)) {
            if (factValuesConflict(previousValue, candidate.value)) return true;
        }
    }
    return false;
}

function validateAgainstPinnedCanon(item, mem = null) {
    const s = getSettings();
    if (s.canonFactGuard === false) return { ok: true, conflicts: [], disabled: true };
    const tier = item?.tier;
    if (!['recaps', 'states', 'secrets'].includes(tier)) return { ok: true, conflicts: [] };
    const m = isPlainObj(mem) ? mem : getChatMemory();
    if (!isPlainObj(m?.tiers)) return { ok: true, conflicts: [] };

    const candidateParts = [item?.title || '', item?.content || ''];
    if (tier === 'states' && isPlainObj(item?.meta)) {
        for (const key of ['location', 'mood', 'status', 'inventory', 'relationships', 'goals']) {
            if (item.meta[key]) candidateParts.push(`${key}: ${item.meta[key]}`);
        }
    }
    if (tier === 'secrets' && isPlainObj(item?.meta)) {
        if (item.meta.secret) candidateParts.push(`Secret: ${item.meta.secret}`);
    }
    if (Array.isArray(item?.meta?.facts)) {
        for (const fact of item.meta.facts) {
            if (isPlainObj(fact) && typeof fact.key === 'string' && typeof fact.value === 'string') candidateParts.push(`${fact.key}: ${fact.value}`);
        }
    }
    const candidatePairs = extractFactPairs(candidateParts.filter(Boolean).join('\n'));
    if (!candidatePairs.length) return { ok: true, conflicts: [] };

    const candSubject = String(item?.meta?.character || item?.meta?.name || item?.title || '').trim().toLowerCase();
    const canonFacts = [];
    const seen = new Set();
    const addFacts = (text, source, subject = '') => {
        for (const p of extractFactPairs(text)) {
            const k = normalizeFactKey(p.key);
            if (!k) continue;
            const dedup = `${k}::${normalizeFactValue(p.value)}::${source}`;
            if (seen.has(dedup)) continue;
            seen.add(dedup);
            canonFacts.push({ ...p, source, subject: String(subject || '').trim().toLowerCase() });
        }
    };

    for (const p of (m.tiers.pinned || [])) {
        if (!p) continue;
        addFacts(`${p.title || ''}: ${p.content || ''}\n${p.content || ''}`, `Pinned: ${p.title || 'Canon'}`, '');
    }

    for (const [tierKey, entries] of Object.entries(m.tiers)) {
        if (tierKey === 'pinned' || !Array.isArray(entries)) continue;
        for (const entry of entries) {
            if (!entry) continue;
            if (item?.existingId && entry.id === item.existingId) continue;
            if (!entry.manualEdited && !entry.pinned) continue;
            const subject = tierKey === 'states'
                ? entry.character
                : tierKey === 'wiki'
                    ? entry.name
                    : entry.title;
            const body = `${entry.title || entry.name || entry.character || ''}: ${entry.content || entry.secret || ''}`;
            addFacts(body, `${tierKey}: ${getEntryTitle(tierKey, entry)}`, subject || '');
        }
    }

    const canon = extractActiveCardCanon();
    if (canon.description) addFacts(canon.description, 'Active Card Description', canon.name || '');
    if (canon.personality) addFacts(`Personality: ${canon.personality}`, 'Active Card Personality', canon.name || '');
    if (canon.scenario) addFacts(`Scenario: ${canon.scenario}`, 'Active Card Scenario', canon.name || '');
    if (canon.playerSheet) {
        const playerName = getPlayerSheetField(canon.playerSheetPairs, ['name', 'character', 'player', 'persona', 'mc'])
            || getActiveContext().name1
            || '';
        addFacts(canon.playerSheet, 'Player Character Sheet', playerName);
    }

    const conflicts = [];
    for (const cand of candidatePairs) {
        const nk = normalizeFactKey(cand.key);
        for (const canonFact of canonFacts) {
            if (normalizeFactKey(canonFact.key) !== nk) continue;
            if (canonFact.subject && candSubject && canonFact.subject !== candSubject) continue;
            if (!factValuesConflict(cand.value, canonFact.value)) continue;
            conflicts.push({
                key: cand.key,
                candidateValue: cand.value,
                canonValue: canonFact.value,
                source: canonFact.source,
                subject: canonFact.subject || '',
            });
        }
        if (conflicts.length >= 12) break;
    }
    return { ok: conflicts.length === 0, conflicts };
}

function debugLog(...args) {
    try {
        if (getActiveExtensionSettings()?.[MODULE_NAME]?.debugLogging) {
            console.log('[NexusMemory]', ...args);
        }
    } catch { /* ignore */ }
}

function notifyToast(level, msg) {
    try {
        const t = globalThis.toastr;
        if (t && typeof t[level] === 'function') {
            t[level](String(msg || ''), 'Nexus Memory');
        }
    } catch { /* ignore */ }
}

function showSuccessBanner(msg, { toast = false } = {}) {
    const banner = document.getElementById('nm-success-banner');
    const txt = document.getElementById('nm-success-text');
    if (banner && txt) {
        txt.textContent = msg;
        banner.style.display = 'flex';
        clearTimeout(banner._timer);
        banner._timer = setTimeout(() => { banner.style.display = 'none'; }, 3500);
    }
    if (toast) notifyToast('success', msg);
}

function showErrorBanner(msg, { toast = false } = {}) {
    runtime.lastError = String(msg || 'Unknown error');
    const banner = document.getElementById('nm-error-banner');
    const txt = document.getElementById('nm-error-text');
    if (banner && txt) {
        txt.textContent = runtime.lastError;
        banner.style.display = 'flex';
    }
    updateStatusPill();
    if (toast) notifyToast('error', runtime.lastError);
}

function clearErrorBanner() {
    runtime.lastError = '';
    const banner = document.getElementById('nm-error-banner');
    if (banner) banner.style.display = 'none';
    updateStatusPill();
}

function readLocalBackup() {
    try {
        const raw = localStorage.getItem(LS_BACKUP_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

function writeLocalBackup(data) {
    try {
        localStorage.setItem(LS_BACKUP_KEY, JSON.stringify(data));
    } catch (err) {
        debugLog('localStorage backup write failed:', err?.message);
    }
}

function hydrateSettings() {
    const extSettings = getActiveExtensionSettings();
    const existing = extSettings[MODULE_NAME];
    const backup = readLocalBackup();
    const baseWithBackup = deepMerge(DEFAULT_SETTINGS, isPlainObj(backup) ? backup : {});
    const merged = deepMerge(baseWithBackup, isPlainObj(existing) ? existing : {});
    extSettings[MODULE_NAME] = merged;
    writeLocalBackup(merged);
    return merged;
}

function getSettings() {
    const extSettings = getActiveExtensionSettings();
    if (!isPlainObj(extSettings[MODULE_NAME])) {
        return hydrateSettings();
    }
    return extSettings[MODULE_NAME];
}

async function persistSettings(forceAll = false) {
    const settings = getSettings();
    getActiveExtensionSettings()[MODULE_NAME] = settings;
    writeLocalBackup(settings);
    saveActiveSettings();
    if (forceAll) {
        try {
            if (buildStoryScopeKey(getActiveContext(), getActiveChatMetadata())) {
                await persistScopedMemoryPatch({ memory: getChatMemory() });
            }
        } catch (err) {
            debugLog('Scoped memory save warning:', err?.message);
            throw err;
        }
        showSuccessBanner('Settings Saved!');
    }
}

function toSafeInt(value, fallback, min = -Infinity, max = Infinity) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}

function hydrateWkwSettings() {
    const extSettings = getActiveExtensionSettings();
    const existing = extSettings[WKW_MODULE_NAME];
    const merged = deepMerge(deepMerge(WKW_DEFAULT_SETTINGS, {}), isPlainObj(existing) ? existing : {});
    merged.maxOutputTokens = toSafeInt(merged.maxOutputTokens, WKW_DEFAULT_SETTINGS.maxOutputTokens, 64, 65536);
    merged.batchSize = toSafeInt(merged.batchSize, WKW_DEFAULT_SETTINGS.batchSize, 1, 100);
    merged.lookbackWindow = toSafeInt(merged.lookbackWindow, WKW_DEFAULT_SETTINGS.lookbackWindow, 1, 10000);
    merged.maxTokenBudget = toSafeInt(merged.maxTokenBudget, WKW_DEFAULT_SETTINGS.maxTokenBudget, 0, 200000);
    merged.injectionDepth = toSafeInt(merged.injectionDepth, WKW_DEFAULT_SETTINGS.injectionDepth, 0, 99);
    extSettings[WKW_MODULE_NAME] = merged;
    return merged;
}

function getWkwSettings() {
    const extSettings = getActiveExtensionSettings();
    return isPlainObj(extSettings[WKW_MODULE_NAME]) ? extSettings[WKW_MODULE_NAME] : hydrateWkwSettings();
}

function persistWkwSettings(showMsg = false) {
    const s = getWkwSettings();
    getActiveExtensionSettings()[WKW_MODULE_NAME] = s;
    saveActiveSettings();
    if (showMsg) setWkwStatus('Settings saved.', false);
}

function setWkwStatus(msg, isError = false) {
    wkwRuntime.statusText = String(msg || '');
    wkwRuntime.lastError = isError ? String(msg || '') : '';
    const pill = document.getElementById('wkw-status-pill');
    if (pill) {
        pill.classList.remove('is-error');
        pill.textContent = isError ? `Error • ${wkwRuntime.lastError.slice(0, 90)}` : (wkwRuntime.statusText || 'Idle');
        if (isError) pill.classList.add('is-error');
    }
    const errorBanner = document.getElementById('wkw-error-banner');
    const errorText = document.getElementById('wkw-error-text');
    if (errorBanner) {
        if (isError) {
            if (errorText) errorText.textContent = wkwRuntime.lastError;
            errorBanner.style.display = 'flex';
        } else {
            errorBanner.style.display = 'none';
        }
    }
    const successBanner = document.getElementById('wkw-success-banner');
    if (successBanner) successBanner.style.display = 'none';
}

function clearWkwStatus() {
    wkwRuntime.statusText = 'Idle';
    wkwRuntime.lastError = '';
    const pill = document.getElementById('wkw-status-pill');
    if (pill) { pill.textContent = 'Idle'; pill.classList.remove('is-error'); }
    const errorBanner = document.getElementById('wkw-error-banner');
    if (errorBanner) errorBanner.style.display = 'none';
    const successBanner = document.getElementById('wkw-success-banner');
    if (successBanner) successBanner.style.display = 'none';
}

function getDefaultChatMemory() {
    return {
        version: 1,
        initialCanonSeeded: false,
        lastProcessedMsgIdx: -1,
        lastProcessedMsgHash: 'empty',
        lastContentHash: 'empty',
        tiers: {
            recaps: [],
            chapters: [],
            wiki: [],
            states: [],
            secrets: [],
            pinned: [],
        },
        cacheLock: {
            snapshotText: '',
            snapshotHash: '',
            settingsSig: '',
            turnsRemaining: 0,
            hits: 0,
            lockedAtMsgIdx: -1,
        },
        checkpoints: [],
        stats: { done: 0, skip: 0, dedup: 0 },
    };
}

function normalizeName(name) {
    return String(name || '').trim().toLowerCase();
}

function dedupeNames(arr) {
    const seen = new Set();
    const out = [];
    for (const n of arr) {
        const nn = String(n || '').trim();
        if (!nn) continue;
        const key = normalizeName(nn);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(nn);
    }
    return out;
}

function separateKnownUnknown(knownBy, unknownTo) {
    const kb = dedupeNames(knownBy || []);
    const ut = dedupeNames(unknownTo || []);
    const kbLower = new Set(kb.map(normalizeName));
    const utClean = ut.filter(n => !kbLower.has(normalizeName(n)));
    return { knownBy: kb, unknownTo: utClean };
}

function separateWkwKnowledgeStates(knownBy, suspectedBy, unknownTo) {
    const known = dedupeNames(knownBy || []);
    const unknown = dedupeNames(unknownTo || []).filter(name =>
        !known.some(value => normalizeName(value) === normalizeName(name)));
    const occupied = new Set([...known, ...unknown].map(normalizeName));
    const suspected = dedupeNames(suspectedBy || []).filter(name => !occupied.has(normalizeName(name)));
    return { knownBy: known, suspectedBy: suspected, unknownTo: unknown };
}

function getDefaultWkwChatData() {
    return {
        lastProcessedMsgIdx: -1,
        lastProcessedMsgHash: 'empty',
        items: [],
        manualPresentNow: [],
    };
}

function normalizeWkwSourceText(value) {
    return String(value || '')
        .normalize('NFKC')
        .replace(/\r\n?/g, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]*>/g, ' ')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s{0,3}>\s?/gm, '')
        .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
        .replace(/(?:\*\*|__|~~|`{1,3})/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase();
}

function buildWkwSourceRef(message, messageIndex, activeChat = null) {
    if (!message || message.is_system) return null;
    const normalizedText = normalizeWkwSourceText(message.mes);
    if (!normalizedText) return null;
    const textHash = hashString(normalizedText);
    const speaker = String(message.name || (message.is_user ? 'User' : 'Char'));
    const isUser = Boolean(message.is_user);
    // Ignore mutable timestamps/header metadata, but retain speaker attribution.
    // An occurrence ordinal keeps repeated identical messages distinct without
    // making unrelated insertions or formatting-only edits change their keys.
    let occurrence = 0;
    if (Array.isArray(activeChat)) {
        for (let index = 0; index < Math.min(Number(messageIndex) || 0, activeChat.length); index++) {
            const previous = activeChat[index];
            if (!previous || previous.is_system) continue;
            if (String(previous.name || (previous.is_user ? 'User' : 'Char')) !== speaker) continue;
            if (Boolean(previous.is_user) !== isUser) continue;
            if (normalizeWkwSourceText(previous.mes) === normalizedText) occurrence++;
        }
    }
    const identity = JSON.stringify([speaker, isUser, textHash, occurrence]);
    return { key: hashString(identity), sourceMsgIdx: Number(messageIndex), textHash };
}

function getWkwSourceRefsForItem(item, batch, activeChat) {
    const raw = Array.isArray(item?.sourceMsgIdx) ? item.sourceMsgIdx : (item?.sourceMsgIdx !== undefined ? [item.sourceMsgIdx] : []);
    const refs = [], seen = new Set();
    for (const value of raw) {
        const oneBased = Number(value);
        if (!Number.isInteger(oneBased) || oneBased < 1) continue;
        const idx = oneBased - 1;
        if (!batch.some(message => message.idx === idx) || seen.has(idx)) continue;
        const ref = buildWkwSourceRef(activeChat[idx], idx, activeChat);
        if (ref) { refs.push(ref); seen.add(idx); }
    }
    return refs;
}

function normalizeWkwKnowledgeForRoster(item, batch, activeChat, allChars) {
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    const evidenceWindow = Array.isArray(batch) ? batch : [];
    const hasKnowledgeEvents = Array.isArray(item?.knowledgeEvents);
    const events = hasKnowledgeEvents ? item.knowledgeEvents : [];
    const applied = applyWkwKnowledgeEvents([], events, roster, evidenceWindow);
    // Backward compatibility: retain old Known By assertions as explicitly
    // unverified legacy claims; never promote an old roster complement to "unknown".
    const ledger = hasKnowledgeEvents
        ? applied.ledger
        : normalizeWkwKnowledgeLedger(item, roster);
    const knownBy = ledger.filter(entry => entry.state === 'known').map(entry => entry.character);
    const suspectedBy = ledger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
    const unknownTo = ledger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
    const uncertain = ledger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
    const allSourceIndexes = [
        ...(Array.isArray(item?.sourceMsgIdx) ? item.sourceMsgIdx : (item?.sourceMsgIdx !== undefined ? [item.sourceMsgIdx] : [])),
        ...events.flatMap(event => Array.isArray(event?.sourceMsgIdx) ? event.sourceMsgIdx : []),
    ];
    const refsItem = { ...item, sourceMsgIdx: [...new Set(allSourceIndexes)] };
    return {
        knownBy,
        suspectedBy,
        unknownTo,
        uncertain,
        knowledgeLedger: ledger,
        sourceMsgRefs: getWkwSourceRefsForItem(refsItem, batch, activeChat),
        rejectedKnowledgeEvents: applied.rejected,
    };
}

// WKW v2 epistemic ledger primitives. Pure helpers validate evidence and
// preserve uncertainty without attempting to parse every possible sentence form.
const WKW_KNOWLEDGE_STATES = new Set(['known', 'suspected', 'unknown', 'uncertain']);

function resolveWkwRosterName(value, roster) {
    const key = normalizeName(value);
    if (!key) return null;
    const exact = roster.find(name => normalizeName(name) === key);
    if (exact) return exact;
    const partial = roster.filter(name => normalizeName(name).startsWith(key + ' '));
    return partial.length === 1 ? partial[0] : null;
}

function normalizeWkwKnowledgeLedger(item, allChars) {
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    const rawLedger = Array.isArray(item?.knowledgeLedger) ? item.knowledgeLedger : [];
    const rawKnown = Array.isArray(item?.knownBy) ? item.knownBy
        : (typeof item?.knownBy === 'string' ? item.knownBy.split(/[,;]/) : []);
    const rawUnknown = Array.isArray(item?.unknownTo) ? item.unknownTo
        : (typeof item?.unknownTo === 'string' ? item.unknownTo.split(/[,;]/) : []);
    const rawSuspected = Array.isArray(item?.suspectedBy) ? item.suspectedBy
        : (typeof item?.suspectedBy === 'string' ? item.suspectedBy.split(/[,;]/) : []);
    const legacyKnown = new Set(rawKnown.map(value => resolveWkwRosterName(value, roster)).filter(Boolean).map(normalizeName));
    const legacyUnknown = new Set(rawUnknown.map(value => resolveWkwRosterName(value, roster)).filter(Boolean).map(normalizeName));
    const legacySuspected = new Set(rawSuspected.map(value => resolveWkwRosterName(value, roster)).filter(Boolean).map(normalizeName));
    const manual = Boolean(item?.manualEdited);
    return roster.map(character => {
        const key = normalizeName(character);
        const matches = rawLedger.filter(entry => isPlainObj(entry)
            && normalizeName(resolveWkwRosterName(entry.character, roster) || '') === key);
        const latest = matches[matches.length - 1];
        if (latest && WKW_KNOWLEDGE_STATES.has(latest.state)) {
            return {
                character, state: latest.state,
                method: String(latest.method || 'unclassified'),
                confidence: Math.max(0, Math.min(1, Number(latest.confidence ?? 0.5))),
                rationale: String(latest.rationale || ''),
                evidence: Array.isArray(latest.evidence) ? deepClone(latest.evidence) : [],
                history: Array.isArray(latest.history) ? deepClone(latest.history) : [],
                provenance: String(latest.provenance || 'ledger'),
                ...(latest.legacyClaim ? { legacyClaim: String(latest.legacyClaim) } : {}),
            };
        }
        if (legacyKnown.has(key)) {
            return {
                character, state: manual ? 'known' : 'uncertain',
                method: manual ? 'manual-assertion' : 'legacy-unverified',
                confidence: manual ? 1 : 0.25,
                rationale: manual ? 'Preserved from a manual WKW assertion.' : 'Legacy Known By claim retained, but its source evidence has not been verified.',
                evidence: [], history: [],
                provenance: manual ? 'manual-legacy' : 'legacy-unverified',
                ...(!manual ? { legacyClaim: 'known' } : {}),
            };
        }
        if (manual && legacyUnknown.has(key)) {
            return {
                character, state: 'unknown', method: 'manual-assertion', confidence: 1,
                rationale: 'Preserved from a manual WKW Unknown To assertion.',
                evidence: [], history: [], provenance: 'manual-legacy',
            };
        }
        if (manual && legacySuspected.has(key)) {
            return {
                character, state: 'suspected', method: 'manual-assertion', confidence: 1,
                rationale: 'Preserved from a manual WKW Suspected By assertion.',
                evidence: [], history: [], provenance: 'manual-legacy',
            };
        }
        const legacyClaim = legacyUnknown.has(key) ? 'unknown' : (legacySuspected.has(key) ? 'suspected' : '');
        return {
            character, state: 'uncertain', method: 'unassessed', confidence: 0,
            rationale: legacyClaim
                ? `Legacy ${legacyClaim} claim retained without verified source evidence.`
                : 'No validated knowledge evidence is recorded for this character.',
            evidence: [], history: [],
            provenance: legacyClaim === 'unknown' ? 'legacy-complement'
                : (legacyClaim ? 'legacy-unverified' : 'unassessed'),
            ...(legacyClaim ? { legacyClaim } : {}),
        };
    });
}

function validateWkwKnowledgeEvent(event, allChars, evidenceWindow) {
    if (!isPlainObj(event)) return { valid: false, reason: 'Knowledge event must be an object.' };
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    const character = resolveWkwRosterName(event.character, roster);
    if (!character) return { valid: false, reason: 'Knowledge event character is not in the canonical story roster.' };
    const state = String(event.state || '').toLowerCase();
    if (!WKW_KNOWLEDGE_STATES.has(state)) return { valid: false, reason: 'Knowledge event has an unsupported state.' };
    const sourceMap = new Map();
    for (const message of (Array.isArray(evidenceWindow) ? evidenceWindow : [])) {
        if (!message || !Number.isInteger(Number(message.idx))) continue;
        const index = Number(message.idx) + 1;
        sourceMap.set(index, String(message.mes ?? message.text ?? ''));
    }
    const rawRefs = Array.isArray(event.sourceMsgIdx) ? event.sourceMsgIdx : [];
    const refs = [...new Set(rawRefs.map(Number))];
    if (!refs.length || refs.some(index => !Number.isInteger(index) || !sourceMap.has(index))) {
        return { valid: false, reason: 'Knowledge event must cite at least one valid source message index.' };
    }
    const evidenceQuote = String(event.evidenceQuote || '').replace(/\s+/g, ' ').trim();
    if (!evidenceQuote) return { valid: false, reason: 'Knowledge event must include a verbatim evidence quote.' };
    const quoteKey = evidenceQuote.toLocaleLowerCase();
    const quoteSupported = refs.some(index => sourceMap.get(index).replace(/\s+/g, ' ').toLocaleLowerCase().includes(quoteKey));
    if (!quoteSupported) return { valid: false, reason: 'Knowledge event evidence quote does not appear in its cited source messages.' };
    const confidence = Number(event.confidence ?? 0.5);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        return { valid: false, reason: 'Knowledge event confidence must be between 0 and 1.' };
    }
    return {
        valid: true,
        event: {
            character, state,
            method: String(event.method || 'unclassified').trim() || 'unclassified',
            confidence,
            rationale: String(event.rationale || '').trim(),
            evidenceQuote,
            sourceMsgIdx: refs,
            atMessageIdx: Math.max(...refs),
        },
    };
}

function applyWkwKnowledgeEvents(ledger, events, allChars, evidenceWindow) {
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    const current = new Map(normalizeWkwKnowledgeLedger({ knowledgeLedger: ledger }, roster)
        .map(entry => [normalizeName(entry.character), entry]));
    const accepted = [], rejected = [];
    for (const candidate of (Array.isArray(events) ? events : [])) {
        const checked = validateWkwKnowledgeEvent(candidate, roster, evidenceWindow);
        if (!checked.valid) { rejected.push({ event: candidate, reason: checked.reason }); continue; }
        const event = checked.event;
        const key = normalizeName(event.character);
        const prior = current.get(key);
        const history = [...(prior?.history || [])];
        const signature = JSON.stringify([event.state, event.method, event.sourceMsgIdx, event.rationale, event.evidenceQuote]);
        if (!history.some(old => JSON.stringify([old.state, old.method, old.sourceMsgIdx, old.rationale, old.evidenceQuote]) === signature)) history.push(event);
        const latestAt = Math.max(-1, ...(prior?.history || []).map(old => Number(old.atMessageIdx) || -1));
        let state = prior?.state || 'uncertain';
        let method = prior?.method || 'unassessed';
        let confidence = prior?.confidence || 0;
        let rationale = prior?.rationale || '';
        let evidence = Array.isArray(prior?.evidence) ? [...prior.evidence] : [];
        if (event.atMessageIdx > latestAt) {
            state = event.state; method = event.method; confidence = event.confidence; rationale = event.rationale;
            evidence = [...evidence, ...event.sourceMsgIdx.map(sourceMsgIdx => ({ sourceMsgIdx, evidenceQuote: event.evidenceQuote, method: event.method }))];
        } else if (event.atMessageIdx === latestAt && event.state !== state) {
            state = 'uncertain'; method = 'conflicting-evidence';
            confidence = Math.min(confidence, event.confidence);
            rationale = 'Conflicting knowledge states are supported at the same point in the transcript.';
            evidence = [...evidence, ...event.sourceMsgIdx.map(sourceMsgIdx => ({ sourceMsgIdx }))];
        }
        current.set(key, {
            character: event.character, state, method, confidence, rationale,
            evidence: [...new Map(evidence.map(ref => [`${ref.sourceMsgIdx}:${ref.evidenceQuote || ''}`, ref])).values()],
            history, provenance: 'evidence-ledger',
        });
        accepted.push(event);
    }
    return { ledger: roster.map(name => current.get(normalizeName(name))), accepted, rejected };
}

function reconcileWkwLedgerWithRoster(item, allChars) {
    const activeRoster = canonicalizeWkwCharacterNames(allChars || []);
    const rawLedger = [
        ...(Array.isArray(item?.orphanedKnowledgeLedger) ? item.orphanedKnowledgeLedger : []),
        ...(Array.isArray(item?.knowledgeLedger) ? item.knowledgeLedger : []),
    ];
    const legacyKnown = Array.isArray(item?.knownBy) ? item.knownBy
        : (typeof item?.knownBy === 'string' ? item.knownBy.split(/[,;]/) : []);
    const legacyUnknown = Array.isArray(item?.unknownTo) ? item.unknownTo
        : (typeof item?.unknownTo === 'string' ? item.unknownTo.split(/[,;]/) : []);
    const legacySuspected = Array.isArray(item?.suspectedBy) ? item.suspectedBy
        : (typeof item?.suspectedBy === 'string' ? item.suspectedBy.split(/[,;]/) : []);
    const combinedRoster = canonicalizeWkwCharacterNames([
        ...activeRoster,
        ...rawLedger.map(entry => entry?.character).filter(Boolean),
        ...legacyKnown,
        ...legacyUnknown,
        ...legacySuspected,
    ]);
    const normalized = normalizeWkwKnowledgeLedger({
        ...item,
        knowledgeLedger: rawLedger,
    }, combinedRoster);
    const activeKeys = new Set(activeRoster.map(normalizeName));
    return {
        knowledgeLedger: normalized.filter(entry => activeKeys.has(normalizeName(entry.character))),
        orphanedKnowledgeLedger: normalized.filter(entry => !activeKeys.has(normalizeName(entry.character))),
    };
}

function getWkwChatData() {
    const meta = getActiveChatMetadata();
    const characterRoster = getKnownChatCharacters();
    if (!isPlainObj(meta[WKW_MODULE_NAME])) {
        meta[WKW_MODULE_NAME] = getDefaultWkwChatData();
    } else {
        const cur = meta[WKW_MODULE_NAME];
        if (typeof cur.lastProcessedMsgIdx !== 'number') cur.lastProcessedMsgIdx = -1;
        if (typeof cur.lastProcessedMsgHash !== 'string') cur.lastProcessedMsgHash = 'empty';
        if (!Array.isArray(cur.items)) cur.items = [];
        if (!Array.isArray(cur.manualPresentNow)) cur.manualPresentNow = [];
        else cur.manualPresentNow = dedupeNames(cur.manualPresentNow.map(name => String(name || '').trim()).filter(Boolean));
        cur.items = cur.items.filter(e => isPlainObj(e) && String(e.fact || '').trim()).map(e => {
            const reconciledLedger = reconcileWkwLedgerWithRoster(e, characterRoster);
            const knowledgeLedger = reconciledLedger.knowledgeLedger;
            const knownBy = knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
            const suspectedBy = knowledgeLedger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
            const unknownTo = knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
            const uncertain = knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
            const normalized = {
                ...deepClone(e),
                id: (typeof e.id === 'string' && e.id.trim()) ? e.id : uid('wkw_item'),
                fact: String(e.fact || '').trim(),
                wkwFactKey: String(e.wkwFactKey || normalizeWkwFactKey(e.fact)),
                knownBy,
                suspectedBy,
                unknownTo,
                uncertain,
                knowledgeLedger,
                orphanedKnowledgeLedger: reconciledLedger.orphanedKnowledgeLedger,
                manualEdited: Boolean(e.manualEdited),
            };
            if (typeof e.status === 'string') normalized.status = e.status;
            if (typeof e.knowledgeCategory === 'string') normalized.knowledgeCategory = e.knowledgeCategory;
            if (typeof e.acquisitionMethod === 'string') normalized.acquisitionMethod = e.acquisitionMethod;
            if (isPlainObj(e.evidence)) normalized.evidence = deepClone(e.evidence);
            if (Array.isArray(e.revisions)) normalized.revisions = deepClone(e.revisions);
            normalizeWkwItem(normalized);
            return normalized;
        });
    }
    return meta[WKW_MODULE_NAME];
}

async function saveWkwChatData() {
    await scopedStorageReady;
    const data = getWkwChatData();
    await persistScopedMemoryPatch({ wkw: data });
    return true;
}

const EPISTEMIC_PREFIX = '[STRICT CHARACTER KNOWLEDGE BOUNDARY: Do not transfer knowledge between characters. A narrator or reader knowing a fact does not mean any character knows it. Confirmed Known means positive story evidence establishes acquisition. Suspected means the story positively establishes suspicion without confirmation; never treat suspicion as confirmed knowledge or truth. Explicitly Unknown requires positive evidence that the character did not know at that point. Uncertain means the story establishes neither knowledge, suspicion, nor explicit ignorance. Presence, mention, relationship, faction membership, and shared location alone do not establish knowledge. Track later disclosures as later knowledge events, without rewriting earlier states.]';

function buildWkwExtractionPrompt(transcript, presentChars, allChars, existingItems, sceneContext = '') {
    const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();
    const MAX_EXISTING_CONTEXT_CHARS = 12000;
    const existingText = existingItems && existingItems.length
        ? existingItems.map(e => {
            const ledger = Array.isArray(e.knowledgeLedger) ? e.knowledgeLedger : [];
            const known = ledger.filter(entry => entry.state === 'known').map(entry => entry.character);
            const suspected = ledger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
            const unknown = ledger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
            const uncertain = ledger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
            const legacyClaims = ledger.filter(entry => entry.legacyClaim).map(entry => `${entry.character} (legacy ${entry.legacyClaim} claim; unverified)`);
            return `- Fact: ${oneLine(e.fact)} | Known: ${oneLine(known.join(', ')) || 'None established'} | Suspected: ${oneLine(suspected.join(', ')) || 'None established'} | Explicitly unknown: ${oneLine(unknown.join(', ')) || 'None established'} | Uncertain: ${oneLine(uncertain.join(', ')) || 'None'} | Legacy claims: ${oneLine(legacyClaims.join(', ')) || 'None'}`;
        }).join('\n')
        : '(none yet)';
    const existingSummary = existingText.length > MAX_EXISTING_CONTEXT_CHARS
        ? existingText.slice(0, MAX_EXISTING_CONTEXT_CHARS) + '\n[Existing knowledge context truncated to a bounded window.]'
        : existingText;
    const presentList = presentChars.length ? presentChars.join(', ') : '(none detected)';
    const allList = allChars.length ? allChars.join(', ') : '(none known)';
    return [
        EPISTEMIC_PREFIX,
        '',
        'You are a careful, evidence-grounded character-knowledge analyst. Extract meaningful facts and model each character\'s knowledge as a separate evidence-backed event.',
        'A fact being true in the narration does not mean any character knows it. A message speaker may be a narrator/world-card label rather than an in-world speaker.',
        'Do not infer knowledge merely from presence, mention, relationship, group membership, shared location, or the fact that a character is named in the sentence.',
        'Reason about what the scene actually establishes: direct communication, witnessing, overhearing, reading, later disclosure, independent discovery, or another explicit route.',
        'For each character whose knowledge is positively established, return state "known" and cite exact supporting transcript message numbers.',
        'Use state "suspected" when the story positively establishes that a character suspects the proposition but does not know it is true. Suspicion is not confirmed knowledge.',
        'Use state "unknown" ONLY when the story positively establishes that the character does not know the fact at that point. Examples include an explicit statement that they were not told, did not hear, or are unaware. Never use unknown merely because evidence of knowledge is absent.',
        'Use state "uncertain" when evidence is ambiguous, incomplete, contradictory, or does not establish knowledge, suspicion, or explicit ignorance. Characters omitted from knowledgeEvents remain uncertain.',
        'Keep belief separate from truth: a character may know that a rumour exists or believe a false claim without the claim itself becoming true.',
        'Atomicity: make each item.fact one independently knowable proposition. Split compound sentences, conjunctions, multiple attributes, and claims that could be learned at different times into separate facts.',
        'A knowledge event applies only to its exact atomic fact. Never mark a compound fact as known because the evidence supports only one clause; record only the supported clause and leave the other clauses as separate facts with their own knowledge states.',
        'Separate a rumour or belief from the underlying proposition. If a character only knows that a rumour exists, record that the rumour exists; if a character believes a claim, record that the character holds that belief. Do not mark the underlying claim as true or known unless the transcript independently establishes it.',
        'Do not invent character names. Every character must resolve to the supplied story roster.',
        'For every fact and knowledge event, cite one or more exact 1-based message numbers from the numbered Transcript or numbered earlier scene context. Each knowledge event must also include evidenceQuote: an exact verbatim substring from one of its cited messages. No paraphrased or uncited knowledge claims.',
        '',
        'Present-character hints (incomplete and non-authoritative): ' + presentList,
        'Canonical story character roster: ' + allList,
        '',
        'Earlier scene context (numbered messages; cite these when they directly support a fact or knowledge event):',
        sceneContext || '(no earlier scene context available)',
        '',
        'Existing tracked facts and knowledge states:',
        existingSummary,
        '',
        'Numbered Transcript:',
        transcript,
        '',
        'Return strict JSON ONLY in this shape:',
        JSON.stringify({
            items: [{
                fact: 'A concise proposition, preserving uncertainty/rumour/negation where relevant',
                sourceMsgIdx: [1],
                knowledgeEvents: [{
                    character: 'Exact roster name',
                    state: 'known',
                    method: 'direct-communication | witnessed | overheard | read | later-disclosure | independent-discovery | other',
                    confidence: 0.9,
                    rationale: 'Why the cited message establishes this character knows the fact',
                    evidenceQuote: 'Exact words copied from the cited message',
                    sourceMsgIdx: [1]
                }]
            }]
        }, null, 2),
        '',
        'If no meaningful facts are found, return: {"items": []}',
    ].join('\n');
}

function estimateWkwTokens(text) {
    return Math.ceil(String(text || '').length / 3.5);
}

function getWkwPresentChars(lookbackWindow, upToIdx = null, applyManualOverride = false) {
    const ctx = getActiveContext();
    const msgs = getActiveChat();
    const lookback = toSafeInt(lookbackWindow, 8, 1, 10000);
    const maxIdx = upToIdx === null ? msgs.length - 1 : Math.min(msgs.length - 1, toSafeInt(upToIdx, msgs.length - 1, -1, 1000000));
    const start = Math.max(0, maxIdx - lookback + 1);
    const allChars = getKnownChatCharacters(ctx);
    const presence = {};
    const departed = {};
    const departureAfterMention = /^\s*(?:(?:(?:has|had|have|is|was|were|are)\s+)?(?:left|leaves|leave)(?:\s+(?:(?:the|this|that)\s+)?(?:room|scene|building|hall|area|place|house|chamber|grounds|campus|meeting|party|table))?(?=$|[,.!?;])|(?:departed|departs|depart|exited|exits|exit|is leaving|are leaving|was leaving|were leaving|walked out|walks out|went out|headed out|headed away|went home|moved away)\b)/i
    const absencePattern = /^\s*(?:(?:(?:is|was|are|were|remains?|stays?)\s+(?:(?:not|no longer)\s+)(?:here|present|in the room|in this room|in the scene|around|nearby|available))|(?:(?:isn't|wasn't|aren't|weren't)\s+(?:here|present|around|nearby|in the room|in this room|in the scene))|(?:(?:is|was|are|were|remains?|stays?)\s+(?:absent|away|elsewhere|across town|out of town|nowhere to be seen|off-screen))|(?:absent|away|elsewhere|across town|out of town|nowhere to be seen|off-screen))\b/i
    const arrivalAfterMention = /^\s*(?:enter(?:s|ed|ing)?|arriv(?:e|es|ed|ing)|return(?:s|ed|ing)?|came back|come back|rejoin(?:s|ed|ing)?|join(?:s|ed|ing)?|walk(?:s|ed|ing)? in|step(?:s|ped|ping)? in)\b/i
    const selfDeparturePattern = /\b(?:i\s+(?:(?:left|leave)(?:\s+(?:(?:the|this|that)\s+)?(?:room|scene|building|hall|area|place|house|chamber|grounds|campus|meeting|party|table))?(?=$|[,.!?;])|departed|depart|exited|exit|went out|went home|headed out)|i(?:'m| am)\s+(?:leaving|departing|heading out|going home|out of here))\b/i;
    const selfAbsencePattern = /\b(?:i(?:'m| am)\s+(?:not here|away|elsewhere|at home|out of town)|i\s+(?:am not|was not)\s+(?:here|present|around))\b/i;
    const nonPresencePrefix = /\b(?:remember(?:s|ed|ing)?|recall(?:s|ed|ing)?|imagin(?:e|es|ed|ing)|dream(?:s|ed|ing)|thought about|thinking about|talk(?:s|ed|ing) about|mention(?:s|ed|ing)|if|wish(?:es|ed)?|suppose(?:d)?|pretend(?:s|ed|ing))\b[^.!?;:]*$/i;
    // A name is not scene-presence evidence when it is hypothetical, reported,
    // possessive, or merely the object of a task.
    const modalAfterMention = /^\s+(?:would(?:n't| not)?|won't|will(?: not)?|might(?: not)?|could(?:n't| not)?|may(?: not)?|can(?:not|'t)?|should(?:n't| not)?|must)\b/i;
    const possessiveAfterMention = /^\s*['’]s\b/i;
    const reportedClausePrefix = /\b(?:that|whether|if)\s*$/i;
    const objectOnlyPrefix = /\b(?:fetch|bring|get|find|carry|deliver|retrieve|collect|pick up|send for|summon|call for|look for)\s*$/i;

    for (let i = start; i <= maxIdx; i++) {
        const m = msgs[i];
        if (!m) continue;
        const speaker = String(m.name || '').trim();
        const canonicalSpeaker = speaker ? resolveWkwRosterName(speaker, allChars) : null;
        const text = String(m.mes || '');
        const lower = text.toLowerCase();

        if (canonicalSpeaker) {
            const speakerKey = normalizeName(canonicalSpeaker);
            if (selfDeparturePattern.test(lower) || selfAbsencePattern.test(lower)) {
                delete presence[speakerKey];
                departed[speakerKey] = i;
            } else {
                // A character speaking is direct scene evidence, unless their own
                // message explicitly says they have left or are elsewhere.
                presence[speakerKey] = i;
                delete departed[speakerKey];
            }
        }
        if (!lower.trim()) continue;

        for (const character of allChars) {
            const canonicalName = normalizeName(character);
            if (!canonicalName) continue;
            const variants = new Set([canonicalName]);
            const firstName = canonicalName.split(/\s+/)[0];
            // Resolve first-name mentions only when they identify one roster member.
            if (firstName && resolveWkwRosterName(firstName, allChars) === character) variants.add(firstName);

            for (const variant of variants) {
                const mentionPattern = new RegExp('(^|[^a-z0-9_])' + escapeRegex(variant) + '(?=$|[^a-z0-9_])', 'gi');
                for (const mention of lower.matchAll(mentionPattern)) {
                    const mentionStart = mention.index + mention[0].length;
                    const clauseStart = Math.max(
                        lower.lastIndexOf('.', mention.index),
                        lower.lastIndexOf('!', mention.index),
                        lower.lastIndexOf('?', mention.index),
                        lower.lastIndexOf(';', mention.index),
                        lower.lastIndexOf(':', mention.index),
                        lower.lastIndexOf('\n', mention.index),
                    ) + 1;
                    const clauseEndCandidates = [
                        lower.indexOf('.', mentionStart), lower.indexOf('!', mentionStart),
                        lower.indexOf('?', mentionStart), lower.indexOf(';', mentionStart),
                        lower.indexOf(':', mentionStart), lower.indexOf('\n', mentionStart),
                    ].filter(index => index >= 0);
                    const clauseEnd = clauseEndCandidates.length ? Math.min(...clauseEndCandidates) : lower.length;
                    const before = lower.slice(clauseStart, mention.index);
                    const after = lower.slice(mentionStart, clauseEnd);
                    const key = canonicalName;

                    // Recalled, hypothetical, reported, possessive, or object-only
                    // references are not evidence that the character is physically present.
                    if (nonPresencePrefix.test(before)) continue;
                    if (modalAfterMention.test(after) || possessiveAfterMention.test(after)
                        || reportedClausePrefix.test(before) || objectOnlyPrefix.test(before)) continue;
                    if (departureAfterMention.test(after) || absencePattern.test(after)) {
                        delete presence[key];
                        departed[key] = i;
                        continue;
                    }
                    if (departed[key] !== undefined) {
                        if (arrivalAfterMention.test(after)) {
                            presence[key] = i;
                            delete departed[key];
                        }
                        continue;
                    }
                    // A named character in recent scene text is presence evidence even
                    // when the narration does not attach a physical-action verb.
                    presence[key] = i;
                }
            }
        }
    }
    let presentChars = allChars.filter(character => presence[normalizeName(character)] !== undefined);
    if (applyManualOverride) {
        const manualNames = getWkwChatData().manualPresentNow;
        if (Array.isArray(manualNames) && manualNames.length) {
            const manualKeys = new Set(manualNames
                .map(name => resolveWkwRosterName(name, allChars))
                .filter(Boolean)
                .map(normalizeName));
            presentChars = allChars.filter(character => manualKeys.has(normalizeName(character)));
        }
    }
    return { presentChars, allChars, maxIdx };
}
function canonicalizeWkwCharacterNames(names) {
    const roster = dedupeNames(names || []);
    return roster.filter(name => {
        const key = normalizeName(name);
        // Treat a first-name-only entry as an alias only when exactly one
        // longer roster name starts with that same first name. Avoid guessing
        // when multiple characters share the first name.
        const matches = roster.filter(other => {
            const otherKey = normalizeName(other);
            return otherKey !== key && otherKey.startsWith(key + ' ');
        });
        return matches.length !== 1;
    });
}

function getWkwUnknownTo(item, allChars) {
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    if (Array.isArray(item?.knowledgeLedger)) {
        return item.knowledgeLedger
            .filter(entry => entry?.state === 'unknown')
            .map(entry => resolveWkwRosterName(entry.character, roster))
            .filter(Boolean);
    }
    // Legacy records are normalized without treating their old roster-complement
    // unknownTo arrays as proof. Only manual legacy assertions remain explicit.
    const ledger = normalizeWkwKnowledgeLedger(item, roster);
    return ledger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
}

function buildWkwInjectionText(items, presentChars, allChars, s) {
    if (!items || !items.length) return '';
    const presentLower = new Set(presentChars.map(c => normalizeName(c)));
    const filterByPresent = s.filterByPresentChars !== false;
    const knownSection = [];
    const suspectedSection = [];
    const unknownSection = [];
    const uncertainSection = [];
    for (const item of items) {
        if (!isPlainObj(item)) continue;
        const ledger = Array.isArray(item.knowledgeLedger)
            ? item.knowledgeLedger
            : normalizeWkwKnowledgeLedger(item, allChars);
        const knownBy = ledger.filter(entry => entry.state === 'known').map(entry => entry.character);
        const knownPresent = knownBy.filter(name => presentLower.has(normalizeName(name)));
        const suspectedBy = ledger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
        const suspectedPresent = suspectedBy.filter(name => presentLower.has(normalizeName(name)));
        const unknownTo = ledger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
        const uncertain = ledger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
        const line = [
            `- Fact: ${item.fact}`,
            `  Confirmed Known By: ${knownBy.join(', ') || 'None established'}`,
            `  Suspected By (not confirmed): ${suspectedBy.join(', ') || 'None established'}`,
            `  Explicitly Unknown: ${unknownTo.join(', ') || 'None established'}`,
            `  Uncertain / Not Established: ${uncertain.join(', ') || 'None'}`,
            `  Unverified legacy claims: ${ledger.filter(entry => entry.legacyClaim).map(entry => entry.character + ' (' + entry.legacyClaim + ')').join(', ') || 'None'}`,
            '  Do not transfer this knowledge to anyone without story evidence of how they learned it.',
        ].join('\n');
        const hasVisibleKnowledge = knownBy.length > 0 || suspectedBy.length > 0;
        if (knownBy.length && (!filterByPresent || knownPresent.length)) knownSection.push(line);
        else if (suspectedBy.length && (!filterByPresent || suspectedPresent.length)) suspectedSection.push(line);
        else if (!s.hideUnknownFacts && unknownTo.length) unknownSection.push(line);
        if (uncertain.length && (!s.hideUnknownFacts || knownPresent.length || suspectedPresent.length || (!filterByPresent && hasVisibleKnowledge))) {
            uncertainSection.push(`- Fact: ${item.fact}\n  Knowledge is NOT established for: ${uncertain.join(', ')}. Do not assume they know or assume they definitely do not know.`);
        }
    }
    const budget = toSafeInt(s.maxTokenBudget, 2000, 0, 200000);
    let used = estimateWkwTokens(EPISTEMIC_PREFIX);
    const takeWithinBudget = (lines, header) => {
        if (!lines.length) return [];
        const kept = [];
        if (budget > 0) used += estimateWkwTokens(header);
        for (const line of lines) {
            const lineTokens = estimateWkwTokens(line);
            if (budget > 0 && used + lineTokens > budget) break;
            kept.push(line);
            if (budget > 0) used += lineTokens;
        }
        return kept;
    };
    const knownLines = takeWithinBudget(knownSection, '### Confirmed Knowledge\n');
    const suspectedLines = takeWithinBudget(suspectedSection, '### Suspected Knowledge\n');
    const unknownLines = s.hideUnknownFacts ? [] : takeWithinBudget(unknownSection, '### Explicitly Unknown\n');
    const uncertainLines = takeWithinBudget(uncertainSection, '### Uncertain Knowledge\n');
    const parts = [EPISTEMIC_PREFIX];
    if (knownLines.length) parts.push('### Confirmed Knowledge\n' + knownLines.join('\n'));
    if (suspectedLines.length) parts.push('### Suspected Knowledge (not confirmed)\n' + suspectedLines.join('\n'));
    if (unknownLines.length) parts.push('### Explicitly Unknown\n' + unknownLines.join('\n'));
    if (uncertainLines.length) parts.push('### Uncertain Knowledge\n' + uncertainLines.join('\n'));
    return parts.filter(Boolean).join('\n\n');
}

// --- WKW knowledge reconciliation: update existing facts instead of duplicating ---

function normalizeWkwItem(item) {
    if (!isPlainObj(item)) return item;
    if (typeof item.status !== 'string') item.status = ENTRY_STATUS.ACTIVE;
    if (!Array.isArray(item.revisions)) item.revisions = [];
    if (!isPlainObj(item.evidence)) item.evidence = {};
    if (!Array.isArray(item.knownBy)) item.knownBy = [];
    if (!Array.isArray(item.suspectedBy)) item.suspectedBy = [];
    if (!Array.isArray(item.unknownTo)) item.unknownTo = [];
    const sep = separateWkwKnowledgeStates(item.knownBy, item.suspectedBy, item.unknownTo);
    item.knownBy = sep.knownBy;
    item.suspectedBy = sep.suspectedBy;
    item.unknownTo = sep.unknownTo;
    return item;
}

// Conservative proposition key: punctuation/case differences may merge, but
// negation, modality, uncertainty and qualifiers remain part of the identity.
function normalizeWkwFactKey(fact) {
    return String(fact || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[’]/g, "'")
        .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function findWkwFactMatch(mem, fact) {
    if (!mem || !Array.isArray(mem.items)) return null;
    const key = normalizeWkwFactKey(fact);
    if (!key) return null;
    return mem.items.find(existing => isPlainObj(existing)
        && !Boolean(existing.manualEdited)
        && String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact)) === key) || null;
}

function mergeWkwKnowledgeLedgers(existingLedger, incomingLedger, allChars) {
    const roster = canonicalizeWkwCharacterNames(allChars || []);
    const existing = normalizeWkwKnowledgeLedger({ knowledgeLedger: existingLedger }, roster);
    const incoming = normalizeWkwKnowledgeLedger({ knowledgeLedger: incomingLedger }, roster);
    return roster.map(character => {
        const key = normalizeName(character);
        const before = existing.find(entry => normalizeName(entry.character) === key);
        const after = incoming.find(entry => normalizeName(entry.character) === key);
        const oldHistory = Array.isArray(before?.history) ? before.history : [];
        const newHistory = Array.isArray(after?.history) ? after.history : [];
        if (!newHistory.length) {
            if (after?.legacyClaim && !before?.legacyClaim) {
                return { ...before, legacyClaim: after.legacyClaim, provenance: after.provenance, rationale: after.rationale };
            }
            return before || after;
        }
        const history = [...oldHistory];
        for (const event of newHistory) {
            const signature = JSON.stringify([event.state, event.method, event.sourceMsgIdx, event.rationale, event.evidenceQuote]);
            if (!history.some(old => JSON.stringify([old.state, old.method, old.sourceMsgIdx, old.rationale, old.evidenceQuote]) === signature)) history.push(event);
        }
        history.sort((a, b) => (Number(a.atMessageIdx) || 0) - (Number(b.atMessageIdx) || 0));
        let state = before?.state || 'uncertain';
        let method = before?.method || 'unassessed';
        let confidence = before?.confidence || 0;
        let rationale = before?.rationale || '';
        let latestIndex = -1;
        for (const event of history) {
            const at = Number(event.atMessageIdx);
            if (!Number.isFinite(at)) continue;
            if (at > latestIndex) {
                latestIndex = at;
                state = event.state;
                method = event.method;
                confidence = event.confidence;
                rationale = event.rationale;
            } else if (at === latestIndex && event.state !== state) {
                state = 'uncertain';
                method = 'conflicting-evidence';
                confidence = Math.min(confidence, Number(event.confidence) || 0);
                rationale = 'Conflicting knowledge states are supported at the same point in the transcript.';
            }
        }
        const evidence = [...(before?.evidence || []), ...(after?.evidence || [])];
        return {
            character, state, method, confidence, rationale,
            evidence: [...new Map(evidence.map(ref => [ref.sourceMsgIdx, ref])).values()],
            history, provenance: 'evidence-ledger',
        };
    });
}

function mergeWkwKnowledge(existing, knownBy, unknownTo, { knowledgeCategory, acquisitionMethod, evidence, sourceMsgIdx, reason, confidence, knowledgeLedger, allChars } = {}) {
    const prev = deepClone(existing);
    const oldRefs = Array.isArray(existing.evidence?.sourceMsgRefs) ? existing.evidence.sourceMsgRefs : [];
    const newRefs = Array.isArray(evidence?.sourceMsgRefs) ? evidence.sourceMsgRefs : [];
    const mergedRefs = [...new Map([...oldRefs, ...newRefs].filter(ref => ref?.key).map(ref => [ref.key, ref])).values()];
    if (Array.isArray(knowledgeLedger)) {
        existing.knowledgeLedger = mergeWkwKnowledgeLedgers(existing.knowledgeLedger || [], knowledgeLedger, allChars || getKnownChatCharacters());
        existing.knownBy = existing.knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
        existing.suspectedBy = existing.knowledgeLedger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
        existing.unknownTo = existing.knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
        existing.uncertain = existing.knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
    } else {
        const kb = [...new Set([...(existing.knownBy || []), ...(knownBy || [])])];
        const sep = separateWkwKnowledgeStates(kb, existing.suspectedBy || [], []);
        existing.knownBy = sep.knownBy;
        existing.suspectedBy = sep.suspectedBy;
        existing.unknownTo = [];
        existing.uncertain = canonicalizeWkwCharacterNames(allChars || getKnownChatCharacters())
            .filter(name => ![...existing.knownBy, ...existing.suspectedBy].some(value => normalizeName(value) === normalizeName(name)));
    }
    existing.evidence = isPlainObj(evidence) ? { ...(existing.evidence || {}), ...evidence, sourceMsgRefs: mergedRefs } : existing.evidence;
    if (knowledgeCategory) existing.knowledgeCategory = knowledgeCategory;
    if (acquisitionMethod) existing.acquisitionMethod = acquisitionMethod;
    existing.status = ENTRY_STATUS.ACTIVE;
    pushRevision(existing, revisionRecord(RECONCILE_OPS.KNOWLEDGE_UPDATE, prev, {
        knownBy: existing.knownBy,
        suspectedBy: existing.suspectedBy,
        unknownTo: existing.unknownTo,
        uncertain: existing.uncertain,
        knowledgeLedger: existing.knowledgeLedger,
        knowledgeCategory: existing.knowledgeCategory,
        acquisitionMethod: existing.acquisitionMethod,
    }, typeof sourceMsgIdx === 'number' ? sourceMsgIdx : -1, evidence, reason || 'Knowledge distribution updated', confidence || CONFIDENCE.MEDIUM));
    return existing;
}

function applyWkwStagedExistingUpdates(originalItems, stagedItems, liveItems) {
    const nextItems = deepClone(Array.isArray(liveItems) ? liveItems : []);
    let updated = 0;
    for (const staged of (Array.isArray(stagedItems) ? stagedItems : [])) {
        if (!isPlainObj(staged)) continue;
        const id = String(staged.id || '').trim();
        if (!id) continue;
        const original = (Array.isArray(originalItems) ? originalItems : [])
            .find(item => isPlainObj(item) && String(item.id || '') === id);
        if (!original || JSON.stringify(staged) === JSON.stringify(original)) continue;
        const liveIndex = nextItems.findIndex(item => isPlainObj(item) && String(item.id || '') === id);
        if (liveIndex < 0) continue;
        const current = nextItems[liveIndex];
        // Do not overwrite an edit/import made while the extraction request was running.
        if (current.manualEdited || JSON.stringify(current) !== JSON.stringify(original)) continue;
        nextItems[liveIndex] = deepClone(staged);
        updated++;
    }
    return { items: nextItems, updated };
}

function hasWkwSourceEvidence(normalizedKnowledge) {
    return Array.isArray(normalizedKnowledge?.sourceMsgRefs)
        && normalizedKnowledge.sourceMsgRefs.some(ref => ref && typeof ref.key === 'string' && ref.key.trim());
}

async function runWkwExtraction({ manual = false } = {}) {
    // A manual scan cancels any pending automatic debounce timer and runs immediately.
    if (manual && wkwRuntime.scanTimer) {
        clearTimeout(wkwRuntime.scanTimer);
        wkwRuntime.scanTimer = null;
    }
    if (wkwRuntime.busy) {
        if (manual) setWkwStatus('Scan already in progress.', false);
        return { ok: false, reason: 'busy' };
    }
    const s = getWkwSettings();
    if (!manual && !s.autoExtractOnAi && !s.autoExtractOnUser) return { ok: false, reason: 'disabled' };

    const epoch = wkwRuntime.chatEpoch;
    const runId = ++wkwRuntime.scanRunId;
    const debugScan = beginWkwDebugScan(manual ? 'Manual incremental scan' : 'Automatic incremental scan');
    wkwRuntime.busy = true;
    setWkwStatus('Scanning...');

    try {
        await refreshWkwLorebookPeople();
        const activeChat = getActiveChat();
        if (!activeChat.length) {
            debugScan.status = 'empty chat';
            setWkwStatus('Idle');
            return { ok: true, processed: 0 };
        }

        const mem = getWkwChatData();
        // Keep existing-entry changes isolated until every batch succeeds. A later
        // batch failure must not leave partially merged knowledge in live chat data.
        const originalExistingItems = deepClone(mem.items);
        const stagedExistingItems = deepClone(originalExistingItems);
        const maxProcessable = activeChat.length - 1;
        if (maxProcessable <= mem.lastProcessedMsgIdx) {
            debugScan.status = 'up to date';
            setWkwStatus('Idle');
            return { ok: true, processed: 0 };
        }

        const batchSize = toSafeInt(s.batchSize, 4, 1, 100);
        const candidates = [];
        for (let i = mem.lastProcessedMsgIdx + 1; i <= maxProcessable; i++) {
            const msg = activeChat[i];
            if (!msg) continue;
            if (msg.is_system) continue;
            const text = String(msg.mes || '').trim();
            if (!text) continue;
            candidates.push({ idx: i, name: msg.name || (msg.is_user ? 'User' : 'Char'), text });
        }

        if (!candidates.length) {
            debugScan.status = 'no extractable messages';
            const meta = getActiveChatMetadata();
            const nextHash = computeWkwTailHash(maxProcessable);
            setByPath(meta, 'whoKnowsWhat', {
                ...mem,
                lastProcessedMsgIdx: maxProcessable,
                lastProcessedMsgHash: nextHash,
            });
            try {
                await saveWkwChatData();
            } catch (saveErr) {
                setByPath(meta, 'whoKnowsWhat', mem);
                throw saveErr;
            }
            mem.lastProcessedMsgIdx = maxProcessable;
            mem.lastProcessedMsgHash = nextHash;
            setWkwStatus('Idle');
            return { ok: true, processed: 0 };
        }

        const batches = [];
        for (let i = 0; i < candidates.length; i += batchSize) {
            batches.push(candidates.slice(i, i + batchSize));
        }

        const stagedItems = [];
        let cursorIdx = mem.lastProcessedMsgIdx;

        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            if (epoch !== wkwRuntime.chatEpoch || wkwRuntime.activeAbortController?.signal?.aborted) {
                debugScan.status = 'cancelled';
                setWkwStatus('Idle');
                return { ok: false, reason: 'chat-changed' };
            }

            const batch = batches[bIdx];
            const startMsg = batch[0].idx;
            const endMsg = batch[batch.length - 1].idx;
            wkwRuntime.statusText = `Scanning batch ${bIdx + 1}/${batches.length} (#${startMsg + 1}-#${endMsg + 1})`;
            setWkwStatus(wkwRuntime.statusText);

            const transcript = batch.map(m => `[#${m.idx + 1}] ${m.name}: ${m.text}`).join('\n\n');
            const { presentChars, allChars } = getWkwPresentChars(s.lookbackWindow, endMsg);
            // Give WKW the preceding scene turns so it can carry forward who is
            // already in the room, rather than relying only on name/action heuristics.
            const activeChatForScene = getActiveChat();
            const sceneStart = Math.max(0, startMsg - toSafeInt(s.lookbackWindow, 8, 1, 10000) + 1);
            const sceneContextMessages = activeChatForScene.slice(sceneStart, startMsg)
                .map((message, offset) => ({ ...message, idx: sceneStart + offset }))
                .filter(message => !message.is_system && String(message?.mes || '').trim());
            const evidenceWindow = [...sceneContextMessages, ...batch];
            const sceneContext = sceneContextMessages
                .map(message => `[#${message.idx + 1}] ${message?.name || 'Narrator'}: ${stripThinkingAndRegex(message?.mes || '')}`)
                .join('\n\n');

            const currentHash = computeWkwTailHash(mem.lastProcessedMsgIdx);
            if (mem.lastProcessedMsgHash !== 'empty' && mem.lastProcessedMsgHash !== currentHash && mem.lastProcessedMsgIdx >= 0) {
                debugScan.status = 'aborted: transcript changed';
                recordWkwDebugRejection(debugScan, 'transcript_tail_changed');
                setWkwStatus('Idle');
                return { ok: false, reason: 'tail-changed' };
            }

            const prompt = buildWkwExtractionPrompt(transcript, presentChars, allChars, mem.items, sceneContext);
            let raw;
            try {
                raw = await callWkwApi(
                    [
                        { role: 'system', content: 'You are a precise JSON knowledge extractor. Output strict JSON only.' },
                        { role: 'user', content: prompt },
                    ],
                    toSafeInt(s.maxOutputTokens, 1600, 64, 65536),
                );
            } catch (err) {
                debugScan.status = 'error';
                recordWkwDebugRejection(debugScan, 'api_error');
                setWkwStatus(`Extraction failed: ${err?.message || err}`, true);
                return { ok: false, reason: 'api-error', error: err?.message || err };
            }

            if (epoch !== wkwRuntime.chatEpoch) {
                setWkwStatus('Idle');
                return { ok: false, reason: 'chat-changed' };
            }

            let parsed;
            try {
                const cleaned = String(raw || '')
                    .replace(/\x60\x60\x60(?:json)?/gi, '')
                    .replace(/\x60\x60\x60/g, '')
                    .trim();
                const firstBrace = cleaned.indexOf('{');
                const lastBrace = cleaned.lastIndexOf('}');
                if (firstBrace >= 0 && lastBrace > firstBrace) {
                    parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
                } else {
                    parsed = JSON.parse(cleaned);
                }
            } catch (err) {
                debugScan.status = 'error';
                recordWkwDebugRejection(debugScan, 'malformed_json');
                setWkwStatus('Malformed JSON from extraction; aborting scan (no changes committed).', true);
                return { ok: false, reason: 'malformed-json', error: err?.message || err };
            }

            if (!isPlainObj(parsed) || !Array.isArray(parsed.items)) {
                debugScan.status = 'error';
                recordWkwDebugRejection(debugScan, 'unusable_extraction_output');
                setWkwStatus('Unusable extraction output; aborting scan (no changes committed).', true);
                return { ok: false, reason: 'unusable-output' };
            }

            const newItems = [];
            for (const it of parsed.items) {
                if (!isPlainObj(it)) { recordWkwDebugRejection(debugScan, 'invalid_item_shape'); continue; }
                const fact = String(it.fact || '').trim();
                if (!fact) { recordWkwDebugRejection(debugScan, 'missing_fact_text'); continue; }
                const normalizedKnowledge = normalizeWkwKnowledgeForRoster(it, evidenceWindow, activeChat, allChars);
                const { knownBy, suspectedBy, unknownTo, uncertain, knowledgeLedger } = normalizedKnowledge;
                for (const rejected of normalizedKnowledge.rejectedKnowledgeEvents || []) {
                    recordWkwDebugRejection(debugScan, 'knowledge_event:' + (rejected?.reason || 'invalid'));
                }
                // Automatic facts without any verifiable transcript source cannot
                // be reconciled safely after later message edits/deletions.
                if (!hasWkwSourceEvidence(normalizedKnowledge)) {
                    recordWkwDebugRejection(debugScan, 'missing_source_evidence');
                    continue;
                }

                const existingMatch = [...stagedItems, ...stagedExistingItems].find(existing => {
                    if (!isPlainObj(existing) || Boolean(existing.manualEdited)) return false;
                    return String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact)) === normalizeWkwFactKey(fact);
                });

                if (existingMatch) {
                    recordWkwDebugAcceptance(debugScan, 'updated');
                    // A character (re)learning an already-tracked fact updates the
                    // existing entry's knowledge distribution instead of creating a duplicate.
                    const ev = {
                        sourceMsgIdx: cursorIdx >= 0 ? cursorIdx : -1,
                        sourceMsgRefs: normalizedKnowledge.sourceMsgRefs,
                        sourceText: fact,
                        statementType: normalizeStatementType(it.statementType || 'narration'),
                        method: normalizeStatementType(it.method || 'narration'),
                        speakerReliable: it.speakerReliable !== undefined ? it.speakerReliable : null,
                    };
                    mergeWkwKnowledge(existingMatch, knownBy, unknownTo, {
                        knowledgeCategory: it.knowledgeCategory,
                        acquisitionMethod: it.acquisitionMethod,
                        evidence: ev,
                        sourceMsgIdx: ev.sourceMsgIdx,
                        reason: `${it.acquisitionMethod || 'information'} integrated into existing fact`,
                        confidence: computeEvidenceConfidence(ev),
                        knowledgeLedger,
                        allChars,
                    });
                    continue;
                }

                recordWkwDebugAcceptance(debugScan, 'created');
                newItems.push({
                    id: uid('wkw_item'),
                    fact,
                    wkwFactKey: normalizeWkwFactKey(fact),
                    knownBy,
                    suspectedBy,
                    unknownTo,
                    uncertain,
                    knowledgeLedger,
                    status: ENTRY_STATUS.ACTIVE,
                    knowledgeCategory: it.knowledgeCategory || undefined,
                    acquisitionMethod: it.acquisitionMethod || undefined,
                    evidence: {
                        sourceMsgIdx: cursorIdx >= 0 ? cursorIdx : -1,
                        sourceMsgRefs: normalizedKnowledge.sourceMsgRefs,
                        sourceText: fact,
                        statementType: normalizeStatementType(it.statementType || 'narration'),
                        method: normalizeStatementType(it.method || 'narration'),
                        speakerReliable: it.speakerReliable !== undefined ? it.speakerReliable : null,
                    },
                    revisions: [],
                    manualEdited: false,
                });
            }

            stagedItems.push(...newItems);
            cursorIdx = endMsg;
        }

        const epochCheck = epoch === wkwRuntime.chatEpoch && wkwRuntime.scanRunId === runId;
        if (!epochCheck) {
            setWkwStatus('Idle');
            return { ok: false, reason: 'chat-changed' };
        }

        const meta = getActiveChatMetadata();
        const live = getWkwChatData();
        const stagedUpdates = applyWkwStagedExistingUpdates(
            originalExistingItems, stagedExistingItems, live.items,
        );
        const nextItems = stagedUpdates.items;
        let committed = 0;
        for (const item of stagedItems) {
            const isDup = nextItems.some(existing => {
                if (Boolean(existing.manualEdited)) return false;
                return String(item.wkwFactKey || normalizeWkwFactKey(item.fact)) === String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact));
            });
            if (isDup) {
                debugScan.duplicates++;
                const match = nextItems.find(existing => !Boolean(existing.manualEdited) && String(item.wkwFactKey || normalizeWkwFactKey(item.fact)) === String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact)));
                const oldRefs = Array.isArray(match?.evidence?.sourceMsgRefs) ? match.evidence.sourceMsgRefs : [];
                const newRefs = Array.isArray(item.evidence?.sourceMsgRefs) ? item.evidence.sourceMsgRefs : [];
                if (match && newRefs.length) match.evidence = { ...(match.evidence || {}), ...(item.evidence || {}), sourceMsgRefs: [...new Map([...oldRefs, ...newRefs].filter(ref => ref?.key).map(ref => [ref.key, ref])).values()] };
                continue;
            }
            nextItems.push(deepClone(item));
            committed++;
        }
        const nextHash = computeWkwTailHash(cursorIdx);
        const nextState = {
            lastProcessedMsgIdx: cursorIdx,
            lastProcessedMsgHash: nextHash,
            items: nextItems,
        };

        setByPath(meta, 'whoKnowsWhat', nextState);
        try {
            await saveWkwChatData();
        } catch (saveErr) {
            setByPath(meta, 'whoKnowsWhat', live);
            setWkwStatus(`Save failed: ${saveErr?.message || saveErr}`, true);
            return { ok: false, reason: 'save-failed', error: saveErr?.message || saveErr };
        }

        live.lastProcessedMsgIdx = cursorIdx;
        live.lastProcessedMsgHash = nextHash;
        live.items = nextItems;

        debugScan.status = 'completed';
        debugScan.committed = committed;
        debugScan.updatedExisting = stagedUpdates.updated;
        setWkwStatus(`Scan complete (${committed} new fact(s)).`);
        refreshWkwEntryList();
        injectWkwPrompt();
        return { ok: true, processed: committed };
    } catch (err) {
        debugScan.status = 'error';
        recordWkwDebugRejection(debugScan, 'scan_error');
        setWkwStatus(`Scan error: ${err?.message || err}`, true);
        return { ok: false, reason: 'exception', error: err?.message || err };
    } finally {
        if (debugScan.status === 'running') debugScan.status = 'interrupted';
        finishWkwDebugScan(debugScan);
        if (wkwRuntime.scanRunId === runId) {
            wkwRuntime.busy = false;
            wkwRuntime.activeAbortController = null;
            setWkwStatus('System ready');
            const shouldRescan = wkwRuntime.pendingScan;
            wkwRuntime.pendingScan = false;
            if (shouldRescan) {
                if (wkwRuntime.scanTimer) clearTimeout(wkwRuntime.scanTimer);
                wkwRuntime.scanTimer = null;
                if (!wkwRuntime.busy && __nmBooted) {
                    wkwRuntime.scanTimer = setTimeout(() => {
                        wkwRuntime.scanTimer = null;
                        runWkwExtraction({ manual: false }).catch(err => setWkwStatus(`Rescan error: ${err?.message || err}`, true));
                    }, 200);
                }
            }
        }
    }
}

// Incrementally merge newly staged WKW items into the live chat data and save safely.
// Never overwrites manual-edited entries; skips duplicates (Jaccard >= 0.8).
async function commitWkwItemsIncrementally(stagedItems, mem, cursorIdx = mem.lastProcessedMsgIdx, cursorHash = mem.lastProcessedMsgHash) {
    const meta = getActiveChatMetadata();
    const live = getWkwChatData();
    const nextItems = deepClone(live.items);
    let committed = 0;
    for (const item of stagedItems) {
        const match = nextItems.find(existing => !Boolean(existing.manualEdited) && String(item.wkwFactKey || normalizeWkwFactKey(item.fact)) === String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact)));
        if (match) {
            const oldRefs = Array.isArray(match.evidence?.sourceMsgRefs) ? match.evidence.sourceMsgRefs : [];
            const newRefs = Array.isArray(item.evidence?.sourceMsgRefs) ? item.evidence.sourceMsgRefs : [];
            if (newRefs.length) match.evidence = { ...(match.evidence || {}), ...(item.evidence || {}), sourceMsgRefs: [...new Map([...oldRefs, ...newRefs].filter(ref => ref?.key).map(ref => [ref.key, ref])).values()] };
            if (Array.isArray(item.knowledgeLedger)) {
                match.knowledgeLedger = mergeWkwKnowledgeLedgers(match.knowledgeLedger || [], item.knowledgeLedger, getKnownChatCharacters());
                match.knownBy = match.knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
                match.unknownTo = match.knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
                match.uncertain = match.knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
            }
            continue;
        }
        nextItems.push(deepClone(item));
        committed++;
    }
    const nextState = {
        lastProcessedMsgIdx: cursorIdx,
        lastProcessedMsgHash: cursorHash,
        items: nextItems,
    };
    setByPath(meta, 'whoKnowsWhat', nextState);
    try {
        await saveWkwChatData();
    } catch (saveErr) {
        setByPath(meta, 'whoKnowsWhat', live);
        throw saveErr;
    }
    live.items = nextItems;
    return committed;
}

function getWkwCandidateOffset(candidates, transcriptMessageIdx) {
    return candidates.findIndex(candidate => Number(candidate?.idx) === Number(transcriptMessageIdx));
}

function waitForWkwScanVisibility(epoch, runId) {
    return new Promise(resolve => {
        const check = () => {
            const stillCurrent = epoch === wkwRuntime.chatEpoch
                && runId === wkwRuntime.scanRunId
                && !wkwRuntime.activeAbortController?.signal?.aborted;
            if (!stillCurrent || !wkwRuntime._visibilityHidden) {
                resolve(stillCurrent);
                return;
            }
            setTimeout(check, 200);
        };
        check();
    });
}

async function runWkwFullChatScan({ manual = false } = {}) {
    if (wkwRuntime.busy) {
        if (manual) setWkwStatus('A WKW scan is already in progress.', false);
        return { ok: false, reason: 'busy' };
    }
    const s = getWkwSettings();
    if (!manual && !s.autoExtractOnAi && !s.autoExtractOnUser) return { ok: false, reason: 'disabled' };

    const epoch = wkwRuntime.chatEpoch;
    const runId = ++wkwRuntime.scanRunId;
    const debugScan = beginWkwDebugScan(manual ? 'Manual full-chat scan' : 'Automatic full-chat scan');
    wkwRuntime.busy = true;
    wkwRuntime.pendingScan = false;

    // Track whether the page is visible so we can pause safely when the user
    // backgrounds the tab/app (Android suspension, browser tab switch, etc.).
    let wasVisible = typeof document !== 'undefined' && document.visibilityState !== 'hidden';
    const visibilityHandler = () => {
        wkwRuntime._visibilityHidden = document.visibilityState === 'hidden';
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', visibilityHandler, { passive: true });
    }

    // ----------------------------- Adaptive batch sizing -----------------------------
    // Determine a per-batch message count that keeps the INPUT prompt small enough
    // to avoid "no message generated" / timeout failures on long conversations.
    // Bases the size on the average message length rather than the output-token
    // budget, so oversized inputs are avoided without manual token adjustments.
    function adaptiveBatchSize(candidates) {
        if (!candidates.length) return 1;
        let totalTokens = 0;
        for (const c of candidates) totalTokens += estimateWkwTokens(c.text);
        const avgTokens = Math.ceil(totalTokens / candidates.length);
        // Target each batch's input to roughly 400-800 tokens; clamp to [1, 50].
        let size = Math.max(1, Math.floor(600 / Math.max(1, avgTokens)));
        size = Math.min(size, 50);
        size = Math.max(size, 1);
        return size;
    }

    const MAX_BATCH_RETRIES = 3;

    try {
        await refreshWkwLorebookPeople();
        const activeChat = getActiveChat();
        if (!activeChat.length) {
            debugScan.status = 'empty chat';
            setWkwStatus('Idle');
            return { ok: true, processed: 0 };
        }

        const mem = getWkwChatData();
        const totalMsgs = activeChat.length;

        // Build candidate list from the ENTIRE conversation (index 0 to last),
        // not just newly added messages. This is the key difference from
        // incremental runWkwExtraction.
        const candidates = [];
        for (let i = 0; i < totalMsgs; i++) {
            const msg = activeChat[i];
            if (!msg) continue;
            if (msg.is_system) continue;
            const text = String(msg.mes || '').trim();
            if (!text) continue;
            candidates.push({ idx: i, name: msg.name || (msg.is_user ? 'User' : 'Char'), text });
        }

        if (!candidates.length) {
            debugScan.status = 'no extractable messages';
            setWkwStatus('Idle - no extractable messages found.');
            return { ok: true, processed: 0 };
        }

        // Initial adaptive batch size; may shrink further after failures.
        let batchSize = adaptiveBatchSize(candidates);
        const batches = [];
        for (let i = 0; i < candidates.length; i += batchSize) {
            batches.push(candidates.slice(i, i + batchSize));
        }
        const totalBatches = batches.length;

        // Staged results merged with existing WKW data at commit time.
        const stagedItems = [];
        const failedBatches = []; // { batch, startIdx, endIdx, attempts, error }
        let completedBatches = 0;
        let retryCount = 0;
        let processedCount = 0;
        let totalCommitted = 0;
        let consecutiveNetworkFailures = 0;
        const MAX_CONSECUTIVE_NETWORK_FAILURES = 3;

        // --------------------------- Sequential batch processing ---------------------------
        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            // Stale-request guard: abort if chat changed or scan was cancelled.
            if (epoch !== wkwRuntime.chatEpoch || wkwRuntime.activeAbortController?.signal?.aborted) {
                debugScan.status = 'cancelled';
                setWkwStatus('Idle - scan cancelled (chat changed).');
                return { ok: false, reason: 'chat-changed', completedBatches, failedBatches };
            }

            // If the page/tab is hidden (Android backgrounded, browser tab switched),
            // pause rather than burn CPU/network. Resume automatically when visible.
            if (wkwRuntime._visibilityHidden) {
                setWkwStatus('Paused (app backgrounded) — will resume when visible.');
                const canResume = await waitForWkwScanVisibility(epoch, runId);
                if (!canResume) {
                    debugScan.status = 'cancelled';
                    setWkwStatus('Idle - scan cancelled while app was backgrounded.');
                    return { ok: false, reason: 'chat-changed', completedBatches, failedBatches };
                }
                setWkwStatus(`Resuming batch ${bIdx + 1}/${batches.length}…`);
            }

            const batch = batches[bIdx];
            const startMsg = batch[0].idx;
            const endMsg = batch[batch.length - 1].idx;
            processedCount = endMsg + 1;

            let batchOk = false;
            let lastErr = null;
            let attempts = 0;

            // Retry loop: on failure, reduce batch size and re-slice the remaining work.
            while (attempts <= MAX_BATCH_RETRIES && !batchOk) {
                attempts++;
                if (attempts > 1) {
                    retryCount++;
                    // Shrink the batch for the retry: re-slice from this batch onward.
                    const smaller = Math.max(1, Math.floor(batchSize / 2));
                    batchSize = smaller;
                    // startMsg is an original transcript index, not an offset in
                    // candidates (which excludes system and blank messages).
                    const remainingStart = getWkwCandidateOffset(candidates, startMsg);
                    if (remainingStart < 0) {
                        lastErr = new Error(`Could not locate retry start message #${startMsg + 1} in the candidate list.`);
                        break;
                    }
                    const remaining = candidates.slice(remainingStart);
                    const rebuilt = [];
                    for (let i = 0; i < remaining.length; i += batchSize) {
                        rebuilt.push(remaining.slice(i, i + batchSize));
                    }
                    // Replace current and all subsequent batches with the smaller slices.
                    batches.splice(bIdx, batches.length - bIdx, ...rebuilt);
                    // Adjust total and current index so we re-process the (now smaller) batch.
                    // We do NOT adjust bIdx; the spliced-in first slice is at position bIdx.
                }

                const currentBatch = batches[bIdx];
                const curStart = currentBatch[0].idx;
                const curEnd = currentBatch[currentBatch.length - 1].idx;
                processedCount = curEnd + 1;

                wkwRuntime.statusText = `Batch ${bIdx + 1}/${batches.length} • attempt ${attempts}/${MAX_BATCH_RETRIES + 1} • ${processedCount}/${totalMsgs} msgs`;
                setWkwStatus(wkwRuntime.statusText);

                const transcript = currentBatch.map(m => `[#${m.idx + 1}] ${m.name}: ${m.text}`).join('\n\n');
                const { presentChars, allChars } = getWkwPresentChars(s.lookbackWindow, curEnd);
                const sceneStart = Math.max(0, curStart - toSafeInt(s.lookbackWindow, 8, 1, 10000) + 1);
                const sceneContextMessages = activeChat.slice(sceneStart, curStart)
                    .map((message, offset) => ({ ...message, idx: sceneStart + offset }))
                    .filter(message => !message.is_system && String(message?.mes || '').trim());
                const evidenceWindow = [...sceneContextMessages, ...currentBatch];
                const sceneContext = sceneContextMessages
                    .map(message => `[#${message.idx + 1}] ${message?.name || 'Narrator'}: ${stripThinkingAndRegex(message?.mes || '')}`)
                    .join('\n\n');

                const prompt = buildWkwExtractionPrompt(transcript, presentChars, allChars, mem.items, sceneContext);
                let raw;
                try {
                    raw = await callWkwApi(
                        [
                            { role: 'system', content: 'You are a precise JSON knowledge extractor. Output strict JSON only.' },
                            { role: 'user', content: prompt },
                        ],
                        toSafeInt(s.maxOutputTokens, 1600, 64, 65536),
                    );
                } catch (err) {
                    lastErr = err;
                    // Network-level failure (callWkwApi threw). Track consecutive failures
                    // and stop the scan after N in a row rather than hammering an
                    // unreachable endpoint through hundreds of batches.
                    consecutiveNetworkFailures++;
                    if (consecutiveNetworkFailures >= MAX_CONSECUTIVE_NETWORK_FAILURES) {
                        debugScan.status = 'network error';
                        recordWkwDebugRejection(debugScan, 'consecutive_network_failures');
                        setWkwStatus(`Scan stopped: ${consecutiveNetworkFailures} consecutive network failures at batch ${bIdx + 1} (${err?.message || err})`, true);
                        return {
                            ok: false,
                            reason: 'network-failure',
                            failedBatch: bIdx + 1,
                            startIdx: startMsg,
                            endIdx: endMsg,
                            error: err?.message || err,
                            completedBatches,
                            failedBatches,
                            consecutiveNetworkFailures,
                        };
                    }
                    setWkwStatus(`Batch ${bIdx + 1} attempt ${attempts} failed: ${err?.message || err} (retrying…)`, false);
                    // Small delay before retry to avoid hammering a flaky backend.
                    if (attempts <= MAX_BATCH_RETRIES) {
                        await new Promise(r => setTimeout(r, 300 * attempts));
                    }
                    continue;
                }

                // A successful callWkwApi response (even with zero items) resets the
                // consecutive-network-failure counter: the backend is reachable.
                consecutiveNetworkFailures = 0;

                if (epoch !== wkwRuntime.chatEpoch || wkwRuntime.scanRunId !== runId) {
                    debugScan.status = 'cancelled';
                    setWkwStatus('Idle - scan superseded.');
                    return { ok: false, reason: 'chat-changed', completedBatches, failedBatches };
                }

                // --------------------------- Response classification ---------------------------
                // Empty response.
                if (!raw || String(raw).trim() === '') {
                    lastErr = new Error('Empty response from backend.');
                    setWkwStatus(`Batch ${bIdx + 1} attempt ${attempts}: empty response (retrying…)`, false);
                    if (attempts <= MAX_BATCH_RETRIES) {
                        await new Promise(r => setTimeout(r, 300 * attempts));
                    }
                    continue;
                }

                let parsed;
                let parseErr = null;
                try {
                    const cleaned = String(raw || '')
                        .replace(/\x60\x60\x60(?:json)?/gi, '')
                        .replace(/\x60\x60\x60/g, '')
                        .trim();
                    const firstBrace = cleaned.indexOf('{');
                    const lastBrace = cleaned.lastIndexOf('}');
                    if (firstBrace >= 0 && lastBrace > firstBrace) {
                        parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
                    } else {
                        parsed = JSON.parse(cleaned);
                    }
                } catch (err) {
                    parseErr = err;
                }

                // Malformed / unusable structured output.
                if (parseErr || !isPlainObj(parsed) || !Array.isArray(parsed.items)) {
                    lastErr = parseErr || new Error('Unusable structured output from backend.');
                    setWkwStatus(`Batch ${bIdx + 1} attempt ${attempts}: malformed output (retrying…)`, false);
                    if (attempts <= MAX_BATCH_RETRIES) {
                        await new Promise(r => setTimeout(r, 300 * attempts));
                    }
                    continue;
                }

                // --------------------------- Merge batch results ---------------------------
                let batchAdded = 0;
                for (const it of parsed.items) {
                    if (!isPlainObj(it)) { recordWkwDebugRejection(debugScan, 'invalid_item_shape'); continue; }
                    const fact = String(it.fact || '').trim();
                    if (!fact) { recordWkwDebugRejection(debugScan, 'missing_fact_text'); continue; }
                    const normalizedKnowledge = normalizeWkwKnowledgeForRoster(it, evidenceWindow, activeChat, allChars);
                    const { knownBy, unknownTo, uncertain, knowledgeLedger } = normalizedKnowledge;
                    for (const rejected of normalizedKnowledge.rejectedKnowledgeEvents || []) {
                        recordWkwDebugRejection(debugScan, 'knowledge_event:' + (rejected?.reason || 'invalid'));
                    }
                    if (!hasWkwSourceEvidence(normalizedKnowledge)) {
                        recordWkwDebugRejection(debugScan, 'missing_source_evidence');
                        continue;
                    }

                    // Prevent duplicate facts (Jaccard >= 0.8) against staged + existing.
                    // Knowledge histories are merged by evidence time at commit.
                    recordWkwDebugAcceptance(debugScan, 'created');
                    stagedItems.push({
                        id: uid('wkw_item'),
                        fact,
                        wkwFactKey: normalizeWkwFactKey(fact),
                        knownBy,
                        unknownTo,
                        uncertain,
                        knowledgeLedger,
                        status: ENTRY_STATUS.ACTIVE,
                        evidence: { sourceMsgRefs: normalizedKnowledge.sourceMsgRefs, sourceText: fact },
                        manualEdited: false,
                    });
                    batchAdded++;
                }

                // Persist the new cursor and facts in one save. A failed save must leave
                // the prior cursor intact so the batch can be retried safely.
                try {
                    const nextHash = computeWkwTailHash(curEnd);
                    const justCommitted = await commitWkwItemsIncrementally(stagedItems, mem, curEnd, nextHash);
                    debugScan.committed = (debugScan.committed || 0) + justCommitted;
                    debugScan.duplicates += Math.max(0, batchAdded - justCommitted);
                    mem.lastProcessedMsgIdx = curEnd;
                    mem.lastProcessedMsgHash = nextHash;
                    completedBatches++;
                    batchOk = true;
                    stagedItems.length = 0;
                    totalCommitted += justCommitted;
                } catch (saveErr) {
                    lastErr = saveErr;
                    batchOk = false;
                    setWkwStatus(`Batch ${bIdx + 1} save failed: ${saveErr?.message || saveErr} (retrying if possible)`, true);
                }

                setWkwStatus(`Batch ${bIdx + 1}/${batches.length} complete (+${batchAdded} facts, ${totalCommitted} total) • ${processedCount}/${totalMsgs} msgs`);
            }

            // --------------------------- Permanent batch failure ---------------------------
            if (!batchOk) {
                debugScan.failedBatches++;
                recordWkwDebugRejection(debugScan, 'batch_failed');
                failedBatches.push({
                    batch: bIdx + 1,
                    startIdx: startMsg,
                    endIdx: endMsg,
                    attempts,
                    error: lastErr ? lastErr.message : 'Unknown failure',
                });
                setWkwStatus(`Batch ${bIdx + 1} failed after ${attempts} attempt(s): ${lastErr?.message || 'unknown'}`, true);
                // Continue with remaining batches rather than aborting the whole scan.
            }
        }

        // ----------------------------- Stale-request guard before commit -----------------------------
        if (epoch !== wkwRuntime.chatEpoch || wkwRuntime.scanRunId !== runId) {
            setWkwStatus('Idle - scan superseded.');
            return { ok: false, reason: 'chat-changed', completedBatches, failedBatches };
        }

        // ----------------------------- Final status report -----------------------------
        const hasFailures = failedBatches.length > 0;
        const summaryParts = [
            `Entire chat inspected (${totalMsgs} messages, ${completedBatches}/${totalBatches} batches)`,
            `+${totalCommitted} new fact(s)`,
        ];
        if (retryCount) summaryParts.push(`${retryCount} retry(ies)`);
        if (hasFailures) summaryParts.push(`${failedBatches.length} failed batch(es)`);

        // Diagnostics for zero extracted entries: never report success without explaining why.
        let zeroFactHint = '';
        if (totalCommitted === 0) {
            if (failedBatches.length === totalBatches) {
                zeroFactHint = ' All batches failed — check backend and token budget.';
            } else if (completedBatches > 0) {
                zeroFactHint = ' All extracted facts were duplicates of existing WKW data.';
            } else {
                zeroFactHint = ' No facts were extracted — check backend response.';
            }
        }
        const finalMsg = summaryParts.join(' • ') + zeroFactHint;
        debugScan.status = hasFailures ? 'partial' : 'completed';
        debugScan.totalMessages = totalMsgs;
        debugScan.completedBatches = completedBatches;
        debugScan.totalBatches = totalBatches;
        debugScan.retries = retryCount;
        debugScan.failedBatches = failedBatches.length;
        setWkwStatus(hasFailures ? finalMsg + ' (partial)' : finalMsg, false);
        refreshWkwEntryList();
        injectWkwPrompt();
        return {
            ok: !hasFailures,
            processed: totalCommitted,
            totalMessages: totalMsgs,
            completedBatches,
            totalBatches,
            retryCount,
            failedBatches,
            partial: hasFailures,
        };
    } catch (err) {
        debugScan.status = 'error';
        recordWkwDebugRejection(debugScan, 'scan_error');
        setWkwStatus(`Full-chat scan error: ${err?.message || err}`, true);
        return { ok: false, reason: 'exception', error: err?.message || err };
    } finally {
        if (debugScan.status === 'running') debugScan.status = 'interrupted';
        finishWkwDebugScan(debugScan);
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', visibilityHandler);
        }
        if (wkwRuntime.scanRunId === runId) {
            wkwRuntime.busy = false;
            wkwRuntime.activeAbortController = null;
            wkwRuntime._visibilityHidden = false;
            setWkwStatus('System ready');
        }
    }
}

function computeWkwTailHash(upToIdx) {
    const activeChat = getActiveChat();
    const end = Math.min(activeChat.length - 1, upToIdx);
    if (end < 0) return 'empty';
    let sample = '';
    const start = Math.max(0, end - 3);
    for (let i = start; i <= end; i++) {
        sample += `${i}:${activeChat[i]?.name || ''}:${String(activeChat[i]?.mes || '').slice(0, 80)}|`;
    }
    return hashString(sample);
}

async function resolveWkwProfile(profileId) {
    const profiles = getConnectionProfiles();
    const s = getWkwSettings();
    const pid = profileId || s.connectionProfileId || '';
    const profile = profiles.find(p => p.id === pid || p.name === pid);
    if (!profile) return null;
    return {
        id: profile.id,
        name: profile.name,
        api: profile.api || '',
        model: profile.model || '',
        secretId: profile.secretId || '',
        apiUrl: profile.apiUrl || '',
        raw: profile.raw,
    };
}

async function callWkwApi(messages, maxTokens) {
    const s = getWkwSettings();
    const profile = await resolveWkwProfile(s.connectionProfileId);
    const ctx = getActiveContext();

    if (profile) {
        const cmService = ctx.ConnectionManagerRequestService;
        if (!cmService || typeof cmService.sendRequest !== 'function') {
            throw new Error('Connection Manager profile selected but ConnectionManagerRequestService.sendRequest is unavailable.');
        }
        const custom = { stream: false, extractData: true, includePreset: false, includeInstruct: false };
        const overridePayload = {
            temperature: 0.2,
            max_tokens: Math.max(64, Math.min(65536, Number(maxTokens || 1600))),
        };
        if (profile.model) overridePayload.model = profile.model;
        try {
            const result = await cmService.sendRequest(profile.id, messages, Number(maxTokens || 1600), custom, overridePayload);
            const text = extractTextFromApiResponse(result);
            if (!text) throw new Error('Connection Manager returned empty content.');
            return text;
        } catch (err) {
            throw new Error(`Connection Manager error: ${err?.message || err}`);
        }
    }

    if (typeof ctx.generateRaw === 'function') {
        const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
        const userPrompt = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n\n');
        const responseLength = Math.max(64, Math.min(65536, Number(maxTokens || 1600)));
        let res;
        if (ctx.generateRaw.length >= 2) {
            res = await ctx.generateRaw(userPrompt, null, false, false, sys, responseLength);
        } else {
            res = await ctx.generateRaw({ prompt: userPrompt, systemPrompt: sys, responseLength, quietToLoud: false });
        }
        if (!res) throw new Error('SillyTavern generateRaw returned empty output.');
        return String(res);
    }

    throw new Error('No Connection Manager profile selected and generateRaw is unavailable.');
}

function abortWkwRequest() {
    if (wkwRuntime.activeAbortController) {
        try { wkwRuntime.activeAbortController.abort(); } catch { /* ignore */ }
        wkwRuntime.activeAbortController = null;
    }
}

function invalidateWkwScanForChatMutation() {
    if (wkwRuntime.scanTimer) { clearTimeout(wkwRuntime.scanTimer); wkwRuntime.scanTimer = null; }
    abortWkwRequest();
    wkwRuntime.chatEpoch++;
    wkwRuntime.scanRunId++;
    wkwRuntime.busy = false;
    wkwRuntime.pendingScan = false;
    wkwRuntime.activeAbortController = null;
}

function applyWkwExtensionPrompt(text, depth, role) {
    const ctx = getActiveContext();
    const fn = typeof ctx.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : setExtensionPrompt;
    const promptTypes = getPromptTypes();
    const placement = promptTypes.IN_CHAT ?? 1;
    fn('wkw_dynamic', text, placement, depth, false, role);
}

function clearWkwInjectedPrompt() {
    const ctx = getActiveContext();
    const fn = typeof ctx.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : setExtensionPrompt;
    const promptTypes = getPromptTypes();
    const placement = promptTypes.IN_CHAT ?? 1;
    fn('wkw_dynamic', '', placement, 0, false, 0);
    invalidateWkwPromptCache();
    const debug = getWkwDebugState();
    debug.lastInjectedText = '';
    debug.injectionEnabled = false;
    debug.injectionReason = 'WKW prompt cleared.';
    debug.lastInjectedAt = Date.now();
    refreshWkwDebugPanel();
}

function buildWkwPromptItemsSignature(items) {
    const signature = (Array.isArray(items) ? items : []).map(item => ({
        id: String(item?.id || ''),
        fact: String(item?.fact || ''),
        manualEdited: Boolean(item?.manualEdited),
        knowledge: (Array.isArray(item?.knowledgeLedger) ? item.knowledgeLedger : []).map(entry => [
            String(entry?.character || ''),
            String(entry?.state || ''),
            String(entry?.legacyClaim || ''),
        ]),
    }));
    return hashString(JSON.stringify(signature));
}

function buildWkwPromptPresenceSignature(presentChars, allChars) {
    const present = Array.isArray(presentChars) ? presentChars.slice().sort() : [];
    const roster = Array.isArray(allChars) ? allChars.slice().sort() : [];
    return hashString(`${present.join(',')}|ALL:${roster.join(',')}`);
}

function injectWkwPrompt() {
    const s = getWkwSettings();
    const debug = getWkwDebugState();
    if (!s.enablePromptInjection) {
        clearWkwInjectedPrompt();
        wkwPromptCache = { text: '', itemsSig: '', presentSig: '', settingsSig: '', depth: 0, role: 0 };
        debug.lastInjectedText = '';
        debug.injectionEnabled = false;
        debug.injectionReason = 'Prompt injection is disabled in WKW settings.';
        debug.lastInjectedAt = Date.now();
        refreshWkwDebugPanel();
        return;
    }
    const mem = getWkwChatData();
    const { presentChars, allChars } = getWkwPresentChars(s.lookbackWindow, null, true);
    const depth = toSafeInt(s.injectionDepth, 2, 0, 99);
    const role = 0;
    const itemsSig = buildWkwPromptItemsSignature(mem.items);
    const presentSig = buildWkwPromptPresenceSignature(presentChars, allChars);
    const settingsSig = hashString(`${s.enablePromptInjection}|${s.hideUnknownFacts}|${s.filterByPresentChars}|${s.maxTokenBudget}`);
    if (wkwPromptCache.text && wkwPromptCache.itemsSig === itemsSig && wkwPromptCache.presentSig === presentSig && wkwPromptCache.settingsSig === settingsSig && wkwPromptCache.depth === depth && wkwPromptCache.role === role) {
        debug.lastInjectedText = wkwPromptCache.text;
        debug.injectionEnabled = true;
        debug.injectionReason = 'Exact cached WKW prompt remains injected.';
        refreshWkwDebugPanel();
        return;
    }
    const text = buildWkwInjectionText(mem.items, presentChars, allChars, s);
    wkwPromptCache = { text, itemsSig, presentSig, settingsSig, depth, role };
    if (text) {
        applyWkwExtensionPrompt(text, depth, role);
        debug.lastInjectedText = text;
        debug.injectionEnabled = true;
        debug.injectionReason = 'Exact WKW prompt text applied to the active chat.';
        debug.lastInjectedAt = Date.now();
    } else {
        clearWkwInjectedPrompt();
        debug.lastInjectedText = '';
        debug.injectionEnabled = true;
        debug.injectionReason = 'No facts passed the current visibility filters; nothing was injected.';
        debug.lastInjectedAt = Date.now();
    }
    refreshWkwDebugPanel();
}

function hydrateWkwHistorySourceRefs(item, activeChat, currentByKey) {
    const refs = Array.isArray(item?.evidence?.sourceMsgRefs)
        ? item.evidence.sourceMsgRefs.slice()
        : [];
    const refsBySourceIdx = new Map();
    for (const ref of refs) {
        const index = Number(ref?.sourceMsgIdx);
        if (Number.isFinite(index) && index >= 0) refsBySourceIdx.set(index, ref);
    }
    const ledger = Array.isArray(item?.knowledgeLedger) ? item.knowledgeLedger : [];
    const history = ledger.flatMap(entry => Array.isArray(entry?.history) ? entry.history : []);
    const rewindIndexes = refs.map(ref => Number(ref?.sourceMsgIdx)).filter(index => Number.isFinite(index) && index >= 0);
    let invalidated = false;
    let changed = false;

    const normalizedQuote = value => (typeof normalizeWkwSourceText === 'function'
        ? normalizeWkwSourceText(value)
        : String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase());
    const addCurrentRef = index => {
        const ref = buildWkwSourceRef(activeChat[index], index, activeChat);
        if (!ref) return false;
        if (!refs.some(existing => existing?.key === ref.key)) {
            refs.push(ref);
            changed = true;
        }
        refsBySourceIdx.set(index, ref);
        return true;
    };

    for (const event of history) {
        const sourceIndexes = [...new Set((Array.isArray(event?.sourceMsgIdx) ? event.sourceMsgIdx : [])
            .map(Number).filter(index => Number.isInteger(index) && index > 0))];
        const quote = normalizedQuote(event?.evidenceQuote);
        rewindIndexes.push(...sourceIndexes.map(index => index - 1));
        if (!sourceIndexes.length || !quote) {
            invalidated = true;
            continue;
        }

        let hasTrackedSource = false;
        const validCurrentIndexes = [];
        for (const oneBased of sourceIndexes) {
            const oldIndex = oneBased - 1;
            const oldRef = refsBySourceIdx.get(oldIndex);
            if (!oldRef) continue;
            hasTrackedSource = true;
            const currentRef = currentByKey.get(oldRef.key);
            const currentMessage = currentRef ? activeChat[currentRef.sourceMsgIdx] : null;
            const currentText = normalizedQuote(currentMessage?.mes);
            if (currentRef && currentText.includes(quote)) validCurrentIndexes.push(currentRef.sourceMsgIdx);
        }

        if (validCurrentIndexes.length) {
            const nextSourceIndexes = [...new Set(validCurrentIndexes.map(index => index + 1))];
            const nextAtMessageIdx = Math.max(...nextSourceIndexes);
            if (JSON.stringify(event.sourceMsgIdx) !== JSON.stringify(nextSourceIndexes)
                || Number(event.atMessageIdx) !== nextAtMessageIdx) changed = true;
            event.sourceMsgIdx = nextSourceIndexes;
            event.atMessageIdx = nextAtMessageIdx;
            continue;
        }
        // A previously tracked source that no longer exists is stale. Do not
        // re-anchor it to an unrelated message that happens to repeat the quote.
        if (hasTrackedSource) {
            invalidated = true;
            continue;
        }

        // Older automatic entries may have event history but lack the source
        // refs introduced later. Backfill only when the exact quote identifies
        // one current message, or the original cited index still contains it.
        const matches = [];
        for (let index = 0; index < activeChat.length; index++) {
            if (normalizedQuote(activeChat[index]?.mes).includes(quote)) matches.push(index);
        }
        // A legacy numeric index alone is not a stable identity after a
        // deletion shifts the transcript. Only a unique exact-quote match is safe.
        const selected = matches.length === 1 ? matches : [];
        if (!selected.length) {
            invalidated = true;
            continue;
        }
        const refsAdded = selected.every(addCurrentRef);
        if (!refsAdded) {
            invalidated = true;
            continue;
        }
        const nextSourceIndexes = selected.map(index => index + 1);
        const nextAtMessageIdx = Math.max(...nextSourceIndexes);
        if (JSON.stringify(event.sourceMsgIdx) !== JSON.stringify(nextSourceIndexes)
            || Number(event.atMessageIdx) !== nextAtMessageIdx) changed = true;
        event.sourceMsgIdx = nextSourceIndexes;
        event.atMessageIdx = nextAtMessageIdx;
    }

    for (const entry of ledger) {
        if (Array.isArray(entry?.history)) {
            entry.history.sort((a, b) => (Number(a?.atMessageIdx) || 0) - (Number(b?.atMessageIdx) || 0));
        }
    }
    return {
        sourceMsgRefs: refs,
        invalidated,
        changed,
        rewindTo: rewindIndexes.length ? Math.min(...rewindIndexes) : 0,
    };
}

function reconcileWkwSourceRefs(refs, currentByKey) {
    const kept = [], stale = [];
    for (const oldRef of (Array.isArray(refs) ? refs : [])) {
        const current = currentByKey.get(oldRef?.key);
        if (current) kept.push(current);
        else stale.push(oldRef);
    }
    const sourceIndexes = (Array.isArray(refs) ? refs : [])
        .map(ref => Number(ref?.sourceMsgIdx))
        .filter(index => Number.isFinite(index) && index >= 0);
    return {
        kept,
        stale,
        invalidated: stale.length > 0,
        rewindTo: sourceIndexes.length ? Math.min(...sourceIndexes) : 0,
    };
}

async function reconcileWkwOnMessageChange(trigger = 'message-change') {
    const mem = getWkwChatData();
    const activeChat = getActiveChat();
    let invalidatedEntries = 0;
    let staleReferences = 0;
    let updatedReferences = 0;
    let manualPreserved = 0;
    const currentByKey = new Map();
    for (let idx = 0; idx < activeChat.length; idx++) {
        const ref = buildWkwSourceRef(activeChat[idx], idx, activeChat);
        if (ref) currentByKey.set(ref.key, ref);
    }
    let changed = false;
    let earliestStaleIdx = Infinity;
    const nextItems = [];
    for (const item of mem.items) {
        // Preserve manual entries: their knowledge distribution is explicitly user-owned.
        if (item.manualEdited) { manualPreserved++; nextItems.push(item); continue; }
        const hydrated = hydrateWkwHistorySourceRefs(item, activeChat, currentByKey);
        if (hydrated.invalidated) {
            invalidatedEntries++;
            staleReferences += Math.max(1, (item.evidence?.sourceMsgRefs || []).length);
            changed = true;
            earliestStaleIdx = Math.min(earliestStaleIdx, hydrated.rewindTo);
            continue;
        }
        if (hydrated.changed) { changed = true; updatedReferences++; }
        const refs = hydrated.sourceMsgRefs;
        if (!refs.length) { nextItems.push(item); continue; }
        const reconciled = reconcileWkwSourceRefs(refs, currentByKey);
        if (reconciled.invalidated) {
            invalidatedEntries++;
            staleReferences += reconciled.stale.length;
            // A surviving fact-origin reference does not make a deleted/edited
            // disclosure valid. Remove the whole automatic entry so its ledger
            // cannot retain knowledge acquired from stale evidence.
            changed = true;
            earliestStaleIdx = Math.min(earliestStaleIdx, hydrated.rewindTo, reconciled.rewindTo);
            continue;
        }
        if (JSON.stringify(item.evidence?.sourceMsgRefs || []) !== JSON.stringify(reconciled.kept)) changed = true;
        item.evidence = { ...(item.evidence || {}), sourceMsgRefs: reconciled.kept };
        nextItems.push(item);
    }
    const oldCursor = Number(mem.lastProcessedMsgIdx);
    // A chat mutation can shift indices even when it did not support a WKW fact.
    // If we cannot pinpoint a stale source, rewind fully rather than skip messages.
    let nextCursor = -1;
    if (Number.isFinite(earliestStaleIdx)) {
        nextCursor = Math.min(Number.isFinite(oldCursor) ? oldCursor : -1, earliestStaleIdx - 1);
    }
    const nextHash = nextCursor >= 0 ? computeWkwTailHash(nextCursor) : 'empty';
    if (nextCursor !== mem.lastProcessedMsgIdx || nextHash !== mem.lastProcessedMsgHash || nextItems.length !== mem.items.length) changed = true;
    if (changed) {
        const previous = deepClone(mem);
        mem.items = nextItems;
        mem.lastProcessedMsgIdx = nextCursor;
        mem.lastProcessedMsgHash = nextHash;
        try { await saveWkwChatData(); }
        catch (err) { Object.assign(mem, previous); try { clearWkwInjectedPrompt(); } catch { /* fail closed even if prompt clearing itself fails */ } throw err; }
        refreshWkwEntryList();
        setWkwStatus('WKW reconciled with the current chat. Automatic entries with changed or unverifiable source evidence were removed. Run Scan Now or wait for the next enabled auto-scan to rebuild them.', false);
    } else setWkwStatus('Chat changed; no source-backed WKW entries required removal.', false);
    const debug = getWkwDebugState();
    debug.lastEdit = {
        trigger: String(trigger || 'message-change'),
        at: Date.now(),
        removedEntries: invalidatedEntries,
        staleReferences,
        updatedReferences,
        manualPreserved,
        rewindTo: Number.isFinite(earliestStaleIdx) ? earliestStaleIdx : null,
        summary: invalidatedEntries
            ? `${invalidatedEntries} automatic entr(y/ies) invalidated; ${staleReferences} stale source reference(s); cursor rewound to ${Number.isFinite(earliestStaleIdx) ? 'before message #' + (earliestStaleIdx + 1) : 'start'}.`
            : (updatedReferences ? 'Source references were refreshed without removing facts.' : 'No source-backed WKW facts were invalidated by this edit.'),
    };
    refreshWkwDebugPanel();
    injectWkwPrompt();
}
async function reconcileWkwOnSwipe() {
    await reconcileWkwOnMessageChange('message-swiped');
}

function renderWkwEntryList() {
    const listEl = document.getElementById('wkw-entry-list');
    const countEl = document.getElementById('wkw-entry-count');
    if (!listEl) return;
    const mem = getWkwChatData();
    const items = mem.items || [];
    const allChars = getKnownChatCharacters(getActiveContext());
    if (countEl) countEl.textContent = `${items.length} entr${items.length === 1 ? 'y' : 'ies'}`;
    if (!items.length) {
        listEl.innerHTML = '<div class="nm-hint">No entries yet. Run "Scan Now" or add entries manually.</div>';
        return;
    }
    listEl.innerHTML = items.map(item => {
        const manualCls = item.manualEdited ? 'nm-pill-ok' : 'nm-pill-muted';
        const manualLabel = item.manualEdited ? 'MANUAL' : 'AUTO';
        const unknownNames = getWkwUnknownTo(item, allChars);
        return [
            '<div class="nm-entry-card">',
            '  <div class="nm-entry-head">',
            `    <div><b>${escapeHtml(item.fact)}</b></div>`,
            `    <span class="nm-pill ${manualCls}">${manualLabel}</span>`,
            '  </div>',
            `  <div class="nm-hint"><b>Known By:</b> ${escapeHtml((item.knownBy || []).join(', ') || 'None established')} &nbsp;|&nbsp; <b>Suspected By:</b> ${escapeHtml((item.suspectedBy || []).join(', ') || 'None established')} &nbsp;|&nbsp; <b>Explicitly Unknown:</b> ${escapeHtml(unknownNames.join(', ') || 'None established')} &nbsp;|&nbsp; <b>Uncertain:</b> ${escapeHtml((item.uncertain || []).join(', ') || 'None')} &nbsp;|&nbsp; <b>Unverified Legacy:</b> ${escapeHtml((item.knowledgeLedger || []).filter(entry => entry.legacyClaim).map(entry => entry.character + ' (' + entry.legacyClaim + ')').join(', ') || 'None')}</div>`,
            '  <div class="nm-entry-actions">',
            `    <button type="button" class="menu_button wkw-btn-edit" data-id="${escapeHtml(item.id)}">Edit</button>`,
            `    <button type="button" class="menu_button wkw-btn-delete" data-id="${escapeHtml(item.id)}">Delete</button>`,
            '  </div>',
            '</div>',
        ].join('');
    }).join('');
}

function refreshWkwEntryList() {
    renderWkwEntryList();
    syncWkwManualPresenceToUI();
    refreshWkwDebugPanel();
}

async function saveWkwManualPresence(clear = false) {
    const input = document.getElementById('wkw-present-now-input');
    const requested = clear ? [] : dedupeNames(String(input?.value || '').split(/[,;\n]/));
    const roster = getKnownChatCharacters(getActiveContext());
    const resolved = requested.map(name => resolveWkwRosterName(name, roster));
    const missing = requested.filter((name, index) => !resolved[index]);
    if (missing.length) {
        setWkwStatus('Unknown character name(s): ' + missing.join(', '), true);
        return false;
    }
    const mem = getWkwChatData();
    mem.manualPresentNow = dedupeNames(resolved.filter(Boolean));
    await saveWkwChatData();
    invalidateWkwPromptCache();
    injectWkwPrompt();
    syncWkwManualPresenceToUI();
    setWkwStatus(mem.manualPresentNow.length
        ? 'Manual Present now list saved for this chat.'
        : 'Automatic presence detection restored for this chat.', false);
    return true;
}

function scrollEditorIntoView(element) {
    if (!element) return;
    try {
        element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch { /* ignore layout/scroll failures */ }
}

function scheduleScrollEditorIntoView(element) {
    if (!element) return;
    // Allow the browser to lay out the newly-shown editor before scrolling into it.
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => scrollEditorIntoView(element));
    } else {
        setTimeout(() => scrollEditorIntoView(element), 0);
    }
}

function openWkwEntryEditor(entryId = null) {
    const mem = getWkwChatData();
    const entry = entryId ? mem.items.find(i => i.id === entryId) : null;
    const factInp = document.getElementById('wkw-edit-fact');
    const knownInp = document.getElementById('wkw-edit-knownby');
    const suspectedInp = document.getElementById('wkw-edit-suspectedby');
    const unkInp = document.getElementById('wkw-edit-unknownto');
    const idInp = document.getElementById('wkw-edit-entry-id');
    const saveBtn = document.getElementById('wkw-btn-save-entry');
    const delBtn = document.getElementById('wkw-btn-delete-entry');
    wkwRuntime.entryEditor = { id: entryId, fact: '', knownBy: '', suspectedBy: '', unknownTo: '' };
    const editorPanel = document.getElementById('wkw-entry-editor');
    if (entry) {
        const allChars = getKnownChatCharacters(getActiveContext());
        wkwRuntime.entryEditor = { id: entry.id, fact: entry.fact, knownBy: (entry.knownBy || []).join(', '), suspectedBy: (entry.suspectedBy || []).join(', '), unknownTo: getWkwUnknownTo(entry, allChars).join(', ') };
        if (saveBtn) saveBtn.textContent = 'Save Entry';
        if (delBtn) { delBtn.style.display = 'inline-block'; delBtn.dataset.id = entry.id; }
    } else {
        if (saveBtn) saveBtn.textContent = 'Add Entry';
        if (delBtn) { delBtn.style.display = 'none'; }
    }
    if (idInp) idInp.value = entryId || '';
    if (factInp) factInp.value = wkwRuntime.entryEditor.fact;
    if (knownInp) knownInp.value = wkwRuntime.entryEditor.knownBy;
    if (suspectedInp) suspectedInp.value = wkwRuntime.entryEditor.suspectedBy;
    if (unkInp) unkInp.value = wkwRuntime.entryEditor.unknownTo;
    const editorStatus = document.getElementById('wkw-editor-status');
    if (editorStatus) editorStatus.textContent = '';
    if (editorPanel) {
        editorPanel.style.display = 'block';
        // Auto-scroll the WKW entry editor (and its first input) into the visible viewport.
        scheduleScrollEditorIntoView(document.getElementById('wkw-edit-fact') || editorPanel);
    }
}

function saveWkwManualEntry() {
    const factInp = document.getElementById('wkw-edit-fact');
    const knownInp = document.getElementById('wkw-edit-knownby');
    const suspectedInp = document.getElementById('wkw-edit-suspectedby');
    const unkInp = document.getElementById('wkw-edit-unknownto');
    const idInp = document.getElementById('wkw-edit-entry-id');
    const fact = String(factInp ? factInp.value : '').trim();
    if (!fact) { setWkwStatus('Enter a fact/secret.', true); return; }
    const knownByInput = dedupeNames(String(knownInp ? knownInp.value : '').split(/[,;]/));
    const suspectedByInput = dedupeNames(String(suspectedInp ? suspectedInp.value : '').split(/[,;]/));
    const unknownToInput = dedupeNames(String(unkInp ? unkInp.value : '').split(/[,;]/));
    const allChars = getWkwPresentChars(getWkwSettings().lookbackWindow).allChars;
    const sep = separateWkwKnowledgeStates(knownByInput, suspectedByInput, unknownToInput);
    const knowledgeLedger = allChars.map(character => {
        const known = sep.knownBy.some(name => normalizeName(name) === normalizeName(character));
        const suspected = sep.suspectedBy.some(name => normalizeName(name) === normalizeName(character));
        const unknown = sep.unknownTo.some(name => normalizeName(name) === normalizeName(character));
        return {
            character,
            state: known ? 'known' : (suspected ? 'suspected' : (unknown ? 'unknown' : 'uncertain')),
            method: 'manual-assertion',
            confidence: 1,
            rationale: known ? 'Manually marked as knowing this fact.'
                : (suspected ? 'Manually marked as suspecting this fact without confirmation.'
                    : (unknown ? 'Manually marked as not knowing this fact.' : 'No manual assertion either way.')),
            evidence: [], history: [], provenance: 'manual',
        };
    });
    const knownBy = knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
    const suspectedBy = knowledgeLedger.filter(entry => entry.state === 'suspected').map(entry => entry.character);
    const unknownTo = knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
    const uncertain = knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
    const id = idInp ? idInp.value : '';
    const mem = getWkwChatData();
    const previousItems = deepClone(mem.items);
    if (id) {
        const idx = mem.items.findIndex(i => i.id === id);
        if (idx < 0) { setWkwStatus('Entry not found.', true); return; }
        const existing = mem.items[idx];
        if (!existing.manualEdited) {
            setWkwStatus('Cannot overwrite an automatic entry manually. Delete it first, then re-add.', true);
            return;
        }
        mem.items[idx] = { ...deepClone(existing), id: existing.id, fact, wkwFactKey: normalizeWkwFactKey(fact), knownBy, suspectedBy, unknownTo, uncertain, knowledgeLedger, manualEdited: true };
    } else {
        if (mem.items.some(i => String(i.wkwFactKey || normalizeWkwFactKey(i.fact)) === normalizeWkwFactKey(fact) && !i.manualEdited)) {
            setWkwStatus('A similar automatic entry already exists.', true);
            return;
        }
        mem.items.push({ id: uid('wkw_item'), fact, wkwFactKey: normalizeWkwFactKey(fact), knownBy, suspectedBy, unknownTo, uncertain, knowledgeLedger, manualEdited: true });
    }
    saveWkwChatData().then(() => {
        refreshWkwEntryList();
        injectWkwPrompt();
        closeWkwEntryEditor();
        setWkwStatus('Entry saved.', false);
    }).catch(err => {
        mem.items = previousItems;
        refreshWkwEntryList();
        setWkwStatus(`Save failed: ${err?.message || err}`, true);
    });
}

function deleteWkwManualEntry(entryId) {
    const mem = getWkwChatData();
    const idx = mem.items.findIndex(i => i.id === entryId);
    if (idx < 0) return;
    const previousItems = deepClone(mem.items);
    mem.items.splice(idx, 1);
    saveWkwChatData().then(() => {
        refreshWkwEntryList();
        injectWkwPrompt();
        if (wkwRuntime.entryEditor.id === entryId) closeWkwEntryEditor();
        setWkwStatus('Entry deleted.', false);
    }).catch(err => {
        mem.items = previousItems;
        refreshWkwEntryList();
        setWkwStatus(`Delete failed: ${err?.message || err}`, true);
    });
}

function closeWkwEntryEditor() {
    wkwRuntime.entryEditor = { id: null, fact: '', knownBy: '', suspectedBy: '', unknownTo: '' };
    const factInp = document.getElementById('wkw-edit-fact');
    const knownInp = document.getElementById('wkw-edit-knownby');
    const suspectedInp = document.getElementById('wkw-edit-suspectedby');
    const unkInp = document.getElementById('wkw-edit-unknownto');
    const idInp = document.getElementById('wkw-edit-entry-id');
    if (factInp) factInp.value = '';
    if (knownInp) knownInp.value = '';
    if (suspectedInp) suspectedInp.value = '';
    if (unkInp) unkInp.value = '';
    if (idInp) idInp.value = '';
    const editorPanel = document.getElementById('wkw-entry-editor');
    if (editorPanel) editorPanel.style.display = 'none';
}

function exportWkwJson() {
    const mem = getWkwChatData();
    const s = getWkwSettings();
    const payload = {
        exportedAt: new Date().toISOString(),
        version: 2,
        exportType: 'wkw-knowledge',
        settings: deepClone(s),
        chatData: deepClone(mem),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `whisper-knowledge-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setWkwStatus('Exported WKW JSON.', false);
}

function validateWkwImport(data) {
    if (!isPlainObj(data)) throw new Error('Invalid Whisper WKW JSON export file.');
    if (!Array.isArray(data.items)) throw new Error('Invalid WKW JSON: missing items array.');
    const seenIds = new Set();
    const seenFacts = new Set();
    for (let i = 0; i < data.items.length; i++) {
        const it = data.items[i];
        if (!isPlainObj(it)) throw new Error(`Invalid WKW JSON: item ${i} is not an object.`);
        const fact = String(it.fact || '').trim();
        if (!fact) throw new Error(`Invalid WKW JSON: item ${i} has no fact.`);
        const id = String(it.id || '').trim();
        if (id) {
            if (seenIds.has(id)) throw new Error(`Invalid WKW JSON: duplicate id "${id}".`);
            seenIds.add(id);
        }
        const factKey = normalizeWkwFactKey(fact);
        if (seenFacts.has(factKey)) throw new Error(`Invalid WKW JSON: duplicate fact "${fact}".`);
        seenFacts.add(factKey);
        if (!Array.isArray(it.knownBy)) throw new Error(`Invalid WKW JSON: item ${i} knownBy must be an array.`);
        if (!Array.isArray(it.unknownTo)) throw new Error(`Invalid WKW JSON: item ${i} unknownTo must be an array.`);
        if (it.suspectedBy !== undefined && !Array.isArray(it.suspectedBy)) throw new Error(`Invalid WKW JSON: item ${i} suspectedBy must be an array.`);
        const kb = dedupeNames(it.knownBy);
        const suspected = dedupeNames(it.suspectedBy || []);
        const ut = dedupeNames(it.unknownTo);
        const knownKeys = new Set(kb.map(normalizeName));
        const occupied = new Set([...kb, ...ut].map(normalizeName));
        const overlap = [...suspected.filter(n => occupied.has(normalizeName(n))), ...ut.filter(n => knownKeys.has(normalizeName(n)))];
        if (overlap.length) throw new Error(`Invalid WKW JSON: item ${i} has characters in multiple knowledge states: ${[...new Set(overlap)].join(', ')}.`);
        for (const n of [...kb, ...suspected, ...ut]) {
            if (!String(n).trim()) throw new Error(`Invalid WKW JSON: item ${i} has an empty character name.`);
        }
        for (const ledgerKey of ['knowledgeLedger', 'orphanedKnowledgeLedger']) {
            if (it[ledgerKey] !== undefined && !Array.isArray(it[ledgerKey])) {
                throw new Error(`Invalid WKW JSON: item ${i} ${ledgerKey} must be an array.`);
            }
            for (const entry of (it[ledgerKey] || [])) {
                if (!isPlainObj(entry) || !String(entry.character || '').trim()
                    || !WKW_KNOWLEDGE_STATES.has(String(entry.state || '').toLowerCase())) {
                    throw new Error(`Invalid WKW JSON: item ${i} contains a malformed ${ledgerKey} entry.`);
                }
                if (entry.history !== undefined && !Array.isArray(entry.history)) {
                    throw new Error(`Invalid WKW JSON: item ${i} knowledge history must be an array.`);
                }
                if (entry.evidence !== undefined && !Array.isArray(entry.evidence)) {
                    throw new Error(`Invalid WKW JSON: item ${i} knowledge evidence must be an array.`);
                }
            }
        }
    }
    return true;
}

async function importWkwJson(file) {
    if (!file) return;
    const epoch = wkwRuntime.chatEpoch;
    try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!isPlainObj(data)) throw new Error('Invalid Whisper WKW JSON export file.');
        if (epoch !== wkwRuntime.chatEpoch) throw new Error('Chat changed during import; import cancelled.');
        await refreshWkwLorebookPeople();
        if (isExporterJson(data)) return await importWkwFromExporter(data);
        const payload = (isPlainObj(data.chatData) && Array.isArray(data.chatData.items))
            ? data.chatData
            : data;
        validateWkwImport(payload);
        const mem = getWkwChatData();
        const meta = getActiveChatMetadata();
        const roster = getKnownChatCharacters();
        const nextItems = deepClone(mem.items);
        let imported = 0, merged = 0, skipped = 0;
        for (const it of payload.items) {
            const id = String(it.id || '').trim() || uid('wkw_import');
            const fact = String(it.fact || '').trim();
            const factKey = normalizeWkwFactKey(fact);
            const manual = Boolean(it.manualEdited);
            const rawKnown = dedupeNames(it.knownBy);
            const rawUnknown = dedupeNames(it.unknownTo);
            const sep = separateKnownUnknown(rawKnown, rawUnknown);
            const importedRecord = {
                ...deepClone(it),
                id,
                fact,
                wkwFactKey: factKey,
                manualEdited: manual,
            };
            if (Array.isArray(it.knowledgeLedger)) {
                // Preserve the complete imported ledger. getWkwChatData will split
                // active and orphaned records against the current story roster.
                importedRecord.knowledgeLedger = deepClone(it.knowledgeLedger);
                importedRecord.orphanedKnowledgeLedger = Array.isArray(it.orphanedKnowledgeLedger)
                    ? deepClone(it.orphanedKnowledgeLedger) : [];
            } else {
                importedRecord.knownBy = sep.knownBy;
                importedRecord.unknownTo = sep.unknownTo;
                const importRoster = canonicalizeWkwCharacterNames([
                    ...roster, ...sep.knownBy, ...sep.unknownTo,
                ]);
                importedRecord.knowledgeLedger = normalizeWkwKnowledgeLedger(importedRecord, importRoster);
                importedRecord.orphanedKnowledgeLedger = [];
            }
            importedRecord.knownBy = importedRecord.knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
            importedRecord.unknownTo = importedRecord.knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
            importedRecord.uncertain = importedRecord.knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);

            const idMatch = nextItems.find(existing => existing.id === id);
            if (idMatch && String(idMatch.wkwFactKey || normalizeWkwFactKey(idMatch.fact)) !== factKey) {
                skipped++;
                continue;
            }
            const existing = idMatch || nextItems.find(entry =>
                String(entry.wkwFactKey || normalizeWkwFactKey(entry.fact)) === factKey);
            if (existing) {
                if (existing.manualEdited && !manual) {
                    skipped++;
                    continue;
                }
                if (manual) {
                    const index = nextItems.indexOf(existing);
                    const replacement = { ...deepClone(existing), ...importedRecord };
                    if (!Array.isArray(it.orphanedKnowledgeLedger)) {
                        replacement.orphanedKnowledgeLedger = deepClone(existing.orphanedKnowledgeLedger || []);
                    }
                    nextItems[index] = replacement;
                } else {
                    const combinedRoster = canonicalizeWkwCharacterNames([
                        ...roster,
                        ...(existing.knowledgeLedger || []).map(entry => entry.character),
                        ...(existing.orphanedKnowledgeLedger || []).map(entry => entry.character),
                        ...(importedRecord.knowledgeLedger || []).map(entry => entry.character),
                        ...(importedRecord.orphanedKnowledgeLedger || []).map(entry => entry.character),
                    ]);
                    const mergedLedger = mergeWkwKnowledgeLedgers(
                        [...(existing.orphanedKnowledgeLedger || []), ...(existing.knowledgeLedger || [])],
                        [...(importedRecord.orphanedKnowledgeLedger || []), ...(importedRecord.knowledgeLedger || [])],
                        combinedRoster,
                    );
                    const activeKeys = new Set(roster.map(normalizeName));
                    existing.knowledgeLedger = mergedLedger.filter(entry => activeKeys.has(normalizeName(entry.character)));
                    existing.orphanedKnowledgeLedger = mergedLedger.filter(entry => !activeKeys.has(normalizeName(entry.character)));
                    existing.knownBy = existing.knowledgeLedger.filter(entry => entry.state === 'known').map(entry => entry.character);
                    existing.unknownTo = existing.knowledgeLedger.filter(entry => entry.state === 'unknown').map(entry => entry.character);
                    existing.uncertain = existing.knowledgeLedger.filter(entry => entry.state === 'uncertain').map(entry => entry.character);
                    if (isPlainObj(importedRecord.evidence)) {
                        const oldRefs = Array.isArray(existing.evidence?.sourceMsgRefs) ? existing.evidence.sourceMsgRefs : [];
                        const newRefs = Array.isArray(importedRecord.evidence.sourceMsgRefs) ? importedRecord.evidence.sourceMsgRefs : [];
                        existing.evidence = {
                            ...(existing.evidence || {}),
                            ...importedRecord.evidence,
                            sourceMsgRefs: [...new Map([...oldRefs, ...newRefs].filter(ref => ref?.key).map(ref => [ref.key, ref])).values()],
                        };
                    }
                }
                merged++;
                continue;
            }
            nextItems.push(importedRecord);
            imported++;
        }
        setByPath(meta, 'whoKnowsWhat', { ...mem, items: nextItems });
        try {
            await saveWkwChatData();
        } catch (saveErr) {
            setByPath(meta, 'whoKnowsWhat', mem);
            setWkwStatus(`Import failed to save: ${saveErr?.message || saveErr}`, true);
            throw saveErr;
        }
        mem.items = nextItems;
        refreshWkwEntryList();
        injectWkwPrompt();
        setWkwStatus(`Imported ${imported} entry(s)${merged ? `; merged ${merged} existing fact(s)` : ''}${skipped ? ` (${skipped} skipped)` : ''}.`, false);
        return { imported, merged, skipped };
    } catch (err) {
        setWkwStatus(`Import failed: ${err?.message || err}`, true);
        throw err;
    }
}
async function importWkwFromExporter(data) {
    if (!isExporterJson(data)) throw new Error('Not a Scenario Exporter JSON file.');
    const mem = getWkwChatData();
    let imported = 0, skipped = 0;
    const collectCandidates = (obj, depth = 0) => {
        const out = [];
        if (!obj || typeof obj !== 'object' || depth > 8) return out;
        if (Array.isArray(obj)) {
            for (const child of obj) out.push(...collectCandidates(child, depth + 1));
            return out;
        }
        const category = String(obj.category || obj.type || '').toLowerCase();
        const isSecretCat = /secret|hidden information|clue|mystery/.test(category);
        if (isSecretCat && (obj.description || obj.content || obj.secret || obj.entry || obj.text)) {
            out.push(obj);
        }
        for (const [k, v] of Object.entries(obj)) {
            if (v && typeof v === 'object') out.push(...collectCandidates(v, depth + 1));
        }
        return out;
    };
    const candidates = [];
    if (Array.isArray(data.fullLoreAndCharacters)) {
        for (const item of data.fullLoreAndCharacters) candidates.push(...collectCandidates(item));
    }
    if (Array.isArray(data.openedModalLore)) {
        for (const item of data.openedModalLore) candidates.push(...collectCandidates(item));
    }
    if (Array.isArray(data.apiPackets)) {
        for (const packet of data.apiPackets) candidates.push(...collectCandidates(packet?.data ?? packet));
    }
    const meta = getActiveChatMetadata();
    const nextItems = [...mem.items];
    const seenFacts = new Set(mem.items.map(existing => String(existing.wkwFactKey || normalizeWkwFactKey(existing.fact))).filter(Boolean));
    for (const item of candidates) {
        const fact = String(item.description || item.content || item.secret || item.entry || item.text || '').trim();
        if (!fact) continue;
        const knownBy = dedupeNames(item.knownBy);
        const unknownTo = dedupeNames(item.unknownTo);
        const sep = separateKnownUnknown(knownBy, unknownTo);
        const factKey = normalizeWkwFactKey(fact);
        if (seenFacts.has(factKey)) {
            skipped++;
            continue;
        }
        seenFacts.add(factKey);
        nextItems.push({ id: uid('wkw_exp'), fact, wkwFactKey: factKey, knownBy: sep.knownBy, unknownTo: sep.unknownTo, manualEdited: false });
        imported++;
    }
    setByPath(meta, 'whoKnowsWhat', { ...mem, items: nextItems });
    try {
        await saveWkwChatData();
    } catch (saveErr) {
        setByPath(meta, 'whoKnowsWhat', mem);
        setWkwStatus(`Import failed to save: ${saveErr?.message || saveErr}`, true);
        throw saveErr;
    }
    mem.items = nextItems;
    refreshWkwEntryList();
    injectWkwPrompt();
    let visibleMemoryImport = null;
    try {
        // The Scenario Exporter import path also feeds the same V1 visible tiers
        // and scoped IndexedDB record store used by Master Import Package.
        visibleMemoryImport = await importExporterJsonData(data);
    } catch (error) {
        debugLog('Scenario Exporter V1 memory projection warning:', error?.message || error);
    }
    const projectionNote = visibleMemoryImport
        ? `; ${visibleMemoryImport.projection.imported} visible V1 memory record(s) projected`
        : '; V1 memory projection needs attention (see extension log)';
    setWkwStatus(`Imported ${imported} secret(s) from Scenario Exporter${skipped ? ` (${skipped} skipped)` : ''}${projectionNote}.`, !visibleMemoryImport);
    return { imported, skipped, visibleMemoryImport };
}

function getChatMemory() {
    const meta = getActiveChatMetadata();
    if (!isPlainObj(meta[MODULE_NAME])) {
        meta[MODULE_NAME] = getDefaultChatMemory();
    } else {
        const def = getDefaultChatMemory();
        const cur = meta[MODULE_NAME];
        if (!isPlainObj(cur.tiers)) cur.tiers = def.tiers;
        for (const k of Object.keys(def.tiers)) {
            if (!Array.isArray(cur.tiers[k])) cur.tiers[k] = [];
        }
        // Back-compat: ensure every secret carries the 5-state epistemic fields.
        for (const sec of cur.tiers.secrets || []) {
            if (isPlainObj(sec)) {
                if (!Array.isArray(sec.suspectedBy)) sec.suspectedBy = [];
                if (!Array.isArray(sec.falseBeliefs)) sec.falseBeliefs = [];
                if (!Array.isArray(sec.hidingFrom)) sec.hidingFrom = [];
                // Normalize any string falseBeliefs items (e.g., "Alice: thinks the key is missing")
                // into { character, belief } objects so string outputs are never silently dropped.
                sec.falseBeliefs = sec.falseBeliefs.map(fb => {
                    if (typeof fb === 'string') {
                        const colonIdx = fb.indexOf(':');
                        if (colonIdx > 0) {
                            return { character: fb.slice(0, colonIdx).trim(), belief: fb.slice(colonIdx + 1).trim() };
                        }
                        return { character: fb.trim(), belief: '' };
                    }
                    return fb;
                });
            }
        }
        // Back-compat: ensure every memory entry carries optional reconciliation fields.
        // Older entries without them are treated as 'active' and keep working unchanged.
        for (const tierKey of Object.keys(cur.tiers || {})) {
            const tierList = cur.tiers[tierKey];
            if (!Array.isArray(tierList)) continue;
            for (const entry of tierList) {
                if (!isPlainObj(entry)) continue;
                normalizeReconcileEntry(entry);
                hydrateEntryReconcileFields(entry);
                if (tierKey === 'wiki' || tierKey === 'secrets') hydrateLegacyFactMetadata(tierKey, entry);
            }
        }
        if (!isPlainObj(cur.cacheLock)) cur.cacheLock = def.cacheLock;
        if (!Array.isArray(cur.checkpoints)) {
            cur.checkpoints = [];
        } else {
            cur.checkpoints = cur.checkpoints.filter(cp => validateCheckpoint(cp).valid).map(normalizeCheckpoint);
        }
        if (!isPlainObj(cur.stats)) cur.stats = def.stats;
        if (typeof cur.lastProcessedMsgIdx !== 'number') cur.lastProcessedMsgIdx = -1;
        if (typeof cur.lastProcessedMsgHash !== 'string') {
            cur.lastProcessedMsgHash = computeChatTailHash(cur.lastProcessedMsgIdx);
        }
        if (typeof cur.lastContentHash !== 'string') {
            cur.lastContentHash = computeChatContentHash(cur.lastProcessedMsgIdx);
        }
    }
    try {
        seedInitialCanonFromActiveCard(meta[MODULE_NAME]);
    } catch (err) {
        debugLog('Initial canon seed warning:', err?.message);
    }
    return meta[MODULE_NAME];
}

async function saveChatMemory() {
    await scopedStorageReady;
    const memory = getChatMemory();
    try {
        await persistScopedMemoryPatch({ memory });
        return true;
    } catch (err) {
        debugLog('saveChatMemory IndexedDB error:', err?.message);
        throw err;
    }
}

function computeChatTailHash(upToIdx) {
    const activeChat = getActiveChat();
    const end = Math.min(activeChat.length - 1, upToIdx);
    if (end < 0) return 'empty';
    const start = Math.max(0, end - 3);
    let sample = '';
    for (let i = start; i <= end; i++) {
        sample += `${i}:${activeChat[i]?.name || ''}:${String(activeChat[i]?.mes || '').slice(0, 80)}|`;
    }
    return hashString(sample);
}

// Hash of ALL message contents up to upToIdx (stronger than the 3-message tail hash for
// detecting mid-window deletions / edits that the tail hash blind spot misses).
function computeChatContentHash(upToIdx) {
    const activeChat = getActiveChat();
    const end = Math.min(activeChat.length - 1, upToIdx);
    if (end < 0) return 'empty';
    let hash = 2166136261;
    const mix = value => {
        const text = String(value ?? '');
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        hash ^= 124;
        hash = Math.imul(hash, 16777619);
    };
    for (let i = 0; i <= end; i++) {
        const message = activeChat[i];
        mix(i);
        mix(message?.name || '');
        mix(message?.mes || '');
    }
    return (hash >>> 0).toString(16);
}

function createCheckpoint(label = 'Auto Checkpoint') {
    const mem = getChatMemory();
    const activeChat = getActiveChat();
    const cp = {
        id: uid('cp'),
        label,
        timestamp: Date.now(),
        lastProcessedMsgIdx: mem.lastProcessedMsgIdx,
        msgCount: activeChat.length,
        msgHash: computeChatTailHash(mem.lastProcessedMsgIdx),
        contentHash: computeChatContentHash(mem.lastProcessedMsgIdx),
        tiers: deepClone(mem.tiers),
        stats: deepClone(mem.stats),
    };
    mem.checkpoints.unshift(cp);
    if (mem.checkpoints.length > 25) {
        mem.checkpoints.length = 25;
    }
    return cp;
}

function validateCheckpoint(cp) {
    if (!isPlainObj(cp)) return { valid: false, reason: 'Checkpoint must be a plain object.' };
    if (!isPlainObj(cp.tiers)) return { valid: false, reason: 'Checkpoint missing valid tiers object.' };
    const requiredTierKeys = Object.keys(getDefaultChatMemory().tiers);
    const tierEntries = Object.entries(cp.tiers);
    if (!tierEntries.length) return { valid: false, reason: 'Checkpoint tiers object cannot be empty.' };
    if (!tierEntries.some(([k]) => requiredTierKeys.includes(k))) {
        return { valid: false, reason: 'Checkpoint tiers contains no recognized tier keys.' };
    }
    for (const [tierKey, tierVal] of tierEntries) {
        if (!Array.isArray(tierVal)) return { valid: false, reason: `Checkpoint tier "${tierKey}" must be an Array.` };
    }
    if (cp.lastProcessedMsgIdx !== undefined && cp.lastProcessedMsgIdx !== null) {
        if (typeof cp.lastProcessedMsgIdx !== 'number' || !Number.isFinite(cp.lastProcessedMsgIdx)) {
            return { valid: false, reason: 'Checkpoint lastProcessedMsgIdx must be a finite number.' };
        }
    }
    return { valid: true, reason: '' };
}

function normalizeCheckpoint(cp) {
    const def = getDefaultChatMemory();
    const outTiers = {};
    for (const k of Object.keys(def.tiers)) {
        outTiers[k] = Array.isArray(cp.tiers[k])
            ? deepClone(cp.tiers[k].filter(item => item !== null && item !== undefined))
            : [];
    }
    for (const [k, v] of Object.entries(cp.tiers)) {
        if (!(k in outTiers) && Array.isArray(v)) {
            outTiers[k] = deepClone(v.filter(item => item !== null && item !== undefined));
        }
    }
    const idx = (typeof cp.lastProcessedMsgIdx === 'number' && Number.isFinite(cp.lastProcessedMsgIdx))
        ? cp.lastProcessedMsgIdx
        : -1;
    const norm = {
        id: (typeof cp.id === 'string' && cp.id.trim()) ? cp.id.trim() : uid('cp'),
        label: (typeof cp.label === 'string' && cp.label.trim()) ? cp.label : 'Imported Checkpoint',
        timestamp: (typeof cp.timestamp === 'number' && Number.isFinite(cp.timestamp)) ? cp.timestamp : Date.now(),
        lastProcessedMsgIdx: idx,
        msgCount: (typeof cp.msgCount === 'number' && Number.isFinite(cp.msgCount)) ? cp.msgCount : 0,
        msgHash: typeof cp.msgHash === 'string' ? cp.msgHash : '',
        contentHash: typeof cp.contentHash === 'string' ? cp.contentHash : '',
        tiers: outTiers,
    };
    if (isPlainObj(cp.stats)) norm.stats = deepClone(cp.stats);
    return norm;
}

async function restoreCheckpoint(cpId) {
    const mem = getChatMemory();
    const cp = mem.checkpoints.find(c => c && c.id === cpId);
    if (!cp) return false;
    const check = validateCheckpoint(cp);
    if (!check.valid) {
        debugLog('Refused to restore malformed checkpoint:', cpId, check.reason);
        showErrorBanner(`Cannot restore malformed checkpoint: ${check.reason}`);
        return false;
    }
    const normalized = normalizeCheckpoint(cp);
    mem.tiers = deepClone(normalized.tiers);
    mem.lastProcessedMsgIdx = normalized.lastProcessedMsgIdx;
    mem.lastProcessedMsgHash = normalized.msgHash || computeChatTailHash(normalized.lastProcessedMsgIdx);
    mem.lastContentHash = normalized.contentHash || computeChatContentHash(normalized.lastProcessedMsgIdx);
    if (normalized.stats) mem.stats = deepClone(normalized.stats);
    invalidateCacheLock();
    await saveChatMemory();
    buildInjectionPrompts({ forceRefreshStatic: true });
    updateStatusPill();
    return true;
}

function invalidateCacheLock() {
    const mem = getChatMemory();
    mem.cacheLock.snapshotText = '';
    mem.cacheLock.snapshotHash = '';
    mem.cacheLock.settingsSig = '';
    mem.cacheLock.turnsRemaining = 0;
}

async function handleMessageDeleted() {
    const mem = getChatMemory();
    const activeChat = getActiveChat();
    const len = activeChat.length;
    if (mem.lastProcessedMsgIdx < 0) {
        buildInjectionPrompts();
        return;
    }
    const currentHash = computeChatTailHash(mem.lastProcessedMsgIdx);
    const currentContentHash = computeChatContentHash(mem.lastProcessedMsgIdx);
    // Stale entries reference messages that no longer exist (deleted beyond the tail window)
    // or indexes above the watermark; they must not let the early-return skip cleanup.
    const hasStaleEntries = Object.values(mem.tiers).flat().some(item => {
        if (!item) return false;
        const idx = typeof item.msgIndex === 'number' ? item.msgIndex : -1;
        return idx >= len || idx > mem.lastProcessedMsgIdx;
    });
    const noChange = !hasStaleEntries
        && mem.lastProcessedMsgIdx < len
        && mem.lastProcessedMsgHash
        && currentHash === mem.lastProcessedMsgHash
        && mem.lastContentHash
        && currentContentHash === mem.lastContentHash;
    if (noChange) {
        buildInjectionPrompts();
        return;
    }
    // A deletion/edit outside the 3-message tail window changes the content hash even when the
    // tail hash is unchanged. Roll back to the latest checkpoint whose content still matches.
    const validCp = mem.checkpoints.find(cp => validateCheckpoint(cp).valid
        && cp.lastProcessedMsgIdx < len
        && cp.msgHash === computeChatTailHash(cp.lastProcessedMsgIdx)
        && cp.contentHash === computeChatContentHash(cp.lastProcessedMsgIdx));
    if (validCp) {
        await restoreCheckpoint(validCp.id);
        debugLog('Rolled back to checkpoint on MESSAGE_DELETED:', validCp.label);
        return;
    }
    const s = getSettings();
    const safeLimit = len === 0 ? -1 : Math.min(mem.lastProcessedMsgIdx, len - 1);
    // Snapshot before the destructive tier filter so the user can undo a bad prune.
    createCheckpoint('Pre-MESSAGE_DELETED');
    for (const tierKey of Object.keys(mem.tiers)) {
        mem.tiers[tierKey] = mem.tiers[tierKey].filter(item => {
            if (s.preserveManualEdits && (item.manualEdited || item.pinned)) return true;
            const idx = typeof item.msgIndex === 'number' ? item.msgIndex : -1;
            return idx < len && idx <= safeLimit;
        });
    }
    mem.lastProcessedMsgIdx = safeLimit;
    mem.lastProcessedMsgHash = computeChatTailHash(mem.lastProcessedMsgIdx);
    mem.lastContentHash = computeChatContentHash(mem.lastProcessedMsgIdx);
    invalidateCacheLock();
    await saveChatMemory();
    buildInjectionPrompts({ forceRefreshStatic: true });
    updateStatusPill();
}

async function handleMessageSwiped(swipedIdx) {
    const mem = getChatMemory();
    const rawIdx = typeof swipedIdx === 'object' && swipedIdx !== null ? (swipedIdx.messageId ?? swipedIdx.id) : swipedIdx;
    const idx = Number(rawIdx);
    if (!Number.isFinite(idx) || idx < 0 || idx > mem.lastProcessedMsgIdx) {
        buildInjectionPrompts();
        return;
    }
    const priorCp = mem.checkpoints.find(cp => validateCheckpoint(cp).valid && cp.lastProcessedMsgIdx < idx
        && cp.msgHash === computeChatTailHash(cp.lastProcessedMsgIdx)
        && cp.contentHash === computeChatContentHash(cp.lastProcessedMsgIdx));
    if (priorCp) {
        await restoreCheckpoint(priorCp.id);
    } else {
        const s = getSettings();
        // Snapshot before the destructive tier filter so the user can undo a bad prune.
        createCheckpoint('Pre-MESSAGE_SWIPED');
        for (const tierKey of Object.keys(mem.tiers)) {
            mem.tiers[tierKey] = mem.tiers[tierKey].filter(item => {
                if (s.preserveManualEdits && (item.manualEdited || item.pinned)) return true;
                return (typeof item.msgIndex === 'number' ? item.msgIndex : -1) < idx;
            });
        }
        mem.lastProcessedMsgIdx = idx - 1;
        mem.lastProcessedMsgHash = computeChatTailHash(mem.lastProcessedMsgIdx);
        mem.lastContentHash = computeChatContentHash(mem.lastProcessedMsgIdx);
        invalidateCacheLock();
        await saveChatMemory();
    }
    buildInjectionPrompts({ forceRefreshStatic: true });
    updateStatusPill();
    debugLog('Reconciled memory after MESSAGE_SWIPED at index:', idx);
}

async function autoHideSummarizedMessages(maxIdx) {
    const s = getSettings();
    const activeChat = getActiveChat();
    const mem = getChatMemory();
    if (!s.autoHideSummarized || !s.autoExtract || !activeChat.length) return;
    // Transcript data is SillyTavern-owned. Only adjust rendered message elements;
    // never mutate chat objects or call a transcript save API.
    const hideLimit = Math.min(maxIdx, mem.lastProcessedMsgIdx, activeChat.length - 1 - Math.max(0, Number(s.shortTermKeptMsgs) || 0));
    for (let i = 0; i <= hideLimit; i++) {
        const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
        if (el) el.setAttribute('is_system', 'true');
    }
}

async function unhideAllMessages() {
    const activeChat = getActiveChat();
    if (!activeChat.length) return 0;
    let count = 0;
    for (let i = 0; i < activeChat.length; i++) {
        const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
        if (el?.getAttribute('is_system') === 'true') {
            el.setAttribute('is_system', 'false');
            count++;
        }
    }
    showSuccessBanner(`Unhid ${count} rendered message(s).`);
    return count;
}

function updateStatusPill() {
    const pill = document.getElementById('nm-status-pill');
    const dot = document.getElementById('nm-header-dot');
    const cachePill = document.getElementById('nm-cache-indicator');
    const mem = getChatMemory();
    const s = getSettings();
    const st = mem.stats || { done: 0, skip: 0, dedup: 0 };

    const totalMsgs = getActiveChat().length;
    const procMsgs = Math.max(0, Math.min(totalMsgs, (mem.lastProcessedMsgIdx ?? -1) + 1));
    const mark = `Msg:${procMsgs}/${totalMsgs}`;

    if (pill) {
        pill.classList.remove('is-error');
        if (runtime.lastError) {
            pill.textContent = `Error • ${runtime.lastError.slice(0, 90)}`;
            pill.classList.add('is-error');
        } else if (runtime.paused) {
            pill.textContent = `Paused • ${mark} • Q:${runtime.queueCount} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        } else if (runtime.busy) {
            pill.textContent = `${runtime.statusText} • ${mark} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        } else {
            pill.textContent = `Idle • ${mark} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        }
    }

    if (dot) {
        dot.className = 'nm-dot ' + (runtime.lastError ? 'nm-dot-error' : runtime.paused ? 'nm-dot-paused' : runtime.busy ? 'nm-dot-busy' : 'nm-dot-idle');
    }

    if (cachePill) {
        cachePill.classList.remove('is-locked');
        if (!s.cacheLockMode) {
            cachePill.textContent = 'Cache-Lock: OFF';
        } else if (mem.cacheLock?.snapshotText && mem.cacheLock.turnsRemaining > 0) {
            const holdMax = Math.max(1, Number(s.cacheLockHoldTurns) || 8);
            const turnNum = Math.max(1, holdMax - mem.cacheLock.turnsRemaining + 1);
            cachePill.textContent = `Cache-Lock: HIT • Turn ${turnNum}/${holdMax} • Hits: ${mem.cacheLock.hits || 0}`;
            cachePill.classList.add('is-locked');
        } else {
            cachePill.textContent = 'Cache-Lock: READY';
        }
    }

    const pauseBtn = document.getElementById('nm-btn-pause-queue');
    if (pauseBtn) {
        pauseBtn.innerHTML = runtime.paused
            ? '<i class="fa-solid fa-play"></i> Resume Queue'
            : '<i class="fa-solid fa-pause"></i> Pause Queue';
    }
}

function refreshMountedSettingsUI() {
    if (typeof document === 'undefined' || !document.getElementById('nexus-memory-settings')) return false;
    // The extension settings template can be mounted after the extension module
    // starts. Bind and render only after its actual controls exist.
    registerSettingsUI();
    bindInlineAvatarUIEvents();
    syncInlineAvatarSettingsToUI();
    renderInlineAvatarManagerUI();
    renderIcaZipTrayUI();
    refreshWkwEntryList();
    // Rebuild the prompt/token measurements after the settings DOM exists.
    // updateTokenBarUI() only paints cached stats; it cannot calculate them.
    // This is safe here: buildInjectionPrompts does not call this mount refresh,
    // and countCacheTurn remains false so mounting the UI never consumes a cache turn.
    buildInjectionPrompts();
    updateTokenBarUI();
    updateStatusPill();
    return true;
}

function observeSettingsMount() {
    if (refreshMountedSettingsUI()) return;
    if (settingsMountObserver || typeof MutationObserver === 'undefined' || !document.body) return;
    settingsMountObserver = new MutationObserver(() => {
        if (!refreshMountedSettingsUI()) return;
        settingsMountObserver?.disconnect();
        settingsMountObserver = null;
    });
    settingsMountObserver.observe(document.body, { childList: true, subtree: true });
}

function computeStoredTierTokens(mem) {
    const tiers = mem?.tiers || {};
    const sum = (list, fn) => (Array.isArray(list) ? list : []).filter(isCurrentEntry).reduce((acc, item) => acc + estimateTokens(fn(item)), 0);
    return {
        chapters: sum(tiers.chapters, c => `${c.title || ''}: ${c.content || ''}`),
        pinned: sum(tiers.pinned, p => `${p.category || ''} ${p.title || ''}: ${p.content || ''}`),
        recaps: sum(tiers.recaps, r => `${r.title || ''}: ${r.content || ''}`),
        states: sum(tiers.states, st => `${st.character || ''}: ${st.content || ''}`),
        secrets: sum(tiers.secrets, sc => `${sc.title || ''}: ${sc.secret || sc.content || ''}`),
        wiki: sum(tiers.wiki, w => `${w.name || ''} [${w.category || ''}]: ${w.content || ''}`),
    };
}

function updateTokenBarUI() {
    const bar = document.getElementById('nm-segmented-bar');
    const legend = document.getElementById('nm-token-legend');
    const summary = document.getElementById('nm-token-summary');
    if (!bar || !legend || !summary) return;

    const s = getSettings();
    const mem = getChatMemory();
    const storedByTier = computeStoredTierTokens(mem);
    const mult = s.autoTuneBudgets ? 1.15 : 1.0;
    const keys = ['chapters', 'pinned', 'recaps', 'states', 'secrets', 'wiki'];
    const effBudgets = {};
    let totalBudget = 0;
    let totalStored = 0;

    for (const k of keys) {
        const baseBudget = Math.max(1, Number(s.budgets?.[k]) || 500);
        effBudgets[k] = Math.round(baseBudget * mult);
        totalBudget += effBudgets[k];
        totalStored += storedByTier[k] || 0;
    }

    const barDenom = Math.max(1, totalBudget, totalStored);
    const segmentsHtml = [];
    const legendHtml = [];
    for (const k of keys) {
        const effBudget = effBudgets[k];
        const stat = runtime.lastTierStats[k] || { used: 0, max: effBudget, trimmed: false, overflow: false };
        const injected = stat.used || 0;
        const stored = storedByTier[k] || 0;
        const over = Boolean(stat.trimmed || stat.overflow || injected > effBudget);
        const pct = Math.max(stored > 0 ? 2 : 0, Math.min(100, (stored / barDenom) * 100));
        segmentsHtml.push(`<div class="nm-seg ${over ? 'nm-seg-over' : ''}" style="width:${pct.toFixed(1)}%;background:${TIER_COLORS[k]};" title="${TIER_LABELS[k]}: Stored ${stored} • Injected ${injected}/${effBudget} tok${over ? ' (TRIMMED/OVER)' : ''}"></div>`);
        legendHtml.push(`<span class="nm-legend-item ${over ? 'nm-tier-over' : ''}"><span class="nm-legend-swatch" style="background:${TIER_COLORS[k]}"></span>${k}: ${stored} stored • ${injected}/${effBudget} inj</span>`);
    }

    const totalInjected = runtime.lastStaticTokens + runtime.lastDynamicTokens;
    bar.innerHTML = segmentsHtml.join('');
    legend.innerHTML = legendHtml.join('');
    summary.textContent = `Stored: ${totalStored} • Injected: ${totalInjected} (Static: ${runtime.lastStaticTokens} • Dynamic: ${runtime.lastDynamicTokens}) / Budget: ${totalBudget} tok`;
}

function getStHeaders(extra = {}) {
    try {
        const ctx = getActiveContext();
        if (typeof ctx.getRequestHeaders === 'function') {
            return { ...ctx.getRequestHeaders(), ...extra };
        }
    } catch { /* fallback */ }
    return { 'Content-Type': 'application/json', ...extra };
}

function getConnectionProfiles() {
    const raw = getActiveExtensionSettings()?.connectionManager?.profiles;
    const list = [];
    if (Array.isArray(raw)) {
        for (const p of raw) {
            if (p && (p.id || p.name)) {
                list.push({
                    id: p.id || p.name,
                    name: p.name || p.id,
                    api: p.api || '',
                    model: p.model || '',
                    secretId: p['secret-id'] || p.secret_id || '',
                    apiUrl: p['api-url'] || p['base-url'] || p.apiUrl || '',
                    raw: p,
                });
            }
        }
    } else if (isPlainObj(raw)) {
        for (const [k, p] of Object.entries(raw)) {
            if (p && typeof p === 'object') {
                list.push({
                    id: p.id || k,
                    name: p.name || p.id || k,
                    api: p.api || '',
                    model: p.model || '',
                    secretId: p['secret-id'] || p.secret_id || '',
                    apiUrl: p['api-url'] || p['base-url'] || p.apiUrl || '',
                    raw: p,
                });
            }
        }
    }
    return list;
}

function populateProfileDropdowns() {
    const profiles = getConnectionProfiles();
    const s = getSettings();
    const selects = document.querySelectorAll('.nm-cm-profile-select');
    selects.forEach(sel => {
        const path = sel.dataset.nmSetting;
        const currentVal = (path ? getByPath(s, path) : sel.value) || '';
        const frag = document.createDocumentFragment();
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = profiles.length ? '-- Select Connection Profile --' : '-- No Connection Profiles Found --';
        frag.appendChild(emptyOpt);

        for (const p of profiles) {
            const opt = document.createElement('option');
            opt.value = p.id;
            const labelModel = p.model ? ` (${p.model})` : '';
            opt.textContent = `${p.name}${labelModel}`;
            frag.appendChild(opt);
        }
        sel.innerHTML = '';
        sel.appendChild(frag);
        sel.value = currentVal;
        if (sel.value !== currentVal && currentVal) {
            const extraOpt = document.createElement('option');
            extraOpt.value = currentVal;
            extraOpt.textContent = `${currentVal} (missing)`;
            sel.appendChild(extraOpt);
            sel.value = currentVal;
        }
    });
}

async function readSecretsMetadata() {
    const res = await fetch('/api/secrets/read', {
        method: 'POST',
        headers: getStHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`/api/secrets/read HTTP ${res.status}: ${txt.slice(0, 160)}`);
    }
    return await res.json().catch(() => ({}));
}

async function resolveConnectionProfile(profileId, modelOverride = '', checkSecrets = false) {
    const profiles = getConnectionProfiles();
    const selectedId = profileId || getActiveExtensionSettings()?.connectionManager?.selectedProfile || '';
    const profile = profiles.find(p => p.id === selectedId || p.name === selectedId);
    if (!profile) {
        throw new Error(`Connection Manager profile "${selectedId || '(none)'}" not found.`);
    }
    let hasSecretEntry = Boolean(profile.secretId);
    let resolvedKey = '';
    if (checkSecrets) {
        try {
            const secretsData = await readSecretsMetadata();
            let bucket = secretsData?.[`api_key_${profile.api}`] || secretsData?.[profile.api] || secretsData?.[profile.raw?.['secret-id']] || null;
            if (!bucket && profile.secretId && isPlainObj(secretsData)) {
                for (const val of Object.values(secretsData)) {
                    if (Array.isArray(val) && val.some(x => x?.id === profile.secretId)) {
                        bucket = val;
                        break;
                    }
                }
            }
            if (Array.isArray(bucket)) {
                const match = bucket.find(x => x.id === profile.secretId || x.active) || bucket[0];
                resolvedKey = match?.value || '';
                hasSecretEntry = bucket.length > 0 || hasSecretEntry;
            } else if (isPlainObj(bucket)) {
                resolvedKey = bucket.value || '';
                hasSecretEntry = Boolean(bucket.value || bucket.id) || hasSecretEntry;
            }
        } catch (err) {
            debugLog('Optional secrets check warning:', err?.message);
        }
    }
    const effectiveModel = String(modelOverride || '').trim() || profile.model || '';
    return {
        ...profile,
        effectiveModel,
        secretsChecked: checkSecrets,
        hasSecretEntry,
        resolvedKey,
    };
}

function normalizeOaiEndpoint(url) {
    const u = String(url || '').trim().replace(/\/+$/, '');
    if (!u) return 'https://api.openai.com/v1/chat/completions';
    if (u.endsWith('/chat/completions')) return u;
    if (u.endsWith('/v1')) return `${u}/chat/completions`;
    return `${u}/v1/chat/completions`;
}

function extractTextFromApiResponse(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data?.content)) {
        return data.content.map(b => (typeof b === 'string' ? b : b?.text || '')).join('');
    }
    if (data?.content && typeof data.content === 'string') return data.content;
    const msgContent = data?.choices?.[0]?.message?.content;
    if (Array.isArray(msgContent)) {
        return msgContent.map(b => (typeof b === 'string' ? b : b?.text || '')).join('');
    }
    if (typeof msgContent === 'string') return msgContent;
    if (typeof data?.message?.content === 'string') return data.message.content;
    if (data?.choices?.[0]?.text) return data.choices[0].text;
    if (data?.candidates?.[0]?.content?.parts) {
        return data.candidates[0].content.parts
            .filter(p => !p.thought)
            .map(p => p.text || '')
            .join('');
    }
    if (data?.response) return String(data.response);
    return '';
}

function abortActiveRequest() {
    if (runtime.activeAbortController) {
        try {
            runtime.activeAbortController.abort();
        } catch { /* ignore */ }
        runtime.activeAbortController = null;
    }
}

async function fetchWithActiveAbort(url, options) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const externalSignal = options?.signal;
    const abortFromExternal = () => ac?.abort();
    if (externalSignal?.aborted) abortFromExternal();
    else externalSignal?.addEventListener?.('abort', abortFromExternal, { once: true });
    if (ac) runtime.activeAbortController = ac;
    try {
        return await fetch(url, ac ? { ...options, signal: ac.signal } : options);
    } finally {
        externalSignal?.removeEventListener?.('abort', abortFromExternal);
        if (runtime.activeAbortController === ac) runtime.activeAbortController = null;
    }
}

async function callOpenAICompatible(cfg, messages, roleKey, { jsonMode = false, signal, minMaxTokens = 0 } = {}) {
    const endpoint = normalizeOaiEndpoint(cfg.endpointUrl);
    const keys = String(cfg.apiKeys || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const totalAttempts = Math.max(1, keys.length);
    let lastErr = null;

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
        const keyIdx = keys.length ? (runtime.keyIndexMap[roleKey] || 0) % keys.length : 0;
        const apiKey = keys[keyIdx] || '';
        const baseHeaders = { 'Content-Type': 'application/json' };
        if (apiKey) baseHeaders.Authorization = `Bearer ${apiKey}`;
        const sessionHeaders = cfg.cacheSessionKey
            ? { ...baseHeaders, 'X-Session-Id': String(cfg.cacheSessionKey).trim() }
            : baseHeaders;

        const buildBody = (allowExtraFlags = true) => {
            const body = {
                model: String(cfg.model || '').trim() || 'gpt-4o-mini',
                messages,
                temperature: Number(cfg.temperature ?? 0.2),
                max_tokens: Math.max(Number(cfg.maxTokens || 1600), Number(minMaxTokens || 0)),
                stream: false,
            };
            if (allowExtraFlags && jsonMode) {
                body.response_format = { type: 'json_object' };
            }
            if (allowExtraFlags && cfg.cacheSessionKey) {
                body.prompt_cache_key = String(cfg.cacheSessionKey).trim();
            }
            if (allowExtraFlags && cfg.disableThinking) {
                if (/openrouter/i.test(endpoint)) body.reasoning = { exclude: true };
            }
            return body;
        };

        const hasExtraFlags = Boolean(jsonMode || cfg.cacheSessionKey || (cfg.disableThinking && /openrouter/i.test(endpoint)));
        let res;
        try {
            res = await fetchWithActiveAbort(endpoint, { method: 'POST', headers: sessionHeaders, body: JSON.stringify(buildBody(true)), signal });
        } catch (fetchErr) {
            if (fetchErr?.name === 'AbortError') throw fetchErr;
            if (cfg.cacheSessionKey) {
                res = await fetchWithActiveAbort(endpoint, { method: 'POST', headers: baseHeaders, body: JSON.stringify(buildBody(true)), signal });
            } else {
                throw fetchErr;
            }
        }
        if (res.status === 400 && hasExtraFlags) {
            res = await fetchWithActiveAbort(endpoint, { method: 'POST', headers: baseHeaders, body: JSON.stringify(buildBody(false)), signal });
        }
        if (res.status === 429 && keys.length > 1) {
            runtime.keyIndexMap[roleKey] = (keyIdx + 1) % keys.length;
            debugLog(`HTTP 429 on ${roleKey} key #${keyIdx + 1}; rotating to key #${runtime.keyIndexMap[roleKey] + 1}`);
            lastErr = new Error(`HTTP 429 Rate Limit on key #${keyIdx + 1}`);
            continue;
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status} (${res.statusText || 'Error'}): ${errTxt.slice(0, 220)}`);
        }
        const json = await res.json();
        const text = extractTextFromApiResponse(json);
        if (!text) throw new Error('Empty response text from OpenAI-Compatible endpoint.');
        return text;
    }
    throw lastErr || new Error('All API keys exhausted on HTTP 429.');
}

async function callGeminiRest(cfg, messages, roleKey, { jsonMode = false, signal, minMaxTokens = 0 } = {}) {
    const model = String(cfg.model || '').trim() || 'gemini-2.5-flash';
    const base = String(cfg.endpointUrl || '').trim().replace(/\/+$/, '');
    const isOaiDefault = !base || /api\.openai\.com/i.test(base) || /\/chat\/completions$/i.test(base);
    const rootUrl = !isOaiDefault ? base : 'https://generativelanguage.googleapis.com/v1beta';
    const keys = String(cfg.apiKeys || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!keys.length) throw new Error('Gemini REST requires at least one API key.');

    const sysParts = messages.filter(m => m.role === 'system').map(m => ({ text: m.content }));
    let contents = messages.filter(m => m.role !== 'system').map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
    }));
    if (!contents.length) {
        contents = [{ role: 'user', parts: [{ text: sysParts.map(p => p.text).join('\n\n') || 'Continue.' }] }];
    }

    const buildPayload = (includeExtras = true) => {
        const payload = {
            contents,
            generationConfig: {
                temperature: Number(cfg.temperature ?? 0.2),
                maxOutputTokens: Math.max(Number(cfg.maxTokens || 1600), Number(minMaxTokens || 0)),
            },
        };
        if (includeExtras && jsonMode) {
            payload.generationConfig.responseMimeType = 'application/json';
        }
        if (sysParts.length) payload.systemInstruction = { parts: sysParts };
        if (cfg.geminiBlockNone) {
            payload.safetySettings = [
                'HARM_CATEGORY_HARASSMENT',
                'HARM_CATEGORY_HATE_SPEECH',
                'HARM_CATEGORY_SEXUALLY_EXPLICIT',
                'HARM_CATEGORY_DANGEROUS_CONTENT',
            ].map(category => ({ category, threshold: 'BLOCK_NONE' }));
        }
        if (includeExtras && cfg.disableThinking) {
            payload.generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return payload;
    };

    let lastErr = null;
    for (let attempt = 0; attempt < keys.length; attempt++) {
        const keyIdx = (runtime.keyIndexMap[roleKey] || 0) % keys.length;
        const apiKey = keys[keyIdx];
        const url = `${rootUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        let res = await fetchWithActiveAbort(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(buildPayload(true)),
            signal,
        });
        if (res.status === 400 && (cfg.disableThinking || jsonMode)) {
            res = await fetchWithActiveAbort(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(buildPayload(false)),
                signal,
            });
        }
        if (res.status === 429 && keys.length > 1) {
            runtime.keyIndexMap[roleKey] = (keyIdx + 1) % keys.length;
            debugLog(`Gemini HTTP 429 on key #${keyIdx + 1}; rotating key.`);
            lastErr = new Error(`Gemini HTTP 429 on key #${keyIdx + 1}`);
            continue;
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`Gemini HTTP ${res.status}: ${errTxt.slice(0, 220)}`);
        }
        const json = await res.json();
        const text = extractTextFromApiResponse(json);
        if (!text) throw new Error('Empty response text from Gemini REST.');
        return text;
    }
    throw lastErr || new Error('All Gemini keys exhausted on HTTP 429.');
}

async function callConnectionManager(cfg, messages, opts = {}) {
    const resolved = await resolveConnectionProfile(cfg.profileId, cfg.modelOverride, false);
    const ctx = getActiveContext();
    const cmService = ctx.ConnectionManagerRequestService;
    if (!cmService || typeof cmService.sendRequest !== 'function') {
        throw new Error('ConnectionManagerRequestService unavailable in this SillyTavern version.');
    }
    const maxTokens = Math.max(Number(cfg.maxTokens || 1600), Number(opts?.minMaxTokens || 0));
    const custom = { stream: false, extractData: true, includePreset: false, includeInstruct: false };
    const overridePayload = {
        temperature: Number(cfg.temperature ?? 0.2),
        max_tokens: maxTokens,
    };
    if (resolved.effectiveModel) overridePayload.model = resolved.effectiveModel;
    const hasCacheKey = Boolean(cfg.cacheSessionKey && String(cfg.cacheSessionKey).trim());
    if (hasCacheKey) overridePayload.prompt_cache_key = String(cfg.cacheSessionKey).trim();
    if (cfg.disableThinking) {
        overridePayload.reasoning = { exclude: true };
    }

    let result;
    try {
        result = await cmService.sendRequest(resolved.id, messages, maxTokens, custom, overridePayload);
    } catch (err) {
        if (hasCacheKey || cfg.disableThinking) {
            delete overridePayload.prompt_cache_key;
            delete overridePayload.reasoning;
            result = await cmService.sendRequest(resolved.id, messages, maxTokens, custom, overridePayload);
        } else {
            throw err;
        }
    }
    const text = extractTextFromApiResponse(result);
    if (!text) throw new Error(`Connection Manager returned empty content for profile "${resolved.name}".`);
    return text;
}

async function callActiveStFallback(cfg, messages, opts = {}) {
    const ctx = getActiveContext();
    if (typeof ctx.generateRaw === 'function') {
        const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
        const userPrompt = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n\n');
        const responseLength = Math.max(Number(cfg.maxTokens || 1500), Number(opts?.minMaxTokens || 0));
        const res = ctx.generateRaw.length >= 2
            ? await ctx.generateRaw(userPrompt, null, false, false, sys, responseLength)
            : await ctx.generateRaw({
                prompt: userPrompt,
                systemPrompt: sys,
                responseLength,
                quietToLoud: false,
            });
        if (!res) throw new Error('Active SillyTavern generateRaw returned empty output.');
        return String(res);
    }
    throw new Error('SillyTavern generateRaw fallback is unavailable.');
}

async function executeBackendDirect(cfg, messages, roleKey, opts = {}) {
    if (cfg.mode === 'A') return await callConnectionManager(cfg, messages, opts);
    if (cfg.mode === 'B_OAI') return await callOpenAICompatible(cfg, messages, roleKey, opts);
    if (cfg.mode === 'B_GEMINI') return await callGeminiRest(cfg, messages, roleKey, opts);
    if (cfg.mode === 'C_ST') return await callActiveStFallback(cfg, messages, opts);
    throw new Error(`Unsupported backend mode: ${cfg.mode}`);
}

async function invokeBackend(roleKey, messages, opts = {}) {
    const s = getSettings();
    const cfg = s.backends?.[roleKey];
    if (!cfg) throw new Error(`Missing backend configuration for "${roleKey}".`);
    try {
        clearErrorBanner();
        return await executeBackendDirect(cfg, messages, roleKey, opts);
    } catch (primaryErr) {
        if (primaryErr?.name === 'AbortError') throw primaryErr;
        const fb = s.backends?.fallback;
        if (roleKey !== 'fallback' && fb?.enabled) {
            debugLog(`Primary backend "${roleKey}" failed (${primaryErr.message}); engaging Mode C Fallback (${fb.mode}).`);
            try {
                return await executeBackendDirect(fb, messages, 'fallback', opts);
            } catch (fbErr) {
                if (fbErr?.name === 'AbortError') throw fbErr;
                const combined = `${roleKey} failed [${primaryErr.message}] | Fallback failed [${fbErr.message}]`;
                showErrorBanner(combined);
                throw new Error(combined);
            }
        }
        showErrorBanner(`${roleKey} failed: ${primaryErr.message}`);
        throw primaryErr;
    }
}

async function testBackendConnection(roleKey) {
    const box = document.getElementById(`nm-test-result-${roleKey}`);
    const s = getSettings();
    const cfg = s.backends?.[roleKey];
    if (!cfg) return;
    if (box) box.textContent = 'Testing connection...';
    try {
        let profileInfo = '';
        if (cfg.mode === 'A') {
            const resolved = await resolveConnectionProfile(cfg.profileId, cfg.modelOverride, true);
            profileInfo = `Profile="${resolved.name}" API=${resolved.api || 'default'} Model=${resolved.effectiveModel || '(profile default)'} Secret=${resolved.hasSecretEntry ? 'OK' : 'None'} | `;
        }
        const reply = await executeBackendDirect(cfg, [
            { role: 'system', content: 'Reply with ONLY the word PONG.' },
            { role: 'user', content: 'PING' },
        ], roleKey);
        if (box) box.textContent = `OK: ${profileInfo}Reply: ${reply.trim().slice(0, 80)}`;
        clearErrorBanner();
    } catch (err) {
        const msg = `FAILED: ${err?.message || err}`;
        if (box) box.textContent = msg;
        showErrorBanner(`${roleKey} Test Connection ${msg}`);
    }
}

function normalizeStringArray(val) {
    if (Array.isArray(val)) return val.map(v => String(v || '').trim()).filter(Boolean);
    if (typeof val === 'string') return val.split(/[,;|]/).map(v => v.trim()).filter(Boolean);
    return [];
}

function emptyParsedResult() {
    return { recaps: [], chapters: [], wiki: [], states: [], secrets: [], pinned: [], chapter: null };
}

function salvageJsonBalanced(raw, openChar, closeChar, startIdx) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = startIdx; i < raw.length; i++) {
        const ch = raw[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (ch === openChar) depth++;
        else if (ch === closeChar) {
            depth--;
            if (depth === 0) {
                const rawSlice = raw.slice(startIdx, i + 1);
                try {
                    return JSON.parse(rawSlice);
                } catch {
                    try {
                        return JSON.parse(rawSlice.replace(/,\s*([}\]])/g, '$1'));
                    } catch {
                        return null;
                    }
                }
            }
        }
    }
    return null;
}

function salvageJsonArrayByKey(raw, key) {
    const idx = raw.search(new RegExp(`["']?${key}["']?\\s*:\\s*\\[`, 'i'));
    if (idx < 0) return [];
    const start = raw.indexOf('[', idx);
    if (start < 0) return [];
    const arr = salvageJsonBalanced(raw, '[', ']', start);
    return Array.isArray(arr) ? arr : [];
}

function salvageJsonObjectByKey(raw, key) {
    const idx = raw.search(new RegExp(`["']?${key}["']?\\s*:\\s*\\{`, 'i'));
    if (idx < 0) return null;
    const start = raw.indexOf('{', idx);
    if (start < 0) return null;
    const obj = salvageJsonBalanced(raw, '{', '}', start);
    return isPlainObj(obj) ? obj : null;
}

function parseTagFallbackBlocks(raw) {
    const out = emptyParsedResult();
    const lines = String(raw || '').split(/\r?\n/);
    let curTier = '';
    let curObj = {};

    const flush = () => {
        if (!curTier || !Object.keys(curObj).length) return;
        const textBody = curObj.content || curObj.secret || curObj.summary || curObj.details || '';
        if (curTier === 'recap' && (curObj.title || textBody)) {
            out.recaps.push({ title: curObj.title || 'Scene Recap', content: textBody, actors: normalizeStringArray(curObj.actors) });
        } else if (curTier === 'chapter' && (curObj.title || textBody)) {
            const ch = { title: curObj.title || 'Chapter', content: textBody, tags: normalizeStringArray(curObj.tags) };
            out.chapters.push(ch);
            if (!out.chapter) out.chapter = ch;
        } else if (curTier === 'wiki' && (curObj.name || curObj.title || textBody)) {
            out.wiki.push({
                name: curObj.name || curObj.title || 'Entity',
                category: curObj.category || 'Lore',
                aliases: normalizeStringArray(curObj.aliases),
                keywords: normalizeStringArray(curObj.keywords),
                content: textBody,
                knownBy: normalizeStringArray(curObj.knownby),
            });
        } else if (curTier === 'state' && (curObj.character || curObj.name || curObj.title || textBody)) {
            out.states.push({
                character: curObj.character || curObj.name || curObj.title || 'Unknown',
                location: curObj.location || '',
                mood: curObj.mood || '',
                status: curObj.status || '',
                inventory: curObj.inventory || '',
                relationships: curObj.relationships || '',
                goals: curObj.goals || '',
                content: textBody,
            });
        } else if (curTier === 'secret' && (curObj.title || curObj.secret || textBody)) {
            out.secrets.push({
                title: curObj.title || 'Secret',
                secret: curObj.secret || textBody,
                knownBy: normalizeStringArray(curObj.knownby),
                unknownTo: normalizeStringArray(curObj.unknownto),
                severity: curObj.severity || 'medium',
                keywords: normalizeStringArray(curObj.keywords),
            });
        } else if (curTier === 'pinned' && (curObj.title || textBody)) {
            out.pinned.push({
                title: curObj.title || 'Pinned Fact',
                content: textBody || curObj.title,
                category: curObj.category || 'Canon',
            });
        }
        curObj = {};
    };

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const hdr = line.match(/^\[?(RECAP|CHAPTER|WIKI|STATE|SECRET|PINNED)\]?\s*:?\s*(.*)$/i);
        if (hdr) {
            flush();
            curTier = hdr[1].toLowerCase();
            if (hdr[2]) curObj.title = hdr[2].trim();
            continue;
        }
        const kv = line.match(/^([A-Za-z][A-Za-z0-9 _-]{1,24})\s*:\s*(.+)$/);
        if (kv && curTier) {
            const key = kv[1].toLowerCase().replace(/[\s_-]+/g, '');
            curObj[key] = kv[2].trim();
        } else if (curTier) {
            curObj.content = curObj.content ? `${curObj.content} ${line}` : line;
        }
    }
    flush();
    return out;
}

function parseStructuredMemoryOutput(rawText) {
    let cleaned = String(rawText || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
        .replace(new RegExp('\\x60\\x60\\x60(?:json)?', 'gi'), '')
        .replace(/\x60\x60\x60/g, '')
        .trim();

    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        const rawCandidate = cleaned.slice(firstBrace, lastBrace + 1);
        let parsed = null;
        try {
            parsed = JSON.parse(rawCandidate);
        } catch {
            try {
                parsed = JSON.parse(rawCandidate.replace(/,\s*([}\]])/g, '$1'));
            } catch { /* fall through */ }
        }
        if (isPlainObj(parsed)) {
            const res = emptyParsedResult();
            for (const k of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
                if (Array.isArray(parsed[k])) res[k] = parsed[k];
            }
            if (isPlainObj(parsed.chapter)) res.chapter = parsed.chapter;
            return { ok: true, mode: 'json', data: res };
        }
    }

    const salvaged = emptyParsedResult();
    let count = 0;
    for (const k of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
        const arr = salvageJsonArrayByKey(cleaned, k);
        if (arr.length) {
            salvaged[k] = arr;
            count += arr.length;
        }
    }
    const salvagedChapter = salvageJsonObjectByKey(cleaned, 'chapter');
    if (salvagedChapter) {
        salvaged.chapter = salvagedChapter;
        count++;
    }
    if (count > 0) return { ok: true, mode: 'partial-json', data: salvaged };

    const tagged = parseTagFallbackBlocks(cleaned);
    const tagCount = tagged.recaps.length + tagged.chapters.length + tagged.wiki.length + tagged.states.length + tagged.secrets.length + tagged.pinned.length;
    if (tagCount > 0) return { ok: true, mode: 'tag-fallback', data: tagged };

    return { ok: false, mode: 'failed', data: emptyParsedResult() };
}

function getActiveGroup(ctx) {
    if (!ctx?.groupId || !Array.isArray(ctx?.groups)) return null;
    return ctx.groups.find(g => g.id === ctx.groupId) || null;
}

function getActiveWkwLorebookNames(context = null) {
    const ctx = context || getActiveContext();
    const names = new Set();
    const add = value => {
        const name = String(value || '').trim();
        if (name) names.add(name);
    };
    for (const name of (Array.isArray(selected_world_info) ? selected_world_info : [])) add(name);
    add(ctx.chatMetadata?.world_info || getActiveChatMetadata()?.world_info);
    add(ctx.powerUserSettings?.persona_description_lorebook);

    const cards = [];
    const group = getActiveGroup(ctx);
    if (Array.isArray(group?.members)) {
        for (const member of group.members) {
            const avatar = String(member || '').trim();
            const card = (ctx.characters || []).find(character => character?.avatar === avatar);
            if (card) cards.push(card);
        }
    } else {
        const activeCard = Array.isArray(ctx.characters) ? ctx.characters[Number(ctx.characterId)] : null;
        if (activeCard) cards.push(activeCard);
    }
    for (const card of cards) {
        add(card?.data?.extensions?.world);
        const avatar = String(card?.avatar || '').trim();
        const auxiliary = Array.isArray(world_info?.charLore)
            ? world_info.charLore.find(record => record?.name === avatar)?.extraBooks
            : [];
        for (const name of (Array.isArray(auxiliary) ? auxiliary : [])) add(name);
    }
    return [...names].filter(name => !Array.isArray(world_names) || world_names.includes(name));
}

async function refreshWkwLorebookPeople(context = null) {
    const ctx = context || getActiveContext();
    const bookNames = getActiveWkwLorebookNames(ctx);
    const scopeSig = bookNames.slice().sort().join('|');
    // Re-read the active book cache on each scan so edits made in SillyTavern
    // are reflected without any additional model/API extraction call.
    const loaded = await Promise.all(bookNames.map(async name => {
        try { return { name, data: await loadWorldInfo(name) }; }
        catch (err) {
            debugLog('WKW could not read active World Info book:', name, err?.message || err);
            return { name, data: null };
        }
    }));
    const personTypes = new Set(['character', 'characters', 'person', 'people', 'npc', 'npcs', 'creature', 'creatures']);
    const people = new Map();
    for (const { name: bookName, data } of loaded) {
        if (!isPlainObj(data?.entries)) continue;
        for (const [entryId, entry] of Object.entries(data.entries)) {
            if (!isPlainObj(entry)) continue;
            const ext = isPlainObj(entry.extensions) ? entry.extensions : {};
            const nmMeta = isPlainObj(ext.nexusMemory) ? ext.nexusMemory : {};
            const explicitValues = [
                ext.entityType, ext.category, ext.kind,
                nmMeta.entityType, nmMeta.category,
                ...(Array.isArray(entry.tags) ? entry.tags : []),
                ...(Array.isArray(ext.tags) ? ext.tags : []),
            ].map(value => String(value || '').trim().toLowerCase());
            const contentHead = String(entry.content || '').split(/\r?\n/).slice(0, 8).join('\n');
            const explicitContentType = /^(?:entity\s*type|character\s*type|category)\s*:\s*(?:character|person|npc|creature)s?\b/im.test(contentHead);
            const comment = String(entry.comment || '').trim();
            const taggedComment = /^\[(?:character|person|npc|creature)\]\s*/i.test(comment);
            const explicitlyPerson = explicitValues.some(value => personTypes.has(value))
                || explicitContentType || taggedComment;
            if (!explicitlyPerson) continue;
            const cleanComment = taggedComment ? comment.replace(/^\[(?:character|person|npc|creature)\]\s*/i, '').trim() : comment;
            const primaryName = String(ext.name || nmMeta.name || entry.name || cleanComment
                || (Array.isArray(entry.key) ? entry.key[0] : '') || '').trim();
            if (!primaryName) continue;
            const aliases = [
                ...(Array.isArray(ext.aliases) ? ext.aliases : []),
                ...(Array.isArray(nmMeta.aliases) ? nmMeta.aliases : []),
                ...(Array.isArray(entry.aliases) ? entry.aliases : []),
                ...(Array.isArray(entry.key) ? entry.key.slice(1) : []),
            ].map(value => String(value || '').trim()).filter(Boolean);
            const key = normalizeName(primaryName);
            if (!people.has(key)) people.set(key, {
                name: primaryName,
                aliases: [...new Set(aliases)],
                source: { type: 'world-info', book: bookName, entryId: String(entry.uid ?? entryId) },
            });
        }
    }
    wkwRuntime.lorebookPeople = [...people.values()];
    wkwRuntime.lorebookScopeSig = scopeSig;
    return wkwRuntime.lorebookPeople;
}

function getKnownChatCharacters(context = null) {
    const ctx = context || getActiveContext();
    const names = new Map();
    const canonicalIdentityKeys = new Set();
    const identityAliasCandidates = [];
    const messages = getActiveChat();
    const chatText = messages.map(message => String(message?.mes || '')).join('\n');
    const add = value => {
        const name = String(value || '').trim();
        if (!name || /^(?:system|assistant|user|narrator)$/i.test(name)) return;
        const key = normalizeName(name);
        if (key && !names.has(key)) names.set(key, name);
    };
    const mentionedInChat = value => {
        const name = String(value || '').trim();
        if (!name) return false;
        if (messages.some(message => normalizeName(message?.name || '') === normalizeName(name))) return true;
        return textContainsTerm(chatText.toLocaleLowerCase(), name.toLocaleLowerCase());
    };

    // A character-card title is metadata, not proof that the title names a
    // person. In particular, narrator/world cards may be named after places,
    // schools, factions, or settings. Never seed WKW from name2/character.name.
    const activeCardName = normalizeName(ctx.name2 || ctx.character?.name || ctx.characterName || '');

    // Active group membership is direct story-cast evidence. Do not require
    // every member to have spoken or been named in the transcript already.
    const activeGroup = getActiveGroup(ctx);
    if (Array.isArray(activeGroup?.members)) {
        for (const member of activeGroup.members) {
            if (typeof member === 'string') {
                const memberKey = member.replace(/\.(png|webp|jpe?g)$/i, '').toLowerCase();
                const card = Array.isArray(ctx.characters)
                    ? ctx.characters.find(ch => String(ch?.avatar || '').toLowerCase() === member.toLowerCase()
                        || String(ch?.avatar || '').replace(/\.(png|webp|jpe?g)$/i, '').toLowerCase() === memberKey)
                    : null;
                if (card?.name) { add(card.name); canonicalIdentityKeys.add(normalizeName(card.name)); }
            } else if (member?.name) {
                add(member.name);
                canonicalIdentityKeys.add(normalizeName(member.name));
            } else if (member?.avatar && Array.isArray(ctx.characters)) {
                const card = ctx.characters.find(ch => ch?.avatar === member.avatar);
                if (card?.name) { add(card.name); canonicalIdentityKeys.add(normalizeName(card.name)); }
            }
        }
    }

    // Wiki entries count only when explicitly classified as people/characters
    // AND actually mentioned in this chat. Relationship, location, faction,
    // and generic entity records are not cast members.
    const mem = getChatMemory();
    const personTypes = new Set(['character', 'characters', 'person', 'people', 'npc', 'npcs', 'creature', 'creatures']);
    for (const entry of (mem?.tiers?.wiki || [])) {
        if (!isPlainObj(entry)) continue;
        const type = String(entry.entityType || entry.attributes?.entityType || entry.attributes?.sourceCategory || '').trim().toLowerCase();
        const category = String(entry.category || '').trim().toLowerCase();
        if (!(personTypes.has(type) || ['character', 'person', 'npc'].includes(category))) continue;
        const aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
        if (mentionedInChat(entry.name) || aliases.some(mentionedInChat)) {
            add(entry.name);
            canonicalIdentityKeys.add(normalizeName(entry.name));
        }
        for (const alias of aliases) identityAliasCandidates.push({ alias, canonical: entry.name });
    }

    // Explicitly person-classified entries from the active story's Lorebooks
    // are cast evidence even before the character has appeared in chat.
    for (const person of (wkwRuntime.lorebookPeople || [])) {
        add(person.name);
        canonicalIdentityKeys.add(normalizeName(person.name));
        for (const alias of (person.aliases || [])) identityAliasCandidates.push({ alias, canonical: person.name });
    }

    // Actual in-chat speakers are direct identity evidence, except the active
    // card's own display name because it may be a narrator/world card.
    for (const message of messages) {
        const speaker = String(message?.name || '').trim();
        if (speaker && normalizeName(speaker) !== normalizeName(ctx.name1 || '')
            && normalizeName(speaker) !== activeCardName) add(speaker);
    }

    const canonicalNames = [...names.values()];
    const aliasTargets = new Map();
    for (const { alias, canonical } of identityAliasCandidates) {
        const aliasKey = normalizeName(alias);
        const canonicalKey = normalizeName(canonical);
        if (!aliasKey || !canonicalKey || aliasKey === canonicalKey || canonicalIdentityKeys.has(aliasKey)) continue;
        if (!aliasTargets.has(aliasKey)) aliasTargets.set(aliasKey, new Set());
        aliasTargets.get(aliasKey).add(canonical);
    }
    const resolvedNames = canonicalNames.map(name => {
        const targets = aliasTargets.get(normalizeName(name));
        return targets?.size === 1 ? [...targets][0] : name;
    });
    return canonicalizeWkwCharacterNames(resolvedNames);
}

// Tight active-scene window (in messages) used to decide who is "present" for epistemic isolation.
// Single multi-character narrator cards speak as one `msg.name`, so presence must also be detected
// from in-message narrative mentions/actions, not `msg.name` alone.
const SCENE_WINDOW_MSGS = 3;

function scanScenePresence(maxIdx, knownChars) {
    const msgs = getActiveChat();
    const presence = {}; // charName -> lastSeenMsgIdx
    const tightStart = Math.max(0, maxIdx - SCENE_WINDOW_MSGS + 1);
    for (let i = tightStart; i <= maxIdx; i++) {
        const m = msgs[i];
        if (!m) continue;
        const speaker = String(m.name || '').trim();
        if (speaker && knownChars.includes(speaker)) presence[speaker] = i;
        const text = String(m.mes || '');
        if (text.trim()) {
            const lower = text.toLowerCase();
            for (const c of knownChars) {
                if (c && textContainsTerm(lower, String(c).toLowerCase())) presence[c] = i;
            }
        }
    }
    return presence;
}

function getRecentChatWindow(lookbackCount, upToIdx = null) {
    const msgs = getActiveChat();
    const maxIdx = upToIdx === null ? msgs.length - 1 : Math.min(msgs.length - 1, upToIdx);
    const start = Math.max(0, maxIdx - Math.max(1, lookbackCount) + 1);
    const lines = [];
    for (let i = start; i <= maxIdx; i++) {
        if (msgs[i]) lines.push(`${msgs[i].name || ''}: ${stripThinkingAndRegex(msgs[i].mes || '')}`);
    }
    const combined = lines.join('\n').toLowerCase();
    const knownChars = getKnownChatCharacters();
    const presence = scanScenePresence(maxIdx, knownChars);
    const presentChars = knownChars.filter(c => presence[c] !== undefined);
    // Persist scene presence for inspectors / catch-up recaps; absent chars drop out after the tight window.
    try {
        const mem = getChatMemory();
        if (isPlainObj(mem)) mem.scenePresence = presence;
    } catch { /* best-effort */ }
    return { combined, presentChars, maxIdx, presence };
}

// Build a catch-up recap of public events a character missed while away from the scene.
// Only non-secret, publicly witnessed events (recaps/wiki where the char is an actor or
// actors/unattributed) after their lastSeen are included — never hidden secrets.
function buildCatchUpRecap(charName, mem, upToIdx) {
    if (!charName || !isPlainObj(mem)) return '';
    const lastSeen = mem.scenePresence && typeof mem.scenePresence[charName] === 'number' ? mem.scenePresence[charName] : -1;
    if (lastSeen < 0) return '';
    const target = String(charName).toLowerCase();
    const events = [];
    for (const r of (mem.tiers.recaps || [])) {
        const idx = typeof r.msgIndex === 'number' ? r.msgIndex : (typeof r.msgEnd === 'number' ? r.msgEnd : -1);
        if (idx < 0 || idx <= lastSeen || idx > upToIdx) continue;
        const actors = (r.actors || []).map(String).map(s => s.toLowerCase());
        if (!actors.length || actors.includes(target)) {
            events.push(`- [Recap] ${r.title || 'Scene'}: ${r.content || ''}`);
        }
    }
    for (const w of (mem.tiers.wiki || [])) {
        const idx = typeof w.msgIndex === 'number' ? w.msgIndex : -1;
        if (idx < 0 || idx <= lastSeen || idx > upToIdx) continue;
        events.push(`- [Wiki] ${w.name || 'Entity'}: ${w.content || ''}`);
    }
    if (!events.length) return '';
    return `Catch-up for ${charName} (events missed while away):\n${events.join('\n')}`;
}

function computeDiffItems(parsedData, msgEndIdx, presentChars) {
    const mem = getChatMemory();
    const s = getSettings();
    const items = [];
    // secondhand: an event is secondhand when its witnesses are recorded but none are present in the scene.
    const isSecondhand = (list) => {
        const arr = Array.isArray(list) ? list : [];
        if (!arr.length || !presentChars.length) return false;
        return !arr.some(a => presentChars.some(p => String(p).toLowerCase() === String(a).toLowerCase()));
    };

    const checkProtectedOrDup = (tier, keyText, bodyText, matcherFn, { exactStateCompare = false, disableNearDuplicate = false } = {}) => {
        const existing = mem.tiers[tier].find(matcherFn);
        if (existing) {
            if (s.preserveManualEdits && (existing.manualEdited || existing.pinned)) {
                return { action: 'skip-protected', existingId: existing.id, protectedSkip: true };
            }
            const oldBody = existing.content || existing.secret || '';
            if (exactStateCompare) {
                const normOld = String(oldBody).trim().replace(/\s+/g, ' ').toLowerCase();
                const normNew = String(bodyText).trim().replace(/\s+/g, ' ').toLowerCase();
                return normOld === normNew
                    ? { action: 'dedup', existingId: existing.id, protectedSkip: false }
                    : { action: 'update', existingId: existing.id, protectedSkip: false };
            }
            const sim = jaccardSim(bodyText, oldBody);
            if (sim >= 0.88) {
                return { action: 'dedup', existingId: existing.id, protectedSkip: false };
            }
            return { action: 'update', existingId: existing.id, protectedSkip: false };
        }
        const nearDup = disableNearDuplicate ? null : mem.tiers[tier].find(e => jaccardSim(`${keyText} ${bodyText}`, `${e.title || e.name || e.character || ''} ${e.content || e.secret || ''}`) >= 0.85);
        if (nearDup) return { action: 'dedup', existingId: nearDup.id, protectedSkip: false };
        return { action: 'add', existingId: null, protectedSkip: false };
    };

    for (const r of (parsedData.recaps || [])) {
        if (!r?.content && !r?.title) continue;
        const status = checkProtectedOrDup('recaps', r.title || '', r.content || '', e => e.title && r.title && e.title.toLowerCase() === r.title.toLowerCase() && e.msgIndex === msgEndIdx);
        const rActors = normalizeStringArray(r.actors);
        items.push({
            id: uid('diff'),
            tier: 'recaps',
            title: r.title || `Scene @ #${msgEndIdx + 1}`,
            content: r.content || '',
            meta: { actors: rActors, secondhand: isSecondhand(rActors) },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    const identityContext = buildSemanticStoryContext();
    const explicitIdentity = identityContext.character_card_identity;
    for (const w of (parsedData.wiki || [])) {
        if (!w?.name && !w?.content) continue;
        const isEntity = String(w.category || '').toLowerCase() === 'entity';
        const sourceKeys = normalizeStringArray([
            ...(Array.isArray(w.sourceRecordKeys) ? w.sourceRecordKeys : []),
            ...(Array.isArray(w.sourceKeys) ? w.sourceKeys : []),
            w.source_key, w.sourceKey, w.sourceRecordId,
        ]);
        const icaKeys = normalizeStringArray([
            ...(Array.isArray(w.icaCharacterKeys) ? w.icaCharacterKeys : []),
            w.icaKey, w.characterKey,
        ]);
        let resolvedEntity = null;
        let identityAmbiguous = false;
        if (isEntity) {
            const identityCheck = assessCharacterIdentityCandidate(w.name, {
                character_card_title: identityContext.character_card_title,
                scenario_title: identityContext.scenario_title,
                explicitCharacterIdentity: Boolean(explicitIdentity)
                    && String(w.name || '').trim().toLocaleLowerCase() === explicitIdentity.trim().toLocaleLowerCase(),
            });
            if (!identityCheck.accepted) {
                debugLog('Rejected title-only entity candidate:', w.name, identityCheck.reason);
                continue;
            }
            const resolution = resolveIdentityReference({ name: w.name, sourceKeys, icaKeys }, identityContext.workspaceEntities);
            resolvedEntity = resolution.status === 'resolved' ? resolution.entity : null;
            identityAmbiguous = resolution.status === 'ambiguous';
            if (identityAmbiguous) debugLog('Preserving ambiguous entity identity without reconciliation merge:', w.name, resolution.reason);
        }
        const fullContent = String(w.content || '');
        const validSegments = Array.isArray(w.segments) && w.segments.length > 1
            && w.segments.every(part => part && typeof part.content === 'string'
                && typeof part.title === 'string' && part.title.trim()
                && part.title.trim().length <= 56
                && SEMANTIC_WIKI_CATEGORIES.includes(part.category))
            && w.segments.map(part => part.content).join('') === fullContent;
        const parts = validSegments ? w.segments : [w];
        for (const part of parts) {
            const name = String((isEntity && resolvedEntity?.name) || part.title || part.name || w.name || 'Entity').trim();
            const content = String(part.content ?? fullContent);
            const kb = normalizeStringArray(w.knownBy);
            const distinctIdentity = (entry) => isEntity && hasConflictingCanonicalIdentity(
                { sourceRecordKeys: sourceKeys, icaCharacterKeys: icaKeys }, entry);
            const status = identityAmbiguous
                ? { action: 'add', existingId: null, protectedSkip: false }
                : ((isEntity && (sourceKeys.length || icaKeys.length))
                    ? checkProtectedOrDup('wiki', name, content,
                        e => !distinctIdentity(e) && e.name?.toLowerCase() === name.toLowerCase(),
                        { disableNearDuplicate: Boolean(sourceKeys.length || icaKeys.length) })
                    : checkProtectedOrDup('wiki', name, content, e => e.name?.toLowerCase() === name.toLowerCase()));
            items.push({
                id: uid('diff'),
                tier: 'wiki',
                title: name,
                content,
                meta: {
                    category: part.category || w.category || 'Lore',
                    aliases: validSegments && part !== parts[0] ? [] : normalizeStringArray(w.aliases),
                    keywords: validSegments && part !== parts[0] ? [] : normalizeStringArray(w.keywords?.length ? w.keywords : [name]),
                    knownBy: kb,
                    facts: Array.isArray(w.facts) ? w.facts : [],
                    secondhand: isSecondhand(kb),
                    sourceRecordKeys: sourceKeys,
                    icaCharacterKeys: icaKeys,
                    identityAmbiguous,
                },
                ...status,
                checked: !status.protectedSkip && status.action !== 'dedup',
            });
        }
    }

    for (const st of (parsedData.states || [])) {
        if (!st?.character) continue;
        const sourceKeys = normalizeStringArray([
            ...(Array.isArray(st.sourceRecordKeys) ? st.sourceRecordKeys : []),
            ...(Array.isArray(st.sourceKeys) ? st.sourceKeys : []),
            st.source_key, st.sourceKey, st.sourceRecordId,
        ]);
        const icaKeys = normalizeStringArray([
            ...(Array.isArray(st.icaCharacterKeys) ? st.icaCharacterKeys : []),
            st.icaKey, st.characterKey,
        ]);
        const stateIdentityCheck = assessCharacterIdentityCandidate(st.character, {
            character_card_title: identityContext.character_card_title,
            scenario_title: identityContext.scenario_title,
            explicitCharacterIdentity: Boolean(explicitIdentity)
                && String(st.character || '').trim().toLocaleLowerCase() === explicitIdentity.trim().toLocaleLowerCase(),
        });
        if (!stateIdentityCheck.accepted) {
            debugLog('Rejected title-only character state:', st.character, stateIdentityCheck.reason);
            continue;
        }
        const stateResolution = resolveIdentityReference({ name: st.character, sourceKeys, icaKeys }, identityContext.workspaceEntities);
        const stateName = stateResolution.status === 'resolved' ? stateResolution.entity.name : st.character;
        const identityAmbiguous = stateResolution.status === 'ambiguous';
        if (identityAmbiguous) debugLog('Preserving ambiguous character state identity without reconciliation merge:', st.character, stateResolution.reason);
        const summary = [
            st.location ? `Location: ${st.location}` : '',
            st.mood ? `Mood: ${st.mood}` : '',
            st.status ? `Status: ${st.status}` : '',
            st.inventory ? `Inventory: ${st.inventory}` : '',
            st.relationships ? `Relationships: ${st.relationships}` : '',
            st.goals ? `Goals: ${st.goals}` : '',
            st.content || '',
        ].filter(Boolean).join(' | ');
        const status = identityAmbiguous
            ? { action: 'add', existingId: null, protectedSkip: false }
            : checkProtectedOrDup(
                'states',
                stateName,
                summary,
                e => !hasConflictingCanonicalIdentity({ sourceRecordKeys: sourceKeys, icaCharacterKeys: icaKeys }, e)
                    && e.character?.toLowerCase() === stateName.toLowerCase(),
                { exactStateCompare: true, disableNearDuplicate: Boolean(sourceKeys.length || icaKeys.length) },
            );
        items.push({
            id: uid('diff'),
            tier: 'states',
            title: stateName,
            content: summary,
            meta: {
                character: stateName,
                location: st.location || '',
                mood: st.mood || '',
                status: st.status || '',
                inventory: st.inventory || '',
                relationships: st.relationships || '',
                goals: st.goals || '',
                sourceRecordKeys: sourceKeys,
                icaCharacterKeys: icaKeys,
                identityAmbiguous,
            },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const sec of (parsedData.secrets || [])) {
        if (!sec?.secret && !sec?.title) continue;
        let unknownTo = normalizeStringArray(sec.unknownTo);
        let knownBy = normalizeStringArray(sec.knownBy);
        if (!knownBy.length) {
            knownBy = [];
            if (!unknownTo.length) unknownTo = [...presentChars];
        } else if (!unknownTo.length) {
            const knownLower = new Set(knownBy.map(n => n.toLowerCase()));
            unknownTo = presentChars.filter(c => !knownLower.has(c.toLowerCase()));
        }
        const status = checkProtectedOrDup('secrets', sec.title || '', sec.secret || '', e => e.title?.toLowerCase() === String(sec.title || '').toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'secrets',
            title: sec.title || 'Secret',
            content: sec.secret || '',
            meta: {
                knownBy,
                unknownTo,
                suspectedBy: normalizeStringArray(sec.suspectedBy),
                hidingFrom: normalizeStringArray(sec.hidingFrom),
                falseBeliefs: Array.isArray(sec.falseBeliefs)
                    ? sec.falseBeliefs.map(fb => typeof fb === 'string' ? { character: fb.trim(), belief: '' } : fb)
                    : [],
                severity: sec.severity || 'medium',
                keywords: normalizeStringArray(sec.keywords),
                facts: Array.isArray(sec.facts) ? sec.facts : [],
            },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const p of (parsedData.pinned || [])) {
        if (!p?.content && !p?.title) continue;
        const status = checkProtectedOrDup('pinned', p.title || '', p.content || '', e => e.title?.toLowerCase() === String(p.title || '').toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'pinned',
            title: p.title || 'Canon Fact',
            content: p.content || p.title || '',
            meta: { category: p.category || 'Canon' },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    if (s.canonFactGuard !== false) {
        for (const it of items) {
            if (!it.checked || !['recaps', 'states', 'secrets'].includes(it.tier)) continue;
            if (it.action !== 'add' && it.action !== 'update') continue;
            const check = validateAgainstPinnedCanon(it, mem);
            if (!check.ok) {
                it.canonConflict = true;
                it.canonConflicts = check.conflicts || [];
                it.checked = false;
                it.action = 'canon-conflict';
            }
        }
    }

    return items;
}

async function applyDiffItems(items, msgEndIdx, label = 'Extraction Apply') {
    const mem = getChatMemory();
    const s = getSettings();
    let applied = 0;
    let deduped = 0;
    let skipped = 0;
    let staticTouched = false;

    const hasChecked = items.some(it => it.checked);
    if (hasChecked) {
        createCheckpoint(label);
    }

    const zones = s.injectionZone || {};
    for (const it of items) {
        if (!it.checked) {
            if (it.action === 'dedup') deduped++;
            else skipped++;
            continue;
        }
        if (s.canonFactGuard !== false && ['recaps', 'states', 'secrets'].includes(it.tier)) {
            const canonCheck = validateAgainstPinnedCanon(it, mem);
            if (!canonCheck.ok && !it.forceOverride) {
                it.canonConflict = true;
                it.canonConflicts = canonCheck.conflicts || [];
                it.action = 'canon-conflict';
                skipped++;
                continue;
            }
            // forceOverride lets a reviewer deliberately apply a canon-conflicting entry.
            if (it.forceOverride) it.canonConflict = false;
        }
        if (zones[it.tier] === 'static' || it.tier === 'chapters' || it.tier === 'pinned') {
            staticTouched = true;
        }

        const baseFields = {
            msgIndex: msgEndIdx,
            timestamp: Date.now(),
            pinned: it.tier === 'pinned',
            manualEdited: Boolean(it.manualEdited),
        };

        if (it.action === 'update' && it.existingId) {
            const idx = mem.tiers[it.tier].findIndex(e => e.id === it.existingId);
            if (idx >= 0) {
                const prev = mem.tiers[it.tier][idx];
                if (s.preserveManualEdits && (prev.manualEdited || prev.pinned) && !it.forceOverride) {
                    skipped++;
                    continue;
                }
                const cleanMeta = { ...it.meta };
                if (it.tier === 'states') {
                    for (const k of ['location', 'mood', 'status', 'inventory', 'relationships', 'goals']) {
                        if (!cleanMeta[k] && prev[k]) cleanMeta[k] = prev[k];
                    }
                }
                const updated = { ...prev, ...baseFields, ...cleanMeta, pinned: prev.pinned || it.tier === 'pinned' };
                if (it.tier === 'wiki') { updated.name = normalizeImportedTitle({ name: it.title }, it.content); updated.content = it.content; updated.category = classifyImportedWikiCategory({ type: 'entity', category: cleanMeta.category || prev.category || 'Lore' }); updated.semanticCategory = updated.category; updated.semanticTitle = updated.name; updated.semanticClassificationVersion = 1; updated.semanticClassificationStatus = 'complete'; delete updated.semanticSegments; }
                else if (it.tier === 'secrets') { updated.title = normalizeImportedSecretTitle({ title: it.title, name: cleanMeta.name, keys: cleanMeta.keys || cleanMeta.keywords, summary: cleanMeta.summary }, it.content); updated.secret = it.content; }
                else if (it.tier === 'states') { updated.character = it.meta?.character || it.title; updated.content = it.content; }
                else { updated.title = it.title; updated.content = it.content; }
                mem.tiers[it.tier][idx] = updated;
                applied++;
                continue;
            }
        }

        if (it.tier === 'recaps') {
            mem.tiers.recaps.push({ id: uid('rec'), title: it.title, content: it.content, actors: it.meta?.actors || [], secondhand: it.meta?.secondhand || false, msgStart: msgEndIdx, msgEnd: msgEndIdx, ...baseFields });
        } else if (it.tier === 'chapters') {
            const chapterNum = Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1;
            mem.tiers.chapters.push({ id: uid('chap'), chapterNum, title: it.title, content: it.content, tags: it.meta?.tags || [], msgStart: msgEndIdx, msgEnd: msgEndIdx, ...baseFields });
        } else if (it.tier === 'wiki') {
            const wikiCategory = classifyImportedWikiCategory({ type: 'entity', category: it.meta?.category || 'Lore' });
            const wikiTitle = normalizeImportedTitle({ name: it.title }, it.content);
            mem.tiers.wiki.push({ id: uid('wik'), name: wikiTitle, category: wikiCategory,
                semanticCategory: wikiCategory, semanticTitle: wikiTitle,
                semanticClassificationVersion: 1, semanticClassificationStatus: 'complete',
                aliases: it.meta?.aliases || [], keywords: it.meta?.keywords || [it.title], content: it.content,
                knownBy: it.meta?.knownBy || [], secondhand: it.meta?.secondhand || false, ...baseFields });
        } else if (it.tier === 'states') {
            mem.tiers.states.push({ id: uid('sta'), character: it.meta?.character || it.title, location: it.meta?.location || '', mood: it.meta?.mood || '', status: it.meta?.status || '', inventory: it.meta?.inventory || '', relationships: it.meta?.relationships || '', goals: it.meta?.goals || '', content: it.content, ...baseFields });
        } else if (it.tier === 'secrets') {
            mem.tiers.secrets.push({ id: uid('sec'), title: normalizeImportedSecretTitle({ title: it.title, name: it.meta?.name, keys: it.meta?.keys || it.meta?.keywords, summary: it.meta?.summary }, it.content), secret: it.content, knownBy: it.meta?.knownBy || [], unknownTo: it.meta?.unknownTo || [], severity: it.meta?.severity || 'medium', keywords: it.meta?.keywords || [], suspectedBy: it.meta?.suspectedBy || [], falseBeliefs: it.meta?.falseBeliefs || [], hidingFrom: it.meta?.hidingFrom || [], ...baseFields });
        } else if (it.tier === 'pinned') {
            mem.tiers.pinned.push({ id: uid('pin'), title: it.title, content: it.content, category: it.meta?.category || 'Canon', ...baseFields, pinned: true });
        }
        applied++;
    }

    mem.stats.done = (mem.stats.done || 0) + applied;
    mem.stats.skip = (mem.stats.skip || 0) + skipped;
    mem.stats.dedup = (mem.stats.dedup || 0) + deduped;
    if (staticTouched && !s.cacheLockMode) invalidateCacheLock();

    await saveChatMemory();
    // A changed static tier must replace the cached snapshot immediately.
    buildInjectionPrompts({ forceRefreshStatic: staticTouched });
    updateStatusPill();
    return { applied, skipped, deduped };
}

// ============================================================================
// Automatic Memory Reconciliation Engine
// ============================================================================
// Compares newly extracted information against existing memory before committing
// changes. Supports CREATE / UPDATE / MERGE / SUPERSEDE / DISPROVE / ARCHIVE /
// KNOWLEDGE_UPDATE operations with revision history, evidence tracking, confidence
// thresholds and canon protection. All lifecycle fields are optional and backward
// compatible: older entries without them are treated as 'active'.

const RECONCILE_OPS = {
    CREATE: 'create',
    UPDATE: 'update',
    MERGE: 'merge',
    SUPERSEDE: 'supersede',
    DISPROVE: 'disprove',
    ARCHIVE: 'archive',
    KNOWLEDGE_UPDATE: 'knowledge_update',
};

const ENTRY_STATUS = {
    ACTIVE: 'active',
    SUPERSEDED: 'superseded',
    DISPROVEN: 'disproven',
    ARCHIVED: 'archived',
};

const CONFIDENCE = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };

const STATE_FIELDS = ['location', 'mood', 'status', 'inventory', 'relationships', 'goals'];

function normalizeReconcileEntry(entry) {
    if (!isPlainObj(entry)) return entry;
    if (typeof entry.status !== 'string') entry.status = ENTRY_STATUS.ACTIVE;
    if (!Array.isArray(entry.revisions)) entry.revisions = [];
    if (!isPlainObj(entry.evidence)) entry.evidence = {};
    return entry;
}

function hydrateEntryReconcileFields(entry) {
    if (!isPlainObj(entry)) return entry;
    normalizeReconcileEntry(entry);
    if (typeof entry.supersededBy !== 'string' && entry.supersededBy != null) entry.supersededBy = String(entry.supersededBy || '');
    if (typeof entry.supersedes !== 'string' && entry.supersedes != null) entry.supersedes = String(entry.supersedes || '');
    return entry;
}

function isEntryActive(entry) {
    return isPlainObj(entry) && entry.status === ENTRY_STATUS.ACTIVE;
}

// An entry is "current truth" for injection if it is active or has no lifecycle
// status (legacy entries). Superseded/disproven/archived entries are excluded
// from ordinary current-memory injection but remain stored and retrievable.
function isCurrentEntry(entry) {
    if (!isPlainObj(entry)) return false;
    const st = entry.status;
    return st === ENTRY_STATUS.ACTIVE || st === undefined || st === null || st === '';
}

function revisionRecord(op, previousValues, newValues, sourceMsgIdx, evidence, reason, confidence) {
    return {
        op,
        previousValues: isPlainObj(previousValues) ? deepClone(previousValues) : {},
        newValues: isPlainObj(newValues) ? deepClone(newValues) : {},
        sourceMsgIdx: typeof sourceMsgIdx === 'number' ? sourceMsgIdx : -1,
        timestamp: Date.now(),
        evidence: isPlainObj(evidence) ? deepClone(evidence) : {},
        reason: String(reason || ''),
        confidence: confidence || CONFIDENCE.MEDIUM,
    };
}

function pushRevision(entry, rec) {
    if (!isPlainObj(entry)) return;
    if (!Array.isArray(entry.revisions)) entry.revisions = [];
    entry.revisions.push(rec);
    if (entry.revisions.length > 50) entry.revisions = entry.revisions.slice(-50);
}

function entryMatchKey(tier, entry) {
    if (!isPlainObj(entry)) return '';
    const title = String(entry.title || entry.name || entry.character || '').trim();
    return normalizeName(title);
}

function hasConflictingCanonicalIdentity(candidate, existing) {
    const values = (value) => Array.isArray(value) ? value.map(v => String(v || '').trim()).filter(Boolean)
        : (value == null || value === '' ? [] : [String(value).trim()]);
    const overlap = (a, b) => {
        const set = new Set(a.map(v => String(v).normalize('NFKC').toLocaleLowerCase()));
        return b.some(v => set.has(String(v).normalize('NFKC').toLocaleLowerCase()));
    };
    const candidateSources = values(candidate?.sourceRecordKeys || candidate?.sourceKeys);
    const existingSources = values(existing?.sourceRecordKeys || existing?.sourceKeys || existing?.source_key);
    const candidateIca = values(candidate?.icaCharacterKeys || candidate?.icaKeys);
    const existingIca = values(existing?.icaCharacterKeys || existing?.icaKeys || existing?.icaKey || existing?.characterKey);
    if (overlap(candidateSources, existingSources) || overlap(candidateIca, existingIca)) return false;
    return Boolean((candidateSources.length && existingSources.length) || (candidateIca.length && existingIca.length));
}

function findReconcileMatch(tier, candidate, mem) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return null;
    const list = mem.tiers[tier];
    if (!Array.isArray(list)) return null;
    const key = entryMatchKey(tier, candidate);
    if (!key) return null;
    // Prefer an exact same-key active entry.
    let best = null;
    let bestSim = 0;
    for (const entry of list) {
        if (!isPlainObj(entry)) continue;
        if (tier === 'wiki' && String(candidate.meta?.category || candidate.category || '').toLowerCase() === 'entity'
            && hasConflictingCanonicalIdentity(candidate.meta || candidate, entry)) continue;
        if (tier === 'states' && hasConflictingCanonicalIdentity(candidate.meta || candidate, entry)) continue;
        const eKey = entryMatchKey(tier, entry);
        if (!eKey) continue;
        if (eKey === key) {
            // Exact key match: exact same entry is a dedup; different content is a change candidate.
            return entry;
        }
        const sim = jaccardSim(`${entry.title || entry.name || entry.character || ''} ${getEntryText(tier, entry) || ''}`,
            `${candidate.title || candidate.name || candidate.character || ''} ${candidate.content || candidate.secret || ''}`);
        if (sim > bestSim) { bestSim = sim; best = entry; }
    }
    // Near-duplicate threshold for merge consideration.
    if (best && bestSim >= 0.72) return best;
    return null;
}

function statementTypeScore(statementType) {
    const t = String(statementType || '').toLowerCase();
    if (t === 'narration') return 0.9;
    if (t === 'directly_told' || t === 'told') return 0.75;
    if (t === 'dialogue') return 0.6;
    if (t === 'overheard') return 0.5;
    if (t === 'discovered' || t === 'independently_discovered') return 0.65;
    if (t === 'secondhand') return 0.35;
    if (t === 'suspected') return 0.2;
    if (t === 'speculation') return 0.25;
    if (t === 'deception' || t === 'belief' || t === 'rumour' || t === 'rumor') return 0.1;
    return 0.5;
}

function speakerReliabilityScore(reliable) {
    if (reliable === true) return 1.0;
    if (reliable === false) return 0.2;
    return 0.6; // unknown
}

function computeEvidenceConfidence(evidence) {
    if (!isPlainObj(evidence)) return CONFIDENCE.LOW;
    const st = statementTypeScore(evidence.statementType);
    const rel = speakerReliabilityScore(evidence.speakerReliable);
    const method = statementTypeScore(evidence.method);
    // Direct, well-attributed narration is strongest; speculation/deception/rumour are weak.
    let score = (st * 0.4) + (rel * 0.3) + (method * 0.3);
    if (evidence.conflictsWithCanon) score *= 0.25;
    if (evidence.conflictsWithExisting) score *= 0.7;
    if (evidence.temporaryCondition) score *= 0.9; // temporary changes are treated cautiously
    if (score >= 0.7) return CONFIDENCE.HIGH;
    if (score >= 0.4) return CONFIDENCE.MEDIUM;
    return CONFIDENCE.LOW;
}

function normalizeStatementType(v) {
    const t = String(v || '').toLowerCase();
    const map = {
        narration: 'narration', narrative: 'narration',
        told: 'directly_told', directly_told: 'directly_told',
        dialogue: 'dialogue', spoken: 'dialogue',
        overheard: 'overheard', heard: 'overheard',
        discovered: 'discovered', independently_discovered: 'discovered',
        secondhand: 'secondhand', indirect: 'secondhand',
        suspected: 'suspected', suspicion: 'suspected',
        speculation: 'speculation', speculation: 'speculation',
        deception: 'deception', lie: 'deception', false: 'deception',
        belief: 'belief', rumour: 'rumour', rumor: 'rumour',
    };
    return map[t] || t;
}

function buildEvidence(candidate, sourceMsgIdx, existing, mem) {
    const ev = isPlainObj(candidate.evidence) ? candidate.evidence : {};
    const statementType = normalizeStatementType(ev.statementType || candidate.statementType || 'narration');
    const method = normalizeStatementType(ev.method || candidate.method || 'narration');
    const conflictsWithCanon = Boolean(candidate.canonConflict);
    const conflictsWithExisting = Boolean(existing && reconcileFactPairsConflict(
        getEntryText(existing.tier || 'recaps', existing) || '',
        candidate.content || candidate.secret || '',
        existing.facts || [], candidate.meta?.facts || []
    ));
    return {
        sourceMsgIdx: typeof sourceMsgIdx === 'number' ? sourceMsgIdx : -1,
        sourceText: String(candidate.content || candidate.secret || candidate.title || '').slice(0, 300),
        statementType,
        method,
        speakerReliable: ev.speakerReliable !== undefined ? ev.speakerReliable : null,
        temporaryCondition: Boolean(ev.temporaryCondition || candidate.temporaryCondition),
        conflictsWithCanon,
        conflictsWithExisting,
    };
}

function classifyReconcileOperation(tier, existing, candidate, confidence, s) {
    // Manual-edit protection is absolute: a manually edited entry is never auto-overwritten,
    // even by high-confidence state-progression evidence.
    if (existing && existing.manualEdited && s.preserveManualEdits !== false) {
        return { op: RECONCILE_OPS.CREATE, reason: 'manually edited entry preserved; no auto-overwrite', confidence: CONFIDENCE.LOW, preserve: true };
    }
    // Pinned canon protection: pinned entries are protected from speculation, weak evidence,
    // rumours, and accidental changes. Genuine, high-confidence, explicitly confirmed
    // state-progression evidence (e.g. a sorting ceremony assigning a Hall) may update a
    // pinned entry in place, preserving its ID, pinned flag, metadata, aliases, categories
    // and relationships.
    if (existing && existing.pinned) {
        if (s.autoUpdatePinnedCanon !== false && isGenuineStateProgression(candidate, confidence)) {
            return { op: RECONCILE_OPS.UPDATE, reason: 'high-confidence explicit state progression updates pinned canon', confidence: CONFIDENCE.HIGH };
        }
        return { op: RECONCILE_OPS.CREATE, reason: 'pinned canon preserved against unconfirmed or weak evidence', confidence: CONFIDENCE.LOW, preserve: true };
    }
    if (tier === 'pinned') {
        // New pinned canon may be created, but an existing pinned entry is never
        // overwritten or duplicated by automatic reconciliation.
        if (existing) return { op: RECONCILE_OPS.CREATE, reason: 'pinned canon is never overwritten by reconciliation', confidence: CONFIDENCE.LOW, preserve: true };
        return { op: RECONCILE_OPS.CREATE, reason: 'new pinned canon entry', confidence: CONFIDENCE.HIGH };
    }
    if (!existing) {
        return { op: RECONCILE_OPS.CREATE, reason: 'no existing entry; creating new memory', confidence };
    }
    const oldBody = getEntryText(tier, existing) || '';
    const newBody = candidate.content || candidate.secret || '';
    const sameKey = entryMatchKey(tier, existing) === entryMatchKey(tier, candidate);
    const sim = jaccardSim(oldBody, newBody);
    if (sim >= 0.90 && normalizeFactValue(oldBody) === normalizeFactValue(newBody)) {
        return { op: RECONCILE_OPS.CREATE, reason: 'existing entry already equivalent; no change needed', confidence: CONFIDENCE.HIGH, dedup: true };
    }
    // Temporary vs permanent: temporary conditions update in place without superseding history.
    const isTemporary = Boolean(candidate.evidence && candidate.evidence.temporaryCondition);
    if (sameKey && tier === 'states') {
        // Character state: update in place (current state), keep history via revisions.
        return { op: RECONCILE_OPS.UPDATE, reason: 'character state updated in place', confidence };
    }
    if (sim >= 0.88) {
        // Near-identical restatement: dedup, possibly refresh evidence.
        return { op: RECONCILE_OPS.CREATE, reason: 'content near-identical to existing; deduplicated', confidence: CONFIDENCE.HIGH, dedup: true };
    }
    if (isTemporary) {
        return { op: RECONCILE_OPS.UPDATE, reason: 'temporary condition updated in place', confidence };
    }
    if (reconcileFactPairsConflict(oldBody, newBody, existing.facts || [], candidate.meta?.facts || [])) {
        // Direct contradiction of an established fact.
        if (confidence === CONFIDENCE.HIGH) {
            return { op: RECONCILE_OPS.SUPERSEDE, reason: 'reliable evidence supersedes outdated claim; history retained', confidence };
        }
        return { op: RECONCILE_OPS.CREATE, reason: 'conflicting evidence is ambiguous; preserving existing entry', confidence: CONFIDENCE.LOW, preserve: true };
    }
    // Complementary new detail: merge into existing.
    return { op: RECONCILE_OPS.MERGE, reason: 'complementary information merged into existing entry', confidence };
}

// Returns true only when evidence clearly and explicitly establishes that the canon state
// has progressed (direct narration or an explicitly confirmed/told statement from a reliable
// source, high confidence, non-speculative, non-temporary). Rumour, speculation, deception,
// belief, suspicion and secondhand/uncertain narration never qualify.
function isGenuineStateProgression(candidate, confidence) {
    if (confidence !== CONFIDENCE.HIGH) return false;
    const ev = isPlainObj(candidate?.evidence) ? candidate.evidence : {};
    const st = normalizeStatementType(ev.statementType || candidate.statementType || 'narration');
    if (st !== 'narration' && st !== 'directly_told' && st !== 'told') return false;
    if (['speculation', 'rumour', 'rumor', 'deception', 'lie', 'belief', 'suspected', 'suspicion', 'secondhand', 'indirect'].includes(st)) return false;
    if (ev.speakerReliable === false) return false;
    if (ev.temporaryCondition === true) return false;
    return true;
}

// Conservative, deterministic eligibility gate for newly created automatic Pinned Canon
// entries. It does not rely on isolated keywords or character names. It combines existing
// confidence and epistemic signals with structural/linguistic heuristics to keep ordinary
// scene details out of Pinned Canon while preserving genuinely durable, consequential facts.
//
// Returns true when the candidate is eligible for automatic Pinned Canon creation.
// Rejected callers are expected to route the candidate to a non-pinned tier (e.g. wiki)
// rather than discard it.
function isAutomaticPinnedEligible(candidate) {
    // Manually created / manually pinned entries bypass the automatic gate entirely.
    if (candidate?.manualEdited) return true;
    const ev = isPlainObj(candidate?.evidence) ? candidate.evidence : {};
    const confidence = String(ev.confidence || '').toLowerCase();
    const statementType = normalizeStatementType(ev.statementType || candidate.statementType || 'narration');
    const method = normalizeStatementType(ev.method || candidate.method || 'narration');
    const speakerReliable = ev.speakerReliable;
    const temporaryCondition = Boolean(ev.temporaryCondition || candidate.temporaryCondition);

    // Hard rejections: unconfirmed, speculative, rumour-based, unreliable, or transient.
    const weakEpistemic = ['speculation', 'rumour', 'rumor', 'deception', 'lie', 'belief', 'suspected', 'suspicion', 'secondhand', 'indirect'];
    if (weakEpistemic.includes(statementType)) return false;
    if (weakEpistemic.includes(method)) return false;
    if (speakerReliable === false) return false;
    if (temporaryCondition === true) return false;
    // Pinned canon should be confirmed and consequential; low-confidence guesses never qualify.
    if (confidence !== CONFIDENCE.HIGH && confidence !== CONFIDENCE.MEDIUM) return false;

    const content = String(candidate.content || candidate.secret || candidate.title || '');
    const title = String(candidate.title || '');
    const body = (title + ' ' + content).trim();
    const isBrief = body.length < 50;

    // Momentary / one-off actions and demonstrations: transient, not durable story facts.
    const momentaryAction = /\b(conjur\w*|cast\w*|lit\w*|drew\w*|ate\w*|drank\w*|slept\w*|sat\w*|stood\w*|walked\w*|ran\w*|jumped\w*|knocked\w*|opened\w*|closed\w*|threw\w*|caught\w*|gave\w*|took\w*|waved\w*|nodded\w*|smiled\w*|laughed\w*|sighed\w*|blinked\w*|stared\w*|glanced\w*|looked\w*|watched\w*|observed\w*|noticed\w*|performed\w*|demonstrat\w*|showed\w*|practiced\w*|trained\w*|exercis\w*|greeted\w*|bowed\w*|curtsied\w*|kissed\w*|hugged\w*|shook\w*|handed\w*|passed\w*|dropped\w*|picked\w*|lifted\w*|held\w*|wore\w*|put on\w*|removed\w*|entered\w*|left\w*|departed\w*|arrived\w*|appeared\w*|vanished\w*)\b/i.test(body);

    // Minor advice, observation, or passing conversation.
    const minorAdvice = /\b(advice|tip|suggestion|reminder|observation|remark|comment|mention|whispered|muttered)\b/i.test(body);

    // Ordinary temporary scene activity (patrol, watch, guard duty, waiting).
    const temporaryActivity = /\b(watch|patrol|guard|lookout|stood guard|kept watch)\b/i.test(body);

    // Reject brief content that is a momentary action, minor advice/observation, or
    // temporary scene activity. Important but short facts (e.g. "The king is dead.")
    // do not match these patterns and remain eligible.
    if (isBrief && (momentaryAction || minorAdvice || temporaryActivity)) return false;

    return true;
}

function applyReconcileOperation(tier, mem, operation, existing, candidate, msgEndIdx, evidence) {
    const s = getSettings();
    const baseFields = {
        msgIndex: msgEndIdx,
        timestamp: Date.now(),
        pinned: tier === 'pinned',
        manualEdited: Boolean(candidate.manualEdited),
    };
    normalizeReconcileEntry(candidate);
    if (operation.dedup) {
        // Refresh evidence on the existing entry without changing content.
        if (existing) {
            existing.evidence = evidence;
            existing.timestamp = Date.now();
            pushRevision(existing, revisionRecord(RECONCILE_OPS.UPDATE, {}, { evidenceRefreshed: true }, msgEndIdx, evidence, 'Evidence refreshed; content unchanged', CONFIDENCE.LOW));
        }
        return { applied: 0, created: 0, skipped: 1, operation: 'dedup' };
    }
    if (operation.preserve) {
        return { applied: 0, created: 0, skipped: 1, operation: 'preserved' };
    }
    const op = operation.op;

    if (op === RECONCILE_OPS.CREATE) {
        // Never create a duplicate when a protected (pinned or manually edited)
        // entry with the same key already exists; preserve it instead.
        const s = getSettings();
        if (existing && (existing.pinned || existing.manualEdited) && s.preserveManualEdits !== false) {
            pushRevision(existing, revisionRecord(RECONCILE_OPS.UPDATE, deepClone(existing), existing, msgEndIdx, evidence, 'Protected entry preserved; duplicate creation skipped', CONFIDENCE.LOW));
            return { applied: 0, created: 0, skipped: 1, operation: 'preserved' };
        }
        const entry = {
            id: candidate.id || uid(`${tier.slice(0, 3)}`),
            status: ENTRY_STATUS.ACTIVE,
            ...baseFields,
            ...(tier === 'recaps' ? { title: candidate.title, content: candidate.content, actors: candidate.meta?.actors || [], secondhand: candidate.meta?.secondhand || false, msgStart: msgEndIdx, msgEnd: msgEndIdx } : {}),
            ...(tier === 'chapters' ? { chapterNum: Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1, title: candidate.title, content: candidate.content, tags: candidate.meta?.tags || [], msgStart: msgEndIdx, msgEnd: msgEndIdx } : {}),
            ...(tier === 'wiki' ? { name: candidate.title, category: classifyImportedWikiCategory({ type: 'entity', category: candidate.meta?.category || 'Lore' }), aliases: candidate.meta?.aliases || [], keywords: candidate.meta?.keywords || [candidate.title], content: candidate.content, knownBy: candidate.meta?.knownBy || [], facts: dedupeFactPairs(candidate.meta?.facts || []), secondhand: candidate.meta?.secondhand || false, sourceRecordKeys: candidate.meta?.sourceRecordKeys || [], icaCharacterKeys: candidate.meta?.icaCharacterKeys || [] } : {}),
            ...(tier === 'states' ? { character: candidate.meta?.character || candidate.title, location: candidate.meta?.location || '', mood: candidate.meta?.mood || '', status: candidate.meta?.status || '', inventory: candidate.meta?.inventory || '', relationships: candidate.meta?.relationships || '', goals: candidate.meta?.goals || '', content: candidate.content, sourceRecordKeys: candidate.meta?.sourceRecordKeys || [], icaCharacterKeys: candidate.meta?.icaCharacterKeys || [] } : {}),
            ...(tier === 'secrets' ? { title: normalizeImportedSecretTitle({ title: candidate.title, name: candidate.meta?.name, keys: candidate.meta?.keys || candidate.meta?.keywords, summary: candidate.meta?.summary }, candidate.content), secret: candidate.content, facts: dedupeFactPairs(candidate.meta?.facts || []), knownBy: candidate.meta?.knownBy || [], unknownTo: candidate.meta?.unknownTo || [], severity: candidate.meta?.severity || 'medium', keywords: candidate.meta?.keywords || [], suspectedBy: candidate.meta?.suspectedBy || [], falseBeliefs: candidate.meta?.falseBeliefs || [], hidingFrom: candidate.meta?.hidingFrom || [] } : {}),
            ...(tier === 'pinned' ? { title: candidate.title, content: candidate.content, category: candidate.meta?.category || 'Canon', pinned: true } : {}),
        };
        if (candidate.knowledgeCategory) entry.knowledgeCategory = candidate.knowledgeCategory;
        if (candidate.acquisitionMethod) entry.acquisitionMethod = candidate.acquisitionMethod;
        entry.evidence = evidence;
        pushRevision(entry, revisionRecord(RECONCILE_OPS.CREATE, {}, entry, msgEndIdx, evidence, operation.reason, operation.confidence));
        mem.tiers[tier].push(entry);
        return { applied: 1, created: 1, skipped: 0, operation: 'create', entryId: entry.id };
    }

    if (op === RECONCILE_OPS.UPDATE) {
        const prev = deepClone(existing);
        const updated = { ...existing, ...baseFields, evidence };
        if (tier === 'wiki') { updated.name = candidate.title; updated.content = candidate.content; if (candidate.meta) { if (Array.isArray(candidate.meta.facts)) updated.facts = dedupeFactPairs(candidate.meta.facts); updated.category = classifyImportedWikiCategory({ type: 'entity', category: candidate.meta.category || updated.category || 'Lore' }); updated.aliases = candidate.meta.aliases || updated.aliases; updated.keywords = candidate.meta.keywords || updated.keywords; updated.sourceRecordKeys = candidate.meta.sourceRecordKeys?.length ? candidate.meta.sourceRecordKeys : updated.sourceRecordKeys; updated.icaCharacterKeys = candidate.meta.icaCharacterKeys?.length ? candidate.meta.icaCharacterKeys : updated.icaCharacterKeys; } }
        else if (tier === 'states') {
            updated.character = candidate.meta?.character || candidate.title;
            for (const k of STATE_FIELDS) { if (candidate.meta && candidate.meta[k] !== undefined) updated[k] = candidate.meta[k]; }
            updated.content = candidate.content;
            if (candidate.meta?.sourceRecordKeys?.length) updated.sourceRecordKeys = candidate.meta.sourceRecordKeys;
            if (candidate.meta?.icaCharacterKeys?.length) updated.icaCharacterKeys = candidate.meta.icaCharacterKeys;
        }
        else if (tier === 'secrets') { updated.title = normalizeImportedSecretTitle({ title: candidate.title, name: candidate.meta?.name, keys: candidate.meta?.keys || candidate.meta?.keywords, summary: candidate.meta?.summary }, candidate.content); updated.secret = candidate.content; if (candidate.meta) { if (Array.isArray(candidate.meta.facts)) updated.facts = dedupeFactPairs(candidate.meta.facts); updated.knownBy = candidate.meta.knownBy || updated.knownBy; updated.unknownTo = candidate.meta.unknownTo || updated.unknownTo; updated.severity = candidate.meta.severity || updated.severity; updated.keywords = candidate.meta.keywords || updated.keywords; } }
        else { updated.title = candidate.title; updated.content = candidate.content; }
        pushRevision(updated, revisionRecord(RECONCILE_OPS.UPDATE, prev, updated, msgEndIdx, evidence, operation.reason, operation.confidence));
        const idx = mem.tiers[tier].findIndex(e => e.id === existing.id);
        if (idx >= 0) mem.tiers[tier][idx] = updated;
        return { applied: 1, created: 0, skipped: 0, operation: 'update', entryId: existing.id };
    }

    if (op === RECONCILE_OPS.SUPERSEDE) {
        // Retire the existing entry (history retained) and create a replacement.
        const prev = deepClone(existing);
        existing.status = ENTRY_STATUS.SUPERSEDED;
        existing.supersededBy = candidate.id || uid(`${tier.slice(0, 3)}`);
        existing.evidence = evidence;
        pushRevision(existing, revisionRecord(RECONCILE_OPS.SUPERSEDE, prev, { status: ENTRY_STATUS.SUPERSEDED, supersededBy: existing.supersededBy }, msgEndIdx, evidence, operation.reason, operation.confidence));
        const replacement = {
            id: existing.supersededBy,
            status: ENTRY_STATUS.ACTIVE,
            supersedes: existing.id,
            ...baseFields,
            ...(tier === 'recaps' ? { title: candidate.title, content: candidate.content, actors: candidate.meta?.actors || [], secondhand: candidate.meta?.secondhand || false, msgStart: msgEndIdx, msgEnd: msgEndIdx } : {}),
            ...(tier === 'chapters' ? { chapterNum: Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1, title: candidate.title, content: candidate.content, tags: candidate.meta?.tags || [], msgStart: msgEndIdx, msgEnd: msgEndIdx } : {}),
            ...(tier === 'wiki' ? { name: candidate.title, category: classifyImportedWikiCategory({ type: 'entity', category: candidate.meta?.category || 'Lore' }), aliases: candidate.meta?.aliases || [], keywords: candidate.meta?.keywords || [candidate.title], content: candidate.content, knownBy: candidate.meta?.knownBy || [], facts: dedupeFactPairs(candidate.meta?.facts || []), secondhand: candidate.meta?.secondhand || false, sourceRecordKeys: candidate.meta?.sourceRecordKeys || [], icaCharacterKeys: candidate.meta?.icaCharacterKeys || [] } : {}),
            ...(tier === 'states' ? { character: candidate.meta?.character || candidate.title, location: candidate.meta?.location || '', mood: candidate.meta?.mood || '', status: candidate.meta?.status || '', inventory: candidate.meta?.inventory || '', relationships: candidate.meta?.relationships || '', goals: candidate.meta?.goals || '', content: candidate.content, sourceRecordKeys: candidate.meta?.sourceRecordKeys || [], icaCharacterKeys: candidate.meta?.icaCharacterKeys || [] } : {}),
            ...(tier === 'secrets' ? { title: normalizeImportedSecretTitle({ title: candidate.title, name: candidate.meta?.name, keys: candidate.meta?.keys || candidate.meta?.keywords, summary: candidate.meta?.summary }, candidate.content), secret: candidate.content, facts: dedupeFactPairs(candidate.meta?.facts || []), knownBy: candidate.meta?.knownBy || [], unknownTo: candidate.meta?.unknownTo || [], severity: candidate.meta?.severity || 'medium', keywords: candidate.meta?.keywords || [], suspectedBy: candidate.meta?.suspectedBy || [], falseBeliefs: candidate.meta?.falseBeliefs || [], hidingFrom: candidate.meta?.hidingFrom || [] } : {}),
            ...(tier === 'pinned' ? { title: candidate.title, content: candidate.content, category: candidate.meta?.category || 'Canon', pinned: true } : {}),
        };
        replacement.evidence = evidence;
        pushRevision(replacement, revisionRecord(RECONCILE_OPS.CREATE, {}, replacement, msgEndIdx, evidence, 'Replacement created after supersession', operation.confidence));
        mem.tiers[tier].push(replacement);
        return { applied: 1, created: 1, skipped: 0, operation: 'supersede', entryId: replacement.id, supersededId: existing.id };
    }

    if (op === RECONCILE_OPS.MERGE) {
        const prev = deepClone(existing);
        const merged = { ...existing, ...baseFields, evidence };
        // Combine details without losing existing information.
        if (tier === 'wiki') {
            merged.content = [existing.content, candidate.content].filter(Boolean).join(' \n').trim();
            merged.aliases = [...new Set([...(merged.aliases || []), ...(candidate.meta?.aliases || [])])];
            merged.keywords = [...new Set([...(merged.keywords || []), ...(candidate.meta?.keywords || [])])];
            merged.knownBy = [...new Set([...(merged.knownBy || []), ...(candidate.meta?.knownBy || [])])];
            merged.facts = dedupeFactPairs([...(merged.facts || []), ...(candidate.meta?.facts || [])]);
            merged.sourceRecordKeys = [...new Set([...(merged.sourceRecordKeys || []), ...(candidate.meta?.sourceRecordKeys || [])])];
            merged.icaCharacterKeys = [...new Set([...(merged.icaCharacterKeys || []), ...(candidate.meta?.icaCharacterKeys || [])])];
        } else if (tier === 'secrets') {
            merged.secret = [existing.secret || existing.content, candidate.content].filter(Boolean).join(' \n').trim();
            merged.knownBy = [...new Set([...(merged.knownBy || []), ...(candidate.meta?.knownBy || [])])];
            merged.facts = dedupeFactPairs([...(merged.facts || []), ...(candidate.meta?.facts || [])]);
            merged.unknownTo = separateKnownUnknown(merged.knownBy, merged.unknownTo || []).unknownTo;
            merged.suspectedBy = [...new Set([...(merged.suspectedBy || []), ...(candidate.meta?.suspectedBy || [])])];
        } else if (tier === 'states') {
            for (const k of STATE_FIELDS) { if (candidate.meta && candidate.meta[k]) merged[k] = candidate.meta[k]; }
            merged.sourceRecordKeys = [...new Set([...(merged.sourceRecordKeys || []), ...(candidate.meta?.sourceRecordKeys || [])])];
            merged.icaCharacterKeys = [...new Set([...(merged.icaCharacterKeys || []), ...(candidate.meta?.icaCharacterKeys || [])])];
            merged.content = [existing.content, candidate.content].filter(Boolean).join(' \n').trim();
        } else {
            merged.content = [existing.content, candidate.content].filter(Boolean).join(' \n').trim();
        }
        pushRevision(merged, revisionRecord(RECONCILE_OPS.MERGE, prev, merged, msgEndIdx, evidence, operation.reason, operation.confidence));
        const idx = mem.tiers[tier].findIndex(e => e.id === existing.id);
        if (idx >= 0) mem.tiers[tier][idx] = merged;
        return { applied: 1, created: 0, skipped: 0, operation: 'merge', entryId: existing.id };
    }

    if (op === RECONCILE_OPS.DISPROVE) {
        const prev = deepClone(existing);
        existing.status = ENTRY_STATUS.DISPROVEN;
        existing.evidence = evidence;
        pushRevision(existing, revisionRecord(RECONCILE_OPS.DISPROVE, prev, { status: ENTRY_STATUS.DISPROVEN }, msgEndIdx, evidence, operation.reason, operation.confidence));
        return { applied: 1, created: 0, skipped: 0, operation: 'disprove', entryId: existing.id };
    }

    if (op === RECONCILE_OPS.ARCHIVE) {
        const prev = deepClone(existing);
        existing.status = ENTRY_STATUS.ARCHIVED;
        existing.evidence = evidence;
        pushRevision(existing, revisionRecord(RECONCILE_OPS.ARCHIVE, prev, { status: ENTRY_STATUS.ARCHIVED }, msgEndIdx, evidence, operation.reason, operation.confidence));
        return { applied: 1, created: 0, skipped: 0, operation: 'archive', entryId: existing.id };
    }

    return { applied: 0, created: 0, skipped: 1, operation: 'unknown' };
}

function reconcileDiffItems(diffItems, msgEndIdx, presentChars, mem) {
    if (!Array.isArray(diffItems)) return diffItems;
    const s = getSettings();
    if (s.autoReconcile === false) {
        return diffItems.map(it => {
            if (!isPlainObj(it) || !it.checked || it.protectedSkip || it.action === 'dedup' || it.action === 'skip-protected') return it;
            const existing = it.existingId ? mem.tiers[it.tier]?.find(entry => entry && entry.id === it.existingId) : null;
            return {
                ...it,
                evidence: buildEvidence(it, msgEndIdx, null, mem),
                operation: {
                    op: existing ? RECONCILE_OPS.UPDATE : RECONCILE_OPS.CREATE,
                    confidence: CONFIDENCE.MEDIUM,
                    reason: 'Auto-reconcile disabled; apply the explicit add/update decision without semantic merging.',
                },
            };
        });
    }
    const out = [];
    for (const it of diffItems) {
        if (!isPlainObj(it)) { out.push(it); continue; }
        if (!it.checked || it.action === 'dedup' || it.action === 'canon-conflict') { out.push(it); continue; }
        let tier = it.tier;
        const candidate = {
            id: it.id,
            tier,
            title: it.title,
            content: it.content,
            secret: it.content,
            checked: true,
            action: it.action,
            existingId: it.existingId,
            manualEdited: it.manualEdited,
            forceOverride: it.forceOverride,
            canonConflict: it.canonConflict,
            canonConflicts: it.canonConflicts,
            evidence: it.evidence,
            meta: it.meta || {},
        };
        candidate.evidence = buildEvidence(candidate, msgEndIdx, null, mem);
        // Score the evidence once so high-confidence, explicitly confirmed progression can be
        // distinguished from rumour, speculation and unreliable narration.
        candidate.evidence.confidence = computeEvidenceConfidence(candidate.evidence);
        let existing = null;
        if (it.existingId) {
            existing = mem.tiers[tier] && mem.tiers[tier].find(e => e && e.id === it.existingId);
        }
        if (!existing && !candidate.meta?.identityAmbiguous) {
            existing = findReconcileMatch(tier, candidate, mem);
        }
        // Automatic pinned-eligibility gate: ordinary scene details must not be
        // auto-promoted to Pinned Canon. Rejected candidates are routed to the wiki
        // tier instead of being created as pinned entries. Existing pinned entries,
        // manually created entries, and genuinely consequential confirmed facts are
        // unaffected (existing pinned entries are handled by classifyReconcileOperation
        // and manual entries bypass the gate via isAutomaticPinnedEligible).
        if (tier === 'pinned' && !existing && !isAutomaticPinnedEligible(candidate)) {
            tier = 'wiki';
            it.tier = 'wiki';
            candidate.tier = 'wiki';
            candidate.meta = { ...candidate.meta, category: classifyImportedWikiCategory({ type: 'entity', category: candidate.meta?.category || 'Lore' }) };
            existing = null;
            existing = candidate.meta?.identityAmbiguous ? null : findReconcileMatch('wiki', candidate, mem);
        }
        const operation = classifyReconcileOperation(tier, existing, candidate, candidate.evidence.confidence, s);
        candidate.existingId = existing ? existing.id : null;
        candidate.operation = operation;
        candidate.evidence.confidence = operation.confidence;
        // Map the reconcile op to a display action for the diff-review modal.
        if (operation.dedup || operation.preserve) { candidate.action = 'dedup'; candidate.checked = false; }
        else if (operation.op === RECONCILE_OPS.CREATE) candidate.action = 'add';
        else candidate.action = 'update';
        out.push(candidate);
    }
    return out;
}

async function applyReconciledItems(items, msgEndIdx, label = 'Reconciliation Apply') {
    const mem = getChatMemory();
    const s = getSettings();
    let applied = 0, created = 0, skipped = 0, deduped = 0;
    let staticTouched = false;

    const hasChanges = items.some(it => it && it.checked && it.operation && !it.operation.dedup && !it.operation.preserve);
    if (hasChanges) createCheckpoint(label);

    // Transaction safety: snapshot mutable state so a failed save can be rolled back and
    // the batch is never marked reconciled until it is safely persisted.
    const tiersSnapshot = deepClone(mem.tiers);
    const statsSnapshot = deepClone(mem.stats);
    const zones = s.injectionZone || {};
    try {
        for (const it of items) {
        if (!isPlainObj(it) || !it.checked) {
            if (it && it.operation && it.operation.dedup) deduped++;
            else if (it) skipped++;
            continue;
        }
        const tier = it.tier;
        if (s.canonFactGuard !== false && ['recaps', 'states', 'secrets'].includes(tier)) {
            const canonCheck = validateAgainstPinnedCanon(it, mem);
            if (!canonCheck.ok && !it.forceOverride) {
                it.canonConflict = true;
                it.canonConflicts = canonCheck.conflicts || [];
                it.action = 'canon-conflict';
                skipped++;
                continue;
            }
            if (it.forceOverride) it.canonConflict = false;
        }
        if (zones[tier] === 'static' || tier === 'chapters' || tier === 'pinned') staticTouched = true;

        const result = applyReconcileOperation(tier, mem, it.operation || {}, it.existingId ? mem.tiers[tier]?.find(e => e.id === it.existingId) : null, it, msgEndIdx, it.evidence);
        applied += result.applied;
        created += result.created;
        skipped += result.skipped;
        deduped += Number(result.deduped) || 0;
        if (result.operation === 'supersede' && result.supersededId) {
            // nothing extra needed; both entries already written to tier array
        }
    }

    mem.stats.done = (mem.stats.done || 0) + applied;
    mem.stats.skip = (mem.stats.skip || 0) + skipped;
    mem.stats.dedup = (mem.stats.dedup || 0) + deduped;
    if (staticTouched && !s.cacheLockMode) invalidateCacheLock();

    await saveChatMemory();
    } catch (err) {
        mem.tiers = tiersSnapshot;
        mem.stats = statsSnapshot;
        throw err;
    }
    // Reconciliation can update existing static entries as well as create them.
    // Refresh only when one of those static tiers was actually touched.
    buildInjectionPrompts({ forceRefreshStatic: staticTouched });
    updateStatusPill();
    return { applied, created, skipped, deduped };
}

function getEntryRevisions(mem, tier, entryId) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return [];
    const list = mem.tiers[tier];
    if (!Array.isArray(list)) return [];
    const entry = list.find(e => e && e.id === entryId);
    return entry ? (Array.isArray(entry.revisions) ? entry.revisions : []) : [];
}

function restoreEntryRevision(mem, tier, entryId, revisionIndex) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return false;
    const list = mem.tiers[tier];
    if (!Array.isArray(list)) return false;
    const entry = list.find(e => e && e.id === entryId);
    if (!entry || !Array.isArray(entry.revisions)) return false;
    const rev = entry.revisions[revisionIndex];
    if (!rev || !isPlainObj(rev.previousValues)) return false;
    const restored = { ...entry, ...rev.previousValues, id: entry.id };
    // Re-normalize status so a restore from superseded/disproven becomes active again unless previousValues say otherwise.
    if (typeof restored.status !== 'string') restored.status = ENTRY_STATUS.ACTIVE;
    const idx = list.findIndex(e => e && e.id === entryId);
    if (idx < 0) return false;
    pushRevision(entry, revisionRecord(RECONCILE_OPS.UPDATE, deepClone(entry), restored, -1, {}, `Restored revision #${revisionIndex}`, CONFIDENCE.MEDIUM));
    list[idx] = restored;
    return true;
}

function getActiveEntries(mem, tier) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return [];
    const list = mem.tiers[tier];
    if (!Array.isArray(list)) return [];
    return list.filter(e => isPlainObj(e) && e.status === ENTRY_STATUS.ACTIVE);
}

function getArchivedOrInactiveEntries(mem, tier) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return [];
    const list = mem.tiers[tier];
    if (!Array.isArray(list)) return [];
    return list.filter(e => isPlainObj(e) && e.status !== ENTRY_STATUS.ACTIVE);
}

function countInactive(mem) {
    if (!isPlainObj(mem) || !isPlainObj(mem.tiers)) return 0;
    let n = 0;
    for (const k of Object.keys(mem.tiers)) {
        n += getArchivedOrInactiveEntries(mem, k).length;
    }
    return n;
}

// ============================================================================

function budgetListToText(entries, formatFn, maxTok, { newestFirst = false } = {}) {
    if (!entries.length) return { text: '', used: 0, max: maxTok, trimmed: false, overflow: false, included: [], dropped: [] };
    const lines = [], included = [], dropped = [];
    let used = 0, trimmed = false, overflow = false;
    const ordered = newestFirst ? [...entries].reverse() : entries;
    for (const item of ordered) {
        const line = formatFn(item);
        const tok = estimateTokens(line);
        if (used + tok > maxTok) {
            dropped.push(item);
            trimmed = true;
            continue;
        }
        lines.push(line);
        included.push(item);
        used += tok;
    }
    if (!included.length && dropped.length === 1 && maxTok > 20) {
        const line = formatFn(dropped[0]);
        const charCap = Math.max(60, Math.floor(maxTok * 3.5));
        lines.push(line.slice(0, charCap) + '...');
        included.push(dropped.pop());
        used = maxTok;
        overflow = true;
    }
    if (newestFirst) { lines.reverse(); included.reverse(); dropped.reverse(); }
    return { text: lines.join('\n'), used, max: maxTok, trimmed, overflow, included, dropped };
}

function injectionEntryActivity(entry, zone = 'dynamic') {
    const fields = zone === 'static'
        ? ['lastEditedAt', 'lastEdited', 'editedAt', 'updatedAt', 'modifiedAt']
        : ['lastMentionedAt', 'lastMentioned', 'lastEditedAt', 'lastEdited', 'editedAt', 'updatedAt', 'modifiedAt', 'msgIndex'];
    let latest = 0;
    for (const field of fields) {
        const raw = entry?.[field];
        if (raw === undefined || raw === null || raw === '') continue;
        const numeric = Number(raw);
        const parsed = Number.isFinite(numeric) ? numeric : Date.parse(String(raw));
        if (Number.isFinite(parsed)) latest = Math.max(latest, parsed);
    }
    return latest;
}

function injectionKeywordHits(entry, recentText) {
    if (!recentText) return 0;
    const terms = [entry?.name, ...(Array.isArray(entry?.aliases) ? entry.aliases : []),
        ...(Array.isArray(entry?.keywords) ? entry.keywords : [])].filter(Boolean);
    let hits = 0;
    for (const term of terms) if (textContainsTerm(recentText, term)) hits++;
    return hits;
}

function createInjectionKeywordMatcher(entries, recentText) {
    if (!recentText) return () => 0;
    const words = new Set(String(recentText).toLowerCase().match(/[a-z0-9_]+/g) || []);
    const fallbackTerms = new Set();
    for (const entry of entries) {
        const terms = [entry?.name, ...(Array.isArray(entry?.aliases) ? entry.aliases : []),
            ...(Array.isArray(entry?.keywords) ? entry.keywords : [])];
        for (const rawTerm of terms) {
            const term = String(rawTerm || '').trim().toLowerCase();
            if (term && !/^[a-z0-9_]+$/i.test(term)) fallbackTerms.add(term);
        }
    }
    const fallbackMatches = new Map();
    for (const term of fallbackTerms) fallbackMatches.set(term, textContainsTerm(recentText, term));
    return entry => {
        const terms = [entry?.name, ...(Array.isArray(entry?.aliases) ? entry.aliases : []),
            ...(Array.isArray(entry?.keywords) ? entry.keywords : [])];
        let hits = 0;
        for (const rawTerm of terms) {
            const term = String(rawTerm || '').trim().toLowerCase();
            if (!term) continue;
            if (/^[a-z0-9_]+$/i.test(term) ? words.has(term) : fallbackMatches.get(term) === true) hits++;
        }
        return hits;
    };
}

function sortInjectionEntries(entries, { zone = 'dynamic', recentText = '' } = {}) {
    const staticZone = zone === 'static';
    const source = Array.isArray(entries) ? entries : [];
    // Build recent-message matching once. Static prompt-cache zones deliberately
    // avoid even constructing the keyword matcher.
    const keywordHitsFor = staticZone ? null : createInjectionKeywordMatcher(source, recentText);
    const decorated = source.map(entry => ({
        entry,
        pinned: Boolean(entry?.pinned),
        activity: injectionEntryActivity(entry, zone),
        keywordHits: staticZone ? 0 : keywordHitsFor(entry),
        name: String(entry?.name || entry?.title || '').toLocaleLowerCase(),
        id: String(entry?.id || ''),
    }));
    decorated.sort((a, b) => {
        const pin = Number(b.pinned) - Number(a.pinned);
        if (pin) return pin;
        const activity = b.activity - a.activity;
        if (activity) return activity;
        if (!staticZone) {
            const hits = b.keywordHits - a.keywordHits;
            if (hits) return hits;
        }
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return decorated.map(item => item.entry);
}

function budgetListToTextByCategory(entries, formatFn, maxTok, categoryFn, { zone = 'dynamic', recentText = '' } = {}) {
    const ordered = sortInjectionEntries(entries, { zone, recentText });
    if (!ordered.length) return { text: '', used: 0, max: maxTok, trimmed: false, overflow: false, included: [], dropped: [], droppedByCategory: {} };
    const groups = new Map();
    for (const item of ordered) {
        const category = String(categoryFn(item) || 'Uncategorised');
        if (!groups.has(category)) groups.set(category, []);
        groups.get(category).push(item);
    }
    const categoryCap = Math.floor(maxTok / Math.max(1, groups.size));
    const included = [], deferred = [];
    let used = 0;
    for (const category of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
        let categoryUsed = 0;
        for (const item of groups.get(category)) {
            const cost = estimateTokens(formatFn(item));
            if (cost <= categoryCap - categoryUsed && cost <= maxTok - used) {
                included.push(item); categoryUsed += cost; used += cost;
            } else deferred.push(item);
        }
    }
    for (const item of deferred) {
        const cost = estimateTokens(formatFn(item));
        if (cost <= maxTok - used) { included.push(item); used += cost; }
    }
    const includedSet = new Set(included);
    const dropped = ordered.filter(item => !includedSet.has(item));
    const selectedInOrder = ordered.filter(item => includedSet.has(item));
    const droppedByCategory = {};
    for (const item of dropped) {
        const category = String(categoryFn(item) || 'Uncategorised');
        if (!droppedByCategory[category]) droppedByCategory[category] = [];
        droppedByCategory[category].push(String(item?.name || item?.title || item?.id || '(unnamed)'));
    }
    return { text: selectedInOrder.map(formatFn).join('\n'), used, max: maxTok,
        trimmed: dropped.length > 0, overflow: false, included: selectedInOrder, dropped, droppedByCategory };
}
function buildInjectionPrompts({ forceRefreshStatic = false, countCacheTurn = false } = {}) {
    const s = getSettings();
    const mem = getChatMemory();
    const promptTypes = getPromptTypes();
    const role = Number(s.injectionRole ?? 0);
    const staticPlacement = Number(s.staticPlacement ?? 0);
    const staticDepth = Math.max(0, Number(s.staticDepth ?? 12));
    const dynamicDepth = Math.min(4, Math.max(1, Number(s.dynamicDepth ?? 2)));

    if (!s.enabled || !s.enableInjection) {
        applyExtensionPrompt('nexus_memory_static', '', staticPlacement, staticDepth, false, role);
        applyExtensionPrompt('nexus_memory_dynamic', '', promptTypes.IN_CHAT ?? 1, dynamicDepth, false, role);
        runtime.lastStaticTokens = 0;
        runtime.lastDynamicTokens = 0;
        runtime.lastTierStats = {};
        updateTokenBarUI();
        updateStatusPill();
        return { staticText: '', dynamicText: '' };
    }

    const mult = s.autoTuneBudgets ? 1.15 : 1.0;
    const effBudget = k => Math.max(32, Math.round((Number(s.budgets?.[k]) || 500) * mult));
    const activeChat = getActiveChat();
    const maxMsgIdx = activeChat.length - 1;
    const guardFn = item => !s.spoilerGuard || item.manualEdited || item.pinned || typeof item.msgIndex !== 'number' || item.msgIndex <= maxMsgIdx;

    const zones = Object.assign({
        chapters: 'static',
        pinned: 'static',
        recaps: 'dynamic',
        states: 'dynamic',
        secrets: 'dynamic',
        wiki: 'static',
    }, s.injectionZone || {});

    // Include the underlying data for every statically routed tier. This
    // catches edits/imports even when a mutation path forgets to invalidate
    // the cache, and also survives reloads where the refreshed snapshot itself
    // may not yet have been persisted.
    const staticMemorySig = hashString(JSON.stringify(Object.fromEntries(
        Object.keys(zones)
            .filter(tierKey => zones[tierKey] === 'static')
            .map(tierKey => [tierKey, Array.isArray(mem.tiers[tierKey]) ? mem.tiers[tierKey] : []]),
    )));
    const settingsSig = hashString(JSON.stringify({
        zones,
        staticMemorySig,
        cacheLockMode: Boolean(s.cacheLockMode),
        cacheLockHoldTurns: Number(s.cacheLockHoldTurns) || 8,
        // Include prompt placement/role controls so a configuration change always
        // starts a fresh, internally consistent static snapshot.
        staticPlacement: Number(s.staticPlacement ?? 0),
        staticDepth: Number(s.staticDepth ?? 12),
        injectionRole: Number(s.injectionRole ?? 0),
        kb: Boolean(s.knowledgeBoundaries),
        budgets: s.budgets,
        autoTune: Boolean(s.autoTuneBudgets),
        spoilerGuard: Boolean(s.spoilerGuard),
        strictCanonGrounding: Boolean(s.strictCanonGrounding),
        // These options affect rendered memory text. Include them so changing a
        // setting invalidates a cached static snapshot instead of reusing stale text.
        filterSecretsByPresentChars: Boolean(s.filterSecretsByPresentChars),
        omitHiddenSecrets: Boolean(s.omitHiddenSecrets),
        filterWikiByRecentMention: Boolean(s.filterWikiByRecentMention),
        lookbackWindowMsgs: Number(s.lookbackWindowMsgs) || 10,
    }));

    const { combined: recentText, presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
    const presentLower = new Set(presentChars.map(c => c.toLowerCase()));
    const stableStaticSort = (entries, keyFn) => [...entries].sort((a, b) => {
        const ka = keyFn(a);
        const kb = keyFn(b);
        if (ka < kb) return -1;
        if (ka > kb) return 1;
        const ia = String(a?.id || '');
        const ib = String(b?.id || '');
        if (ia < ib) return -1;
        if (ia > ib) return 1;
        return String(a?.content || a?.secret || '').localeCompare(String(b?.content || b?.secret || ''));
    });
    const chapList = stableStaticSort(
        mem.tiers.chapters.filter(guardFn).filter(isCurrentEntry),
        c => `${String(c.chapterNum ?? 0).padStart(8, '0')}|${String(c.title || '')}`,
    );
    const pinList = stableStaticSort(
        mem.tiers.pinned.filter(guardFn).filter(isCurrentEntry),
        p => `${String(p.category || '')}|${String(p.title || '')}`,
    );
    const recapsList = [...mem.tiers.recaps].filter(guardFn).filter(isCurrentEntry).slice(-12);
    const statesList = [...mem.tiers.states].filter(guardFn).filter(isCurrentEntry).sort((a, b) => {
        const aPres = presentLower.has(String(a.character || '').toLowerCase()) ? 1 : 0;
        const bPres = presentLower.has(String(b.character || '').toLowerCase()) ? 1 : 0;
        return bPres - aPres;
    });

    const secretsList = stableStaticSort(mem.tiers.secrets.filter(guardFn).filter(isCurrentEntry).filter(sec => {
        if (!s.filterSecretsByPresentChars) return true;
        if (!presentChars.length) return false; // no one detected present → reveal nothing (epistemic safety)
        const kb = (sec.knownBy || []).map(x => x.toLowerCase());
        const ut = (sec.unknownTo || []).map(x => x.toLowerCase());
        return presentChars.some(c => kb.includes(c.toLowerCase()) || ut.includes(c.toLowerCase())) || (!kb.length && !ut.length);
    }), sc => `${String(sc.title || '')}|${String(sc.severity || '')}`);
    const isSecretKnownToPresent = sec => {
        const kb = (sec.knownBy || []).map(x => String(x).toLowerCase());
        const suspected = (sec.suspectedBy || []).map(x => String(x).toLowerCase());
        const knownSet = new Set([...kb, ...suspected]);
        if (!knownSet.size) return false;
        return presentChars.some(c => knownSet.has(String(c).toLowerCase()));
    };
    const isSecretHiddenFromPresent = sec => {
        const ut = (sec.unknownTo || []).map(x => String(x).toLowerCase());
        const hiding = (sec.hidingFrom || []).map(x => String(x).toLowerCase());
        const excludedSet = new Set([...ut, ...hiding]);
        if (!excludedSet.size) return false;
        return presentChars.some(c => excludedSet.has(String(c).toLowerCase()));
    };
    const knownSecretsList = secretsList.filter(sec => isSecretKnownToPresent(sec) && !isSecretHiddenFromPresent(sec));
    const hiddenSecretsList = secretsList.filter(sec => !isSecretKnownToPresent(sec) || isSecretHiddenFromPresent(sec));

    // Relevance ranks dynamic Wiki entries; it never filters or removes stored entries.
    // Static Wiki ordering ignores recent messages so prompt-cache bytes remain stable.
    const wikiList = sortInjectionEntries(mem.tiers.wiki.filter(guardFn).filter(isCurrentEntry),
        { zone: zones.wiki === 'static' ? 'static' : 'dynamic', recentText });

    const chapRes = budgetListToText(chapList, c => `- [Chapter ${c.chapterNum || '?'}: ${c.title}] ${c.content}`.trim(), effBudget('chapters'));
    const pinRes = budgetListToText(pinList, p => `- [${p.category || 'Canon'}] ${p.title}: ${p.content}`, effBudget('pinned'));
    const recapRes = budgetListToText(recapsList, r => `- ${r.secondhand ? '[Secondhand] ' : ''}${r.title}: ${r.content}`, effBudget('recaps'), { newestFirst: true });
    const stateRes = budgetListToText(statesList, st => `- ${st.character}: ${st.content}`, effBudget('states'));
    const secretLine = sc => `- ${sc.title} (KnownBy: ${(sc.knownBy || []).join(', ') || 'None'} | SuspectedBy: ${(sc.suspectedBy || []).join(', ') || 'None'} | UnknownTo: ${(sc.unknownTo || []).join(', ') || 'Others'} | HidingFrom: ${(sc.hidingFrom || []).join(', ') || 'None'}): ${sc.secret}`;
    const knownSecRes = budgetListToText(knownSecretsList, secretLine, effBudget('secrets'));
    const hiddenBudget = Math.max(32, effBudget('secrets') - knownSecRes.used);
    const hiddenSecRes = budgetListToText(hiddenSecretsList, secretLine, hiddenBudget);
    const secretParts = [];
    if (knownSecRes.text) secretParts.push(`### Secrets Known by Present Characters\n${knownSecRes.text}`);
    if (!s.omitHiddenSecrets && hiddenSecRes.text) {
        secretParts.push(`### Hidden Secrets (STRICTLY UNKNOWN to Present NPCs — Do Not Leak)\n${hiddenSecRes.text}`);
    }
    // False Beliefs / Misconceptions for present characters (always shown so the LLM can roleplay them).
    // Scans all secrets (not just presence-filtered ones) because a false belief is keyed to the
    // character holding it, not to the secret's knownBy/unknownTo lists.
    const falseBeliefParts = [];
    for (const sec of mem.tiers.secrets.filter(guardFn).filter(isCurrentEntry)) {
        const fbs = Array.isArray(sec.falseBeliefs) ? sec.falseBeliefs.map(fb => {
            if (typeof fb === 'string') {
                const colonIdx = fb.indexOf(':');
                if (colonIdx > 0) {
                    return { character: fb.slice(0, colonIdx).trim(), belief: fb.slice(colonIdx + 1).trim() };
                }
                return { character: fb.trim(), belief: '' };
            }
            return fb;
        }) : [];
        for (const fb of fbs) {
            if (!fb || !fb.character) continue;
            if (presentChars.some(c => String(c).toLowerCase() === String(fb.character).toLowerCase())) {
                falseBeliefParts.push(`[False Belief / Misconception: ${String(fb.character)} believes ${String(fb.belief || '')}]`);
            }
        }
    }
    const fbRes = falseBeliefParts.length ? falseBeliefParts.join('\n') : '';
    const secRes = {
        text: [...secretParts, fbRes].filter(Boolean).join('\n\n'),
        used: (knownSecRes.used || 0) + (hiddenSecRes.used || 0),
        max: effBudget('secrets'),
        trimmed: Boolean(knownSecRes.trimmed || hiddenSecRes.trimmed),
        overflow: Boolean(knownSecRes.overflow || hiddenSecRes.overflow),
    };
    const wikiRes = budgetListToTextByCategory(
        wikiList,
        w => `- ${w.secondhand ? '[Secondhand] ' : ''}${w.name} [${w.category || 'Lore'}]${w.knownBy?.length ? ` (KnownBy: ${w.knownBy.join(', ')})` : ''}: ${w.content}`,
        effBudget('wiki'), w => w.category || 'Lore',
        { zone: zones.wiki === 'static' ? 'static' : 'dynamic', recentText },
    );

    const staticSections = [];
    const dynamicSections = [];
    const injectedTiers = new Set();
    // Catch-Up recaps for present characters returning to the scene (events missed while away).
    const catchUpParts = [];
    for (const char of presentChars) {
        const cup = buildCatchUpRecap(char, mem, maxMsgIdx);
        if (cup) catchUpParts.push(cup);
    }
    if (catchUpParts.length) {
        dynamicSections.push(`## Catch-Up Recaps\n${catchUpParts.join('\n\n')}`);
        injectedTiers.add('catchup');
    }
    const routeSection = (tierKey, text, header) => {
        if (!text) return;
        injectedTiers.add(tierKey);
        const block = `${header}\n${text}`;
        if (zones[tierKey] === 'static') staticSections.push(block);
        else dynamicSections.push(block);
    };

    routeSection('pinned', pinRes.text, '## Pinned Canon');
    routeSection('chapters', chapRes.text, '## Chapter Archives');
    routeSection('wiki', wikiRes.text, zones.wiki === 'static' ? '## World & Character Wiki' : '## Relevant Wiki');
    routeSection('secrets', secRes.text, '## Secrets & Epistemic Boundaries');
    routeSection('recaps', recapRes.text, '## Rolling Recaps');
    routeSection('states', stateRes.text, '## Character States');

    const canonGroundingRule = '[CANON GROUNDING RULE: Treat Pinned Canon, Chapter Archives, Character States, and Wiki entries above as authoritative ground truth. Cross-check all relevant entries before writing; never invent, assume, or have NPCs state claims that contradict established character profiles, abilities, lineages, or world lore unless explicitly lying in-character.]';
    const hasCanonGroundingSections = ['pinned', 'chapters', 'wiki', 'states'].some(tierKey => injectedTiers.has(tierKey));
    const useStaticCanonRule = Boolean(s.strictCanonGrounding) && hasCanonGroundingSections && staticSections.length > 0;
    const useDynamicCanonRule = Boolean(s.strictCanonGrounding) && hasCanonGroundingSections && staticSections.length === 0 && dynamicSections.length > 0;

    const buildFreshStatic = () => {
        const parts = [];
        if (useStaticCanonRule) {
            parts.push(canonGroundingRule);
        }
        if (s.knowledgeBoundaries && staticSections.length) {
            parts.push('[EPISTEMIC RULE: Characters may ONLY act on facts, secrets, and events explicitly known to them in KnownBy or witnessed directly. Never leak hidden secrets across characters.]');
        }
        parts.push(...staticSections);
        return parts.length ? `[NEXUS_MEMORY_STATIC]\n${parts.join('\n\n')}\n[/NEXUS_MEMORY_STATIC]` : '';
    };

    let staticText = '';
    if (s.cacheLockMode) {
        // A missing signature is not proof that the cached snapshot matches current settings.
        const sigMatch = mem.cacheLock?.settingsSig === settingsSig;
        if (!forceRefreshStatic && sigMatch && mem.cacheLock?.snapshotText && mem.cacheLock.turnsRemaining > 0) {
            staticText = mem.cacheLock.snapshotText;
            mem.cacheLock.settingsSig = settingsSig;
            if (countCacheTurn) {
                mem.cacheLock.turnsRemaining = Math.max(0, mem.cacheLock.turnsRemaining - 1);
                mem.cacheLock.hits = (mem.cacheLock.hits || 0) + 1;
            }
        } else {
            staticText = buildFreshStatic();
            mem.cacheLock = {
                snapshotText: staticText,
                snapshotHash: hashString(staticText),
                settingsSig,
                turnsRemaining: Math.max(1, Number(s.cacheLockHoldTurns) || 8),
                hits: mem.cacheLock?.hits || 0,
                lockedAtMsgIdx: maxMsgIdx,
            };
        }
    } else {
        staticText = buildFreshStatic();
    }

    const dynParts = [];
    if (useDynamicCanonRule) {
        dynParts.push(canonGroundingRule);
    }
    if (s.knowledgeBoundaries && !staticSections.length && dynamicSections.length) {
        dynParts.push('[EPISTEMIC RULE: Characters may ONLY act on facts, secrets, and events explicitly known to them in KnownBy or witnessed directly. Never leak hidden secrets across characters.]');
    }
    dynParts.push(...dynamicSections);
    const dynamicText = dynParts.length ? `[NEXUS_MEMORY_DYNAMIC]\n${dynParts.join('\n\n')}\n[/NEXUS_MEMORY_DYNAMIC]` : '';

    applyExtensionPrompt('nexus_memory_static', staticText, staticPlacement, staticDepth, false, role);
    applyExtensionPrompt('nexus_memory_dynamic', dynamicText, promptTypes.IN_CHAT ?? 1, dynamicDepth, false, role);

    runtime.lastStaticTokens = estimateTokens(staticText);
    runtime.lastDynamicTokens = estimateTokens(dynamicText);
    runtime.lastTierStats = Object.fromEntries(Object.entries({
        chapters: chapRes, pinned: pinRes, recaps: recapRes,
        states: stateRes, secrets: secRes, wiki: wikiRes,
    }).map(([tier, stat]) => [tier, {
        ...stat,
        droppedCount: Array.isArray(stat.dropped) ? stat.dropped.length : 0,
        droppedNames: (Array.isArray(stat.dropped) ? stat.dropped : []).slice(0, 10)
            .map(item => String(item?.name || item?.title || item?.character || item?.id || '(unnamed)')),
    }]));

    updateTokenBarUI();
    updateStatusPill();
    return { staticText, dynamicText };
}

function buildSidePromptText() {
    const s = getSettings();
    const sp = s.sidePrompts || {};
    const lines = [];
    if (sp.relationships) lines.push('- Track relationship shifts, trust levels, alliances, and betrayals.');
    if (sp.inventory) lines.push('- Track exact inventory changes, item quantities, currency, and worn gear.');
    if (sp.quests) lines.push('- Track active quests, promises, oaths, deadlines, and unresolved threats.');
    if (sp.causalChain) lines.push('- Preserve explicit cause-and-effect chains explaining WHY key events happened.');
    if (sp.custom && sp.custom.trim()) lines.push(`- Custom instructions: ${sp.custom.trim()}`);
    return lines.length ? `Active Side-Prompt Trackers:\n${lines.join('\n')}` : '';
}

function buildExistingMemorySummary(mem) {
    const bits = [];
    const canon = extractActiveCardCanon();
    const clipCanon = (text, max = 900) => {
        const t = String(text || '').replace(/\s+/g, ' ').trim();
        return t.length > max ? `${t.slice(0, max)}…` : t;
    };
    if (canon.name) bits.push(`Active Card: ${canon.name}`);
    if (canon.description) bits.push(`Card Description: ${clipCanon(canon.description)}`);
    if (canon.personality) bits.push(`Card Personality: ${clipCanon(canon.personality, 500)}`);
    if (canon.scenario) bits.push(`Card Scenario: ${clipCanon(canon.scenario, 700)}`);
    if (canon.playerSheet) bits.push(`Player Sheet Canon:\n${canon.playerSheet}`);
    if (mem.tiers.pinned.length) bits.push('Pinned: ' + mem.tiers.pinned.slice(-8).map(p => `${p.title}: ${p.content}`).join(' | '));
    if (mem.tiers.states.length) bits.push('States: ' + mem.tiers.states.map(s => `${s.character}(${s.location || '?'}; ${s.status || ''})`).join(' | '));
    if (mem.tiers.recaps.length) bits.push('Recent Recaps: ' + mem.tiers.recaps.slice(-4).map(r => `${r.title}: ${r.content}`).join(' | '));
    if (mem.tiers.wiki.length) bits.push('Wiki Names: ' + mem.tiers.wiki.slice(-15).map(w => w.name).join(', '));
    return bits.join('\n') || '(none yet)';
}

function renderPromptTemplate(tpl, vars) {
    let out = String(tpl || '');
    for (const [k, v] of Object.entries(vars)) {
        out = out.split(`{{${k}}}`).join(String(v ?? ''));
    }
    return out;
}

async function scanAndExtract({ manual = false } = {}) {
    const s = getSettings();
    if (!s.enabled && !manual) return { ok: false, reason: 'disabled' };
    if (runtime.pendingDiff) {
        if (!manual) {
            runtime.rescanQueued = true;
        } else {
            showErrorBanner('Please finish or discard the open Diff Review before scanning again.');
        }
        return { ok: false, reason: 'awaiting-review' };
    }
    if (runtime.busy) return { ok: false, reason: 'busy' };
    const activeChat = getActiveChat();
    if (!activeChat.length) return { ok: false, reason: 'empty-chat' };

    if (manual) clearErrorBanner();

    const epoch = runtime.chatEpoch;
    const mem = getChatMemory();
    const kept = Math.max(0, Number(s.shortTermKeptMsgs) || 0);
    const maxProcessable = manual ? activeChat.length - 1 : activeChat.length - 1 - kept;
    if (maxProcessable <= mem.lastProcessedMsgIdx) {
        buildInjectionPrompts();
        if (manual) showSuccessBanner('Memory is already up to date.');
        return { ok: true, processed: 0 };
    }

    const batchSize = Math.max(1, Number(s.extractionBatchSize) || 6);
    const candidates = [];
    let skippedCount = 0;
    for (let i = mem.lastProcessedMsgIdx + 1; i <= maxProcessable; i++) {
        const msg = activeChat[i];
        if (!msg) continue;
        if (!s.includeHidden && msg.is_system) {
            skippedCount++;
            continue;
        }
        const cleanText = stripThinkingAndRegex(msg.mes || '');
        if (!cleanText && s.skipEmptyBatches) {
            skippedCount++;
            continue;
        }
        candidates.push({ idx: i, name: msg.name || (msg.is_user ? 'User' : 'Char'), text: cleanText });
    }

    if (!candidates.length) {
        mem.stats.skip = (mem.stats.skip || 0) + skippedCount;
        mem.lastProcessedMsgIdx = maxProcessable;
        mem.lastProcessedMsgHash = computeChatTailHash(maxProcessable);
        mem.lastContentHash = computeChatContentHash(maxProcessable);
        await saveChatMemory();
        updateStatusPill();
        if (manual) showSuccessBanner('Scan complete (no extractable text found).');
        return { ok: true, processed: 0 };
    }

    if (!manual && candidates.length < batchSize) {
        updateStatusPill();
        return { ok: true, processed: 0, queued: candidates.length };
    }

    const batches = [];
    for (let i = 0; i < candidates.length; i += batchSize) {
        batches.push(candidates.slice(i, i + batchSize));
    }

    runtime.busy = true;
    runtime.stopRequested = false;
    runtime.queueCount = batches.length;
    updateStatusPill();

    let totalApplied = 0;
    let openedReview = false;
    let stoppedMidway = false;
    try {
        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            while (runtime.paused && !runtime.stopRequested && epoch === runtime.chatEpoch) {
                updateStatusPill();
                await new Promise(r => setTimeout(r, 250));
            }
            if (epoch !== runtime.chatEpoch || runtime.stopRequested) {
                stoppedMidway = true;
                runtime.statusText = 'Stopped';
                break;
            }

            const batch = batches[bIdx];
            runtime.queueCount = batches.length - bIdx;
            const startMsg = batch[0].idx;
            const endMsg = batch[batch.length - 1].idx;
            runtime.statusText = `Scanning ${bIdx + 1}/${batches.length} (#${startMsg + 1}-#${endMsg + 1})`;
            updateStatusPill();

            const statusAccumulator = { pairs: [], tags: [] };
            const statusKeys = new Set();
            const tagKeys = new Set();
            const transcript = batch.map(m => {
                const parsed = parseAndStripStatusHeaders(m.text);
                for (const p of parsed.pairs) {
                    const k = `${p.key.toLowerCase()}::${p.value.toLowerCase()}`;
                    if (statusKeys.has(k)) continue;
                    statusKeys.add(k);
                    statusAccumulator.pairs.push(p);
                }
                for (const t of parsed.tags) {
                    const k = `${t.tag}::${String(t.content).toLowerCase()}`;
                    if (tagKeys.has(k)) continue;
                    tagKeys.add(k);
                    statusAccumulator.tags.push(t);
                }
                return `[#${m.idx + 1}] ${m.name}: ${parsed.text}`;
            }).join('\n\n');
            const statusTrackersText = formatStatusTrackers(statusAccumulator);
            if (!transcript.trim() && s.skipEmptyBatches) {
                mem.stats.skip = (mem.stats.skip || 0) + batch.length;
                mem.lastProcessedMsgIdx = endMsg;
                mem.lastProcessedMsgHash = computeChatTailHash(endMsg);
                mem.lastContentHash = computeChatContentHash(endMsg);
                await saveChatMemory();
                continue;
            }

            const chars = getKnownChatCharacters();
            const identityContext = buildSemanticStoryContext();
            const identityNames = identityContext.workspaceEntities.map(entity => entity.name);
            const knownNames = [...new Set([...chars, ...identityNames])];
            const identityLines = [
                'Workspace entities (canonical names; aliases are valid only when uniquely grounded):',
                ...identityContext.workspaceEntities.map(entity => {
                    const details = [
                        entity.aliases.length ? 'aliases=' + entity.aliases.join(', ') : '',
                        entity.sourceKeys.length ? 'source_keys=' + entity.sourceKeys.join(', ') : '',
                        entity.icaKeys.length ? 'ica_keys=' + entity.icaKeys.join(', ') : '',
                    ].filter(Boolean).join('; ');
                    return '- ' + entity.name + (details ? ' (' + details + ')' : '');
                }),
                'character_card_title (metadata only, never an entity): ' + (identityContext.character_card_title || '(none)'),
                'scenario_title (metadata only, never an entity): ' + (identityContext.scenario_title || '(none)'),
                'explicit character-card identity: ' + (identityContext.character_card_identity || '(none)'),
                'Resolve first names and surnames only when they identify exactly one workspace entity. Source-record keys and ICA character keys take precedence over names. Preserve ambiguity when multiple entities match; never merge them automatically.',
                'Resolve pronouns across adjacent messages only when the antecedent is unique and supported by speaker, dialogue, and scene continuity. If two or more characters are plausible, retain the pronoun or mark the actor unresolved; never guess.',
                'A card/scenario title is not a character. Extract people only from explicit identity metadata or narrative evidence; represent events only when the transcript supports them.',
            ].join('\n');
            let prompt = renderPromptTemplate(s.templates.extraction, {
                CHARACTERS: knownNames.join(', ') || 'Unknown',
                SIDE_PROMPTS: buildSidePromptText(),
                EXISTING_MEMORY: buildExistingMemorySummary(mem),
                TRANSCRIPT: transcript,
                STATUS_TRACKERS: statusTrackersText,
            });
            prompt += '\n\nIdentity grounding context (metadata, not story evidence):\n' + identityLines;
            if (statusTrackersText && !String(s.templates.extraction || '').includes('{{STATUS_TRACKERS}}')) {
                prompt += `\n\nOOC Status Trackers (metadata only — never spoken dialogue):\n${statusTrackersText}`;
            }

            let raw;
            try {
                raw = await invokeBackend('fast', [
                    { role: 'system', content: 'You are a precise structured JSON memory extractor. For every Wiki entry, read the complete extracted content before assigning its category. Classify by the memory\'s actual subject and purpose, not isolated words or incidental mentions. The keywords and aliases fields are retrieval metadata only and MUST NOT influence category assignment. Do not classify a character profile as History merely because it contains a History field, or classify a rule as Magic & Tech because it mentions a technical or scientific term. Keep one coherent memory intact; split only genuinely independent subjects into separate entries when necessary. Give every entry a concise descriptive title, never a copy of its full content or a long opening sentence.' },
                    { role: 'user', content: prompt },
                ], { jsonMode: true });
            } catch (err) {
                if (err?.name === 'AbortError' || epoch !== runtime.chatEpoch || runtime.stopRequested) {
                    stoppedMidway = true;
                    runtime.statusText = 'Stopped';
                    break;
                }
                throw err;
            }

            if (epoch !== runtime.chatEpoch || runtime.stopRequested) {
                stoppedMidway = true;
                runtime.statusText = 'Stopped';
                break;
            }

            const parsed = parseStructuredMemoryOutput(raw);
            if (!parsed.ok) {
                throw new Error('Could not parse structured memory output (JSON or Tag fallback).');
            }
            const { presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10, endMsg);
            const diffItems = computeDiffItems(parsed.data, endMsg, presentChars);
            const reconciledItems = s.autoReconcile !== false ? reconcileDiffItems(diffItems, endMsg, presentChars, mem) : diffItems;

            if (!s.autoApply && diffItems.length) {
                openedReview = true;
                runtime.busy = false;
                runtime.queueCount = 0;
                updateStatusPill();
                const hasMoreBatches = bIdx < batches.length - 1;
                openDiffReviewModal(reconciledItems, async (editedItems) => {
                    if (epoch !== runtime.chatEpoch) return;
                    await applyReconciledItems(editedItems, endMsg, `Review #${startMsg + 1}-#${endMsg + 1}`);
                    if (skippedCount > 0) { mem.stats.skip = (mem.stats.skip || 0) + skippedCount; skippedCount = 0; }
                    mem.lastProcessedMsgIdx = hasMoreBatches ? endMsg : maxProcessable;
                    mem.lastProcessedMsgHash = computeChatTailHash(mem.lastProcessedMsgIdx);
                    await autoHideSummarizedMessages(endMsg);
                    await saveChatMemory();
                    if (hasMoreBatches) {
                        await scanAndExtract({ manual });
                        return;
                    }
                    const eligibleRecaps = mem.tiers.recaps.filter(
                        r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
                    );
                    if (s.autoMergeChapters && eligibleRecaps.length >= Math.max(2, Number(s.chapterMergeThreshold) || 5)) {
                        await mergeChapters({ manual: false });
                    }
                    if (s.lorebook?.enabled) await syncLorebook({ silent: true });
                    buildInjectionPrompts();
                });
                return { ok: true, awaitingReview: true };
            }

            const res = await applyReconciledItems(reconciledItems, endMsg, `Batch #${startMsg + 1}-#${endMsg + 1}`);
            if (epoch !== runtime.chatEpoch) {
                stoppedMidway = true;
                break;
            }
            totalApplied += res.applied;
            if (skippedCount > 0) { mem.stats.skip = (mem.stats.skip || 0) + skippedCount; skippedCount = 0; }
            mem.lastProcessedMsgIdx = endMsg;
            mem.lastProcessedMsgHash = computeChatTailHash(endMsg);
            mem.lastContentHash = computeChatContentHash(endMsg);
            await autoHideSummarizedMessages(endMsg);
            await saveChatMemory();
        }

        if (epoch !== runtime.chatEpoch) {
            return { ok: false, reason: 'chat-changed' };
        }

        if (!stoppedMidway && mem.lastProcessedMsgIdx < maxProcessable) {
            if (skippedCount > 0) { mem.stats.skip = (mem.stats.skip || 0) + skippedCount; skippedCount = 0; }
            mem.lastProcessedMsgIdx = maxProcessable;
            mem.lastProcessedMsgHash = computeChatTailHash(maxProcessable);
            mem.lastContentHash = computeChatContentHash(maxProcessable);
            await saveChatMemory();
        }

        const eligibleRecaps = mem.tiers.recaps.filter(
            r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
        );
        if (!stoppedMidway && s.autoMergeChapters && eligibleRecaps.length >= Math.max(2, Number(s.chapterMergeThreshold) || 5)) {
            await mergeChapters({ manual: false, _withinScan: true });
        }
        if (!stoppedMidway && s.lorebook?.enabled) {
            await syncLorebook({ silent: true });
        }
        buildInjectionPrompts();
        if (manual && !stoppedMidway) {
            showSuccessBanner(`Scan complete (${totalApplied} applied).`);
        }
        return { ok: true, processed: totalApplied };
    } finally {
        const sameEpoch = epoch === runtime.chatEpoch;
        const shouldRescan = sameEpoch && !openedReview && runtime.rescanQueued && !runtime.stopRequested;
        if (sameEpoch) runtime.rescanQueued = false;
        runtime.busy = false;
        runtime.stopRequested = false;
        runtime.queueCount = 0;
        runtime.statusText = 'Idle';
        updateStatusPill();
        if (shouldRescan) {
            setTimeout(() => {
                scanAndExtract({ manual: false }).catch(err => showErrorBanner(err?.message || err));
            }, 150);
        }
    }
}

async function mergeChapters({ manual = true, _withinScan = false } = {}) {
    const lockHeldByCaller = Boolean(_withinScan && runtime.busy);
    if (!lockHeldByCaller && runtime.busy) {
        if (manual) showErrorBanner('A memory operation is already running.');
        return false;
    }
    const s = getSettings();
    const mem = getChatMemory();
    const epoch = runtime.chatEpoch;
    const threshold = Math.max(2, Number(s.chapterMergeThreshold) || 5);
    const eligible = mem.tiers.recaps.filter(
        r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
    );
    if (eligible.length < 2) {
        if (manual) showErrorBanner('Need at least 2 unmerged, non-protected Rolling Recaps to merge a chapter.');
        return false;
    }
    const countToMerge = manual ? Math.min(eligible.length, threshold) : threshold;
    if (eligible.length < countToMerge) return false;

    const slice = eligible.slice(0, countToMerge);
    const sliceIds = new Set(slice.map(r => r.id));
    if (!lockHeldByCaller) {
        runtime.busy = true;
        runtime.stopRequested = false;
    }
    runtime.statusText = 'Merging Chapter';
    updateStatusPill();

    try {
        if (manual) clearErrorBanner();
        const recapText = slice.map((r, i) => `${i + 1}. ${r.title}: ${r.content}`).join('\n');
        const prompt = renderPromptTemplate(s.templates.merge, { RECAPS: recapText });
        const raw = await invokeBackend('heavy', [
            { role: 'system', content: 'You are a master continuity editor. Output valid JSON.' },
            { role: 'user', content: prompt },
        ], { jsonMode: true });
        if (epoch !== runtime.chatEpoch || runtime.stopRequested) return false;

        const parsed = parseStructuredMemoryOutput(raw);
        const ch = parsed.data.chapter || parsed.data.chapters?.[0] || parsed.data.recaps?.[0];
        if (!ch || (!ch.content && !ch.title)) {
            throw new Error('Chapter merge returned empty content.');
        }

        createCheckpoint('Pre-Chapter Merge');
        const tiersBeforeMerge = deepClone(mem.tiers);
        const statsBeforeMerge = deepClone(mem.stats);
        const checkpointsBeforeMerge = deepClone(mem.checkpoints);
        const chapterNum = Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1;
        mem.tiers.chapters.push({
            id: uid('chap'),
            chapterNum,
            title: ch.title || `Chapter ${chapterNum}`,
            content: ch.content || ch.title,
            tags: normalizeStringArray(ch.tags),
            msgStart: slice[0].msgStart ?? slice[0].msgIndex ?? 0,
            msgEnd: slice[slice.length - 1].msgEnd ?? slice[slice.length - 1].msgIndex ?? 0,
            msgIndex: slice[slice.length - 1].msgIndex ?? 0,
            timestamp: Date.now(),
            pinned: false,
            manualEdited: false,
        });
        mem.tiers.recaps = mem.tiers.recaps.filter(r => !sliceIds.has(r.id));
        mem.stats.done = (mem.stats.done || 0) + 1;
        if (!s.cacheLockMode) invalidateCacheLock();
        try {
            await saveChatMemory();
        } catch (saveErr) {
            mem.tiers = tiersBeforeMerge;
            mem.stats = statsBeforeMerge;
            mem.checkpoints = checkpointsBeforeMerge;
            throw saveErr;
        }
        // Chapter Archives are static by design; publish the new chapter now
        // rather than waiting for the previous cache-lock window to expire.
        buildInjectionPrompts({ forceRefreshStatic: true });
        if (s.lorebook?.enabled) await syncLorebook({ silent: true });
        if (manual) showSuccessBanner(`Merged Chapter ${chapterNum}: ${ch.title || ''}`);
        return true;
    } finally {
        if (!lockHeldByCaller) {
            const sameEpoch = epoch === runtime.chatEpoch;
            const shouldRescan = sameEpoch && !runtime.pendingDiff && runtime.rescanQueued && !runtime.stopRequested;
            if (sameEpoch) runtime.rescanQueued = false;
            runtime.busy = false;
            runtime.stopRequested = false;
            runtime.statusText = 'Idle';
            updateStatusPill();
            if (shouldRescan) {
                setTimeout(() => {
                    scanAndExtract({ manual: false }).catch(err => showErrorBanner(err?.message || err));
                }, 150);
            }
        }
    }
}

async function clipMemory(clipText) {
    if (runtime.busy) throw new Error('Another Nexus Memory operation is currently running.');
    const s = getSettings();
    const text = String(clipText || '').trim();
    if (!text) throw new Error('Provide text to /nm-clip <text> or /nm clip <text>.');

    clearErrorBanner();
    const epoch = runtime.chatEpoch;
    runtime.busy = true;
    runtime.statusText = 'Clipping Fact';
    updateStatusPill();
    try {
        const parsedClip = parseAndStripStatusHeaders(stripThinkingAndRegex(text));
        let prompt = renderPromptTemplate(s.templates.clip, {
            CHARACTERS: getKnownChatCharacters().join(', ') || 'Unknown',
            CLIP_TEXT: parsedClip.text,
            STATUS_TRACKERS: parsedClip.statusTrackers,
        });
        if (parsedClip.statusTrackers && !String(s.templates.clip || '').includes('{{STATUS_TRACKERS}}')) {
            prompt += `\n\nOOC Status Trackers (metadata only — never spoken dialogue):\n${parsedClip.statusTrackers}`;
        }
        const raw = await invokeBackend('clip', [
            { role: 'system', content: 'Extract structured JSON memory from the provided clip.' },
            { role: 'user', content: prompt },
        ], { jsonMode: true });
        if (epoch !== runtime.chatEpoch) return 'Cancelled (chat switched).';

        const parsed = parseStructuredMemoryOutput(raw);
        if (!parsed.ok) throw new Error('Clip output could not be parsed.');

        const activeChat = getActiveChat();
        const msgIdx = activeChat.length > 0 ? activeChat.length - 1 : -1;
        const { presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
        const mem = getChatMemory();
        const diffItems = computeDiffItems(parsed.data, msgIdx, presentChars);
        const reconciledItems = s.autoReconcile !== false ? reconcileDiffItems(diffItems, msgIdx, presentChars, mem) : diffItems;
        if (!s.autoApply && diffItems.length) {
            openDiffReviewModal(reconciledItems, async (edited) => {
                if (epoch !== runtime.chatEpoch) return;
                await applyReconciledItems(edited, msgIdx, 'Clip Review');
            });
            return 'Opened Diff Review for /nm-clip.';
        }
        const res = await applyReconciledItems(reconciledItems, msgIdx, 'Clip Apply');
        return `Clipped ${res.applied} entry/entries.`;
    } finally {
        runtime.busy = false;
        runtime.statusText = 'Idle';
        updateStatusPill();
    }
}

function sanitizeWorldInfoName(name) {
    return String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
}

function applyLorebookKnowledgeRestriction(entry, restricted) {
    if (!isPlainObj(entry)) return entry;
    const extensions = isPlainObj(entry.extensions) ? entry.extensions : {};
    if (restricted) {
        if (extensions.nexusMemoryKnowledgeBlocked === true) return entry;
        return {
            ...entry,
            disable: true,
            extensions: {
                ...extensions,
                nexusMemoryKnowledgeBlocked: true,
                nexusMemoryPreviousDisable: entry.disable === true,
            },
        };
    }
    if (extensions.nexusMemoryKnowledgeBlocked !== true) return entry;
    const next = {
        ...entry,
        disable: extensions.nexusMemoryPreviousDisable === true,
        extensions: { ...extensions },
    };
    delete next.extensions.nexusMemoryKnowledgeBlocked;
    delete next.extensions.nexusMemoryPreviousDisable;
    return next;
}

async function syncLorebook({ silent = false } = {}) {
    const s = getSettings();
    const lb = s.lorebook || {};
    const ctx = getActiveContext();
    const activeGroup = getActiveGroup(ctx);
    const charName = ctx.name2 || activeGroup?.name || 'Chat';
    const rawBookName = String(lb.targetName || '<Char> - Nexus Memory')
        .replace(/<Char>|\{\{char\}\}/gi, charName);
    const bookName = sanitizeWorldInfoName(rawBookName) || `${sanitizeWorldInfoName(charName) || 'Chat'} - Nexus Memory`;

    const exists = Array.isArray(world_names) && world_names.includes(bookName);
    if (!exists) {
        await createNewWorldInfo(bookName, { interactive: false });
    }
    let wiData = await loadWorldInfo(bookName);
    if (!isPlainObj(wiData)) wiData = { entries: {} };
    if (!isPlainObj(wiData.entries)) wiData.entries = {};

    const mem = getChatMemory();
    const scanDepth = Math.max(0, Number(lb.scanDepth ?? 4));
    const useTierMap = Boolean(s.lorebookPerTierMapping);

    const upsertEntry = (nmId, tierKey, comment, keys, content) => {
        const entryPairs = Object.entries(wiData.entries);
        const foundPair = entryPairs.find(([, e]) => e?.extensions?.nexusMemoryId === nmId || String(e?.comment || '').startsWith(`[NM:${nmId}]`));
        if (foundPair && !lb.overwriteExisting) return false;

        const existingKey = foundPair ? foundPair[0] : null;
        const existing = foundPair ? foundPair[1] : null;
        const uidNum = existing && existing.uid !== undefined
            ? existing.uid
            : Math.max(-1, ...Object.keys(wiData.entries).map(Number).filter(Number.isFinite)) + 1;
        const targetKey = existingKey || String(uidNum);
        const tierCfg = useTierMap ? (lb.perTier?.[tierKey] || {}) : {};

        const nextEntry = {
            ...(existing || {}),
            uid: uidNum,
            key: keys.length ? keys : [comment],
            keysecondary: existing?.keysecondary || [],
            comment: `[${tierKey.toUpperCase()}] ${comment}`,
            content,
            constant: Boolean(tierCfg.constant ?? false),
            vectorized: false,
            selective: true,
            selectiveLogic: 0,
            addMemo: true,
            order: Number(tierCfg.order ?? 50),
            position: useTierMap ? Number(tierCfg.position ?? 0) : 0,
            role: existing?.role ?? 0,
            depth: Number(tierCfg.depth ?? 4),
            disable: false,
            scanDepth,
            probability: 100,
            useProbability: true,
            extensions: { ...(existing?.extensions || {}), nexusMemoryId: nmId, tier: tierKey },
        };
        if (existing && JSON.stringify(existing) === JSON.stringify(nextEntry)) return false;
        wiData.entries[targetKey] = nextEntry;
        return true;
    };

    const updateWikiKnowledgeRestriction = (entryId, restricted) => {
        const foundPair = Object.entries(wiData.entries).find(([, entry]) =>
            entry?.extensions?.nexusMemoryId === entryId || String(entry?.comment || '').startsWith(`[NM:${entryId}]`));
        if (!foundPair) return false;
        const [entryKey, existing] = foundPair;
        const next = applyLorebookKnowledgeRestriction(existing, restricted);
        if (next === existing) return false;
        wiData.entries[entryKey] = next;
        return true;
    };

    let synced = 0;
    if (lb.syncWiki) {
        for (const w of mem.tiers.wiki) {
            // World Info has no per-character knowledge filter. A Wiki entry with
            // explicit witnesses must stay out of independently-triggered lorebook
            // injection; disable only the matching NexusMemory-owned entry and
            // remember its prior disabled state so it can be restored later.
            const knowledgeRestricted = Array.isArray(w.knownBy) && w.knownBy.some(name => String(name || '').trim());
            if (knowledgeRestricted) {
                if (updateWikiKnowledgeRestriction(w.id, true)) synced++;
                continue;
            }
            if (updateWikiKnowledgeRestriction(w.id, false)) synced++;
            const keys = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
            if (upsertEntry(w.id, 'wiki', w.name, keys, w.content)) synced++;
        }
    }
    if (lb.syncStates) {
        for (const st of mem.tiers.states) {
            if (upsertEntry(st.id, 'states', `${st.character} State`, [st.character], st.content)) synced++;
        }
    }
    if (lb.syncChapters) {
        for (const ch of mem.tiers.chapters) {
            const keys = [ch.title, `Chapter ${ch.chapterNum || ''}`, ...(ch.tags || [])].filter(Boolean);
            if (upsertEntry(ch.id, 'chapters', ch.title, keys, ch.content)) synced++;
        }
    }
    for (const p of mem.tiers.pinned) {
        if (upsertEntry(p.id, 'pinned', p.title, [p.title, p.category || 'Canon'], p.content)) synced++;
    }
    if (lb.syncSecrets) {
        for (const sc of mem.tiers.secrets) {
            const keys = [sc.title, ...(sc.keywords || []), ...(sc.knownBy || [])].filter(Boolean);
            // Secret body is intentionally NOT written to World Info; only epistemic metadata is synced,
            // so a keyword trigger cannot leak a secret to characters listed in unknownTo.
            const body = `[Secret metadata]\nTitle: ${sc.title}\nKnownBy: ${(sc.knownBy || []).join(', ') || 'None'}\nUnknownTo: ${(sc.unknownTo || []).join(', ') || 'Others'}`;
            if (upsertEntry(sc.id, 'secrets', sc.title, keys, body)) synced++;
        }
    }
    if (lb.syncIndexTimeline) {
        const timelineLines = [
            ...mem.tiers.chapters.map(c => `Chapter ${c.chapterNum || ''}: ${c.title} — ${c.content}`),
            ...mem.tiers.recaps.map(r => `Recap (${r.title}): ${r.content}`),
        ];
        if (timelineLines.length) {
            if (upsertEntry('nm_timeline_index', 'timeline', 'Index & Timeline', ['timeline', 'history', 'index', charName], timelineLines.join('\n'))) {
                synced++;
            }
        }
    }

    if (synced > 0) {
        await saveWorldInfo(bookName, wiData, true);
    }
    if (!silent) {
        showSuccessBanner(synced > 0
            ? `Synced ${synced} entries to Lorebook "${bookName}".`
            : `Lorebook "${bookName}" is already up to date.`);
    }
    return { bookName, synced };
}

function runTriggerRadar() {
    const s = getSettings();
    const mem = getChatMemory();
    const { combined, presentChars, maxIdx } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
    const active = [];
    const filtered = [];

    for (const w of mem.tiers.wiki) {
        if (s.spoilerGuard && !w.manualEdited && !w.pinned && typeof w.msgIndex === 'number' && w.msgIndex > maxIdx) {
            filtered.push({ tier: 'wiki', name: w.name, reason: 'Spoiler Guard' });
            continue;
        }
        const terms = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
        const hits = terms.filter(t => textContainsTerm(combined, t));
        if (hits.length || w.pinned || !s.filterWikiByRecentMention) {
            active.push({ tier: 'wiki', name: w.name, hits: hits.length ? hits : ['Pinned/Unfiltered'] });
        } else {
            filtered.push({ tier: 'wiki', name: w.name, reason: 'No recent keyword match' });
        }
    }

    for (const sec of mem.tiers.secrets) {
        const kb = sec.knownBy || [];
        const ut = sec.unknownTo || [];
        const matchesChar = !s.filterSecretsByPresentChars
            || presentChars.some(c => kb.some(k => k.toLowerCase() === c.toLowerCase()) || ut.some(u => u.toLowerCase() === c.toLowerCase()));
        if (matchesChar) active.push({ tier: 'secrets', name: sec.title, hits: presentChars });
        else filtered.push({ tier: 'secrets', name: sec.title, reason: 'No relevant characters in scene' });
    }

    for (const st of mem.tiers.states) {
        const present = presentChars.some(c => c.toLowerCase() === String(st.character || '').toLowerCase());
        active.push({ tier: 'states', name: st.character, hits: [present ? 'Present in scene' : 'Background state'] });
    }
    return { active, filtered, presentChars };
}

function runDeterministicContradictionCheck() {
    const mem = getChatMemory();
    const s = getSettings();
    const conflicts = [];
    const { combined, presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);

    const byChar = {};
    for (const st of mem.tiers.states) {
        const key = String(st.character || '').toLowerCase();
        if (!key) continue;
        byChar[key] = byChar[key] || [];
        byChar[key].push(st);
    }
    for (const [charKey, list] of Object.entries(byChar)) {
        if (list.length > 1) {
            conflicts.push({ severity: 'medium', message: `Multiple state records (${list.length}) exist for "${list[0].character}". Consider merging.` });
        }
        const latest = list[list.length - 1];
        if (/\b(dead|deceased|killed|unconscious|imprisoned)\b/i.test(latest.status || latest.content || '') && presentChars.some(c => c.toLowerCase() === charKey)) {
            if (/\bsays|speaks|walks|attacks|smiles\b/i.test(combined)) {
                conflicts.push({ severity: 'high', message: `State conflict: "${latest.character}" is marked "${latest.status || 'incapacitated'}" yet appears active in recent messages.` });
            }
        }
    }

    for (const sec of mem.tiers.secrets) {
        const kb = (sec.knownBy || []).map(x => x.toLowerCase());
        const ut = (sec.unknownTo || []).map(x => x.toLowerCase());
        const overlap = kb.filter(x => ut.includes(x));
        if (overlap.length) {
            conflicts.push({ severity: 'high', message: `Secret "${sec.title}" lists ${overlap.join(', ')} in BOTH knownBy and unknownTo.` });
        }
        const kws = (sec.keywords || []).filter(k => k.length > 3);
        for (const u of ut) {
            if (presentChars.some(p => p.toLowerCase() === u) && kws.some(k => textContainsTerm(combined, k))) {
                conflicts.push({ severity: 'medium', message: `Potential epistemic leak: secret "${sec.title}" keyword appeared while "${u}" (unknownTo) is present.` });
            }
        }
    }
    return conflicts;
}

async function runAiContradictionAudit() {
    if (runtime.auditBusy) return runtime.aiConflicts;
    runtime.auditBusy = true;
    const epoch = runtime.chatEpoch;
    try {
        const mem = getChatMemory();
        const s = getSettings();
        const { combined } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
        const snapshot = [
            'PINNED:', ...mem.tiers.pinned.map(p => `${p.title}: ${p.content}`),
            'STATES:', ...mem.tiers.states.map(st => `${st.character}: ${st.content}`),
            'SECRETS:', ...mem.tiers.secrets.map(sc => `${sc.title} (KnownBy:${(sc.knownBy || []).join(',')}; UnknownTo:${(sc.unknownTo || []).join(',')}): ${sc.secret}`),
            'RECENT SCENE:', combined.slice(-2500),
        ].join('\n');

        const reply = await invokeBackend('heavy', [
            { role: 'system', content: 'Audit for continuity contradictions, impossible character actions, or epistemic secret leaks. Return JSON: {"conflicts":[{"severity":"high|medium","message":"..."}]}' },
            { role: 'user', content: snapshot },
        ], { jsonMode: true });
        if (epoch !== runtime.chatEpoch) return [];

        const cleaned = reply
            .replace(/<think>[\s\S]*?<\/think>/gi, '')
            .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
            .replace(new RegExp('\\x60\\x60\\x60(?:json)?', 'gi'), '')
            .replace(/\x60\x60\x60/g, '')
            .trim();
        const b1 = cleaned.indexOf('{');
        const b2 = cleaned.lastIndexOf('}');
        if (b1 >= 0 && b2 > b1) {
            try {
                const j = JSON.parse(cleaned.slice(b1, b2 + 1));
                if (Array.isArray(j.conflicts)) {
                    runtime.aiConflicts = j.conflicts;
                    return j.conflicts;
                }
            } catch { /* fallback */ }
        }
        runtime.aiConflicts = [{ severity: 'medium', message: cleaned.slice(0, 500) }];
        return runtime.aiConflicts;
    } finally {
        runtime.auditBusy = false;
    }
}

function ensureModalsMounted() {
    for (const modalId of ['nm-inspector-modal', 'nm-diff-modal', 'nm-preview-modal']) {
        const mounted = document.getElementById(modalId);
        if (mounted && mounted.parentElement !== document.body) document.body.appendChild(mounted);
    }
    if (!document.getElementById('nm-inspector-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-inspector-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Nexus Memory — Inspector &amp; Wiki</span><button type="button" class="nm-modal-close" data-nm-close="nm-inspector-modal">×</button></div>',
            '  <div id="nm-inspector-tabs" class="nm-tabs"></div>',
            '  <div id="nm-inspector-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer"><button type="button" class="menu_button" data-nm-close="nm-inspector-modal">Close</button></div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }

    if (!document.getElementById('nm-diff-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-diff-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Diff Review — Approve &amp; Edit Memory Updates</span><button type="button" class="nm-modal-close" data-nm-close="nm-diff-modal">×</button></div>',
            '  <div id="nm-diff-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer">',
            '    <button type="button" id="nm-diff-discard" class="menu_button">Discard All</button>',
            '    <button type="button" id="nm-diff-apply" class="menu_button nm-btn-save">Apply Selected</button>',
            '  </div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }

    if (!document.getElementById('nm-preview-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-preview-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Injected Prompt Preview (Cache-Safe Split)</span><button type="button" class="nm-modal-close" data-nm-close="nm-preview-modal">×</button></div>',
            '  <div id="nm-preview-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer"><button type="button" class="menu_button" data-nm-close="nm-preview-modal">Close</button></div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }
}

function openPromptPreviewModal() {
    ensureModalsMounted();
    const { staticText, dynamicText } = buildInjectionPrompts();
    const mem = getChatMemory();
    const body = document.getElementById('nm-preview-body');
    if (body) {
        body.innerHTML = [
            `<div class="nm-hint">Static Hash: <b>${escapeHtml(mem.cacheLock?.snapshotHash || hashString(staticText))}</b> • Static Tokens: <b>${estimateTokens(staticText)}</b> • Dynamic Tokens: <b>${estimateTokens(dynamicText)}</b></div>`,
            '<div class="nm-subhead">NEXUS_MEMORY_STATIC (Byte-identical across Cache-Lock turns)</div>',
            `<pre class="nm-preview-pre">${escapeHtml(staticText || '(empty)')}</pre>`,
            '<div class="nm-subhead">NEXUS_MEMORY_DYNAMIC (Live IN_CHAT Depth 1–4)</div>',
            `<pre class="nm-preview-pre">${escapeHtml(dynamicText || '(empty)')}</pre>`,
        ].join('');
    }
    document.getElementById('nm-preview-modal').style.display = 'flex';
}

function openDiffReviewModal(diffItems, onApply) {
    ensureModalsMounted();
    runtime.pendingDiff = { items: deepClone(diffItems), onApply };
    const body = document.getElementById('nm-diff-body');
    if (!body) return;

    if (!diffItems.length) {
        body.innerHTML = '<div class="nm-hint">No memory changes proposed.</div>';
    } else {
        body.innerHTML = diffItems.map((it, idx) => {
            const isConflict = it.action === 'canon-conflict' || it.canonConflict;
            const badgeCls = isConflict ? 'nm-pill-conflict' : it.protectedSkip ? 'nm-pill-warn' : it.action === 'add' ? 'nm-pill-ok' : 'nm-pill-muted';
            const badgeText = isConflict ? 'CANON CONFLICT' : it.protectedSkip ? 'PROTECTED SKIP' : String(it.action || 'update').toUpperCase();
            const extraKnown = it.tier === 'secrets' || it.tier === 'wiki'
                ? `<label class="nm-field"><span>KnownBy (comma-separated)</span><input type="text" class="text_pole nm-diff-known" data-idx="${idx}" value="${escapeHtml((it.meta?.knownBy || []).join(', '))}"></label>`
                : '';
            const extraUnknown = it.tier === 'secrets'
                ? `<label class="nm-field"><span>UnknownTo (comma-separated)</span><input type="text" class="text_pole nm-diff-unknown" data-idx="${idx}" value="${escapeHtml((it.meta?.unknownTo || []).join(', '))}"></label>`
                : '';
            const extraForce = isConflict
                ? `<label class="nm-field"><input type="checkbox" class="text_pole nm-diff-force" data-idx="${idx}" ${it.forceOverride ? 'checked' : ''}><span style="color:var(--SmartThemeQuoteColor,#38bdf8);">Force override canon conflict</span></label>`
                : '';
            return [
                `<div class="nm-diff-item" data-idx="${idx}">`,
                '  <div class="nm-row-between">',
                `    <label class="nm-inline-check"><input type="checkbox" class="nm-diff-check" data-idx="${idx}" ${it.checked ? 'checked' : ''}><b>${escapeHtml(TIER_LABELS[it.tier] || it.tier)}</b></label>`,
                `    <span class="nm-pill ${badgeCls}">${badgeText}</span>`,
                '  </div>',
                `  <input type="text" class="text_pole nm-diff-title" data-idx="${idx}" value="${escapeHtml(it.title)}">`,
                `  <textarea rows="3" class="text_pole nm-diff-content" data-idx="${idx}">${escapeHtml(it.content)}</textarea>`,
                extraKnown,
                extraUnknown,
                extraForce,
                '</div>',
            ].join('\n');
        }).join('\n');
    }
    document.getElementById('nm-diff-modal').style.display = 'flex';
}

function exportMemoryJson({ includeSettings = true } = {}) {
    const payload = includeSettings
        ? {
            exportedAt: new Date().toISOString(),
            version: 1,
            exportType: 'full',
            settings: getSettings(),
            inlineAvatars: deepClone(getInlineAvatarSettings()),
            chatMemory: getChatMemory(),
        }
        : {
            exportedAt: new Date().toISOString(),
            version: 1,
            exportType: 'memory-only',
            chatMemory: getChatMemory(),
        };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = includeSettings
        ? `nexus-memory-full-backup-${Date.now()}.json`
        : `nexus-memory-only-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showSuccessBanner(
        includeSettings
            ? 'Exported Full Backup JSON (settings + memory).'
            : 'Exported Memory-Only JSON (excludes settings & API keys).',
        { toast: true },
    );
}

function isExporterJson(data) {
    return isScenarioExporterJson(data);
}

function exporterItemText(item) {
    return String(
        item?.description
        || item?.content
        || item?.entry
        || item?.text
        || item?.value
        || item?.details
        || item?.backstory
        || item?.summary
        || '',
    ).trim();
}

function exporterItemTitle(item) {
    return String(
        item?.name
        || item?.title
        || item?.displayName
        || item?.entryName
        || (typeof item?.key === 'string' ? item.key : '')
        || '',
    ).trim();
}

function collectExporterLoreItems(data) {
    const out = [];
    const seenKeys = new Set();
    const seenObjects = new WeakSet();

    const pushItem = (item, source) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return;
        const title = exporterItemTitle(item);
        const content = exporterItemText(item);
        if (!title && !content) return;
        const dedup = `${title.toLowerCase()}::${content.slice(0, 180).toLowerCase()}`;
        if (seenKeys.has(dedup)) return;
        seenKeys.add(dedup);
        out.push({ item, title: title || 'Exporter Entry', content, source });
    };

    const list = data.fullLoreAndCharacters;
    if (Array.isArray(list)) list.forEach(item => pushItem(item, 'fullLoreAndCharacters'));
    else if (isPlainObj(list)) Object.values(list).forEach(item => pushItem(item, 'fullLoreAndCharacters'));

    if (Array.isArray(data.openedModalLore)) {
        data.openedModalLore.forEach(item => pushItem(item, 'openedModalLore'));
    }

    const visit = (obj, parentKey = '', depth = 0) => {
        if (!obj || typeof obj !== 'object' || depth > 8) return;
        if (seenObjects.has(obj)) return;
        seenObjects.add(obj);
        if (Array.isArray(obj)) {
            for (const child of obj) visit(child, parentKey, depth + 1);
            return;
        }
        const title = exporterItemTitle(obj);
        const content = exporterItemText(obj);
        const hasLoreMarkers = Boolean(
            obj.category
            || obj.type
            || obj.triggers
            || obj.keys
            || obj.importance !== undefined
            || obj.isAlwaysActive !== undefined
            || obj.lorePieces
            || obj.lore_pieces
            || obj.storyCards
            || obj.story_cards
            || /lore|character|entries|story|world|npc|cast/i.test(parentKey),
        );
        if (hasLoreMarkers && title && content.length > 15) pushItem(obj, 'apiPackets');
        for (const [k, v] of Object.entries(obj)) {
            if (!v || typeof v !== 'object') continue;
            visit(v, k, depth + 1);
        }
    };
    if (Array.isArray(data.apiPackets)) {
        for (const packet of data.apiPackets) visit(packet?.data ?? packet, '', 0);
    }
    return out;
}

function classifyExporterTier(item) {
    const category = String(item?.category || item?.type || '').toLowerCase();
    const importance = Number(item?.importance);
    if (/secret|hidden|clue|mystery/.test(category)) return 'secrets';
    if (item?.isAlwaysActive === true
        || /pinned|canon|rule|system|core|important|lorebook/.test(category)
        || (Number.isFinite(importance) && importance >= 8)) {
        return 'pinned';
    }
    return 'wiki';
}

async function importExporterJsonData(data) {
    await scopedStorageReady;
    const rawIncoming = scenarioExporterRecordsFromData(data);
    const semanticImport = await classifyImportedRecordsSemantically(rawIncoming, {
        storyContext: buildSemanticStoryContext(),
    });
    const incoming = semanticImport.records;
    const incomingPortraits = scenarioExporterPortraitsFromData(data);
    if (!incoming.length && !incomingPortraits.length) throw new Error('Invalid Scenario Exporter JSON: no lore records or character portraits found.');
    const scopeKey = getScopedStoryKey();
    const currentRecord = await loadStoryData(scopeKey) || {};
    const previousMemory = deepClone(getChatMemory());
    const mem = getChatMemory();
    createCheckpoint('Pre-Scenario Exporter Import');
    const merged = mergeImportedRecords(currentRecord.importedRecords, incoming);
    const existingAssets = Array.isArray(currentRecord.icaAssets) ? currentRecord.icaAssets : [];
    const assetKeys = new Set(existingAssets.map(asset => String(asset?.characterKey || '') + '|' + String(asset?.path || '')));
    const nextAssets = [...existingAssets];
    for (const asset of incomingPortraits) {
        const key = String(asset.characterKey || '') + '|' + String(asset.path || '');
        if (!assetKeys.has(key)) { nextAssets.push(asset); assetKeys.add(key); }
    }
    const projection = projectImportedRecords(mem, merged.records);
    const nextMemory = projection.memory;
    const tierCounts = {};
    for (const tier of ['wiki', 'pinned', 'recaps', 'states', 'secrets']) {
        tierCounts[tier] = Math.max(0, (nextMemory.tiers[tier]?.length || 0) - (mem.tiers[tier]?.length || 0));
    }
    try {
        await saveStoryData(scopeKey, {
            importedRecords: merged.records,
            icaAssets: nextAssets,
            memory: nextMemory,
            masterImport: {
                lastImportedAt: new Date().toISOString(),
                sourceFileName: 'Scenario Exporter v' + String(data.exportMeta?.version || 'unknown') + ' JSON',
                detected: ['Scenario Exporter JSON'],
                importedRecordCount: merged.imported,
                duplicateRecordCount: merged.duplicates,
                projectedRecordCount: projection.imported,
                importedPortraitCount: nextAssets.length - existingAssets.length,
            },
        });
        getActiveChatMetadata()[MODULE_NAME] = nextMemory;
        await hydrateImportedIcaAssets(nextAssets, merged.records, scopeKey);
    } catch (error) {
        getActiveChatMetadata()[MODULE_NAME] = previousMemory;
        throw error;
    }
    buildInjectionPrompts({ forceRefreshStatic: true });
    injectWkwPrompt();
    refreshWkwEntryList();
    updateTokenBarUI();
    if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
        renderInspectorTabs();
        renderInspectorBody();
    }
    showSuccessBanner(
        `Imported Scenario Exporter JSON (${tierCounts.wiki} wiki, ${tierCounts.pinned} pinned, ${tierCounts.recaps} recaps, ${tierCounts.states} states; ${merged.duplicates} duplicate record(s) skipped).`,
        { toast: true },
    );
    return { importedSettings: false, importedMemory: true, cancelled: false, exporterImport: true, counts: tierCounts, projection };
}

async function importMemoryJson(file) {
    if (!file) return;
    try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!isPlainObj(data)) throw new Error('Invalid Nexus Memory JSON export file.');
        if (isExporterJson(data)) {
            return await importExporterJsonData(data);
        }

        const hasSettingsKey = data.settings !== undefined;
        const hasChatMemoryKey = data.chatMemory !== undefined;
        const hasInlineAvatarsKey = data.inlineAvatars !== undefined;
        if (!hasSettingsKey && !hasChatMemoryKey && !hasInlineAvatarsKey) {
            throw new Error('Invalid Nexus Memory JSON export file: missing settings and chatMemory.');
        }
        if (hasSettingsKey && data.settings !== null && !isPlainObj(data.settings)) {
            throw new Error('Invalid settings object in JSON export.');
        }
        if (hasInlineAvatarsKey && data.inlineAvatars !== null && !isPlainObj(data.inlineAvatars)) {
            throw new Error('Invalid inlineAvatars object in JSON export.');
        }
        const hasSettings = isPlainObj(data.settings) && Object.keys(data.settings).length > 0;
        const hasInlineAvatars = isPlainObj(data.inlineAvatars) && Object.keys(data.inlineAvatars).length > 0;

        const def = getDefaultChatMemory();
        const requiredTierKeys = Object.keys(def.tiers);
        let hasChatMemory = false;
        if (hasChatMemoryKey) {
            if (!isPlainObj(data.chatMemory) || Object.keys(data.chatMemory).length === 0) {
                throw new Error('Invalid chatMemory: must be a non-empty plain object.');
            }
            const tiersObj = data.chatMemory.tiers;
            if (!isPlainObj(tiersObj) || Object.keys(tiersObj).length === 0) {
                throw new Error('Invalid chatMemory: tiers must be a non-empty plain object.');
            }
            if (!Object.keys(tiersObj).some(k => requiredTierKeys.includes(k))) {
                throw new Error('Invalid chatMemory: tiers contains no recognized memory tiers.');
            }
            for (const [tierKey, tierVal] of Object.entries(tiersObj)) {
                if (!Array.isArray(tierVal)) throw new Error(`Invalid chatMemory: tier "${tierKey}" must be an Array.`);
            }
            hasChatMemory = true;
        }
        if (!hasSettings && !hasChatMemory && !hasInlineAvatars) {
            throw new Error('Invalid Nexus Memory JSON export file: no settings or chatMemory data found.');
        }

        let applySettings = false;
        if (hasSettings || hasInlineAvatars) {
            const promptMsg = hasChatMemory
                ? 'This backup includes extension settings and API keys.\n\nOverwrite your existing settings and API keys?\n(Click OK to overwrite settings, or Cancel to keep existing settings and import chat memory only.)'
                : 'This backup includes extension settings and API keys.\n\nOverwrite your existing Nexus Memory settings and API keys?';
            applySettings = typeof globalThis.confirm === 'function' ? Boolean(globalThis.confirm(promptMsg)) : true;
            if (!applySettings && !hasChatMemory) {
                showSuccessBanner('Settings import cancelled.');
                return { importedSettings: false, importedMemory: false, cancelled: true };
            }
        }

        const extSettings = getActiveExtensionSettings();
        const prevSettings = deepClone(extSettings[MODULE_NAME]);
        const prevIcaSettings = deepClone(extSettings[ICA_MODULE_NAME]);
        const meta = getActiveChatMetadata();
        const prevChatMem = deepClone(meta[MODULE_NAME]);
        let rejectedCheckpoints = 0;
        let acceptedCheckpoints = 0;

        try {
            if (applySettings) {
                if (hasSettings) {
                    extSettings[MODULE_NAME] = deepMerge(DEFAULT_SETTINGS, data.settings);
                    await persistSettings(false);
                }
                if (hasInlineAvatars) {
                    extSettings[ICA_MODULE_NAME] = deepMerge(ICA_DEFAULT_SETTINGS, data.inlineAvatars);
                    persistInlineAvatarSettings(false);
                }
            }
            if (hasChatMemory) {
                const prevCp = createCheckpoint('Pre-JSON Import');
                const memBefore = getChatMemory();
                const rawImportedCps = Array.isArray(data.chatMemory.checkpoints) ? data.chatMemory.checkpoints : [];
                const validatedImportedCps = [];
                for (const cp of rawImportedCps) {
                    const check = validateCheckpoint(cp);
                    if (check.valid) { validatedImportedCps.push(normalizeCheckpoint(cp)); acceptedCheckpoints++; }
                    else rejectedCheckpoints++;
                }
                if (rejectedCheckpoints > 0) debugLog(`Filtered ${rejectedCheckpoints} malformed checkpoint(s) during JSON import.`);
                const existingValidCps = (memBefore.checkpoints || []).slice(1).filter(cp => validateCheckpoint(cp).valid).map(normalizeCheckpoint);
                const sanitizedInputChatMem = deepClone(data.chatMemory);
                delete sanitizedInputChatMem.checkpoints;
                const mergedMem = deepMerge(def, sanitizedInputChatMem);
                for (const k of requiredTierKeys) {
                    if (!Array.isArray(mergedMem.tiers[k])) mergedMem.tiers[k] = [];
                }
                if (!isPlainObj(mergedMem.cacheLock)) mergedMem.cacheLock = def.cacheLock;
                if (!isPlainObj(mergedMem.stats)) mergedMem.stats = def.stats;
                if (typeof mergedMem.lastProcessedMsgIdx !== 'number' || !Number.isFinite(mergedMem.lastProcessedMsgIdx)) {
                    mergedMem.lastProcessedMsgIdx = -1;
                }
                mergedMem.checkpoints = [prevCp, ...validatedImportedCps, ...existingValidCps].slice(0, 25);
                meta[MODULE_NAME] = mergedMem;
                await saveChatMemory();
            }
        } catch (persistErr) {
            if (applySettings) {
                if (hasSettings) {
                    if (prevSettings === undefined) delete extSettings[MODULE_NAME];
                    else extSettings[MODULE_NAME] = prevSettings;
                    writeLocalBackup(extSettings[MODULE_NAME] || {});
                }
                if (hasInlineAvatars) {
                    if (prevIcaSettings === undefined) delete extSettings[ICA_MODULE_NAME];
                    else extSettings[ICA_MODULE_NAME] = prevIcaSettings;
                    writeIcaLocalBackup(extSettings[ICA_MODULE_NAME] || {});
                }
            }
            if (hasChatMemory) {
                if (prevChatMem === undefined) delete meta[MODULE_NAME];
                else meta[MODULE_NAME] = prevChatMem;
            }
            throw persistErr;
        }

        syncSettingsToUI();
        syncInlineAvatarSettingsToUI();
        renderInlineAvatarManagerUI();
        if (getInlineAvatarSettings().enabled) { enableInlineAvatars(); scheduleIcaReprocess({ force: true }); }
        else disableInlineAvatars();
        buildInjectionPrompts({ forceRefreshStatic: true });
        if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
            renderInspectorTabs();
            renderInspectorBody();
        }
        let successMsg = ((hasSettings || hasInlineAvatars) && !applySettings && hasChatMemory)
            ? 'Imported chat memory (existing settings & API keys preserved).'
            : 'Imported Nexus Memory JSON.';
        if (rejectedCheckpoints > 0) successMsg += ` (${rejectedCheckpoints} malformed checkpoint(s) skipped; ${acceptedCheckpoints} valid kept.)`;
        showSuccessBanner(successMsg, { toast: true });
        return { importedSettings: applySettings, importedMemory: hasChatMemory, cancelled: false, acceptedCheckpoints, rejectedCheckpoints };
    } catch (err) {
        const msg = 'Import failed: ' + (err?.message || err);
        showErrorBanner(msg, { toast: true });
        if (err && typeof err === 'object') err._nmNotified = true;
        throw err;
    }
}

function getEntryTitle(tier, e) {
    if (tier === 'wiki') return e.name || 'Entity';
    if (tier === 'states') return e.character || 'Character';
    return e.title || 'Entry';
}

function getEntryText(tier, e) {
    if (tier === 'secrets') return e.secret || '';
    return e.content || '';
}

function scanTierDuplicates(tier) {
    const mem = getChatMemory();
    const list = mem.tiers[tier] || [];
    const thresh = Number(runtime.dupThreshold || 0.65);
    const pairs = [];
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const aText = `${getEntryTitle(tier, list[i])} ${getEntryText(tier, list[i])}`;
            const bText = `${getEntryTitle(tier, list[j])} ${getEntryText(tier, list[j])}`;
            const sim = jaccardSim(aText, bText);
            if (sim >= thresh) {
                pairs.push({ idA: list[i].id, idB: list[j].id, sim });
            }
        }
    }
    runtime.dupCandidates = pairs.sort((a, b) => b.sim - a.sim);
    return runtime.dupCandidates;
}

async function dedupAllCandidates(tier) {
    const mem = getChatMemory();
    const list = mem.tiers[tier];
    if (!Array.isArray(list) || !runtime.dupCandidates.length) return 0;

    createCheckpoint(`Dedup All ${tier}`);
    const redirect = new Map();
    const resolveId = (id) => {
        let cur = id;
        const seen = new Set();
        while (redirect.has(cur) && !seen.has(cur)) {
            seen.add(cur);
            cur = redirect.get(cur);
        }
        return cur;
    };

    let mergedCount = 0;
    for (const p of [...runtime.dupCandidates]) {
        const keepId = resolveId(p.idA);
        const dropId = resolveId(p.idB);
        if (keepId === dropId) continue;
        let keepIdx = list.findIndex(e => e.id === keepId);
        let dropIdx = list.findIndex(e => e.id === dropId);
        if (keepIdx < 0 || dropIdx < 0) continue;

        let a = list[keepIdx];
        let b = list[dropIdx];
        if ((b.pinned || b.manualEdited) && !(a.pinned || a.manualEdited)) {
            [a, b] = [b, a];
            [keepIdx, dropIdx] = [dropIdx, keepIdx];
        }

        const aBody = getEntryText(tier, a);
        const bBody = getEntryText(tier, b);
        if (bBody.length > aBody.length && !a.manualEdited && !a.pinned) {
            if (tier === 'secrets') a.secret = bBody;
            else a.content = bBody;
        }
        a.pinned = Boolean(a.pinned || b.pinned);
        a.manualEdited = Boolean(a.manualEdited || b.manualEdited);

        if (tier === 'wiki') {
            a.aliases = [...new Set([...(a.aliases || []), ...(b.aliases || [])])];
            a.keywords = [...new Set([...(a.keywords || []), ...(b.keywords || [])])];
            a.knownBy = [...new Set([...(a.knownBy || []), ...(b.knownBy || [])])];
        } else if (tier === 'secrets') {
            a.knownBy = [...new Set([...(a.knownBy || []), ...(b.knownBy || [])])];
            a.unknownTo = [...new Set([...(a.unknownTo || []), ...(b.unknownTo || [])])];
        } else if (tier === 'recaps') {
            a.actors = [...new Set([...(a.actors || []), ...(b.actors || [])])];
        } else if (tier === 'chapters') {
            a.tags = [...new Set([...(a.tags || []), ...(b.tags || [])])];
        }
        list.splice(dropIdx, 1);
        redirect.set(b.id, a.id);
        mergedCount++;
    }

    if (mergedCount > 0) {
        mem.stats.dedup = (mem.stats.dedup || 0) + mergedCount;
        invalidateCacheLock();
        await saveChatMemory();
        buildInjectionPrompts({ forceRefreshStatic: true });
        updateStatusPill();
    }
    runtime.dupCandidates = [];
    return mergedCount;
}

function clearImportedIcaForStory(scopeKey, legacyAssets = []) {
    const settings = getInlineAvatarSettings();
    const legacyByCharacter = new Map();
    for (const asset of legacyAssets || []) {
        const nameKey = normalizeCharacterMatchKey(asset?.characterName || '');
        if (!nameKey) continue;
        const list = legacyByCharacter.get(nameKey) || [];
        const path = String(asset?.path || asset?.filename || asset?.url || '');
        const stem = path.split('/').pop().split(/[?#]/)[0].replace(/\.[^.]+$/, '');
        list.push({ slot: asset?.assetType === 'intimacy_portrait' ? 'alt' : 'default', filename: String(asset?.label || stem) });
        legacyByCharacter.set(nameKey, list);
    }
    let changed = false;
    for (const [id, entry] of Object.entries(settings.characters || {})) {
        if (!entry || typeof entry !== 'object') continue;
        const owners = new Set(Array.isArray(entry.importedStoryKeys) ? entry.importedStoryKeys : []);
        if (owners.delete(scopeKey)) {
            entry.importedStoryKeys = [...owners];
            changed = true;
        }
        const legacy = legacyByCharacter.get(normalizeCharacterMatchKey(entry.name)) || [];
        for (const slot of ['default', 'alt']) {
            const key = slot === 'alt' ? 'altAvatar' : 'defaultAvatar';
            const manualKey = slot === 'alt' ? 'manualAlt' : 'manualDefault';
            const avatar = entry[key];
            const legacyMatch = !avatar?.sourceStoryKey && !entry[manualKey]
                && legacy.some(item => item.slot === slot && item.filename && item.filename === String(avatar?.filename || ''));
            if (avatar && (avatar.sourceStoryKey === scopeKey || legacyMatch)) {
                entry[key] = null;
                entry[manualKey] = false;
                changed = true;
            }
        }
        const hasAvatar = Boolean(entry.defaultAvatar?.url || entry.altAvatar?.url);
        if ((entry.importedOnly === true || legacy.length > 0) && !entry.importedStoryKeys.length && !hasAvatar
            && !entry.manualDefault && !entry.manualAlt) {
            delete settings.characters[id];
            changed = true;
        }
    }
    if (changed) persistInlineAvatarSettings(false);
    if (icaReprocessTimer) {
        clearTimeout(icaReprocessTimer);
        icaReprocessTimer = null;
    }
    invalidateIcaMatcherCache();
    clearAllIcaDecorations();
    icaRuntime.pendingZipAssets = [];
    renderInlineAvatarManagerUI();
    renderIcaZipTrayUI();
}

async function resetChatMemory() {
    abortActiveRequest();
    runtime.chatEpoch++;
    runtime.busy = false;
    runtime.paused = false;
    runtime.stopRequested = false;
    runtime.rescanQueued = false;
    runtime.queueCount = 0;
    runtime.statusText = 'Idle';
    const mem = getChatMemory();
    createCheckpoint('Pre-Reset Chat Memory');
    const keptCheckpoints = mem.checkpoints;
    const resetMemory = { ...getDefaultChatMemory(), initialCanonSeeded: true, checkpoints: keptCheckpoints };
    const scopeKey = getScopedStoryKey();
    const storyRecord = await loadStoryData(scopeKey) || {};
    getActiveChatMetadata()[MODULE_NAME] = resetMemory;
    await saveStoryData(scopeKey, {
        memory: resetMemory,
        importedRecords: [],
        icaAssets: [],
        importedProjection: null,
        masterImport: null,
    });
    clearImportedIcaForStory(scopeKey, storyRecord.icaAssets || []);
    runtime.editingItem = null;
    runtime.dupCandidates = [];
    runtime.aiConflicts = [];
    runtime.pendingDiff = null;
    const diffModal = document.getElementById('nm-diff-modal');
    if (diffModal) diffModal.style.display = 'none';
    await saveChatMemory();
    buildInjectionPrompts({ forceRefreshStatic: true });
    updateStatusPill();
    if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
        renderInspectorTabs();
        renderInspectorBody();
    }
    showSuccessBanner('Chat memory reset (checkpoint saved).');
}

globalThis.nexusMemoryGenerateInterceptor = async function (_chat, _contextSize, _abort, type) {
    try {
        const s = getSettings();
        if (!s.enabled || !s.enableInjection) return;
        buildInjectionPrompts({ countCacheTurn: type !== 'quiet' });
    } catch (err) {
        debugLog('Interceptor error:', err?.message || err);
    }
    try {
        const ws = getWkwSettings();
        if (ws.enablePromptInjection) injectWkwPrompt();
    } catch { /* ignore */ }
};

function renderInspectorTabs() {
    const tabsEl = document.getElementById('nm-inspector-tabs');
    if (!tabsEl) return;
    const mem = getChatMemory();
    const tierTabs = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'].map(k => ({
        id: k,
        label: `${TIER_LABELS[k] || k} (${mem.tiers[k]?.length || 0})`,
    }));
    const utilTabs = [
        { id: 'checkpoints', label: `Checkpoints (${mem.checkpoints?.length || 0})` },
        { id: 'archived', label: `Archived / Inactive (${countInactive(mem)})` },
        { id: 'radar', label: 'Trigger Radar' },
        { id: 'conflicts', label: 'Conflicts' },
        { id: 'dedup', label: 'Dedup' },
    ];
    tabsEl.innerHTML = [...tierTabs, ...utilTabs].map(t =>
        `<button type="button" class="nm-tab-btn ${runtime.inspectorTab === t.id ? 'active' : ''}" data-nm-tab="${t.id}">${escapeHtml(t.label)}</button>`
    ).join('');
}

function renderInspectorTierList() {
    const listContainer = document.getElementById('nm-ins-list');
    if (!listContainer) return;
    const mem = getChatMemory();
    const tab = runtime.inspectorTab || 'recaps';
    const list = mem.tiers[tab] || [];
    const q = (runtime.inspectorSearch || '').trim().toLowerCase();
    const selectedWikiCategory = tab === 'wiki' ? (runtime.inspectorWikiCategory || 'All') : 'All';
    const filtered = list.filter(item => {
        if (tab === 'wiki' && selectedWikiCategory !== 'All'
            && (item.category || classifyImportedWikiCategory(item)) !== selectedWikiCategory) return false;
        if (!q) return true;
        return `${getEntryTitle(tab, item)} ${getEntryText(tab, item)} ${(item.aliases || []).join(' ')} ${(item.keywords || []).join(' ')} ${(item.knownBy || []).join(' ')} ${(item.unknownTo || []).join(' ')}`.toLowerCase().includes(q);
    });

    let editorHtml = '';
    if (runtime.editingItem && runtime.editingItem.tier === tab) {
        const ed = runtime.editingItem;
        if (ed._viewRevisions) {
            const mem = getChatMemory();
            const list = mem.tiers[tab] || [];
            const entry = list.find(e => e && e.id === ed.id);
            const revs = Array.isArray(entry && entry.revisions) ? entry.revisions : [];
            const rows = revs.map((r, i) => `
                <div class="nm-entry-card">
                    <div class="nm-entry-head">
                        <b>Revision #${i + 1}</b>
                        <span class="nm-pill nm-pill-muted">${escapeHtml(r.op || '')}</span>
                        ${r.confidence ? `<span class="nm-pill nm-pill-muted">${escapeHtml(String(r.confidence).toUpperCase())}</span>` : ''}
                        <button type="button" class="menu_button" data-nm-restore-rev="${escapeHtml(ed.id)}" data-nm-tier="${escapeHtml(tab)}" data-nm-rev="${i}">Restore</button>
                    </div>
                    <div class="nm-hint">${new Date(r.timestamp || 0).toLocaleString()} • ${escapeHtml(r.reason || '')}</div>
                    <div style="white-space:pre-wrap;font-size:12px;">${escapeHtml(JSON.stringify(r.newValues || {}, null, 2).slice(0, 600))}</div>
                </div>`).join('');
            editorHtml = `
                <div class="nm-entry-card" style="border:1px solid var(--SmartThemeQuoteColor, #38bdf8);">
                    <div class="nm-subhead">Revision History — ${escapeHtml(entry ? getEntryTitle(tab, entry) : 'Entry')}</div>
                    ${revs.length ? rows : '<div class="nm-hint">No revision history for this entry.</div>'}
                    <div class="nm-row-between" style="margin-top:8px;">
                        <button type="button" id="nm-ed-cancel" class="menu_button">Back</button>
                    </div>
                </div>`;
        } else {
            editorHtml = `
            <div class="nm-entry-card" style="border:1px solid var(--SmartThemeQuoteColor, #38bdf8);">
                <div class="nm-subhead">${ed.id ? 'Edit Entry' : 'New Entry'} (${escapeHtml(TIER_LABELS[tab])})</div>
                <input id="nm-ed-title" type="text" class="text_pole" placeholder="Title / Name / Character" value="${escapeHtml(ed.title || '')}">
                <textarea id="nm-ed-body" rows="3" class="text_pole" placeholder="Content / Secret">${escapeHtml(ed.content || '')}</textarea>
                ${tab === 'wiki' ? `<select id="nm-ed-category" class="text_pole" aria-label="Wiki category">${['Entity','Location','Event','Faction','Rule','Schedule & Routine','Culture & Customs','Relationship','Item & Artifact','History','Worldbuilding','Magic & Tech','Intimate Profile'].map(value => `<option value="${escapeHtml(value)}" ${(ed.category || 'Worldbuilding') === value ? 'selected' : ''}>${escapeHtml(value)}</option>`).join('')}</select>` : ''}
                ${tab === 'wiki' ? `<input id="nm-ed-aliases" type="text" class="text_pole" placeholder="Aliases (comma-separated)" value="${escapeHtml(ed.aliases || '')}">` : ''}
                ${tab === 'wiki' || tab === 'secrets' ? `<input id="nm-ed-keywords" type="text" class="text_pole" placeholder="Keywords (comma-separated)" value="${escapeHtml(ed.keywords || '')}">` : ''}
                ${tab === 'pinned' ? `<input id="nm-ed-category" type="text" class="text_pole" placeholder="Category (e.g., Canon, Rule)" value="${escapeHtml(ed.category || '')}">` : ''}
                ${tab === 'chapters' ? `<input id="nm-ed-tags" type="text" class="text_pole" placeholder="Tags (comma-separated)" value="${escapeHtml(ed.tags || '')}">` : ''}
                ${tab === 'recaps' ? `<input id="nm-ed-actors" type="text" class="text_pole" placeholder="Actors (comma-separated)" value="${escapeHtml(ed.actors || '')}">` : ''}
                ${tab === 'wiki' || tab === 'secrets' ? `<input id="nm-ed-known" type="text" class="text_pole" placeholder="KnownBy (comma-separated)" value="${escapeHtml(ed.knownBy || '')}">` : ''}
                ${tab === 'secrets' ? `<input id="nm-ed-unknown" type="text" class="text_pole" placeholder="UnknownTo (comma-separated)" value="${escapeHtml(ed.unknownTo || '')}">` : ''}
                ${tab === 'secrets' ? `<input id="nm-ed-suspected" type="text" class="text_pole" placeholder="SuspectedBy (comma-separated)" value="${escapeHtml((ed.suspectedBy || []).join(', '))}">` : ''}
                ${tab === 'secrets' ? `<input id="nm-ed-hiding" type="text" class="text_pole" placeholder="HidingFrom (comma-separated)" value="${escapeHtml((ed.hidingFrom || []).join(', '))}">` : ''}
                ${tab === 'secrets' ? `<textarea id="nm-ed-falsebeliefs" rows="2" class="text_pole" placeholder="False Beliefs (one per line: Character: Belief)">${escapeHtml(Array.isArray(ed.falseBeliefs) ? ed.falseBeliefs.map(fb => typeof fb === 'string' ? fb : `${fb.character}: ${fb.belief}`).join('\n') : '')}</textarea>` : ''}
                <div class="nm-row-between">
                    <button type="button" id="nm-ed-cancel" class="menu_button">Cancel</button>
                    <button type="button" id="nm-ed-save" class="menu_button nm-btn-save">Save Entry</button>
                </div>
            </div>`;
        }
    }

    const rowsHtml = filtered.map(item => `
        <div class="nm-entry-card ${item.pinned ? 'nm-pinned' : ''}">
            <div class="nm-entry-head">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <b>${escapeHtml(getEntryTitle(tab, item))}</b>
                    ${item.pinned ? '<span class="nm-pill nm-pill-pin">PINNED</span>' : ''}
                    ${item.manualEdited ? '<span class="nm-pill nm-pill-ok">MANUAL</span>' : ''}
                    ${item.canonConflict ? '<span class="nm-pill nm-pill-conflict">CANON CONFLICT</span>' : ''}
                </div>
                <div class="nm-entry-actions">
                    <button type="button" class="menu_button" data-nm-pin="${escapeHtml(item.id)}" title="Pin/Protect">${item.pinned ? 'Unpin' : 'Pin'}</button>
                    <button type="button" class="menu_button" data-nm-edit="${escapeHtml(item.id)}">Edit</button>
                    ${item.revisions && item.revisions.length
                        ? `<button type="button" class="menu_button" data-nm-revisions="${escapeHtml(item.id)}" data-nm-tier="${escapeHtml(tab)}">Revisions</button>`
                        : ''}
                    <button type="button" class="menu_button" data-nm-del="${escapeHtml(item.id)}">Del</button>
                </div>
            </div>
            <div style="white-space:pre-wrap;">${escapeHtml(getEntryText(tab, item))}</div>
            ${item.status && item.status !== ENTRY_STATUS.ACTIVE ? `<div class="nm-hint">Status: ${escapeHtml(item.status)}</div>` : ''}
            ${item.category ? `<div class="nm-hint">Category: ${escapeHtml(item.category)}</div>` : ''}
            ${item.aliases?.length ? `<div class="nm-hint">Aliases: ${escapeHtml(item.aliases.join(', '))}</div>` : ''}
            ${item.keywords?.length ? `<div class="nm-hint">Keywords: ${escapeHtml(item.keywords.join(', '))}</div>` : ''}
            ${item.knownBy?.length ? `<div class="nm-hint">Known by: ${escapeHtml(item.knownBy.join(', '))}</div>` : ''}
            ${item.unknownTo?.length ? `<div class="nm-hint">UnknownTo: ${escapeHtml(item.unknownTo.join(', '))}</div>` : ''}
            ${item.suspectedBy?.length ? `<div class="nm-hint">SuspectedBy: ${escapeHtml(item.suspectedBy.join(', '))}</div>` : ''}
            ${item.hidingFrom?.length ? `<div class="nm-hint">HidingFrom: ${escapeHtml(item.hidingFrom.join(', '))}</div>` : ''}
            ${item.falseBeliefs?.length ? `<div class="nm-hint">False Beliefs: ${escapeHtml(item.falseBeliefs.map(fb => typeof fb === 'string' ? fb : `${fb.character}: ${fb.belief}`).join('; '))}</div>` : ''}
        </div>`).join('');

    listContainer.innerHTML = `${editorHtml}${rowsHtml || '<div class="nm-hint">No entries in this tier yet.</div>'}`;
    // Auto-scroll the inspector entry editor into view when an editor is open.
    if (runtime.editingItem) {
        scheduleScrollEditorIntoView(
            document.getElementById('nm-ed-title') ||
            document.getElementById('nm-ed-body') ||
            listContainer
        );
    }
}

function renderInspectorBody() {
    const body = document.getElementById('nm-inspector-body');
    if (!body) return;
    const mem = getChatMemory();
    const tab = runtime.inspectorTab || 'recaps';

    if (tab === 'checkpoints') {
        const rows = (mem.checkpoints || []).map(cp => `
            <div class="nm-entry-card">
                <div class="nm-entry-head">
                    <b>${escapeHtml(cp.label || 'Checkpoint')}</b>
                    <button type="button" class="menu_button" data-nm-restore-cp="${escapeHtml(cp.id)}">Restore</button>
                </div>
                <div class="nm-hint">${new Date(cp.timestamp).toLocaleString()} • Processed idx: ${cp.lastProcessedMsgIdx}</div>
            </div>`).join('');
        body.innerHTML = `
            <div class="nm-toolbar nm-row-between">
                <span class="nm-hint">Snapshots allow safe rollback on edits or deletes.</span>
                <button type="button" id="nm-ins-new-cp" class="menu_button nm-btn-primary">+ Create Checkpoint</button>
            </div>
            <div class="nm-entry-list">${rows || '<div class="nm-hint">No checkpoints yet.</div>'}</div>`;
        return;
    }

    if (tab === 'archived') {
        const tierOrder = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'];
        let html = '<div class="nm-toolbar nm-row-between"><span class="nm-hint">Superseded, disproven, and archived entries remain stored and recoverable.</span><button type="button" id="nm-ins-refresh-archived" class="menu_button">Refresh</button></div>';
        let any = false;
        for (const tierKey of tierOrder) {
            const entries = getArchivedOrInactiveEntries(mem, tierKey);
            if (!entries.length) continue;
            any = true;
            html += `<div class="nm-subhead">${escapeHtml(TIER_LABELS[tierKey] || tierKey)} (${entries.length})</div><div class="nm-entry-list">`;
            for (const e of entries) {
                const rev = Array.isArray(e.revisions) && e.revisions.length ? e.revisions[e.revisions.length - 1] : null;
                html += [
                    '<div class="nm-entry-card">',
                    `<div class="nm-entry-head"><b>${escapeHtml(getEntryTitle(tierKey, e))}</b>`,
                    `<span class="nm-pill ${e.status === 'disproven' ? 'nm-pill-conflict' : e.status === 'superseded' ? 'nm-pill-muted' : 'nm-pill-warn'}">${escapeHtml(e.status || 'inactive')}</span>`,
                    `<button type="button" class="menu_button" data-nm-restore-archived="${escapeHtml(e.id)}" data-nm-tier="${escapeHtml(tierKey)}">Restore</button>`,
                    '</div>',
                    `<div class="nm-hint">${escapeHtml(getEntryText(tierKey, e) || '').slice(0, 220)}${rev ? ` • last op: ${escapeHtml(rev.op)}` : ''}</div>`,
                    '</div>',
                ].join('');
            }
            html += '</div>';
        }
        if (!any) html += '<div class="nm-hint">No archived, superseded, or disproven entries.</div>';
        body.innerHTML = html;
        return;
    }

    if (tab === 'radar') {
        const res = runTriggerRadar();
        const activeHtml = res.active.map(a => `<div class="nm-entry-card"><b>[${escapeHtml(a.tier)}] ${escapeHtml(a.name)}</b><div class="nm-hint">Matched: ${escapeHtml((a.hits || []).join(', '))}</div></div>`).join('');
        const filteredHtml = res.filtered.map(f => `<div class="nm-entry-card"><b>[${escapeHtml(f.tier)}] ${escapeHtml(f.name)}</b><div class="nm-hint">Filtered: ${escapeHtml(f.reason)}</div></div>`).join('');
        body.innerHTML = `
            <div class="nm-hint">Present characters in lookback: <b>${escapeHtml((res.presentChars || []).join(', ') || 'None')}</b></div>
            <div class="nm-radar-grid">
                <div class="nm-radar-col">
                    <div class="nm-subhead">Active / Eligible (${res.active.length})</div>
                    <div class="nm-entry-list" style="margin-top:6px;">${activeHtml || '<div class="nm-hint">None</div>'}</div>
                </div>
                <div class="nm-radar-col">
                    <div class="nm-subhead">Filtered Out (${res.filtered.length})</div>
                    <div class="nm-entry-list" style="margin-top:6px;">${filteredHtml || '<div class="nm-hint">None</div>'}</div>
                </div>
            </div>`;
        return;
    }

    if (tab === 'conflicts') {
        const det = runDeterministicContradictionCheck();
        const all = [...det, ...(runtime.aiConflicts || [])];
        const rows = all.map(c => `<div class="nm-conflict-item"><span class="nm-pill ${c.severity === 'high' ? 'nm-pill-warn' : 'nm-pill-muted'}">${escapeHtml((c.severity || 'medium').toUpperCase())}</span> ${escapeHtml(c.message)}</div>`).join('');
        body.innerHTML = `
            <div class="nm-toolbar nm-row-between">
                <span class="nm-hint">Deterministic checks + optional Heavy LLM audit.</span>
                <button type="button" id="nm-ins-ai-audit" class="menu_button nm-btn-primary" ${runtime.auditBusy ? 'disabled' : ''}>${runtime.auditBusy ? 'Auditing...' : 'Run AI Audit'}</button>
            </div>
            <div class="nm-entry-list">${rows || '<div class="nm-hint">No contradictions detected.</div>'}</div>`;
        return;
    }

    if (tab === 'dedup') {
        const dedupTier = runtime.dedupTier || 'wiki';
        const pairs = runtime.dupCandidates || [];
        const tierOpts = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'].map(k =>
            `<option value="${k}" ${dedupTier === k ? 'selected' : ''}>${escapeHtml(TIER_LABELS[k])}</option>`
        ).join('');
        const list = mem.tiers[dedupTier] || [];
        const pairRows = pairs.map(p => {
            const a = list.find(x => x.id === p.idA);
            const b = list.find(x => x.id === p.idB);
            if (!a || !b) return '';
            return `<div class="nm-entry-card"><b>${(p.sim * 100).toFixed(0)}% match:</b> "${escapeHtml(getEntryTitle(dedupTier, a))}" vs "${escapeHtml(getEntryTitle(dedupTier, b))}"</div>`;
        }).join('');
        body.innerHTML = `
            <div class="nm-toolbar">
                <select id="nm-dedup-tier" class="text_pole" style="width:auto;">${tierOpts}</select>
                <label class="nm-hint">Threshold: <input id="nm-dedup-thresh" type="number" step="0.05" min="0.3" max="0.95" class="text_pole" style="width:75px;display:inline-block;" value="${runtime.dupThreshold}"></label>
                <button type="button" id="nm-dedup-scan" class="menu_button nm-btn-primary">Scan</button>
                <button type="button" id="nm-dedup-apply" class="menu_button nm-btn-save">Merge All (${pairs.length})</button>
            </div>
            <div class="nm-entry-list">${pairRows || '<div class="nm-hint">Click Scan to find duplicate entries in the selected tier.</div>'}</div>`;
        return;
    }

    const wikiCategories = ['All', 'Entity', 'Location', 'Event', 'Faction', 'Rule', 'Schedule & Routine', 'Culture & Customs', 'Relationship', 'Item & Artifact', 'History', 'Worldbuilding', 'Magic & Tech', 'Intimate Profile'];
    const wikiFilterHtml = tab === 'wiki' ? `
        <div class="nm-wiki-category-filters" role="group" aria-label="Dynamic Wiki category filters">
            ${wikiCategories.map(category => {
                const count = category === 'All' ? (mem.tiers.wiki || []).length
                    : (mem.tiers.wiki || []).filter(item => (item.category || classifyImportedWikiCategory(item)) === category).length;
                return `<button type="button" class="nm-wiki-filter-pill ${(runtime.inspectorWikiCategory || 'All') === category ? 'active' : ''}" data-nm-wiki-category="${category}">${category} <span>${count}</span></button>`;
            }).join('')}
        </div>` : '';
    body.innerHTML = `
        <div class="nm-toolbar nm-row-between">
            <input id="nm-ins-search" type="search" class="text_pole nm-grow" placeholder="Search ${escapeHtml(TIER_LABELS[tab] || tab)}..." value="${escapeHtml(runtime.inspectorSearch || '')}">
            <button type="button" id="nm-ins-add" class="menu_button nm-btn-primary">+ Add</button>
        </div>
        ${wikiFilterHtml}
        <div id="nm-ins-list" class="nm-entry-list"></div>`;
    renderInspectorTierList();
}

function openInspectorModal(tab) {
    ensureModalsMounted();
    if (tab) runtime.inspectorTab = tab;
    renderInspectorTabs();
    renderInspectorBody();
    document.getElementById('nm-inspector-modal').style.display = 'flex';
}

function showTriggerRadar() {
    openInspectorModal('radar');
}

function openDedupModal() {
    openInspectorModal('dedup');
}

function bindDocumentDelegatedEvents() {
    if (globalThis.__nmDocDelegatedBound) return;
    globalThis.__nmDocDelegatedBound = true;

    document.addEventListener('keydown', (e) => {
        if (!__nmActive) return;
        if (e.key !== 'Escape') return;
        const modals = ['nm-preview-modal', 'nm-diff-modal', 'nm-inspector-modal'];
        for (const id of modals) {
            const el = document.getElementById(id);
            if (el && el.style.display === 'flex') {
                el.style.display = 'none';
                if (id === 'nm-diff-modal') {
                    runtime.pendingDiff = null;
                }
                break;
            }
        }
    });

    document.addEventListener('change', (e) => {
        if (!__nmActive) return;
        if (e.target?.id === 'nm-dedup-tier') {
            runtime.dedupTier = e.target.value;
            runtime.dupCandidates = [];
            renderInspectorBody();
        } else if (e.target?.id === 'nm-dedup-thresh') {
            runtime.dupThreshold = Math.min(0.95, Math.max(0.3, Number(e.target.value) || 0.65));
        }
    });

    document.addEventListener('click', async (e) => {
        if (!__nmActive) return;
        const target = e.target;
        if (!target) return;
        try {

        const closeBtn = target.closest?.('[data-nm-close]');
        if (closeBtn) {
            const id = closeBtn.dataset.nmClose;
            const m = document.getElementById(id);
            if (m) m.style.display = 'none';
            if (id === 'nm-diff-modal') runtime.pendingDiff = null;
            return;
        }
        if (target.classList?.contains('nm-modal-overlay')) {
            target.style.display = 'none';
            if (target.id === 'nm-diff-modal') runtime.pendingDiff = null;
            return;
        }

        if (target.closest?.('#nm-diff-discard')) {
            runtime.pendingDiff = null;
            const m = document.getElementById('nm-diff-modal');
            if (m) m.style.display = 'none';
            if (runtime.rescanQueued) {
                runtime.rescanQueued = false;
                scanAndExtract({ manual: false }).catch(err => showErrorBanner(err?.message || err));
            }
            return;
        }
        if (target.closest?.('#nm-diff-apply')) {
            const pending = runtime.pendingDiff;
            const m = document.getElementById('nm-diff-modal');
            if (pending) {
                pending.items.forEach((it, idx) => {
                    const chk = document.querySelector(`.nm-diff-check[data-idx="${idx}"]`);
                    const ttl = document.querySelector(`.nm-diff-title[data-idx="${idx}"]`);
                    const cnt = document.querySelector(`.nm-diff-content[data-idx="${idx}"]`);
                    const knw = document.querySelector(`.nm-diff-known[data-idx="${idx}"]`);
                    const unk = document.querySelector(`.nm-diff-unknown[data-idx="${idx}"]`);
                    if (chk) it.checked = chk.checked;
                    if (ttl) it.title = ttl.value;
                    if (cnt) it.content = cnt.value;
                    if (knw || unk) {
                        it.meta = it.meta || {};
                        if (knw) it.meta.knownBy = normalizeStringArray(knw.value);
                        if (unk) it.meta.unknownTo = normalizeStringArray(unk.value);
                    }
                    const frc = document.querySelector(`.nm-diff-force[data-idx="${idx}"]`);
                    if (frc) it.forceOverride = frc.checked;
                });
                runtime.pendingDiff = null;
                if (m) m.style.display = 'none';
                try {
                    await pending.onApply(pending.items);
                } catch (err) {
                    showErrorBanner(err?.message || err);
                } finally {
                    if (runtime.rescanQueued && !runtime.busy) {
                        runtime.rescanQueued = false;
                        scanAndExtract({ manual: false }).catch(err => showErrorBanner(err?.message || err));
                    }
                }
            } else if (m) {
                m.style.display = 'none';
            }
            return;
        }

        const wikiCategoryBtn = target.closest?.('[data-nm-wiki-category]');
        if (wikiCategoryBtn) {
            runtime.inspectorWikiCategory = wikiCategoryBtn.dataset.nmWikiCategory || 'All';
            renderInspectorBody();
            return;
        }

        const tabBtn = target.closest?.('[data-nm-tab]');
        if (tabBtn) {
            runtime.inspectorTab = tabBtn.dataset.nmTab;
            runtime.editingItem = null;
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-ins-add')) {
            runtime.editingItem = { tier: runtime.inspectorTab, id: null, title: '', content: '', category: '', aliases: '', keywords: '', tags: '', actors: '', knownBy: '', unknownTo: '' };
            renderInspectorBody();
            return;
        }
        if (target.closest?.('#nm-ed-cancel')) {
            runtime.editingItem = null;
            renderInspectorBody();
            return;
        }
        if (target.closest?.('#nm-ed-save') && runtime.editingItem) {
            const ed = runtime.editingItem;
            const tier = ed.tier;
            const mem = getChatMemory();
            const title = document.getElementById('nm-ed-title')?.value?.trim() || '';
            const content = document.getElementById('nm-ed-body')?.value?.trim() || '';
            if (!title && !content) {
                showErrorBanner('Entry must have a title or content.');
                return;
            }
            const effTitle = title || 'Untitled';
            const category = document.getElementById('nm-ed-category')?.value?.trim() || '';
            const aliases = normalizeStringArray(document.getElementById('nm-ed-aliases')?.value || '');
            const keywords = normalizeStringArray(document.getElementById('nm-ed-keywords')?.value || '');
            const tags = normalizeStringArray(document.getElementById('nm-ed-tags')?.value || '');
            const actors = normalizeStringArray(document.getElementById('nm-ed-actors')?.value || '');
            const knownBy = normalizeStringArray(document.getElementById('nm-ed-known')?.value || '');
            const unknownTo = normalizeStringArray(document.getElementById('nm-ed-unknown')?.value || '');
            const suspectedBy = normalizeStringArray(document.getElementById('nm-ed-suspected')?.value || '');
            const hidingFrom = normalizeStringArray(document.getElementById('nm-ed-hiding')?.value || '');
            const falseBeliefsRaw = document.getElementById('nm-ed-falsebeliefs')?.value || '';
            const falseBeliefs = falseBeliefsRaw.split('\n').map(line => {
                const trimmed = line.trim();
                if (!trimmed) return null;
                const colonIdx = trimmed.indexOf(':');
                if (colonIdx > 0) {
                    return { character: trimmed.slice(0, colonIdx).trim(), belief: trimmed.slice(colonIdx + 1).trim() };
                }
                return { character: trimmed, belief: '' };
            }).filter(Boolean);

            if (ed.id) {
                const item = mem.tiers[tier]?.find(x => x.id === ed.id);
                if (item) {
                    if (tier === 'wiki') {
                        item.name = effTitle;
                        item.content = content;
                        item.category = category || 'Lore';
                        item.aliases = aliases;
                        item.keywords = keywords.length ? keywords : [effTitle];
                        item.knownBy = knownBy;
                    } else if (tier === 'states') {
                        item.character = effTitle;
                        item.content = content;
                    } else if (tier === 'secrets') {
                        item.title = effTitle;
                        item.secret = content;
                        item.keywords = keywords;
                        item.knownBy = knownBy;
                        item.unknownTo = unknownTo;
                        item.suspectedBy = suspectedBy;
                        item.hidingFrom = hidingFrom;
                        item.falseBeliefs = falseBeliefs;
                    } else if (tier === 'pinned') {
                        item.title = effTitle;
                        item.content = content;
                        item.category = category || 'Canon';
                    } else if (tier === 'chapters') {
                        item.title = effTitle;
                        item.content = content;
                        item.tags = tags;
                    } else {
                        item.title = effTitle;
                        item.content = content;
                        item.actors = actors;
                    }
                    item.manualEdited = true;
                }
            } else {
                const activeChat = getActiveChat();
                const idx = activeChat.length > 0 ? activeChat.length - 1 : -1;
                if (tier === 'wiki') mem.tiers.wiki.push({ id: uid('wik'), name: effTitle, category: category || 'Lore', aliases, keywords: keywords.length ? keywords : [effTitle], content, knownBy, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'states') mem.tiers.states.push({ id: uid('sta'), character: effTitle, content, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'secrets') mem.tiers.secrets.push({ id: uid('sec'), title: effTitle, secret: content, knownBy, unknownTo, severity: 'medium', keywords, suspectedBy, falseBeliefs, hidingFrom, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'pinned') mem.tiers.pinned.push({ id: uid('pin'), title: effTitle, content, category: category || 'Canon', msgIndex: idx, timestamp: Date.now(), pinned: true, manualEdited: true });
                else if (tier === 'chapters') {
                    const nextNum = Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1;
                    mem.tiers.chapters.push({ id: uid('chap'), chapterNum: nextNum, title: effTitle, content, tags, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                } else mem.tiers.recaps.push({ id: uid('rec'), title: effTitle, content, actors, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
            }
            runtime.editingItem = null;
            await saveChatMemory();
            buildInjectionPrompts({ forceRefreshStatic: true });
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        const editBtn = target.closest?.('[data-nm-edit]');
        if (editBtn) {
            const tier = runtime.inspectorTab;
            const item = getChatMemory().tiers[tier]?.find(x => x.id === editBtn.dataset.nmEdit);
            if (item) {
                runtime.editingItem = {
                    tier,
                    id: item.id,
                    title: getEntryTitle(tier, item),
                    content: getEntryText(tier, item),
                    category: item.category || '',
                    aliases: (item.aliases || []).join(', '),
                    keywords: (item.keywords || []).join(', '),
                    tags: (item.tags || []).join(', '),
                    actors: (item.actors || []).join(', '),
                    knownBy: (item.knownBy || []).join(', '),
                    unknownTo: (item.unknownTo || []).join(', '),
                    suspectedBy: (item.suspectedBy || []).join(', '),
                    hidingFrom: (item.hidingFrom || []).join(', '),
                    falseBeliefs: Array.isArray(item.falseBeliefs) ? item.falseBeliefs.map(fb => typeof fb === 'string' ? fb : `${fb.character}: ${fb.belief}`).join('\n') : '',
                };
                renderInspectorBody();
            }
            return;
        }

        const revisionsBtn = target.closest?.('[data-nm-revisions]');
        if (revisionsBtn) {
            const tier = revisionsBtn.dataset.nmTier;
            const id = revisionsBtn.dataset.nmRevisions;
            runtime.editingItem = { tier, id, _viewRevisions: true };
            renderInspectorBody();
            return;
        }

        const restoreRevBtn = target.closest?.('[data-nm-restore-rev]');
        if (restoreRevBtn) {
            const tier = restoreRevBtn.dataset.nmTier;
            const id = restoreRevBtn.dataset.nmRestoreRev;
            const revIdx = Number(restoreRevBtn.dataset.nmRev);
            const mem = getChatMemory();
            if (restoreEntryRevision(mem, tier, id, revIdx)) {
                await saveChatMemory();
                buildInjectionPrompts({ forceRefreshStatic: true });
                renderInspectorBody();
                showSuccessBanner('Revision restored.');
            } else {
                showErrorBanner('Could not restore that revision.');
            }
            return;
        }

        const pinBtn = target.closest?.('[data-nm-pin]');
        if (pinBtn) {
            const tier = runtime.inspectorTab;
            const item = getChatMemory().tiers[tier]?.find(x => x.id === pinBtn.dataset.nmPin);
            if (item) {
                item.pinned = !item.pinned;
                item.manualEdited = true;
                await saveChatMemory();
                buildInjectionPrompts({ forceRefreshStatic: true });
                renderInspectorBody();
            }
            return;
        }

        const delBtn = target.closest?.('[data-nm-del]');
        if (delBtn) {
            const tier = runtime.inspectorTab;
            const mem = getChatMemory();
            createCheckpoint(`Pre-Delete ${tier}`);
            mem.tiers[tier] = (mem.tiers[tier] || []).filter(x => x.id !== delBtn.dataset.nmDel);
            await saveChatMemory();
            buildInjectionPrompts({ forceRefreshStatic: true });
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-ins-new-cp')) {
            createCheckpoint('Manual Checkpoint');
            await saveChatMemory();
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        const cpBtn = target.closest?.('[data-nm-restore-cp]');
        if (cpBtn) {
            await restoreCheckpoint(cpBtn.dataset.nmRestoreCp);
            renderInspectorTabs();
            renderInspectorBody();
            showSuccessBanner('Checkpoint restored.');
            return;
        }

        const restoreArchivedBtn = target.closest?.('[data-nm-restore-archived]');
        if (restoreArchivedBtn) {
            const tier = restoreArchivedBtn.dataset.nmTier;
            const id = restoreArchivedBtn.dataset.nmRestoreArchived;
            const mem = getChatMemory();
            const list = mem.tiers[tier];
            if (Array.isArray(list)) {
                const entry = list.find(e => e && e.id === id);
                if (entry) {
                    entry.status = ENTRY_STATUS.ACTIVE;
                    delete entry.supersededBy;
                    delete entry.supersedes;
                    pushRevision(entry, revisionRecord(RECONCILE_OPS.UPDATE, {}, { status: ENTRY_STATUS.ACTIVE }, -1, {}, 'Restored from archived/inactive status', CONFIDENCE.MEDIUM));
                    await saveChatMemory();
                    buildInjectionPrompts({ forceRefreshStatic: true });
                    renderInspectorTabs();
                    renderInspectorBody();
                    showSuccessBanner('Entry restored to active status.');
                }
            }
            return;
        }

        if (target.closest?.('#nm-ins-ai-audit')) {
            if (runtime.auditBusy) return;
            renderInspectorBody();
            try {
                await runAiContradictionAudit();
            } catch (err) {
                showErrorBanner(err?.message || err);
            } finally {
                renderInspectorBody();
            }
            return;
        }

        if (target.closest?.('#nm-dedup-scan')) {
            const tierEl = document.getElementById('nm-dedup-tier');
            const thEl = document.getElementById('nm-dedup-thresh');
            if (tierEl) runtime.dedupTier = tierEl.value;
            if (thEl) runtime.dupThreshold = Math.min(0.95, Math.max(0.3, Number(thEl.value) || 0.65));
            scanTierDuplicates(runtime.dedupTier || 'wiki');
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-dedup-apply')) {
            const count = await dedupAllCandidates(runtime.dedupTier || 'wiki');
            renderInspectorTabs();
            renderInspectorBody();
            showSuccessBanner(`Merged ${count} duplicate(s).`);
            return;
        }
        } catch (err) {
            showErrorBanner(err?.message || err, { toast: true });
        }
    });

    document.addEventListener('input', (e) => {
        if (!__nmActive) return;
        if (e.target?.id === 'nm-ins-search') {
            runtime.inspectorSearch = e.target.value || '';
            renderInspectorTierList();
        }
    });
}

function closeMasterImportPreview() {
    const modal = document.getElementById('nm-master-import-preview');
    if (modal) modal.remove();
    pendingMasterImportPreview = null;
}

function openMasterImportPreview(preview) {
    closeMasterImportPreview();
    pendingMasterImportPreview = preview;
    const overlay = document.createElement('div');
    overlay.id = 'nm-master-import-preview';
    overlay.className = 'nm-modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;z-index:100050;background:rgba(0,0,0,.78);';
    const panel = document.createElement('div');
    panel.className = 'nm-modal-box';
    panel.style.cssText = 'display:flex;flex-direction:column;width:min(760px,96vw);max-height:calc(100dvh - 24px);overflow:hidden;';
    const header = document.createElement('div');
    header.className = 'nm-modal-header';
    const title = document.createElement('h3');
    title.textContent = 'Master Import Package — Preview';
    header.appendChild(title);
    const body = document.createElement('div');
    body.className = 'nm-modal-body';
    body.style.cssText = 'overflow-y:auto;min-height:0;white-space:normal;';
    const lines = [
        'File: ' + preview.fileName,
        'Detected: ' + preview.detected.join(', '),
        'Canonical records: ' + preview.counts.records,
        ...Object.entries(preview.counts.byType).map(([type, count]) => type + ': ' + count),
        'Skipped/unsupported records: ' + preview.counts.skippedRecords,
        'Character portraits mapped: ' + preview.counts.portraits,
        'Portraits skipped or unmapped: ' + preview.counts.skippedPortraits,
        'Backup settings keys: ' + preview.counts.settingsKeys,
        'V1 chat memory included: ' + (preview.counts.hasMemoryBackup ? 'Yes' : 'No'),
        'Destination conflicts (duplicate record IDs / portrait paths): ' + (preview.conflicts?.recordIds || 0) + ' / ' + (preview.conflicts?.portraitPaths || 0),
        'NIF World Info entries preserved: ' + (preview.nifPackage?.lorebook?.entries ? Object.keys(preview.nifPackage.lorebook.entries).length : 0),
    ];
    for (const line of lines) {
        const row = document.createElement('p');
        row.textContent = line;
        body.appendChild(row);
    }
    const note = document.createElement('p');
    note.textContent = 'Import writes records, checkpoints, World Info and portrait bytes into this chat’s V4-scoped IndexedDB record. Existing ingestion cursors and transcript messages are preserved. Existing canonical record IDs are skipped rather than merged.';
    body.appendChild(note);
    for (const item of preview.skippedPortraits.slice(0, 12)) {
        const row = document.createElement('p');
        row.textContent = 'Skipped portrait: ' + (item.path || '(unknown file)') + ' — ' + item.reason;
        body.appendChild(row);
    }
    const footer = document.createElement('div');
    footer.className = 'nm-modal-footer';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'menu_button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', closeMasterImportPreview);
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'menu_button nm-btn-primary';
    confirmBtn.id = 'nm-master-import-confirm';
    confirmBtn.textContent = 'Import Package';
    confirmBtn.addEventListener('click', async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Importing…';
        try {
            await commitMasterImportPreview();
            closeMasterImportPreview();
        } catch (err) {
            confirmBtn.textContent = 'Retry Import';
            showErrorBanner('Master import failed: ' + (err?.message || err), { toast: true });
        } finally {
            if (confirmBtn.isConnected) {
                confirmBtn.disabled = false;
                if (/^(?:Classifying|Classified|Importing)/.test(confirmBtn.textContent)) confirmBtn.textContent = 'Import Package';
            }
        }
    });
    footer.append(cancel, confirmBtn);
    panel.append(header, body, footer);
    overlay.appendChild(panel);
    overlay.addEventListener('click', event => { if (event.target === overlay) closeMasterImportPreview(); });
    document.body.appendChild(overlay);
}

function mergeBackupMemoryPreservingCursor(current, imported) {
    const merged = deepClone(current);
    if (!isPlainObj(imported)) return merged;
    const cursorFields = new Set(['lastProcessedMsgIdx', 'lastProcessedMsgHash', 'lastContentHash', 'cacheLock', 'checkpoints', 'stats']);
    for (const [key, value] of Object.entries(imported)) {
        if (cursorFields.has(key) && key !== 'checkpoints') continue;
        if (key === 'checkpoints' && Array.isArray(value)) {
            if (!Array.isArray(merged.checkpoints)) merged.checkpoints = [];
            const known = new Set(merged.checkpoints.map(item => String(item?.id || '')));
            for (const checkpoint of value) {
                const id = String(checkpoint?.id || '');
                if (id && !known.has(id)) { merged.checkpoints.push(deepClone(checkpoint)); known.add(id); }
            }
        } else if (key === 'tiers' && isPlainObj(value)) {
            for (const [tier, rows] of Object.entries(value)) {
                if (!Array.isArray(rows)) continue;
                if (!Array.isArray(merged.tiers[tier])) merged.tiers[tier] = [];
                const seen = new Set(merged.tiers[tier].map(item => item?.id ? 'id:' + item.id : 'json:' + JSON.stringify(item)));
                for (const item of rows) {
                    const signature = item?.id ? 'id:' + item.id : 'json:' + JSON.stringify(item);
                    if (!seen.has(signature)) { merged.tiers[tier].push(deepClone(item)); seen.add(signature); }
                }
            }
        } else if (key !== 'version') {
            merged[key] = deepClone(value);
        }
    }
    return merged;
}

async function commitMasterImportPreview() {
    const preview = pendingMasterImportPreview;
    if (!preview) throw new Error('The import preview has expired. Select the package again.');
    await scopedStorageReady;
    const scopeKey = getScopedStoryKey();
    const currentRecord = await loadStoryData(scopeKey) || {};
    const confirmButton = document.getElementById('nm-master-import-confirm');
    const semanticImport = await classifyImportedRecordsSemantically(preview.records, {
        storyContext: buildSemanticStoryContext(preview.nifPackage?.scenarioImporter?.characterCard || null),
        onProgress: ({ batch, totalBatches, completed, total, status }) => {
            if (!confirmButton?.isConnected) return;
            confirmButton.textContent = status === 'request'
                ? `Classifying batch ${batch}/${totalBatches} · ${completed}/${total} records`
                : status === 'failed'
                    ? `Batch ${batch}/${totalBatches} failed · ${completed}/${total}`
                    : `Classified ${completed}/${total} records · batch ${batch}/${totalBatches}`;
        },
    });
    const merged = mergeImportedRecords(currentRecord.importedRecords, semanticImport.records);
    const existingAssets = Array.isArray(currentRecord.icaAssets) ? currentRecord.icaAssets : [];
    const assetKeys = new Set(existingAssets.map(asset => String(asset?.characterKey || '') + '|' + String(asset?.path || '')));
    const nextAssets = [...existingAssets];
    let portraitsAdded = 0;
    for (const asset of preview.portraits) {
        const key = String(asset.characterKey || '') + '|' + String(asset.path || '');
        if (assetKeys.has(key)) continue;
        nextAssets.push({ ...asset, ...(asset.data ? { data: new Uint8Array(asset.data) } : {}) });
        assetKeys.add(key);
        portraitsAdded++;
    }
    const meta = getActiveChatMetadata();
    const previousMemory = isPlainObj(meta[MODULE_NAME]) ? deepClone(meta[MODULE_NAME]) : null;
    let importedMemory = null;
    if (preview.backupMemory) {
        importedMemory = mergeBackupMemoryPreservingCursor(getChatMemory(), preview.backupMemory);
    }
    const projection = projectImportedRecords(importedMemory || getChatMemory(), merged.records);
    const projectedMemory = projection.memory;
    const importedPackages = Array.isArray(currentRecord.importedPackages) ? [...currentRecord.importedPackages] : [];
    if (preview.nifPackage && !importedPackages.some(item => item?.packageKey && item.packageKey === preview.nifPackage.packageKey)) importedPackages.push(deepClone(preview.nifPackage));
    const importedLorebooks = Array.isArray(currentRecord.importedLorebooks) ? [...currentRecord.importedLorebooks] : [];
    if (preview.nifPackage?.lorebook && Object.keys(preview.nifPackage.lorebook).length) {
        const lorebookKey = JSON.stringify(preview.nifPackage.lorebook);
        if (!importedLorebooks.some(item => JSON.stringify(item) === lorebookKey)) importedLorebooks.push(deepClone(preview.nifPackage.lorebook));
    }
    const patch = {
        importedRecords: merged.records,
        importedPackages,
        importedLorebooks,
        icaAssets: nextAssets,
        masterImport: {
            lastImportedAt: new Date().toISOString(),
            sourceFileName: preview.fileName,
            detected: [...preview.detected],
            importedRecordCount: merged.imported,
            duplicateRecordCount: merged.duplicates,
            importedPortraitCount: portraitsAdded,
            skippedPortraitCount: preview.counts.skippedPortraits,
        },
    };
    if (importedMemory || projection.changed) patch.memory = projectedMemory;
    try {
        // A single story-row transaction preserves all unrelated fields, including
        // destination ingestion cursors, WKW state and existing canonical records.
        await saveStoryData(scopeKey, patch);
        if (importedMemory || projection.changed) meta[MODULE_NAME] = deepClone(projectedMemory);
    } catch (error) {
        if (previousMemory) meta[MODULE_NAME] = previousMemory;
        throw error;
    }
    if (preview.settings) {
        getActiveExtensionSettings()[MODULE_NAME] = deepMerge(DEFAULT_SETTINGS, preview.settings);
        await persistSettings(false);
    }
    if (preview.inlineAvatars) {
        getActiveExtensionSettings()[ICA_MODULE_NAME] = deepMerge(ICA_DEFAULT_SETTINGS, preview.inlineAvatars);
        saveActiveSettings();
    }
    // Also hydrate already-stored assets on a duplicate/retry import: duplicate
    // detection must never prevent the first successful projection into ICA.
    await hydrateImportedIcaAssets(nextAssets, merged.records, scopeKey);
    if (importedMemory || projection.changed) {
        buildInjectionPrompts({ forceRefreshStatic: true });
        injectWkwPrompt();
        refreshWkwEntryList();
        updateTokenBarUI();
        if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
            renderInspectorTabs();
            renderInspectorBody();
        }
    }
    showSuccessBanner('Master import complete: ' + merged.imported + ' record(s), ' + portraitsAdded + ' portrait(s), ' + merged.duplicates + ' duplicate record(s) skipped; ' + projection.imported + ' record(s) projected. Semantic classification: ' + semanticImport.classified + ' complete, ' + semanticImport.failed + ' unavailable.', { toast: true });
    return { importedRecords: merged.imported, portraitsAdded, duplicates: merged.duplicates, projectedRecords: projection.imported };
}

async function inspectSelectedMasterImport(file) {
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const entries = /\.zip$/i.test(file.name)
        ? await readZipArchiveEntries(bytes)
        : [{ name: file.name, data: bytes }];
    const preview = inspectMasterImport(entries, file.name);
    const scopeKey = getScopedStoryKey();
    const destination = await loadStoryData(scopeKey) || {};
    const existingIds = new Set((destination.importedRecords || []).map(record => String(record?.id || '')).filter(Boolean));
    const existingAssetKeys = new Set((destination.icaAssets || []).map(asset => String(asset?.characterKey || '') + '|' + String(asset?.path || '')));
    preview.conflicts = {
        recordIds: preview.records.filter(record => record.id && existingIds.has(String(record.id))).length,
        portraitPaths: preview.portraits.filter(asset => existingAssetKeys.has(String(asset.characterKey || '') + '|' + String(asset.path || ''))).length
    };
    openMasterImportPreview(preview);
}

function bindSettingsUIEvents() {
    const root = document.getElementById('nexus-memory-settings');
    if (!root || root.dataset.nmBound) return;
    root.dataset.nmBound = '1';

    root.addEventListener('change', async (e) => {
        const el = e.target?.closest?.('[data-nm-setting]');
        if (el) {
            const s = getSettings();
            const path = el.dataset.nmSetting;
            let val;
            if (el.type === 'checkbox') {
                val = el.checked;
            } else if (el.type === 'number' || el.type === 'range') {
                const raw = el.value === '' ? NaN : Number(el.value);
                const fallback = getByPath(DEFAULT_SETTINGS, path) ?? 0;
                val = Number.isFinite(raw) ? raw : fallback;
                if (el.min !== '' && Number.isFinite(Number(el.min))) val = Math.max(Number(el.min), val);
                if (el.max !== '' && Number.isFinite(Number(el.max))) val = Math.min(Number(el.max), val);
            } else {
                val = el.value;
            }
            setByPath(s, path, val);
            syncSettingsToUI();
            await persistSettings(false);
            buildInjectionPrompts();
            return;
        }
        const wkwEl = e.target?.closest?.('[data-wkw-setting]');
        if (wkwEl) {
            const s = getWkwSettings();
            const path = wkwEl.dataset.wkwSetting;
            let val;
            if (wkwEl.type === 'checkbox') {
                val = wkwEl.checked;
            } else if (wkwEl.type === 'number') {
                const raw = wkwEl.value === '' ? NaN : Number(wkwEl.value);
                const fallback = WKW_DEFAULT_SETTINGS[path] ?? 0;
                val = Number.isFinite(raw) ? Math.round(raw) : fallback;
                if (wkwEl.min !== '' && Number.isFinite(Number(wkwEl.min))) val = Math.max(Number(wkwEl.min), val);
                if (wkwEl.max !== '' && Number.isFinite(Number(wkwEl.max))) val = Math.min(Number(wkwEl.max), val);
            } else {
                val = wkwEl.value;
            }
            setByPath(s, path, val);
            persistWkwSettings(false);
            injectWkwPrompt();
            return;
        }
        if (e.target?.id === 'nm-master-import-file') {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
                try { await inspectSelectedMasterImport(file); }
                catch (err) { showErrorBanner('Package preview failed: ' + (err?.message || err), { toast: true }); }
            }
        }
        if (e.target?.id === 'nm-import-file') {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
                try {
                    await importMemoryJson(file);
                } catch (err) {
                    if (!err?._nmNotified) {
                        showErrorBanner('Import failed: ' + (err?.message || err), { toast: true });
                    }
                }
            }
        }
        if (e.target?.id === 'wkw-import-file') {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
                try {
                    await importWkwJson(file);
                } catch (err) {
                    if (!err?._nmNotified) {
                        setWkwStatus(`Import failed: ${err?.message || err}`, true);
                    }
                }
            }
        }
    });

    root.addEventListener('click', async (e) => {
        const t = e.target;
        if (!t) return;

        const testBtn = t.closest?.('.nm-btn-test-backend');
        if (testBtn) {
            const roleKey = testBtn.dataset.backend || testBtn.closest?.('[data-backend]')?.dataset?.backend;
            if (roleKey) await testBackendConnection(roleKey);
            return;
        }

        const featureChip = t.closest?.('.nm-feature-chip');
        if (featureChip) {
            const feature = featureChip.dataset.nmFeature;
            const sectionIds = {
                memory: 'nm-section-core',
                knowledge: 'wkw-settings',
                avatars: 'nm-ica-section',
                tools: 'nm-section-backend',
                settings: 'nm-section-core',
            };
            const targetId = sectionIds[feature] || 'nm-section-core';
            // Update active chip state.
            document.querySelectorAll('.nm-feature-chip').forEach(c => c.classList.remove('active'));
            featureChip.classList.add('active');
            // Scroll the target section into view.
            const target = document.getElementById(targetId);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                try { target.open = true; } catch { /* details may already be open */ }
            }
            return;
        }

        const wkEditBtn = t.closest?.('.wkw-btn-edit');
        if (wkEditBtn) {
            const entryId = wkEditBtn.dataset.id;
            if (entryId) openWkwEntryEditor(entryId);
            return;
        }
        const wkDelBtn = t.closest?.('.wkw-btn-delete');
        if (wkDelBtn) {
            const entryId = wkDelBtn.dataset.id;
            if (entryId) {
                if (typeof globalThis.confirm === 'function' && !globalThis.confirm('Delete this entry?')) return;
                deleteWkwManualEntry(entryId);
            }
            return;
        }

        const btn = t.closest?.('button');
        if (!btn) return;
        try {
            switch (btn.id) {
                case 'nm-btn-scan':
                    await scanAndExtract({ manual: true });
                    break;
                case 'nm-btn-merge':
                    await mergeChapters({ manual: true });
                    break;
                case 'nm-btn-inspector':
                    openInspectorModal();
                    break;
                case 'nm-btn-preview-prompt':
                    openPromptPreviewModal();
                    break;
                case 'nm-btn-sync-lore':
                    await syncLorebook({ silent: false });
                    break;
                case 'nm-btn-pause-queue':
                    runtime.paused = !runtime.paused;
                    updateStatusPill();
                    break;
                case 'nm-btn-stop-queue':
                    runtime.stopRequested = true;
                    runtime.paused = false;
                    runtime.rescanQueued = false;
                    abortActiveRequest();
                    updateStatusPill();
                    break;
                case 'nm-btn-refresh-cache':
                    buildInjectionPrompts({ forceRefreshStatic: true });
                    await saveChatMemory();
                    showSuccessBanner('Cache-Lock refreshed.');
                    break;
                case 'nm-btn-unhide-all':
                    await unhideAllMessages();
                    break;
                case 'nm-btn-save-settings':
                    await persistSettings(true);
                    buildInjectionPrompts();
                    break;
                case 'nm-btn-apply-preset': {
                    const s = getSettings();
                    const key = document.getElementById('nm-detail-preset')?.value || s.detailPreset || 'balanced';
                    const tpl = PRESET_TEMPLATES[key];
                    if (tpl) {
                        s.detailPreset = key;
                        s.templates = { ...s.templates, ...deepClone(tpl) };
                        syncSettingsToUI();
                        await persistSettings(true);
                    }
                    break;
                }
                case 'nm-btn-refresh-profiles':
                    populateProfileDropdowns();
                    showSuccessBanner('Connection profiles refreshed.');
                    break;
                case 'nm-btn-export-json':
                    exportMemoryJson({ includeSettings: true });
                    break;
                case 'nm-btn-export-memory-only':
                    exportMemoryJson({ includeSettings: false });
                    break;
                case 'nm-btn-import-json':
                    document.getElementById('nm-import-file')?.click();
                    break;
                case 'nm-btn-master-import':
                    document.getElementById('nm-master-import-file')?.click();
                    break;
                case 'wkw-btn-scan-all':
                    await runWkwFullChatScan({ manual: true });
                    break;
                case 'wkw-btn-save-present-now':
                    await saveWkwManualPresence(false);
                    break;
                case 'wkw-btn-clear-present-now':
                    await saveWkwManualPresence(true);
                    break;
                case 'wkw-btn-export-json':
                    exportWkwJson();
                    break;
                case 'wkw-btn-import-json':
                    document.getElementById('wkw-import-file')?.click();
                    break;
                case 'wkw-btn-save-entry':
                    saveWkwManualEntry();
                    break;
                case 'wkw-btn-delete-entry': {
                    const idInp = document.getElementById('wkw-edit-entry-id');
                    const entryId = idInp ? idInp.value : '';
                    if (entryId) {
                        if (typeof globalThis.confirm === 'function' && !globalThis.confirm('Delete this entry?')) return;
                        deleteWkwManualEntry(entryId);
                    }
                    break;
                }
                case 'wkw-btn-cancel-entry':
                    closeWkwEntryEditor();
                    break;
                case 'nm-btn-reset-chat':
                    if (confirm('Reset Nexus Memory for this chat? (A checkpoint will be saved first.)')) {
                        await resetChatMemory();
                    }
                    break;
                case 'nm-clear-error':
                    clearErrorBanner();
                    break;
            }
        } catch (err) {
            showErrorBanner(err?.message || err);
        }
    });
}function syncSettingsToUI() {
    const s = getSettings();
    const root = document.getElementById('nexus-memory-settings');
    if (!root) return;
    for (const el of root.querySelectorAll('[data-nm-setting]')) {
        const path = el.dataset.nmSetting;
        const val = getByPath(s, path);
        if (el.type === 'checkbox') {
            el.checked = Boolean(val);
        } else {
            el.value = val ?? '';
        }
    }
    for (const backendKey of ['fast', 'heavy', 'clip', 'fallback']) {
        const modeSel = root.querySelector(`.nm-mode-select[data-nm-setting="backends.${backendKey}.mode"]`);
        const card = root.querySelector(`.nm-backend-card[data-backend="${backendKey}"]`);
        const modeA = card?.querySelector('.nm-mode-a');
        const modeB = card?.querySelector('.nm-mode-b');
        if (modeSel && modeA && modeB) {
            const v = modeSel.value;
            modeA.style.display = v === 'A' ? 'flex' : 'none';
            modeB.style.display = (v === 'B_OAI' || v === 'B_GEMINI') ? 'flex' : 'none';
        }
    }
}

function syncWkwManualPresenceToUI() {
    const input = document.getElementById('wkw-present-now-input');
    if (!input) return;
    const mem = getWkwChatData();
    input.value = Array.isArray(mem.manualPresentNow) ? mem.manualPresentNow.join(', ') : '';
}

function syncWkwSettingsToUI() {
    const s = getWkwSettings();
    const root = document.getElementById('wkw-settings');
    if (!root) return;
    for (const el of root.querySelectorAll('[data-wkw-setting]')) {
        const path = el.dataset.wkwSetting;
        const val = getByPath(s, path);
        if (el.type === 'checkbox') {
            el.checked = Boolean(val);
        } else {
            el.value = val ?? '';
        }
    }
    syncWkwManualPresenceToUI();
}

function ensureExportButtonsUI() {
    const fullBtn = document.getElementById('nm-btn-export-json');
    if (!fullBtn) return;
    if (!fullBtn.dataset.nmLabeled) {
        fullBtn.dataset.nmLabeled = '1';
        fullBtn.title = 'Full Backup: export settings (including API keys) and chat memory.';
        if (!/full/i.test(fullBtn.textContent || '')) {
            fullBtn.innerHTML = '<i class="fa-solid fa-download"></i> Export Full Backup';
        }
    }
    if (!document.getElementById('nm-btn-export-memory-only')) {
        const memBtn = document.createElement('button');
        memBtn.type = 'button';
        memBtn.id = 'nm-btn-export-memory-only';
        memBtn.className = fullBtn.className || 'menu_button';
        memBtn.title = 'Memory Only: export chat memory without settings or API keys.';
        memBtn.innerHTML = '<i class="fa-solid fa-file-export"></i> Export Memory Only';
        fullBtn.insertAdjacentElement('afterend', memBtn);
    }
}

function registerSettingsUI() {
    bindDocumentDelegatedEvents();
    bindSettingsUIEvents();
    ensureExportButtonsUI();
    syncSettingsToUI();
    syncWkwSettingsToUI();
    populateProfileDropdowns();
    updateTokenBarUI();
    updateStatusPill();
}

function normalizeSlashArg(value) {
    if (Array.isArray(value)) return value.join(' ').trim();
    return String(value ?? '').trim();
}

async function handleNmSlashCommand(rawArgs = '') {
    const parts = normalizeSlashArg(rawArgs).split(/\s+/).filter(Boolean);
    const sub = (parts[0] || 'help').toLowerCase();
    const arg = parts.slice(1).join(' ');
    try {
        switch (sub) {
            case 'scan':
            case 'extract': {
                const res = await scanAndExtract({ manual: true });
                const msg = res?.awaitingReview ? 'Diff Review opened.' : `Scan complete (${res?.processed || 0} applied).`;
                notifyToast('info', msg);
                return msg;
            }
            case 'merge': {
                const ok = await mergeChapters({ manual: true });
                const msg = ok ? 'Chapter merged.' : 'Chapter merge skipped.';
                notifyToast('info', msg);
                return msg;
            }
            case 'clip': {
                const msg = await clipMemory(arg);
                showSuccessBanner(msg, { toast: true });
                return msg;
            }
            case 'sync':
            case 'lorebook': {
                const res = await syncLorebook();
                const msg = `Synced ${res.synced} entries to "${res.bookName}".`;
                notifyToast('success', msg);
                return msg;
            }
            case 'pause':
                runtime.paused = true;
                updateStatusPill();
                showSuccessBanner('Queue paused.', { toast: true });
                return 'Queue paused.';
            case 'resume':
                runtime.paused = false;
                updateStatusPill();
                showSuccessBanner('Queue resumed.', { toast: true });
                return 'Queue resumed.';
            case 'stop':
                runtime.stopRequested = true;
                runtime.paused = false;
                runtime.rescanQueued = false;
                abortActiveRequest();
                updateStatusPill();
                showSuccessBanner('Queue stopped.', { toast: true });
                return 'Queue stopped.';
            case 'reset':
                await resetChatMemory();
                notifyToast('info', 'Chat memory reset.');
                return 'Chat memory reset.';
            case 'unhide': {
                const c = await unhideAllMessages();
                notifyToast('info', `Unhid ${c} message(s).`);
                return `Unhid ${c} message(s).`;
            }
            case 'preview':
                openPromptPreviewModal();
                return 'Opened Prompt Preview.';
            case 'inspector':
                openInspectorModal();
                return 'Opened Inspector.';
            case 'radar':
                showTriggerRadar();
                return 'Opened Trigger Radar.';
            case 'audit':
                await runAiContradictionAudit();
                openInspectorModal('conflicts');
                return 'Audit complete.';
            case 'dedup':
                openDedupModal();
                return 'Opened Dedup tab.';
            case 'export': {
                const mode = (arg.split(/\s+/)[0] || '').toLowerCase();
                const memOnly = ['mem', 'memory', 'memory-only', 'only', 'safe'].includes(mode);
                exportMemoryJson({ includeSettings: !memOnly });
                return memOnly ? 'Exported Memory-Only JSON.' : 'Exported Full Backup JSON.';
            }
            case 'import':
                document.getElementById('nm-import-file')?.click();
                return 'Opened file picker.';
            case 'help':
            default: {
                const helpMsg = 'Commands: /nm scan | merge | clip | sync | pause | resume | stop | reset | unhide | preview | inspector | radar | audit | dedup | export [memory|full] | import (or /nm-clip <text>)';
                showSuccessBanner(helpMsg, { toast: true });
                return helpMsg;
            }
        }
    } catch (err) {
        const msg = err?.message || String(err);
        showErrorBanner(msg, { toast: true });
        return `Error: ${msg}`;
    }
}

function registerCommands() {
    if (__nmCommandsRegistered) return;
    __nmCommandsRegistered = true;
    const ctx = getActiveContext();
    if (ctx.SlashCommandParser && ctx.SlashCommand) {
        const nmArgs = ctx.SlashCommandArgument && ctx.ARGUMENT_TYPE ? [
            ctx.SlashCommandArgument.fromProps({
                description: 'Subcommand and arguments (scan, merge, clip, sync, pause, resume, stop, reset, unhide, preview, inspector, radar, audit, dedup, export, import)',
                typeList: [ctx.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
        ] : [];
        ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
            name: 'nm',
            callback: async (_named, value) => await handleNmSlashCommand(value),
            returns: 'Nexus Memory command result',
            splitUnnamedArgument: false,
            unnamedArgumentList: nmArgs,
            helpString: 'Nexus Memory commands. Run /nm help for options.',
        }));

        const clipArgs = ctx.SlashCommandArgument && ctx.ARGUMENT_TYPE ? [
            ctx.SlashCommandArgument.fromProps({
                description: 'Text to extract into Nexus Memory',
                typeList: [ctx.ARGUMENT_TYPE.STRING],
                isRequired: true,
            }),
        ] : [];
        ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
            name: 'nm-clip',
            callback: async (_named, value) => {
                try {
                    const msg = await clipMemory(normalizeSlashArg(value));
                    showSuccessBanner(msg, { toast: true });
                    return msg;
                } catch (err) {
                    const errMsg = err?.message || String(err);
                    showErrorBanner(errMsg, { toast: true });
                    return `Error: ${errMsg}`;
                }
            },
            returns: 'Clip extraction result',
            splitUnnamedArgument: false,
            unnamedArgumentList: clipArgs,
            helpString: 'Quick-extract canonical memory facts from a pasted or piped clip.',
        }));
    } else if (typeof ctx.registerSlashCommand === 'function') {
        ctx.registerSlashCommand('nm', async (_args, value) => await handleNmSlashCommand(value), [], 'Nexus Memory commands (/nm help)', true, true);
        ctx.registerSlashCommand('nm-clip', async (_args, value) => {
            try {
                const msg = await clipMemory(normalizeSlashArg(value));
                showSuccessBanner(msg, { toast: true });
                return msg;
            } catch (err) {
                const errMsg = err?.message || String(err);
                showErrorBanner(errMsg, { toast: true });
                return `Error: ${errMsg}`;
            }
        }, [], 'Quick-extract canonical memory facts (/nm-clip <text>)', true, true);
    }
}

function registerEvents() {
    if (__nmEventsRegistered) return;
    const evSource = getEventSource();
    const evTypes = getEventTypes();
    if (!evSource || !evTypes) return;

    __nmActive = true;
    __nmEventsRegistered = true;

    const triggerAutoScan = async () => {
        if (!__nmActive) return;
        if (runtime.pendingDiff) {
            runtime.rescanQueued = true;
            return;
        }
        if (runtime.busy) {
            runtime.rescanQueued = true;
            return;
        }
        await scanAndExtract({ manual: false });
    };

    const onMessageReceived = async () => {
        if (!__nmActive) return;
        const s = getSettings();
        if (!s.enabled || !s.autoExtract || !s.autoRunOnAi) return;
        try { await triggerAutoScan(); } catch (err) { showErrorBanner(err?.message || err); }
    };
    const onMessageSent = async () => {
        if (!__nmActive) return;
        const s = getSettings();
        if (!s.enabled || !s.autoExtract || !s.autoRunOnUser) return;
        try { await triggerAutoScan(); } catch (err) { showErrorBanner(err?.message || err); }
    };
    const onMessageDeleted = async () => {
        if (!__nmActive) return;
        try { await handleMessageDeleted(); } catch (err) { showErrorBanner(err?.message || err); }
    };
    const onMessageSwiped = async (idx) => {
        if (!__nmActive) return;
        try { await handleMessageSwiped(idx); } catch (err) { showErrorBanner(err?.message || err); }
    };
    const onChatChanged = async () => {
        if (!__nmActive) return;
        abortActiveRequest();
        runtime.chatEpoch++;
        runtime.busy = false;
        runtime.paused = false;
        runtime.stopRequested = false;
        runtime.rescanQueued = false;
        runtime.queueCount = 0;
        runtime.statusText = 'Idle';
        runtime.editingItem = null;
        runtime.dupCandidates = [];
        runtime.aiConflicts = [];
        runtime.pendingDiff = null;
        const diffModal = document.getElementById('nm-diff-modal');
        if (diffModal) diffModal.style.display = 'none';
        clearErrorBanner();
        runtime.lastStaticTokens = 0;
        runtime.lastDynamicTokens = 0;
        runtime.lastTierStats = {};
        try {
            const s = getSettings();
            const pt = getPromptTypes();
            applyExtensionPrompt('nexus_memory_static', '', Number(s.staticPlacement ?? 0), Math.max(0, Number(s.staticDepth ?? 12)), false, Number(s.injectionRole ?? 0));
            applyExtensionPrompt('nexus_memory_dynamic', '', pt.IN_CHAT ?? 1, Math.min(4, Math.max(1, Number(s.dynamicDepth ?? 2))), false, Number(s.injectionRole ?? 0));
        } catch { /* ignore */ }
        scopedStorageReady = hydrateScopedStoryFromIndexedDB();
        try {
            await scopedStorageReady;
        } catch (err) {
            showErrorBanner('Scoped memory load failed: ' + (err?.message || err), { toast: true });
        }
        try { await refreshWkwLorebookPeople(); }
        catch (err) { debugLog('WKW active Lorebook refresh failed:', err?.message || err); }
        buildInjectionPrompts({ forceRefreshStatic: true });
        injectWkwPrompt();
        refreshWkwEntryList();
        updateStatusPill();
        updateTokenBarUI();
        renderInlineAvatarManagerUI();
        renderIcaZipTrayUI();
        if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
            renderInspectorTabs();
            renderInspectorBody();
        }
    };

    evSource.on(evTypes.MESSAGE_RECEIVED, onMessageReceived);
    evSource.on(evTypes.MESSAGE_SENT, onMessageSent);
    evSource.on(evTypes.MESSAGE_DELETED, onMessageDeleted);
    evSource.on(evTypes.MESSAGE_SWIPED, onMessageSwiped);
    evSource.on(evTypes.CHAT_CHANGED, onChatChanged);
    nmEventHandlers.push(
        [evTypes.MESSAGE_RECEIVED, onMessageReceived],
        [evTypes.MESSAGE_SENT, onMessageSent],
        [evTypes.MESSAGE_DELETED, onMessageDeleted],
        [evTypes.MESSAGE_SWIPED, onMessageSwiped],
        [evTypes.CHAT_CHANGED, onChatChanged],
    );

    for (const evName of ['SETTINGS_UPDATED', 'EXTENSION_SETTINGS_LOADED', 'APP_READY', 'CONNECTION_PROFILE_LOADED']) {
        if (evTypes[evName]) {
            const handler = () => {
                if (!__nmActive) return;
                populateProfileDropdowns();
                refreshMountedSettingsUI();
            };
            evSource.on(evTypes[evName], handler);
            nmEventHandlers.push([evTypes[evName], handler]);
        }
    }
}

function unregisterEvents() {
    if (!__nmEventsRegistered) return;
    const evSource = getEventSource();
    if (evSource) {
        for (const [evName, fn] of nmEventHandlers) {
            try {
                if (typeof evSource.removeListener === 'function') evSource.removeListener(evName, fn);
                else if (typeof evSource.off === 'function') evSource.off(evName, fn);
            } catch { /* ignore */ }
        }
    }
    nmEventHandlers.length = 0;
    __nmEventsRegistered = false;
    __nmActive = false;
}

function registerWkwEvents() {
    if (__wkwEventsRegistered) return;
    const evSource = getEventSource();
    const evTypes = getEventTypes();
    if (!evSource || !evTypes) return;

    const triggerAutoScan = async () => {
        const s = getWkwSettings();
        if (!s.autoExtractOnAi && !s.autoExtractOnUser) return;
        if (wkwRuntime.busy) {
            wkwRuntime.pendingScan = true;
            return;
        }
        // Debounce: cancel any existing timer so only one 15s countdown exists at a time.
        if (wkwRuntime.scanTimer) {
            clearTimeout(wkwRuntime.scanTimer);
            wkwRuntime.scanTimer = null;
        }
        const epoch = wkwRuntime.chatEpoch;
        wkwRuntime.scanTimer = setTimeout(async () => {
            wkwRuntime.scanTimer = null;
            // Abort if the chat changed while waiting for the debounce window.
            if (epoch !== wkwRuntime.chatEpoch) return;
            if (wkwRuntime.busy) {
                wkwRuntime.pendingScan = true;
                return;
            }
            await runWkwExtraction({ manual: false }).catch(err => setWkwStatus(`Auto scan error: ${err?.message || err}`, true));
        }, WKW_AUTO_DEBOUNCE_MS);
    };

    wkwHandlers = [];

    if (evTypes.MESSAGE_RECEIVED) {
        wkwHandlers.push([evTypes.MESSAGE_RECEIVED, async () => {
            const s = getWkwSettings();
            if (!s.autoExtractOnAi) return;
            try { await triggerAutoScan(); } catch (err) { setWkwStatus(`AI scan error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.MESSAGE_SENT) {
        wkwHandlers.push([evTypes.MESSAGE_SENT, async () => {
            const s = getWkwSettings();
            if (!s.autoExtractOnUser) return;
            try { await triggerAutoScan(); } catch (err) { setWkwStatus(`User scan error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.MESSAGE_DELETED) {
        wkwHandlers.push([evTypes.MESSAGE_DELETED, async () => {
            invalidateWkwScanForChatMutation();
            try { await reconcileWkwOnMessageChange('message-deleted'); } catch (err) { recordWkwDebugEditFailure('message-deleted', err); try { clearWkwInjectedPrompt(); } catch { /* fail closed */ } setWkwStatus(`Delete reconciliation error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.MESSAGE_SWIPED) {
        wkwHandlers.push([evTypes.MESSAGE_SWIPED, async () => {
            invalidateWkwScanForChatMutation();
            try { await reconcileWkwOnSwipe(); } catch (err) { recordWkwDebugEditFailure('message-swiped', err); try { clearWkwInjectedPrompt(); } catch { /* fail closed */ } setWkwStatus(`Swipe reconciliation error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.MESSAGE_SWIPE_DELETED) {
        wkwHandlers.push([evTypes.MESSAGE_SWIPE_DELETED, async () => {
            invalidateWkwScanForChatMutation();
            try { await reconcileWkwOnMessageChange('message-swipe-deleted'); } catch (err) { recordWkwDebugEditFailure('message-swipe-deleted', err); try { clearWkwInjectedPrompt(); } catch { /* fail closed */ } setWkwStatus(`Swipe-delete reconciliation error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.MESSAGE_UPDATED) {
        wkwHandlers.push([evTypes.MESSAGE_UPDATED, async () => {
            invalidateWkwScanForChatMutation();
            try { await reconcileWkwOnMessageChange('message-updated'); } catch (err) { recordWkwDebugEditFailure('message-updated', err); try { clearWkwInjectedPrompt(); } catch { /* fail closed */ } setWkwStatus(`Update reconciliation error: ${err?.message || err}`, true); }
        }]);
    }
    if (evTypes.CHAT_CHANGED) {
        wkwHandlers.push([evTypes.CHAT_CHANGED, () => {
            abortWkwRequest();
            wkwRuntime.chatEpoch++;
            wkwRuntime.scanRunId++;
            wkwRuntime.busy = false;
            wkwRuntime.pendingScan = false;
            if (wkwRuntime.scanTimer) { clearTimeout(wkwRuntime.scanTimer); wkwRuntime.scanTimer = null; }
            wkwRuntime.activeAbortController = null;
            wkwRuntime.debugChatVersion = (wkwRuntime.debugChatVersion || 0) + 1;
            resetWkwDebugState();
            clearWkwInjectedPrompt();
            setWkwStatus('Idle');
            // The primary CHAT_CHANGED handler hydrates this chat's IndexedDB row,
            // then rebuilds WKW injection and the entry list after the async read.

        }]);
    }

    for (const [evName, fn] of wkwHandlers) {
        try { evSource.on(evName, fn); } catch { /* ignore */ }
    }
    __wkwEventsRegistered = true;
}

function unregisterWkwEvents() {
    if (!__wkwEventsRegistered || !wkwHandlers) return;
    const evSource = getEventSource();
    if (evSource) {
        for (const [evName, fn] of wkwHandlers) {
            try {
                if (typeof evSource.removeListener === 'function') evSource.removeListener(evName, fn);
                else if (typeof evSource.off === 'function') evSource.off(evName, fn);
            } catch { /* ignore */ }
        }
    }
    wkwHandlers = null;
    __wkwEventsRegistered = false;
}


// ============================================================================
// Inline Character Name Avatars (Self-Contained Independent Module)
// ============================================================================

const ICA_MODULE_NAME = 'nexusMemoryInlineAvatars';
const ICA_LS_BACKUP_KEY = 'nm_inline_avatars_backup';
const ICA_WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const ICA_SUPPORTED_IMAGE_EXTS = new Set(['webp', 'png', 'jpg', 'jpeg']);
const ICA_VARIANT_TAGS = ['intimacy', 'intimate', 'alt', 'nsfw', 'affection', 'romance', 'romantic', 'blush', 'lewd', 'spicy'];
const ICA_MAX_INLINE_DATA_URL_LEN = 65536;
const ICA_MIN_AVATAR_SIZE = 18;
const ICA_MAX_AVATAR_SIZE = 36;
const ICA_DEFAULT_AVATAR_SIZE = 36;

const ICA_DEFAULT_SETTINGS = {
    enabled: true,
    displayFrequency: 'every',
    messageScope: 'both',
    variantMode: 'default',
    avatarSize: 22,
    badgeShape: 'circle',
    autoScanPngCard: false,
    intimacyKeywords: 'kiss, embrace, blush, intimate, intimacy, caress, whisper, heartbeat, love, affection, tender, cuddle, hold hands, romantic, seduce, moan, breathlessly',
    characters: {},
    uploadedAssets: {},
};

const icaRuntime = {
    eventsRegistered: false,
    handlers: null,
    observers: [],
    pendingTimers: new Set(),
    pendingRafs: new Set(),
    objectUrls: new Set(),
    pendingZipAssets: [],
    pendingUploadTarget: null,
    statusMsg: '',
    statusIsError: false,
    lastAutoScannedKey: '',
    matcherCache: null,
    matcherCacheSig: '',
    sceneCtxCache: null,
    sceneCtxKey: '',
};

function readIcaLocalBackup() {
    try { const raw = localStorage.getItem(ICA_LS_BACKUP_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeIcaLocalBackup(data) {
    try { localStorage.setItem(ICA_LS_BACKUP_KEY, JSON.stringify(data)); } catch (err) { debugLog('ICA localStorage backup write failed:', err?.message); }
}

function clampIcaAvatarSize(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return ICA_DEFAULT_AVATAR_SIZE;
    return Math.min(ICA_MAX_AVATAR_SIZE, Math.max(ICA_MIN_AVATAR_SIZE, Math.round(n)));
}

function applyIcaAvatarSizeToDom(size) {
    const px = clampIcaAvatarSize(size);
    if (typeof document === 'undefined') return px;
    try {
        document.documentElement?.style?.setProperty('--nm-ica-avatar-size', `${px}px`);
        const root = document.getElementById('chat') || document;
        const avatars = root?.querySelectorAll?.('.nm-ica-avatar');
        if (avatars) {
            avatars.forEach(img => {
                img.style.width = `${px}px`;
                img.style.height = `${px}px`;
            });
        }
    } catch { /* ignore DOM sizing failures */ }
    return px;
}

function pruneIcaSecondaryCharacterDuplicates(characters) {
    return pruneIcaSecondaryCharacterEntries(characters) > 0;
}

function hydrateInlineAvatarSettings() {
    const extSettings = getActiveExtensionSettings();
    const existing = extSettings[ICA_MODULE_NAME];
    const backup = readIcaLocalBackup();
    const merged = deepMerge(deepMerge(ICA_DEFAULT_SETTINGS, isPlainObj(backup) ? backup : {}), isPlainObj(existing) ? existing : {});
    if (!isPlainObj(merged.characters)) merged.characters = {};
    if (!isPlainObj(merged.uploadedAssets)) merged.uploadedAssets = {};
    if (merged.avatarSizeUserSet !== true && Number(merged.avatarSize) === 22) {
        merged.avatarSize = ICA_DEFAULT_AVATAR_SIZE;
    }
    if (typeof merged.avatarSizeUserSet !== 'boolean') merged.avatarSizeUserSet = false;
    merged.avatarSize = clampIcaAvatarSize(merged.avatarSize);
    pruneIcaSecondaryCharacterDuplicates(merged.characters);
    extSettings[ICA_MODULE_NAME] = merged;
    writeIcaLocalBackup(merged);
    return merged;
}
function getInlineAvatarSettings() {
    const extSettings = getActiveExtensionSettings();
    const settings = isPlainObj(extSettings[ICA_MODULE_NAME]) ? extSettings[ICA_MODULE_NAME] : hydrateInlineAvatarSettings();
    if (pruneIcaSecondaryCharacterDuplicates(settings.characters)) {
        extSettings[ICA_MODULE_NAME] = settings;
        writeIcaLocalBackup(settings);
        saveActiveSettings();
    }
    return settings;
}
function persistInlineAvatarSettings(showMsg = false) {
    const s = getInlineAvatarSettings();
    getActiveExtensionSettings()[ICA_MODULE_NAME] = s;
    writeIcaLocalBackup(s);
    saveActiveSettings();
    if (showMsg) setIcaStatus('Inline avatar settings saved.', false);
}
function setIcaStatus(msg, isError = false) {
    icaRuntime.statusMsg = String(msg || '');
    icaRuntime.statusIsError = Boolean(isError);
    if (typeof document === 'undefined') return;
    const box = document.getElementById('nm-ica-status');
    const txt = document.getElementById('nm-ica-status-text');
    if (box && txt) {
        txt.textContent = icaRuntime.statusMsg;
        box.classList.remove('nm-banner-success', 'nm-banner-error');
        box.classList.add(isError ? 'nm-banner-error' : 'nm-banner-success');
        box.style.display = icaRuntime.statusMsg ? 'flex' : 'none';
    }
}
function clearIcaStatus() {
    icaRuntime.statusMsg = '';
    icaRuntime.statusIsError = false;
    if (typeof document === 'undefined') return;
    const box = document.getElementById('nm-ica-status');
    if (box) box.style.display = 'none';
}

function normalizeCharacterMatchKey(name) {
    return String(name || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
}
function generateDefaultTriggersForCharacter(name) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim();
    if (!clean) return { full: '', first: '', last: '' };
    const tokens = clean.split(/\s+/).filter(Boolean);
    const full = clean;
    const first = (tokens.length >= 2 && tokens[0].length >= 2) ? tokens[0] : '';
    const lastCand = tokens.length >= 2 ? tokens[tokens.length - 1] : '';
    const last = (lastCand.length >= 2 && lastCand.toLowerCase() !== first.toLowerCase() && lastCand.toLowerCase() !== full.toLowerCase()) ? lastCand : '';
    return { full, first, last };
}
function parseCommaList(raw) {
    return String(raw || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
}

function getEffectiveTriggersForChar(charEntry) {
    if (!charEntry || charEntry.matchMode === 'disabled') return [];
    const mode = charEntry.matchMode || 'default';
    const { full, first, last } = generateDefaultTriggersForCharacter(charEntry.name || '');
    const customAliases = parseCommaList(charEntry.aliases || '');
    const map = new Map();
    const addTrig = (text, source, priority) => {
        const clean = String(text || '').trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        const prev = map.get(key);
        if (!prev || priority > prev.priority) map.set(key, { text: clean, lowerText: key, source, priority });
    };
    if (mode === 'custom_only') {
        for (const a of customAliases) addTrig(a, 'custom', 4);
    } else {
        if (mode === 'include_last' && last) addTrig(last, 'last', 1);
        if (first) addTrig(first, 'first', 2);
        if (full) addTrig(full, 'full', 3);
        for (const a of customAliases) addTrig(a, 'custom', 4);
    }
    return [...map.values()];
}

function isWordCharAt(str, idx) {
    return Boolean(str && idx >= 0 && idx < str.length && ICA_WORD_CHAR_RE.test(str[idx]));
}

function buildCompiledAvatarMatchers(icaSettings, contextInfo = {}) {
    const charsObj = isPlainObj(icaSettings?.characters) ? icaSettings.characters : {};
    const toLowerSet = s => (s instanceof Set ? new Set([...s].map(x => String(x || '').toLowerCase())) : new Set());
    const activeSet = toLowerSet(contextInfo.activeCharNames);
    const sceneSet = toLowerSet(contextInfo.sceneCharNames);
    const displayFrequency = icaSettings?.displayFrequency || 'every';
    const byLowerTrigger = new Map();

    for (const [charId, entry] of Object.entries(charsObj)) {
        if (!entry || entry.matchMode === 'disabled' || (!entry.defaultAvatar?.url && !entry.altAvatar?.url)) continue;
        const normName = String(entry.name || '').trim().toLowerCase();
        const aliasesLower = parseCommaList(entry.aliases || '').map(a => a.toLowerCase());
        const isInActiveChat = activeSet.has(normName) || aliasesLower.some(a => activeSet.has(a));
        const isInScene = isInActiveChat || sceneSet.has(normName) || aliasesLower.some(a => sceneSet.has(a));
        if (displayFrequency === 'active_scene' && (sceneSet.size > 0 || activeSet.size > 0) && !isInScene) continue;
        for (const trig of getEffectiveTriggersForChar(entry)) {
            const list = byLowerTrigger.get(trig.lowerText) || [];
            list.push({ charId, charEntry: entry, ...trig, isInActiveChat });
            byLowerTrigger.set(trig.lowerText, list);
        }
    }

    const compiled = [];
    for (const candidates of byLowerTrigger.values()) {
        if (candidates.length === 1) { compiled.push(candidates[0]); continue; }
        const maxPrio = Math.max(...candidates.map(c => c.priority));
        let top = candidates.filter(c => c.priority === maxPrio);
        if (top.length > 1) {
            const activeTop = top.filter(c => c.isInActiveChat);
            if (activeTop.length >= 1) top = activeTop;
        }
        if (top.length === 1 || top[0].source === 'custom' || top[0].source === 'full') compiled.push(top[0]);
    }
    compiled.sort((a, b) => (b.text.length - a.text.length) || (b.priority - a.priority) || a.lowerText.localeCompare(b.lowerText));
    return compiled;
}

function findAvatarMatchesInText(text, compiledMatchers) {
    const raw = String(text || '');
    if (!raw || !Array.isArray(compiledMatchers) || !compiledMatchers.length) return [];
    const lower = raw.toLowerCase();
    const candidates = [];
    for (const matcher of compiledMatchers) {
        const needle = matcher.lowerText;
        if (!needle) continue;
        const nLen = needle.length;
        const startsWord = isWordCharAt(needle, 0);
        const endsWord = isWordCharAt(needle, nLen - 1);
        let from = 0;
        while (from <= lower.length - nLen) {
            const idx = lower.indexOf(needle, from);
            if (idx < 0) break;
            const end = idx + nLen;
            if ((!startsWord || !isWordCharAt(raw, idx - 1)) && (!endsWord || !isWordCharAt(raw, end))) {
                candidates.push({ start: idx, end, length: nLen, priority: matcher.priority || 0, matcher });
            }
            from = idx + 1;
        }
    }
    if (!candidates.length) return [];
    candidates.sort((a, b) => (b.length - a.length) || (b.priority - a.priority) || (a.start - b.start));
    const accepted = [];
    for (const cand of candidates) {
        if (!accepted.some(acc => !(cand.end <= acc.start || cand.start >= acc.end))) accepted.push(cand);
    }
    return accepted.sort((a, b) => a.start - b.start);
}

function getCharacterMoodStateText(charName) {
    try {
        const states = getActiveChatMetadata()?.[MODULE_NAME]?.tiers?.states;
        if (!Array.isArray(states) || !charName) return '';
        const target = String(charName).trim().toLowerCase();
        return states
            .filter(st => { const c = String(st?.character || '').trim().toLowerCase(); return c && (c === target || target.startsWith(c + ' ') || c.startsWith(target + ' ')); })
            .map(st => [st.mood, st.status, st.relationships, st.content].filter(Boolean).join(' '))
            .join(' ');
    } catch { return ''; }
}

function resolveAvatarForMatch(charEntry, matchContext = {}, icaSettings = {}) {
    const defaultUrl = charEntry?.defaultAvatar?.url || '';
    const altUrl = charEntry?.altAvatar?.url || '';
    const mode = charEntry?.action === 'switch_variant' ? 'auto' : (icaSettings?.variantMode || 'default');
    if (mode === 'alt') return altUrl || defaultUrl;
    if (mode === 'auto') {
        if (!altUrl) return defaultUrl;
        const keywords = [...parseCommaList(icaSettings?.intimacyKeywords || ''), ...parseCommaList(charEntry?.variantKeywords || '')];
        if (!keywords.length) return defaultUrl;
        const haystack = [matchContext.messageTextLower || '', matchContext.surroundingTextLower || '', getCharacterMoodStateText(charEntry?.name || '').toLowerCase()].filter(Boolean).join('\n');
        return keywords.some(kw => textContainsTerm(haystack, kw)) ? altUrl : defaultUrl;
    }
    return defaultUrl || altUrl;
}

function uint8ToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(bin);
}
function base64ToUint8(b64) {
    const clean = String(b64 || '').replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}
function computeBytesHash(bytes) {
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); }
    return `${(h >>> 0).toString(16)}_${bytes.length}`;
}

function inflateRawBytes(src) {
    const out = [];
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const ensureBits = n => { while (bitCnt < n) { if (pos >= src.length) throw new Error('Unexpected EOF in deflate stream'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; } };
    const readBits = n => { ensureBits(n); const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; };
    const buildTree = lengths => {
        const maxBits = lengths.reduce((m, v) => Math.max(m, v), 0);
        if (!maxBits) return null;
        const blCount = new Int32Array(maxBits + 1);
        for (const l of lengths) if (l > 0) blCount[l]++;
        const nextCode = new Int32Array(maxBits + 1);
        for (let bits = 1, code = 0; bits <= maxBits; bits++) { code = (code + blCount[bits - 1]) << 1; nextCode[bits] = code; }
        const map = new Map();
        for (let sym = 0; sym < lengths.length; sym++) if (lengths[sym] > 0) map.set((lengths[sym] << 16) | nextCode[lengths[sym]]++, sym);
        return { map, maxBits };
    };
    const decodeSym = tree => {
        if (!tree) throw new Error('Empty Huffman tree');
        for (let len = 1, code = 0; len <= tree.maxBits; len++) {
            code = (code << 1) | readBits(1);
            const sym = tree.map.get((len << 16) | code);
            if (sym !== undefined) return sym;
        }
        throw new Error('Invalid Huffman symbol');
    };
    const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
    const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
    const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
    const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
    const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    const fixedLitLengths = Array.from({ length: 288 }, (_, i) => (i <= 143 ? 8 : i <= 255 ? 9 : i <= 279 ? 7 : 8));
    const fixedLitTree = buildTree(fixedLitLengths);
    const fixedDistTree = buildTree(new Array(32).fill(5));

    let bfinal = 0;
    do {
        bfinal = readBits(1);
        const btype = readBits(2);
        if (btype === 0) {
            bitBuf = 0; bitCnt = 0;
            if (pos + 4 > src.length) throw new Error('Truncated stored block');
            const len = src[pos] | (src[pos + 1] << 8), nlen = src[pos + 2] | (src[pos + 3] << 8);
            pos += 4;
            if ((len ^ 0xffff) !== nlen || pos + len > src.length) throw new Error('Corrupt stored block');
            for (let i = 0; i < len; i++) out.push(src[pos++]);
        } else if (btype === 1 || btype === 2) {
            let litTree = fixedLitTree, distTree = fixedDistTree;
            if (btype === 2) {
                const hlit = readBits(5) + 257, hdist = readBits(5) + 1, hclen = readBits(4) + 4;
                const clLens = new Array(19).fill(0);
                for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
                const clTree = buildTree(clLens);
                const allLens = [];
                while (allLens.length < hlit + hdist) {
                    const sym = decodeSym(clTree);
                    if (sym < 16) allLens.push(sym);
                    else {
                        const rep = sym === 16 ? 3 + readBits(2) : sym === 17 ? 3 + readBits(3) : 11 + readBits(7);
                        const val = sym === 16 ? (allLens[allLens.length - 1] ?? 0) : 0;
                        for (let i = 0; i < rep; i++) allLens.push(val);
                    }
                }
                litTree = buildTree(allLens.slice(0, hlit));
                distTree = buildTree(allLens.slice(hlit, hlit + hdist));
            }
            for (;;) {
                const sym = decodeSym(litTree);
                if (sym < 256) out.push(sym);
                else if (sym === 256) break;
                else {
                    const lIdx = sym - 257;
                    if (lIdx < 0 || lIdx >= LEN_BASE.length) throw new Error('Invalid length symbol');
                    const length = LEN_BASE[lIdx] + (LEN_EXTRA[lIdx] ? readBits(LEN_EXTRA[lIdx]) : 0);
                    const dSym = decodeSym(distTree);
                    if (dSym < 0 || dSym >= DIST_BASE.length) throw new Error('Invalid distance symbol');
                    const dist = DIST_BASE[dSym] + (DIST_EXTRA[dSym] ? readBits(DIST_EXTRA[dSym]) : 0);
                    if (dist <= 0 || dist > out.length) throw new Error('Invalid back-reference distance');
                    for (let i = 0; i < length; i++) out.push(out[out.length - dist]);
                }
            }
        } else {
            throw new Error('Reserved deflate block type');
        }
    } while (!bfinal);
    return new Uint8Array(out);
}

async function decompressRawDeflateBytes(compBytes) {
    if (typeof DecompressionStream === 'function') {
        try {
            const ds = new DecompressionStream('deflate-raw');
            const w = ds.writable.getWriter(); w.write(compBytes); w.close();
            return new Uint8Array(await new Response(ds.readable).arrayBuffer());
        } catch { /* fallback */ }
    }
    return inflateRawBytes(compBytes);
}

async function decompressZlibBytes(zlibBytes) {
    if (typeof DecompressionStream === 'function') {
        try {
            const ds = new DecompressionStream('deflate');
            const w = ds.writable.getWriter(); w.write(zlibBytes); w.close();
            return new Uint8Array(await new Response(ds.readable).arrayBuffer());
        } catch { /* fallback */ }
    }
    if (zlibBytes.length < 6) throw new Error('Truncated zlib stream');
    const headerLen = (zlibBytes[1] & 0x20) ? 6 : 2;
    return inflateRawBytes(zlibBytes.subarray(headerLen, zlibBytes.length - 4));
}

async function readZipArchiveEntries(arrayBuffer) {
    const JSZipCtor = globalThis.JSZip || (typeof window !== 'undefined' ? window.JSZip : null);
    if (JSZipCtor && typeof JSZipCtor.loadAsync === 'function') {
        const zip = await JSZipCtor.loadAsync(arrayBuffer);
        const entries = [];
        for (const [name, obj] of Object.entries(zip.files || {})) {
            if (obj && !obj.dir) entries.push({ name, data: await obj.async('uint8array') });
        }
        return entries;
    }
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    if (bytes.length < 22) throw new Error('File is too small to be a valid ZIP archive.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocdOffset = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
            if (i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocdOffset = i; break; }
        }
    }
    if (eocdOffset < 0) throw new Error('Invalid ZIP archive: End of Central Directory not found.');
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (totalEntries === 0xffff || cdOffset === 0xffffffff) throw new Error('Zip64 archives are not supported without JSZip.');

    const entries = [], utf8Dec = new TextDecoder('utf-8'), latinDec = new TextDecoder('latin1');
    let ptr = cdOffset;
    for (let idx = 0; idx < totalEntries; idx++) {
        if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) break;
        const flags = view.getUint16(ptr + 8, true), method = view.getUint16(ptr + 10, true);
        const compSize = view.getUint32(ptr + 20, true), nameLen = view.getUint16(ptr + 28, true);
        const extraLen = view.getUint16(ptr + 30, true), commentLen = view.getUint16(ptr + 32, true);
        const localOff = view.getUint32(ptr + 42, true);
        if (ptr + 46 + nameLen > bytes.length) break;
        const name = (flags & 0x0800 ? utf8Dec : latinDec).decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
        ptr += 46 + nameLen + extraLen + commentLen;
        if (name.endsWith('/') || localOff + 30 > bytes.length || view.getUint32(localOff, true) !== 0x04034b50) continue;
        const dataStart = localOff + 30 + view.getUint16(localOff + 26, true) + view.getUint16(localOff + 28, true);
        if (dataStart + compSize > bytes.length) continue;
        const compBytes = bytes.subarray(dataStart, dataStart + compSize);
        let data;
        if (method === 0) data = new Uint8Array(compBytes);
        else if (method === 8) data = await decompressRawDeflateBytes(compBytes);
        else { debugLog('Skipping unsupported ZIP compression method:', name, method); continue; }
        entries.push({ name, data });
    }
    return entries;
}

function parseZipAssetFilename(filePath) {
    const rawPath = String(filePath || '').trim();
    const base = rawPath.split(/[/\\]/).pop() || '';
    const invalid = { validImage: false, rawPath, filename: base, ext: '', variant: 'default', variantTag: '', isNumberedDuplicate: false, duplicateIndex: null, normalizedName: '', displayName: '' };
    if (!base || base.startsWith('.') || /(^|[/\\])__MACOSX([/\\]|$)/i.test(rawPath) || base.startsWith('._')) return invalid;
    const extMatch = base.match(/\.([a-z0-9]+)$/i);
    if (!extMatch) return invalid;
    const ext = extMatch[1].toLowerCase();
    if (!ICA_SUPPORTED_IMAGE_EXTS.has(ext)) return { ...invalid, ext };

    let stem = base.slice(0, -(ext.length + 1)).trim();
    if (!stem) return { ...invalid, ext };
    let isNumberedDuplicate = false, duplicateIndex = null;
    const dupMatch = stem.match(/^(.*?)(?:[_\-\s]+0*([2-9]\d*)|\s*\(0*([2-9]\d*)\))$/);
    if (dupMatch && dupMatch[1]?.trim()) {
        isNumberedDuplicate = true;
        duplicateIndex = Number(dupMatch[2] || dupMatch[3]);
        stem = dupMatch[1].trim();
    }

    let variant = 'default', variantTag = '';
    const tagAlt = ICA_VARIANT_TAGS.join('|');
    const pm = stem.match(new RegExp(`^(${tagAlt})[_\\-\\s]+(.+)$`, 'i'));
    const sm = !pm ? stem.match(new RegExp(`^(.+?)[_\\-\\s]+(${tagAlt})$`, 'i')) : null;
    if (pm) { variant = 'alt'; variantTag = pm[1].toLowerCase(); stem = pm[2].trim(); }
    else if (sm) { variant = 'alt'; variantTag = sm[2].toLowerCase(); stem = sm[1].trim(); }
    stem = stem.replace(/^(?:(?:character|portrait|avatar)[_-]+)+/i, '');

    const spaced = stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normalizedName = normalizeCharacterMatchKey(spaced);
    const displayName = spaced.split(/\s+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return { validImage: Boolean(normalizedName), rawPath, filename: base, ext, variant, variantTag, isNumberedDuplicate, duplicateIndex, normalizedName, displayName };
}

function isNonCharacterZipAssetPath(filePath) {
    const rawPath = String(filePath || '').replace(/\\/g, '/');
    const base = rawPath.split('/').pop() || '';
    if (/^neutral\./i.test(base)) return true;
    if (/^cover_/i.test(base)) return true;
    if (/(^|\/)lore\//i.test(rawPath)) return true;
    if (/^lore_/i.test(base)) return true;
    return false;
}

function isAutoCreatableCharacterPortrait(parsed) {
    if (!parsed || !parsed.validImage || parsed.isNumberedDuplicate) return false;
    const norm = parsed.normalizedName || '';
    if (norm.length < 2 || norm.length > 80) return false;
    if (!/\p{L}/u.test(norm)) return false;
    if (/^\d+$/.test(norm.replace(/\s+/g, ''))) return false;
    return true;
}

function mapZipAssetToCharacter(parsed, candidates = []) {
    if (!parsed || !parsed.validImage) return { matched: false, reason: 'invalid-image', characterName: null, charId: null, variant: 'default' };
    if (parsed.isNumberedDuplicate) return { matched: false, reason: 'numbered-duplicate', characterName: null, charId: null, variant: parsed.variant };
    const normTarget = parsed.normalizedName;
    const prepared = [];
    for (const c of candidates) {
        const name = typeof c === 'string' ? c : c?.name;
        const id = typeof c === 'string' ? c : (c?.id || c?.name);
        if (!name) continue;
        const normFull = normalizeCharacterMatchKey(name);
        const tokens = normFull.split(/\s+/).filter(Boolean);
        const firstToken = tokens.length >= 2 && tokens[0].length >= 3 ? tokens[0] : '';
        const aliases = typeof c === 'object' && c?.aliases ? parseCommaList(c.aliases).map(a => normalizeCharacterMatchKey(a)).filter(Boolean) : [];
        prepared.push({ id, name, normFull, firstToken, aliases });
    }
    const exact = prepared.filter(c => c.normFull === normTarget);
    if (exact.length === 1) return { matched: true, reason: 'exact-full', characterName: exact[0].name, charId: exact[0].id, variant: parsed.variant };
    if (exact.length > 1) return { matched: false, reason: 'ambiguous-full', characterName: null, charId: null, variant: parsed.variant };
    const aliasM = prepared.filter(c => c.aliases.includes(normTarget));
    if (aliasM.length === 1) return { matched: true, reason: 'alias', characterName: aliasM[0].name, charId: aliasM[0].id, variant: parsed.variant };
    if (aliasM.length > 1) return { matched: false, reason: 'ambiguous-alias', characterName: null, charId: null, variant: parsed.variant };
    if (!normTarget.includes(' ') && normTarget.length >= 3) {
        const firstM = prepared.filter(c => c.firstToken === normTarget);
        if (firstM.length === 1) return { matched: true, reason: 'unique-first', characterName: firstM[0].name, charId: firstM[0].id, variant: parsed.variant };
        if (firstM.length > 1) return { matched: false, reason: 'ambiguous-first', characterName: null, charId: null, variant: parsed.variant };
    }
    return { matched: false, reason: 'unmatched', characterName: null, charId: null, variant: parsed.variant };
}

async function parsePngMetadataChunks(arrayBuffer) {
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) throw new Error('Invalid PNG signature.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const latinDec = new TextDecoder('latin1'), utf8Dec = new TextDecoder('utf-8');
    const chunks = [];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
        const len = view.getUint32(offset, false);
        const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
        const dStart = offset + 8, dEnd = dStart + len;
        if (dEnd + 4 > bytes.length) break;
        const data = bytes.subarray(dStart, dEnd);
        if (type === 'tEXt') {
            const nul = data.indexOf(0);
            if (nul >= 0) chunks.push({ type, keyword: latinDec.decode(data.subarray(0, nul)), text: latinDec.decode(data.subarray(nul + 1)) });
        } else if (type === 'zTXt') {
            const nul = data.indexOf(0);
            if (nul >= 0 && nul + 2 <= data.length && data[nul + 1] === 0) {
                try { chunks.push({ type, keyword: latinDec.decode(data.subarray(0, nul)), text: latinDec.decode(await decompressZlibBytes(data.subarray(nul + 2))) }); } catch { /* skip corrupt */ }
            }
        } else if (type === 'iTXt') {
            const nul1 = data.indexOf(0);
            if (nul1 >= 0 && nul1 + 3 <= data.length) {
                const keyword = utf8Dec.decode(data.subarray(0, nul1)), compFlag = data[nul1 + 1], compMethod = data[nul1 + 2];
                const nul2 = data.indexOf(0, nul1 + 3), nul3 = nul2 >= 0 ? data.indexOf(0, nul2 + 1) : -1;
                if (nul3 >= 0) {
                    try {
                        const rawB = data.subarray(nul3 + 1);
                        const decB = (compFlag === 1 && compMethod === 0) ? await decompressZlibBytes(rawB) : rawB;
                        chunks.push({ type, keyword, text: utf8Dec.decode(decB) });
                    } catch { /* skip corrupt */ }
                }
            }
        }
        offset = dEnd + 4;
        if (type === 'IEND') break;
    }
    return chunks;
}

function decodeCardMetadataJson(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return null;
    try {
        const obj = trimmed.startsWith('{') ? JSON.parse(trimmed) : JSON.parse(new TextDecoder('utf-8').decode(base64ToUint8(trimmed)));
        return isPlainObj(obj) ? obj : null;
    } catch { return null; }
}

async function extractCardInfoFromPngBytes(arrayBuffer, fallbackName = '') {
    const chunks = await parsePngMetadataChunks(arrayBuffer);
    let charaCard = null, ccv3Card = null;
    const foundKeywords = [];
    for (const ch of chunks) {
        const kw = String(ch.keyword || '').trim().toLowerCase();
        if (kw === 'ccv3') { foundKeywords.push('ccv3'); const p = decodeCardMetadataJson(ch.text); if (p) ccv3Card = p; }
        else if (kw === 'chara') { foundKeywords.push('chara'); const p = decodeCardMetadataJson(ch.text); if (p) charaCard = p; }
    }
    const card = ccv3Card || charaCard;
    const cardData = (card && isPlainObj(card.data)) ? card.data : (card || {});
    const characterName = String(cardData.name || card?.name || fallbackName || '').trim();
    const embeddedImages = [], unsupportedRefs = [];
    for (const asset of (Array.isArray(cardData.assets) ? cardData.assets : [])) {
        if (!isPlainObj(asset) || typeof asset.uri !== 'string') continue;
        const uri = asset.uri.trim(), assetName = String(asset.name || asset.type || 'asset').trim(), assetType = String(asset.type || '').trim().toLowerCase();
        const suggestedSlot = ICA_VARIANT_TAGS.some(tag => assetName.toLowerCase().includes(tag) || assetType.includes(tag)) ? 'alt' : 'default';
        const dataM = uri.match(/^data:image\/(png|webp|jpeg|jpg);base64,(.+)$/i);
        if (dataM) {
            try {
                const ext = dataM[1].toLowerCase() === 'jpeg' ? 'jpg' : dataM[1].toLowerCase();
                embeddedImages.push({ source: 'ccv3-data-uri', name: assetName, type: assetType || 'asset', ext, bytes: base64ToUint8(dataM[2]), suggestedSlot });
            } catch { unsupportedRefs.push({ name: assetName, uri: 'invalid data URI' }); }
        } else if (/^(https?:\/\/|\/)/i.test(uri)) {
            embeddedImages.push({ source: 'url-ref', name: assetName, type: assetType || 'asset', ext: String(asset.ext || 'png').toLowerCase(), url: uri, suggestedSlot });
        } else if (/^(embeded|ccres):\/\//i.test(uri)) {
            unsupportedRefs.push({ name: assetName, uri });
        }
    }
    return { foundKeywords: [...new Set(foundKeywords)], hasValidCardJson: Boolean(card), characterName, embeddedImages, unsupportedRefs };
}

async function tryMakeCompactInlineFallback(bytes, ext) {
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    if (bytes.length <= 46000) {
        const direct = `data:${mime};base64,${uint8ToBase64(bytes)}`;
        if (direct.length <= ICA_MAX_INLINE_DATA_URL_LEN) return direct;
    }
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
            const scale = Math.min(1, 96 / Math.max(bitmap.width || 1, bitmap.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(16, Math.round((bitmap.width || 96) * scale));
            canvas.height = Math.max(16, Math.round((bitmap.height || 96) * scale));
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) {
                ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                if (typeof bitmap.close === 'function') bitmap.close();
                for (const u of [canvas.toDataURL('image/webp', 0.8), canvas.toDataURL('image/png')]) {
                    if (u.startsWith('data:image/') && u.length <= ICA_MAX_INLINE_DATA_URL_LEN) return u;
                }
            } else if (typeof bitmap.close === 'function') bitmap.close();
        } catch { /* fallback failed */ }
    }
    return null;
}

async function uploadPersistentImage(bytes, ext, filenameStem, charName = 'nexus_memory_avatars') {
    const cleanExt = ext === 'jpeg' ? 'jpg' : (ICA_SUPPORTED_IMAGE_EXTS.has(ext) ? ext : 'png');
    const hash = computeBytesHash(bytes);
    const ica = getInlineAvatarSettings();
    const existing = ica.uploadedAssets?.[hash];
    if (existing?.url && (existing.storageType === 'server' || existing.storageType === 'data-url-fallback')) {
        return { ok: true, url: existing.url, storageType: existing.storageType, deduplicated: true, hash, filename: existing.filename || `${filenameStem}.${cleanExt}` };
    }
    const safeFolder = sanitizeWorldInfoName(charName || 'nexus_memory_avatars') || 'nexus_memory_avatars';
    const safeStem = sanitizeWorldInfoName(filenameStem || `avatar_${Date.now()}`) || `avatar_${Date.now()}`;
    try {
        const res = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getStHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ image: uint8ToBase64(bytes), format: cleanExt, ch_name: safeFolder, filename: `${safeStem}_${hash.slice(0, 6)}` }),
        });
        if (!res.ok) throw new Error(`/api/images/upload HTTP ${res.status}`);
        const json = await res.json().catch(() => ({}));
        let path = typeof json?.path === 'string' ? json.path.trim() : '';
        if (!path) throw new Error('/api/images/upload returned no persistent path.');
        if (!path.startsWith('/') && !/^https?:\/\//i.test(path)) path = `/${path}`;
        ica.uploadedAssets[hash] = { hash, url: path, storageType: 'server', format: cleanExt, filename: `${safeStem}.${cleanExt}`, size: bytes.length, createdAt: Date.now() };
        persistInlineAvatarSettings(false);
        return { ok: true, url: path, storageType: 'server', deduplicated: false, hash, filename: `${safeStem}.${cleanExt}` };
    } catch (uploadErr) {
        const fallbackUrl = await tryMakeCompactInlineFallback(bytes, cleanExt);
        if (fallbackUrl) {
            ica.uploadedAssets[hash] = { hash, url: fallbackUrl, storageType: 'data-url-fallback', format: cleanExt, filename: `${safeStem}.${cleanExt}`, size: fallbackUrl.length, createdAt: Date.now() };
            persistInlineAvatarSettings(false);
            return { ok: true, url: fallbackUrl, storageType: 'data-url-fallback', warning: `${uploadErr?.message || uploadErr}; saved compact inline fallback.`, deduplicated: false, hash, filename: `${safeStem}.${cleanExt}` };
        }
        return { ok: false, error: `Upload failed (${uploadErr?.message || uploadErr}) and image is too large for reliable inline fallback.` };
    }
}

function findIcaCharByName(name) {
    const ica = getInlineAvatarSettings();
    const norm = normalizeCharacterMatchKey(name);
    if (!norm) return null;
    for (const [id, entry] of Object.entries(ica.characters || {})) {
        if (normalizeCharacterMatchKey(entry?.name) === norm) return [id, entry];
    }
    return null;
}

function upsertIcaCharacter(name, initial = {}) {
    const cleanName = String(name || '').replace(/\s+/g, ' ').trim();
    if (!cleanName) return null;
    const ica = getInlineAvatarSettings();
    const found = findIcaCharByName(cleanName);
    if (found) return { id: found[0], entry: found[1], created: false };
    const id = uid('ica_char');
    const entry = {
        id, name: cleanName, aliases: initial.aliases || '', matchMode: initial.matchMode || 'default',
        action: initial.action || 'badge', variantKeywords: initial.variantKeywords || '',
        defaultAvatar: initial.defaultAvatar || null, altAvatar: initial.altAvatar || null,
        manualDefault: Boolean(initial.manualDefault), manualAlt: Boolean(initial.manualAlt), updatedAt: Date.now(),
    };
    ica.characters[id] = entry;
    return { id, entry, created: true };
}

function getAllKnownCharacterCandidates() {
    const ica = getInlineAvatarSettings(), map = new Map(), ctx = getActiveContext();
    for (const [id, e] of Object.entries(ica.characters || {})) if (e?.name) map.set(normalizeCharacterMatchKey(e.name), { id, name: e.name, aliases: e.aliases || '' });
    const addName = raw => { const c = String(raw || '').trim(); const k = normalizeCharacterMatchKey(c); if (k && !map.has(k)) map.set(k, { id: null, name: c, aliases: '' }); };
    if (ctx.name2) addName(ctx.name2);
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            if (typeof m === 'string') {
                const c = Array.isArray(ctx.characters) ? ctx.characters.find(ch => ch.avatar === m || ch.name === m) : null;
                addName(c?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''));
            } else if (m?.name) addName(m.name);
        }
    }
    if (Array.isArray(ctx.characters)) for (const ch of ctx.characters) if (ch?.name) addName(ch.name);
    return [...map.values()];
}

function syncCharactersFromCurrentChat() {
    const ctx = getActiveContext(), names = [];
    let changed = false;
    if (ctx.name2 && !getActiveGroup(ctx)) names.push(ctx.name2);
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            if (typeof m === 'string') {
                const c = Array.isArray(ctx.characters) ? ctx.characters.find(ch => ch.avatar === m || ch.name === m) : null;
                names.push(c?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''));
            } else if (m?.name) names.push(m.name);
        }
    }
    for (const n of names) if (upsertIcaCharacter(n)?.created) changed = true;
    if (changed) persistInlineAvatarSettings(false);
    return names;
}

function registerTempObjectUrl(blob) {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
    const url = URL.createObjectURL(blob);
    icaRuntime.objectUrls.add(url);
    return url;
}
function revokeAllIcaObjectUrls() {
    for (const url of icaRuntime.objectUrls) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    icaRuntime.objectUrls.clear();
}
function revokeIcaObjectUrl(url) {
    if (!url || !icaRuntime.objectUrls.has(url)) return;
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    icaRuntime.objectUrls.delete(url);
}
function removePendingZipAsset(zipId) {
    const item = icaRuntime.pendingZipAssets.find(x => x.id === zipId);
    icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
    if (item) revokeIcaObjectUrl(item.previewUrl);
}
function clearPendingZipTray() {
    icaRuntime.pendingZipAssets = [];
    revokeAllIcaObjectUrls();
    renderIcaZipTrayUI();
}
function addPendingZipAsset(item) {
    let previewUrl = item.url || '';
    if (item.bytes && typeof Blob !== 'undefined') {
        previewUrl = registerTempObjectUrl(new Blob([item.bytes], { type: item.ext === 'jpg' ? 'image/jpeg' : `image/${item.ext || 'png'}` }));
    }
    icaRuntime.pendingZipAssets.push({ id: uid('ica_zip'), ...item, previewUrl });
}

async function assignImageToCharacterSlot(charId, slot, assetPayload, { manual = true, confirmOverwrite = true, sourceStoryKey = '' } = {}) {
    const ica = getInlineAvatarSettings(), charEntry = ica.characters?.[charId];
    if (!charEntry) throw new Error('Target character entry not found.');
    const targetKey = slot === 'alt' ? 'altAvatar' : 'defaultAvatar', manualKey = slot === 'alt' ? 'manualAlt' : 'manualDefault';
    if (charEntry[targetKey]?.url && confirmOverwrite) {
        const ok = typeof globalThis.confirm === 'function' ? globalThis.confirm(`Overwrite existing ${slot === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charEntry.name}"?`) : true;
        if (!ok) return { assigned: false, cancelled: true };
    }
    charEntry[targetKey] = { url: assetPayload.url, storageType: assetPayload.storageType || 'server', filename: assetPayload.filename || '', hash: assetPayload.hash || '', ...(sourceStoryKey ? { sourceStoryKey } : {}), updatedAt: Date.now() };
    if (manual) charEntry[manualKey] = true;
    charEntry.updatedAt = Date.now();
    persistInlineAvatarSettings(false);
    renderInlineAvatarManagerUI();
    if (ica.enabled) scheduleIcaReprocess({ force: true });
    return { assigned: true, cancelled: false };
}

async function processExtractedPngCard(arrayBuffer, { charHintName = '', cardAvatarUrl = '', auto = false, localFileName = '' } = {}) {
    const info = await extractCardInfoFromPngBytes(arrayBuffer, charHintName);
    const targetName = info.characterName || charHintName;
    if (!targetName) { setIcaStatus('PNG parsed, but could not determine character name.', true); return { ok: false }; }
    const { id: charId, entry: charEntry } = upsertIcaCharacter(targetName);
    let extractedCount = 0, skippedExisting = 0, portraitMapped = false;

    for (const img of info.embeddedImages) {
        const slot = img.suggestedSlot || 'default', slotKey = slot === 'alt' ? 'altAvatar' : 'defaultAvatar';
        const uploaded = img.bytes
            ? await uploadPersistentImage(img.bytes, img.ext, `${targetName}_${img.name}`, targetName)
            : (img.url ? { ok: true, url: img.url, storageType: 'external-ref', filename: img.name } : null);
        if (!uploaded?.ok) continue;
        if (charEntry[slotKey]?.url) {
            if (auto) { skippedExisting++; continue; }
            const res = await assignImageToCharacterSlot(charId, slot, uploaded, { manual: false, confirmOverwrite: true });
            if (res.assigned) extractedCount++; else skippedExisting++;
        } else {
            await assignImageToCharacterSlot(charId, slot, uploaded, { manual: false, confirmOverwrite: false });
            extractedCount++;
        }
    }

    if (cardAvatarUrl) {
        const payload = { url: cardAvatarUrl, storageType: 'character-card', filename: localFileName || targetName };
        if (!charEntry.defaultAvatar?.url) {
            await assignImageToCharacterSlot(charId, 'default', payload, { manual: false, confirmOverwrite: false });
            portraitMapped = true;
        } else if (!auto) {
            const res = await assignImageToCharacterSlot(charId, 'default', payload, { manual: false, confirmOverwrite: true });
            if (res.assigned) portraitMapped = true; else skippedExisting++;
        }
    } else if (!charEntry.defaultAvatar?.url && !auto) {
        const up = await uploadPersistentImage(new Uint8Array(arrayBuffer), 'png', `${targetName}_card`, targetName);
        if (up.ok) { await assignImageToCharacterSlot(charId, 'default', up, { manual: false, confirmOverwrite: false }); portraitMapped = true; }
    }

    persistInlineAvatarSettings(false);
    renderInlineAvatarManagerUI();
    renderIcaZipTrayUI();
    const metaDesc = info.foundKeywords.length ? `chunks: ${info.foundKeywords.join(', ')}` : 'no chara/ccv3 text chunks';
    const unsupNote = info.unsupportedRefs.length ? ` (${info.unsupportedRefs.length} unresolvable internal URI ref(s) skipped)` : '';
    const msg = `PNG scan for "${targetName}" (${metaDesc}): ${extractedCount} embedded asset(s) mapped${portraitMapped ? ', card portrait mapped' : ''}${skippedExisting ? `, ${skippedExisting} existing kept` : ''}${unsupNote}.`;
    if (!auto || extractedCount > 0 || portraitMapped) setIcaStatus(msg, false);
    return { ok: true, extractedCount, portraitMapped, skippedExisting, unsupportedCount: info.unsupportedRefs.length };
}

async function scanActivePngCard({ auto = false } = {}) {
    const ctx = getActiveContext(), activeGroup = getActiveGroup(ctx);
    let charObj = null;
    if (!activeGroup) {
        if (ctx.characterId !== undefined && Array.isArray(ctx.characters) && ctx.characters[ctx.characterId]) charObj = ctx.characters[ctx.characterId];
        else if (ctx.name2 && Array.isArray(ctx.characters)) charObj = ctx.characters.find(c => c?.name === ctx.name2);
    } else if (Array.isArray(activeGroup.members) && activeGroup.members.length && Array.isArray(ctx.characters)) {
        const firstM = activeGroup.members[0], mKey = typeof firstM === 'string' ? firstM : firstM?.avatar || firstM?.name;
        charObj = ctx.characters.find(c => c?.avatar === mKey || c?.name === mKey);
    }
    if (!charObj?.avatar) {
        if (!auto) setIcaStatus('Active character card file is not exposed by SillyTavern for this chat. Use "Inspect Local PNG Card" or "Import .zip Asset Pack".', true);
        return { ok: false, reason: 'no-active-avatar' };
    }
    if (!/\.png$/i.test(charObj.avatar)) {
        if (!auto) setIcaStatus(`Active character avatar "${charObj.avatar}" is not a PNG file, so PNG tEXt/iTXt chunks cannot be read. Use "Inspect Local PNG Card" or import a ZIP pack.`, true);
        return { ok: false, reason: 'not-png' };
    }
    const cardUrl = `/characters/${encodeURIComponent(charObj.avatar)}`;
    try {
        const res = await fetch(cardUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${cardUrl}`);
        const buf = await res.arrayBuffer(), b = new Uint8Array(buf);
        if (b.length < 8 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4E || b[3] !== 0x47) throw new Error('Server did not return raw PNG bytes.');
        return await processExtractedPngCard(buf, { charHintName: charObj.name || ctx.name2 || '', cardAvatarUrl: cardUrl, auto });
    } catch (err) {
        if (!auto) setIcaStatus(`Could not read original PNG bytes from SillyTavern (${err?.message || err}). Use "Inspect Local PNG Card" to select the PNG file directly from disk.`, true);
        return { ok: false, reason: err?.message || 'fetch-failed' };
    }
}

async function inspectLocalPngFile(file) {
    if (!file) return;
    try {
        setIcaStatus(`Inspecting PNG "${file.name}"...`, false);
        const buf = await file.arrayBuffer();
        await processExtractedPngCard(buf, { charHintName: file.name.replace(/\.png$/i, '').replace(/[_-]+/g, ' ').trim(), auto: false, localFileName: file.name });
    } catch (err) {
        setIcaStatus(`PNG inspection failed: ${err?.message || err}`, true);
    }
}

async function importZipAssetPack(file) {
    if (!file) return;
    try {
        setIcaStatus(`Reading ZIP "${file.name}"...`, false);
        clearPendingZipTray();
        const entries = await readZipArchiveEntries(await file.arrayBuffer());
        const candidates = getAllKnownCharacterCandidates();
        const parsedAll = entries.map(e => ({ ...parseZipAssetFilename(e.name), bytes: e.data }));
        const skippedNonCharacter = parsedAll.filter(p => isNonCharacterZipAssetPath(p.rawPath)).length;
        const parsedEntries = parsedAll.filter(p => p.validImage && !isNonCharacterZipAssetPath(p.rawPath));
        if (!parsedEntries.length) {
            const skipNote = skippedNonCharacter ? ` (${skippedNonCharacter} non-character file(s) skipped)` : '';
            setIcaStatus(`ZIP "${file.name}" contained no supported character images (.webp, .png, .jpg, .jpeg)${skipNote}.`, true);
            return;
        }
        parsedEntries.sort((a, b) => Number(a.isNumberedDuplicate) - Number(b.isNumberedDuplicate));
        let autoMapped = 0, autoCreated = 0, ignoredDuplicates = 0, conflicts = 0, unassigned = 0, uploadErrors = 0;

        for (const item of parsedEntries) {
            if (item.isNumberedDuplicate) {
                ignoredDuplicates++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: item.variant, suggestedName: item.displayName, reason: `Ignored numbered duplicate (_${item.duplicateIndex})` });
                continue;
            }
            let mapping = mapZipAssetToCharacter(item, candidates);
            if (!mapping.matched && mapping.reason === 'unmatched' && isAutoCreatableCharacterPortrait(item)) {
                const created = upsertIcaCharacter(item.displayName);
                if (created) {
                    if (created.created) {
                        autoCreated++;
                        candidates.push({ id: created.id, name: created.entry.name, aliases: created.entry.aliases || '' });
                    }
                    mapping = { matched: true, reason: 'auto-created', characterName: created.entry.name, charId: created.id, variant: item.variant };
                }
            }
            if (!mapping.matched) {
                unassigned++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: item.variant, suggestedName: item.displayName, reason: mapping.reason.startsWith('ambiguous') ? 'Ambiguous character match' : 'Unmapped filename' });
                continue;
            }
            const { id: charId, entry: charEntry } = upsertIcaCharacter(mapping.characterName);
            const slotKey = mapping.variant === 'alt' ? 'altAvatar' : 'defaultAvatar';
            if (charEntry[slotKey]?.url) {
                conflicts++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: mapping.variant, suggestedCharId: charId, suggestedName: mapping.characterName, reason: `Existing ${mapping.variant === 'alt' ? 'Alt' : 'Default'} avatar preserved` });
                continue;
            }
            const up = await uploadPersistentImage(item.bytes, item.ext, item.filename.replace(/\.[^.]+$/, ''), mapping.characterName);
            if (!up.ok) {
                uploadErrors++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: mapping.variant, suggestedCharId: charId, suggestedName: mapping.characterName, reason: up.error || 'Upload failed' });
                continue;
            }
            await assignImageToCharacterSlot(charId, mapping.variant, up, { manual: false, confirmOverwrite: false });
            autoMapped++;
        }

        persistInlineAvatarSettings(false);
        renderInlineAvatarManagerUI();
        renderIcaZipTrayUI();
        if (getInlineAvatarSettings().enabled) scheduleIcaReprocess({ force: true });
        setIcaStatus(`ZIP "${file.name}": ${autoMapped} auto-mapped${autoCreated ? ` (${autoCreated} new character(s) created)` : ''}, ${ignoredDuplicates} numbered duplicate(s) ignored (available below), ${unassigned} unassigned, ${conflicts} existing preserved${skippedNonCharacter ? `, ${skippedNonCharacter} non-character file(s) skipped` : ''}${uploadErrors ? `, ${uploadErrors} upload error(s)` : ''}.`, uploadErrors > 0 && autoMapped === 0);
    } catch (err) {
        setIcaStatus(`ZIP import failed: ${err?.message || err}`, true);
    }
}

function unwrapIcaDecorations(container) {
    if (!container) return;
    const wraps = container.querySelectorAll('.nm-ica-wrap, .wkw-ica-wrap');
    if (wraps.length) {
        wraps.forEach(wrap => {
            const nameEl = wrap.querySelector('.nm-ica-name, .wkw-ica-name');
            wrap.replaceWith(document.createTextNode((nameEl ? nameEl.textContent : wrap.textContent) || ''));
        });
        if (typeof container.normalize === 'function') container.normalize();
    }
    container.querySelectorAll('.nm-ica-avatar, .wkw-ica-avatar').forEach(img => img.remove());
    if (container.dataset) { delete container.dataset.nmIcaSig; delete container.dataset.wkwIcaSig; }
}
function clearAllIcaDecorations() {
    if (typeof document !== 'undefined') document.querySelectorAll('#chat .mes .mes_text').forEach(el => unwrapIcaDecorations(el));
}

function getIcaSceneContext() {
    const ctx = getActiveContext(), activeCharNames = new Set(), sceneCharNames = new Set();
    if (ctx.name2 && !getActiveGroup(ctx)) { activeCharNames.add(ctx.name2); sceneCharNames.add(ctx.name2); }
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            const n = typeof m === 'string'
                ? (ctx.characters?.find(ch => ch.avatar === m || ch.name === m)?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''))
                : m?.name;
            if (n) { activeCharNames.add(n); sceneCharNames.add(n); }
        }
    }
    const recentSlice = getActiveChat().slice(-10);
    const combinedRecent = recentSlice.map(m => `${m?.name || ''}: ${m?.mes || ''}`).join('\n').toLowerCase();
    for (const m of recentSlice) if (m?.name && !m.is_user) activeCharNames.add(m.name);
    for (const entry of Object.values(getInlineAvatarSettings().characters || {})) {
        if (entry?.name && [entry.name, ...parseCommaList(entry.aliases || '')].some(t => textContainsTerm(combinedRecent, t))) {
            sceneCharNames.add(entry.name);
        }
    }
    // scenePresence (speakers + narrative mentions in the tight active-scene window) drives scene
    // character names so single multi-character narrator cards still surface their NPCs for avatars.
    try {
        const mem = getChatMemory();
        if (isPlainObj(mem) && isPlainObj(mem.scenePresence)) {
            for (const char of Object.keys(mem.scenePresence)) sceneCharNames.add(char);
        }
    } catch { /* best-effort */ }
    return { activeCharNames, sceneCharNames, combinedRecent };
}

function computeIcaConfigSig(icaSettings) {
    return hashString(JSON.stringify({
        e: icaSettings.enabled, f: icaSettings.displayFrequency, s: icaSettings.messageScope,
        v: icaSettings.variantMode, sz: icaSettings.avatarSize, sh: icaSettings.badgeShape, k: icaSettings.intimacyKeywords,
        c: Object.values(icaSettings.characters || {}).map(c => [c.id, c.name, c.aliases, c.matchMode, c.action, c.variantKeywords, c.defaultAvatar?.url || '', c.altAvatar?.url || '']),
    }));
}

function decorateMessageElement(mesEl, compiledMatchers = null, icaSettings = null, sceneCtx = null, force = false) {
    if (!mesEl || typeof document === 'undefined') return false;
    const settings = icaSettings || getInlineAvatarSettings();
    const mesText = mesEl.querySelector('.mes_text');
    if (!mesText) return false;
    if (!settings.enabled || mesEl.getAttribute('is_system') === 'true') { unwrapIcaDecorations(mesText); return false; }

    const rawIsUser = mesEl.getAttribute('is_user');
    const mesIdxAttr = mesEl.getAttribute('mesid');
    const isUser = rawIsUser !== null ? rawIsUser === 'true' : Boolean(mesIdxAttr !== null && getActiveChat()[Number(mesIdxAttr)]?.is_user);
    const scope = settings.messageScope || 'both';
    if ((scope === 'ai' && isUser) || (scope === 'user' && !isUser)) { unwrapIcaDecorations(mesText); return false; }

    const rawText = mesText.textContent || '';
    const expectedSig = hashString(`${computeIcaConfigSig(settings)}|${isUser ? 'U' : 'A'}|${rawText}`);
    // Coordination with SillyTavern-Whisper: both extensions share the same ICA settings
    // namespace, so computeIcaConfigSig() produces identical signatures. If Whisper already
    // decorated this message with the same settings, skip to avoid duplicate avatars.
    // Coordination with SillyTavern-Whisper: both extensions share the same ICA settings
    // namespace, so computeIcaConfigSig() produces identical signatures. If Whisper already
    // decorated this message with the same settings, skip to avoid duplicate avatars.
    if (!force && mesText.dataset?.nmIcaSig === expectedSig) return false;
    if (!force && mesText.dataset?.wkwIcaSig === expectedSig) {
        if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
        return false;
    }
    if (!force && mesText.dataset?.wkwIcaSig === expectedSig) {
        // Whisper already applied the same decoration; record our sig so we don't re-scan.
        if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
        return false;
    }

    unwrapIcaDecorations(mesText);
    const ctxScene = sceneCtx || getIcaSceneContext();
    const matchers = compiledMatchers || buildCompiledAvatarMatchers(settings, ctxScene);
    if (!matchers.length) { if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig; return false; }

    const walker = document.createTreeWalker(mesText, typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
        if (!node.nodeValue?.trim()) continue;
        const parent = node.parentElement;
        if (!parent || parent.closest('code, pre, a, script, style, textarea, input, select, button, .nm-ica-wrap, .nm-ica-avatar, .nm-ica-name, .wkw-ica-wrap, .wkw-ica-avatar, .wkw-ica-name')) continue;
        textNodes.push(node);
    }
    if (!textNodes.length) { if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig; return false; }

    const firstOnly = settings.displayFrequency === 'first', seenChars = new Set();
    const avatarSize = Math.min(36, Math.max(18, Number(settings.avatarSize) || 22));
    const shapeCls = settings.badgeShape === 'rounded' ? 'nm-ica-shape-rounded' : 'nm-ica-shape-circle';
    const matchContext = { messageTextLower: rawText.toLowerCase(), surroundingTextLower: ctxScene.combinedRecent || '' };
    let changed = false;

    for (const tNode of textNodes) {
        const val = tNode.nodeValue, matches = findAvatarMatchesInText(val, matchers);
        if (!matches.length) continue;
        const picked = [];
        for (const m of matches) {
            if (firstOnly && seenChars.has(m.matcher.charId)) continue;
            const imgUrl = resolveAvatarForMatch(m.matcher.charEntry, matchContext, settings);
            if (!imgUrl) continue;
            if (firstOnly) seenChars.add(m.matcher.charId);
            picked.push({ ...m, imgUrl });
        }
        if (!picked.length) continue;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (const m of picked) {
            if (m.start > cursor) frag.appendChild(document.createTextNode(val.slice(cursor, m.start)));
            const wrap = document.createElement('span');
            wrap.className = 'nm-ica-wrap';
            const img = document.createElement('img');
            img.className = `nm-ica-avatar ${shapeCls}`;
            img.src = m.imgUrl;
            img.alt = '';
            img.setAttribute('aria-hidden', 'true');
            img.loading = 'lazy';
            img.style.width = `${avatarSize}px`;
            img.style.height = `${avatarSize}px`;
            img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
            const nameSpan = document.createElement('span');
            nameSpan.className = m.matcher.charEntry?.action === 'highlight' ? 'nm-ica-name nm-ica-highlight' : 'nm-ica-name';
            nameSpan.textContent = val.slice(m.start, m.end);
            wrap.appendChild(img);
            wrap.appendChild(nameSpan);
            frag.appendChild(wrap);
            cursor = m.end;
        }
        if (cursor < val.length) frag.appendChild(document.createTextNode(val.slice(cursor)));
        tNode.parentNode.replaceChild(frag, tNode);
        changed = true;
    }
    if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
    return changed;
}

function sceneCtxHash(sceneCtx) {
    const active = [...sceneCtx.activeCharNames].sort().join(',');
    const scene = [...sceneCtx.sceneCharNames].sort().join(',');
    return hashString(`${active}|${scene}`);
}

function getIcaSceneContextCached() {
    const activeChat = getActiveChat();
    const recentSig = activeChat.slice(-10).map(m => `${m?.name || ''}:${m?.mes || ''}`).join('\n');
    const cacheKey = `${icaRuntime.chatEpoch || 0}:${activeChat.length}:${hashString(recentSig)}`;
    if (icaRuntime.sceneCtxCache && icaRuntime.sceneCtxKey === cacheKey) {
        return icaRuntime.sceneCtxCache;
    }
    const ctx = getIcaSceneContext();
    icaRuntime.sceneCtxCache = ctx;
    icaRuntime.sceneCtxKey = cacheKey;
    return ctx;
}

function getCompiledAvatarMatchersCached(settings, sceneCtx) {
    const sig = computeIcaConfigSig(settings) + '|' + sceneCtxHash(sceneCtx);
    if (icaRuntime.matcherCache && icaRuntime.matcherCacheSig === sig) {
        return icaRuntime.matcherCache;
    }
    const compiled = buildCompiledAvatarMatchers(settings, sceneCtx);
    icaRuntime.matcherCache = compiled;
    icaRuntime.matcherCacheSig = sig;
    return compiled;
}

function invalidateIcaMatcherCache() {
    icaRuntime.matcherCache = null;
    icaRuntime.matcherCacheSig = '';
    icaRuntime.sceneCtxCache = null;
    icaRuntime.sceneCtxKey = '';
}

let icaReprocessTimer = null;
function reprocessAllRenderedMessages({ force = false } = {}) {
    if (typeof document === 'undefined') return 0;
    const settings = getInlineAvatarSettings();
    if (!settings.enabled) { clearAllIcaDecorations(); return 0; }
    // Genuine 150ms trailing-edge debounce: repeated calls reset the timer;
    // only one final operation executes after the debounce period.
    if (icaReprocessTimer) clearTimeout(icaReprocessTimer);
    icaReprocessTimer = setTimeout(() => {
        icaReprocessTimer = null;
        runIcaReprocess({ force });
    }, 150);
    return 0;
}
function runIcaReprocess({ force = false } = {}) {
    const settings = getInlineAvatarSettings();
    if (!settings.enabled) { clearAllIcaDecorations(); return 0; }
    const sceneCtx = getIcaSceneContextCached(), compiled = getCompiledAvatarMatchersCached(settings, sceneCtx);
    let count = 0;
    document.querySelectorAll('#chat .mes').forEach(mesEl => { if (decorateMessageElement(mesEl, compiled, settings, sceneCtx, force)) count++; });
    return count;
}
function scheduleIcaReprocess({ force = false } = {}) {
    if (typeof document === 'undefined') return;
    reprocessAllRenderedMessages({ force });
}

function findMessageElementByEventArg(arg) {
    if (typeof document === 'undefined') return null;
    const raw = (arg && typeof arg === 'object') ? (arg.messageId ?? arg.id ?? arg.mesid) : arg;
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const key = String(raw);
    const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/"/g, '\\"');
    return document.querySelector(`#chat .mes[mesid="${esc}"]`);
}

function scheduleIcaTimer(fn, delayMs) {
    const id = setTimeout(() => { icaRuntime.pendingTimers.delete(id); fn(); }, delayMs);
    icaRuntime.pendingTimers.add(id);
    return id;
}
function clearPendingIcaAsync() {
    if (icaReprocessTimer) { clearTimeout(icaReprocessTimer); icaReprocessTimer = null; }
    for (const tid of icaRuntime.pendingTimers) clearTimeout(tid);
    icaRuntime.pendingTimers.clear();
    if (typeof cancelAnimationFrame === 'function') for (const rid of icaRuntime.pendingRafs) cancelAnimationFrame(rid);
    icaRuntime.pendingRafs.clear();
    for (const obs of icaRuntime.observers) { try { obs.disconnect(); } catch { /* ignore */ } }
    icaRuntime.observers = [];
}

function registerInlineAvatarEvents() {
    if (icaRuntime.eventsRegistered) return;
    const evSource = getEventSource(), evTypes = getEventTypes();
    if (!evSource || !evTypes) return;
    const processRendered = (arg, expectedIsUser, force = false) => {
        const s = getInlineAvatarSettings();
        if (!s.enabled) return;
        const scope = s.messageScope || 'both';
        if (!force && ((scope === 'ai' && expectedIsUser) || (scope === 'user' && !expectedIsUser))) return;
        const mesEl = findMessageElementByEventArg(arg);
        if (force) {
            // Refresh the scene context on forced updates (message edits/updates) so
            // recent-message info (combinedRecent) is never stale. The matcher cache
            // is intentionally left intact: unchanged matchers are served from cache
            // and only recompiled when the scene/config signature actually changes.
            icaRuntime.sceneCtxCache = null;
            icaRuntime.sceneCtxKey = '';
        }
        const sceneCtx = getIcaSceneContextCached();
        const compiled = getCompiledAvatarMatchersCached(s, sceneCtx);
        if (mesEl) decorateMessageElement(mesEl, compiled, s, sceneCtx, force);
        else scheduleIcaReprocess({ force });
    };
    const onChatChanged = () => {
        clearPendingIcaAsync();
        invalidateIcaMatcherCache();
        clearAllIcaDecorations();
        const s = getInlineAvatarSettings();
        if (!s.enabled) return;
        syncCharactersFromCurrentChat();
        renderInlineAvatarManagerUI();
        scheduleIcaTimer(() => { if (getInlineAvatarSettings().enabled) scheduleIcaReprocess({ force: true }); }, 100);
        if (s.autoScanPngCard) {
            const ctx = getActiveContext(), key = `${ctx.chatId || ''}:${ctx.characterId || ctx.name2 || ''}`;
            if (key && icaRuntime.lastAutoScannedKey !== key) {
                icaRuntime.lastAutoScannedKey = key;
                scanActivePngCard({ auto: true }).catch(err => debugLog('Auto PNG scan error:', err?.message));
            }
        }
    };
    icaRuntime.handlers = [
        [evTypes.CHARACTER_MESSAGE_RENDERED, arg => processRendered(arg, false, false)],
        [evTypes.USER_MESSAGE_RENDERED, arg => processRendered(arg, true, false)],
        [evTypes.MESSAGE_UPDATED, arg => processRendered(arg, false, true)],
        [evTypes.CHAT_CHANGED, onChatChanged],
    ].filter(([evName]) => Boolean(evName));
    for (const [evName, fn] of icaRuntime.handlers) evSource.on(evName, fn);
    icaRuntime.eventsRegistered = true;
}

function unregisterInlineAvatarEvents() {
    if (!icaRuntime.eventsRegistered || !icaRuntime.handlers) return;
    const evSource = getEventSource();
    if (evSource) {
        for (const [evName, fn] of icaRuntime.handlers) {
            try {
                if (typeof evSource.removeListener === 'function') evSource.removeListener(evName, fn);
                else if (typeof evSource.off === 'function') evSource.off(evName, fn);
            } catch { /* ignore */ }
        }
    }
    icaRuntime.handlers = null;
    icaRuntime.eventsRegistered = false;
}

function enableInlineAvatars() {
    hydrateInlineAvatarSettings();
    applyIcaAvatarSizeToDom(getInlineAvatarSettings().avatarSize);
    invalidateIcaMatcherCache();
    registerInlineAvatarEvents();
    syncCharactersFromCurrentChat();
    renderInlineAvatarManagerUI();
    runIcaReprocess({ force: true });
}
function disableInlineAvatars() {
    unregisterInlineAvatarEvents();
    clearPendingIcaAsync();
    clearAllIcaDecorations();
    revokeAllIcaObjectUrls();
    invalidateIcaMatcherCache();
    icaRuntime.pendingZipAssets = [];
    icaRuntime.pendingUploadTarget = null;
}

function renderIcaZipTrayUI() {
    if (typeof document === 'undefined') return;
    const tray = document.getElementById('nm-ica-zip-tray');
    if (!tray) return;
    const items = icaRuntime.pendingZipAssets || [];
    if (!items.length) { tray.style.display = 'none'; tray.innerHTML = ''; return; }
    const charEntries = Object.values(getInlineAvatarSettings().characters || {});
    const rowsHtml = items.map(it => {
        const selId = it.suggestedCharId || (charEntries.find(c => normalizeCharacterMatchKey(c.name) === normalizeCharacterMatchKey(it.suggestedName))?.id || '');
        const opts = [
            `<option value="">-- Pick or Create "${escapeHtml(it.suggestedName || it.filename)}" --</option>`,
            ...charEntries.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === selId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`),
            ...(it.suggestedName && !charEntries.some(c => normalizeCharacterMatchKey(c.name) === normalizeCharacterMatchKey(it.suggestedName))
                ? [`<option value="__new__:${escapeHtml(it.suggestedName)}" ${!selId ? 'selected' : ''}>+ New: ${escapeHtml(it.suggestedName)}</option>`] : []),
        ].join('');
        return `<div class="nm-ica-tray-item" data-zip-id="${escapeHtml(it.id)}">${it.previewUrl ? `<img class="nm-ica-tray-thumb" src="${escapeHtml(it.previewUrl)}" alt="">` : ''}<div class="nm-ica-slot-info" style="min-width:120px;"><b>${escapeHtml(it.filename)}</b><span class="nm-hint">${escapeHtml(it.reason || '')}</span></div><div class="nm-ica-tray-controls"><select class="text_pole nm-ica-tray-char">${opts}</select><select class="text_pole nm-ica-tray-slot" style="max-width:115px;"><option value="default" ${it.variant !== 'alt' ? 'selected' : ''}>Default</option><option value="alt" ${it.variant === 'alt' ? 'selected' : ''}>Alternate / Secondary</option></select><button type="button" class="menu_button nm-btn-save nm-ica-tray-assign">Assign</button><button type="button" class="menu_button nm-ica-tray-dismiss" title="Dismiss">×</button></div></div>`;
    }).join('');
    tray.innerHTML = `<div class="nm-row-between"><b>Pending / Unassigned &amp; Numbered Duplicate Assets (${items.length})</b><button type="button" id="nm-ica-tray-clear" class="menu_button">Clear Tray</button></div><div class="nm-ica-tray-list">${rowsHtml}</div>`;
    tray.style.display = 'flex';
}

function renderInlineAvatarManagerUI() {
    if (typeof document === 'undefined') return;
    const listEl = document.getElementById('nm-ica-char-list');
    if (!listEl) return;
    const entries = Object.values(getInlineAvatarSettings().characters || {});
    if (!entries.length) {
        listEl.innerHTML = '<div class="nm-hint">No characters added yet. Add a character above, click "Sync Chat Characters", or import a PNG/ZIP pack.</div>';
        return;
    }
    const renderSlot = (entry, slotKey, label, manualFlag) => {
        const av = entry[slotKey], slotName = slotKey === 'altAvatar' ? 'alt' : 'default';
        const thumb = av?.url ? `<img class="nm-ica-thumb" src="${escapeHtml(av.url)}" alt="">` : '<div class="nm-ica-thumb nm-ica-thumb-empty">None</div>';
        const tag = av?.url ? `${av.storageType === 'data-url-fallback' ? 'inline' : av.storageType === 'character-card' ? 'card' : 'saved'}${manualFlag ? ' • manual' : ''}` : 'empty';
        return `<div class="nm-ica-slot">${thumb}<div class="nm-ica-slot-info"><span class="nm-hint"><b>${escapeHtml(label)}</b> (${escapeHtml(tag)})</span><div class="nm-ica-slot-actions"><button type="button" class="menu_button nm-ica-upload-slot" data-char-id="${escapeHtml(entry.id)}" data-slot="${slotName}">${av?.url ? 'Replace' : 'Upload'}</button>${av?.url ? `<button type="button" class="menu_button nm-ica-clear-slot" data-char-id="${escapeHtml(entry.id)}" data-slot="${slotName}">Remove</button>` : ''}</div></div></div>`;
    };
    listEl.innerHTML = entries.map(entry => {
        const d = generateDefaultTriggersForCharacter(entry.name);
        const hint = d.first ? `Auto triggers: "${d.full}", "${d.first}"` : `Auto trigger: "${d.full}"`;
        return `<div class="nm-ica-char-card" data-char-id="${escapeHtml(entry.id)}"><div class="nm-ica-char-top"><div><b>${escapeHtml(entry.name)}</b><div class="nm-hint">${escapeHtml(hint)}</div></div><button type="button" class="menu_button nm-ica-del-char" data-char-id="${escapeHtml(entry.id)}" title="Delete character rule">Delete</button></div><div class="nm-ica-slots">${renderSlot(entry, 'defaultAvatar', 'Default Avatar', entry.manualDefault)}${renderSlot(entry, 'altAvatar', 'Alternate / Secondary', entry.manualAlt)}</div><label class="nm-field"><span>Custom Trigger Aliases (comma-separated, e.g., Seraphine Rothwell, Seraphine, Lady Sera)</span><input type="text" class="text_pole nm-ica-char-aliases" data-char-id="${escapeHtml(entry.id)}" value="${escapeHtml(entry.aliases || '')}" placeholder="Add aliases, nicknames, or explicit last name"></label><div class="nm-grid-2"><label class="nm-field"><span>Match Mode</span><select class="text_pole nm-ica-char-mode" data-char-id="${escapeHtml(entry.id)}"><option value="default" ${(!entry.matchMode || entry.matchMode === 'default') ? 'selected' : ''}>Default (Full + First)</option><option value="custom_only" ${entry.matchMode === 'custom_only' ? 'selected' : ''}>Custom Aliases Only</option><option value="include_last" ${entry.matchMode === 'include_last' ? 'selected' : ''}>Include Last Name</option><option value="disabled" ${entry.matchMode === 'disabled' ? 'selected' : ''}>Disabled</option></select></label><label class="nm-field"><span>Action / Behavior</span><select class="text_pole nm-ica-char-action" data-char-id="${escapeHtml(entry.id)}"><option value="badge" ${(!entry.action || entry.action === 'badge') ? 'selected' : ''}>Inline Avatar Badge</option><option value="highlight" ${entry.action === 'highlight' ? 'selected' : ''}>Avatar + Highlight Name</option><option value="switch_variant" ${entry.action === 'switch_variant' ? 'selected' : ''}>Switch Variant on Keyword</option></select></label></div><label class="nm-field"><span>Per-Character Variant Keywords (optional, comma-separated)</span><input type="text" class="text_pole nm-ica-char-vkw" data-char-id="${escapeHtml(entry.id)}" value="${escapeHtml(entry.variantKeywords || '')}" placeholder="Optional extra keywords for switching to Alt"></label></div>`;
    }).join('');
}

function syncInlineAvatarSettingsToUI() {
    if (typeof document === 'undefined') return;
    const ica = getInlineAvatarSettings(), section = document.getElementById('nm-ica-section');
    if (!section) return;
    for (const el of section.querySelectorAll('[data-nm-ica-setting]')) {
        const val = getByPath(ica, el.dataset.nmIcaSetting);
        if (el.type === 'checkbox') el.checked = Boolean(val);
        else el.value = val ?? '';
    }
}

function bindInlineAvatarUIEvents() {
    if (typeof document === 'undefined') return;
    const section = document.getElementById('nm-ica-section');
    if (!section || section.dataset.nmIcaBound) return;
    section.dataset.nmIcaBound = '1';

    section.addEventListener('change', async (e) => {
        const t = e.target;
        if (!t) return;
        const settingEl = t.closest?.('[data-nm-ica-setting]');
        if (settingEl) {
            const ica = getInlineAvatarSettings(), path = settingEl.dataset.nmIcaSetting;
            const val = settingEl.type === 'checkbox' ? settingEl.checked : (path === 'avatarSize' ? clampIcaAvatarSize(settingEl.value) : settingEl.value);
            setByPath(ica, path, val);
            if (path === 'avatarSize') {
                ica.avatarSizeUserSet = true;
                applyIcaAvatarSizeToDom(val);
                persistInlineAvatarSettings(false);
                return;
            }
            persistInlineAvatarSettings(false);
            if (path === 'enabled') { if (val) enableInlineAvatars(); else disableInlineAvatars(); }
            else if (ica.enabled) scheduleIcaReprocess({ force: true });
            return;
        }
        if (t.classList?.contains('nm-ica-char-aliases') || t.classList?.contains('nm-ica-char-mode') || t.classList?.contains('nm-ica-char-action') || t.classList?.contains('nm-ica-char-vkw')) {
            const ica = getInlineAvatarSettings(), entry = ica.characters?.[t.dataset.charId];
            if (!entry) return;
            if (t.classList.contains('nm-ica-char-aliases')) entry.aliases = t.value;
            else if (t.classList.contains('nm-ica-char-mode')) entry.matchMode = t.value;
            else if (t.classList.contains('nm-ica-char-action')) entry.action = t.value;
            else if (t.classList.contains('nm-ica-char-vkw')) entry.variantKeywords = t.value;
            entry.updatedAt = Date.now();
            persistInlineAvatarSettings(false);
            invalidateIcaMatcherCache();
            if (ica.enabled) scheduleIcaReprocess({ force: true });
            return;
        }
        if (t.id === 'nm-ica-png-file' || t.id === 'nm-ica-zip-file') {
            const file = t.files?.[0]; t.value = '';
            if (file) await (t.id === 'nm-ica-png-file' ? inspectLocalPngFile(file) : importZipAssetPack(file));
            return;
        }
        if (t.id === 'nm-ica-single-img-file') {
            const file = t.files?.[0]; t.value = '';
            const target = icaRuntime.pendingUploadTarget; icaRuntime.pendingUploadTarget = null;
            if (file && target) {
                const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || 'png').toLowerCase();
                if (!ICA_SUPPORTED_IMAGE_EXTS.has(ext)) { setIcaStatus(`Unsupported image format "${ext}". Use .webp, .png, .jpg, or .jpeg.`, true); return; }
                const charEntry = getInlineAvatarSettings().characters?.[target.charId];
                if (!charEntry) return;
                const up = await uploadPersistentImage(new Uint8Array(await file.arrayBuffer()), ext, `${charEntry.name}_${target.slot}`, charEntry.name);
                if (!up.ok) { setIcaStatus(up.error || 'Image upload failed.', true); return; }
                await assignImageToCharacterSlot(target.charId, target.slot, up, { manual: true, confirmOverwrite: false });
                setIcaStatus(`Saved ${target.slot === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charEntry.name}".`, false);
            }
        }
    });

    section.addEventListener('click', async (e) => {
        const t = e.target;
        if (!t) return;
        try {
            if (t.closest?.('#nm-ica-clear-status')) { clearIcaStatus(); return; }
            if (t.closest?.('#nm-ica-btn-scan-png')) { await scanActivePngCard({ auto: false }); return; }
            if (t.closest?.('#nm-ica-btn-pick-png')) { document.getElementById('nm-ica-png-file')?.click(); return; }
            if (t.closest?.('#nm-ica-btn-import-zip')) { document.getElementById('nm-ica-zip-file')?.click(); return; }
            if (t.closest?.('#nm-ica-btn-sync-chars')) { syncCharactersFromCurrentChat(); renderInlineAvatarManagerUI(); setIcaStatus('Synced active chat character(s) into Inline Avatar Manager.', false); return; }
            if (t.closest?.('#nm-ica-btn-reprocess')) { const n = runIcaReprocess({ force: true }); setIcaStatus(`Reprocessed chat messages (${n} decorated).`, false); return; }
            if (t.closest?.('#nm-ica-tray-clear')) { clearPendingZipTray(); return; }
            if (t.closest?.('#nm-ica-btn-add-char')) {
                const inp = document.getElementById('nm-ica-new-char-name'), name = (inp?.value || '').trim();
                if (!name) { setIcaStatus('Enter a character name first.', true); return; }
                upsertIcaCharacter(name); persistInlineAvatarSettings(false);
                if (inp) inp.value = '';
                renderInlineAvatarManagerUI(); renderIcaZipTrayUI();
                setIcaStatus(`Added "${name}" to Inline Avatar Manager.`, false);
                return;
            }
            const uploadBtn = t.closest?.('.nm-ica-upload-slot');
            if (uploadBtn) { icaRuntime.pendingUploadTarget = { charId: uploadBtn.dataset.charId, slot: uploadBtn.dataset.slot || 'default' }; document.getElementById('nm-ica-single-img-file')?.click(); return; }
            const clearBtn = t.closest?.('.nm-ica-clear-slot');
            if (clearBtn) {
                const ica = getInlineAvatarSettings(), entry = ica.characters?.[clearBtn.dataset.charId];
                if (!entry) return;
                if (clearBtn.dataset.slot === 'alt') { entry.altAvatar = null; entry.manualAlt = false; } else { entry.defaultAvatar = null; entry.manualDefault = false; }
                entry.updatedAt = Date.now(); persistInlineAvatarSettings(false); renderInlineAvatarManagerUI();
                if (ica.enabled) scheduleIcaReprocess({ force: true });
                return;
            }
            const delBtn = t.closest?.('.nm-ica-del-char');
            if (delBtn) {
                const ica = getInlineAvatarSettings(), id = delBtn.dataset.charId, name = ica.characters?.[id]?.name || 'character';
                if (ica.characters?.[id]) {
                    delete ica.characters[id]; persistInlineAvatarSettings(false); renderInlineAvatarManagerUI(); renderIcaZipTrayUI();
                    if (ica.enabled) scheduleIcaReprocess({ force: true });
                    setIcaStatus(`Removed "${name}" from Inline Avatar Manager.`, false);
                }
                return;
            }
            const assignBtn = t.closest?.('.nm-ica-tray-assign');
            if (assignBtn) {
                const itemEl = assignBtn.closest('.nm-ica-tray-item'), zipId = itemEl?.dataset?.zipId;
                const asset = icaRuntime.pendingZipAssets.find(x => x.id === zipId);
                if (!asset) return;
                const charSelVal = itemEl.querySelector('.nm-ica-tray-char')?.value || '', slotVal = itemEl.querySelector('.nm-ica-tray-slot')?.value || 'default';
                if (!charSelVal) { setIcaStatus('Select a target character before assigning.', true); return; }
                let charId = charSelVal, charName = '';
                if (charSelVal.startsWith('__new__:')) {
                    charName = charSelVal.slice(8).trim();
                    const res = upsertIcaCharacter(charName);
                    if (!res) return;
                    charId = res.id;
                } else {
                    charName = getInlineAvatarSettings().characters?.[charId]?.name || asset.suggestedName || 'Character';
                }
                const up = asset.bytes ? await uploadPersistentImage(asset.bytes, asset.ext, asset.filename.replace(/\.[^.]+$/, ''), charName) : { ok: true, url: asset.url, storageType: 'external-ref', filename: asset.filename };
                if (!up.ok) { setIcaStatus(up.error || 'Failed to upload asset.', true); return; }
                const res = await assignImageToCharacterSlot(charId, slotVal, up, { manual: true, confirmOverwrite: true });
                if (res.assigned) {
                    icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
                    renderIcaZipTrayUI();
                    setIcaStatus(`Assigned "${asset.filename}" as ${slotVal === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charName}".`, false);
                }
                return;
            }
            const dismissBtn = t.closest?.('.nm-ica-tray-dismiss');
            if (dismissBtn) {
                const zipId = dismissBtn.closest('.nm-ica-tray-item')?.dataset?.zipId;
                icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
                renderIcaZipTrayUI();
            }
        } catch (err) {
            setIcaStatus(err?.message || String(err), true);
        }
    });
}

function initInlineAvatars() {
    const ica = hydrateInlineAvatarSettings();
    syncInlineAvatarSettingsToUI();
    bindInlineAvatarUIEvents();
    if (ica.enabled) {
        enableInlineAvatars();
        if (ica.autoScanPngCard) {
            const ctx = getActiveContext(), key = `${ctx.chatId || ''}:${ctx.characterId || ctx.name2 || ''}`;
            if (key && icaRuntime.lastAutoScannedKey !== key) {
                icaRuntime.lastAutoScannedKey = key;
                scanActivePngCard({ auto: true }).catch(err => debugLog('Initial auto PNG scan error:', err?.message));
            }
        }
    } else {
        disableInlineAvatars();
        renderInlineAvatarManagerUI();
    }
}


async function bootExtension() {
    if (__nmBooted) return;
    __nmBooted = true;
    __nmActive = true;
    hydrateSettings();
    hydrateWkwSettings();
    hydrateInlineAvatarSettings();
    scopedStorageReady = hydrateScopedStoryFromIndexedDB();
    try {
        await scopedStorageReady;
    } catch (err) {
        console.error('[NexusMemory] Scoped IndexedDB initialization failed:', err);
        showErrorBanner('Scoped storage unavailable: ' + (err?.message || err), { toast: true });
    }
    getChatMemory();
    try { await refreshWkwLorebookPeople(); }
    catch (err) { debugLog('WKW initial Lorebook refresh failed:', err?.message || err); }
    getWkwChatData();
    try {
        if (!document.getElementById('nexus-memory-settings')) {
            const settingsHtml = await renderExtensionTemplateAsync(EXT_FOLDER, 'settings');
            const target = jQuery('#extensions_settings2').length ? jQuery('#extensions_settings2') : jQuery('#extensions_settings');
            target.append(settingsHtml);
        }
    } catch (err) {
        console.error('[NexusMemory] Failed to render settings template:', err);
    }
    buildInjectionPrompts();
    injectWkwPrompt();
    registerSettingsUI();
    registerCommands();
    registerEvents();
    registerWkwEvents();
    initInlineAvatars();
    observeSettingsMount();
    refreshMountedSettingsUI();
    updateTokenBarUI();
    refreshWkwEntryList();
    refreshWkwDebugPanel();
    showSuccessBanner('Nexus Memory v4.0.0 loaded.');
}

export async function onDisable() {
    abortActiveRequest();
    abortWkwRequest();
    __nmActive = false;
    __nmBooted = false;
    unregisterEvents();
    unregisterWkwEvents();
    __nmEventsRegistered = false;
    __nmCommandsRegistered = false;
    __wkwBooted = false;
    __wkwEventsRegistered = false;
    runtime.chatEpoch++;
    wkwRuntime.chatEpoch++;
    runtime.stopRequested = true;
    runtime.paused = false;
    runtime.busy = false;
    wkwRuntime.busy = false;
    wkwRuntime.pendingScan = false;
    if (wkwRuntime.scanTimer) { clearTimeout(wkwRuntime.scanTimer); wkwRuntime.scanTimer = null; }
    if (settingsMountObserver) { settingsMountObserver.disconnect(); settingsMountObserver = null; }
    runtime.rescanQueued = false;
    runtime.pendingDiff = null;
    wkwPromptCache = { text: '', itemsSig: '', presentSig: '', settingsSig: '', depth: 0, role: 0 };
    const diffModal = document.getElementById('nm-diff-modal');
    if (diffModal) diffModal.style.display = 'none';
    disableInlineAvatars();
    clearWkwInjectedPrompt();
    invalidateWkwPromptCache();
    try {
        const s = getSettings();
        const promptTypes = getPromptTypes();
        applyExtensionPrompt('nexus_memory_static', '', Number(s.staticPlacement ?? 0), Math.max(0, Number(s.staticDepth ?? 12)), false, Number(s.injectionRole ?? 0));
        applyExtensionPrompt('nexus_memory_dynamic', '', promptTypes.IN_CHAT ?? 1, Math.min(4, Math.max(1, Number(s.dynamicDepth ?? 2))), false, Number(s.injectionRole ?? 0));
        const ctx = getActiveContext();
        const fn = typeof ctx.setExtensionPrompt === 'function' ? ctx.setExtensionPrompt : setExtensionPrompt;
        fn('wkw_dynamic', '', promptTypes.IN_CHAT ?? 1, 0, false, 0);
    } catch { /* ignore */ }
}

if (typeof jQuery === 'function') {
    jQuery(async () => {
        await bootExtension();
    });
}

export {
    validateCheckpoint,
    normalizeCheckpoint,
    parseAndStripStatusHeaders,
    formatStatusTrackers,
    extractActiveCardCanon,
    seedInitialCanonFromActiveCard,
    buildExistingMemorySummary,
    validateAgainstPinnedCanon,
    computeDiffItems,
    buildInjectionPrompts,
    parseZipAssetFilename,
    mapZipAssetToCharacter,
    inspectSelectedMasterImport,
    commitMasterImportPreview,
    generateDefaultTriggersForCharacter,
    getEffectiveTriggersForChar,
    buildCompiledAvatarMatchers,
    findAvatarMatchesInText,
    resolveAvatarForMatch,
    parsePngMetadataChunks,
    extractCardInfoFromPngBytes,
    readZipArchiveEntries,
    inflateRawBytes,
    getChatMemory,
    restoreCheckpoint,
    importMemoryJson,
    exportMemoryJson,
    getSettings,
    getInlineAvatarSettings,
    initInlineAvatars,
    enableInlineAvatars,
    disableInlineAvatars,
    registerInlineAvatarEvents,
    getIcaSceneContextCached,
    getCompiledAvatarMatchersCached,
    invalidateIcaMatcherCache,
    decorateMessageElement,
    reprocessAllRenderedMessages,
    unwrapIcaDecorations,
    getWkwSettings,
    getWkwChatData,
    runWkwExtraction,
    runWkwFullChatScan,
    injectWkwPrompt,
    clearWkwInjectedPrompt,
    refreshWkwEntryList,
    openWkwEntryEditor,
    saveWkwManualEntry,
    deleteWkwManualEntry,
    exportWkwJson,
    importWkwJson,
    runIcaReprocess,
    scheduleIcaReprocess,
    computeWkwTailHash,
    callWkwApi,
    buildWkwInjectionText,
    EPISTEMIC_PREFIX,
    reconcileDiffItems,
    applyReconciledItems,
    mergeWkwKnowledge,
    findWkwFactMatch,
    restoreEntryRevision,
    getEntryRevisions,
    getActiveEntries,
    getArchivedOrInactiveEntries,
    classifyReconcileOperation,
    computeEvidenceConfidence,
    saveChatMemory,
    saveWkwChatData,
    getDefaultChatMemory,
    createCheckpoint,
};