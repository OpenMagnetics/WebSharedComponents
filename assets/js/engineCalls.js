// engineCalls.js - the calls posted to one engine worker (webKirchhoff, MVB++).
//
// An Embind call is synchronous in its worker, so the worker runs one call at a time and a call that never returns
// blocks every later one; and Comlink never settles the calls of a worker that was terminated. So the calls wait here,
// one is posted at a time, its time starts when the worker begins it, and ending the worker rejects all of them
// (ABT #3872). mkfRuntime.js holds the same rules for webMKF, whose restart also rebuilds the engine's catalogues.

/** Why a call ended without an answer from the engine. */
export const EngineCallEnd = Object.freeze({ TIMEOUT: 'timeout', RESTARTED: 'restarted' });

export class EngineCallEndedError extends Error {
    constructor(message, { methodName, kind }) {
        super(message);
        this.name = 'EngineCallEndedError';
        this.methodName = methodName;
        this.kind = kind;
    }
}

// Set by the workers (engineTrap.js) on an error that leaves the WASM instance damaged. Comlink carries an error's name.
export const ENGINE_TRAP = 'EngineTrapError';

/** Whether `error` says the engine's instance is damaged and its worker must be replaced. */
export const isEngineTrap = (error) => error?.name === ENGINE_TRAP;

/**
 * @param {string} engineName - for the messages
 * @param {number|null} budgetMs - a call that runs longer is stuck; null: no limit
 * @param {(methodName: string) => void} onBroken - a call got stuck or trapped: replace the worker (end() is called first)
 */
export function createEngineCalls({ engineName, budgetMs, onBroken }) {
    const waiting = new Set();
    let tail = Promise.resolve();
    let ended = false;

    /** Rejects every call that has not been answered, and refuses new ones. */
    function end(reason) {
        if (ended) return;
        ended = true;
        const orphans = [...waiting];
        waiting.clear();
        for (const { methodName, reject } of orphans) {
            reject(new EngineCallEndedError(`${engineName} call '${methodName}' was cancelled: ${reason}. Retry the action.`,
                { methodName, kind: EngineCallEnd.RESTARTED }));
        }
    }

    function broken(methodName, reason) {
        console.error(`[${engineName}] ${reason}; replacing the engine worker`);
        end(reason);
        onBroken(methodName);
    }

    /** Runs `invoke` once the calls ahead of it are done. */
    function run(methodName, invoke) {
        if (ended) {
            return Promise.reject(new EngineCallEndedError(`${engineName} call '${methodName}' was made on an engine worker that `
                + 'has since been replaced. Retry the action.', { methodName, kind: EngineCallEnd.RESTARTED }));
        }
        return new Promise((resolve, reject) => {
            const call = { methodName, reject };
            waiting.add(call);
            tail = tail.then(async () => {
                if (!waiting.has(call)) return;
                let timer;
                const stuck = budgetMs == null ? null : new Promise((_, fail) => {
                    timer = setTimeout(() => fail(new EngineCallEndedError(`${engineName} call '${methodName}' did not finish within `
                        + `${Math.round(budgetMs / 1000)}s and was aborted. The engine has been restarted; retry the action.`,
                        { methodName, kind: EngineCallEnd.TIMEOUT })), budgetMs);
                });
                try {
                    const value = await (stuck == null ? invoke() : Promise.race([invoke(), stuck]));
                    if (waiting.delete(call)) resolve(value);
                } catch (error) {
                    if (!waiting.delete(call)) return;
                    reject(error);
                    if (error?.kind === EngineCallEnd.TIMEOUT) broken(methodName, `'${methodName}' did not finish`);
                    else if (isEngineTrap(error)) broken(methodName, `'${methodName}' crashed the engine (${error.message})`);
                } finally {
                    clearTimeout(timer);
                }
            });
        });
    }

    return { run, end };
}
