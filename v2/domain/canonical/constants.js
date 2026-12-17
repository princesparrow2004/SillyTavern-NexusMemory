export const CANONICAL_SCHEMA_VERSION = 1;

export const RECORD_TYPES = Object.freeze([
    'entity',
    'fact',
    'event',
    'relationship',
    'knowledge_claim',
    'state',
    'rule',
    'recap',
    'chapter',
]);

export const RECORD_TYPE_LABELS = Object.freeze({
    entity: 'Entity',
    fact: 'Fact',
    event: 'Event',
    relationship: 'Relationship',
    knowledge_claim: 'Knowledge Claim',
    state: 'State',
    rule: 'Rule',
    recap: 'Recap',
    chapter: 'Chapter',
});

export const RECORD_ID_PREFIXES = Object.freeze({
    entity: 'ent',
    fact: 'fact',
    event: 'evt',
    relationship: 'rel',
    knowledge_claim: 'kc',
    state: 'st',
    rule: 'rule',
    recap: 'recap',
    chapter: 'chap',
});

export const LIFECYCLE_STATES = Object.freeze([
    'active',
    'superseded',
    'disproved',
    'expired',
    'archived',
    'quarantined',
]);

export const LIFECYCLE_TRANSITIONS = Object.freeze({
    active: Object.freeze(['superseded', 'disproved', 'expired', 'archived', 'quarantined']),
    superseded: Object.freeze(['archived', 'quarantined']),
    disproved: Object.freeze(['archived', 'quarantined']),
    expired: Object.freeze(['archived', 'quarantined']),
    archived: Object.freeze(['quarantined']),
    quarantined: Object.freeze(['active', 'archived']),
});

export const PROTECTION_LEVELS = Object.freeze(['none', 'protected', 'locked', 'canon', 'secret']);

export const COMMITMENT_STATUSES = Object.freeze(['open', 'pending', 'fulfilled', 'broken', 'cancelled', 'expired']);

export const KNOWLEDGE_STATES = Object.freeze(['known', 'believed', 'suspected', 'unknown', 'disbelieved', 'false_belief']);

export const TRUTH_STATUSES = Object.freeze(['true', 'false', 'unknown', 'disputed']);

export const RELATIONSHIP_DIRECTIONS = Object.freeze(['directed', 'undirected', 'bidirectional']);

export const COMMON_RECORD_KEYS = Object.freeze([
    'id',
    'type',
    'scope',
    'sourceEvidence',
    'confidence',
    'temporalValidity',
    'lifecycle',
    'protection',
    'revision',
    'metadata',
    'extensions',
    'commitments',
]);

export const TYPE_FIELDS = Object.freeze({
    entity: Object.freeze(['name', 'entityType', 'aliases', 'titles', 'pronouns', 'references', 'classification', 'description', 'attributes']),
    fact: Object.freeze(['statement', 'subjectId', 'predicate', 'value', 'qualifiers']),
    event: Object.freeze(['title', 'description', 'participants', 'locationId', 'occurredAt', 'sequence', 'outcome', 'causes', 'effects']),
    relationship: Object.freeze(['fromId', 'toId', 'relationshipType', 'description', 'strength', 'direction', 'since', 'until']),
    knowledge_claim: Object.freeze(['claim', 'subjectId', 'holderId', 'knowledgeState', 'truthStatus', 'relatedRecordIds', 'epistemicScope']),
    state: Object.freeze(['subjectId', 'stateType', 'value', 'description', 'since', 'until', 'previousStateId']),
    rule: Object.freeze(['name', 'description', 'ruleType', 'conditions', 'effects', 'appliesToIds', 'enforcement', 'exceptions']),
    recap: Object.freeze(['title', 'summary', 'messageRange', 'sourceMessageIds', 'actorIds', 'eventIds', 'factIds', 'sequence']),
    chapter: Object.freeze(['title', 'summary', 'recapIds', 'eventIds', 'sequence', 'tags', 'messageRange']),
});
