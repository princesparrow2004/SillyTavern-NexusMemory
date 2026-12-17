import { ErrorCodes, NexusError } from './errors.js';
import { assertArray, assertFunction, assertNonEmptyString, assertPlainObject, isPlainObject } from './validation.js';

export const ModuleState = Object.freeze({
    REGISTERED: 'registered',
    INITIALIZING: 'initializing',
    INITIALIZED: 'initialized',
    STARTING: 'starting',
    STARTED: 'started',
    STOPPING: 'stopping',
    STOPPED: 'stopped',
    FAILED: 'failed',
    DISPOSED: 'disposed',
});

export const LAYERS = Object.freeze([
    'core',
    'domain',
    'persistence',
    'extraction',
    'reconciliation',
    'retrieval',
    'prompt',
    'ui',
    'compatibility',
]);

const LAYER_DEPENDENCIES = Object.freeze({
    core: ['core'],
    domain: ['core', 'domain'],
    persistence: ['core', 'domain', 'persistence'],
    extraction: ['core', 'domain', 'persistence', 'extraction'],
    reconciliation: ['core', 'domain', 'persistence', 'extraction', 'reconciliation'],
    retrieval: ['core', 'domain', 'persistence', 'retrieval'],
    prompt: ['core', 'domain', 'persistence', 'retrieval', 'prompt'],
    ui: ['core', 'domain', 'persistence', 'extraction', 'reconciliation', 'retrieval', 'prompt', 'ui'],
    compatibility: [...LAYERS],
});

export function canDependOn(fromLayer, toLayer) {
    if (!LAYERS.includes(fromLayer) || !LAYERS.includes(toLayer)) return false;
    return LAYER_DEPENDENCIES[fromLayer].includes(toLayer);
}

const MODULE_ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

export function defineModule(definition) {
    assertPlainObject(definition, 'module definition');
    const id = assertNonEmptyString(definition.id, 'module id');
    if (!MODULE_ID_RE.test(id)) {
        throw new NexusError(`Invalid module id "${id}"`, { code: ErrorCodes.VALIDATION_ERROR, moduleId: id });
    }
    const layer = definition.layer || 'core';
    if (!LAYERS.includes(layer)) {
        throw new NexusError(`Module "${id}" has unknown layer "${layer}"`, { code: ErrorCodes.VALIDATION_ERROR, moduleId: id });
    }
    const dependencies = definition.dependencies === undefined ? [] : assertArray(definition.dependencies, `${id}.dependencies`);
    const optionalDependencies = definition.optionalDependencies === undefined ? [] : assertArray(definition.optionalDependencies, `${id}.optionalDependencies`);
    const provides = definition.provides === undefined ? [] : assertArray(definition.provides, `${id}.provides`);
    const requires = definition.requires === undefined ? [] : assertArray(definition.requires, `${id}.requires`);
    for (const [label, list] of [['dependencies', dependencies], ['optionalDependencies', optionalDependencies], ['provides', provides], ['requires', requires]]) {
        for (const item of list) {
            if (typeof item !== 'string' || !item.trim()) {
                throw new NexusError(`Module "${id}" has an invalid ${label} entry`, { code: ErrorCodes.VALIDATION_ERROR, moduleId: id });
            }
        }
    }
    for (const hook of ['init', 'start', 'stop', 'dispose']) {
        if (definition[hook] !== undefined) assertFunction(definition[hook], `${id}.${hook}`);
    }
    return Object.freeze({
        id,
        layer,
        version: String(definition.version || '1.0.0'),
        description: String(definition.description || ''),
        dependencies: Object.freeze([...new Set(dependencies)]),
        optionalDependencies: Object.freeze([...new Set(optionalDependencies)]),
        provides: Object.freeze([...new Set(provides)]),
        requires: Object.freeze([...new Set(requires)]),
        init: definition.init || (() => {}),
        start: definition.start || (() => {}),
        stop: definition.stop || (() => {}),
        dispose: definition.dispose || (() => {}),
    });
}

export class ModuleInstance {
    constructor(definition) {
        this.definition = definition;
        this.state = ModuleState.REGISTERED;
        this.error = null;
        this.registeredAt = Date.now();
        this.initializedAt = null;
        this.startedAt = null;
        this.stoppedAt = null;
        this.disposedAt = null;
        this.services = new Set();
    }

    get id() {
        return this.definition.id;
    }

    isReady() {
        return this.state === ModuleState.STARTED;
    }

    toJSON() {
        return {
            id: this.definition.id,
            layer: this.definition.layer,
            version: this.definition.version,
            state: this.state,
            dependencies: [...this.definition.dependencies],
            optionalDependencies: [...this.definition.optionalDependencies],
            provides: [...this.definition.provides],
            requires: [...this.definition.requires],
            services: [...this.services],
            error: this.error ? (typeof this.error.toJSON === 'function' ? this.error.toJSON() : { message: String(this.error) }) : null,
            timestamps: {
                registeredAt: this.registeredAt,
                initializedAt: this.initializedAt,
                startedAt: this.startedAt,
                stoppedAt: this.stoppedAt,
                disposedAt: this.disposedAt,
            },
        };
    }
}
