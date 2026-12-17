import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, createMemorySink } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager, TaskQueue, createDeferred, sleep, withTimeout } from '../core/async.js';
import { ConfigStore } from '../core/config.js';
import { ErrorCodes, NexusError } from '../core/errors.js';
import {
    assertSchema,
    deepClone,
    deepMerge,
    getByPath,
    isPlainObject,
    normalizeStringArray,
    setByPath,
    validateSchema,
} from '../core/validation.js';

test('validation utilities normalize and validate structured data', () => {
    assert.equal(isPlainObject({}), true);
    assert.equal(isPlainObject([]), false);
    assert.equal(isPlainObject(null), false);
    assert.deepEqual(deepMerge({ a: { b: 1 }, list: [1] }, { a: { c: 2 }, list: [2] }), { a: { b: 1, c: 2 }, list: [2] });
    const source = { nested: { value: 1 } };
    const clone = deepClone(source);
    clone.nested.value = 2;
    assert.equal(source.nested.value, 1);
    assert.deepEqual(normalizeStringArray(' a, b ; a ', { dedupe: true }), ['a', 'b']);
    const target = {};
    setByPath(target, 'a.b.c', 5);
    assert.equal(getByPath(target, 'a.b.c'), 5);

    const schema = {
        type: 'object',
        properties: {
            name: { type: 'string', minLength: 1 },
            count: { type: 'integer', min: 0, default: 3 },
            mode: { type: 'string', enum: ['a', 'b'] },
        },
        required: ['name'],
    };
    const ok = validateSchema(schema, { name: 'x', mode: 'a' });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.count, 3);
    const bad = validateSchema(schema, { name: '', mode: 'c', count: -1 });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors.length, 3);
    assert.throws(() => assertSchema(schema, { mode: 'a' }, 'config'), error => error instanceof NexusError && error.code === ErrorCodes.VALIDATION_ERROR);
});

test('logger respects levels, buffers entries and isolates sink failures', () => {
    const sink = createMemorySink();
    const logger = createLogger({ name: 'test', level: 'info', sink, clock: () => 123 });
    logger.debug('hidden');
    logger.info('visible', { a: 1 });
    logger.error('failure', new Error('boom'));
    const entries = sink.getEntries();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].scope, 'test');
    assert.equal(entries[0].timestamp, 123);
    assert.equal(entries[1].data.error.message, 'boom');
    const child = logger.child('child');
    child.warn('child warning');
    assert.equal(sink.getEntries().length, 3);
    assert.equal(sink.getEntries()[2].scope, 'test:child');
    const broken = createLogger({ name: 'broken', sink: () => { throw new Error('sink failed'); } });
    assert.doesNotThrow(() => broken.error('still safe'));
});

test('event bus delivers in priority order, isolates errors and supports waitFor', async () => {
    const logger = createLogger({ name: 'events', level: 'silent' });
    const bus = createEventBus({ logger });
    const calls = [];
    bus.on('demo', () => calls.push('low'), { priority: 0 });
    bus.on('demo', () => { calls.push('high'); throw new Error('listener failed'); }, { priority: 10 });
    bus.once('demo', () => calls.push('once'));
    const report = await bus.emit('demo', { value: 1 });
    assert.deepEqual(calls, ['high', 'low', 'once']);
    assert.equal(report.delivered, 2);
    assert.equal(report.errors.length, 1);
    await bus.emit('demo', { value: 2 });
    assert.deepEqual(calls, ['high', 'low', 'once', 'high', 'low']);

    const waiting = bus.waitFor('later', { timeoutMs: 50 });
    await bus.emit('later', 'payload');
    assert.equal(await waiting, 'payload');
    await assert.rejects(() => bus.waitFor('never', { timeoutMs: 5 }), error => error.code === ErrorCodes.OPERATION_TIMEOUT);
    const controller = new AbortController();
    const aborted = bus.waitFor('never', { signal: controller.signal });
    controller.abort();
    await assert.rejects(() => aborted, error => error.code === ErrorCodes.OPERATION_ABORTED);
    bus.dispose();
    assert.equal(bus.listenerCount(), 0);
});

test('async operation manager handles success, abort, timeout and cleanup', async () => {
    const manager = new AsyncOperationManager({ logger: createLogger({ name: 'async', level: 'silent' }) });
    const value = await manager.run('ok', async signal => {
        assert.equal(signal.aborted, false);
        return 42;
    });
    assert.equal(value, 42);
    assert.equal(manager.isBusy(), false);

    const controller = new AbortController();
    const pending = manager.run('cancel', async signal => {
        await sleep(1000, signal);
    }, { signal: controller.signal });
    controller.abort();
    await assert.rejects(() => pending, error => error.code === ErrorCodes.OPERATION_ABORTED);
    assert.equal(manager.activeCount, 0);

    await assert.rejects(
        () => manager.run('slow', async signal => sleep(1000, signal), { timeoutMs: 10 }),
        error => error.code === ErrorCodes.OPERATION_TIMEOUT,
    );
    assert.equal(manager.activeCount, 0);

    const deferred = createDeferred();
    const running = manager.run('abort-all', () => deferred.promise);
    assert.equal(manager.activeCount, 1);
    assert.equal(manager.abortAll('stop'), 1);
    deferred.resolve('done');
    assert.equal(await running, 'done');
    assert.equal(manager.activeCount, 0);
    await assert.rejects(() => withTimeout(sleep(50), 5, { label: 'sleep' }), error => error.code === ErrorCodes.OPERATION_TIMEOUT);
});

