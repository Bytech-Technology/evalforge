import pc from "picocolors";

export const log = {
    info(message: string): void {
        console.log(message);
    },
    dim(message: string): void {
        console.log(pc.gray(message));
    },
    step(message: string): void {
        console.log(`${pc.cyan(">")} ${message}`);
    },
    success(message: string): void {
        console.log(`${pc.green("+")} ${message}`);
    },
    warn(message: string): void {
        console.warn(`${pc.yellow("!")} ${message}`);
    },
    error(message: string): void {
        console.error(`${pc.red("x")} ${message}`);
    },
    title(message: string): void {
        console.log(pc.bold(message));
    },
};
