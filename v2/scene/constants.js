export const PRESENCE_STATES = Object.freeze([
    'physically_present',
    'remotely_communicating',
    'mentioned',
    'remembered',
    'expected',
    'departed',
    'unknown',
]);

export const OBSERVATION_VISIBILITY = Object.freeze(['clear', 'partial', 'blocked', 'unknown']);

export const COMMUNICATION_CHANNELS = Object.freeze([
    'voice',
    'message',
    'letter',
    'scrying',
    'telepathy',
    'messenger',
    'other',
]);

export const SCENE_STATUSES = Object.freeze(['active', 'ended', 'uncertain']);
