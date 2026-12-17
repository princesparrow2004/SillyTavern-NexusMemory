import { ErrorCodes, NexusError, toNexusError } from './errors.js';
import { createLogger } from './logger.js';
import { createEventBus } from './events.js';
import { AsyncOperationManager } from './async.js';
import { ModuleInstance, ModuleState, canDependOn, defineModule } from './module.js';

export const KernelState = Object.freeze({
    CREATED: 'created',
    RESOLVING: 'resolving',
    INITIALIZING: 'initializing',
    INITIALIZED: 'initialized',
    STARTING: 'starting',
    STARTED: 'started',
    STOPPING: 'stopping',
    STOPPED: 'stopped',
    FAILED: 'failed',
    DISPOSED: 'disposed',
});

export class NexusKernel {
    constructor({
        logger = createLogger({ name: 'nexus:kernel', level: 'silent' }),
        config = null,
        events = null,
        async = null,
        platform = null,
        clock = Date.now,
    } = {}) {
        this.logger = logger;
        this.config = config;
        this.events = events || createEventBus({ logger });
        this.async = async || new AsyncOperationManager({ logger });
        this.platform = platform;
        this.clock = clock;
        this._modules = new Map();
        this._registrationOrder = [];
        this._orderedInstances = [];
        this._order = null;
        this._services = new Map();
        this._state = KernelState.CREATED;
        this._lastError = null;
    }

    get state() {
        return this._state;
    }

    register(definition) {
        if (this._state !== KernelState.CREATED && this._state !== KernelState.FAILED) {
            throw new NexusError('Modules can only be registered before the kernel is initialized', {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { state: this._state },
            });
        }
        const normalized = defineModule(definition);
        if (this._modules.has(normalized.id)) {
            throw new NexusError(`Module "${normalized.id}" is already registered`, {
                code: ErrorCodes.ALREADY_REGISTERED,
                moduleId: normalized.id,
            });
        }
        const instance = new ModuleInstance(normalized);
        this._modules.set(normalized.id, instance);
        this._registrationOrder.push(normalized.id);
        this._order = null;
        this._orderedInstances = [];
        void this._emit('kernel:module:registered', { moduleId: normalized.id, layer: normalized.layer });
        return instance;
    }

    getModule(id) {
        return this._modules.get(id) || null;
    }

    getModuleState(id) {
        return this._modules.get(id)?.state || null;
    }

    getOrder() {
        return this._order ? [...this._order] : [];
    }

    hasService(name) {
        return this._services.has(name);
    }

    getService(name) {
        const record = this._services.get(name);
        if (!record) {
            throw new NexusError(`Service "${name}" is not available`, {
                code: ErrorCodes.SERVICE_NOT_FOUND,
                details: { service: name },
            });
        }
        return record.value;
    }

    listServices() {
        return [...this._services.entries()].map(([name, record]) => ({ name, owner: record.owner }));
    }

    _provide(ownerId, name, value) {
        if (typeof name !== 'string' || !name.trim()) {
            throw new NexusError('Service name is required', { code: ErrorCodes.VALIDATION_ERROR, moduleId: ownerId });
        }
        if (value === undefined) {
            throw new NexusError(`Service "${name}" must have a value`, { code: ErrorCodes.VALIDATION_ERROR, moduleId: ownerId });
        }
        const existing = this._services.get(name);
        if (existing && existing.owner !== ownerId) {
            throw new NexusError(`Service "${name}" is already provided by "${existing.owner}"`, {
                code: ErrorCodes.SERVICE_CONFLICT,
                moduleId: ownerId,
                details: { service: name, owner: existing.owner },
            });
        }
        this._services.set(name, { value, owner: ownerId });
        const instance = this._modules.get(ownerId);
        if (instance) instance.services.add(name);
        void this._emit('kernel:service:provided', { service: name, owner: ownerId });
        return value;
    }

    _cleanupServices(instance) {
        for (const name of instance.services) {
            const record = this._services.get(name);
            if (record && record.owner === instance.definition.id) this._services.delete(name);
        }
        instance.services.clear();
    }

    _dependencyClosure(id, seen = new Set()) {
        if (seen.has(id)) return seen;
        seen.add(id);
        const instance = this._modules.get(id);
        if (!instance) return seen;
        for (const dep of instance.definition.dependencies) {
            if (this._modules.has(dep)) this._dependencyClosure(dep, seen);
        }
        for (const dep of instance.definition.optionalDependencies) {
            if (this._modules.has(dep)) this._dependencyClosure(dep, seen);
        }
        return seen;
    }

