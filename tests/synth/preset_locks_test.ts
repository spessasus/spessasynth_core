// Assertion tests for a locked preset and a locked bank select: what the channel plays in the synthesizer, and in a song
// That gets them from a snapshot (snapshotToModification).
import { describe, expect, test } from "vitest";
import {
    BasicMIDI,
    type BasicSoundBank,
    type MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    type MIDISystem,
    MIDIUtils,
    type SpessaSynthProcessor,
    SpessaSynthSequencer,
    snapshotToModification
} from "../../src";
import { bankOfPatches, type TestPatch } from "../utils/bank_of_patches";
import { pitchOf } from "../utils/measure_audio";
import { addNote, midiFile } from "../utils/midi_file";
import { makeBank, sineSample, synthWith } from "../utils/render_bank";
import { playFor } from "../utils/run_sequencer";

const { gs, reset, xg } = MIDIUtils;
const { bankSelect, bankSelectLSB } = MIDIControllers;

const MELODIC: TestPatch[] = [
    [0, 0, 0, false],
    [0, 0, 1, false],
    [0, 0, 5, false],
    [8, 0, 5, false],
    [0, 0, 16, false],
    [0, 1, 16, false]
];
const GS_KITS: TestPatch[] = [
    [0, 0, 0, true],
    [0, 0, 16, true]
];
const XG_KITS: TestPatch[] = [
    [127, 0, 0, false],
    [127, 0, 16, false],
    [120, 0, 0, false],
    [120, 0, 16, false]
];
const gsBank = bankOfPatches([...MELODIC, ...GS_KITS]);
const xgBank = bankOfPatches([...MELODIC, ...XG_KITS]);

// For the names of the tests
const songFor = (system: MIDISystem | undefined) =>
    system ? `a song for ${system.toUpperCase()}` : "a song without a reset";

/**
 * A song for one channel with a reset (or none), a note at tick 20 and one at tick 960.
 */
const makeSong = (
    system: MIDISystem | undefined,
    channel: number,
    add?: (m: MIDIBuilder) => void
) =>
    midiFile([0], (m) => {
        if (system) m.tracks[0].pushEvents([reset(0, system)]);
        add?.(m);
        addNote(m, 20, 400, 1, channel);
        addNote(m, 960, 1900, 1, channel);
    });

function synthIn(system: MIDISystem, bank: BasicSoundBank) {
    const synth = synthWith(bank);
    synth.systemExclusive(reset(0, system).data);
    return synth;
}
function playTo(synth: SpessaSynthProcessor, song: BasicMIDI, ticks = 100) {
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([song]);
    seq.play();
    playFor(seq, song.midiTicksToSeconds(ticks));
    return seq;
}
function lockPreset(synth: SpessaSynthProcessor, channel: number) {
    synth.midiChannels[channel].setSystemParameter("presetLock", true);
}
const presetOf = (synth: SpessaSynthProcessor, channel = 0) =>
    synth.midiChannels[channel].preset?.name;

/**
 * Plays a copy of the song that was changed to a snapshot of the synthesizer.
 */
function playExport(
    from: SpessaSynthProcessor,
    song: BasicMIDI,
    bank: BasicSoundBank,
    ticks?: number
) {
    const copy = BasicMIDI.copyFrom(song);
    copy.modify([snapshotToModification(from.getSnapshot())]);
    const synth = synthWith(bank);
    playTo(synth, copy, ticks);
    return synth;
}
/**
 * What the first channel plays: in the synthesizer, in the exported song and in another one with the snapshot.
 */
function presetsOf(synth: SpessaSynthProcessor, song: BasicMIDI, ticks = 100) {
    const other = synthWith(gsBank);
    other.applySnapshot(synth.getSnapshot());
    return {
        synth: presetOf(synth),
        song: presetOf(playExport(synth, song, gsBank, ticks)),
        other: presetOf(other)
    };
}

