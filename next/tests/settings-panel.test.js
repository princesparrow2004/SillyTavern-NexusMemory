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
        actions: { manualExtraction: async config => { calls += 1; return { summary: 'Started ' + config.selection.count + ' messages.' }; } },
        getTranscriptCount: () => 12,
    });
    const root = panel.mount();
    const buttons = [...root.querySelectorAll('.nm-next-settings-actions button')];
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].textContent, 'Manual Memory Extraction');
    assert.equal(root.querySelectorAll('.nm-next-tab').length, 4);
    assert.ok(panel.getTabContainer('memories'));
    assert.ok(panel.getTabContainer('portraits'));
    panel.tabButtons.settings.click();
    assert.equal(panel.getTabContainer('settings').hidden, false);
    assert.equal(panel.getTabContainer('overview').hidden, true);
    buttons[0].click();
    const dialog = root.querySelector('.nm-next-manual-extraction-dialog');
    assert.ok(dialog);
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.querySelector('[aria-label="Number of messages"]').value, '12');
    const mode = dialog.querySelector('[aria-label="Message selection"]');
    mode.value = 'last'; mode.dispatchEvent(new dom.window.Event('change'));
    dialog.querySelector('[aria-label="Number of messages"]').value = '5';
    [...dialog.querySelectorAll('button')].find(item => item.textContent === 'Start Extraction').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.match(panel.statusElement.textContent, /Started 5 messages/);
    panel.unmount();
    dom.window.close();
});

test('Overview exposes one master import action and displays its completion summary', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({
        document: dom.window.document,
        repository: makeRepository(),
        actions: { importMemory: async () => ({ summary: 'Imported 12 memory records and 4 character portraits.' }) },
    });
    const root = panel.mount();
    const button = [...root.querySelectorAll('.nm-next-settings-actions button')].find(item => item.textContent === 'Import package / backup');
    assert.ok(button);
    button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(panel.statusElement.textContent, 'Imported 12 memory records and 4 character portraits.');
    panel.unmount();
    dom.window.close();
});

test('modern workspace tabs expose correct ARIA state and Overview metrics update', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    assert.ok(root.querySelector('.nm-next-brand'));
    assert.ok(root.querySelector('.nm-next-overview-hero'));
    assert.equal(panel.tabButtons.overview.getAttribute('role'), 'tab');
    assert.equal(panel.tabButtons.overview.getAttribute('aria-selected'), 'true');
    panel.tabButtons.memories.click();
    assert.equal(panel.tabButtons.memories.getAttribute('aria-selected'), 'true');
    assert.equal(panel.tabButtons.memories.tabIndex, 0);
    panel.setOverviewStats({ records: 279, active: 270, pinned: 4, conflicts: 2 });
    assert.equal(root.querySelector('[data-metric="records"]').textContent, '279');
    assert.equal(root.querySelector('[data-metric="active"]').textContent, '270');
    assert.equal(root.querySelector('[data-metric="pinned"]').textContent, '4');
    assert.equal(root.querySelector('[data-metric="conflicts"]').textContent, '2');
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

test('settings panel provides compact feature tabs and a dedicated library/portrait surface', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    assert.deepEqual([...root.querySelectorAll('.nm-next-tab-label')].map(label => label.textContent), [
        'Overview', 'Library', 'Settings', 'Portraits',
    ]);
    panel.tabButtons.memories.click();
    assert.equal(panel.getTabContainer('memories').hidden, false);
    panel.tabButtons.portraits.click();
    assert.equal(panel.getTabContainer('portraits').hidden, false);
    panel.unmount();
    dom.window.close();
});


test('new workspace composition provides icon-led navigation and separate mobile/desktop layout hooks', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    assert.ok(root.querySelector('.nm-next-app-header'));
    assert.ok(root.querySelector('.nm-next-workspace'));
    assert.ok(root.querySelector('.nm-next-sidebar'));
    assert.ok(root.querySelector('.nm-next-main'));
    assert.equal(root.querySelectorAll('.nm-next-tab-icon').length, 4);
    assert.deepEqual([...root.querySelectorAll('.nm-next-tab-label')].map(node => node.textContent), [
        'Overview', 'Library', 'Settings', 'Portraits',
    ]);
    assert.ok(root.querySelector('.nm-next-hero-meta'));
    assert.ok(root.querySelector('.nm-next-sidebar-foot'));
    panel.unmount();
    dom.window.close();
});


