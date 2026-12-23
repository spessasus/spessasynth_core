let failures = 0;

/**
 * Logs a check and counts it as failed if the condition is false.
 * @param condition If the check passes.
 * @param message What the check is about.
 * @param detail What the test got instead, only logged for a failed check.
 */
export function check(condition: boolean, message: string, detail = "") {
    if (condition) {
        console.info(`  ok   ${message}`);
    } else {
        failures++;
        console.error(`  FAIL ${message} ${detail}`);
    }
}

/**
 * A check that is only logged when it fails, for the ones in long loops.
 * @param condition If the check passes.
 * @param message What went wrong.
 */
export function checkQuiet(condition: boolean, message: string) {
    if (!condition) check(condition, message);
}

/**
 * Checks that two values are the same when written as JSON.
 * @param actual The value the test got.
 * @param expected The value it should get.
 * @param message What the check is about.
 */
export function checkEqual(
    actual: unknown,
    expected: unknown,
    message: string
) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    check(a === e, message, `(got ${a}, expected ${e})`);
}

/**
 * Prints the result and exits with code 1 if any check failed.
 * @param name The name of the test.
 */
export function finish(name: string) {
    if (failures > 0) {
        console.error(`${name}: ${failures} check(s) failed!`);
        process.exit(1);
    }
    console.info(`${name}: all checks passed!`);
}
