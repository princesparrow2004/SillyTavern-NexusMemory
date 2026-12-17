import { ErrorCodes, NexusError } from '../../core/errors.js';
import { deepClone, isPlainObject } from '../../core/validation.js';
import { CANONICAL_SCHEMA_VERSION, RECORD_TYPES } from './constants.js';
import {
    createRecord,
    normalizeCanonicalDocument,
    stableId,
} from './model.js';

const V1_TIERS = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'];

export const CANONICAL_MIGRATIONS = Object.freeze([
    Object.freeze({
        from: 0,
        to: 1,
        migrate(doc) {
            return {
                ...doc,
                schemaVersion: 1,
                records: Array.isArray(doc.records) ? doc.records : [],
            };
        },
    }),
]);

export function migrateV1MemoryToCanonical(v1Memory, { now = Date.now(), chatId = null } = {}) {
    if (!isPlainObject(v1Memory)) throw new NexusError('v1 memory must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const tiers = isPlainObject(v1Memory.tiers) ? v1Memory.tiers : {};
    const records = [];
    const entityIds = new Map();
    const skippedEntries = [];
    const unknownTiers = {};
    const scope = { kind: 'chat', id: chatId ?? null };
    const base = {
        scope,
        confidence: 1,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: { migratedFrom: 'v1' },
    };

    const ensureEntity = name => {
        const clean = String(name ?? '').trim();
        if (!clean) return '';
        const key = clean.toLowerCase();
        if (entityIds.has(key)) return entityIds.get(key);
        const id = stableId('entity', key);
        const record = createRecord('entity', {
            ...base,
            id,
            name: clean,
            entityType: 'character',
            aliases: [],
            description: '',
            attributes: {},
            sourceEvidence: [{ kind: 'migration', ref: 'v1:characters' }],
            extensions: { migratedFrom: 'v1' },
        }, { now });
        records.push(record);
        entityIds.set(key, id);
        return id;
    };

    const entriesFor = tier => {
        const value = tiers[tier];
        if (value === undefined) return [];
        if (!Array.isArray(value)) {
            unknownTiers[tier] = deepClone(value);
            return [];
        }
        return value;
    };

    entriesFor('recaps').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'recaps', index, value: deepClone(entry) });
            return;
        }
        const title = entry.title || `Recap ${index + 1}`;
        const summary = entry.content || entry.summary || entry.title || 'Untitled recap';
        const actorIds = (Array.isArray(entry.actors) ? entry.actors : []).map(ensureEntity).filter(Boolean);
        records.push(createRecord('recap', {
            ...base,
            id: stableId('recap', `${index}:${title}:${summary}`),
            title,
            summary,
            actorIds,
            eventIds: [],
            factIds: [],
            sourceMessageIds: [],
            sequence: index,
            sourceEvidence: [{ kind: 'migration', ref: 'v1:recaps', metadata: { index } }],
            extensions: { v1: deepClone(entry) },
        }, { now }));
    });

    entriesFor('chapters').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'chapters', index, value: deepClone(entry) });
            return;
        }
        const title = entry.title || `Chapter ${index + 1}`;
        const summary = entry.content || entry.summary || entry.title || 'Untitled chapter';
        records.push(createRecord('chapter', {
            ...base,
            id: stableId('chapter', `${index}:${title}:${summary}`),
            title,
            summary,
            recapIds: [],
            eventIds: [],
            sequence: index,
            tags: Array.isArray(entry.tags) ? entry.tags : [],
            sourceEvidence: [{ kind: 'migration', ref: 'v1:chapters', metadata: { index } }],
            extensions: { v1: deepClone(entry) },
        }, { now }));
    });

    entriesFor('wiki').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'wiki', index, value: deepClone(entry) });
            return;
        }
        const name = entry.name || entry.title || `Wiki ${index + 1}`;
        records.push(createRecord('entity', {
            ...base,
            id: stableId('entity', `wiki:${name.toLowerCase()}`),
            name,
            entityType: entry.category || 'wiki',
            aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
            description: entry.content || '',
            attributes: {
                keywords: Array.isArray(entry.keywords) ? entry.keywords : [],
                knownBy: Array.isArray(entry.knownBy) ? entry.knownBy : [],
            },
            sourceEvidence: [{ kind: 'migration', ref: 'v1:wiki', metadata: { index } }],
            extensions: { v1: deepClone(entry) },
        }, { now }));
    });

    entriesFor('states').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'states', index, value: deepClone(entry) });
            return;
        }
        const subjectId = ensureEntity(entry.character || entry.name || 'Unknown');
        const value = {
            location: entry.location ?? '',
            mood: entry.mood ?? '',
            status: entry.status ?? '',
            inventory: entry.inventory ?? '',
            relationships: entry.relationships ?? '',
            goals: entry.goals ?? '',
            content: entry.content ?? '',
        };
        records.push(createRecord('state', {
            ...base,
            id: stableId('state', `${index}:${subjectId}:${entry.content || ''}`),
            subjectId,
            stateType: 'character_state',
            value,
            description: entry.content || '',
            sourceEvidence: [{ kind: 'migration', ref: 'v1:states', metadata: { index } }],
            extensions: { v1: deepClone(entry) },
        }, { now }));
    });

    entriesFor('secrets').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'secrets', index, value: deepClone(entry) });
            return;
        }
        const claim = entry.secret || entry.content || entry.title || 'Unnamed secret';
        records.push(createRecord('knowledge_claim', {
            ...base,
            id: stableId('knowledge_claim', `${index}:${claim}`),
            claim,
            knowledgeState: 'known',
            truthStatus: 'true',
            sourceEvidence: [{ kind: 'migration', ref: 'v1:secrets', metadata: { index } }],
            extensions: {
                v1: deepClone(entry),
                knownBy: Array.isArray(entry.knownBy) ? entry.knownBy : [],
                unknownTo: Array.isArray(entry.unknownTo) ? entry.unknownTo : [],
                severity: entry.severity || 'medium',
                keywords: Array.isArray(entry.keywords) ? entry.keywords : [],
                suspectedBy: Array.isArray(entry.suspectedBy) ? entry.suspectedBy : [],
                falseBeliefs: Array.isArray(entry.falseBeliefs) ? entry.falseBeliefs : [],
                hidingFrom: Array.isArray(entry.hidingFrom) ? entry.hidingFrom : [],
            },
        }, { now }));
    });

    entriesFor('pinned').forEach((entry, index) => {
        if (!isPlainObject(entry)) {
            skippedEntries.push({ tier: 'pinned', index, value: deepClone(entry) });
            return;
        }
        const statement = entry.content || entry.title || 'Pinned canon';
        records.push(createRecord('fact', {
            ...base,
            id: stableId('fact', `${index}:${statement}`),
            statement,
            predicate: entry.category || 'pinned_canon',
            value: entry.content ?? entry.title ?? '',
            protection: { level: 'canon', locked: true, reason: 'Migrated from v1 pinned canon' },
            sourceEvidence: [{ kind: 'migration', ref: 'v1:pinned', metadata: { index } }],
            extensions: {
                v1: deepClone(entry),
                title: entry.title || '',
                category: entry.category || '',
            },
        }, { now }));
    });

    for (const [tier, value] of Object.entries(tiers)) {
        if (!V1_TIERS.includes(tier)) unknownTiers[tier] = deepClone(value);
    }

    const document = {
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        records,
        metadata: {
            migratedFrom: 'v1',
            migratedAt: new Date(Number.isFinite(now) ? now : Date.now()).toISOString(),
            chatId: chatId ?? null,
        },
        extensions: {
            v1: {
                version: v1Memory.version ?? 1,
                lastProcessedMsgIdx: v1Memory.lastProcessedMsgIdx ?? -1,
                lastProcessedMsgHash: v1Memory.lastProcessedMsgHash ?? 'empty',
                lastContentHash: v1Memory.lastContentHash ?? 'empty',
                cacheLock: isPlainObject(v1Memory.cacheLock) ? deepClone(v1Memory.cacheLock) : null,
                checkpoints: Array.isArray(v1Memory.checkpoints) ? deepClone(v1Memory.checkpoints) : [],
                stats: isPlainObject(v1Memory.stats) ? deepClone(v1Memory.stats) : {},
                unknownTiers,
                skippedEntries,
            },
        },
    };
    return normalizeCanonicalDocument(document, { now });
}

