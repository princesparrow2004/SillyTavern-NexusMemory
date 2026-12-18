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
    const cleanExplicit = stripIcaOwnerPrefix(explicit);
    const target = normalizeName(cleanExplicit);
    if (target) {
        const exact = candidates.filter(item => item.keys.includes(target));
        if (exact.length === 1) return { name: exact[0].name, key: exact[0].key, reason: 'manifest-owner' };
        if (exact.length > 1) return { name: null, key: null, reason: 'ambiguous-manifest-owner' };
        return { name: displayName(cleanExplicit), key: target, reason: 'manifest-owner-unmatched' };
    }
    let stem = normalizePath(path).split('/').pop() || '';
    stem = stem.replace(/\.[^.]+$/, '');
    stem = stripIcaOwnerPrefix(stem);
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
export function inferImportedSecretKnownBy(record, secretText = '', ownerCharacter = '') {
    const names = [];
    const add = value => {
        const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]|\s+and\s+/i) : [];
        for (const item of values) {
            const clean = String(item || '').replace(/^\s*(?:and|or)\s+/i, '').trim().replace(/[.;]+$/, '');
            if (clean && clean.length <= 100 && !/^(?:none|unknown|nobody|everyone|the reader|the narrator)$/i.test(clean)) names.push(clean);
        }
    };
    add(ownerCharacter || record?.ownerCharacter || record?.characterName || record?.subjectName
        || record?.subject || record?.owner || record?.character);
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
        const key = normalizeName(name);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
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
export function isNonLoreCardMetadata(record, content = normalizeImportedText(record)) {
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
    return /^(?:character|characters|npc|npcs|person|people|individual|protagonist|antagonist)$/.test(sourceCategory)
        || explicitProfile;
}
const WIKI_CATEGORY_SET = new Set([
    'Entity', 'Location', 'Event', 'Faction', 'Rule', 'Schedule & Routine',
    'Culture & Customs', 'Relationship', 'Item & Artifact', 'History',
    'Worldbuilding', 'Magic & Tech',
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
    };
    return exact[source] || '';
}
export function classifyImportedWikiCategory(record) {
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
export function normalizeImportedTitle(record, content) {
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
export function projectImportedRecords(memory, records) {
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
    const secretKeys = new Set(next.tiers.secrets.map(e => String(e?.importedRecordKey || '')));
    for (const entry of [...next.tiers.wiki]) {
        if (!plainObject(entry)) continue;
        const source = sourceFor(entry);
        const original = normalizeImportedText(source || entry) || String(entry.content || '');
        const { main, sections } = splitStructuredSections(original);
        const relationships = sectionValue(sections, ['RELATIONSHIPS', 'CONNECTIONS']);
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
            const cleanBiography = original.split(/『\s*(?:RELATIONSHIPS|CONNECTIONS|SECRETS)\s*』/u)[0].trim() || (profileSection ? '『PROFILE』\n' + profileSection : main);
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
                        knownBy: inferImportedSecretKnownBy(source || entry, secretText, source?.name || entry.name || ''),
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
        const inferred = inferImportedSecretKnownBy(source || secret, secretText, owner);
        const prior = Array.isArray(secret.knownBy) ? secret.knownBy : [];
        const mergedKnownBy = [...new Map([...prior, ...inferred].map(name => [normalizeName(name), name])).values()];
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
                    content: undefined, ownerCharacter: characterName, knownBy: inferImportedSecretKnownBy(source || state, secretText, characterName),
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
        const secretText = character ? sectionValue(sections, ['SECRETS']) : '';
        const profileSection = sectionValue(sections, ['PROFILE', 'APPEARANCE', 'BIOGRAPHY']);
        const content = character ? originalContent.split(/『\s*(?:RELATIONSHIPS|CONNECTIONS|SECRETS)\s*』/u)[0].trim() : originalContent;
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
            if (secretText) next.tiers.secrets.push({ ...common, id: common.id + '_secrets', importedRecordKey: key + ':secrets',
                title: normalizeImportedSecretTitle({ name: record.name }, secretText), secret: secretText, content: undefined,
                ownerCharacter: String(record.name || title),
                knownBy: inferImportedSecretKnownBy(record, secretText, record.name || title),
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
            const key = normalizeName(clean);
            if (!clean || !key || seen.has(key)) continue;
            seen.add(key);
            parts.push(clean);
        }
        return parts.join('\n\n');
    };
    const mergeArray = (left, right) => {
        const result = Array.isArray(left) ? [...left] : [];
        const seen = new Set(result.map(value => normalizeName(value)));
        for (const value of Array.isArray(right) ? right : []) {
            const key = normalizeName(value);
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
        const identity = normalizeName(rawName);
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
        const seen = new Set(values.map(value => normalizeName(value)));
        for (const value of Array.isArray(right) ? right : []) {
            const key = normalizeName(value);
            if (key && !seen.has(key)) { values.push(value); seen.add(key); }
        }
        return values;
    };
    const contentKey = entry => normalizeName(entry?.content || '');
    const titleKey = entry => normalizeName(entry?.name || entry?.title || '');
    const tokens = value => new Set(normalizeName(value).split(' ').filter(token => token.length > 2));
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
export function pruneIcaSecondaryCharacterEntries(characters) {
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
