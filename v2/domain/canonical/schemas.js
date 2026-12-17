import {
    COMMITMENT_STATUSES,
    KNOWLEDGE_STATES,
    LIFECYCLE_STATES,
    RECORD_TYPES,
    RELATIONSHIP_DIRECTIONS,
    TRUTH_STATUSES,
} from './constants.js';

const MESSAGE_RANGE_SCHEMA = {
    type: 'object',
    properties: {
        from: { type: 'integer' },
        to: { type: 'integer' },
        metadata: { type: 'object' },
    },
    required: ['from', 'to'],
};

export const COMMITMENT_SCHEMA = {
    type: 'object',
    properties: {
        id: { type: 'string', minLength: 1 },
        description: { type: 'string', minLength: 1 },
        status: { type: 'string', enum: [...COMMITMENT_STATUSES] },
        commitmentType: { type: 'string' },
        parties: { type: 'array', items: { type: 'string' } },
        due: { type: 'any' },
        conditions: { type: 'array', items: { type: 'string' } },
        consequences: { type: 'array', items: { type: 'string' } },
        sourceRecordIds: { type: 'array', items: { type: 'string' } },
        fulfilledByRecordIds: { type: 'array', items: { type: 'string' } },
        metadata: { type: 'object' },
        extensions: { type: 'object' },
    },
    required: ['id', 'description', 'status'],
};

export const COMMON_RECORD_SCHEMA = {
    type: 'object',
    properties: {
        id: { type: 'string', minLength: 1 },
        type: { type: 'string', enum: [...RECORD_TYPES] },
        scope: {
            type: 'object',
            properties: {
                kind: { type: 'string', minLength: 1 },
                id: { type: 'any' },
                label: { type: 'string' },
                metadata: { type: 'object' },
            },
            required: ['kind'],
        },
        sourceEvidence: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    kind: { type: 'string', minLength: 1 },
                    ref: { type: 'string' },
                    messageId: { type: 'any' },
                    messageIndex: { type: 'integer' },
                    excerpt: { type: 'string' },
                    timestamp: { type: 'any' },
                    confidence: { type: 'number', min: 0, max: 1 },
                    metadata: { type: 'object' },
                },
                required: ['kind'],
            },
        },
        confidence: { type: 'number', min: 0, max: 1 },
        temporalValidity: {
            type: 'object',
            properties: {
                from: { type: 'any' },
                to: { type: 'any' },
                validAt: { type: 'any' },
                precision: { type: 'string' },
                timezone: { type: 'string' },
                metadata: { type: 'object' },
            },
        },
        lifecycle: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: [...LIFECYCLE_STATES] },
                changedAt: { type: 'any' },
                changedBy: { type: 'string' },
                reason: { type: 'string' },
                supersededBy: { type: 'string' },
                metadata: { type: 'object' },
            },
            required: ['status'],
        },
        protection: {
            type: 'object',
            properties: {
                level: { type: 'string', minLength: 1 },
                locked: { type: 'boolean' },
                reason: { type: 'string' },
                lockedBy: { type: 'string' },
                lockedAt: { type: 'any' },
                metadata: { type: 'object' },
            },
            required: ['level'],
        },
        revision: {
            type: 'object',
            properties: {
                number: { type: 'integer', min: 1 },
                id: { type: 'string' },
                previousNumber: { type: 'integer', min: 0 },
                createdAt: { type: 'any' },
                updatedAt: { type: 'any' },
                createdBy: { type: 'string' },
                changedBy: { type: 'string' },
                reason: { type: 'string' },
                metadata: { type: 'object' },
            },
            required: ['number'],
        },
        metadata: { type: 'object' },
        extensions: { type: 'object' },
        commitments: { type: 'array', items: COMMITMENT_SCHEMA },
    },
    required: ['id', 'type', 'scope', 'sourceEvidence', 'confidence', 'temporalValidity', 'lifecycle', 'protection', 'revision', 'metadata', 'extensions'],
};

