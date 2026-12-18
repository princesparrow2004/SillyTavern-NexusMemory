import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsRules } from '../src/config/settings.js';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

function collectJavaScript(directory) {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...collectJavaScript(fullPath));
        else if (entry.isFile() && entry.name.endsWith('.js')
            && fullPath !== join(sourceRoot, 'config/settings.js')
            && fullPath !== join(sourceRoot, 'ui/settings-panel.js')) files.push(fullPath);
    }
    return files;
}

const runtimeSource = collectJavaScript(sourceRoot).map(path => readFileSync(path, 'utf8')).join('\n');

test('every schema-driven settings control has a runtime consumer reference', () => {
    for (const path of Object.keys(settingsRules)) {
        if (path === 'schemaVersion') continue;
        const key = path.split('.').at(-1);
        assert.ok(runtimeSource.includes(key), 'No runtime consumer reference found for setting: ' + path);
    }
});

test('custom settings controls have runtime consumers and unsupported controls stay hidden', () => {
    for (const key of ['categories', 'syncCategories', 'extraction', 'relevance', 'recency', 'confidence', 'importance']) {
        assert.ok(runtimeSource.includes(key), 'Missing runtime consumer reference for custom setting: ' + key);
    }
    for (const key of [
        'promptProfile',
        'maxCacheEntries',
        'autoScanCharacterCards',
        'includeCategories',
        'defaultView',
        'compactMode',
        'showAdvancedSettings',
        'showJobDetails',
    ]) {
        assert.equal(Object.keys(settingsRules).some(path => path.endsWith(key)), false, 'Unsupported UI setting must remain hidden: ' + key);
    }
});