test('debounce, throttle and task queue execute predictably', async () => {
    const manager = new AsyncOperationManager({ logger: createLogger({ name: 'async', level: 'silent' }) });
    let calls = 0;
    const debounced = manager.debounce(() => { calls++; }, 10);
    debounced();
    debounced();
    debounced();
    assert.equal(calls, 0);
    await sleep(25);
    assert.equal(calls, 1);
    debounced.cancel();

    let throttledCalls = 0;
    const throttled = manager.throttle(() => { throttledCalls++; }, 20);
    throttled();
    throttled();
    assert.equal(throttledCalls, 1);
    await sleep(30);
    assert.equal(throttledCalls, 2);
    throttled.cancel();

    const queue = new TaskQueue({ concurrency: 2 });
    const order = [];
    const gateA = createDeferred();
    const gateB = createDeferred();
    const first = queue.enqueue('a', async () => { order.push('a-start'); await gateA.promise; order.push('a-end'); return 'a'; });
    const second = queue.enqueue('b', async () => { order.push('b-start'); await gateB.promise; order.push('b-end'); return 'b'; });
    const third = queue.enqueue('c', async () => { order.push('c'); return 'c'; });
    await sleep(0);
    assert.deepEqual(order, ['a-start', 'b-start']);
    gateB.resolve();
    assert.equal(await second, 'b');
    assert.equal(await third, 'c');
    assert.deepEqual(order, ['a-start', 'b-start', 'b-end', 'c']);
    gateA.resolve();
    assert.equal(await first, 'a');
    assert.deepEqual(order, ['a-start', 'b-start', 'b-end', 'c', 'a-end']);
    await queue.onIdle();
});

test('config store merges defaults, validates, migrates, saves and notifies', async () => {
    const storage = {
        data: { version: 1, enabled: false, nested: { keep: true } },
        async read() { return deepClone(this.data); },
        async write(value) { this.data = deepClone(value); },
    };
    const defaults = { version: 2, enabled: true, nested: { keep: false, added: 1 }, list: [1] };
    const schema = {
        type: 'object',
        properties: {
            version: { type: 'integer', min: 1 },
            enabled: { type: 'boolean' },
            nested: {
                type: 'object',
                properties: { keep: { type: 'boolean' }, added: { type: 'integer' } },
                required: ['keep', 'added'],
            },
            list: { type: 'array', items: { type: 'integer' } },
        },
        required: ['version', 'enabled', 'nested', 'list'],
    };
    const store = new ConfigStore({
        defaults,
        schema,
        storage,
        migrations: [{ from: 1, to: 2, migrate: state => ({ ...state, migrated: true }) }],
    });
    const notifications = [];
    store.subscribe(event => notifications.push(event.reason));
    const loaded = await store.load();
    assert.equal(loaded.version, 2);
    assert.equal(loaded.enabled, false);
    assert.equal(loaded.nested.keep, true);
    assert.equal(loaded.nested.added, 1);
    assert.equal(loaded.migrated, true);
    assert.equal(store.isLoaded(), true);
    assert.deepEqual(notifications, ['load']);

    store.set('nested.added', 9);
    assert.equal(store.get('nested.added'), 9);
    assert.throws(() => store.set('nested.added', 'bad'), error => error.code === ErrorCodes.CONFIG_ERROR);
    store.update({ enabled: true });
    assert.equal(store.get('enabled'), true);
    await store.save();
    assert.equal(storage.data.enabled, true);
    assert.equal(storage.data.nested.added, 9);
    store.reset();
    assert.equal(store.get('enabled'), true);
    assert.equal(store.get('nested.added'), 1);
    assert.deepEqual(notifications, ['load', 'set', 'update', 'reset']);
});

test('config store recovers from invalid persisted data unless strict', async () => {
    const storage = {
        async read() { return { version: 'bad', enabled: 'nope' }; },
        async write() {},
    };
    const defaults = { version: 2, enabled: true };
    const schema = {
        type: 'object',
        properties: { version: { type: 'integer' }, enabled: { type: 'boolean' } },
        required: ['version', 'enabled'],
    };
    const logger = createLogger({ name: 'config', level: 'silent' });
    const store = new ConfigStore({ defaults, schema, storage, logger });
    const loaded = await store.load();
    assert.deepEqual(loaded, defaults);
    const strict = new ConfigStore({ defaults, schema, storage, logger, strict: true });
    await assert.rejects(() => strict.load(), error => error.code === ErrorCodes.CONFIG_ERROR);
});
