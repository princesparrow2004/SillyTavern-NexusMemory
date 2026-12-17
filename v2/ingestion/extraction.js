import {
    ESTABLISHED_EVIDENCE_KINDS,
    EVIDENCE_CONFIDENCE,
    UNCONFIRMED_EVIDENCE_KINDS,
} from './constants.js';
import {
    buildEvidence,
    classifyEvidenceKind,
    extractGenuineTimestamp,
    getMessageText,
    getSpeakerAttribution,
    hashContent,
} from './evidence.js';

const LEADING_MARKER_RE = /^(?:\[(?:user\s+)?canon\]\s*|(?:maybe|perhaps|possibly|probably|clearly|obviously|apparently|supposedly|allegedly|reportedly|i think|i guess|i heard|they say|people say|rumou?r has it that|it is said that)\s+)/i;
const QUESTION_START_RE = /^(who|what|where|when|why|how|is|are|do|does|did|can|could|would|should|will)\b/i;

const RELATIONSHIP_TYPES = 'sister|brother|mother|father|friend|enemy|ally|wife|husband|son|daughter|rival|mentor|student|servant|master|mistress|boss|leader|member|partner|lover|fiancé|fiance|spouse|parent|child|cousin|uncle|aunt|nephew|niece|grandfather|grandmother';
const RELATIONSHIP_POSSESSIVE_RE = new RegExp(`^(.+?)\\s+is\\s+(.+?)[’']s\\s+(${RELATIONSHIP_TYPES})$`, 'i');
const RELATIONSHIP_PLURAL_RE = /^(.+?)\s+and\s+(.+?)\s+are\s+(friends|allies|enemies|siblings|married|partners|rivals|lovers|family)$/i;
const RELATIONSHIP_SPEAKER_RE = new RegExp(`^(.+?)\\s+is\\s+(my|your|his|her|their)\\s+(${RELATIONSHIP_TYPES})$`, 'i');

const KNOWLEDGE_RE = /^(.+?)\s+(knows|believes|suspects|thinks|heard that|heard|said that|said|told|claims|denies|remembers|forgot|learned that|learned|discovered that|discovered)\s+(.+)$/i;
const KNOWLEDGE_NEGATIVE_RE = /^(.+?)\s+(?:does not|doesn't|did not|didn't)\s+know\s+(.+)$/i;

const RULE_RE = /^(if\s+.+?,?\s+then\s+.+|only\s+.+\s+can\s+.+|no one\s+can\s+.+|nobody\s+can\s+.+|all\s+.+\s+are\s+.+|every\s+.+\s+must\s+.+|.+?\s+must\s+.+|.+?\s+cannot\s+.+)$/i;

const EVENT_RE = /^(.+?)\s+(opened|closed|attacked|arrived at|arrived|left|entered|exited|took|gave|found|lost|killed|defeated|met|spoke to|said to|went to|traveled to|travelled to|broke|built|destroyed|stole|bought|sold|married|betrayed|saved|rescued|helped|fought|won|visited|returned to|escaped from|fled from|looked at|picked up|dropped|used|created|summoned|cast)\s+(.+)$/i;
const LOCATION_VERBS = new Set(['arrived at', 'arrived', 'entered', 'went to', 'traveled to', 'travelled to', 'visited', 'returned to', 'escaped from', 'fled from', 'left', 'exited']);

const STATE_LOCATION_RE = /^(.+?)\s+is\s+(in|at|inside|outside|near|under|above|behind|beside|on)\s+(.+)$/i;
const STATE_MOOD_RE = /^(.+?)\s+(feels|is feeling)\s+(.+)$/i;
const STATE_STATUS_RE = /^(.+?)\s+is\s+(happy|sad|angry|calm|afraid|scared|tired|injured|wounded|dead|alive|awake|asleep|unconscious|poisoned|cursed|blessed|healthy|sick|ill|strong|weak|ready|busy|free|trapped)$/i;

