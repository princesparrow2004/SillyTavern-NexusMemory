import { estimateTokens, formatKnowledgeRecord } from './knowledge-index.js';

const INSTRUCTIONS = [
    'You extract WKW (who knows what) updates as JSON for a story continuity engine.',
    'Return {"items":[...]} where each item has fact, knownBy, unknownTo, suspectedBy, falseBeliefs, hidingFrom, knowledgeCategory, acquisitionMethod, confidence, evidenceKind.',
    'Use only the raw context window and the relevant existing records provided.',
    'Do not invent facts. Preserve character-specific knowledge boundaries and uncertainty.',
].join(' ');

const OUTPUT_INSTRUCTION = 'Return JSON only: {"items":[...]}';

function formatMessage(descriptor) {
    return `[${descriptor.index}] ${descriptor.speaker}: ${descriptor.text}`;
}

export function buildWkwExtractionPrompt({ rawContext = [], relevantRecords = [], settings = {} } = {}) {
    const totalBudget = Math.max(100, Number.isInteger(settings.maxTokenBudget) ? settings.maxTokenBudget : 2000);
    const instructionTokens = estimateTokens(INSTRUCTIONS);
    const outputTokens = estimateTokens(OUTPUT_INSTRUCTION);
    const headerReserve = 24;
    const remaining = Math.max(0, totalBudget - instructionTokens - outputTokens - headerReserve);
    const rawBudget = Math.floor(remaining * 0.65);
    const relevantBudget = Math.max(0, remaining - rawBudget);

    const rawLines = [];
    let rawUsed = 0;
    for (let i = rawContext.length - 1; i >= 0; i--) {
        const line = formatMessage(rawContext[i]);
        const tokens = estimateTokens(line);
        if (rawUsed + tokens <= rawBudget) {
            rawLines.unshift(line);
            rawUsed += tokens;
        } else if (!rawLines.length && rawBudget > 0) {
            const maxChars = Math.max(0, rawBudget * 4 - 16);
            const clipped = line.slice(0, maxChars);
            rawLines.unshift(clipped);
            rawUsed += estimateTokens(clipped);
            break;
        } else {
            break;
        }
    }

    const relevantLines = [];
    let relevantUsed = 0;
    for (const record of relevantRecords) {
        const line = formatKnowledgeRecord(record);
        const tokens = estimateTokens(line);
        if (relevantUsed + tokens <= relevantBudget) {
            relevantLines.push(line);
            relevantUsed += tokens;
        } else {
            break;
        }
    }

    const parts = [INSTRUCTIONS];
    if (rawLines.length) parts.push(`Raw context window (last ${rawLines.length} messages):\n${rawLines.join('\n')}`);
    if (relevantLines.length) parts.push(`Relevant existing canonical knowledge records:\n${relevantLines.join('\n')}`);
    parts.push(OUTPUT_INSTRUCTION);
    let prompt = parts.join('\n\n');
    if (estimateTokens(prompt) > totalBudget) {
        const maxChars = Math.max(0, totalBudget * 4);
        prompt = prompt.slice(0, maxChars);
    }
    return prompt;
}
