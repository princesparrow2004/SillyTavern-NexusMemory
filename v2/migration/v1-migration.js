import { ErrorCodes, NexusError } from '../core/errors.js';
import { applyV1SettingsToConfig } from './v1-settings.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';
import { LIFECYCLE_STATES } from '../domain/canonical/constants.js';
import {
    createCanonicalDocument,
    createRecord,
    normalizeCanonicalDocument,
    stableId,
    validateCanonicalDocument,
} from '../domain/canonical/model.js';
import { buildEvidence, hashContent } from '../ingestion/evidence.js';
import { getRecordStoryScope } from '../reconciliation/story-isolation.js';
import { exportNif, importNif, previewNifImport, validateNif } from '../interchange/nif.js';

const KNOWN_TIERS = new Set(['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']);
/** Normalize supported legacy v1 backup envelopes without discarding their original fields. */
export function normalizeV1BackupSnapshot(input) {
    if (!isPlainObject(input)) return null;
    if (input.sourceFormat === 'v1-legacy-backup' && isPlainObject(input.sourceBackup)) return deepClone(input);
    const isDirectSnapshot = isPlainObject(input.chatMemory)
        && ['settings', 'wkwData', 'wkwSettings', 'inlineAvatars'].some(key => Object.prototype.hasOwnProperty.call(input, key))
        && !input.chatMetadata && !input.chat_metadata && !input.extensionSettings && !input.extension_settings && !input.backup && !input.payload && !input.data;
    if (isDirectSnapshot) return deepClone(input);
    let root = input;
    for (let depth = 0; depth < 3; depth++) {
        if (isPlainObject(root.snapshot)) { root = root.snapshot; continue; }
        if (isPlainObject(root.backup) && !root.chatMemory && !root.nexusMemory) { root = root.backup; continue; }
        if (isPlainObject(root.payload) && !root.chatMemory && !root.nexusMemory) { root = root.payload; continue; }
        if (isPlainObject(root.data) && !root.chatMemory && !root.nexusMemory) { root = root.data; continue; }
        break;
    }
    const metadata = isPlainObject(root.chatMetadata) ? root.chatMetadata : (isPlainObject(root.chat_metadata) ? root.chat_metadata : {});
    const ext = isPlainObject(root.extensionSettings) ? root.extensionSettings : (isPlainObject(root.extension_settings) ? root.extension_settings : {});
    const directNexus = isPlainObject(root.nexusMemory) ? root.nexusMemory : null;
    const metaNexus = isPlainObject(metadata.nexusMemory) ? metadata.nexusMemory : null;
    const wkwData = isPlainObject(root.wkwData) ? root.wkwData : (isPlainObject(root.whoKnowsWhat) ? root.whoKnowsWhat : (isPlainObject(metadata.whoKnowsWhat) ? metadata.whoKnowsWhat : null));
    const chatMemory = isPlainObject(root.chatMemory) ? root.chatMemory : (isPlainObject(root.chat_memory) ? root.chat_memory : (metaNexus || (isPlainObject(directNexus?.tiers) ? directNexus : (isPlainObject(root.tiers) ? { ...deepClone(root), tiers: deepClone(root.tiers) } : null))));
    const settings = isPlainObject(root.v1Settings) ? root.v1Settings : (isPlainObject(ext.nexusMemory) ? ext.nexusMemory : (isPlainObject(root.settings) && (chatMemory || wkwData || root.inlineAvatars) ? root.settings : (directNexus && !isPlainObject(directNexus.tiers) ? directNexus : null)));
    const wkwSettings = isPlainObject(root.wkwSettings) ? root.wkwSettings : (isPlainObject(ext.whoKnowsWhat) ? ext.whoKnowsWhat : null);
    const inlineAvatars = isPlainObject(root.inlineAvatars) ? root.inlineAvatars : (isPlainObject(ext.nexusMemoryInlineAvatars) ? ext.nexusMemoryInlineAvatars : null);
    const lorebook = isPlainObject(root.lorebook) ? root.lorebook : (isPlainObject(settings?.lorebook) ? settings.lorebook : null);
    const valid = Boolean((isPlainObject(chatMemory) && isPlainObject(chatMemory.tiers)) || (isPlainObject(wkwData) && Array.isArray(wkwData.items)) || settings || wkwSettings || inlineAvatars);
    if (!valid) return null;
    return { chatId: String(root.chatId || metadata.chatId || ''), settings: settings ? deepClone(settings) : null, chatMemory: chatMemory ? deepClone(chatMemory) : null, wkwData: wkwData ? deepClone(wkwData) : null, wkwSettings: wkwSettings ? deepClone(wkwSettings) : null, inlineAvatars: inlineAvatars ? deepClone(inlineAvatars) : null, lorebook: lorebook ? deepClone(lorebook) : null, sourceBackup: deepClone(input), sourceFormat: 'v1-legacy-backup' };
}

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function hashString(input) {
    let hash = 0x811c9dc5;
    const text = String(input);
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

function normalizeName(name) {
    return String(name ?? '').trim().toLowerCase();
}

function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

function toStringArray(value) {
    if (Array.isArray(value)) return uniqueStrings(value);
    if (typeof value === 'string') return uniqueStrings(value.split(/[,;\n]/));
    return [];
}

function mapEntityType(category, name) {
    const text = `${category || ''} ${name || ''}`.toLowerCase();
    if (/location|place|city|town|region|realm|gate|forest|mountain|building|room|hall|castle|village|island|kingdom/.test(text)) return 'location';
    if (/character|person|npc|hero|villain|protagonist|antagonist|companion/.test(text)) return 'character';
    if (/organi[sz]ation|faction|guild|group|order|clan|house|empire|company|team|council/.test(text)) return 'organisation';
    if (/item|weapon|artifact|artefact|relic|object|armor|armour|potion|tool|key|sword/.test(text)) return 'item';
    if (/creature|beast|monster|animal|dragon|wolf|spirit|demon/.test(text)) return 'creature';
    if (/event|battle|war|festival|ceremony|ritual/.test(text)) return 'event';
    if (/system|magic|power|ability|mechanic|rule/.test(text)) return 'system';
    if (/concept|idea|belief|religion|philosophy|lore|legend/.test(text)) return 'concept';
    return 'custom';
}

function mapLifecycleStatus(status) {
    return LIFECYCLE_STATES.includes(status) ? status : 'active';
}

function mapProtection(entry, { secret = false } = {}) {
    const pinned = Boolean(entry?.pinned);
    const manualEdited = Boolean(entry?.manualEdited);
    const level = secret ? 'secret' : (pinned ? 'canon' : (manualEdited ? 'locked' : 'none'));
    return {
        level,
        locked: manualEdited,
        pinned,
        manual: manualEdited,
        metadata: {
            migratedFromV1: true,
            v1Pinned: pinned,
            v1ManualEdited: manualEdited,
            v1Status: entry?.status ?? null,
            v1Category: entry?.category ?? null,
        },
    };
}

function makeRecordId(usedIds, preferred, type, key) {
    let id = typeof preferred === 'string' && preferred.trim() ? preferred.trim() : null;
    if (!id || usedIds.has(id)) id = stableId(type, key);
    let candidate = id;
    let counter = 2;
    while (usedIds.has(candidate)) {
        candidate = `${id}_${counter++}`;
    }
    usedIds.add(candidate);
    return candidate;
}

function normalizeFalseBeliefs(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    for (const item of list) {
        if (isPlainObject(item)) {
            const character = String(item.character || item.characterName || '').trim();
            const belief = String(item.belief || item.falseBelief || '').trim();
            if (character || belief) out.push({ ...deepClone(item), character, belief });
        } else if (typeof item === 'string' && item.trim()) {
            const idx = item.indexOf(':');
            if (idx > 0) out.push({ character: item.slice(0, idx).trim(), belief: item.slice(idx + 1).trim() });
            else out.push({ character: item.trim(), belief: '' });
        }
    }
    return out;
}

function legacyEvidence(entry, { tier, id, content, chatId, now }) {
    if (isPlainObject(entry?.evidence)) {
        const raw = deepClone(entry.evidence);
        const out = {
            ...raw,
            kind: typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind : 'direct_statement',
            ref: raw.ref || `v1:${tier}:${id}`,
            messageId: raw.messageId ?? `v1:${tier}:${id}`,
            excerpt: raw.excerpt ?? String(content ?? '').slice(0, 500),
            confidence: Number.isFinite(raw.confidence) ? raw.confidence : 0.8,
            metadata: isPlainObject(raw.metadata) ? deepClone(raw.metadata) : { migratedFromV1: true, tier },
        };
        if (!Number.isInteger(out.messageIndex)) delete out.messageIndex;
        return out;
    }
    const evidence = buildEvidence({
        kind: 'direct_statement',
        messageId: `v1:${tier}:${id}`,
        messageIndex: Number.isInteger(entry?.msgIndex) ? entry.msgIndex : null,
        chatId,
        speaker: 'v1',
        timestamp: entry?.timestamp ?? null,
        excerpt: String(content ?? '').slice(0, 500),
        confidence: 0.8,
        messageRevision: 1,
        contentHash: hashContent(String(content ?? '')),
    });
    if (!Number.isInteger(evidence.messageIndex)) delete evidence.messageIndex;
    return evidence;
}

function legacyExtension(entry, tier, extra = {}) {
    return {
        tier,
        legacyEntry: deepClone(entry),
        legacyId: entry?.id ?? null,
        migratedFromV1: true,
        ...extra,
    };
}

function ensureCharacterEntity(context, name, evidence) {
    const clean = String(name ?? '').trim();
    if (!clean) return null;
    const { doc, identity, chatId, storyId, now, usedIds, createdEntities } = context;
    if (identity && typeof identity.resolveMention === 'function') {
        try {
            const resolved = identity.resolveMention(doc, clean);
            if (resolved.status === 'resolved') return resolved.entityId;
        } catch {
            /* fall through to name lookup */
        }
    }
    const lower = normalizeName(clean);
    const existing = doc.records.find(record => record?.type === 'entity'
        && (normalizeName(record.name) === lower || (Array.isArray(record.aliases) && record.aliases.some(alias => normalizeName(alias) === lower))));
    if (existing) return existing.id;
    const id = makeRecordId(usedIds, null, 'entity', `v1:character:${lower}`);
    const record = createRecord('entity', {
        id,
        name: clean,
        entityType: 'character',
        aliases: [],
        titles: [],
        pronouns: [],
        references: [],
        classification: { source: 'migration', confidence: 0.7, label: 'character', metadata: { migratedFromV1: true } },
        description: '',
        attributes: {},
        scope: { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false, migratedFromV1: true } },
        sourceEvidence: [evidence],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: { migratedFromV1: true, createdBy: 'v1-migration', legacyCharacterName: clean },
        extensions: { v1: { migrated: true, character: true, legacyName: clean } },
    }, { now });
    doc.records.push(record);
    createdEntities.add(id);
    return id;
}

