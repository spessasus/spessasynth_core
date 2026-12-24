// Assertion tests for ignoreNoteOff: the voice keeps playing after the note off and after the sustain pedal is released.
import { describe, expect, test } from "vitest";
import {
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers
} from "../../../src";
import { levelDb } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    render,
    type RenderEvent,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "./read_back";

const normal = makeBank(sineSample());
const ignoring = makeBank(sineSample(), { [GeneratorTypes.ignoreNoteOff]: 1 });

const pedal = (time: number, value: number): RenderEvent => ({
    time,
    run: (s) => s.controllerChange(0, MIDIControllers.sustainPedal, value)
});
const HELD_LEVEL = levelDb(await renderLeft(normal, note(0), 0.2), 0.1, 0.2);

describe("after the note off", () => {
    test("the voice keeps its level", async () => {
        const left = await renderLeft(ignoring, note(0, 0.2), 1);
        expect(levelDb(left, 0.5, 1)).toBeNear(HELD_LEVEL, 0.1);
    });

    test("a normal voice ends", async () => {
        const left = await renderLeft(normal, note(0, 0.2), 1);
        expect(levelDb(left, 0.5, 1)).toBeLessThan(-90);
    });
});

describe("after the sustain pedal is released", () => {
    const events = [...note(0, 0.2), pedal(0.1, 127), pedal(0.4, 0)];

    test("the voice keeps its level", async () => {
        const left = await renderLeft(ignoring, events, 1);
        expect(levelDb(left, 0.6, 1)).toBeNear(HELD_LEVEL, 0.1);
    });

    test("a normal voice ends, the pedal held it until then", async () => {
        const left = await renderLeft(normal, events, 1);
        expect(levelDb(left, 0.3, 0.4)).toBeNear(HELD_LEVEL, 0.1);
        expect(levelDb(left, 0.6, 1)).toBeLessThan(-90);
    });
});

describe("a very short note", () => {
    // 100 dB in half a second, so it is 20 to 30 dB down at 0.1 s
    const play = (generators: Partial<Record<GeneratorType, number>>) =>
        render(
            makeBank(sineSample(), {
                [GeneratorTypes.sustainVolEnv]: 1440,
                [GeneratorTypes.decayVolEnv]: -1200,
                ...generators
            }),
            note(0, 0.01),
            2
        );

    test("plays its whole decay and ends with it", async () => {
        const { left, voicesAtEnd } = await play({
            [GeneratorTypes.ignoreNoteOff]: 1
        });
        expect(levelDb(left, 0.1, 0.15)).toBeNear(HELD_LEVEL - 25, 10);
        expect(voicesAtEnd).toBe(0);
    });

    test("ends at once in a normal voice", async () => {
        const { left } = await play({});
        expect(levelDb(left, 0.1, 0.15)).toBeLessThan(-90);
    });
});

test("stopping all notes ends the voice", async () => {
    const left = await renderLeft(
        ignoring,
        [...note(0), { time: 0.2, run: (s) => s.stopAll() }],
        1
    );
    expect(levelDb(left, 0.5, 1)).toBeLessThan(-90);
});

testStorage(ignoring, [GeneratorTypes.ignoreNoteOff]);