describe("a locked preset that the tone map selected", () => {
    const song = makeSong("gs", 0, (m) => {
        // TONE MAP-0 NUMBER 1 for part 1
        m.systemExclusive(5, 1, gs(0x40, 0x41, 0x01, [1]));
        m.programChange(10, 1, 0, 16);
    });
    const everywhere = { synth: "0:1:16", song: "0:1:16", other: "0:1:16" };
    function playAndLock() {
        const synth = synthWith(gsBank);
        const seq = playTo(synth, song);
        lockPreset(synth, 0);
        return { synth, seq };
    }

    test("stays everywhere, also after a seek, which resets the channels", () => {
        const { synth, seq } = playAndLock();
        expect(presetsOf(synth, song)).toEqual(everywhere);
        seq.currentTime = 0.5;
        expect(presetsOf(synth, song)).toEqual(everywhere);
    });

    test("stays when CC 32 is locked after it", () => {
        const { synth } = playAndLock();
        synth.midiChannels[0].lockController(bankSelectLSB, true);
        expect(presetsOf(synth, song)).toEqual(everywhere);
    });

    test("doesn't leave the map to the next song", () => {
        const { synth } = playAndLock();
        synth.midiChannels[0].setSystemParameter("presetLock", false);
        synth.reset();
        const next = makeSong("gs", 0, (m) => {
            m.programChange(10, 1, 0, 16);
        });
        playTo(synth, next);
        expect(presetOf(synth)).toBe("0:0:16");
    });
});

describe("a bank select that waits for its program change", () => {
    const song = makeSong("gs", 0, (m) => {
        m.programChange(10, 1, 0, 5);
        m.controllerChange(100, 1, 0, bankSelect, 8);
    });
    function play() {
        const synth = synthWith(gsBank);
        playTo(synth, song, 200);
        return synth;
    }

    test("doesn't belong to a locked preset", () => {
        const synth = play();
        lockPreset(synth, 0);
        expect(presetsOf(synth, song, 200)).toEqual({
            synth: "0:0:5",
            song: "0:0:5",
            other: "0:0:5"
        });
    });

    test("still waits in a snapshot", () => {
        const synth = synthWith(gsBank);
        synth.applySnapshot(play().getSnapshot());
        expect(presetOf(synth)).toBe("0:0:5");
        synth.programChange(0, 5);
        expect(presetOf(synth)).toBe("8:0:5");
    });

    test("still waits after refreshPresets", () => {
        const synth = play();
        synth.refreshPresets();
        expect(presetOf(synth)).toBe("0:0:5");
    });
});

// The system decides which bank MSB has drums, and a song can have another system than the synthesizer had
describe("a locked drum kit", () => {
    const FROM = ["xg", "gm2"] as const;
    for (const from of FROM)
        for (const to of ["gs", "gm", "gm2", "xg", undefined] as const)
            test(`of ${from.toUpperCase()} is one in ${songFor(to)} too`, () => {
                const song = makeSong(to, 9, (m) => {
                    m.programChange(10, 1, 9, 0);
                });
                for (const lockDrumMap of [false, true]) {
                    const synth = synthIn(from, xgBank);
                    synth.programChange(9, 16);
                    lockPreset(synth, 9);
                    if (lockDrumMap)
                        synth.midiChannels[9].lockMIDIParameter(
                            "drumMap",
                            true
                        );
                    // The second bank has no kits for XG and GM2
                    for (const bank of [xgBank, gsBank]) {
                        const played = playExport(synth, song, bank);
                        expect(played.midiChannels[9]).toMatchObject({
                            drumChannel: true,
                            preset: { isDrum: true, program: 16 }
                        });
                    }
                }
            });

    for (const [bankMSB, bankLSB] of [
        [127, 1],
        [120, 0],
        [127, 0]
    ])
        test(`of XG keeps the bank ${bankMSB}:${bankLSB} in ${songFor("xg")}`, () => {
            const bank = bankOfPatches([
                ...MELODIC,
                ...XG_KITS,
                [127, 1, 16, false]
            ]);
            const synth = synthIn("xg", bank);
            synth.controllerChange(9, bankSelect, bankMSB);
            synth.controllerChange(9, bankSelectLSB, bankLSB);
            synth.programChange(9, 16);
            lockPreset(synth, 9);
            const song = makeSong("xg", 9, (m) => {
                m.programChange(10, 1, 9, 0);
            });
            const wanted = `${bankMSB}:${bankLSB}:16`;
            expect(presetOf(synth, 9)).toBe(wanted);
            expect(presetOf(playExport(synth, song, bank), 9)).toBe(wanted);
        });

    // The XG specification has 127 for drums, the GM2 one 78H (120).
    // Another player may not find the kit on the other bank
    const DRUM_BANKS = { xg: 127, gm2: 120 };
    for (const from of FROM)
        for (const to of FROM)
            test(`of ${from.toUpperCase()} has the bank MSB ${DRUM_BANKS[to]} in ${songFor(to)}`, () => {
                for (const channel of [3, 9]) {
                    const synth = synthIn(from, xgBank);
                    synth.controllerChange(
                        channel,
                        bankSelect,
                        DRUM_BANKS[from]
                    );
                    synth.programChange(channel, 16);
                    lockPreset(synth, channel);
                    const played = playExport(
                        synth,
                        makeSong(to, channel),
                        xgBank
                    );
                    expect(presetOf(played, channel)).toBe(
                        `${DRUM_BANKS[to]}:0:16`
                    );
                }
            });
});

