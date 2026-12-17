import { ErrorCodes, NexusError } from './errors.js';

export function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

export function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepClone);
    if (value instanceof Date) return new Date(value.getTime());
    if (!isPlainObject(value)) return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = deepClone(item);
    return out;
}

export function deepMerge(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) return deepClone(override);
    const out = deepClone(base);
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined) continue;
        if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value);
        else out[key] = deepClone(value);
    }
    return out;
}

export function deepFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
    } else if (isPlainObject(value)) {
        for (const item of Object.values(value)) deepFreeze(item);
    }
    return Object.freeze(value);
}

export function getByPath(target, path) {
    if (!path) return target;
    const parts = Array.isArray(path) ? path : String(path).split('.').filter(Boolean);
    let current = target;
    for (const part of parts) {
        if (current === null || current === undefined || typeof current !== 'object') return undefined;
        current = current[part];
    }
    return current;
}

export function setByPath(target, path, value) {
    const parts = Array.isArray(path) ? path : String(path).split('.').filter(Boolean);
    if (!parts.length) throw new NexusError('Path is required', { code: ErrorCodes.VALIDATION_ERROR });
    let current = target;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!isPlainObject(current[part])) current[part] = {};
        current = current[part];
    }
    current[parts[parts.length - 1]] = value;
    return target;
}

export function normalizeStringArray(value, { trim = true, dedupe = false, lower = false } = {}) {
    const source = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[,;\n]/) : []);
    const out = [];
    const seen = new Set();
    for (const item of source) {
        let text = String(item ?? '');
        if (trim) text = text.trim();
        if (lower) text = text.toLowerCase();
        if (!text) continue;
        if (dedupe) {
            if (seen.has(text)) continue;
            seen.add(text);
        }
        out.push(text);
    }
    return out;
}

export function assert(condition, message, details = null) {
    if (!condition) {
        throw new NexusError(message || 'Validation failed', {
            code: ErrorCodes.VALIDATION_ERROR,
            details,
        });
    }
    return true;
}

export function assertPlainObject(value, label = 'value') {
    assert(isPlainObject(value), `${label} must be a plain object`);
    return value;
}

export function assertString(value, label = 'value', { allowEmpty = true } = {}) {
    assert(typeof value === 'string', `${label} must be a string`);
    if (!allowEmpty) assert(value.trim().length > 0, `${label} must not be empty`);
    return value;
}

export function assertNonEmptyString(value, label = 'value') {
    return assertString(value, label, { allowEmpty: false });
}

export function assertBoolean(value, label = 'value') {
    assert(typeof value === 'boolean', `${label} must be a boolean`);
    return value;
}

export function assertFiniteNumber(value, label = 'value') {
    assert(typeof value === 'number' && Number.isFinite(value), `${label} must be a finite number`);
    return value;
}

export function assertInteger(value, label = 'value', { min = -Infinity, max = Infinity } = {}) {
    assert(Number.isInteger(value), `${label} must be an integer`);
    assert(value >= min && value <= max, `${label} must be between ${min} and ${max}`);
    return value;
}

export function assertArray(value, label = 'value') {
    assert(Array.isArray(value), `${label} must be an array`);
    return value;
}

export function assertFunction(value, label = 'value') {
    assert(typeof value === 'function', `${label} must be a function`);
    return value;
}

export function assertOneOf(value, allowed, label = 'value') {
    assert(Array.isArray(allowed) && allowed.includes(value), `${label} must be one of: ${allowed.join(', ')}`);
    return value;
}

