import { ConfigStore } from '../core/config.js';

export function createSettingsStore(options = {}) {
    return new ConfigStore({
        namespace: 'nexusMemoryV2',
        ...options,
    });
}
