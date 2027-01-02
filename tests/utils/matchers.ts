import { expect, type MatcherState } from "vitest";

/*
 * What expect() can do in our tests in addition to Vitest's own functions. vitest.config.js loads this file for every test.
 */

declare module "vitest" {
    // The parameters have to be the same as in Vitest
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    interface Matchers<R extends void | Promise<void>, T> {
        /**
         * The number is at most `tolerance` away from the expected one.
         */
        toBeNear: (expected: number, tolerance: number) => R;
    }
}

expect.extend({
    toBeNear(
        this: MatcherState,
        received: number,
        expected: number,
        tolerance: number
    ) {
        return {
            pass: Math.abs(received - expected) <= tolerance,
            message: () =>
                `expected ${received}${this.isNot ? " not" : ""} to be within ${tolerance} of ${expected}`
        };
    }
});

/**
 * The values of a typed array or of a written file, which is an ArrayBuffer.
 */
const valuesOf = (data: unknown) => {
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    return ArrayBuffer.isView(data) && !(data instanceof DataView)
        ? (data as Uint8Array)
        : undefined;
};

// Arrays with the same values are equal. Vitest compares the class of typed arrays too, but bytes read from a file are
// An IndexedByteArray and not a Uint8Array. It never looks into an ArrayBuffer, so any two of them would be equal
expect.addEqualityTesters([
    (a: unknown, b: unknown) => {
        const [first, second] = [valuesOf(a), valuesOf(b)];
        if (!first || !second) return;
        return (
            first.length === second.length &&
            first.every((v, i) => Object.is(v, second[i]))
        );
    }
]);
