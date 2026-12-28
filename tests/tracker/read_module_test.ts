// Assertion tests for reading the files of all tracker formats: texts, channels, samples and their loops.
import { describe, expect, test } from "vitest";
import { GeneratorTypes } from "../../src";
import { modFile } from "../utils/tracker_files/mod_file";
import { playModule } from "../utils/tracker_files/play_module";

const attenuationOf = ({ bank }: ReturnType<typeof playModule>) =>
    bank.instruments[0].globalZone.getGenerator(
        GeneratorTypes.initialAttenuation,
        0
    );

describe("MOD", () => {
    test("has a title, and its sample names are the message", () => {
        const { midi } = playModule(
            modFile([["C-2 01"]], { samples: [{}, {}] })
        );
        expect(midi.getName()).toBe("Test module");
        expect(midi.getRMIDInfo("comment")).toBe(
            "Converted from ProTracker MOD with SpessaSynth\nSample 1\nSample 2"
        );
    });

    test("the four letters say how many channels it has", () => {
        for (const [tag, channels] of [
            ["M.K.", 4],
            ["6CHN", 6],
            ["12CH", 12]
        ] as const) {
            const file = modFile([["C-2 01"]], { tag, channels });
            expect(playModule(file).channels.length, tag).toBe(channels);
        }
    });

    // The patterns are stored in halves, and only the first ones are in the order list
    test("FLT8 has two patterns next to each other", () => {
        const { channels } = playModule(
            modFile([[], [], ["C-2 01"], ["C-2 02"]], {
                tag: "FLT8",
                orders: [2],
                samples: [{}, {}]
            })
        );
        expect(channels.length).toBe(8);
        expect(channels.map(([voice]) => voice?.sample)).toEqual([
            "Sample 1",
            undefined,
            undefined,
            undefined,
            "Sample 2",
            undefined,
            undefined,
            undefined
        ]);
    });

    test("twice the channels are 6 dB quieter", () => {
        const [four, eight] = [4, 8].map((channels) =>
            attenuationOf(
                playModule(
                    modFile([["C-2 01"]], { tag: `${channels}CHN`, channels })
                )
            )
        );
        expect(eight - four).toBe(60);
    });

    test("samples are signed bytes with a loop, one after the other", () => {
        // Unused samples can have two bytes too
        const samples = Array.from({ length: 14 }, () => ({ length: 2 }));
        const { samples: read } = playModule(
            modFile([["C-2 01 | C-2 02 | C-2 17"]], {
                samples: [
                    { length: 48, loop: [16, 32] },
                    { length: 128, loop: [0, 0] },
                    ...samples,
                    { length: 64 }
                ]
            })
        );
        const wave = (length: number) =>
            Float32Array.from({ length }, (_, i) => (i % 64 < 32 ? 0.5 : -0.5));
        const [first, second] = ["Sample 1", "Sample 2"].map((name) =>
            read.get(name)!
        );
        expect(first.getAudioData()).toEqual(wave(48));
        expect([first.loopStart, first.loopEnd]).toEqual([16, 48]);
        expect(second.getAudioData()).toEqual(wave(128));
        expect([second.loopStart, second.loopEnd]).toEqual([0, 0]);
        // Its number needs more than 4 bits
        expect(read.get("Sample 17")!.getAudioData()).toEqual(wave(64));
    });

    test("a file that ends inside of a sample still plays", () => {
        const { samples, first } = playModule(
            modFile([["C-2 01"]], { samples: [{ length: 128 }] }).slice(0, -28)
        );
        expect(first[0]).toBeDefined();
        const sample = samples.get("Sample 1")!;
        expect(sample.getAudioData().length).toBe(100);
        expect(sample.loopEnd).toBe(100);
    });
});
