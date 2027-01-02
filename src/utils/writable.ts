/**
 * A class whose `readonly` members can be written, for the code that computes them.
 */
export type Writable<T> = { -readonly [K in keyof T]: T[K] };
