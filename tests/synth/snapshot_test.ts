// Assertion tests for the snapshots of a synthesizer: another one that gets it has the same state.
import { describe, expect, test } from "vitest";
import {
    MIDIControllers,
    MIDIUtils,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import { bankOfPatches, type TestPatch } from "../utils/bank_of_patches";
import { addNote, GM2_ON, GS_RESET, midiFile, XG_ON } from "../utils/midi_file";
import { synthWith } from "../utils/render_bank";

const { bankSelect, bankSelectLSB, dataEntryMSB } = MIDIControllers;

// Programs 0 and 8 of the melodic bank, a tone map, GM/GS kits, and the kits of GM2 and XG
const bank = bankOfPatches(
    [0, 8].flatMap((program) => [
        [0, 0, program, false],
        [0, 2, program, false],
        [0, 0, program, true],
        [0, 2, program, true],
        [120, 0, program, false],
        [127, 0, program, false]
    ])
);

type Step = (synth: SpessaSynthProcessor) => void;

const sysEx =
    (data: number[]): Step =>
    (synth) =>
        synth.systemExclusive(data);
const lockChannel10: Step = (synth) =>
    synth.midiChannels[9].setSystemParameter("presetLock", true);
const program =
    (
        channel: number,
        value: number,
        bankMSB?: number,
        bankLSB?: number
    ): Step =>
    (synth) => {
        if (bankMSB !== undefined)
            synth.controllerChange(channel, bankSelect, bankMSB);
        if (bankLSB !== undefined)
            synth.controllerChange(channel, bankSelectLSB, bankLSB);
        synth.programChange(channel, value);
    };
// Level and pan of drum key 40
const drumValues =
    (channel: number, level: number): Step =>
    (synth) => {
        for (const [parameter, value] of [
            [0x1a, level],
            [0x1c, 5]
        ]) {
            synth.controllerChange(
                channel,
                MIDIControllers.nonRegisteredParameterMSB,
                parameter
            );
            synth.controllerChange(
                channel,
                MIDIControllers.nonRegisteredParameterLSB,
                40
            );
            synth.controllerChange(channel, dataEntryMSB, value);
        }
    };
const userDrumLevel = (level: number) =>
    sysEx(MIDIUtils.gs(0x21, 0x02, 40, [level]));

const STATES: [string, Step[]][] = [
    ["drum values in GS", [sysEx(GS_RESET), program(9, 8), drumValues(9, 20)]],
    [
        "a drum channel with a tone map in GS",
        [sysEx(GS_RESET), program(9, 8, 0, 2)]
    ],
    [
        "a melodic channel 10 and drums on channel 1 in GS",
        [
            sysEx(GS_RESET),
            sysEx(MIDIUtils.gs(0x40, 0x10, 0x15, [0])),
            sysEx(MIDIUtils.gs(0x40, 0x11, 0x15, [2])),
            program(9, 8),
            drumValues(0, 20)
        ]
    ],
    [
        "a User Drum Set that was edited after its selection",
        [sysEx(GS_RESET), userDrumLevel(20), program(9, 64), userDrumLevel(100)]
    ],
    ["drums in GM2", [sysEx(GM2_ON), program(2, 8, 120), drumValues(2, 20)]],
    ["drums in XG", [sysEx(XG_ON), program(2, 8, 127), drumValues(2, 20)]],
    [
        "a kit of XG that is locked in GS",
        [sysEx(XG_ON), program(9, 8), lockChannel10, sysEx(GS_RESET)]
    ],
    [
        "a kit of GS that is locked in XG",
        [sysEx(GS_RESET), program(9, 8, 0, 2), lockChannel10, sysEx(XG_ON)]
    ]
];

const TARGETS: [string, Step[]][] = [
    ["a new synthesizer", []],
    [
        "one in GS with other drum values and the drum locks",
        [
            sysEx(GS_RESET),
            userDrumLevel(79),
            program(9, 64),
            drumValues(9, 77),
            (synth) => {
                synth.setSystemParameter("drumLock", true);
                synth.setSystemParameter("userDrumLock", true);
            }
        ]
    ],
    ["one in XG", [sysEx(XG_ON), program(9, 8), program(0, 8, 127)]],
    ["one in GM2", [sysEx(GM2_ON), program(9, 8), program(0, 8, 120)]]
];

function synthAfter(steps: Step[]) {
    const synth = synthWith(bank);
    for (const step of steps) step(synth);
    return synth;
}

describe.each(STATES)("a snapshot with %s", (_, steps) => {
    const snapshot = synthAfter(steps).getSnapshot();

    test.each(TARGETS)("brings it to %s", (_, before) => {
        const synth = synthAfter(before);
        // It goes through postMessage in the browser
        synth.applySnapshot(structuredClone(snapshot));
        expect(synth.getSnapshot()).toEqual(snapshot);
    });
});

/**
 * A song with a sound bank of these patches.
 */
function songOf(patches: TestPatch[]) {
    const midi = midiFile([0], (m) => {
        addNote(m, 0, 480, 1, 0);
    });
    midi.embeddedSoundBank = bankOfPatches(patches, "own ").writeSF2();
    return midi;
}

// Rendering a song to a file applies the snapshot, changes some settings and then loads the song
describe("a song with its own sound bank, loaded after a snapshot", () => {
    const song = songOf([
        [0, 0, 0, false],
        [0, 0, 5, false]
    ]);

    function loadSong(synth: SpessaSynthProcessor, midi = song) {
        new SpessaSynthSequencer(synth).loadNewSongList([midi]);
    }

    test("keeps the settings changed since", () => {
        const synth = synthWith(bank);
        synth.applySnapshot(synthWith(bank).getSnapshot());
        synth.setSystemParameter("autoAllocateVoices", true);
        synth.setSystemParameter("gain", 0.5);
        loadSong(synth);
        expect(synth.systemParameters).toMatchObject({
            autoAllocateVoices: true,
            gain: 0.5
        });
    });

    test("gives a locked channel its preset of that bank", () => {
        const playing = synthWith(bank);
        loadSong(playing);
        playing.programChange(0, 5);
        playing.midiChannels[0].setSystemParameter("presetLock", true);
        const synth = synthWith(bank);
        synth.applySnapshot(playing.getSnapshot());
        expect(synth.midiChannels[0].preset?.name).toBe("0:0:0");
        loadSong(synth);
        expect(synth.midiChannels[0].preset?.name).toBe("own 0:0:5");
    });

    test("plays the drum kit of that bank on a channel locked on a drum kit", () => {
        const kits = songOf([[0, 0, 0, true]]);
        const melodic = bankOfPatches([[0, 0, 0, false]]);
        const playing = synthWith(melodic);
        loadSong(playing, kits);
        playing.midiChannels[9].setSystemParameter("presetLock", true);
        const synth = synthWith(melodic);
        synth.applySnapshot(playing.getSnapshot());
        expect(synth.midiChannels[9].drumChannel).toBe(false);
        loadSong(synth, kits);
        expect(synth.midiChannels[9].preset?.name).toBe("own 0:0:0 drums");
        expect(synth.midiChannels[9].drumChannel).toBe(true);
    });

    test("keeps a locked XG kit when the synthesizer has no other bank", () => {
        const xgSong = songOf([
            [0, 0, 0, false],
            [127, 0, 0, false]
        ]);
        const synth = new SpessaSynthProcessor(44_100);
        loadSong(synth, xgSong);
        synth.systemExclusive(XG_ON);
        synth.controllerChange(5, bankSelect, 127);
        synth.programChange(5, 0);
        const channel = synth.midiChannels[5];
        channel.setSystemParameter("presetLock", true);
        expect(channel.preset?.name).toBe("own 127:0:0");
        loadSong(synth, xgSong);
        expect(channel.preset?.name).toBe("own 127:0:0");
        expect(channel.lockedSystem).toBe("xg");
        expect(channel.drumChannel).toBe(true);
    });

    test("gives a locked channel its preset back after a song without that bank", () => {
        const synth = synthWith(bank);
        loadSong(synth);
        synth.programChange(0, 5);
        synth.midiChannels[0].setSystemParameter("presetLock", true);
        synth.clearEmbeddedSoundBank();
        expect(synth.midiChannels[0].preset?.name).toBe("0:0:0");
        loadSong(synth);
        expect(synth.midiChannels[0].preset?.name).toBe("own 0:0:5");
    });
});
