import test from 'node:test';
import assert from 'node:assert/strict';
import { IngestionScheduler } from '../src/application/ingestion/ingestion-scheduler.js';

function harness(settings) {
    const listeners = new Set();
    const calls = [];
    const timers = new Map();
    const statuses = [];
    let nextTimer = 1;
    const platform = {
        getActiveScope: () => ({ id: 'story-a' }),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const service = {
        async ingest({ scopeId }) {
            calls.push(scopeId);
            return { ok: true };
        },
    };
    const scheduler = new IngestionScheduler({
        service,
        getSettings: () => settings,
        onStatus: status => statuses.push(status),
        setTimer(callback, delay) {
            const id = nextTimer++;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimer(id) { timers.delete(id); },
    });
    return {
        scheduler, platform, calls, timers, statuses,
        emit(type, scopeId = 'story-a') {
            for (const listener of [...listeners]) listener({ type, scope: { id: scopeId } });
        },
        async runTimers() {
            const pending = [...timers.values()];
            timers.clear();
            for (const timer of pending) timer.callback();
            await new Promise(resolve => setImmediate(resolve));
        },
    };
}

test('message-count trigger is configurable and waits for its threshold', async () => {
    const h = harness({ general: { enabled: true }, ingestion: { automatic: true, triggerMode: 'message-count', triggerEveryMessages: 3 } });
    h.scheduler.start(h.platform);
    h.emit('messageReceived');
    h.emit('messageSent');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.calls.length, 0);
    h.emit('messageReceived');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls, ['story-a']);
    h.scheduler.stop();
});

test('debounce trigger resets its timer and flushes after the configured delay', async () => {
    const h = harness({ general: { enabled: true }, ingestion: { automatic: true, triggerMode: 'debounce', debounceMs: 500 } });
    h.scheduler.start(h.platform);
    h.emit('messageReceived');
    h.emit('messageReceived');
    assert.equal(h.timers.size, 1);
    assert.equal([...h.timers.values()][0].delay, 500);
    await h.runTimers();
    assert.deepEqual(h.calls, ['story-a']);
    h.scheduler.stop();
});

test('manual mode accumulates pending events without automatic extraction', async () => {
    const h = harness({ general: { enabled: true }, ingestion: { automatic: true, triggerMode: 'manual' } });
    h.scheduler.start(h.platform);
    h.emit('messageReceived');
    h.emit('messageReceived');
    assert.equal(h.calls.length, 0);
    await h.scheduler.flush();
    assert.deepEqual(h.calls, ['story-a']);
    h.scheduler.stop();
});

test('disabled automation, pause and irrelevant events do not trigger work', async () => {
    const h = harness({ general: { enabled: true }, ingestion: { automatic: false, triggerMode: 'message-count', triggerEveryMessages: 1 } });
    h.scheduler.start(h.platform);
    h.emit('messageReceived');
    h.scheduler.resume();
    h.emit('messageRendered');
    assert.equal(h.calls.length, 0);
    h.scheduler.stop();
});

test('chat changes reset pending work and bind future jobs to the new scope', async () => {
    const h = harness({ general: { enabled: true }, ingestion: { automatic: true, triggerMode: 'message-count', triggerEveryMessages: 1 } });
    h.scheduler.start(h.platform);
    h.emit('chatChanged', 'story-b');
    h.emit('messageReceived', 'story-b');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls, ['story-b']);
    h.scheduler.stop();
});

test('failed automatic work does not create a tight retry loop', async () => {
    let attempts = 0;
    const listeners = new Set();
    const timers = new Map();
    const scheduler = new IngestionScheduler({
        service: { async ingest() { attempts += 1; throw new Error('temporary'); } },
        getSettings: () => ({ ingestion: { automatic: true, triggerMode: 'message-count', triggerEveryMessages: 1 } }),
        setTimer: (callback, delay) => { timers.set(1, { callback, delay }); return 1; },
        clearTimer: id => timers.delete(id),
    });
    scheduler.start({
        getActiveScope: () => ({ id: 'story-a' }),
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    });
    for (const listener of listeners) listener({ type: 'messageReceived', scope: { id: 'story-a' } });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    scheduler.stop();
});
