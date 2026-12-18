const CONTEXT_KEYS = Object.freeze([
    'connectionManager','connectionProfiles','selectedProfile','profile','api','provider','model',
    'chatCompletionSettings','generation_settings','generationSettings','textgen_settings','preset',
    'presets','presetName','customHeaders','headers','gemini','thinking','noThink','disableThinking',
    'geminiBlockNone','providerOptions','providerSpecificOptions','generationParameters','generationParams',
    'params','temperature','maxTokens','topP','topK','frequencyPenalty','presencePenalty','stop','seed',
    'stream','apiUrl','custom_url','secretId','reasoningEffort','thinkingBudget','includeThoughts','safetySettings',
]);
const EXTENSION_KEYS = Object.freeze([
    'connectionManager','connectionProfiles','chatCompletionSettings','generation_settings',
    'generationSettings','presets','customHeaders','providerOptions','providerSpecificOptions',
]);

function clone(value) {
    if (value === undefined) return undefined;
    try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value)); }
}
function pick(source, keys) {
    const result = {};
    if (!source || typeof source !== 'object') return result;
    for (const key of keys) if (Object.prototype.hasOwnProperty.call(source, key)) result[key] = clone(source[key]);
    return result;
}
function stable(value) {
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
    return JSON.stringify(value);
}

export function captureGenerationConfig(context = {}) {
    return {
        context: pick(context, CONTEXT_KEYS),
        extensionSettings: pick(context.extensionSettings, EXTENSION_KEYS),
    };
}

export function verifyGenerationConfigUnchanged(before, after) {
    const changedKeys = [];
    const visit = (left, right, path) => {
        if (stable(left) === stable(right)) return;
        if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
            for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) visit(left[key], right[key], path ? path + '.' + key : key);
        } else changedKeys.push(path || 'value');
    };
    visit(before, after, '');
    return { unchanged: changedKeys.length === 0, changedKeys };
}

export async function runWithGenerationConfigGuard(context, operation) {
    const before = captureGenerationConfig(context);
    const result = await operation();
    const verification = verifyGenerationConfigUnchanged(before, captureGenerationConfig(context));
    if (!verification.unchanged) {
        const error = new Error('Nexus Memory detected a change to SillyTavern generation configuration');
        error.code = 'GENERATION_CONFIG_CHANGED';
        error.changedKeys = verification.changedKeys;
        throw error;
    }
    return result;
}
