export const TEMPORAL_DIMENSIONS = Object.freeze([
    'event_time',
    'observation_time',
    'record_creation_time',
    'knowledge_acquisition_time',
]);

export const TEMPORAL_PRECISIONS = Object.freeze([
    'exact',
    'day',
    'month',
    'year',
    'approximate',
    'relative',
    'unknown',
]);

export const TEMPORAL_STATUSES = Object.freeze([
    'known',
    'approximate',
    'unknown',
    'invalid',
    'conflict',
]);

export const TEMPORAL_RELATIONS = Object.freeze([
    'before',
    'after',
    'during',
    'overlaps',
    'same_time',
    'contains',
    'unknown',
]);

export const STATE_PERSISTENCE = Object.freeze(['temporary', 'persistent']);
