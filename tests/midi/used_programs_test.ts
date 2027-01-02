// Assertion tests for BasicMIDI.getUsedProgramsAndKeys and the preloading that uses it.
import { expect, test, vi } from "vitest";
import {
    BasicPreset,
    type MIDIBuilder,
    MIDIControllers,
    type MIDIPatchFull,
    MIDIUtils,
    type PresetsWithKeyCombinations,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { bankOfPatches, COMMON_PATCHES } from "../utils/bank_of_patches";
import { addNote, GS_RESET, midiFile, XG_ON } from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const bank = bankOfPatches(COMMON_PATCHES);

// The used presets by name, each with its sorted keys
function usedOf<T extends MIDIPatchFull & { name: string }>(
    used: PresetsWithKeyCombinations<T>
) {
    const out = new Map<string, string>();
    for (const [preset, keys] of used) {
        const sorted = [...keys.keys()];
        sorted.sort((a, b) => a - b);
        out.set(preset.name, sorted.join(","));
    }
    return out;
}

// Part 16 takes program 16 on port B, then listens to port A with RX PORT.
// A note on channel 0 plays on part 0 (program 0) and part 16 (program 16)
test("two parts on one channel use both presets with the same keys", () => {
    const midi = midiFile([0, 1], (m) => {
        m.programChange(5, 2, 0, 16);
        m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
        addNote(m, 20, 480, 1, 0);
        addNote(m, 500, 600, 1, 0, 64);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([
            ["0:0:0", "60,64"],
            ["0:0:16", "60,64"]
        ])
    );
});

test("the program of a part that receives nothing (Rx OFF) is not used", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
        m.programChange(5, 1, 0, 16);
        addNote(m, 20, 480, 1, 0);
        addNote(m, 20, 480, 1, 1, 62);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([["0:0:0", "62"]])
    );
});

// XG parts 16-29 on port B have no notes of their own, they listen to port A channels and take program 16
test("the programs of parts on a port without notes count, and the file needs 32 channels", () => {
    const channels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13];
    const midi = midiFile([0, 1], (m) => {
        m.systemExclusive(0, 0, XG_ON);
        for (const c of channels) {
            // The program goes to part 16 + c first, then the part listens to channel c of port A
            m.programChange(5, 2, c, 16);
            m.systemExclusive(10, 2, MIDIUtils.xg(0x08, 16 + c, 0x04, [c]));
            addNote(m, 20, 480, 1, c, 60 + c);
        }
    });
    expect(midi.midiChannelCount).toBe(32);
    expect(midi.usedParts).toEqual(
        new Set([...channels, ...channels.map((c) => 16 + c)])
    );
    const keys = channels.map((c) => 60 + c).join(",");
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([
            ["0:0:0", keys],
            ["0:0:16", keys]
        ])
    );
});

test("a reset sets the program back to 0, so the one before it is not used", () => {
    const midi = midiFile([0], (m) => {
        m.programChange(5, 1, 0, 16);
        m.systemExclusive(10, 1, GS_RESET);
        addNote(m, 20, 480, 1, 0);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([["0:0:0", "60"]])
    );
});

test("a bank select without a program change keeps the preset", () => {
    const midi = midiFile([0], (m) => {
        m.programChange(5, 1, 0, 0);
        m.controllerChange(10, 1, 0, MIDIControllers.bankSelect, 8);
        addNote(m, 20, 480, 1, 0);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([["0:0:0", "60"]])
    );
});

test("XG: bank 127 makes part 3 a drum part, which ignores the key shift", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 0, XG_ON);
        m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
        m.programChange(5, 1, 3, 0);
        // Coarse tune +2
        m.registeredParameter(6, 1, 3, 2, 66 << 7);
        addNote(m, 20, 480, 1, 3, 36);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([["127:0:0", "36"]])
    );
});

// Releasing the note of a mono part plays the highest key still held again, with the velocity of the released note.
// A velocity of 0 is a note off too
for (const [name, release] of [
    ["note off", (m: MIDIBuilder) => m.noteOff(960, 1, 0, 52)],
    ["velocity of 0", (m: MIDIBuilder) => m.noteOn(960, 1, 0, 52, 0)]
] as const) {
    test(`mono mode: a held key that plays again after a ${name} counts with its new velocity`, () => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(5, 1, 0, MIDIControllers.monoModeOn, 1);
            m.noteOn(20, 1, 0, 40, 60);
            m.noteOn(480, 1, 0, 52, 110);
            release(m);
            m.noteOff(1440, 1, 0, 40);
        });
        expect([...midi.getUsedProgramsAndKeys(bank).values()]).toEqual([
            new Map([
                [40, new Set([60, 110])],
                [52, new Set([110])]
            ])
        ]);
    });
}

test("a note counts with the velocity the part plays it with", () => {
    const midi = midiFile([0], (m) => {
        // VELOCITY SENSE DEPTH 32 halves the velocity of 100, OFFSET 84 adds 40
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x1a, [32]));
        m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x1b, [84]));
        m.noteOn(20, 1, 0, 60, 100);
        m.noteOff(480, 1, 0, 60);
    });
    expect([...midi.getUsedProgramsAndKeys(bank).values()]).toEqual([
        new Map([[60, new Set([90])]])
    ]);
});

// GS user drum set 1 on part 10: key 36 is bound to key 38 of kit 16 (set in memory, committed by the program change).
// Key 40 keeps the default binding (the same key of the standard kit)
test("a User Drum Set uses its source presets at the source keys", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0b, 36, [16]));
        m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0a, 36, [0]));
        m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0c, 36, [38]));
        m.programChange(5, 1, 9, 64);
        addNote(m, 20, 480, 1, 9, 36);
        addNote(m, 20, 480, 1, 9, 40);
    });
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([
            ["0:0:16 drums", "38"],
            ["0:0:0 drums", "40"]
        ])
    );
});

// It looks the presets up through the sound bank manager
test("the synth preloads the same presets and keys", () => {
    const midi = midiFile([0], (m) => {
        m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0b, 36, [16]));
        m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0a, 36, [0]));
        m.programChange(5, 1, 9, 64);
        addNote(m, 20, 480, 1, 9, 36);
        m.programChange(5, 1, 0, 16);
        addNote(m, 20, 480, 1, 0);
    });
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    // What the synth asks voices for
    const asked = new Set<string>();
    const original = synth.getVoicesForPreset.bind(synth);
    vi.spyOn(synth, "getVoicesForPreset").mockImplementation(
        (preset, midiNote, velocity) => {
            asked.add(`${(preset as BasicPreset).name}, key ${midiNote}`);
            return original(preset, midiNote, velocity);
        }
    );
    synth.preload(midi.getUsedProgramsAndKeys(synth.soundBankManager, 0));
    expect(asked).toEqual(new Set(["0:0:16 drums, key 36", "0:0:16, key 60"]));
    expect(usedOf(midi.getUsedProgramsAndKeys(bank))).toEqual(
        new Map([
            ["0:0:16 drums", "36"],
            ["0:0:16", "60"]
        ])
    );
});