test('workspace mounts collapsed in a native SillyTavern extension drawer and toggles accessibly', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    const extension = dom.window.document.querySelector('#nexus-memory-next-extension.extension_container');
    const header = extension?.querySelector('.nm-next-drawer-header');
    const content = extension?.querySelector('.inline-drawer-content');
    assert.ok(extension);
    assert.ok(header);
    assert.ok(content);
    assert.equal(header.getAttribute('aria-expanded'), 'false');
    assert.equal(content.hidden, true);
    header.click();
    assert.equal(header.getAttribute('aria-expanded'), 'true');
    assert.equal(content.hidden, false);
    header.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(header.getAttribute('aria-expanded'), 'false');
    assert.equal(content.hidden, true);
    assert.equal(root.parentElement, content);
    panel.unmount();
    assert.equal(dom.window.document.getElementById('nexus-memory-next-extension'), null);
    dom.window.close();
});


test('storage section exposes distinct wired current-chat and all-stories reset actions', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    const calls = [];
    const panel = new SettingsPanel({
        document: dom.window.document,
        repository,
        actions: {
            clearCurrentChat: async () => { calls.push('current'); return { summary: 'Current chat cleared.' }; },
            clearAllStories: async () => { calls.push('all'); return { summary: 'All stories cleared.' }; },
        },
    });
    const root = panel.mount();
    const section = root.querySelector('.nm-next-data-management');
    assert.ok(section);
    assert.match(section.textContent, /Extension settings are kept/);
    const current = section.querySelector('[data-action="clear-current-chat"]');
    const all = section.querySelector('[data-action="clear-all-stories"]');
    assert.ok(current);
    assert.ok(all);
    current.click();
    all.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['current', 'all']);
    assert.match(panel.statusElement.textContent, /All stories cleared/);
    panel.unmount();
    dom.window.close();
});


test('settings panel displays live completed/total extraction progress', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    panel.setExtractionProgress({ state: 'running', completed: 1, attempted: 1, total: 200, failed: 0 });
    const progress = root.querySelector('.nm-next-extraction-progress');
    assert.ok(progress);
    assert.equal(progress.querySelector('progress').max, 100);
    assert.equal(progress.querySelector('progress').value, 0.5);
    assert.equal(progress.querySelector('small').textContent, '1 / 200 messages processed');
    assert.match(progress.querySelector('div').textContent, /running/);
    panel.unmount();
    dom.window.close();
});


test('manual extraction dialog supports custom inclusive ranges and engine combinations', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    let submitted = null;
    const panel = new SettingsPanel({
        document: dom.window.document, repository: makeRepository(), getTranscriptCount: () => 20,
        actions: { manualExtraction: async value => { submitted = value; return { summary:'Custom range accepted.' }; } },
    });
    const root = panel.mount();
    root.querySelector('.nm-next-settings-actions button').click();
    const dialog = root.querySelector('.nm-next-manual-extraction-dialog');
    const engine = dialog.querySelector('[aria-label="Extraction engines"]');
    engine.value = 'custom'; engine.dispatchEvent(new dom.window.Event('change'));
    dialog.querySelector('input[value="dynamicWiki"]').checked = false;
    dialog.querySelector('input[value="wkw"]').checked = true;
    const range = dialog.querySelector('[aria-label="Message selection"]');
    range.value = 'custom'; range.dispatchEvent(new dom.window.Event('change'));
    dialog.querySelector('[aria-label="Start message"]').value = '4';
    dialog.querySelector('[aria-label="End message"]').value = '9';
    [...dialog.querySelectorAll('button')].find(item => item.textContent === 'Start Extraction').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(submitted, { engines:['characterStates','wkw'], selection:{mode:'custom',start:4,end:9} });
    panel.unmount(); dom.window.close();
});


test('global extraction progress remains in the workspace header across every tab', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    const progress = root.querySelector('.nm-next-extraction-progress');
    const header = root.querySelector('.nm-next-app-header');
    assert.ok(progress);
    assert.equal(progress.parentElement, header);
    assert.equal(progress.hidden, true, 'idle progress must not occupy header space');
    panel.setExtractionProgress({ state: 'running', completed: 0, attempted: 0, total: 2 });
    for (const tab of ['overview','memories','settings','portraits']) {
        panel.activateTab(tab);
        assert.equal(progress.isConnected, true);
        assert.equal(progress.hidden, false);
        assert.equal(progress.parentElement, header);
    }
    panel.setExtractionProgress({ state: 'completed', completed: 2, attempted: 2, total: 2 });
    assert.equal(progress.hidden, false, 'terminal progress remains visible for review');
    panel.setExtractionProgress({ state: 'idle', completed: 0, attempted: 0, total: 0 });
    assert.equal(progress.hidden, true, 'reset idle progress is hidden');
    panel.unmount();
    dom.window.close();
});