    _findCycle() {
        const visiting = new Set();
        const visited = new Set();
        const stack = [];
        const visit = id => {
            if (visiting.has(id)) {
                const start = stack.indexOf(id);
                return [...stack.slice(start), id];
            }
            if (visited.has(id)) return null;
            visiting.add(id);
            stack.push(id);
            const instance = this._modules.get(id);
            const deps = [...instance.definition.dependencies, ...instance.definition.optionalDependencies].filter(dep => this._modules.has(dep));
            for (const dep of deps) {
                const cycle = visit(dep);
                if (cycle) return cycle;
            }
            stack.pop();
            visiting.delete(id);
            visited.add(id);
            return null;
        };
        for (const id of this._registrationOrder) {
            const cycle = visit(id);
            if (cycle) return cycle;
        }
        return null;
    }

    resolveOrder() {
        if (this._order) return [...this._order];
        const providers = new Map();
        for (const instance of this._modules.values()) {
            for (const service of instance.definition.provides) {
                if (providers.has(service)) {
                    throw new NexusError(`Service "${service}" is provided by both "${providers.get(service)}" and "${instance.definition.id}"`, {
                        code: ErrorCodes.DEPENDENCY_ERROR,
                        moduleId: instance.definition.id,
                        details: { service, providers: [providers.get(service), instance.definition.id] },
                    });
                }
                providers.set(service, instance.definition.id);
            }
        }

        for (const instance of this._modules.values()) {
            const def = instance.definition;
            for (const dep of def.dependencies) {
                if (!this._modules.has(dep)) {
                    throw new NexusError(`Module "${def.id}" depends on missing module "${dep}"`, {
                        code: ErrorCodes.DEPENDENCY_ERROR,
                        moduleId: def.id,
                        details: { dependency: dep },
                    });
                }
            }
            const presentDeps = [
                ...def.dependencies,
                ...def.optionalDependencies.filter(dep => this._modules.has(dep)),
            ];
            for (const dep of presentDeps) {
                const depDef = this._modules.get(dep).definition;
                if (!canDependOn(def.layer, depDef.layer)) {
                    throw new NexusError(`Module "${def.id}" (${def.layer}) cannot depend on "${dep}" (${depDef.layer})`, {
                        code: ErrorCodes.DEPENDENCY_ERROR,
                        moduleId: def.id,
                        details: { dependency: dep, fromLayer: def.layer, toLayer: depDef.layer },
                    });
                }
            }
            const closure = this._dependencyClosure(def.id);
            closure.delete(def.id);
            for (const service of def.requires) {
                const provider = providers.get(service);
                if (!provider || !closure.has(provider)) {
                    throw new NexusError(`Module "${def.id}" requires service "${service}" from a dependency`, {
                        code: ErrorCodes.DEPENDENCY_ERROR,
                        moduleId: def.id,
                        details: { service, provider: provider || null },
                    });
                }
            }
        }

        const indegree = new Map();
        const dependents = new Map();
        for (const id of this._registrationOrder) {
            indegree.set(id, 0);
            dependents.set(id, []);
        }
        for (const instance of this._modules.values()) {
            const def = instance.definition;
            const deps = [...def.dependencies, ...def.optionalDependencies.filter(dep => this._modules.has(dep))];
            for (const dep of deps) {
                indegree.set(def.id, indegree.get(def.id) + 1);
                dependents.get(dep).push(def.id);
            }
        }
        const registrationIndex = new Map(this._registrationOrder.map((id, index) => [id, index]));
        const ready = this._registrationOrder.filter(id => indegree.get(id) === 0);
        ready.sort((a, b) => registrationIndex.get(a) - registrationIndex.get(b));
        const order = [];
        while (ready.length) {
            const id = ready.shift();
            order.push(id);
            for (const dependent of dependents.get(id)) {
                indegree.set(dependent, indegree.get(dependent) - 1);
                if (indegree.get(dependent) === 0) {
                    ready.push(dependent);
                    ready.sort((a, b) => registrationIndex.get(a) - registrationIndex.get(b));
                }
            }
        }
        if (order.length !== this._modules.size) {
            const cycle = this._findCycle();
            throw new NexusError(`Dependency cycle detected: ${cycle ? cycle.join(' -> ') : 'unknown'}`, {
                code: ErrorCodes.DEPENDENCY_ERROR,
                details: { cycle },
            });
        }
        this._order = order;
        this._orderedInstances = order.map(id => this._modules.get(id));
        return [...order];
    }

    _createContext(instance) {
        const moduleId = instance.definition.id;
        return {
            kernel: this,
            moduleId,
            logger: this.logger.child(moduleId),
            config: this.config,
            events: this.events,
            async: this.async,
            platform: this.platform,
            clock: this.clock,
            getService: name => this.getService(name),
            hasService: name => this.hasService(name),
            provide: (name, value) => this._provide(moduleId, name, value),
            emit: (event, payload) => this.events.emit(event, payload),
            getModule: id => this.getModule(id),
        };
    }