function buildKnowledgeWkw(entry, context, evidence) {
    const { doc, chatId, storyId, now } = context;
    const fact = String(entry.fact ?? entry.secret ?? entry.content ?? entry.title ?? '').trim();
    const knownBy = toStringArray(entry.knownBy);
    const unknownTo = toStringArray(entry.unknownTo);
    const suspectedBy = toStringArray(entry.suspectedBy);
    const hidingFrom = toStringArray(entry.hidingFrom);
    const falseBeliefs = normalizeFalseBeliefs(entry.falseBeliefs);
    const knownByIds = [];
    const unknownToIds = [];
    const suspectedByIds = [];
    const hidingFromIds = [];
    const characterStates = {};
    const iso = isoNow(now);
    const evidenceRefs = [evidence.ref || `v1:${evidence.messageId}`].filter(Boolean);
    const ensureState = (name, patch) => {
        const entityId = ensureCharacterEntity(context, name, evidence);
        const key = entityId || normalizeName(name);
        const existing = isPlainObject(characterStates[key]) ? characterStates[key] : {};
        characterStates[key] = {
            ...existing,
            characterId: entityId || existing.characterId || null,
            characterName: name,
            knows: false,
            believes: false,
            suspects: false,
            doesNotKnow: false,
            misunderstands: false,
            conceals: false,
            falseBeliefs: [],
            knownAspects: [],
            unknownAspects: [],
            partial: false,
            acquisition: {
                method: entry.acquisitionMethod || 'v1_migration',
                context: { migratedFromV1: true },
                source: evidenceRefs,
                storyTime: null,
                recordedAt: iso,
                timestamp: iso,
                confidence: 0.8,
            },
            evidenceRefs,
            confidence: 0.8,
            lastUpdatedAt: iso,
            history: [],
            ...existing,
            ...patch,
        };
        return entityId;
    };
    for (const name of knownBy) {
        const id = ensureState(name, { knows: true, doesNotKnow: false });
        if (id) knownByIds.push(id);
    }
    for (const name of unknownTo) {
        const id = ensureState(name, { knows: false, doesNotKnow: true });
        if (id) unknownToIds.push(id);
    }
    for (const name of suspectedBy) {
        const id = ensureState(name, { suspects: true });
        if (id) suspectedByIds.push(id);
    }
    for (const name of hidingFrom) {
        const id = ensureState(name, { conceals: true, concealment: { concealing: true, reason: 'v1 hidingFrom', context: { migratedFromV1: true }, evidenceRefs, recordedAt: iso } });
        if (id) hidingFromIds.push(id);
    }
    for (const belief of falseBeliefs) {
        const name = belief.character || belief.characterName || '';
        if (!name) continue;
        const id = ensureState(name, {
            believes: true,
            misunderstands: true,
            falseBeliefs: [{ belief: belief.belief || '', recordedAt: iso, evidenceRefs, context: { migratedFromV1: true } }],
        });
        if (id) knownByIds.push(id);
    }
    return {
        fact,
        normalizedFact: normalizeName(fact),
        knownBy,
        unknownTo,
        suspectedBy,
        falseBeliefs,
        hidingFrom,
        knownByIds: uniqueStrings(knownByIds),
        unknownToIds: uniqueStrings(unknownToIds),
        suspectedByIds: uniqueStrings(suspectedByIds),
        hidingFromIds: uniqueStrings(hidingFromIds),
        characterStates,
        knowledgeCategory: entry.knowledgeCategory || (entry.severity ? `secret:${entry.severity}` : 'v1_migrated'),
        acquisitionMethod: entry.acquisitionMethod || 'v1_migration',
        manualEdited: Boolean(entry.manualEdited),
        status: entry.status || 'active',
        updateCount: Array.isArray(entry.revisions) ? entry.revisions.length : 0,
        lastUpdatedAt: iso,
        sourceMessageIds: uniqueStrings([entry.msgIndex !== undefined && entry.msgIndex !== null ? `v1:msg:${entry.msgIndex}` : null].filter(Boolean)),
        publicStatus: 'private',
        disclosureHistory: [],
    };
}

