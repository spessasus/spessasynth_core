// Assertion tests for reading the files of all tracker formats: texts, channels, samples and their loops.
import { describe, expect, test } from "vitest";
import { GeneratorTypes } from "../../src";
import { itFile } from "../utils/tracker_files/it_file";
import { modFile } from "../utils/tracker_files/mod_file";
import {
    playModule,
    rightOf,
    startsOf
} from "../utils/tracker_files/play_module";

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

    // OpenMPT: "ADPCM", a table with 16 differences, then two numbers of its entries in each byte, the low one first
    test("can have packed samples from ModPlug", () => {
        const file = modFile([["C-2 01 | C-2 02"]], {
            samples: [{ length: 4, loop: [0, 0] }, {}]
        });
        const table = [0, 1, 2, 3, 4, 5, 6, 7, -8, -7, -6, -5, -4, -3, -2, -1];
        const dataStart = file.length - 64 - 4;
        const { samples } = playModule(
            Uint8Array.from([
                ...file.slice(0, dataStart),
                ...new TextEncoder().encode("ADPCM"),
                ...table,
                0xf3,
                0x12,
                ...file.slice(-64)
            ])
        );
        expect(
            Array.from(
                samples.get("Sample 1")!.getAudioData(),
                (point) => point * 128
            )
        ).toEqual([3, 2, 4, 5]);
        // The next one starts right behind it
        expect(samples.get("Sample 2")!.getAudioData()[0]).toBe(0.5);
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

describe("IT", () => {
    const levelOf = (options: Parameters<typeof itFile>[1]) =>
        playModule(itFile([["C-5 01"]], options)).first[0]!.level;

    test("a channel leaves out the values that it had before", () => {
        const { channels } = playModule(
            itFile(
                [
                    [
                        "C-5 01 v20",
                        "C-5 01 v20 | D-5 02 v30",
                        "C-5 02 v20 | D-5 02 v30",
                        "... .. v10"
                    ]
                ],
                { samples: [{}, {}] }
            )
        );
        const [first, second] = channels.map((channel) =>
            [0, 6, 12, 18].map((tick) => {
                const voice = channel[tick];
                return voice && [voice.sample, voice.volume, voice.starts];
            })
        );
        expect(first).toEqual([
            ["Sample 1", 20, true],
            ["Sample 1", 20, true],
            ["Sample 2", 20, true],
            ["Sample 2", 10, false]
        ]);
        expect(second).toEqual([
            undefined,
            ["Sample 2", 30, true],
            ["Sample 2", 30, true],
            ["Sample 2", 30, false]
        ]);
    });

    test("254 in the order list is skipped, and 255 is the end", () => {
        const { first } = playModule(
            itFile([["C-5 01 ... C00"], ["D-5 01 ... C00"]], {
                orders: [1, 254, 0, 255, 1]
            })
        );
        expect(startsOf(first)).toEqual([0, 6]);
        expect(first[6]!.hertz).toBeLessThan(first[0]!.hertz);
        expect(first.length).toBe(12);
    });

    test("a pattern without data has 64 empty rows", () => {
        const { first } = playModule(
            itFile([[], ["C-5 01"]], { orders: [0, 1, 255] })
        );
        expect(startsOf(first)).toEqual([64 * 6]);
    });

    test("only the channels with something in them are there", () => {
        const { channels } = playModule(
            itFile([["| C-5 01 | | C-5 01"]], { pans: [0, 0, 32, 64] })
        );
        expect(channels.map(([voice]) => voice!.pan)).toEqual([0, 1]);
    });

    test("a muted channel has no notes, but its speed still counts", () => {
        const { channels } = playModule(
            itFile([["C-5 01 ... A03 | C-5 01", "| C-5 01"]], {
                pans: [32 + 128]
            })
        );
        expect(startsOf(channels[0])).toEqual([]);
        expect(startsOf(channels[1])).toEqual([0, 3]);
    });

    test("surround is played in the center", () => {
        const { first } = playModule(itFile([["C-5 01"]], { pans: [100] }));
        expect(first[0]!.pan).toBe(0.5);
    });

    test("the song, the channel and the sample each have a volume", () => {
        const full = levelOf({});
        for (const options of [
            { globalVolume: 64 },
            { channelVolumes: [32] },
            { samples: [{ globalVolume: 32 }] }
        ])
            expect(levelOf(options) / full).toBeNear(0.5, 0.02);
    });

    // OpenMPT: Impulse Tracker saves 31 as the slowest tempo
    test("the tempo can be 31", () => {
        const { midi } = playModule(itFile([["C-5 01"]], { tempo: 31 }));
        expect(midi.midiTicksToSeconds(31)).toBeNear(2.5, 0.001);
    });

    test("half the mix volume is 6 dB quieter", () => {
        const [full, half] = [48, 24].map((mixVolume) =>
            attenuationOf(playModule(itFile([["C-5 01"]], { mixVolume })))
        );
        expect(half - full).toBeNear(60, 1);
    });

    // Its levels depend on the number of channels, one has 2 / 3 of the normal one
    test("a file of ModPlug Tracker is quieter", () => {
        const [normal, modPlug] = ([0x2_14, 0x2_17] as const).map((version) =>
            attenuationOf(
                playModule(
                    itFile([["C-5 01"]], { versions: [version, 0x2_00] })
                )
            )
        );
        expect(modPlug - normal).toBeNear(35, 1);
    });

    // The names are written backwards, then there is the size of each value
    const field = (name: string, values: number[]) => [
        ...new TextEncoder().encode(name),
        1,
        0,
        ...values
    ];

    // It writes the field for all of them, and the instrument has a bit that says if it uses its pan
    test("the pan that OpenMPT writes needs an instrument with a pan", () => {
        const { first } = playModule(
            itFile([["C-5 01", "C-5 02"]], {
                pans: [0],
                instruments: [{}, { pan: 16, keys: (key) => [key, 1] }],
                extensions: [
                    ...new TextEncoder().encode("XTPM"),
                    ...field("...P", [128, 192])
                ]
            })
        );
        expect(rightOf(first[0])).toBeNear(0, 0.01);
        expect(rightOf(first[6])).toBeNear(0.75, 0.01);
    });

    test("OpenMPT has more values behind the patterns", () => {
        const { midi, first } = playModule(
            itFile([["C-5 01", "C-5 02"]], {
                instruments: [{}, { keys: (key) => [key, 1] }],
                extensions: [
                    ...new TextEncoder().encode("XTPM"),
                    // The volumes of both instruments
                    ...field("..VG", [64, 32]),
                    ...new TextEncoder().encode("STPM"),
                    // The tempo is in beats per minute with 8 rows each
                    ...field("..MT", [2]),
                    ...field(".BPR", [8]),
                    ...field("..TD", [150])
                ]
            })
        );
        expect(first[6]!.level / first[0]!.level).toBeNear(0.5, 0.02);
        // Every row has 6 ticks
        expect(midi.midiTicksToSeconds(6 * 8)).toBeNear(60 / 150, 0.001);
    });
});
