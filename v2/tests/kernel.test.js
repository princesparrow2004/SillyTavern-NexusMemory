import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel, KernelState } from '../core/kernel.js';
import { ModuleState, canDependOn, defineModule } from '../core/module.js';
import { ErrorCodes } from '../core/errors.js';
import { createLogger } from '../core/logger.js';

const silentLogger = () => createLogger({ name: 'kernel-test', level: 'silent' });

test('kernel resolves dependencies, enforces layers and runs lifecycle in order', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const events = [];
    const make = (id, layer, dependencies, provides, requires = []) => defineModule({
        id,
        layer,
        dependencies,
        provides,
        requires,
        init(ctx) {
            events.push(`init:${id}`);
            for (const service of provides) ctx.provide(service, { id });
        },
        start() { events.push(`start:${id}`); },
        stop() { events.push(`stop:${id}`); },
        dispose() { events.push(`dispose:${id}`); },
    });

    kernel.register(make('persistence.c', 'persistence', ['domain.b'], ['svc.c'], ['svc.b']));
    kernel.register(make('domain.b', 'domain', ['core.a'], ['svc.b'], ['svc.a']));
    kernel.register(make('core.a', 'core', [], ['svc.a']));
    kernel.register(make('domain.optional', 'domain', [], [], []));

    assert.deepEqual(kernel.resolveOrder(), ['core.a', 'domain.b', 'persistence.c', 'domain.optional']);
    assert.equal(canDependOn('ui', 'prompt'), true);
    assert.equal(canDependOn('core', 'ui'), false);

    await kernel.boot();
    assert.equal(kernel.state, KernelState.STARTED);
    assert.deepEqual(events, [
        'init:core.a', 'init:domain.b', 'init:persistence.c', 'init:domain.optional',
        'start:core.a', 'start:domain.b', 'start:persistence.c', 'start:domain.optional',
    ]);
    assert.equal(kernel.getService('svc.a').id, 'core.a');
    assert.equal(kernel.getService('svc.c').id, 'persistence.c');
    assert.equal(kernel.getModuleState('domain.b'), ModuleState.STARTED);
    assert.equal(kernel.healthCheck().healthy, true);
    assert.equal(kernel.getStatus().modules.length, 4);

    const stopReport = await kernel.stop();
    assert.equal(stopReport.ok, true);
    assert.deepEqual(events.slice(-4), ['stop:domain.optional', 'stop:persistence.c', 'stop:domain.b', 'stop:core.a']);
    assert.equal(kernel.hasService('svc.a'), true);
    assert.equal(kernel.state, KernelState.STOPPED);

    const disposeReport = await kernel.dispose();
    assert.equal(disposeReport.ok, true);
    assert.deepEqual(events.slice(-4), ['dispose:domain.optional', 'dispose:persistence.c', 'dispose:domain.b', 'dispose:core.a']);
    assert.equal(kernel.hasService('svc.a'), false);
    assert.equal(kernel.state, KernelState.DISPOSED);
});

test('kernel rejects missing dependencies, cycles, layer violations and service conflicts', () => {
    const missing = new NexusKernel({ logger: silentLogger() });
    missing.register(defineModule({ id: 'domain.a', layer: 'domain', dependencies: ['core.missing'] }));
    assert.throws(() => missing.resolveOrder(), error => error.code === ErrorCodes.DEPENDENCY_ERROR && /missing/.test(error.message));

    const cycle = new NexusKernel({ logger: silentLogger() });
    cycle.register(defineModule({ id: 'core.a', layer: 'core', dependencies: ['core.b'] }));
    cycle.register(defineModule({ id: 'core.b', layer: 'core', dependencies: ['core.a'] }));
    assert.throws(() => cycle.resolveOrder(), error => error.code === ErrorCodes.DEPENDENCY_ERROR && /cycle/i.test(error.message));

    const layer = new NexusKernel({ logger: silentLogger() });
    layer.register(defineModule({ id: 'ui.panel', layer: 'ui' }));
    layer.register(defineModule({ id: 'core.bad', layer: 'core', dependencies: ['ui.panel'] }));
    assert.throws(() => layer.resolveOrder(), error => error.code === ErrorCodes.DEPENDENCY_ERROR && /cannot depend/.test(error.message));

    const service = new NexusKernel({ logger: silentLogger() });
    service.register(defineModule({ id: 'domain.a', layer: 'domain', requires: ['svc.missing'] }));
    assert.throws(() => service.resolveOrder(), error => error.code === ErrorCodes.DEPENDENCY_ERROR && /requires service/.test(error.message));

    const duplicateModule = new NexusKernel({ logger: silentLogger() });
    duplicateModule.register(defineModule({ id: 'core.a', layer: 'core' }));
    assert.throws(() => duplicateModule.register(defineModule({ id: 'core.a', layer: 'core' })), error => error.code === ErrorCodes.ALREADY_REGISTERED);

    const duplicateService = new NexusKernel({ logger: silentLogger() });
    duplicateService.register(defineModule({ id: 'core.a', layer: 'core', provides: ['svc.shared'] }));
    duplicateService.register(defineModule({ id: 'core.b', layer: 'core', provides: ['svc.shared'] }));
    assert.throws(() => duplicateService.resolveOrder(), error => error.code === ErrorCodes.DEPENDENCY_ERROR && /provided by both/.test(error.message));
});