function findKnowledgeByFact(doc, fact) {
    const normalized = normalizeName(fact);
    if (!normalized) return null;
    return doc.records.find(record => record?.type === 'knowledge_claim'
        && normalizeName(record.extensions?.wkw?.fact || record.claim || '') === normalized) || null;
}

function mergeKnowledgeIntoExisting(existing, wkw, legacyEntry, tier) {
    const current = isPlainObject(existing.extensions?.wkw) ? deepClone(existing.extensions.wkw) : {};
    const merged = {
        ...current,
        ...wkw,
        knownBy: uniqueStrings([...(current.knownBy || []), ...(wkw.knownBy || [])]),
        unknownTo: uniqueStrings([...(current.unknownTo || []), ...(wkw.unknownTo || [])]).filter(name => !uniqueStrings([...(current.knownBy || []), ...(wkw.knownBy || [])]).some(known => normalizeName(known) === normalizeName(name))),
        suspectedBy: uniqueStrings([...(current.suspectedBy || []), ...(wkw.suspectedBy || [])]),
        hidingFrom: uniqueStrings([...(current.hidingFrom || []), ...(wkw.hidingFrom || [])]),
        knownByIds: uniqueStrings([...(current.knownByIds || []), ...(wkw.knownByIds || [])]),
        unknownToIds: uniqueStrings([...(current.unknownToIds || []), ...(wkw.unknownToIds || [])]),
        suspectedByIds: uniqueStrings([...(current.suspectedByIds || []), ...(wkw.suspectedByIds || [])]),
        hidingFromIds: uniqueStrings([...(current.hidingFromIds || []), ...(wkw.hidingFromIds || [])]),
        characterStates: { ...(isPlainObject(current.characterStates) ? current.characterStates : {}), ...(isPlainObject(wkw.characterStates) ? wkw.characterStates : {}) },
        falseBeliefs: [...(Array.isArray(current.falseBeliefs) ? current.falseBeliefs : []), ...(Array.isArray(wkw.falseBeliefs) ? wkw.falseBeliefs : [])],
    };
    const v1 = isPlainObject(existing.extensions?.v1) ? deepClone(existing.extensions.v1) : {};
    const additional = Array.isArray(v1.additionalLegacyEntries) ? [...v1.additionalLegacyEntries] : [];
    additional.push({ tier, legacyEntry: deepClone(legacyEntry) });
    return {
        ...existing,
        extensions: {
            ...(isPlainObject(existing.extensions) ? existing.extensions : {}),
            wkw: merged,
            v1: { ...v1, additionalLegacyEntries: additional },
        },
    };
}

