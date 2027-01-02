// Assertion tests for variationEffectsSend, the send to the GS delay. CC 94 adds to it with a default modulator.
// After the notes, only the delay can still be heard.
import { describe, expect, test } from "vitest";
import {
    GeneratorTypes,
    MIDIControllers,
    type SpessaSynthProcessor
} from "../../../src";
import { levelDb } from "../../utils/measure_audio";
import { testStorage } from "../../utils/read_back";
import {
    makeBank,
    note,
    type RenderEvent,
    renderLeft,
    sineSample
} from "../../utils/render_bank";

const { variationEffectsSend } = GeneratorTypes;
const { reverbDepth, variationDepth } = MIDIControllers;

const plain = makeBank(sineSample());
const sending = makeBank(sineSample(), { [variationEffectsSend]: 800 });

const at = (
    time: number,
    run: (synth: SpessaSynthProcessor) => void
): RenderEvent => ({ time, run });
const noReverb = (time: number) =>
    at(time, (s) => s.controllerChange(0, reverbDepth, 0));
const variation = (time: number, value: number, channel = 0) =>
    at(time, (s) => s.controllerChange(channel, variationDepth, value));

async function tailOf(
    bank: typeof plain,
    events: RenderEvent[],
    from = 1,
    to = 2
) {
    const left = await renderLeft(bank, [noReverb(0), ...events], to, true);
    return levelDb(left, from, to);
}

const SHORT = note(0, 0.19);

describe("the delay plays", () => {
    test("the send of a zone, without CC 94", async () => {
        expect(await tailOf(sending, SHORT)).toBeGreaterThan(
            (await tailOf(plain, SHORT)) + 20
        );
    });

    test("CC 94 of a note, also when it comes during the note", async () => {
        const long = note(0, 0.37);
        const before = await tailOf(plain, [variation(0, 127), ...long]);
        const during = await tailOf(plain, [variation(0.1, 127), ...long]);
        expect(before).toBeGreaterThan(-90);
        expect(during).toBeNear(before, 6);
    });

    // The delay runs from its first use until a reset
    test("on when another channel turns CC 94 off", async () => {
        const events = [...SHORT, variation(0.37, 0, 5)];
        const level = await tailOf(sending, SHORT);
        expect(level).toBeGreaterThan(-90);
        expect(await tailOf(sending, events)).toBeNear(level, 0.5);
    });
});

test("a reset removes what the delay still has, a quiet note doesn't bring it back", async () => {
    const quiet = [
        at(0.29, (s) => s.reset()),
        noReverb(1.16),
        ...note(1.16, 0.06, 69, 1)
    ];
    const level = await tailOf(sending, quiet, 1.5, 3);
    expect(await tailOf(sending, [...SHORT, ...quiet], 1.5, 3)).toBeNear(
        level,
        0.5
    );
});

testStorage(makeBank(sineSample(), { [variationEffectsSend]: 400 }), [
    variationEffectsSend
]);