export const TYPE_SCHEMAS = {
    entity: {
        properties: {
            name: { type: 'string', minLength: 1 },
            entityType: { type: 'string' },
            aliases: { type: 'array', items: { type: 'string' } },
            titles: { type: 'array', items: { type: 'string' } },
            pronouns: { type: 'array', items: { type: 'string' } },
            references: { type: 'array', items: { type: 'string' } },
            classification: {
                type: 'object',
                properties: {
                    source: { type: 'string', enum: ['explicit', 'inferred', 'user', 'migration', 'default', 'merge'] },
                    confidence: { type: 'number', min: 0, max: 1 },
                    label: { type: 'string' },
                    metadata: { type: 'object' },
                },
                required: ['source', 'confidence'],
            },
            description: { type: 'string' },
            attributes: { type: 'object' },
        },
        required: ['name'],
    },
    fact: {
        properties: {
            statement: { type: 'string', minLength: 1 },
            subjectId: { type: 'string' },
            predicate: { type: 'string' },
            value: { type: 'any' },
            qualifiers: { type: 'object' },
        },
        required: ['statement'],
    },
    event: {
        properties: {
            title: { type: 'string', minLength: 1 },
            description: { type: 'string' },
            participants: { type: 'array', items: { type: 'string' } },
            locationId: { type: 'string' },
            occurredAt: { type: 'any' },
            sequence: { type: 'number' },
            outcome: { type: 'string' },
            causes: { type: 'array', items: { type: 'string' } },
            effects: { type: 'array', items: { type: 'string' } },
        },
        required: ['title'],
    },
    relationship: {
        properties: {
            fromId: { type: 'string', minLength: 1 },
            toId: { type: 'string', minLength: 1 },
            relationshipType: { type: 'string', minLength: 1 },
            description: { type: 'string' },
            strength: { type: 'number' },
            direction: { type: 'string', enum: [...RELATIONSHIP_DIRECTIONS] },
            since: { type: 'any' },
            until: { type: 'any' },
        },
        required: ['fromId', 'toId', 'relationshipType'],
    },
    knowledge_claim: {
        properties: {
            claim: { type: 'string', minLength: 1 },
            subjectId: { type: 'string' },
            holderId: { type: 'string' },
            knowledgeState: { type: 'string', enum: [...KNOWLEDGE_STATES] },
            truthStatus: { type: 'string', enum: [...TRUTH_STATUSES] },
            relatedRecordIds: { type: 'array', items: { type: 'string' } },
            epistemicScope: { type: 'string' },
        },
        required: ['claim'],
    },
    state: {
        properties: {
            subjectId: { type: 'string', minLength: 1 },
            stateType: { type: 'string', minLength: 1 },
            value: { type: 'any' },
            description: { type: 'string' },
            since: { type: 'any' },
            until: { type: 'any' },
            previousStateId: { type: 'string' },
        },
        required: ['subjectId', 'stateType'],
    },
    rule: {
        properties: {
            name: { type: 'string', minLength: 1 },
            description: { type: 'string' },
            ruleType: { type: 'string' },
            conditions: { type: 'array', items: { type: 'any' } },
            effects: { type: 'array', items: { type: 'any' } },
            appliesToIds: { type: 'array', items: { type: 'string' } },
            enforcement: { type: 'string' },
            exceptions: { type: 'array', items: { type: 'any' } },
        },
        required: ['name'],
    },
    recap: {
        properties: {
            title: { type: 'string' },
            summary: { type: 'string', minLength: 1 },
            messageRange: MESSAGE_RANGE_SCHEMA,
            sourceMessageIds: { type: 'array', items: { type: 'string' } },
            actorIds: { type: 'array', items: { type: 'string' } },
            eventIds: { type: 'array', items: { type: 'string' } },
            factIds: { type: 'array', items: { type: 'string' } },
            sequence: { type: 'number' },
        },
        required: ['summary'],
    },
    chapter: {
        properties: {
            title: { type: 'string' },
            summary: { type: 'string', minLength: 1 },
            recapIds: { type: 'array', items: { type: 'string' } },
            eventIds: { type: 'array', items: { type: 'string' } },
            sequence: { type: 'number' },
            tags: { type: 'array', items: { type: 'string' } },
            messageRange: MESSAGE_RANGE_SCHEMA,
        },
        required: ['summary'],
    },
};

export function getRecordSchema(type) {
    const typeSchema = TYPE_SCHEMAS[type];
    if (!typeSchema) return null;
    return {
        type: 'object',
        properties: {
            ...COMMON_RECORD_SCHEMA.properties,
            ...typeSchema.properties,
        },
        required: [...COMMON_RECORD_SCHEMA.required, ...(typeSchema.required || [])],
        additionalProperties: true,
    };
}
