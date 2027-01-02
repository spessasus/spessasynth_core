import { expect, test } from "vitest";
import { IndexedByteArray } from "../../src";

test("toBeNear allows the tolerance and nothing more", () => {
    expect(440.5).toBeNear(440, 0.5);
    expect(439.5).toBeNear(440, 0.5);
    expect(-50.4).toBeNear(-50, 0.5);
    expect(440.6).not.toBeNear(440, 0.5);
    expect(439.4).not.toBeNear(440, 0.5);
    expect(NaN).not.toBeNear(440, 0.5);
    expect(-Infinity).not.toBeNear(-90, 1000);
});

test("a failed toBeNear names the three numbers", () => {
    expect(() => {
        expect(442, "the pitch of the lead").toBeNear(440, 0.5);
    }).toThrow("the pitch of the lead: expected 442 to be within 0.5 of 440");
    expect(() => {
        expect(440).not.toBeNear(440, 0.5);
    }).toThrow("expected 440 not to be within 0.5 of 440");
});

test("typed arrays with the same values are equal, whatever their class is", () => {
    const read = new IndexedByteArray([1, 2, 3]);
    expect(read).toEqual(new Uint8Array([1, 2, 3]));
    expect({ data: [read] }).toMatchObject({
        data: [new Uint8Array([1, 2, 3])]
    });
    expect(read).not.toEqual(new Uint8Array([1, 2, 4]));
    expect(read).not.toEqual(new Uint8Array([1, 2]));
    expect(new Float32Array([NaN, 0])).toEqual(new Float32Array([NaN, 0]));
    expect(new Float32Array([0])).not.toEqual(new Float32Array([-0]));
});

test("written files are compared by their bytes", () => {
    const file = (...bytes: number[]) => new Uint8Array(bytes).buffer;
    expect(file(1, 2, 3)).toEqual(file(1, 2, 3));
    expect(file(1, 2, 3)).not.toEqual(file(1, 2, 4));
    expect(file(1, 2, 3)).not.toEqual(file(1, 2));
    expect({ saved: file(1) }).not.toMatchObject({ saved: file(2) });
});