function validateValue(schema, value, path, errors) {
    if (!schema || typeof schema !== 'object') return value;
    let current = value;

    if (current === undefined && Object.prototype.hasOwnProperty.call(schema, 'default')) {
        current = deepClone(schema.default);
    }

    if (current === undefined) {
        if (schema.required === true) errors.push(`${path || 'value'} is required`);
        return current;
    }

    const type = schema.type || 'any';
    if (type === 'any') {
        /* no type restriction */
    } else if (type === 'object') {
        if (!isPlainObject(current)) {
            errors.push(`${path || 'value'} must be an object`);
            return current;
        }
        const properties = isPlainObject(schema.properties) ? schema.properties : {};
        const required = Array.isArray(schema.required) ? schema.required : [];
        const out = {};
        for (const [key, propSchema] of Object.entries(properties)) {
            const propPath = path ? `${path}.${key}` : key;
            const propValue = validateValue(propSchema, current[key], propPath, errors);
            if (propValue !== undefined) out[key] = propValue;
        }
        for (const key of required) {
            if (!Object.prototype.hasOwnProperty.call(current, key) && !Object.prototype.hasOwnProperty.call(out, key)) {
                errors.push(`${path ? `${path}.${key}` : key} is required`);
            }
        }
        if (schema.additionalProperties === false) {
            for (const key of Object.keys(current)) {
                if (!Object.prototype.hasOwnProperty.call(properties, key)) {
                    errors.push(`${path ? `${path}.${key}` : key} is not allowed`);
                }
            }
        } else {
            for (const [key, item] of Object.entries(current)) {
                if (!Object.prototype.hasOwnProperty.call(properties, key)) out[key] = deepClone(item);
            }
        }
        current = out;
    } else if (type === 'array') {
        if (!Array.isArray(current)) {
            errors.push(`${path || 'value'} must be an array`);
            return current;
        }
        if (Number.isInteger(schema.minItems) && current.length < schema.minItems) {
            errors.push(`${path || 'value'} must contain at least ${schema.minItems} item(s)`);
        }
        if (Number.isInteger(schema.maxItems) && current.length > schema.maxItems) {
            errors.push(`${path || 'value'} must contain at most ${schema.maxItems} item(s)`);
        }
        current = current.map((item, index) => validateValue(schema.items, item, `${path || 'value'}[${index}]`, errors));
    } else if (type === 'string') {
        if (typeof current !== 'string') {
            errors.push(`${path || 'value'} must be a string`);
            return current;
        }
        if (Number.isInteger(schema.minLength) && current.length < schema.minLength) {
            errors.push(`${path || 'value'} must be at least ${schema.minLength} character(s)`);
        }
        if (Number.isInteger(schema.maxLength) && current.length > schema.maxLength) {
            errors.push(`${path || 'value'} must be at most ${schema.maxLength} character(s)`);
        }
        if (schema.pattern instanceof RegExp && !schema.pattern.test(current)) {
            errors.push(`${path || 'value'} has an invalid format`);
        }
    } else if (type === 'boolean') {
        if (typeof current !== 'boolean') errors.push(`${path || 'value'} must be a boolean`);
    } else if (type === 'number' || type === 'integer') {
        if (typeof current !== 'number' || !Number.isFinite(current)) {
            errors.push(`${path || 'value'} must be a finite number`);
            return current;
        }
        if (type === 'integer' && !Number.isInteger(current)) {
            errors.push(`${path || 'value'} must be an integer`);
        }
        if (typeof schema.min === 'number' && current < schema.min) {
            errors.push(`${path || 'value'} must be >= ${schema.min}`);
        }
        if (typeof schema.max === 'number' && current > schema.max) {
            errors.push(`${path || 'value'} must be <= ${schema.max}`);
        }
    } else if (type === 'function') {
        if (typeof current !== 'function') errors.push(`${path || 'value'} must be a function`);
    }

    if (Array.isArray(schema.enum) && !schema.enum.includes(current)) {
        errors.push(`${path || 'value'} must be one of: ${schema.enum.join(', ')}`);
    }
    if (typeof schema.check === 'function') {
        try {
            const result = schema.check(current);
            if (result === false) errors.push(`${path || 'value'} failed validation`);
            else if (typeof result === 'string' && result) errors.push(`${path ? `${path}: ${result}` : result}`);
        } catch (error) {
            errors.push(`${path || 'value'} validation threw: ${error?.message || error}`);
        }
    }
    return current;
}

export function validateSchema(schema, value) {
    const errors = [];
    const normalized = validateValue(schema, value, '', errors);
    return { ok: errors.length === 0, value: normalized, errors };
}

export function assertSchema(schema, value, label = 'value') {
    const result = validateSchema(schema, value);
    if (!result.ok) {
        throw new NexusError(`${label} failed validation`, {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: result.errors },
        });
    }
    return result.value;
}
