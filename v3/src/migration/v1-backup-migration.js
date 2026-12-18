import { createMemoryDocument, createMemoryRecord } from '../domain/memory-document.js';
import { createMemoryPackage } from '../application/interchange/memory-package.js';

const KNOWN_TIERS = new Set(['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']);

function packageChecksum(value) {
    const unsigned = { ...value };
    delete unsigned.checksum;
    delete unsigned.warnings;
    let hash = 2166136261;
    const text = JSON.stringify(unsigned);
    for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(16).padStart(8, '0');
}
function isObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}
function stableId(prefix, value) {
    let hash = 0x811c9dc5;
    const text = JSON.stringify(value);
    for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
    return prefix + '_' + (hash >>> 0).toString(36);
}
function strings(value) {
    const values = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[,;\n]/) : []);
    return [...new Set(values.map(item => String(item ?? '').trim()).filter(Boolean))];
}

/** Normalize supported V1 backup envelopes while retaining the complete source object. */
export function normalizeV1BackupSnapshot(input) {
    if (!isObject(input)) return null;
    let root = input;
    for (let depth = 0; depth < 4; depth += 1) {
        if (isObject(root.snapshot)) root = root.snapshot;
        else if (isObject(root.backup) && !root.chatMemory) root = root.backup;
        else if (isObject(root.payload) && !root.chatMemory) root = root.payload;
        else if (isObject(root.data) && !root.chatMemory) root = root.data;
        else break;
    }
    const legacyMetadataKey = ['chat', 'metadata'].join('_');
    const metadata = isObject(root.chatMetadata) ? root.chatMetadata : (isObject(root[legacyMetadataKey]) ? root[legacyMetadataKey] : {});
    const settingsRoot = isObject(root.extensionSettings) ? root.extensionSettings : (isObject(root.extension_settings) ? root.extension_settings : {});
    const chatMemory = isObject(root.chatMemory) ? root.chatMemory : (isObject(root.chat_memory) ? root.chat_memory
        : (isObject(metadata.nexusMemory) ? metadata.nexusMemory : (isObject(root.nexusMemory?.tiers) ? root.nexusMemory : (isObject(root.tiers) ? { tiers: root.tiers, checkpoints: root.checkpoints } : null))));
    const wkwData = isObject(root.wkwData) ? root.wkwData : (isObject(root.whoKnowsWhat) ? root.whoKnowsWhat : (isObject(metadata.whoKnowsWhat) ? metadata.whoKnowsWhat : null));
    const settings = isObject(root.v1Settings) ? root.v1Settings : (isObject(settingsRoot.nexusMemory) ? settingsRoot.nexusMemory : (isObject(root.settings) ? root.settings : {}));
    const wkwSettings = isObject(root.wkwSettings) ? root.wkwSettings : (isObject(settingsRoot.whoKnowsWhat) ? settingsRoot.whoKnowsWhat : {});
    const inlineAvatars = isObject(root.inlineAvatars) ? root.inlineAvatars : (isObject(settingsRoot.nexusMemoryInlineAvatars) ? settingsRoot.nexusMemoryInlineAvatars : {});
    const lorebook = isObject(root.lorebook) ? root.lorebook : (isObject(settings.lorebook) ? settings.lorebook : {});
    if (!chatMemory && !wkwData && !isObject(root.v1Settings) && !isObject(settingsRoot.nexusMemory) && !isObject(root.wkwSettings) && !isObject(settingsRoot.whoKnowsWhat) && !isObject(root.inlineAvatars) && !isObject(settingsRoot.nexusMemoryInlineAvatars)) return null;
    return {
        chatId: String(root.chatId || metadata.chatId || ''),
        chatMemory: chatMemory ? clone(chatMemory) : { tiers: {} },
        wkwData: wkwData ? clone(wkwData) : { items: [] },
        settings: clone(settings), wkwSettings: clone(wkwSettings),
        inlineAvatars: clone(inlineAvatars), lorebook: clone(lorebook),
        raw: clone(input),
    };
}