test('settings panel selects and tests a SillyTavern Connection Manager profile', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    const calls = [];
    const panel = new SettingsPanel({
        document: dom.window.document,
        repository,
        getConnectionProfiles: () => [{ id: 'profile-1', name: 'Story API', api: 'openai', model: 'story-model' }],
        actions: {
            testConnection: async () => {
                calls.push('tested');
                return { ok: true, profile: 'Story API', model: 'story-model' };
            },
        },
    });
    const root = panel.mount();
    const mode = root.querySelector('[data-setting-path="extraction.connectionMode"]');
    assert.ok(mode);
    assert.deepEqual([...mode.options].map(option => option.value), ['active-platform', 'connection-manager', 'openai-compatible', 'gemini-rest']);
    const apiKey = root.querySelector('[data-setting-path="extraction.apiKey"]');
    assert.equal(apiKey.type, 'password', 'direct API keys should be masked in the settings UI');
    const select = root.querySelector('[data-setting-path="extraction.connectionProfileId"]');
    assert.ok(select, 'connection profile selector should be visible in Settings');
    assert.equal(select.options[0].textContent, 'Use active SillyTavern connection');
    assert.equal([...select.options].some(option => option.value === 'profile-1' && /Story API/.test(option.textContent)), true);
    mode.value = 'connection-manager';
    mode.dispatchEvent(new dom.window.Event('change'));
    select.value = 'profile-1';
    select.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repository.current().extraction.connectionProfileId, 'profile-1');
    assert.equal(repository.current().extraction.connectionMode, 'connection-manager');
    const testButton = root.querySelector('.nm-next-test-connection');
    assert.equal(testButton.disabled, false);
    testButton.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['tested']);
    assert.match(root.querySelector('.nm-next-settings-status').textContent, /Connection successful: Story API/);
    panel.unmount();
    dom.window.close();
});


test('progress explains when messages process but produce no memory records', () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const panel = new SettingsPanel({ document: dom.window.document, repository: makeRepository() });
    const root = panel.mount();
    panel.setExtractionProgress({
        state: 'completed', completed: 2, attempted: 2, total: 2,
        recordsExtracted: 0, recordsCreated: 0, recordsMerged: 0, emptyExtractions: 2,
    });
    const detail = root.querySelector('.nm-next-extraction-progress-detail').textContent;
    assert.match(detail, /2 \/ 2 messages processed/);
    assert.match(detail, /0 records returned/);
    assert.match(detail, /2 messages produced no records/);
    panel.unmount();
    dom.window.close();
});


test('workspace actions show contextual running and completed operation progress', async () => {
    const dom = new JSDOM('<div id="extensions_settings"></div>');
    const repository = makeRepository();
    let resolveAction;
    const panel = new SettingsPanel({
        document: dom.window.document,
        repository,
        actions: { generateRecap: () => new Promise(resolve => { resolveAction = resolve; }) },
    });
    const root = panel.mount();
    const progress = root.querySelector('.nm-next-extraction-progress');
    assert.equal(progress.hidden, true);
    [...root.querySelectorAll('button')].find(button => button.textContent === 'Generate recap').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(progress.hidden, false);
    assert.match(root.querySelector('.nm-next-extraction-progress-label').textContent, /Generate recap: running/);
    resolveAction({ summary: 'Recap generated.' });
    await new Promise(resolve => setImmediate(resolve));
    assert.match(root.querySelector('.nm-next-extraction-progress-label').textContent, /Generate recap: completed/);
    assert.equal(root.querySelector('.nm-next-extraction-progress-detail').textContent, 'Recap generated.');
    root.querySelector('.nm-next-progress-dismiss').click();
    assert.equal(progress.hidden, true, 'dismissing terminal progress returns the card to idle');
    panel.unmount();
    dom.window.close();
});


test('AI connection mode persists and shows only relevant settings',async()=>{
 const dom=new JSDOM('<div id="extensions_settings"></div>'); const repository=makeRepository();
 const panel=new SettingsPanel({document:dom.window.document,repository,getConnectionProfiles:()=>[{id:'profile-a',name:'Managed',model:'managed-model'}]});
 const root=panel.mount(); assert.equal(root.querySelector('[data-setting-path="extraction.providerId"]'),null);
 const mode=root.querySelector('[data-setting-path="extraction.connectionMode"]'); const field=p=>root.querySelector('[data-setting-path="'+p+'"]').closest('label');
 mode.value='connection-manager'; mode.dispatchEvent(new dom.window.Event('change')); await new Promise(r=>setImmediate(r));
 assert.equal(repository.current().extraction.connectionMode,'connection-manager'); assert.equal(field('extraction.connectionProfileId').hidden,false);
 for(const p of ['extraction.endpointUrl','extraction.model','extraction.apiKey'])assert.equal(field(p).hidden,true);
 mode.value='active-platform';mode.dispatchEvent(new dom.window.Event('change'));await new Promise(r=>setImmediate(r));
 assert.equal(field('extraction.connectionProfileId').hidden,true);
 mode.value='openai-compatible';mode.dispatchEvent(new dom.window.Event('change'));await new Promise(r=>setImmediate(r));
 for(const p of ['extraction.endpointUrl','extraction.model','extraction.apiKey'])assert.equal(field(p).hidden,false);
 panel.unmount();dom.window.close();
});
