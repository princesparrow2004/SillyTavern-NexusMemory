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
export function isScenarioExporterJson(data) {
    return plainObject(data) && plainObject(data.exportMeta)
        && (data.exportMeta.version !== undefined)
        && (data.fullLoreAndCharacters !== undefined || data.openedModalLore !== undefined || data.apiPackets !== undefined);
}
export function scenarioExporterRecordsFromData(data) {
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
    return collected.map(({ item, name, statement, source }) => {
        const category = String(item.category || item.type || '').trim();
        const categoryKey = category.toLowerCase();
        const type = /secret|hidden|clue|mystery/.test(categoryKey) ? 'fact'
            : /^(character|characters|npc|npcs|person|people|cast|protagonist|antagonist|creature|creatures|location|locations|place|places|faction|factions|organization|organizations|organisation|organisations)$/.test(categoryKey) ? 'entity'
                : /rule|law|policy/.test(categoryKey) ? 'rule'
                    : /event|history|incident/.test(categoryKey) ? 'event'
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
        if (/secret|hidden|clue|mystery/.test(categoryKey)) record.protection = { level: 'secret' };
        if (Array.isArray(item.knownBy)) record.knownBy = structuredClone(item.knownBy);
        if (Array.isArray(item.unknownTo)) record.unknownTo = structuredClone(item.unknownTo);
        if (Array.isArray(item.actors)) record.actors = structuredClone(item.actors);
        return record;
    });
}

