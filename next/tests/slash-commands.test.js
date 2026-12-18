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
        },
    });
    await service.register();
    assert.deepEqual(JSON.parse(await service.handle('ingest')), { queued: true });
    assert.deepEqual(JSON.parse(await service.handle('wkw')), { queued: true });
    assert.match(await service.handle('reset'), /intentionally unavailable/);
    assert.match(await service.handle('recap'), /not available/);
    assert.deepEqual(calls, ['ingest', 'wkw']);
});
