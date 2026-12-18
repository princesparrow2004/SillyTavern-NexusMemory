import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { InlineAvatarRenderer } from '../src/compatibility/ica/inline-renderer.js';

function setup(html = '<div id="chat"></div>', avatar = { assetId: 'ari', url: '/characters/ari.png' }) {
    const dom = new JSDOM(html, { url: 'http://localhost/' });
    const calls = [];
    const registry = {
        async resolve(scopeId, character, variant) {
            calls.push({ scopeId, characterId: character.id, variant });
            return avatar;
        },
    };
    const revoked = [];
    const renderer = new InlineAvatarRenderer({
        document: dom.window.document,
        avatarRegistry: registry,
        createObjectURL: () => 'blob:test-avatar',
        revokeObjectURL: url => revoked.push(url),
    });
    return { dom, renderer, calls, revoked };
}

test('renders a character photo beside a matching name without changing message data', async () => {
    const { dom, renderer, calls } = setup('<div id="chat"><div class="mes" mesid="0"><div class="mes_text">Ari Voss entered the room.</div></div></div>');
    const message = { name: 'Ari Voss', mes: 'Ari Voss entered the room.', isUser: false };
    const element = dom.window.document.querySelector('.mes');
    const changed = await renderer.renderMessage({
        scopeId: 'story-a',
        messageElement: element,
        message,
        characters: [{ id: 'ari', name: 'Ari Voss' }],
        settings: { enabled: true, messageScope: 'both', nameMatch: 'first-and-full', avatarSize: 32, avatarShape: 'circle' },
    });
    assert.equal(changed, true);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1);
    assert.equal(element.querySelector('.nm-next-ica-avatar').getAttribute('src'), '/characters/ari.png');
    assert.equal(element.querySelector('.nm-next-ica-name').textContent, 'Ari Voss');
    assert.equal(message.mes, 'Ari Voss entered the room.');
    assert.equal(calls.length, 1);
    dom.window.close();
});

test('does not decorate code blocks and repeated unchanged rendering is idempotent', async () => {
    const { dom, renderer } = setup('<div id="chat"><div class="mes"><div class="mes_text"><code>Ari Voss</code><p>Ari Voss spoke.</p></div></div></div>');
    const element = dom.window.document.querySelector('.mes');
    const args = {
        scopeId: 'story-a',
        messageElement: element,
        message: { isUser: false },
        characters: [{ id: 'ari', name: 'Ari Voss' }],
        settings: { messageScope: 'both', nameMatch: 'full' },
    };
    assert.equal(await renderer.renderMessage(args), true);
    assert.equal(element.querySelector('code .nm-next-ica-wrap'), null);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1);
    assert.equal(await renderer.renderMessage(args), false);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1);
    dom.window.close();
});

test('message scope and active-scene restrictions are respected', async () => {
    const { dom, renderer } = setup('<div id="chat"><div class="mes" is_user="true"><div class="mes_text">Ari arrived.</div></div></div>');
    const element = dom.window.document.querySelector('.mes');
    const base = {
        scopeId: 'story-a',
        messageElement: element,
        message: { isUser: true },
        characters: [{ id: 'ari', name: 'Ari Voss' }],
        settings: { messageScope: 'assistant', nameMatch: 'first-and-full' },
    };
    assert.equal(await renderer.renderMessage(base), false);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 0);
    const active = {
        ...base,
        settings: { messageScope: 'both', nameMatch: 'first-and-full', displayFrequency: 'active-scene' },
        sceneContext: {},
    };
    assert.equal(await renderer.renderMessage(active), false);
    dom.window.close();
});

test('binary image object URLs are cached and revoked during cleanup', async () => {
    const binary = { assetId: 'binary-ari', mimeType: 'image/png', data: new Uint8Array([1, 2, 3]) };
    const { dom, renderer, revoked } = setup('<div id="chat"><div class="mes"><div class="mes_text">Ari arrived.</div></div></div>', binary);
    const element = dom.window.document.querySelector('.mes');
    const args = {
        scopeId: 'story-a',
        messageElement: element,
        message: {},
        characters: [{ id: 'ari', name: 'Ari Voss' }],
        settings: { messageScope: 'both', nameMatch: 'first-and-full' },
    };
    await renderer.renderMessage(args);
    await renderer.renderMessage({ ...args, force: true });
    assert.equal(renderer.objectUrls.size, 1);
    assert.equal(renderer.cleanup(), true);
    assert.deepEqual(revoked, ['blob:test-avatar']);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 0);
    dom.window.close();
});