const FACT_HAS_RE = /^(.+?)\s+has\s+(.+)$/i;
const FACT_POSSESSIVE_RE = /^(.+?)[’']s\s+(.+?)\s+is\s+(.+)$/i;
const FACT_CALLED_RE = /^(.+?)\s+is called\s+(.+)$/i;
const FACT_FROM_RE = /^(.+?)\s+is from\s+(.+)$/i;
const FACT_LIVES_RE = /^(.+?)\s+lives in\s+(.+)$/i;
const FACT_CAN_RE = /^(.+?)\s+can\s+(.+)$/i;
const FACT_WAS_RE = /^(.+?)\s+was\s+(.+)$/i;
const FACT_MUST_BE_RE = /^(.+?)\s+must be\s+(.+)$/i;
const FACT_MIGHT_BE_RE = /^(.+?)\s+might be\s+(.+)$/i;
const FACT_COULD_BE_RE = /^(.+?)\s+could be\s+(.+)$/i;
const FACT_IS_RE = /^(.+?)\s+is\s+(a|an|the)?\s*(.+)$/i;

function normalizeKey(text) {
    return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function cleanEntityName(name) {
    let value = String(name ?? '').trim();
    value = value.replace(/^["'“”‘’]+|["'“”‘’.,!?;:]+$/g, '').trim();
    value = value.replace(/^(the|a|an)\s+/i, '').trim();
    return value;
}

function resolvePronounName(name, speaker) {
    const clean = String(name ?? '').trim();
    const lower = clean.toLowerCase();
    if (['i', 'me', 'my', 'myself'].includes(lower)) {
        if (speaker?.name && !['Unknown', 'User', 'System'].includes(speaker.name)) return speaker.name;
        return clean;
    }
    if (['you', 'your', 'yourself'].includes(lower)) return 'User';
    return clean;
}

function splitSentences(text) {
    return String(text ?? '')
        .split(/\n+|(?<=[.!?])\s+/)
        .map(part => part.trim())
        .filter(part => part.length >= 3);
}

function knowledgeStateForVerb(verb) {
    const value = String(verb || '').toLowerCase();
    if (['knows', 'remembers', 'learned', 'learned that', 'discovered', 'discovered that', 'said', 'said that', 'told', 'claims'].includes(value)) return 'known';
    if (['believes', 'thinks'].includes(value)) return 'believed';
    if (['suspects', 'heard', 'heard that'].includes(value)) return 'suspected';
    if (value === 'denies') return 'disbelieved';
    if (value === 'forgot') return 'unknown';
    return 'known';
}

function truthStatusForEvidence(evidenceKind) {
    if (evidenceKind === 'user_confirmed_canon') return 'true';
    if (evidenceKind === 'rumour') return 'disputed';
    return 'unknown';
}

function makeCandidate(recordType, data, claimKey, evidence, evidenceKind, confidence, establishedTruth) {
    return {
        recordType,
        data,
        claimKey,
        evidenceKind,
        confidence,
        establishedTruth,
        evidence,
    };
}

export function extractClaimsFromMessage(message, context = {}) {
    const text = getMessageText(message);
    if (!text.trim()) return [];
    const speaker = context.speaker || getSpeakerAttribution(message);
    const messageId = context.messageId ?? message?.id ?? message?.messageId ?? null;
    const messageIndex = Number.isInteger(context.messageIndex) ? context.messageIndex : null;
    const chatId = context.chatId ?? null;
    const timestamp = context.timestamp !== undefined ? context.timestamp : extractGenuineTimestamp(message);
    const messageRevision = Number.isInteger(context.messageRevision) ? context.messageRevision : 1;
    const contentHash = context.contentHash || hashContent(text);
    const swipeId = context.swipeId ?? message?.swipe_id ?? message?.swipeId ?? null;
    const isUser = Boolean(context.isUser ?? message?.is_user ?? message?.isUser);
    const isSystem = Boolean(context.isSystem ?? message?.is_system ?? message?.isSystem);
    const options = context.options || {};
    const messageKind = classifyEvidenceKind(text, message, { ...options, messageId });
    const candidates = [];

    for (const rawSentence of splitSentences(text)) {
        if (rawSentence.endsWith('?') || QUESTION_START_RE.test(rawSentence)) continue;
        const sentence = rawSentence.replace(LEADING_MARKER_RE, '').trim();
        if (!sentence) continue;
        const matchSentence = sentence.replace(/[.!?]+$/g, '').trim();
        if (!matchSentence) continue;
        const sentenceKind = classifyEvidenceKind(sentence, message, { ...options, messageId });
        let evidenceKind = sentenceKind;
        if (messageKind === 'user_confirmed_canon') evidenceKind = 'user_confirmed_canon';
        else if (UNCONFIRMED_EVIDENCE_KINDS.includes(messageKind) && ESTABLISHED_EVIDENCE_KINDS.includes(sentenceKind)) evidenceKind = messageKind;
        const confidence = EVIDENCE_CONFIDENCE[evidenceKind];
        const establishedTruth = ESTABLISHED_EVIDENCE_KINDS.includes(evidenceKind);
        const evidence = buildEvidence({
            kind: evidenceKind,
            messageId,
            messageIndex,
            chatId,
            speaker: speaker.name,
            speakerId: speaker.entityId || null,
            timestamp,
            excerpt: rawSentence,
            confidence,
            messageRevision,
            contentHash,
            swipeId,
            isUser,
            isSystem,
        });

        let match = matchSentence.match(RELATIONSHIP_POSSESSIVE_RE);
        if (match) {
            const fromName = cleanEntityName(match[1]);
            const toName = cleanEntityName(match[2]);
            const relationshipType = match[3].toLowerCase();
            candidates.push(makeCandidate('relationship', {
                fromName,
                toName,
                relationshipType,
                description: sentence,
            }, `relationship:${normalizeKey(fromName)}:${normalizeKey(toName)}:${relationshipType}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(RELATIONSHIP_PLURAL_RE);
        if (match) {
            const fromName = cleanEntityName(match[1]);
            const toName = cleanEntityName(match[2]);
            const relationshipType = match[3].toLowerCase();
            candidates.push(makeCandidate('relationship', {
                fromName,
                toName,
                relationshipType,
                description: sentence,
            }, `relationship:${normalizeKey(fromName)}:${normalizeKey(toName)}:${relationshipType}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(RELATIONSHIP_SPEAKER_RE);
        if (match) {
            const fromName = resolvePronounName(speaker.name, speaker);
            const toName = cleanEntityName(match[1]);
            const relationshipType = match[3].toLowerCase();
            if (fromName && !['Unknown', 'System'].includes(fromName)) {
                candidates.push(makeCandidate('relationship', {
                    fromName,
                    toName,
                    relationshipType,
                    description: sentence,
                }, `relationship:${normalizeKey(fromName)}:${normalizeKey(toName)}:${relationshipType}`, evidence, evidenceKind, confidence, establishedTruth));
                continue;
            }
        }

        match = matchSentence.match(KNOWLEDGE_RE);
        if (match) {
            const holderName = resolvePronounName(match[1], speaker);
            const verb = match[2].toLowerCase();
            const claim = match[3].trim();
            candidates.push(makeCandidate('knowledge_claim', {
                claim,
                holderName,
                knowledgeState: knowledgeStateForVerb(verb),
                truthStatus: truthStatusForEvidence(evidenceKind),
            }, `knowledge:${normalizeKey(holderName)}:${normalizeKey(claim)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(KNOWLEDGE_NEGATIVE_RE);
        if (match) {
            const holderName = resolvePronounName(match[1], speaker);
            const claim = match[2].trim();
            candidates.push(makeCandidate('knowledge_claim', {
                claim,
                holderName,
                knowledgeState: 'unknown',
                truthStatus: truthStatusForEvidence(evidenceKind),
            }, `knowledge:${normalizeKey(holderName)}:${normalizeKey(claim)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }

        if (RULE_RE.test(matchSentence) && !/must be/i.test(sentence)) {
            candidates.push(makeCandidate('rule', {
                name: sentence,
                description: sentence,
                ruleType: 'world_rule',
                conditions: [],
                effects: [],
                enforcement: 'soft',
            }, `rule:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }

        match = matchSentence.match(EVENT_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const verb = match[2].toLowerCase();
            const objectName = cleanEntityName(match[3]);
            const locationName = LOCATION_VERBS.has(verb) ? objectName : '';
            const participantNames = LOCATION_VERBS.has(verb) ? [subjectName] : [subjectName, objectName];
            candidates.push(makeCandidate('event', {
                title: sentence,
                description: sentence,
                participantNames: participantNames.filter(Boolean),
                locationName,
                occurredAt: timestamp,
                outcome: '',
            }, `event:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }

        match = matchSentence.match(STATE_LOCATION_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = cleanEntityName(match[3]);
            candidates.push(makeCandidate('state', {
                subjectName,
                stateType: 'location',
                value,
                description: sentence,
            }, `state:location:${normalizeKey(subjectName)}:${normalizeKey(value)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(STATE_MOOD_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[3].trim();
            candidates.push(makeCandidate('state', {
                subjectName,
                stateType: 'mood',
                value,
                description: sentence,
            }, `state:mood:${normalizeKey(subjectName)}:${normalizeKey(value)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(STATE_STATUS_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].toLowerCase();
            candidates.push(makeCandidate('state', {
                subjectName,
                stateType: 'status',
                value,
                description: sentence,
            }, `state:status:${normalizeKey(subjectName)}:${normalizeKey(value)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }

        match = matchSentence.match(FACT_HAS_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'has',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_POSSESSIVE_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const predicate = match[2].trim();
            const value = match[3].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate,
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_CALLED_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'called',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_FROM_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'from',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_LIVES_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'lives_in',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_CAN_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'can',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_WAS_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'was',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_MUST_BE_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'must_be',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_MIGHT_BE_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'might_be',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_COULD_BE_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const value = match[2].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'could_be',
                value,
                qualifiers: {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
        match = matchSentence.match(FACT_IS_RE);
        if (match) {
            const subjectName = cleanEntityName(resolvePronounName(match[1], speaker));
            const article = match[2] || '';
            const value = match[3].trim();
            candidates.push(makeCandidate('fact', {
                statement: sentence,
                subjectName,
                predicate: 'is',
                value,
                qualifiers: article ? { article } : {},
            }, `fact:${normalizeKey(sentence)}`, evidence, evidenceKind, confidence, establishedTruth));
            continue;
        }
    }
    return candidates;
}
