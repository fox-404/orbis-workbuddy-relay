export class E2eError extends Error {
    code;
    constructor(code, message, options) {
        super(message);
        this.name = "E2eError";
        this.code = code;
        if (options?.cause !== undefined) {
            this.cause = options.cause;
        }
    }
}
export function isE2eError(value) {
    return value instanceof E2eError;
}