// Only XG shifts drums, so the system that the kit was locked in counts
test("a locked XG kit keeps its note shift, also in a snapshot", () => {
    const kit = makeBank(sineSample());
    kit.presets[0].bankMSB = 127;
    kit.flush();
    const locked = synthIn("xg", kit);
    locked.systemExclusive(xg(0x08, 9, 0x08, [0x42]));
    lockPreset(locked, 9);
    expect(locked.midiChannels[9].drumChannel).toBe(true);
    expect(pitchOf(locked, 9)).toBeNear(200, 1);

    // The next song is for GS
    locked.systemExclusive(reset(0, "gs").data);
    locked.systemExclusive(gs(0x40, 0x10, 0x16, [0x42]));
    const restored = synthWith(kit);
    restored.applySnapshot(locked.getSnapshot());
    expect(pitchOf(locked, 9)).toBeNear(200, 1);
    expect(pitchOf(restored, 9)).toBeNear(200, 1);
});

describe("a locked drum map plays the same in the exported song, with", () => {
    const channel = 2;
    const rhythmPart = (map: number) => gs(0x40, 0x13, 0x15, [map]);
    for (const [name, lockedMap, partModes, wanted] of [
        ["a part mode for drums, locked to melodic", 0, [1], "0:0:16"],
        ["a part mode for melodic, locked to drums", 2, [0], "0:0:16 drums"],
        ["no part mode, locked to drums", 2, [], "0:0:16 drums"],
        ["another drum map", 2, [1], "0:0:16 drums"],
        // They select program 0, like without the lock
        ["another drum map after the program", 2, [1, 1], "0:0:0 drums"],
        ["the melodic mode after the program", 0, [0, 0], "0:0:0"],
        ["drums after the program, locked to melodic", 0, [0, 1], "0:0:0"]
    ] as const)
        test(name, () => {
            const song = makeSong("gs", channel, (m) => {
                const [before, after] = partModes;
                if (before !== undefined)
                    m.systemExclusive(5, 1, rhythmPart(before));
                m.programChange(10, 1, channel, 16);
                if (after !== undefined)
                    m.systemExclusive(15, 1, rhythmPart(after));
            });
            const synth = synthIn("gs", gsBank);
            synth.systemExclusive(rhythmPart(lockedMap));
            synth.midiChannels[channel].lockMIDIParameter("drumMap", true);
            const played = playExport(synth, song, gsBank);
            playTo(synth, song);
            for (const s of [synth, played]) {
                expect(presetOf(s, channel)).toBe(wanted);
                expect(s.midiChannels[channel].midiParameters.drumMap).toBe(
                    lockedMap
                );
            }
        });
});