export function migrateCanonicalDocument(raw, { now = Date.now(), chatId = null } = {}) {
    if (!isPlainObject(raw)) throw new NexusError('Canonical document must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    if (isPlainObject(raw.tiers) && !Array.isArray(raw.records)) {
        return migrateV1MemoryToCanonical(raw, { now, chatId });
    }
    let doc = normalizeCanonicalDocument(raw, { now });
    let version = doc.schemaVersion;
    if (version > CANONICAL_SCHEMA_VERSION) {
        throw new NexusError(`Unsupported canonical schemaVersion ${version}`, {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { schemaVersion: version, supported: CANONICAL_SCHEMA_VERSION },
        });
    }
    let guard = 0;
    while (version < CANONICAL_SCHEMA_VERSION) {
        if (guard++ > 100) throw new NexusError('Canonical migration loop detected', { code: ErrorCodes.VALIDATION_ERROR });
        const migration = CANONICAL_MIGRATIONS.find(item => item.from === version);
        if (!migration) {
            throw new NexusError(`No canonical migration available from schemaVersion ${version}`, {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { schemaVersion: version },
            });
        }
        doc = migration.migrate(doc);
        doc.schemaVersion = migration.to;
        version = migration.to;
        doc = normalizeCanonicalDocument(doc, { now });
    }
    return doc;
}

export function isCanonicalRecordType(type) {
    return RECORD_TYPES.includes(type);
}
