import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, isPlainObject } from '../core/validation.js';

const CONTEXT_KEYS = Object.freeze([
    'connectionManager',
    'connectionProfiles',
    'selectedProfile',
    'profile',
    'api',
    'provider',
    'model',
    'chatCompletionSettings',
    'generation_settings',
    'generationSettings',
    'textgen_settings',
    'preset',
    'presets',
    'presetName',
    'customHeaders',
    'headers',
    'gemini',
    'thinking',
    'noThink',
    'disableThinking',
    'geminiBlockNone',
    'providerOptions',
    'providerSpecificOptions',
    'generationParameters',
    'generationParams',
    'params',
    'temperature',
    'maxTokens',
    'topP',
    'topK',
    'frequencyPenalty',
    'presencePenalty',
    'stop',
    'seed',
    'stream',
    'apiUrl',
    'custom_url',
    'secretId',
    'reasoningEffort',
    'thinkingBudget',
    'includeThoughts',
    'safetySettings',
]);

const EXTENSION_KEYS = Object.freeze([
    'connectionManager',
    'connectionProfiles',
    'chatCompletionSettings',
    'generation_settings',
    'generationSettings',
    'presets',
    'customHeaders',
    'providerOptions',
    'providerSpecificOptions',
]);

function pickKeys(source, keys) {
    const out = {};
    if (!isPlainObject(source)) return out;
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
            out[key] = deepClone(source[key]);
        }
    }
    return out;
}

export function captureGenerationConfig(platform) {
    const context = typeof platform?.getContext === 'function' ? (platform.getContext() || {}) : {};
    const extensionSettings = typeof platform?.getExtensionSettings === 'function' ? (platform.getExtensionSettings() || {}) : {};
    return {
        context: pickKeys(context, CONTEXT_KEYS),
        extensionSettings: pickKeys(extensionSettings, EXTENSION_KEYS),
    };
}

function diffValues(before, after, path, out) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (isPlainObject(before) && isPlainObject(after)) {
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        for (const key of keys) {
            const nextPath = path ? `${path}.${key}` : key;
            if (!Object.prototype.hasOwnProperty.call(before, key) || !Object.prototype.hasOwnProperty.call(after, key)) {
                out.push(nextPath);
            } else {
                diffValues(before[key], after[key], nextPath, out);
            }
        }
        return;
    }
    out.push(path || 'value');
}

export class GenerationConfigGuard {
    constructor(platform = null) {
        this.platform = platform;
        this.baseline = null;
    }

    snapshot() {
        return captureGenerationConfig(this.platform);
    }

    capture() {
        this.baseline = this.snapshot();
        return deepClone(this.baseline);
    }

    verify() {
        const current = this.snapshot();
        const before = this.baseline || current;
        const changedKeys = [];
        diffValues(before, current, '', changedKeys);
        return {
            unchanged: changedKeys.length === 0,
            changedKeys,
            before: deepClone(before),
            after: deepClone(current),
        };
    }

    assertUnchanged() {
        const result = this.verify();
        if (!result.unchanged) {
            throw new NexusError('Nexus Memory detected a change to SillyTavern generation configuration', {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { changedKeys: result.changedKeys },
            });
        }
        return result;
    }
}