function mapTierEntry(tier, entry, index, context) {
    const { doc, chatId, storyId, now, usedIds, mapping, warnings } = context;
    const content = String(entry.content ?? entry.description ?? entry.secret ?? entry.summary ?? '').trim();
    const title = String(entry.title ?? entry.name ?? entry.character ?? `${tier} ${index + 1}`).trim();
    const legacyId = entry.id ?? null;
    const evidence = legacyEvidence(entry, { tier, id: legacyId ?? `${tier}_${index}`, content: content || title, chatId, now });
    const scope = { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false, migratedFromV1: true } };
    const baseMetadata = {
        migratedFromV1: true,
        legacyTier: tier,
        legacyId,
        msgIndex: Number.isInteger(entry.msgIndex) ? entry.msgIndex : null,
        timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : null,
    };
    const epistemic = { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] };
    if (tier === 'wiki') {
        const name = title || `Wiki ${index + 1}`;
        const id = makeRecordId(usedIds, legacyId, 'entity', `v1:wiki:${normalizeName(name)}:${index}`);
        const entityType = mapEntityType(entry.category, name);
        const record = createRecord('entity', {
            id,
            name,
            entityType,
            aliases: toStringArray(entry.aliases),
            titles: toStringArray(entry.titles),
            pronouns: toStringArray(entry.pronouns),
            references: toStringArray(entry.references),
            classification: { source: 'migration', confidence: 0.7, label: entry.category || entityType, metadata: { migratedFromV1: true, v1Category: entry.category ?? null } },
            description: content,
            attributes: { ...(isPlainObject(entry.attributes) ? deepClone(entry.attributes) : {}), keywords: toStringArray(entry.keywords), category: entry.category ?? null },
            scope,
            sourceEvidence: [evidence],
            confidence: 0.8,
            lifecycle: { status: mapLifecycleStatus(entry.status) },
            protection: mapProtection(entry),
            revision: { number: 1 },
            metadata: baseMetadata,
            extensions: { v1: legacyExtension(entry, tier), epistemic },
        }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: 'entity' });
        return record;
    }
    if (tier === 'states') {
        const character = String(entry.character ?? entry.name ?? 'Unknown').trim() || 'Unknown';
        const subjectId = ensureCharacterEntity(context, character, evidence);
        const id = makeRecordId(usedIds, legacyId, 'state', `v1:state:${normalizeName(character)}:${index}`);
        const value = {
            mood: entry.mood ?? null,
            status: entry.status ?? null,
            relationships: entry.relationships ?? null,
            content,
        };
        const record = createRecord('state', {
            id,
            subjectId,
            stateType: entry.stateType || 'v1_state',
            value,
            description: content,
            since: entry.since ?? null,
            until: entry.until ?? null,
            scope,
            sourceEvidence: [evidence],
            confidence: 0.8,
            lifecycle: { status: mapLifecycleStatus(entry.status) },
            protection: mapProtection(entry),
            revision: { number: 1 },
            metadata: { ...baseMetadata, character },
            extensions: { v1: legacyExtension(entry, tier), epistemic },
        }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: 'state' });
        return record;
    }
    if (tier === 'secrets') {
        const fact = String(entry.secret ?? entry.content ?? entry.description ?? title).trim() || title;
        const wkw = buildKnowledgeWkw({ ...entry, fact }, context, evidence);
        const existing = findKnowledgeByFact(doc, fact);
        if (existing) {
            const merged = mergeKnowledgeIntoExisting(existing, wkw, entry, tier);
            const idx = doc.records.findIndex(record => record.id === existing.id);
            doc.records[idx] = merged;
            mapping.push({ tier, index, legacyId, recordId: existing.id, type: 'knowledge_claim', merged: true });
            return merged;
        }
        const id = makeRecordId(usedIds, legacyId, 'knowledge_claim', `v1:secret:${normalizeName(title)}:${index}`);
        const record = createRecord('knowledge_claim', {
            id,
            claim: fact,
            subjectId: '',
            holderId: '',
            knowledgeState: wkw.knownBy.length ? 'known' : 'unknown',
            truthStatus: 'unknown',
            relatedRecordIds: [],
            epistemicScope: 'v1_secret',
            scope,
            sourceEvidence: [evidence],
            confidence: 0.8,
            lifecycle: { status: mapLifecycleStatus(entry.status) },
            protection: mapProtection(entry, { secret: true }),
            revision: { number: 1 },
            metadata: { ...baseMetadata, title, keywords: toStringArray(entry.keywords), severity: entry.severity ?? null },
            extensions: { v1: legacyExtension(entry, tier), wkw, epistemic: { kind: 'direct_statement', establishedTruth: false, requiresConfirmation: true, evidenceKinds: ['direct_statement'] } },
        }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: 'knowledge_claim' });
        return record;
    }
    if (tier === 'pinned') {
        const category = String(entry.category || 'Canon');
        const ruleLike = /rule|canon|system|core|important|lorebook/i.test(category);
        const id = makeRecordId(usedIds, legacyId, ruleLike ? 'rule' : 'fact', `v1:pinned:${normalizeName(title)}:${index}`);
        const record = ruleLike
            ? createRecord('rule', {
                id,
                name: title || `Pinned ${index + 1}`,
                description: content,
                ruleType: 'v1_pinned_canon',
                conditions: [],
                effects: [],
                appliesToIds: [],
                enforcement: 'hard',
                exceptions: [],
                scope,
                sourceEvidence: [evidence],
                confidence: 0.9,
                lifecycle: { status: mapLifecycleStatus(entry.status) },
                protection: mapProtection(entry),
                revision: { number: 1 },
                metadata: { ...baseMetadata, title, category },
                extensions: { v1: legacyExtension(entry, tier), epistemic },
            }, { now })
            : createRecord('fact', {
                id,
                statement: content || title,
                subjectId: '',
                predicate: 'pinned_canon',
                value: content,
                qualifiers: { title, category },
                scope,
                sourceEvidence: [evidence],
                confidence: 0.9,
                lifecycle: { status: mapLifecycleStatus(entry.status) },
                protection: mapProtection(entry),
                revision: { number: 1 },
                metadata: { ...baseMetadata, title, category },
                extensions: { v1: legacyExtension(entry, tier), epistemic },
            }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: record.type });
        return record;
    }
    if (tier === 'recaps') {
        const id = makeRecordId(usedIds, legacyId, 'recap', `v1:recap:${normalizeName(title)}:${index}`);
        const msgIndex = Number.isInteger(entry.msgIndex) ? entry.msgIndex : 0;
        const record = createRecord('recap', {
            id,
            title: title || `Recap ${index + 1}`,
            summary: content || title,
            messageRange: { from: msgIndex, to: msgIndex, metadata: { migratedFromV1: true } },
            sourceMessageIds: [],
            actorIds: [],
            eventIds: [],
            factIds: [],
            sequence: Number.isFinite(entry.sequence) ? entry.sequence : index + 1,
            scope,
            sourceEvidence: [evidence],
            confidence: 0.8,
            lifecycle: { status: mapLifecycleStatus(entry.status) },
            protection: mapProtection(entry),
            revision: { number: 1 },
            metadata: baseMetadata,
            extensions: { v1: legacyExtension(entry, tier), epistemic },
        }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: 'recap' });
        return record;
    }
    if (tier === 'chapters') {
        const id = makeRecordId(usedIds, legacyId, 'chapter', `v1:chapter:${normalizeName(title)}:${index}`);
        const msgIndex = Number.isInteger(entry.msgIndex) ? entry.msgIndex : 0;
        const record = createRecord('chapter', {
            id,
            title: title || `Chapter ${entry.chapterNum || index + 1}`,
            summary: content || title,
            recapIds: [],
            eventIds: [],
            sequence: Number.isFinite(entry.chapterNum) ? entry.chapterNum : (Number.isFinite(entry.sequence) ? entry.sequence : index + 1),
            tags: toStringArray(entry.tags),
            messageRange: { from: msgIndex, to: msgIndex, metadata: { migratedFromV1: true } },
            scope,
            sourceEvidence: [evidence],
            confidence: 0.8,
            lifecycle: { status: mapLifecycleStatus(entry.status) },
            protection: mapProtection(entry),
            revision: { number: 1 },
            metadata: baseMetadata,
            extensions: { v1: legacyExtension(entry, tier), epistemic },
        }, { now });
        doc.records.push(record);
        mapping.push({ tier, index, legacyId, recordId: id, type: 'chapter' });
        return record;
    }
    warnings.push(`Unmapped v1 tier "${tier}" entry ${index} preserved in legacy structures`);
    mapping.push({ tier, index, legacyId, recordId: null, preserved: true });
    return null;
}

