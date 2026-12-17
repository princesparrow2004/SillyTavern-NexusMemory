export const EVIDENCE_KINDS = Object.freeze([
    'direct_statement',
    'observed_event',
    'inference',
    'speculation',
    'rumour',
    'user_confirmed_canon',
]);

export const ESTABLISHED_EVIDENCE_KINDS = Object.freeze([
    'direct_statement',
    'observed_event',
    'user_confirmed_canon',
]);

export const UNCONFIRMED_EVIDENCE_KINDS = Object.freeze([
    'inference',
    'speculation',
    'rumour',
]);

export const EVIDENCE_CONFIDENCE = Object.freeze({
    user_confirmed_canon: 1,
    observed_event: 0.85,
    direct_statement: 0.8,
    inference: 0.45,
    speculation: 0.3,
    rumour: 0.25,
});

export const MESSAGE_STATUSES = Object.freeze(['active', 'edited', 'deleted', 'swiped']);

export const INGESTION_STATE_VERSION = 1;
