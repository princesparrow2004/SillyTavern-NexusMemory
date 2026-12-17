import { PRESENCE_STATES } from './constants.js';

const REMOTE_RE = /\b(remotely|remote|from afar|through (?:a |the )?(?:mirror|scrying|telepathy|telepathic|message|messenger|letter|call)|via (?:mirror|scrying|telepathy|telepathic|message|messenger|letter|call|voice)|sent (?:a )?message|sent word|speaks? through|talks? through|communicat(?:e|es|ed|ing) (?:with|to) .* (?:through|via|from))\b/i;
const DEPARTED_RE = /\b(left|leaves|departed|departs|exited|exits|walked out|walks out|gone|fled|flees|escaped|escapes|ran away|runs away|said goodbye|bid farewell)\b/i;
const EXPECTED_RE = /\b(approaching|approaches|expected|on the way|coming soon|will arrive|headed here|heading here|due to arrive)\b/i;
const REMEMBERED_RE = /\b(remembered|remembers|recalled|recalls|thought of|thinks of|in memory|memory of|reminded of)\b/i;
const MENTIONED_RE = /\b(mentioned|mentions|spoke of|speaks of|talked about|talks about|referred to|refers to|named|name was mentioned|heard the name)\b/i;
const PHYSICAL_RE = /\b(entered|enters|arrived|arrives|stood|stands|stand|standing|sat|sits|sitting|walked into|walks into|stepped into|steps into|was in|were in|is in|are in|present in|beside|next to|inside|in the room|in the tavern|in the hall|in the market|joined|joins|accompanied|accompanies|stood before|sat at|stood at)\b/i;

export function classifyPresenceFromEvidence({ text = '', explicitPresence = null, retrospective = false, communication = false } = {}) {
    if (explicitPresence && PRESENCE_STATES.includes(explicitPresence)) return explicitPresence;
    if (retrospective) return 'remembered';
    const value = String(text ?? '');
    if (communication || REMOTE_RE.test(value)) return 'remotely_communicating';
    if (DEPARTED_RE.test(value)) return 'departed';
    if (EXPECTED_RE.test(value)) return 'expected';
    if (REMEMBERED_RE.test(value)) return 'remembered';
    if (MENTIONED_RE.test(value)) return 'mentioned';
    if (PHYSICAL_RE.test(value)) return 'physically_present';
    return 'unknown';
}

export function isPhysicalPresence(presence) {
    return presence === 'physically_present';
}

export function isRemotePresence(presence) {
    return presence === 'remotely_communicating';
}

export function isCurrentPresence(presence) {
    return presence === 'physically_present' || presence === 'remotely_communicating';
}

export function defaultObservation(presence) {
    if (presence === 'physically_present') {
        return {
            canObserve: null,
            canHear: null,
            visibility: 'unknown',
            distance: 'same_location',
            barriers: [],
            context: '',
        };
    }
    if (presence === 'remotely_communicating') {
        return {
            canObserve: false,
            canHear: null,
            visibility: 'blocked',
            distance: 'remote',
            barriers: ['remote'],
            context: '',
        };
    }
    return {
        canObserve: false,
        canHear: false,
        visibility: 'unknown',
        distance: 'unknown',
        barriers: [],
        context: '',
    };
}