describe("a locked bank select", () => {
    const bank = bankOfPatches([
        ...MELODIC,
        ...GS_KITS,
        ...XG_KITS,
        [0, 1, 0, false],
        [0, 3, 0, false],
        [0, 3, 5, false],
        [8, 0, 0, false],
        [8, 1, 0, false],
        [8, 1, 5, false],
        [8, 3, 0, false],
        [8, 3, 5, false],
        [126, 0, 0, false]
    ]);
    function lockedSynth(
        controller: MIDIController,
        value: number,
        channel = 0,
        system: MIDISystem = "gs"
    ) {
        const synth = synthIn(system, bank);
        synth.controllerChange(channel, controller, value);
        synth.midiChannels[channel].lockController(controller, true);
        return synth;
    }
    // At the ticks, in the synthesizer and in the exported song
    function expectPresets(
        makeSynth: () => SpessaSynthProcessor,
        song: BasicMIDI,
        channel: number,
        presets: Record<number, string>
    ) {
        for (const [ticks, wanted] of Object.entries(presets)) {
            const synth = makeSynth();
            const played = playExport(synth, song, bank, Number(ticks));
            playTo(synth, song, Number(ticks));
            expect(presetOf(synth, channel)).toBe(wanted);
            expect(presetOf(played, channel)).toBe(wanted);
        }
    }

    describe("stays over the reset and the bank selects of", () => {
        for (const [system, controller, value, channel, presets] of [
            ["gs", bankSelect, 8, 0, ["8:0:0", "8:0:5"]],
            ["gs", bankSelectLSB, 3, 0, ["0:3:0", "0:3:5"]],
            // GM ignores the bank selects of the song only
            ["gm", bankSelect, 8, 0, ["8:0:0", "8:0:5"]],
            ["gm", bankSelectLSB, 3, 0, ["0:3:0", "0:3:5"]],
            ["xg", bankSelect, 8, 0, ["8:0:0", "8:0:5"]],
            ["xg", bankSelect, 127, 0, ["127:0:0"]],
            // Channel 10 of XG only takes drum banks
            ["xg", bankSelect, 126, 9, ["126:0:0"]],
            ["xg", bankSelect, 8, 9, ["127:0:0"]]
        ] as const)
            test(`${songFor(system)}: CC ${controller} = ${value} on channel ${channel + 1}`, () => {
                const [ofReset, ofProgram5] = presets;
                for (const [program, wanted] of [
                    [undefined, ofReset],
                    [5, ofProgram5]
                ] as const) {
                    if (!wanted) continue;
                    const song = makeSong(system, channel, (m) => {
                        m.controllerChange(5, 1, channel, controller, 0);
                        if (program !== undefined)
                            m.programChange(10, 1, channel, program);
                    });
                    expectPresets(
                        // The lock comes from a GS song, but channel 10 of XG takes the bank only in XG
                        () =>
                            lockedSynth(
                                controller,
                                value,
                                channel,
                                channel === 9 ? "xg" : "gs"
                            ),
                        song,
                        channel,
                        { 100: wanted }
                    );
                }
            });
    });

    // It selects a kit, or program 0, with a bank of its own
    describe("stays over a part mode to drums and back in", () => {
        const partModeOf = {
            gs: (mode: number) => gs(0x40, 0x11, 0x15, [mode]),
            xg: (mode: number) => xg(0x08, 0x00, 0x07, [mode])
        };
        for (const system of ["gs", "xg"] as const)
            for (const [controller, value, wanted] of [
                [bankSelectLSB, 3, "0:3:0"],
                [bankSelect, 8, "8:0:0"]
            ] as const)
                test(`${system.toUpperCase()}: CC ${controller} = ${value}, before the first note and after it`, () => {
                    for (const ticks of [10, 480]) {
                        const song = makeSong(system, 0, (m) => {
                            m.programChange(5, 1, 0, 0);
                            for (const mode of [1, 0])
                                m.systemExclusive(
                                    ticks,
                                    1,
                                    partModeOf[system](mode)
                                );
                        });
                        expectPresets(
                            () => lockedSynth(controller, value),
                            song,
                            0,
                            { 1000: wanted }
                        );
                    }
                });

        test("GS without a song, also for the next program", () => {
            const synth = lockedSynth(bankSelectLSB, 3);
            for (const mode of [1, 0])
                synth.systemExclusive(partModeOf.gs(mode));
            synth.programChange(0, 5);
            expect(presetOf(synth)).toBe("0:3:5");
        });
    });

    describe("stays with", () => {
        // A MULTI PART dump of part 1 up to the part mode: bank 0:0, program 5, channel 1
        const partDump = (mode: number) => {
            const data = [0, 8, 8, 0, 0, 2, 0, 0, 5, 0, 1, 1, mode];
            let sum = 0;
            for (const byte of data) sum += byte;
            const checksum = (128 - (sum % 128)) % 128;
            return [0x43, 0x00, 0x4c, ...data, checksum, 0xf7];
        };
        const drumPartMode = xg(0x08, 0x00, 0x07, [1]);

        for (const mode of [0, 1])
            test(`the program of an XG part dump with the part mode ${mode}`, () => {
                const song = makeSong("xg", 0, (m) => {
                    m.systemExclusive(5, 1, partDump(mode));
                });
                expectPresets(() => lockedSynth(bankSelect, 8), song, 0, {
                    100: "8:0:5"
                });
            });

        test("the program of an XG part dump after the first note", () => {
            const song = makeSong("xg", 0, (m) => {
                m.systemExclusive(480, 1, partDump(1));
            });
            expectPresets(() => lockedSynth(bankSelect, 8), song, 0, {
                100: "8:0:0",
                1000: "8:0:5"
            });
        });

        test("a part mode that the part has already, which selects program 0", () => {
            const song = makeSong("xg", 0, (m) => {
                m.systemExclusive(5, 1, drumPartMode);
                m.programChange(10, 1, 0, 5);
                m.systemExclusive(480, 1, drumPartMode);
            });
            expectPresets(() => lockedSynth(bankSelect, 8), song, 0, {
                100: "8:0:5",
                1000: "8:0:0"
            });
        });

        test("a bank MSB that waits for the next program change", () => {
            const song = makeSong("gs", 0, (m) => {
                m.controllerChange(5, 1, 0, bankSelect, 8);
                m.programChange(480, 1, 0, 5);
            });
            expectPresets(() => lockedSynth(bankSelectLSB, 3), song, 0, {
                100: "0:3:0",
                1000: "8:3:5"
            });
        });

        test("a tone map that waits for the next program change", () => {
            const song = makeSong("gs", 0, (m) => {
                m.systemExclusive(5, 1, gs(0x40, 0x41, 0x01, [1]));
                m.programChange(480, 1, 0, 5);
            });
            expectPresets(() => lockedSynth(bankSelect, 8), song, 0, {
                100: "8:0:0",
                1000: "8:1:5"
            });
        });
    });

    // A reset or a part mode selected the bank then
    describe("that no message ever set keeps the kit of", () => {
        for (const [name, system, channel, partMode] of [
            ["GM2 channel 10", "gm2", 9, undefined],
            ["XG channel 10", "xg", 9, undefined],
            ["an XG drum part", "xg", 3, xg(0x08, 0x03, 0x07, [1])]
        ] as const)
            test(name, () => {
                const song = makeSong(system, channel, (m) => {
                    if (partMode) m.systemExclusive(5, 1, partMode);
                    m.programChange(10, 1, channel, 16);
                });
                const synth = synthWith(xgBank);
                playTo(synth, song);
                const kit = presetOf(synth, channel);
                synth.midiChannels[channel].lockController(bankSelect, true);
                const played = playExport(synth, song, xgBank);
                // From the start again
                playTo(synth, song);
                expect(synth.midiChannels[channel].drumChannel).toBe(true);
                expect(kit).toBe(`${system === "xg" ? 127 : 120}:0:16`);
                expect(presetOf(synth, channel)).toBe(kit);
                expect(presetOf(played, channel)).toBe(kit);
            });
    });
});
