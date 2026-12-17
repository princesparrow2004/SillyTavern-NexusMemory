export const VIEW_NAMES = Object.freeze([
    'rolling_recaps',
    'chapter_archives',
    'dynamic_wiki',
    'character_states',
    'secrets',
    'pinned_canon',
]);

export const VIEW_DEPENDENCIES = Object.freeze({
    rolling_recaps: Object.freeze(['recap', 'event', 'relationship', 'state', 'knowledge_claim', 'fact']),
    chapter_archives: Object.freeze(['chapter', 'recap', 'event']),
    dynamic_wiki: Object.freeze(['entity', 'relationship', 'fact', 'event', 'rule']),
    character_states: Object.freeze(['state', 'entity', 'knowledge_claim']),
    secrets: Object.freeze(['knowledge_claim', 'fact', 'event']),
    pinned_canon: Object.freeze(['entity', 'fact', 'event', 'relationship', 'knowledge_claim', 'state', 'rule', 'recap', 'chapter']),
});

export const SECRET_STATUSES = Object.freeze([
    'undisclosed',
    'partially_disclosed',
    'privately_known',
    'publicly_revealed',
]);
