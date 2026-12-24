import { SpessaLog } from "../../src";

/**
 * Runs a function and returns the warnings it logged, also when the log is turned off.
 */
export function warningsOf(run: () => unknown) {
    const warnings = new Array<string>();
    const { warnEnabled } = SpessaLog;
    const { warn } = SpessaLog.logFunctions;
    SpessaLog.warnEnabled = true;
    SpessaLog.logFunctions.warn = (...message: unknown[]) => {
        warnings.push(message.join(" "));
    };
    try {
        run();
    } finally {
        SpessaLog.logFunctions.warn = warn;
        SpessaLog.warnEnabled = warnEnabled;
    }
    return warnings;
}
