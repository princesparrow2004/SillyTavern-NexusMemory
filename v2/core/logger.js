const LEVELS = Object.freeze({
    silent: 0,
    error: 1,
    warn: 2,
    info: 3,
    debug: 4,
});

function serializeError(error) {
    if (!(error instanceof Error)) return error;
    return {
        name: error.name,
        message: error.message,
        code: error.code,
        stack: error.stack,
    };
}

function normalizeData(data) {
    if (data === undefined) return undefined;
    if (data instanceof Error) return { error: serializeError(data) };
    if (data && typeof data === 'object' && !Array.isArray(data)) {
        const out = {};
        for (const [key, value] of Object.entries(data)) {
            out[key] = value instanceof Error ? serializeError(value) : value;
        }
        return out;
    }
    return data;
}

function consoleSink(entry) {
    const method = entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warn' : entry.level === 'debug' ? 'debug' : 'log';
    const prefix = `[${entry.scope}]`;
    if (entry.data !== undefined) console[method](prefix, entry.message, entry.data);
    else console[method](prefix, entry.message);
}

export function createLogger({ name = 'nexus', level = 'info', sink = consoleSink, clock = Date.now, bufferSize = 200 } = {}) {
    const state = {
        name,
        level: Object.prototype.hasOwnProperty.call(LEVELS, level) ? level : 'info',
        sink,
        clock,
        bufferSize: Math.max(0, Number(bufferSize) || 0),
        buffer: [],
    };

    function write(entryLevel, message, data) {
        if (LEVELS[entryLevel] > LEVELS[state.level]) return;
        const entry = {
            timestamp: state.clock(),
            level: entryLevel,
            scope: state.name,
            message: String(message ?? ''),
            data: normalizeData(data),
        };
        if (state.bufferSize > 0) {
            state.buffer.push(entry);
            if (state.buffer.length > state.bufferSize) state.buffer.splice(0, state.buffer.length - state.bufferSize);
        }
        try {
            if (typeof state.sink === 'function') state.sink(entry);
            else if (state.sink && typeof state.sink.write === 'function') state.sink.write(entry);
        } catch {
            /* logging must never break application flow */
        }
    }

    const logger = {
        get name() { return state.name; },
        get level() { return state.level; },
        setLevel(nextLevel) {
            if (Object.prototype.hasOwnProperty.call(LEVELS, nextLevel)) state.level = nextLevel;
            return logger;
        },
        isLevelEnabled(nextLevel) {
            return Object.prototype.hasOwnProperty.call(LEVELS, nextLevel) && LEVELS[nextLevel] <= LEVELS[state.level];
        },
        debug(message, data) { write('debug', message, data); },
        info(message, data) { write('info', message, data); },
        warn(message, data) { write('warn', message, data); },
        error(message, data) { write('error', message, data); },
        child(scope) {
            const suffix = String(scope || '').trim();
            return createLogger({
                name: suffix ? `${state.name}:${suffix}` : state.name,
                level: state.level,
                sink: state.sink,
                clock: state.clock,
                bufferSize: state.bufferSize,
            });
        },
        getEntries() {
            return state.buffer.map(entry => ({ ...entry }));
        },
        clear() {
            state.buffer.length = 0;
        },
    };

    return logger;
}

export function createMemorySink() {
    const entries = [];
    return {
        write(entry) { entries.push(entry); },
        getEntries() { return entries.map(entry => ({ ...entry })); },
        clear() { entries.length = 0; },
    };
}

export { LEVELS };