function mapWkwItem(item, index, context) {
    const { doc, chatId, storyId, now, usedIds, mapping, warnings } = context;
    const fact = String(item.fact ?? '').trim();
    if (!fact) {
        warnings.push(`Skipped empty v1 WKW item ${index}; preserved in legacy structures`);
        mapping.push({ tier: 'wkw', index, legacyId: item.id ?? null, recordId: null, preserved: true });
        return null;
    }
    const evidence = legacyEvidence(item, { tier: 'wkw', id: item.id ?? `wkw_${index}`, content: fact, chatId, now });
    const wkw = buildKnowledgeWkw({ ...item, fact }, context, evidence);
    const existing = findKnowledgeByFact(doc, fact);
    if (existing) {
        const merged = mergeKnowledgeIntoExisting(existing, wkw, item, 'wkw');
        const idx = doc.records.findIndex(record => record.id === existing.id);
        doc.records[idx] = merged;
        mapping.push({ tier: 'wkw', index, legacyId: item.id ?? null, recordId: existing.id, type: 'knowledge_claim', merged: true });
        return merged;
    }
    const id = makeRecordId(usedIds, item.id, 'knowledge_claim', `v1:wkw:${normalizeName(fact)}:${index}`);
    const record = createRecord('knowledge_claim', {
        id,
        claim: fact,
        subjectId: '',
        holderId: '',
        knowledgeState: wkw.knownBy.length ? 'known' : 'unknown',
        truthStatus: 'unknown',
        relatedRecordIds: [],
        epistemicScope: 'v1_wkw',
        scope: { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false, migratedFromV1: true } },
        sourceEvidence: [evidence],
        confidence: 0.8,
        lifecycle: { status: mapLifecycleStatus(item.status) },
        protection: mapProtection(item),
        revision: { number: 1 },
        metadata: { migratedFromV1: true, legacyTier: 'wkw', legacyId: item.id ?? null, knowledgeCategory: item.knowledgeCategory ?? null, acquisitionMethod: item.acquisitionMethod ?? null },
        extensions: { v1: legacyExtension(item, 'wkw'), wkw, epistemic: { kind: 'direct_statement', establishedTruth: false, requiresConfirmation: true, evidenceKinds: ['direct_statement'] } },
    }, { now });
    doc.records.push(record);
    mapping.push({ tier: 'wkw', index, legacyId: item.id ?? null, recordId: id, type: 'knowledge_claim' });
    return record;
}

function validateLegacyCheckpoint(checkpoint) {
    if (!isPlainObject(checkpoint)) return { ok: false, reason: 'checkpoint must be a plain object' };
    if (checkpoint.tiers !== undefined) {
        if (!isPlainObject(checkpoint.tiers)) return { ok: false, reason: 'checkpoint.tiers must be a plain object' };
        for (const [key, value] of Object.entries(checkpoint.tiers)) {
            if (!Array.isArray(value)) return { ok: false, reason: `checkpoint.tiers.${key} must be an array` };
        }
    }
    if (checkpoint.lastProcessedMsgIdx !== undefined && checkpoint.lastProcessedMsgIdx !== null && !Number.isFinite(checkpoint.lastProcessedMsgIdx)) {
        return { ok: false, reason: 'checkpoint.lastProcessedMsgIdx must be a finite number' };
    }
    return { ok: true, reason: '' };
}

export class V1MigrationService {
    constructor({
        canonical = null,
        identity = null,
        store = null,
        chatMemoryStore = null,
        compatibility = null,
        nif = null,
        config = null,
        logger = createLogger({ name: 'nexus:migration', level: 'silent' }),
        events = null,
        clock = Date.now,
    } = {}) {
        this.canonical = canonical;
        this.identity = identity;
        this.store = store;
        this.chatMemoryStore = chatMemoryStore;
        this.compatibility = compatibility;
        this.nif = nif;
        this.config = config;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
    }

    _canonical() {
        return this.canonical || {
            createCanonicalDocument,
            normalizeCanonicalDocument,
            validateCanonicalDocument,
            createRecord,
            stableId,
        };
    }

    _getSnapshot(options = {}) {
        if (isPlainObject(options.snapshot)) return normalizeV1BackupSnapshot(options.snapshot) || deepClone(options.snapshot);
        if (this.compatibility && typeof this.compatibility.getV1Snapshot === 'function') {
            return this.compatibility.getV1Snapshot();
        }
        return { settings: null, chatMemory: null, wkwData: null, wkwSettings: null, inlineAvatars: null };
    }

