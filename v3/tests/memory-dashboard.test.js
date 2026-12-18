import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { MemoryDashboard } from '../src/ui/memory-dashboard.js';
import { EntityIdentityResolver } from '../src/application/reconciliation/entity-identity-resolver.js';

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
    const card = h.dashboard.listElement.querySelector('.nm-next-dashboard-record');
    card.open = true;
    const buttons = card.querySelectorAll('button');
    [...buttons].find(button => button.textContent === 'Pin').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records[0].protection.pinned, true);
    const updatedButtons = h.dashboard.listElement.querySelectorAll('button');
    [...updatedButtons].find(button => button.textContent === 'Archive').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(h.document.records[0].lifecycle, 'archived');
    h.dashboard.unmount();
});

test('manual record edits are marked protected from automatic reconciliation', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    h.dashboard.listElement.querySelector('.nm-next-dashboard-record').open = true;
    [...h.dashboard.listElement.querySelectorAll('button')].find(button => button.textContent === 'Edit').click();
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
    h.dashboard.listElement.querySelector('.nm-next-dashboard-record').open = true;
    [...h.dashboard.listElement.querySelectorAll('button')].find(button => button.textContent === 'Edit').click();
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


test('expanded memory card places compact actions before body and keeps JSON hidden until requested', async () => {
    const h = setup();
    h.dashboard.mount();
    await h.dashboard.refresh();
    const card = h.dashboard.listElement.querySelector('.nm-next-dashboard-record');
    const actions = card.querySelector('.nm-next-dashboard-actions');
    const content = card.querySelector('.nm-next-dashboard-content');
    assert.ok(actions.compareDocumentPosition(content) & h.dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.deepEqual([...actions.querySelectorAll('button')].map(button => button.textContent),
        ['Edit', 'Pin', 'Archive', 'Inspect JSON']);
    assert.equal(card.querySelector('.nm-next-dashboard-detail'), null);
    const inspect = [...actions.querySelectorAll('button')].find(button => button.textContent === 'Inspect JSON');
    inspect.click();
    assert.ok(card.querySelector('.nm-next-dashboard-detail'));
    inspect.click();
    assert.equal(card.querySelector('.nm-next-dashboard-detail'), null);
    h.dashboard.unmount();
    h.dom.window.close();
});

test('ambiguous entity conflict offers one-tap canonical choices and merges evidence safely', async () => {
    const h = setup();
    const first = createMemoryRecord({ id: 'entity-a', type: 'entity', title: 'Ari Voss',
        content: { kind: 'person' }, sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
        knowledge: { visibility: 'public', knownBy: [] } }, h.document.scope);
    const candidate = createMemoryRecord({ id: 'entity-candidate', type: 'entity', title: 'Ari',
        content: { kind: 'person' }, sourceEvidence: [{ kind: 'observed_event', messageId: 'm2' }],
        knowledge: { visibility: 'public', knownBy: [] } }, h.document.scope);
    const second = createMemoryRecord({ id: 'entity-b', type: 'entity', title: 'Ari Vale',
        content: { kind: 'person' }, sourceEvidence: [], knowledge: { visibility: 'public', knownBy: [] } }, h.document.scope);
    h.document.records.push(first, second);
    h.document.metadata.conflicts = [{
        id: 'identity-conflict', reason: 'ambiguous-entity-identity', status: 'pending-review',
        candidateEntity: candidate, possibleEntityIds: ['entity-a', 'entity-b'],
    }];
    h.dashboard.identityResolver = { reconcileDuplicates: () => ({ document: h.document, merged: [] }) };
    h.dashboard.mount();
    await h.dashboard.refresh();
    const conflict = h.dashboard.root.querySelector('.nm-next-dashboard-entity-conflicts');
    assert.ok(conflict);
    const mergeButton = [...conflict.querySelectorAll('button')].find(button => button.textContent === 'Merge into Ari Voss');
    assert.ok(mergeButton);
    await h.dashboard._resolveEntityConflict('identity-conflict', 'entity-a');
    assert.equal(h.document.records.find(item => item.id === 'entity-a').sourceEvidence.length, 2);
    assert.equal(h.document.metadata.conflicts[0].status, 'resolved');
    h.dashboard.unmount();
    h.dom.window.close();
});

test('library exposes the duplicate reconciliation action', async () => {
    const h = setup();
    h.dashboard.identityResolver = { reconcileDuplicates: () => ({ document: h.document, merged: [] }) };
    h.dashboard.mount();
    await h.dashboard.refresh();
    assert.ok([...h.dashboard.root.querySelectorAll('button')].some(button => button.textContent === 'Reconcile duplicate entities'));
    h.dashboard.unmount();
    h.dom.window.close();
});


test('Library reconciliation button merges safe duplicates, persists the result and reports completion', async () => {
    const h = setup();
    h.document.records.push(createMemoryRecord({
        id: 'entity-short', type: 'entity', title: 'Celeste', content: { kind: 'person' },
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm2', excerpt: 'Celeste Rothwell unlocks the archive.' }],
        knowledge: { visibility: 'public', knownBy: [] },
    }, h.document.scope));
    h.document.records.push(createMemoryRecord({
        id: 'entity-full', type: 'entity', title: 'Celeste Rothwell', content: { kind: 'person' },
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm3' }],
        knowledge: { visibility: 'public', knownBy: [] },
    }, h.document.scope));
    h.dashboard.identityResolver = new EntityIdentityResolver();
    h.dashboard.mount();
    await h.dashboard.refresh();

    const button = [...h.dashboard.root.querySelectorAll('button')]
        .find(item => item.textContent === 'Reconcile duplicate entities');
    assert.ok(button);
    button.click();
    await new Promise(resolve => setImmediate(resolve));

    const activeEntities = h.document.records.filter(item => item.type === 'entity' && item.lifecycle === 'active');
    assert.equal(activeEntities.length, 1);
    assert.equal(activeEntities[0].title, 'Celeste Rothwell');
    assert.equal(activeEntities[0].sourceEvidence.length, 2);
    assert.match(h.dashboard.actionStatusElement.textContent, /1 duplicate entities merged/);
    assert.equal(button.disabled, false);
    h.dashboard.unmount();
    h.dom.window.close();
});


test('knowledge-claim records expose a dedicated WKW editor and persist knowledge fields safely', async () => {
    const h = setup();
    h.document.records.push(createMemoryRecord({
        id: 'wkw-edit',
        type: 'knowledge_claim',
        title: 'The archive key is hidden',
        content: 'The archive key is held by Mira.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'wkw-message' }],
        knowledge: { visibility: 'unknown', knownBy: [], notKnownBy: [], evidenceIds: [] },
        extensions: { wkw: {
            fact: 'The archive key is held by Mira.',
            knownBy: ['Mira'],
            unknownTo: ['Ari'],
            suspectedBy: [],
            hidingFrom: ['Ari'],
            falseBeliefs: [{ character: 'Ari', belief: 'The key was lost.' }],
            characterStates: [{ character: 'Mira', state: 'guarding the key' }],
            publicStatus: 'Unconfirmed',
        } },
    }, h.document.scope));
    h.dashboard.mount();
    await h.dashboard.refresh();
    const card = [...h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record')]
        .find(item => item.textContent.includes('The archive key is hidden'));
    assert.ok(card);
    [...card.querySelectorAll('button')].find(button => button.textContent === 'Edit WKW knowledge').click();
    const editor = card.querySelector('.nm-next-dashboard-wkw-editor');
    assert.ok(editor);
    editor.querySelector('[aria-label="WKW fact"]').value = 'Mira keeps the archive key.';
    editor.querySelector('[aria-label="Known by"]').value = 'Mira, Celeste';
    editor.querySelector('[aria-label="Unknown to"]').value = 'Ari';
    editor.querySelector('[aria-label="False beliefs JSON"]').value = '[{"character":"Ari","belief":"Mira lost it."}]';
    editor.querySelector('[aria-label="Character states JSON"]').value = '[{"character":"Mira","state":"hiding the key"}]';
    [...editor.querySelectorAll('button')].find(button => button.textContent === 'Save WKW knowledge').click();
    await new Promise(resolve => setImmediate(resolve));
    const saved = h.document.records.find(item => item.id === 'wkw-edit');
    assert.equal(saved.extensions.wkw.fact, 'Mira keeps the archive key.');
    assert.deepEqual(saved.extensions.wkw.knownBy, ['Mira', 'Celeste']);
    assert.deepEqual(saved.extensions.wkw.unknownTo, ['Ari']);
    assert.deepEqual(saved.extensions.wkw.falseBeliefs, [{ character: 'Ari', belief: 'Mira lost it.' }]);
    assert.deepEqual(saved.extensions.wkw.characterStates, [{ character: 'Mira', state: 'hiding the key' }]);
    assert.equal(saved.protection.manual, true);
    h.dashboard.unmount();
    h.dom.window.close();
});

test('WKW editor rejects malformed structured knowledge without persisting partial edits', async () => {
    const h = setup();
    h.document.records.push(createMemoryRecord({
        id: 'wkw-invalid', type: 'knowledge_claim', title: 'A secret', content: 'A secret.',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'wkw-invalid-message' }],
        knowledge: { visibility: 'unknown' },
        extensions: { wkw: { fact: 'A secret.', falseBeliefs: [], characterStates: [] } },
    }, h.document.scope));
    h.dashboard.mount();
    await h.dashboard.refresh();
    const card = [...h.dashboard.listElement.querySelectorAll('.nm-next-dashboard-record')]
        .find(item => item.textContent.includes('A secret'));
    [...card.querySelectorAll('button')].find(button => button.textContent === 'Edit WKW knowledge').click();
    const editor = card.querySelector('.nm-next-dashboard-wkw-editor');
    editor.querySelector('[aria-label="WKW fact"]').value = 'Changed but invalid';
    editor.querySelector('[aria-label="False beliefs JSON"]').value = '{broken';
    [...editor.querySelectorAll('button')].find(button => button.textContent === 'Save WKW knowledge').click();
    assert.match(editor.querySelector('[role="alert"]').textContent, /valid JSON/);
    assert.equal(h.document.records.find(item => item.id === 'wkw-invalid').content, 'A secret.');
    h.dashboard.unmount();
    h.dom.window.close();
});
