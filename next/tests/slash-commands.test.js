import test from 'node:test';
import assert from 'node:assert/strict';
import { NextSlashCommands } from '../src/compatibility/slash-commands.js';

function host() {
    const commands = new Map();
    const context = {
        SlashCommand: { fromProps: props => props },
        SlashCommandArgument: { fromProps: props => props },
        ARGUMENT_TYPE: { STRING: 'STRING' },
        SlashCommandParser: {
            addCommandObject(command) { commands.set(command.name, command); },
            removeCommandObject(name) { commands.delete(name); },
        },
    };
    return { context, commands };
}

test('registers /nm and /nm-clip with the current SillyTavern parser and unregisters on teardown', async () => {
    const { context, commands } = host();
    const calls = [];
    const service = new NextSlashCommands({
        getHostContext: () => context,
        getStatus: async () => ({ records: 4 }),
        actions: { clip: async text => { calls.push(text); return { extracted: 1 }; } },
    });
    assert.equal(service.register(), true);
    assert.deepEqual(service.names, ['nm', 'nm-clip']);
    assert.match(await commands.get('nm').callback({}, 'help'), /Nexus Memory commands/);
    assert.deepEqual(JSON.parse(await commands.get('nm').callback({}, 'status')), { records: 4 });
    assert.deepEqual(JSON.parse(await commands.get('nm-clip').callback({}, 'A fact to remember')), { extracted: 1 });
    assert.deepEqual(calls, ['A fact to remember']);
    assert.equal(service.unregister(), true);
    assert.equal(commands.size, 0);
});

test('routes supported subcommands and reports unsupported host actions without unhandled rejections', async () => {
    const { context } = host();
    const calls = [];
    const service = new NextSlashCommands({
        getHostContext: () => context,
        actions: {
            ingest: async () => { calls.push('ingest'); return { queued: true }; },
            wkw: async () => { calls.push('wkw'); return { queued: true }; },
            recap: async () => { calls.push('recap'); return { generated: true }; },
            sync: async () => { calls.push('sync'); return { synced: 2 }; },
            migrate: async () => { calls.push('migrate'); return { previewReady: true }; },
            reset: async () => { calls.push('reset'); return { cancelled: true }; },
            reconcile: async (id, fields) => { calls.push(['reconcile', id, fields]); return { recordId: id, updatedFields: Object.keys(fields) }; },
        },
    });
    await service.register();
    assert.deepEqual(JSON.parse(await service.handle('ingest')), { queued: true });
    assert.deepEqual(JSON.parse(await service.handle('wkw')), { queued: true });
    assert.deepEqual(JSON.parse(await service.handle('recap')), { generated: true });
    assert.deepEqual(JSON.parse(await service.handle('sync')), { synced: 2 });
    assert.deepEqual(JSON.parse(await service.handle('migrate')), { previewReady: true });
    assert.deepEqual(JSON.parse(await service.handle('reset')), { cancelled: true });
    assert.deepEqual(JSON.parse(await service.handle('reconcile record-7 {"title":"Updated canon","confidence":0.8}')), {
        recordId: 'record-7', updatedFields: ['title', 'confidence'],
    });
    assert.match(await service.handle('reconcile'), /Usage: \/nm reconcile/);
    assert.match(await service.handle('reconcile record-7 []'), /must be a JSON object/);
    assert.deepEqual(calls.slice(0, 5), ['ingest', 'wkw', 'recap', 'sync', 'migrate']);
    assert.deepEqual(calls.slice(5), ['reset', ['reconcile', 'record-7', { title: 'Updated canon', confidence: 0.8 }]]);
});
