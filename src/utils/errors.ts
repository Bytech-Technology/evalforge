export class EvalForgeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "EvalForgeError";
    }
}