    _buildMigration(options = {}) {
        const canonical = this._canonical();
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const snapshot = this._getSnapshot(options);
        const chatId = String(options.chatId || snapshot.chatId || 'default');
        const storyId = String(options.storyId || chatId);
        const preserveRaw = options.preserveRaw !== false;
        const warnings = [];
        const errors = [];
        const mapping = [];
        const unmappedTiers = {};
        const usedIds = new Set();
        const createdEntities = new Set();
        const doc = canonical.createCanonicalDocument({
            metadata: { chatId, storyId, migratedFromV1: true, migrationSourceHash: hashString(JSON.stringify(snapshot)) },
            extensions: {
                identity: { redirects: {}, mergeHistory: [], migratedFromV1: true },
                v1: { migrated: true, migratedAt: isoNow(now), chatId, storyId },
            },
        }, { now });
        const context = { canonical, identity: this.identity, doc, chatId, storyId, now, usedIds, createdEntities, mapping, warnings, unmappedTiers };
        const chatMemory = isPlainObject(snapshot.chatMemory) ? snapshot.chatMemory : {};
        const tiers = isPlainObject(chatMemory.tiers) ? chatMemory.tiers : {};
        let sourceEntryCount = 0;
        for (const [tier, entries] of Object.entries(tiers)) {
            if (!Array.isArray(entries)) {
                warnings.push(`v1 tier "${tier}" is not an array; preserved in legacy structures`);
                unmappedTiers[tier] = deepClone(entries);
                continue;
            }
            if (!KNOWN_TIERS.has(tier)) {
                unmappedTiers[tier] = deepClone(entries);
                for (let index = 0; index < entries.length; index++) {
                    sourceEntryCount++;
                    mapping.push({ tier, index, legacyId: entries[index]?.id ?? null, recordId: null, preserved: true });
                }
                warnings.push(`Unknown v1 tier "${tier}" preserved in legacy structures`);
                continue;
            }
            for (let index = 0; index < entries.length; index++) {
                const entry = entries[index];
                sourceEntryCount++;
                if (!isPlainObject(entry)) {
                    warnings.push(`v1 tier "${tier}" entry ${index} is not an object; preserved in legacy structures`);
                    mapping.push({ tier, index, legacyId: null, recordId: null, preserved: true });
                    continue;
                }
                mapTierEntry(tier, entry, index, context);
            }
        }
        const wkwData = isPlainObject(snapshot.wkwData) ? snapshot.wkwData : {};
        const wkwItems = Array.isArray(wkwData.items) ? wkwData.items : [];
        for (let index = 0; index < wkwItems.length; index++) {
            sourceEntryCount++;
            const item = wkwItems[index];
            if (!isPlainObject(item)) {
                warnings.push(`v1 WKW item ${index} is not an object; preserved in legacy structures`);
                mapping.push({ tier: 'wkw', index, legacyId: null, recordId: null, preserved: true });
                continue;
            }
            mapWkwItem(item, index, context);
        }
        const rawCheckpoints = Array.isArray(chatMemory.checkpoints) ? chatMemory.checkpoints : [];
        const checkpoints = [];
        const invalidCheckpoints = [];
        for (let index = 0; index < rawCheckpoints.length; index++) {
            const checkpoint = rawCheckpoints[index];
            const validation = validateLegacyCheckpoint(checkpoint);
            if (validation.ok) checkpoints.push(deepClone(checkpoint));
            else {
                invalidCheckpoints.push({ index, checkpoint: deepClone(checkpoint), reason: validation.reason });
                warnings.push(`v1 checkpoint ${index} is malformed (${validation.reason}); preserved in legacy structures`);
            }
        }
        const settings = isPlainObject(snapshot.settings) ? deepClone(snapshot.settings) : {};
        const wkwSettings = isPlainObject(snapshot.wkwSettings) ? deepClone(snapshot.wkwSettings) : {};
        const inlineAvatars = isPlainObject(snapshot.inlineAvatars) ? deepClone(snapshot.inlineAvatars) : {};
        const lorebook = isPlainObject(options.lorebook)
            ? deepClone(options.lorebook)
            : (isPlainObject(snapshot.lorebook) ? deepClone(snapshot.lorebook) : (isPlainObject(settings.lorebook) ? deepClone(settings.lorebook) : {}));
        if (Array.isArray(options.lorebookEntries)) {
            lorebook.entries = deepClone(options.lorebookEntries);
        }
        const unsupportedRecords = [];
        for (const [tier, entries] of Object.entries(unmappedTiers)) {
            if (Array.isArray(entries)) {
                for (const entry of entries) unsupportedRecords.push({ type: 'v1_unmapped', tier, entry: deepClone(entry) });
            } else {
                unsupportedRecords.push({ type: 'v1_unmapped', tier, entry: deepClone(entries) });
            }
        }
        const sourceHash = hashString(JSON.stringify(snapshot));
        const v1Extension = {
            migrated: true,
            migratedAt: isoNow(now),
            sourceHash,
            chatId,
            storyId,
            settings,
            wkwSettings,
            inlineAvatars,
            lorebook,
            checkpoints,
            invalidCheckpoints,
            unmappedTiers,
            mapping,
            sourceEntryCount,
            mappedEntryCount: mapping.filter(item => item.recordId).length,
            preservedEntryCount: mapping.filter(item => !item.recordId).length,
            migration: {
                status: 'preview',
                startedAt: isoNow(now),
                sourceHash,
                preserveRaw,
            },
        };
        if (preserveRaw) v1Extension.raw = deepClone(snapshot);
        doc.extensions = {
            ...(isPlainObject(doc.extensions) ? doc.extensions : {}),
            v1: v1Extension,
            unsupportedRecords: unsupportedRecords.length ? unsupportedRecords : undefined,
        };
        if (!unsupportedRecords.length) delete doc.extensions.unsupportedRecords;
        const normalized = canonical.normalizeCanonicalDocument(doc, { now });
        const validation = canonical.validateCanonicalDocument(normalized);
        if (!validation.ok) errors.push(...validation.errors);
        const nif = exportNif({
            document: normalized,
            settings,
            checkpoints,
            lorebook,
            v1: snapshot,
            kind: 'migration-backup',
            source: { platform: 'sillytavern', extension: 'Nexus Memory', migration: 'v1' },
        }, { canonical, now });
        const summary = {
            chatId,
            storyId,
            sourceEntryCount,
            mappedEntryCount: mapping.filter(item => item.recordId).length,
            preservedEntryCount: mapping.filter(item => !item.recordId).length,
            recordCount: normalized.records.length,
            recordsByType: normalized.records.reduce((acc, record) => {
                acc[record.type] = (acc[record.type] || 0) + 1;
                return acc;
            }, {}),
            checkpointCount: checkpoints.length,
            invalidCheckpointCount: invalidCheckpoints.length,
            unmappedTierCount: Object.keys(unmappedTiers).length,
            settingsKeyCount: Object.keys(settings).length,
            lorebookKeyCount: Object.keys(lorebook).length,
            inlineAvatarCharacterCount: isPlainObject(inlineAvatars.characters) ? Object.keys(inlineAvatars.characters).length : 0,
            wkwItemCount: wkwItems.length,
            createdEntityCount: createdEntities.size,
        };
        return {
            document: normalized,
            settings,
            checkpoints,
            lorebook,
            v1: snapshot,
            nif,
            mapping,
            unmappedTiers,
            invalidCheckpoints,
            warnings,
            errors,
            summary,
            sourceHash,
        };
    }

    preview(options = {}) {
        const result = this._buildMigration(options);
        const existingDocument = options.existingDocument ? this._canonical().normalizeCanonicalDocument(options.existingDocument) : null;
        const nifPreview = previewNifImport(result.nif, {
            canonical: this.canonical,
            existingDocument,
            existingSettings: options.existingSettings,
            existingCheckpoints: options.existingCheckpoints,
            existingLorebook: options.existingLorebook,
        });
        return {
            ok: result.errors.length === 0 && nifPreview.ok,
            summary: result.summary,
            mapping: result.mapping,
            warnings: [...result.warnings, ...(nifPreview.warnings || [])],
            errors: [...result.errors, ...(nifPreview.errors || [])],
            conflicts: nifPreview.conflicts || [],
            importPlan: nifPreview.importPlan || null,
            unmappedTiers: result.unmappedTiers,
            invalidCheckpoints: result.invalidCheckpoints,
            backupPlan: {
                preserveV1: true,
                preserveRaw: options.preserveRaw !== false,
                snapshotExistingDocument: Boolean(options.existingDocument),
            },
        };
    }

