import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { settingsDefaults } from '../src/config/settings.js';
import { SettingsPanel } from '../src/ui/settings-panel.js';

function clone(value) { return structuredClone(value); }
function merge(target, source) {
    for (const [key, value] of Object.entries(source)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (!target[key] || typeof target[key] !== 'object') target[key] = {};
            merge(target[key], value);
        } else target[key] = value;
    }
    return target;
}
function makeRepository() {
    let current = clone(settingsDefaults);
    return {
        get(path = '') { return path ? path.split('.').reduce((value, key) => value?.[key], current) : clone(current); },
        async update(patch) { current = merge(current, patch); return clone(current); },
        current: () => current,
    };
}

test('settings panel renders schema-driven controls and saves changed values', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    const panel = new SettingsPanel({ document: dom.window.document, repository });
    const root = panel.mount();
    assert.ok(root.querySelector('[data-setting-path="general.enabled"]'));
    assert.ok(root.querySelector('[data-setting-path="ingestion.triggerMode"]'));
    assert.ok(root.querySelector('[data-setting-path="ica.avatarSize"]'));
    const enabled = root.querySelector('[data-setting-path="general.enabled"]');
    enabled.checked = false;
    enabled.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repository.current().general.enabled, false);
    const trigger = root.querySelector('[data-setting-path="ingestion.triggerMode"]');
    trigger.value = 'debounce';
    trigger.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repository.current().ingestion.triggerMode, 'debounce');
    panel.unmount();
    assert.equal(dom.window.document.getElementById('nexus-memory-next-settings'), null);
    dom.window.close();
});

test('category and custom prompt controls save through the same settings repository', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    const panel = new SettingsPanel({ document: dom.window.document, repository });
    const root = panel.mount();
    const category = root.querySelector('[data-setting-path="extraction.categories.facts"]');
    assert.ok(category);
    category.checked = false;
    category.dispatchEvent(new dom.window.Event('change'));
    const lorebookCategory = root.querySelector('[data-setting-path="lorebook.syncCategories.recaps"]');
    assert.ok(lorebookCategory);
    lorebookCategory.checked = true;
    lorebookCategory.dispatchEvent(new dom.window.Event('change'));
    const ranking = root.querySelector('[data-setting-path="retrieval.ranking.relevance"]');
    assert.ok(ranking);
    ranking.value = '0.6';
    ranking.dispatchEvent(new dom.window.Event('change'));
    const prompt = [...root.querySelectorAll('textarea')][0];
    prompt.value = 'Use concise atomic facts.';
    prompt.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repository.current().extraction.categories.facts, false);
    assert.equal(repository.current().prompts.extraction, 'Use concise atomic facts.');
    assert.equal(repository.current().lorebook.syncCategories.includes('recaps'), true);
    assert.equal(repository.current().retrieval.ranking.relevance, 0.6);
    assert.equal(root.querySelector('[data-setting-path="extraction.promptProfile"]'), null);
    assert.equal(root.querySelectorAll('textarea').length, 1);
    panel.unmount();
    dom.window.close();
});

test('only available action handlers are rendered and actions report completion', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    let calls = 0;
    const panel = new SettingsPanel({
        document: dom.window.document,
        repository,
        actions: { ingestNow: async () => { calls += 1; return { processed: 2 }; } },
    });
    const root = panel.mount();
    const buttons = root.querySelectorAll('button');
    assert.equal(buttons.length, 1);
    buttons[0].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.match(panel.statusElement.textContent, /completed/);
    panel.unmount();
    dom.window.close();
});

test('Lorebook sync action is rendered only when a real handler is supplied', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    let calls = 0;
    const panel = new SettingsPanel({ document: dom.window.document, repository, actions: { syncLorebook: async () => { calls += 1; return { written: 1 }; } } });
    const root = panel.mount();
    const button = [...root.querySelectorAll('button')].find(item => item.textContent === 'Preview and sync Lorebook');
    assert.ok(button);
    button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    panel.unmount();
    dom.window.close();
});