test('kernel rolls back initialized modules on init failure and can retry after reset', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const calls = [];
    let failB = true;
    kernel.register(defineModule({
        id: 'core.a',
        layer: 'core',
        provides: ['svc.a'],
        init(ctx) {
            calls.push('init:a');
            ctx.provide('svc.a', { ok: true });
        },
        dispose() { calls.push('dispose:a'); },
    }));
    kernel.register(defineModule({
        id: 'domain.b',
        layer: 'domain',
        dependencies: ['core.a'],
        requires: ['svc.a'],
        init() {
            calls.push('init:b');
            if (failB) throw new Error('b failed');
        },
        dispose() { calls.push('dispose:b'); },
    }));

    await assert.rejects(() => kernel.boot(), error => error.code === ErrorCodes.MODULE_INIT_FAILED && error.moduleId === 'domain.b');
    assert.equal(kernel.state, KernelState.FAILED);
    assert.equal(kernel.healthCheck().healthy, false);
    assert.equal(kernel.hasService('svc.a'), false);
    assert.deepEqual(calls, ['init:a', 'init:b', 'dispose:a']);
    await assert.rejects(() => kernel.init(), error => error.code === ErrorCodes.LIFECYCLE_ERROR);

    failB = false;
    await kernel.reset();
    assert.equal(kernel.state, KernelState.CREATED);
    await kernel.boot();
    assert.equal(kernel.state, KernelState.STARTED);
    assert.equal(kernel.hasService('svc.a'), true);
    assert.deepEqual(calls, ['init:a', 'init:b', 'dispose:a', 'dispose:b', 'init:a', 'init:b']);
});

test('kernel rolls back started modules on start failure and can retry after reset', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const calls = [];
    let failB = true;
    kernel.register(defineModule({
        id: 'core.a',
        layer: 'core',
        start() { calls.push('start:a'); },
        stop() { calls.push('stop:a'); },
    }));
    kernel.register(defineModule({
        id: 'domain.b',
        layer: 'domain',
        dependencies: ['core.a'],
        start() {
            calls.push('start:b');
            if (failB) throw new Error('b start failed');
        },
        stop() { calls.push('stop:b'); },
    }));

    await assert.rejects(() => kernel.boot(), error => error.code === ErrorCodes.MODULE_START_FAILED && error.moduleId === 'domain.b');
    assert.equal(kernel.state, KernelState.FAILED);
    assert.deepEqual(calls, ['start:a', 'start:b', 'stop:a']);

    failB = false;
    await kernel.reset();
    await kernel.boot();
    assert.equal(kernel.state, KernelState.STARTED);
    assert.deepEqual(calls, ['start:a', 'start:b', 'stop:a', 'start:a', 'start:b']);
});

test('kernel continues stopping remaining modules when one stop fails', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const calls = [];
    kernel.register(defineModule({ id: 'core.a', layer: 'core', start() { calls.push('start:a'); }, stop() { calls.push('stop:a'); }, dispose() { calls.push('dispose:a'); } }));
    kernel.register(defineModule({ id: 'core.b', layer: 'core', start() { calls.push('start:b'); }, stop() { calls.push('stop:b'); throw new Error('stop failed'); }, dispose() { calls.push('dispose:b'); } }));
    kernel.register(defineModule({ id: 'core.c', layer: 'core', start() { calls.push('start:c'); }, stop() { calls.push('stop:c'); }, dispose() { calls.push('dispose:c'); } }));
    await kernel.boot();
    const report = await kernel.stop();
    assert.equal(report.ok, false);
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].code, ErrorCodes.MODULE_STOP_FAILED);
    assert.deepEqual(calls.slice(-3), ['stop:c', 'stop:b', 'stop:a']);
    assert.equal(kernel.state, KernelState.FAILED);
    const disposeReport = await kernel.dispose();
    assert.equal(disposeReport.ok, true);
    assert.deepEqual(calls.slice(-3), ['dispose:c', 'dispose:b', 'dispose:a']);
    assert.equal(kernel.state, KernelState.DISPOSED);
});
