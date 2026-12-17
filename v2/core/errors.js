export const ErrorCodes = Object.freeze({
    INTERNAL: 'NM_INTERNAL',
    VALIDATION_ERROR: 'NM_VALIDATION_ERROR',
    CONFIG_ERROR: 'NM_CONFIG_ERROR',
    DEPENDENCY_ERROR: 'NM_DEPENDENCY_ERROR',
    LIFECYCLE_ERROR: 'NM_LIFECYCLE_ERROR',
    MODULE_INIT_FAILED: 'NM_MODULE_INIT_FAILED',
    MODULE_START_FAILED: 'NM_MODULE_START_FAILED',
    MODULE_STOP_FAILED: 'NM_MODULE_STOP_FAILED',
    MODULE_DISPOSE_FAILED: 'NM_MODULE_DISPOSE_FAILED',
    ALREADY_REGISTERED: 'NM_ALREADY_REGISTERED',
    UNKNOWN_MODULE: 'NM_UNKNOWN_MODULE',
    SERVICE_NOT_FOUND: 'NM_SERVICE_NOT_FOUND',
    SERVICE_CONFLICT: 'NM_SERVICE_CONFLICT',
    NOT_INITIALIZED: 'NM_NOT_INITIALIZED',
    OPERATION_ABORTED: 'NM_OPERATION_ABORTED',
    OPERATION_TIMEOUT: 'NM_OPERATION_TIMEOUT',
    STORAGE_ERROR: 'NM_STORAGE_ERROR',
    EXTRACTION_FAILED: 'NM_EXTRACTION_FAILED',
    RECONCILIATION_FAILED: 'NM_RECONCILIATION_FAILED',
    RETRIEVAL_FAILED: 'NM_RETRIEVAL_FAILED',
    PROMPT_FAILED: 'NM_PROMPT_FAILED',
    UI_FAILED: 'NM_UI_FAILED',
});

export class NexusError extends Error {
    constructor(message, { code = ErrorCodes.INTERNAL, moduleId = null, cause = null, details = null, recoverable = false } = {}) {
        super(String(message || 'Nexus Memory error'));
        this.name = 'NexusError';
        this.code = code;
        this.moduleId = moduleId;
        this.details = details;
        this.recoverable = Boolean(recoverable);
        this.timestamp = Date.now();
        if (cause !== null && cause !== undefined) this.cause = cause;
    }

    toJSON() {
        return {
            name: this.name,
            message: this.message,
            code: this.code,
            moduleId: this.moduleId,
            details: this.details,
            recoverable: this.recoverable,
            timestamp: this.timestamp,
            cause: this.cause instanceof Error ? { name: this.cause.name, message: this.cause.message } : (this.cause ?? null),
        };
    }
}

export function isNexusError(value) {
    return value instanceof NexusError;
}

export function toNexusError(error, context = {}) {
    if (error instanceof NexusError) {
        if (context.moduleId && !error.moduleId) error.moduleId = context.moduleId;
        return error;
    }
    const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
    return new NexusError(message, {
        code: context.code || ErrorCodes.INTERNAL,
        moduleId: context.moduleId || null,
        cause: error instanceof Error ? error : null,
        details: context.details ?? null,
        recoverable: context.recoverable ?? false,
    });
}

export function isAbortError(error) {
    if (!error) return false;
    if (error instanceof NexusError) {
        return error.code === ErrorCodes.OPERATION_ABORTED || error.code === ErrorCodes.OPERATION_TIMEOUT;
    }
    return error.name === 'AbortError' || error.code === 'ABORT_ERR';
}