    validate(result, options = {}) {
        const canonical = this._canonical();
        const errors = [];
        const warnings = [];
        const checks = {};
        if (!isPlainObject(result) || !isPlainObject(result.document)) {
            return { ok: false, errors: ['migration result is missing a canonical document'], warnings, checks };
        }
        const docValidation = canonical.validateCanonicalDocument(result.document);
        checks.canonical = docValidation.ok;
        if (!docValidation.ok) errors.push(...docValidation.errors);
        const seenIds = new Set();
        for (const record of result.document.records || []) {
            if (seenIds.has(record.id)) errors.push(`duplicate record id "${record.id}"`);
            seenIds.add(record.id);
            const scope = getRecordStoryScope(record);
            if (!scope.valid) errors.push(`record "${record.id}" has invalid story scope`);
        }
        checks.uniqueIds = errors.every(error => !error.startsWith('duplicate record id'));
        checks.storyScope = errors.every(error => !error.includes('invalid story scope'));
        const mapping = Array.isArray(result.mapping) ? result.mapping : [];
        const sourceEntryCount = result.summary?.sourceEntryCount ?? mapping.length;
        const accounted = mapping.length;
        checks.losslessEntryAccounting = accounted === sourceEntryCount;
        if (!checks.losslessEntryAccounting) errors.push(`migration accounted for ${accounted} of ${sourceEntryCount} source entries`);
        const sourceCheckpoints = Array.isArray(result.v1?.chatMemory?.checkpoints) ? result.v1.chatMemory.checkpoints.length : 0;
        const preservedCheckpoints = (Array.isArray(result.checkpoints) ? result.checkpoints.length : 0) + (Array.isArray(result.invalidCheckpoints) ? result.invalidCheckpoints.length : 0);
        checks.checkpointAccounting = preservedCheckpoints === sourceCheckpoints;
        if (!checks.checkpointAccounting) errors.push(`migration preserved ${preservedCheckpoints} of ${sourceCheckpoints} checkpoints`);
        const v1Ext = result.document.extensions?.v1 || {};
        checks.settingsPreserved = isPlainObject(result.v1?.settings) ? JSON.stringify(v1Ext.settings) === JSON.stringify(result.v1.settings) : true;
        if (!checks.settingsPreserved) errors.push('v1 settings were not preserved exactly');
        checks.lorebookPreserved = JSON.stringify(v1Ext.lorebook) === JSON.stringify(result.lorebook);
        if (!checks.lorebookPreserved) errors.push('v1 lorebook data was not preserved exactly');
        checks.inlineAvatarsPreserved = isPlainObject(result.v1?.inlineAvatars) ? JSON.stringify(v1Ext.inlineAvatars) === JSON.stringify(result.v1.inlineAvatars) : true;
        if (!checks.inlineAvatarsPreserved) errors.push('v1 inline avatar settings were not preserved exactly');
        if (options.preserveRaw !== false) {
            checks.rawPreserved = JSON.stringify(v1Ext.raw) === JSON.stringify(result.v1);
            if (!checks.rawPreserved) errors.push('raw v1 snapshot was not preserved');
        }
        const recordById = new Map((result.document.records || []).map(record => [record.id, record]));
        let protectionOk = true;
        let evidenceOk = true;
        for (const item of mapping) {
            if (!item.recordId) continue;
            const record = recordById.get(item.recordId);
            if (!record) {
                errors.push(`mapping references missing record "${item.recordId}"`);
                continue;
            }
            if (!Array.isArray(record.sourceEvidence) || record.sourceEvidence.length === 0) {
                evidenceOk = false;
                errors.push(`record "${record.id}" is missing migrated evidence`);
            }
            const legacy = record.extensions?.v1?.legacyEntry;
            if (isPlainObject(legacy)) {
                if (legacy.pinned && !(record.protection?.pinned || record.protection?.level === 'canon')) {
                    protectionOk = false;
                    errors.push(`record "${record.id}" did not preserve pinned protection`);
                }
                if (legacy.manualEdited && !(record.protection?.locked || record.protection?.level === 'locked')) {
                    protectionOk = false;
                    errors.push(`record "${record.id}" did not preserve manual-edit protection`);
                }
            }
            if (item.tier === 'secrets' && record.protection?.level !== 'secret') {
                protectionOk = false;
                errors.push(`secret record "${record.id}" did not preserve secret protection`);
            }
        }
        checks.evidencePreserved = evidenceOk;
        checks.protectionPreserved = protectionOk;
        const nifValidation = validateNif(result.nif, { canonical: this.canonical });
        checks.nifValid = nifValidation.ok;
        if (!nifValidation.ok) errors.push(...nifValidation.errors.map(error => `nif: ${error}`));
        warnings.push(...(nifValidation.warnings || []));
        return { ok: errors.length === 0, errors, warnings, checks };
    }

    async _emit(event, payload) {
        if (!this.events || typeof this.events.emit !== 'function') return;
        try { await this.events.emit(event, payload); } catch { /* ignore */ }
    }

