import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { MemoryDashboard } from '../src/ui/memory-dashboard.js';

function setup() {
    const dom = new JSDOM('<!doctype html><body><main id="root"></main></body>');
    const document = createMemoryDocument({ kind: 'chat', id: 'story-a' });
    document.records.push(createMemoryRecord({
        id: 'fact-a',
        type: 'fact',
        title: 'The north gate is sealed',
        content: 'Ari confirmed the north gate is sealed.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
        knowledge: { visibility: 'public' },
    }, document.scope));
    let scopeId = 'story-a';
    const store = {
        async loadDocument(id) { return id === 'story-a' ? structuredClone(document) : null; },
        async saveDocument(id, next) { if (id === 'story-a') Object.assign(document, structuredClone(next)); },
    };
    const dashboard = new MemoryDashboard({
        document: dom.window.document,
        container: dom.window.document.querySelector('#root'),
        store,
        getScope: () => scopeId,
        getSettings: () => ({ ui: { pageSize: 10 } }),
    });
    return { dom, document, store, dashboard, setScope: value => { scopeId = value; } };
}

test('dashboard renders scoped memory and supports search and category filters', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    assert.match(h.dashboard.healthElement.textContent, /1 records/);
    assert.equal(h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record').length, 1);
    const search = h.dashboard.root.querySelector('input[type="search"]');
    search.value = 'north gate';
    search.dispatchEvent(new h.dom.window.Event('input'));
    assert.equal(h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record').length, 1);
    search.value = 'not present';
    search.dispatchEvent(new h.dom.window.Event('input'));
    assert.equal(h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record').length, 0);
    h.dashboard.unmount();
});

test('dashboard reports live counts to Overview whenever scoped records refresh', async () => {
    const h = setup();
    const snapshots = [];
    h.dashboard.onStats = stats => snapshots.push(stats);
    h.dashboard.mount();
    await h.dashboard.refresh();
    assert.deepEqual(snapshots.at(-1), { records: 1, active: 1, pinned: 0, conflicts: 0 });
    h.document.records[0].protection.pinned = true;
    await h.dashboard.refresh();
    assert.equal(snapshots.at(-1).pinned, 1);
    h.dashboard.unmount();
});

test('dashboard refresh reloads records saved by an external package import', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    const imported = createMemoryRecord({
        id: 'imported-fact',
        type: 'fact',
        title: 'Imported memory',
        content: 'This record came from a package.',
        confidence: 1,
        sourceEvidence: [{ kind: 'direct_statement', excerpt: 'Package fixture', custom: true }],
        knowledge: { visibility: 'public' },
    }, h.document.scope);
    h.document.records.push(imported);
    await h.dashboard.refresh();
    assert.match(h.dashboard.healthElement.textContent, /2 records/);
    assert.match(h.dashboard.listElement.textContent, /Imported memory/);
    h.dashboard.unmount();
});

test('dashboard pin and archive actions persist only to the scoped memory document', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    const buttons = h.dashboard.listElement.querySelectorAll('button');
    buttons[2].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records[0].protection.pinned, true);
    const updatedButtons = h.dashboard.listElement.querySelectorAll('button');
    updatedButtons[3].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records[0].lifecycle, 'archived');
    h.dashboard.unmount();
});

test('manual record edits are marked protected from automatic reconciliation', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    h.dashboard.listElement.querySelectorAll('button')[1].click();
    const editor = h.dashboard.listElement.querySelector('.nm-next-dashboard-editor');
    editor.querySelector('input').value = 'Updated canon';
    editor.querySelector('textarea').value = 'Manually verified content.';
    editor.querySelectorAll('button')[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records[0].title, 'Updated canon');
    assert.equal(h.document.records[0].content, 'Manually verified content.');
    assert.equal(h.document.records[0].protection.manual, true);
    h.dashboard.unmount();
});

test('dashboard refuses to mutate if the active story changes after it was loaded', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    h.setScope('story-b');
    await assert.rejects(h.dashboard._mutate('fact-a', () => {}), /Active chat changed/);
    assert.equal(h.document.records[0].protection.pinned, false);
    h.dashboard.unmount();
});

test('library exposes WKW and tier filters and permits editing tier metadata', async () => {
    const h = setup();
    h.document.records.push(createMemoryRecord({
        id: 'wkw-a',
        type: 'knowledge_claim',
        title: 'Ari knows the gate code',
        content: 'Ari learned the gate code from Mira.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm2' }],
        knowledge: { visibility: 'character' },
    }, h.document.scope));
    h.document.records.push(createMemoryRecord({
        id: 'tier-a',
        type: 'fact',
        title: 'Academy rule',
        content: 'Students must register at dawn.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm3' }],
        knowledge: { visibility: 'public' },
        metadata: { tier: 'wiki' },
    }, h.document.scope));
    h.dashboard.mount();
    await h.dashboard.refresh();
    const filter = h.dashboard.root.querySelector('select');
    filter.value = 'wkw';
    filter.dispatchEvent(new h.dom.window.Event('change'));
    assert.equal(h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record').length, 1);
    assert.match(h.dashboard.listElement.textContent, /WKW/);
    filter.value = 'tiered';
    filter.dispatchEvent(new h.dom.window.Event('change'));
    assert.equal(h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record').length, 1);
    assert.match(h.dashboard.listElement.textContent, /Tier: wiki/);
    h.dashboard.listElement.querySelectorAll('button')[1].click();
    const editor = h.dashboard.listElement.querySelector('.nm-next-dashboard-editor');
    editor.querySelector('input[aria-label="Memory tier"]').value = 'chapters';
    editor.querySelectorAll('button')[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records.find(item => item.id === 'tier-a').metadata.tier, 'chapters');
    h.dashboard.unmount();
});


test('memory library uses compact expandable records with actions inside the expanded detail', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    const card = h.dashboard.listElement.querySelector('.nm-next-dashboard-record');
    assert.equal(card.tagName, 'DETAILS');
    assert.equal(card.open, false);
    assert.ok(card.querySelector(':scope > summary'));
    assert.ok(card.querySelector('.nm-next-dashboard-content'));
    assert.ok(card.querySelector('.nm-next-dashboard-actions'));
    card.querySelector(':scope > summary').click();
    assert.equal(card.open, true);
    h.dashboard.unmount();
    h.dom.window.close();
});