test('incremental rendering retains chat-wide first-mention frequency state', async () => {
    const { dom, renderer } = setup('<div id="chat"><div class="mes" mesid="0"><div class="mes_text">Ari arrived.</div></div><div class="mes" mesid="1"><div class="mes_text">Ari spoke again.</div></div>');
    const elements = [...dom.window.document.querySelectorAll('.mes')];
    const characters = [{ id: 'ari', name: 'Ari Voss' }];
    const settings = { messageScope: 'both', nameMatch: 'first-and-full', displayFrequency: 'first' };
    await renderer.renderAll({
        scopeId: 'story-a',
        messages: [
            { id: 'm1', index: 0, text: 'Ari arrived.', isUser: false },
            { id: 'm2', index: 1, text: 'Ari spoke again.', isUser: false },
        ],
        messageElements: elements,
        characters,
        settings,
    });
    assert.equal(elements[0].querySelectorAll('.nm-next-ica-wrap').length, 1);
    assert.equal(elements[1].querySelectorAll('.nm-next-ica-wrap').length, 0);
    const third = dom.window.document.createElement('div');
    third.className = 'mes';
    third.setAttribute('mesid', '2');
    third.innerHTML = '<div class="mes_text">Ari returned.</div>';
    dom.window.document.querySelector('#chat').appendChild(third);
    await renderer.renderMessage({
        scopeId: 'story-a',
        messageElement: third,
        message: { id: 'm3', text: 'Ari returned.', isUser: false },
        characters,
        settings,
    });
    assert.equal(third.querySelectorAll('.nm-next-ica-wrap').length, 0);
    dom.window.close();
});

test('does not borrow a scenario card thumbnail for a partial title mention and does not render initials alone', async () => {
    const { dom, renderer } = setup('<div id="chat"><div class="mes"><div class="mes_text">Lunmere stepped forward.</div></div></div>', null);
    const element = dom.window.document.querySelector('.mes');
    const changed = await renderer.renderMessage({
        scopeId: 'story-a', messageElement: element, message: {},
        characters: [{ id: 'scenario', name: 'Lunmere Magic Academy', avatarId: 'scenario-card' }],
        settings: { messageScope: 'both', nameMatch: 'first-and-full' },
    });
    assert.equal(changed, false);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 0);
    dom.window.close();
});


test('group-chat rendering decorates multiple present characters and cleans up on chat switch', async () => {
    const { dom, renderer } = setup('<div id="chat"><div class="mes" mesid="0"><div class="mes_text">Ari Voss and Mira Vale enter the archive.</div></div></div>');
    const element = dom.window.document.querySelector('.mes');
    const characters = [
        { id: 'ari', name: 'Ari Voss' },
        { id: 'mira', name: 'Mira Vale' },
    ];
    const rendered = await renderer.renderAll({
        scopeId: 'group-story',
        messages: [{ id: 'm1', index: 0, text: 'Ari Voss and Mira Vale enter the archive.', isUser: false }],
        messageElements: [element],
        characters,
        settings: { enabled: true, messageScope: 'both', nameMatch: 'first-and-full', displayFrequency: 'always' },
    });
    assert.equal(rendered, 1);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 2);
    assert.equal(renderer.cleanup({ scopeId: 'other-story' }), false);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 2);
    assert.equal(renderer.cleanup({ scopeId: 'group-story' }), true);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 0);
    const rerendered = await renderer.renderAll({
        scopeId: 'solo-story',
        messages: [{ id: 'm2', index: 0, text: 'Ari Voss returns.', isUser: false }],
        messageElements: [element],
        characters: [characters[0]],
        settings: { enabled: true, messageScope: 'both', nameMatch: 'first-and-full', displayFrequency: 'always' },
    });
    assert.equal(rerendered, 1);
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1);
    dom.window.close();
});


test('triggered alternate portraits decorate message text without mutating the saved message', async () => {
    const { dom, renderer, calls } = setup(
        '<div id="chat"><div class="mes" mesid="4"><div class="mes_text">Ari draws her sword and enters the archive.</div></div></div>',
    );
    const element = dom.window.document.querySelector('.mes');
    const message = { id: 'm4', mes: 'Ari draws her sword and enters the archive.', isUser: false };
    const changed = await renderer.renderMessage({
        scopeId: 'story-a',
        messageElement: element,
        message,
        characters: [{
            id: 'ari', name: 'Ari Voss', avatarMode: 'mapped', variantStrategy: 'triggered',
            imageMappings: [{ label: 'alternate', triggers: ['draws her sword'], priority: 10 }],
        }],
        settings: { enabled: true, messageScope: 'both', nameMatch: 'first-and-full', avatarMode: 'mapped', variantStrategy: 'triggered' },
    });
    assert.equal(changed, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].variant, 'alternate');
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1);
    assert.equal(element.querySelector('.nm-next-ica-name').textContent, 'Ari');
    assert.equal(message.mes, 'Ari draws her sword and enters the archive.');
    await renderer.renderMessage({
        scopeId: 'story-a',
        messageElement: element,
        message,
        characters: [{
            id: 'ari', name: 'Ari Voss', avatarMode: 'mapped', variantStrategy: 'triggered',
            imageMappings: [{ label: 'alternate', triggers: ['draws her sword'], priority: 10 }],
        }],
        settings: { enabled: true, messageScope: 'both', nameMatch: 'first-and-full', avatarMode: 'mapped', variantStrategy: 'triggered' },
    });
    assert.equal(element.querySelectorAll('.nm-next-ica-wrap').length, 1, 'unchanged message decorations must remain idempotent');
    dom.window.close();
});