    async migrate(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const chatId = String(options.chatId || options.snapshot?.chatId || 'default');
        const apply = options.apply !== false;
        const progress = async (phase, percent, extra = {}) => {
            const payload = { chatId, phase, percent, ...extra };
            if (typeof options.onProgress === 'function') {
                try { options.onProgress(payload); } catch { /* ignore */ }
            }
            await this._emit('migration:progress', payload);
        };
        await this._emit('migration:started', { chatId, apply });
        await progress('snapshot', 5);
        const result = this._buildMigration({ ...options, chatId, now });
        await progress('mapping', 30, { recordCount: result.document.records.length });
        const validation = this.validate(result, { preserveRaw: options.preserveRaw !== false });
        if (!validation.ok) {
            await this._emit('migration:failed', { chatId, errors: validation.errors });
            throw new NexusError('v1 migration validation failed', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors, warnings: validation.warnings } });
        }
        await progress('validation', 50, { checks: validation.checks });
        const existingDocument = options.existingDocument
            ? this._canonical().normalizeCanonicalDocument(options.existingDocument, { now })
            : (this.store && typeof this.store.load === 'function' ? await this.store.load(chatId, { now }) : null);
        const backup = {
            id: `mig_${hashString(`${chatId}|${now}|${result.sourceHash}`)}`,
            chatId,
            createdAt: isoNow(now),
            sourceHash: result.sourceHash,
            v1Snapshot: deepClone(result.v1),
            previousDocument: existingDocument ? deepClone(existingDocument) : null,
            previousSettings: isPlainObject(options.existingSettings) ? deepClone(options.existingSettings) : null,
            previousCheckpoints: Array.isArray(options.existingCheckpoints) ? deepClone(options.existingCheckpoints) : null,
            previousLorebook: isPlainObject(options.existingLorebook) ? deepClone(options.existingLorebook) : null,
            snapshotId: null,
        };
        if (this.store && existingDocument && typeof this.store.createSnapshot === 'function') {
            try {
                const snapshot = await this.store.createSnapshot(chatId, existingDocument, { label: 'pre-v1-migration', reason: 'v1-migration', now });
                backup.snapshotId = snapshot?.id || null;
            } catch (error) {
                validation.warnings.push(`Failed to create pre-migration snapshot: ${error?.message || error}`);
            }
        }
        await progress('backup', 60, { backupId: backup.id, snapshotId: backup.snapshotId });
        let merged = null;
        let importConflicts = [];
        if (apply && this.store && typeof this.store.save === 'function') {
            const importResult = importNif(result.nif, {
                canonical: this.canonical,
                existingDocument,
                existingSettings: options.existingSettings,
                existingCheckpoints: options.existingCheckpoints,
                existingLorebook: options.existingLorebook,
                existingV1: existingDocument?.extensions?.v1,
                mode: options.mode === 'replace' ? 'replace' : 'merge',
                conflictPolicy: options.conflictPolicy || 'preserve',
                now,
            });
            merged = importResult.document;
            importConflicts = Array.isArray(importResult.report?.conflicts) ? importResult.report.conflicts : [];
            const migrationState = {
                status: 'in_progress',
                startedAt: isoNow(now),
                sourceHash: result.sourceHash,
                backupId: backup.id,
                backupSnapshotId: backup.snapshotId,
                preserveRaw: options.preserveRaw !== false,
            };
            merged.extensions = {
                ...(isPlainObject(merged.extensions) ? merged.extensions : {}),
                v1: {
                    ...(isPlainObject(merged.extensions?.v1) ? merged.extensions.v1 : {}),
                    migration: migrationState,
                },
            };
            const preSaveValidation = this._canonical().validateCanonicalDocument(merged);
            if (!preSaveValidation.ok) {
                await this._emit('migration:failed', { chatId, errors: preSaveValidation.errors });
                throw new NexusError('Merged migration document failed validation', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: preSaveValidation.errors } });
            }
            await progress('persistence', 75);
            try {
                await this.store.save(chatId, merged, { now, reason: 'v1-migration' });
                const saved = await this.store.load(chatId, { now, useCache: false });
                const savedValidation = this._canonical().validateCanonicalDocument(saved);
                if (!savedValidation.ok) throw new NexusError('Saved migration document failed verification', { code: ErrorCodes.STORAGE_ERROR, details: { errors: savedValidation.errors } });
                await progress('verification', 90);
                const completed = deepClone(saved);
                completed.extensions = {
                    ...(isPlainObject(completed.extensions) ? completed.extensions : {}),
                    v1: {
                        ...(isPlainObject(completed.extensions?.v1) ? completed.extensions.v1 : {}),
                        migration: {
                            ...(isPlainObject(completed.extensions?.v1?.migration) ? completed.extensions.v1.migration : {}),
                            status: 'completed',
                            completedAt: isoNow(now),
                        },
                    },
                };
                await this.store.save(chatId, completed, { now, reason: 'v1-migration-complete' });
                merged = completed;
            } catch (error) {
                try {
                    if (existingDocument) await this.store.save(chatId, existingDocument, { now, reason: 'v1-migration-rollback' });
                    else if (typeof this.store.remove === 'function') await this.store.remove(chatId);
                } catch { /* best effort rollback */ }
                await this._emit('migration:failed', { chatId, error: error?.message || String(error) });
                throw error;
            }
        }
        let settingsApplied = { applied: false, reason: 'disabled' };
        if (apply && options.applySettings !== false && this.config) {
            settingsApplied = await applyV1SettingsToConfig({
                config: this.config,
                compatibility: this.compatibility,
                logger: this.logger,
                force: options.forceSettings === true,
                now,
            });
        }
        await progress('completed', 100, { applied: Boolean(apply && this.store), recordCount: (merged || result.document).records.length, settingsApplied: settingsApplied.applied });
        const report = {
            chatId,
            applied: Boolean(apply && this.store),
            summary: result.summary,
            validation,
            backup,
            conflicts: importConflicts,
            warnings: result.warnings,
            mapping: result.mapping,
            unmappedTiers: result.unmappedTiers,
            invalidCheckpoints: result.invalidCheckpoints,
            nif: result.nif,
            settingsApplied,
        };
        await this._emit('migration:completed', report);
        return {
            ...result,
            document: merged || result.document,
            applied: Boolean(apply && this.store),
            backup,
            validation,
            settingsApplied,
            report,
        };
    }

    async rollback(backup, options = {}) {
        if (!isPlainObject(backup)) throw new NexusError('Migration backup is required for rollback', { code: ErrorCodes.VALIDATION_ERROR });
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const chatId = String(backup.chatId || options.chatId || 'default');
        if (!this.store) {
            return { ok: true, restored: 'memory-only', document: backup.previousDocument ? deepClone(backup.previousDocument) : null };
        }
        if (backup.snapshotId && typeof this.store.loadSnapshot === 'function') {
            try {
                const snapshotDoc = await this.store.loadSnapshot(chatId, backup.snapshotId, { now });
                await this.store.save(chatId, snapshotDoc, { now, reason: 'v1-migration-rollback' });
                return { ok: true, restored: 'snapshot', snapshotId: backup.snapshotId, document: snapshotDoc };
            } catch {
                /* fall back to previousDocument */
            }
        }
        if (backup.previousDocument) {
            await this.store.save(chatId, backup.previousDocument, { now, reason: 'v1-migration-rollback' });
            return { ok: true, restored: 'document', document: backup.previousDocument };
        }
        if (typeof this.store.remove === 'function') {
            await this.store.remove(chatId);
            return { ok: true, restored: 'removed' };
        }
        return { ok: false, restored: 'none', reason: 'no rollback target available' };
    }

    async recover({ chatId, store = null, now = null } = {}) {
        const targetStore = store || this.store;
        if (!targetStore || typeof targetStore.load !== 'function') {
            throw new NexusError('Canonical persistence is required for migration recovery', { code: ErrorCodes.NOT_INITIALIZED });
        }
        const at = Number.isFinite(now) ? now : this.clock();
        const doc = await targetStore.load(chatId, { now: at });
        if (!doc) return { ok: true, status: 'none', chatId };
        const state = doc.extensions?.v1?.migration;
        if (!isPlainObject(state)) return { ok: true, status: 'not-migrated', chatId };
        if (state.status === 'completed') return { ok: true, status: 'completed', chatId, migration: deepClone(state) };
        if (state.backupSnapshotId && typeof targetStore.loadSnapshot === 'function') {
            const snapshotDoc = await targetStore.loadSnapshot(chatId, state.backupSnapshotId, { now: at });
            await targetStore.save(chatId, snapshotDoc, { now: at, reason: 'v1-migration-recovery' });
            return { ok: true, status: 'rolled-back', chatId, backupSnapshotId: state.backupSnapshotId, document: snapshotDoc };
        }
        return { ok: false, status: state.status || 'unknown', chatId, reason: 'no backup snapshot available for recovery', migration: deepClone(state) };
    }

    getMigrationState(doc) {
        return isPlainObject(doc?.extensions?.v1?.migration) ? deepClone(doc.extensions.v1.migration) : null;
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createV1MigrationModule() {
    const dependencies = [
        'domain.canonical',
        'domain.identity',
        'persistence.canonical',
        'persistence.chat-memory',
        'compatibility.v1',
        'interchange.nif',
    ];
    return defineModule({
        id: 'migration.v1',
        layer: 'compatibility',
        version: '2.0.0',
        description: 'Loss-conscious v1 migration with preview, validation, progress, backup, rollback and recovery',
        dependencies,
        provides: ['migration.v1'],
        requires: dependencies,
        init(ctx) {
            const service = new V1MigrationService({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                store: ctx.getService('persistence.canonical'),
                chatMemoryStore: ctx.getService('persistence.chat-memory'),
                compatibility: ctx.getService('compatibility.v1'),
                nif: ctx.getService('interchange.nif'),
                config: ctx.config,
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            ctx.provide('migration.v1', service);
        },
        dispose(ctx) {
            if (ctx.hasService('migration.v1')) ctx.getService('migration.v1').dispose();
        },
    });
}
