import { describe, expect, test } from "vitest";
import { DrumParameterUtils } from "../../src";

// Checks that the helpers for drum parameters know every parameter, so a new one can't be forgotten

const KEY = 36;

/**
 * Another value for every parameter of a key.
 */
const changed = <T extends object>(defaults: T) =>
    Object.fromEntries(
        Object.entries(defaults).map(([parameter, value]) => [
            parameter,
            typeof value === "boolean" ? !value : Number(value) + 1
        ])
    ) as T;

describe.each([
    [
        "drum parameter",
        DrumParameterUtils.DEFAULT_DATA[KEY],
        DrumParameterUtils.copyInto,
        DrumParameterUtils.isDefault
    ],
    [
        "user drum set parameter",
        DrumParameterUtils.DEFAULT_USER_DATA[KEY],
        // The helpers for user drum sets take more than the plain ones, and get the right data here
        DrumParameterUtils.copyIntoUser as typeof DrumParameterUtils.copyInto,
        DrumParameterUtils.isUserDefault as typeof DrumParameterUtils.isDefault
    ]
])("every %s", (_, defaults, copyInto, isDefault) => {
    test("gets copied", () => {
        const source = changed(defaults);
        const copy = { ...defaults };
        copyInto(source, copy);
        expect(copy).toEqual(source);
    });

    test("counts as changed when it isn't the default", () => {
        expect(isDefault({ ...defaults }, KEY)).toBe(true);
        const values = Object.entries<number | boolean>(
            changed({ ...defaults })
        );
        for (const [parameter, value] of values)
            expect(
                isDefault({ ...defaults, [parameter]: value }, KEY),
                parameter
            ).toBe(false);
    });
});

test("copying a user drum key into a channel leaves out what only a user drum set has", () => {
    const channel = { ...DrumParameterUtils.DEFAULT_DATA[KEY] };
    DrumParameterUtils.copyInto(
        changed(DrumParameterUtils.DEFAULT_USER_DATA[KEY]),
        channel
    );
    expect(Object.keys(channel)).toEqual(
        Object.keys(DrumParameterUtils.DEFAULT_DATA[KEY])
    );
});
