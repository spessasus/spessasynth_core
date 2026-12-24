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

// Typed arrays with the same values are equal. Vitest compares the class too, but bytes read from a file are an
// IndexedByteArray and not a Uint8Array
const isTypedArray = (value: unknown): value is Uint8Array =>
    ArrayBuffer.isView(value) && !(value instanceof DataView);

expect.addEqualityTesters([
    (a: unknown, b: unknown) =>
        isTypedArray(a) && isTypedArray(b)
            ? a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
            : undefined
]);