export function scenarioExporterPortraitsFromData(data) {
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
        const key = normalizeName(characterName) + '|' + slotType + '|' + url;
        if (seen.has(key)) continue;
        seen.add(key);
        const ext = (url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
        portraits.push({
            id: 'scenario-exporter-image-' + stableImportHash(key),
            path: url,
            url,
            characterName,
            characterKey: normalizeName(characterName),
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
export function normalizeImportedSecretTitle(record, content = normalizeImportedText(record)) {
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
export function classifyImportedWikiCategory(record) {
    const type = String(record?.type || record?.recordType || '').toLowerCase();
    const category = String(record?.category || record?.entityType || record?.attributes?.sourceCategory || '').toLowerCase();
    const detail = [
        record?.name, record?.title, record?.label, record?.summary, record?.statement,
        record?.content, record?.description, record?.text, record?.fact,
        ...(Array.isArray(record?.keywords) ? record.keywords : []),
        ...(Array.isArray(record?.keys) ? record.keys : []),
    ].filter(Boolean).join(' ').toLowerCase();
    const raw = category + ' ' + detail;
    if (type === 'event' || /\b(event|timeline|historical event|incident|battle|founding|treaty)\b/.test(category)) return 'Event';
    if (type === 'rule' || /\b(rule|law|policy|protocol|doctrine|regulation|restriction)\b/.test(category)) return 'Rule';
    if (type === 'relationship' || /\b(relationship|relationship map|kinship|family ties|marriage|friendship|rivalry|romance)\b/.test(category)
        || /\b(relationship between|is married to|married to|siblings?|parent of|child of|friends? with|rivals? with|is related to|aunt|uncle|cousin|niece|nephew|mother|father|daughter|son|brother|sister|rival|enemy|ally|mentor|protégé)\b/.test(detail)) return 'Relationship';
    if (/\b(schedule|timetable|time table|routine|daily routine|weekly routine|operating hours|opening hours|class schedule|bell schedule|curfew|daily timetable)\b/.test(raw)) return 'Schedule & Routine';
    if (/\b(culture|custom|customs|tradition|traditions|ritual|rituals|ceremony|ceremonies|festival|festivals|etiquette|holiday|celebration)\b/.test(raw)) return 'Culture & Customs';
    if (/\b(faction|guild|organization|organisation|clan|house|order|alliance|coalition|syndicate)\b/.test(category)) return 'Faction';
    if (/\b(location|place|region|city|town|country|building|landmark|geography|district|continent|kingdom|empire)\b/.test(category)) return 'Location';
    if (/\b(item|artifact|artefact|weapon|relic|equipment|object|tool)\b/.test(category)) return 'Item & Artifact';
    if (/\b(worldbuilding|world building|lore|setting|magic system|power system|cosmology|history|geopolitics|economy|world fact|general fact)\b/.test(category)
        || type === 'fact') return 'Worldbuilding';
    if (type === 'entity' || /\b(character|person|people|npc|creature|species|entity|individual|protagonist|antagonist|cast)\b/.test(category)) return 'Entity';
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
    const candidates = [record?.name, record?.title, record?.label, record?.displayName, record?.attributes?.name];
    if (importedRecordTier(record) === 'secrets') return normalizeImportedSecretTitle(record, content);
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() && !isRawImportedId(candidate)
            && !/^(?:fact|lore|entry|imported record|unknown|untitled)$/i.test(candidate.trim())) {
            return conciseImportedTitle(candidate);
        }
    }
    const text = String(content || '').trim();
    const firstSentence = text.split(/(?<=[.!?])\s+/u)[0]?.trim() || text;
    const colonLead = firstSentence.split(/:\s+/u)[0]?.trim() || '';
    const derived = colonLead.length >= 8 && colonLead.length <= 90 ? colonLead : firstSentence;
    return conciseImportedTitle(derived) || 'Imported Knowledge';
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
export function projectImportedRecords(memory, records) {
    const next = plainObject(memory) ? structuredClone(memory) : {};
    if (!plainObject(next.tiers)) next.tiers = {};
    for (const tier of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
        if (!Array.isArray(next.tiers[tier])) next.tiers[tier] = [];
    }
    const entityNames = new Map();
    for (const record of records || []) {
        if (String(record?.type || '').toLowerCase() === 'entity' && record?.id && record?.name) {
            entityNames.set(String(record.id), String(record.name));
        }
    }
    const recordsByKey = new Map((records || []).filter(plainObject).map(record => [normalizeImportedKey(record), record]));
    let movedEvents = 0, healedSecrets = 0, healedWikiTitles = 0, reclassifiedWiki = 0;
    // Repair imported and extracted Wiki projections on every chat load. Preserve
    // explicit manual edits, but never keep an auto-generated raw ID as a title.
    for (const entry of next.tiers.wiki) {
        if (!plainObject(entry)) continue;
        const source = entry.importedRecordKey ? recordsByKey.get(String(entry.importedRecordKey)) : null;
        const sourceContent = source ? normalizeImportedText(source) : '';
        const content = sourceContent || normalizeImportedText(entry) || entry.content || '';
        if (isRawImportedId(entry.name || entry.title)) {
            const repaired = normalizeImportedTitle(source || entry, content);
            if (repaired && !isRawImportedId(repaired)) {
                entry.name = repaired;
                healedWikiTitles++;
            }
        }
        if (!entry.manualEdited) {
            const category = classifyImportedWikiCategory(source
                ? { ...source, name: source.name || entry.name, content: content || entry.content }
                : { ...entry, content });
            if (entry.category !== category) {
                entry.category = category;
                reclassifiedWiki++;
            }
        }
    }
    // Repair entries created by earlier Stage 4 builds without touching transcript-derived recaps.
    next.tiers.recaps = next.tiers.recaps.filter(entry => {
        if (!entry?.importedRecordKey || String(entry.type || '').toLowerCase() !== 'event') return true;
        const source = recordsByKey.get(String(entry.importedRecordKey)) || entry;
        const content = normalizeImportedText(source) || entry.content || '';
        const title = normalizeImportedTitle(source, content);
        next.tiers.wiki.push({
            ...entry, name: title, category: 'Event', content,
            date: source.date ?? source.eventDate ?? source.metadata?.date ?? entry.date,
        });
        movedEvents++;
        return false;
    });
    for (const secret of next.tiers.secrets) {
        if (!secret || !isRawImportedId(secret.title)) continue;
        const source = secret.importedRecordKey
            ? recordsByKey.get(String(secret.importedRecordKey)) : null;
        const titleSource = source ? {
            ...source,
            keys: Array.isArray(source.keys) && source.keys.length ? source.keys : [],
        } : {
            keys: secret.keys,
            summary: secret.summary,
        };
        secret.title = normalizeImportedSecretTitle(titleSource, secret.secret || normalizeImportedText(source || {}));
        healedSecrets++;
    }
    const projected = new Set();
    for (const list of Object.values(next.tiers)) {
        for (const entry of Array.isArray(list) ? list : []) {
            if (entry?.importedRecordKey) projected.add(String(entry.importedRecordKey));
        }
    }
    let imported = 0, alreadyProjected = 0, skipped = 0;
    const now = Date.now();
    for (const record of records || []) {
        if (!plainObject(record)) { skipped++; continue; }
        const tier = importedRecordTier(record);
        const content = normalizeImportedText(record);
        if (!tier || (!content && tier !== 'states')) { skipped++; continue; }
        const key = normalizeImportedKey(record);
        if (projected.has(key)) { alreadyProjected++; continue; }
        const title = normalizeImportedTitle(record, content);
        const originalId = record.id === undefined || record.id === null ? '' : String(record.id);
        const common = {
            ...structuredClone(record),
            id: 'nif_' + stableImportHash(key),
            importedRecordKey: key,
            sourceRecordId: originalId,
            source_key: record.source_key ?? record.sourceKey ?? record.metadata?.source_key ?? record.metadata?.sourceEntryId ?? record.metadata?.sourceEntryName ?? null,
            scope: record.scope ?? null,
            evidence: record.evidence ?? record.sourceEvidence ?? null,
            provenance: record.provenance ?? record.metadata?.provenance ?? record.extensions?.scenarioImporter?.sourceEntry ?? record.metadata ?? null,
            msgIndex: 0,
            timestamp: now,
            manualEdited: false,
            status: 'active',
        };
        if (tier === 'wiki') {
            next.tiers.wiki.push({
                ...common, name: title, category: classifyImportedWikiCategory(record),
                aliases: Array.isArray(record.aliases) ? structuredClone(record.aliases) : [],
                keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords)
                    : Array.isArray(record.metadata?.sourceKeys) ? structuredClone(record.metadata.sourceKeys)
                        : Array.isArray(record.attributes?.sourceKeys) ? structuredClone(record.attributes.sourceKeys) : [],
                content, knownBy: Array.isArray(record.knownBy) ? structuredClone(record.knownBy) : [],
                pinned: false,
            });
        } else if (tier === 'pinned') {
            next.tiers.pinned.push({
                ...common, title, content, category: classifyImportedWikiCategory(record) === 'Entity' ? (record.category || 'Canon') : classifyImportedWikiCategory(record),
                pinned: true,
            });
        } else if (tier === 'recaps') {
            // Imported scenario events are reference/timeline knowledge, never transcript recaps.
            const actors = Array.isArray(record.actors) ? structuredClone(record.actors)
                : Array.isArray(record.participants) ? structuredClone(record.participants) : [];
            next.tiers.wiki.push({ ...common, name: title, category: 'Event', content,
                aliases: Array.isArray(record.aliases) ? structuredClone(record.aliases) : [],
                keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords) : [],
                actors, pinned: false });
        } else if (tier === 'states') {
            const attrs = plainObject(record.attributes) ? record.attributes : {};
            const subject = record.subjectName || record.characterName || entityNames.get(String(record.subjectId || ''))
                || attrs.character || attrs.name || record.subject || title;
            const stateType = String(record.stateType || record.metadata?.stateType || '').toLowerCase();
            const stateValue = String(record.value ?? content ?? '');
            const stateFieldValue = field => record[field] ?? attrs[field] ?? (stateType === field ? stateValue : '');
            next.tiers.states.push({
                ...common, character: String(subject), location: stateFieldValue('location'),
                mood: stateFieldValue('mood'), status: record.state ?? stateFieldValue('status'),
                inventory: stateFieldValue('inventory'), relationships: stateFieldValue('relationships'),
                goals: stateFieldValue('goals'), content,
            });
        } else if (tier === 'secrets') {
            next.tiers.secrets.push({
                ...common, title, secret: content,
                knownBy: Array.isArray(record.knownBy) ? structuredClone(record.knownBy) : [],
                unknownTo: Array.isArray(record.unknownTo) ? structuredClone(record.unknownTo) : [],
                severity: record.severity || 'medium', keywords: Array.isArray(record.keywords) ? structuredClone(record.keywords) : [],
                suspectedBy: [], falseBeliefs: [], hidingFrom: [],
            });
        }
        projected.add(key);
        imported++;
    }
    return { memory: next, imported, alreadyProjected, skipped, movedEvents, healedSecrets,
        healedWikiTitles, reclassifiedWiki,
        changed: imported > 0 || movedEvents > 0 || healedSecrets > 0 || healedWikiTitles > 0 || reclassifiedWiki > 0 };
}

function normalizeIcaName(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}
export function planImportedIcaAssignments(existingCharacters, assets) {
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