    async _emit(event, payload) {
        try {
            return await this.events.emit(event, payload);
        } catch (error) {
            this.logger.error(`Failed to emit kernel event "${event}"`, { error });
            return null;
        }
    }

    async _disposeInstance(instance, reason = 'dispose') {
        if (instance.state === ModuleState.DISPOSED || instance.state === ModuleState.REGISTERED) return;
        const def = instance.definition;
        try {
            await def.dispose(this._createContext(instance));
            instance.state = ModuleState.DISPOSED;
            instance.disposedAt = this.clock();
            this._cleanupServices(instance);
            await this._emit('module:dispose:after', { moduleId: def.id, reason });
        } catch (error) {
            const wrapped = new NexusError(`Module "${def.id}" failed to dispose: ${error?.message || error}`, {
                code: ErrorCodes.MODULE_DISPOSE_FAILED,
                moduleId: def.id,
                cause: error instanceof Error ? error : null,
                recoverable: true,
            });
            instance.state = ModuleState.FAILED;
            instance.error = wrapped;
            this._cleanupServices(instance);
            await this._emit('module:dispose:error', { moduleId: def.id, error: wrapped, reason });
            throw wrapped;
        }
    }

    async _stopInstance(instance) {
        if (instance.state !== ModuleState.STARTED) return;
        const def = instance.definition;
        instance.state = ModuleState.STOPPING;
        await this._emit('module:stop:before', { moduleId: def.id });
        try {
            await def.stop(this._createContext(instance));
            instance.state = ModuleState.STOPPED;
            instance.stoppedAt = this.clock();
            await this._emit('module:stop:after', { moduleId: def.id });
        } catch (error) {
            const wrapped = new NexusError(`Module "${def.id}" failed to stop: ${error?.message || error}`, {
                code: ErrorCodes.MODULE_STOP_FAILED,
                moduleId: def.id,
                cause: error instanceof Error ? error : null,
                recoverable: true,
            });
            instance.state = ModuleState.FAILED;
            instance.error = wrapped;
            await this._emit('module:stop:error', { moduleId: def.id, error: wrapped });
            throw wrapped;
        }
    }

    async init() {
        if (this._state === KernelState.FAILED) {
            throw new NexusError('Kernel is in a failed state; call reset() before retrying', {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { state: this._state },
            });
        }
        if (this._state !== KernelState.CREATED) {
            throw new NexusError(`Cannot initialize kernel from state "${this._state}"`, {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { state: this._state },
            });
        }
        this._state = KernelState.RESOLVING;
        try {
            this.resolveOrder();
        } catch (error) {
            const wrapped = toNexusError(error, { code: ErrorCodes.DEPENDENCY_ERROR });
            this._state = KernelState.FAILED;
            this._lastError = wrapped;
            await this._emit('kernel:error', { phase: 'resolve', error: wrapped });
            throw wrapped;
        }
        this._state = KernelState.INITIALIZING;
        const initialized = [];
        for (const instance of this._orderedInstances) {
            if (instance.state !== ModuleState.REGISTERED) continue;
            const def = instance.definition;
            instance.state = ModuleState.INITIALIZING;
            await this._emit('module:init:before', { moduleId: def.id });
            try {
                await def.init(this._createContext(instance));
                instance.state = ModuleState.INITIALIZED;
                instance.initializedAt = this.clock();
                initialized.push(instance);
                await this._emit('module:init:after', { moduleId: def.id });
            } catch (error) {
                const wrapped = new NexusError(`Module "${def.id}" failed to initialize: ${error?.message || error}`, {
                    code: ErrorCodes.MODULE_INIT_FAILED,
                    moduleId: def.id,
                    cause: error instanceof Error ? error : null,
                    details: { moduleId: def.id },
                    recoverable: true,
                });
                instance.state = ModuleState.FAILED;
                instance.error = wrapped;
                this._lastError = wrapped;
                await this._emit('module:init:error', { moduleId: def.id, error: wrapped });
                const rollbackErrors = [];
                for (const previous of [...initialized].reverse()) {
                    try {
                        await this._disposeInstance(previous, 'init-rollback');
                    } catch (rollbackError) {
                        rollbackErrors.push(rollbackError);
                    }
                }
                this._state = KernelState.FAILED;
                await this._emit('kernel:error', { phase: 'init', error: wrapped, rollbackErrors });
                throw wrapped;
            }
        }
        this._state = KernelState.INITIALIZED;
        await this._emit('kernel:initialized', { order: this.getOrder() });
        return this;
    }

