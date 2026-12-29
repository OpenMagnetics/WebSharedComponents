// engineTrap.js - for the engine workers: loading a WASM module and telling a crash from a refusal (ABT #3872).
import { ENGINE_TRAP } from './engineCalls.js';

/** The text at `url`; a failed download is an error here, not a script that later fails to parse. */
export async function fetchEngineScript(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`The engine could not be downloaded: ${url} answered ${response.status}`);
    return response.text();
}

/**
 * The error to throw to the main thread for `error`, with `message`. A trap (out-of-bounds access, unreachable, abort) or
 * a stack overflow ends a call halfway, so the instance's memory and stack are no longer trustworthy: it is named
 * ENGINE_TRAP, and the runtime replaces the worker. A C++ exception is a refusal and leaves the instance sound.
 */
export function engineError(error, message) {
    const reported = new Error(message);
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) reported.name = ENGINE_TRAP;
    return reported;
}