function makeEvidence(entry, tier, index, content) {
    const supplied = isObject(entry.evidence) ? entry.evidence : {};
    const allowed = new Set(['direct_statement', 'observed_event', 'inference', 'speculation', 'rumour', 'user_confirmed_canon']);
    return [{
        kind: allowed.has(supplied.kind) ? supplied.kind : 'direct_statement',
        messageId: String(supplied.messageId || (entry.msgIndex != null ? 'v1:msg:' + entry.msgIndex : 'v1:' + tier + ':' + index)),
        excerpt: String(supplied.excerpt ?? content ?? '').slice(0, 2000),
        confidence: Number.isFinite(supplied.confidence) ? supplied.confidence : 0.8,
        custom: !allowed.has(supplied.kind),
        metadata: { migratedFromV1: true, tier, ...(isObject(supplied.metadata) ? clone(supplied.metadata) : {}) },
    }];
}

function tierType(tier) {
    return ({ wiki: 'entity', states: 'state', secrets: 'knowledge_claim', pinned: 'fact', recaps: 'recap', chapters: 'chapter' })[tier] || null;
}

function mapLegacyEntry(tier, entry, index, scope, now) {
    const type = tierType(tier);
    if (!type || !isObject(entry)) return null;
    const title = String(entry.title ?? entry.name ?? entry.character ?? tier + ' ' + (index + 1)).trim();
    const content = entry.content ?? entry.description ?? entry.secret ?? entry.summary ?? entry.fact ?? '';
    const fact = String(entry.secret ?? entry.fact ?? content ?? title);
    const knownBy = strings(entry.knownBy);
    const notKnownBy = strings(entry.unknownTo);
    const knowledge = {
        visibility: knownBy.length ? 'character-specific' : 'unknown',
        knownBy, notKnownBy, evidenceIds: [],
    };
    const timestamp = Number.isFinite(Date.parse(entry.timestamp)) ? Date.parse(entry.timestamp) : now;
    const metadata = {
        migratedFromV1: true, legacyTier: tier, legacyId: entry.id ?? null,
        category: entry.category ?? null, msgIndex: Number.isInteger(entry.msgIndex) ? entry.msgIndex : null,
        timestamp: entry.timestamp ?? null, legacyEntry: clone(entry),
    };
    const extensions = {
        v1: { tier, legacyEntry: clone(entry), migratedFromV1: true },
        ...(tier === 'secrets' ? { wkw: {
            fact, knownBy, unknownTo: notKnownBy, suspectedBy: strings(entry.suspectedBy),
            hidingFrom: strings(entry.hidingFrom), falseBeliefs: clone(entry.falseBeliefs || []),
            knowledgeCategory: entry.knowledgeCategory || (entry.severity ? 'secret:' + entry.severity : 'v1_migrated'),
            acquisitionMethod: entry.acquisitionMethod || 'v1_migration',
        } } : {}),
    };
    return createMemoryRecord({
        id: String(entry.id || stableId('v1_' + tier, { title, content, index })),
        type, title, content: type === 'knowledge_claim' ? { fact, wkw: extensions.wkw } : content,
        sourceEvidence: makeEvidence(entry, tier, index, content || title),
        confidence: Number.isFinite(entry.confidence) ? entry.confidence : 0.8,
        lifecycle: ['active','superseded','disproved','expired','archived','quarantined'].includes(entry.status) ? entry.status : 'active',
        knowledge, protection: { pinned: entry.pinned === true || tier === 'pinned', manual: entry.manualEdited === true, lockedFields: [] },
        revision: Number.isSafeInteger(entry.revision) && entry.revision > 0 ? entry.revision : 1,
        createdAt: timestamp, updatedAt: timestamp, metadata, extensions,
    }, scope);
}