    async start() {
        if (this._state !== KernelState.INITIALIZED) {
            throw new NexusError(`Cannot start kernel from state "${this._state}"`, {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { state: this._state },
            });
        }
        this._state = KernelState.STARTING;
        const started = [];
        for (const instance of this._orderedInstances) {
            if (instance.state !== ModuleState.INITIALIZED) continue;
            const def = instance.definition;
            instance.state = ModuleState.STARTING;
            await this._emit('module:start:before', { moduleId: def.id });
            try {
                await def.start(this._createContext(instance));
                instance.state = ModuleState.STARTED;
                instance.startedAt = this.clock();
                started.push(instance);
                await this._emit('module:start:after', { moduleId: def.id });
            } catch (error) {
                const wrapped = new NexusError(`Module "${def.id}" failed to start: ${error?.message || error}`, {
                    code: ErrorCodes.MODULE_START_FAILED,
                    moduleId: def.id,
                    cause: error instanceof Error ? error : null,
                    details: { moduleId: def.id },
                    recoverable: true,
                });
                instance.state = ModuleState.FAILED;
                instance.error = wrapped;
                this._lastError = wrapped;
                await this._emit('module:start:error', { moduleId: def.id, error: wrapped });
                const rollbackErrors = [];
                for (const previous of [...started].reverse()) {
                    try {
                        await this._stopInstance(previous);
                    } catch (rollbackError) {
                        rollbackErrors.push(rollbackError);
                    }
                }
                this._state = KernelState.FAILED;
                await this._emit('kernel:error', { phase: 'start', error: wrapped, rollbackErrors });
                throw wrapped;
            }
        }
        this._state = KernelState.STARTED;
        await this._emit('kernel:started', { order: this.getOrder() });
        return this;
    }

    async boot() {
        await this.init();
        await this.start();
        return this;
    }

    async stop() {
        if (this._state === KernelState.STOPPED || this._state === KernelState.CREATED || this._state === KernelState.DISPOSED) {
            return { ok: true, errors: [] };
        }
        if (this._state === KernelState.INITIALIZED) {
            this._state = KernelState.STOPPED;
            await this._emit('kernel:stopped', { ok: true, errors: [] });
            return { ok: true, errors: [] };
        }
        this._state = KernelState.STOPPING;
        const errors = [];
        for (const instance of [...this._orderedInstances].reverse()) {
            if (instance.state !== ModuleState.STARTED) continue;
            try {
                await this._stopInstance(instance);
            } catch (error) {
                errors.push(error);
            }
        }
        this._state = errors.length ? KernelState.FAILED : KernelState.STOPPED;
        if (errors.length) this._lastError = errors[0];
        await this._emit('kernel:stopped', { ok: errors.length === 0, errors });
        return { ok: errors.length === 0, errors };
    }

    async dispose() {
        if (this._state === KernelState.DISPOSED) return { ok: true, errors: [] };
        const errors = [];
        if (this._state === KernelState.STARTED || this._state === KernelState.FAILED) {
            const stopReport = await this.stop();
            errors.push(...stopReport.errors);
        }
        for (const instance of [...this._orderedInstances].reverse()) {
            if (instance.state === ModuleState.DISPOSED || instance.state === ModuleState.REGISTERED) continue;
            try {
                await this._disposeInstance(instance, 'kernel-dispose');
            } catch (error) {
                errors.push(error);
            }
        }
        this._services.clear();
        this._state = KernelState.DISPOSED;
        if (errors.length) this._lastError = errors[0];
        await this._emit('kernel:disposed', { ok: errors.length === 0, errors });
        return { ok: errors.length === 0, errors };
    }

    async reset() {
        if (this._state === KernelState.STARTED) await this.stop();
        for (const instance of [...this._orderedInstances].reverse()) {
            if (instance.state === ModuleState.DISPOSED || instance.state === ModuleState.REGISTERED) continue;
            try {
                await this._disposeInstance(instance, 'kernel-reset');
            } catch {
                /* reset continues so the kernel can be retried */
            }
        }
        for (const instance of this._modules.values()) {
            instance.state = ModuleState.REGISTERED;
            instance.error = null;
            instance.initializedAt = null;
            instance.startedAt = null;
            instance.stoppedAt = null;
            instance.disposedAt = null;
            instance.services.clear();
        }
        this._services.clear();
        this._order = null;
        this._orderedInstances = [];
        this._state = KernelState.CREATED;
        this._lastError = null;
        await this._emit('kernel:reset', {});
        return this;
    }

    getStatus() {
        return {
            state: this._state,
            order: this.getOrder(),
            modules: [...this._modules.values()].map(instance => instance.toJSON()),
            services: this.listServices(),
            lastError: this._lastError ? (typeof this._lastError.toJSON === 'function' ? this._lastError.toJSON() : { message: String(this._lastError) }) : null,
        };
    }

    healthCheck() {
        const failedModules = [...this._modules.values()].filter(instance => instance.state === ModuleState.FAILED).map(instance => instance.definition.id);
        return {
            healthy: this._state === KernelState.STARTED && failedModules.length === 0,
            state: this._state,
            failedModules,
        };
    }
}

export function createKernel(options = {}) {
    return new NexusKernel(options);
}
