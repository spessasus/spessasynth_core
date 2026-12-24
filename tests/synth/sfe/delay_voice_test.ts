// Assertion tests for delayVoice: the sample, the envelopes and the LFOs all start late.
import { describe, expect, test } from "vitest";
import {
    BasicSample,
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers,
    SampleTypes
} from "../../../src";
import {
    firstSound,
    lastSound,
    levelDb,
    maxDifference
} from "../../utils/measure_audio";
import {
    makeBank,
    note,
    QUANTUM,
    type RenderEvent,
    renderLeft,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

// -1200 timecents is half a second
const DELAY = 0.5;
const DELAY_TIMECENTS = -1200;

// A sample without a loop, 441 points of DC and then silence
const block = new BasicSample(
    "block",
    SAMPLE_RATE,
    60,
    0,
    SampleTypes.monoSample,
    0,
    0
);
block.setAudioData(new Float32Array(4410).fill(0.5, 0, 441), SAMPLE_RATE);

const playBlock = (delay?: number, before: RenderEvent[] = []) =>
    renderLeft(
        makeBank(block, {
            [GeneratorTypes.sampleModes]: 0,
            ...(delay !== undefined && { [GeneratorTypes.delayVoice]: delay })
        }),
        [...before, ...note(0, 2, 60)],
        1
    );
const playSine = (
    generators: Partial<Record<GeneratorType, number>>,
    length: number
) => renderLeft(makeBank(sineSample(), generators), note(0, length), 2);

describe("a delayed voice", () => {
    test("plays its sample from the first point, half a second late", async () => {
        const plain = await playBlock();
        const delayed = await playBlock(DELAY_TIMECENTS);
        const start = firstSound(delayed);
        expect(firstSound(plain)).toBeLessThan(QUANTUM);
        expect(start - firstSound(plain)).toBeNear(
            DELAY * SAMPLE_RATE,
            QUANTUM
        );
        expect(lastSound(delayed) - start).toBeNear(
            lastSound(plain) - firstSound(plain),
            1
        );
    });

    test("starts its envelope late too", async () => {
        // An attack of 0.25 s
        const attack = { [GeneratorTypes.attackVolEnv]: -2400 };
        const plain = await playSine(attack, 3);
        const delayed = await playSine(
            { ...attack, [GeneratorTypes.delayVoice]: DELAY_TIMECENTS },
            3
        );
        expect(levelDb(delayed, 0, DELAY - 0.01)).toBe(-Infinity);
        // It starts with the first quantum at or after its time and sounds the same from there
        const shift = Math.ceil((DELAY * SAMPLE_RATE) / QUANTUM) * QUANTUM;
        const difference = maxDifference(
            plain.subarray(0, SAMPLE_RATE),
            delayed.subarray(shift, shift + SAMPLE_RATE)
        );
        expect(difference).toBeLessThan(1e-6);
    });

    test("plays the minimum note length when the note ends before its start", async () => {
        const left = await playSine(
            { [GeneratorTypes.delayVoice]: DELAY_TIMECENTS },
            0.1
        );
        expect(levelDb(left, DELAY, DELAY + 0.02)).toBeGreaterThan(-40);
        expect(levelDb(left, 1, 1.5)).toBeLessThan(-90);
    });
});

describe("the shortest times", () => {
    test("-32768 is no delay, like the default", async () => {
        const difference = maxDifference(
            await playBlock(-32_768),
            await playBlock()
        );
        expect(difference).toBe(0);
    });

    // The NRPNs of SF2 (MSB 120) add to a generator. This one is 50 below the center
    test("-32768 stays no delay when an NRPN takes something away", async () => {
        const nrpn: RenderEvent = {
            time: 0,
            run: (synth) => {
                for (const [controller, value] of [
                    [MIDIControllers.nonRegisteredParameterMSB, 120],
                    [
                        MIDIControllers.nonRegisteredParameterLSB,
                        GeneratorTypes.delayVoice
                    ],
                    [MIDIControllers.dataEntryMSB, 63],
                    [MIDIControllers.dataEntryLSB, 78]
                ] as const)
                    synth.controllerChange(0, controller, value);
            }
        };
        const difference = maxDifference(
            await playBlock(-32_768, [nrpn]),
            await playBlock()
        );
        expect(difference).toBe(0);
    });

    test("-12000 is a real delay of 1 ms, up to one quantum late", async () => {
        const late =
            firstSound(await playBlock(-12_000)) -
            firstSound(await playBlock());
        expect(late).toBeGreaterThan(0);
        expect(late).toBeLessThanOrEqual(44 + QUANTUM);
    });

    // Like the SF2 delays
    test("everything between them counts as -12000", async () => {
        const difference = maxDifference(
            await playBlock(-20_000),
            await playBlock(-12_000)
        );
        expect(difference).toBe(0);
    });
});

testStorage(
    makeBank(sineSample(), { [GeneratorTypes.delayVoice]: DELAY_TIMECENTS }),
    [GeneratorTypes.delayVoice]
);