/** Convert a V1 backup into a standard portable Next package, retaining unmapped data losslessly. */
export function createMemoryPackageFromV1Backup(input, {
    scope = { kind: 'chat', id: 'default' }, now = Date.now(), sourceLabel = 'V1 backup',
} = {}) {
    const snapshot = normalizeV1BackupSnapshot(input);
    if (!snapshot) throw new TypeError('Unsupported V1 backup format');
    const document = createMemoryDocument(scope, { now: () => now });
    const mapping = [];
    const unmappedTiers = {};
    const tiers = isObject(snapshot.chatMemory.tiers) ? snapshot.chatMemory.tiers : {};
    for (const [tier, entries] of Object.entries(tiers)) {
        if (!Array.isArray(entries) || !KNOWN_TIERS.has(tier)) {
            unmappedTiers[tier] = clone(entries);
            mapping.push({ tier, index: null, recordId: null, preserved: true });
            continue;
        }
        entries.forEach((entry, index) => {
            const record = mapLegacyEntry(tier, entry, index, document.scope, now);
            if (record) {
                document.records.push(record);
                mapping.push({ tier, index, legacyId: entry.id ?? null, recordId: record.id, type: record.type });
            } else mapping.push({ tier, index, recordId: null, preserved: true });
        });
    }
    const wkwItems = Array.isArray(snapshot.wkwData.items) ? snapshot.wkwData.items : [];
    wkwItems.forEach((item, index) => {
        if (!isObject(item) || !String(item.fact || '').trim()) {
            mapping.push({ tier: 'wkw', index, recordId: null, preserved: true });
            return;
        }
        const record = mapLegacyEntry('secrets', { ...item, secret: item.fact }, index, document.scope, now);
        record.id = String(item.id || stableId('v1_wkw', { fact: item.fact, index }));
        record.metadata.legacyTier = 'wkw';
        record.extensions.v1.tier = 'wkw';
        record.extensions.wkw = { ...(record.extensions.wkw || {}), fact: String(item.fact), knownBy: strings(item.knownBy), unknownTo: strings(item.unknownTo), suspectedBy: strings(item.suspectedBy), hidingFrom: strings(item.hidingFrom), falseBeliefs: clone(item.falseBeliefs || []), acquisitionMethod: item.acquisitionMethod || 'v1_migration' };
        record.content = { fact: String(item.fact), wkw: clone(record.extensions.wkw) };
        document.records.push(record);
        mapping.push({ tier: 'wkw', index, legacyId: item.id ?? null, recordId: record.id, type: record.type });
    });
    const rawCheckpoints = Array.isArray(snapshot.chatMemory.checkpoints) ? snapshot.chatMemory.checkpoints : [];
    const checkpoints = [];
    const invalidCheckpoints = [];
    rawCheckpoints.forEach((checkpoint, index) => {
        const valid = isObject(checkpoint)
            && (checkpoint.tiers === undefined || (isObject(checkpoint.tiers) && Object.values(checkpoint.tiers).every(Array.isArray)))
            && (checkpoint.lastProcessedMsgIdx == null || Number.isFinite(checkpoint.lastProcessedMsgIdx));
        if (valid) checkpoints.push(clone(checkpoint));
        else invalidCheckpoints.push({ index, checkpoint: clone(checkpoint), reason: 'Malformed V1 checkpoint preserved in raw snapshot' });
    });
    document.extensions.v1Migration = {
        sourceFormat: 'v1-legacy-backup', migratedAt: now, sourceHash: stableId('src', snapshot.raw),
        mapping, unmappedTiers, invalidCheckpoints, raw: clone(snapshot.raw),
        settings: clone(snapshot.settings), wkwSettings: clone(snapshot.wkwSettings),
        inlineAvatars: clone(snapshot.inlineAvatars), lorebook: clone(snapshot.lorebook),
    };
    document.metadata.v1Migration = { sourceFormat: 'v1-legacy-backup', sourceChatId: snapshot.chatId, mappedEntryCount: mapping.filter(x => x.recordId).length, preservedEntryCount: mapping.filter(x => !x.recordId).length };
    const pkg = createMemoryPackage(document, { sourceLabel });
    pkg.payload.v1Migration = {
        ...clone(document.extensions.v1Migration),
        checkpoints, settings: clone(snapshot.settings), wkwSettings: clone(snapshot.wkwSettings),
        inlineAvatars: clone(snapshot.inlineAvatars), lorebook: clone(snapshot.lorebook),
    };
    pkg.checksum = packageChecksum(pkg);
    return pkg;
}

export const v1MigrationInternals = Object.freeze({ mapLegacyEntry, tierType, makeEvidence });
