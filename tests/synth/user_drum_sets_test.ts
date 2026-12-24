// Assertion tests for the two user drum sets of GS: where a drum channel finds them, and the messages that edit them.
import { describe, expect, test } from "vitest";
import {
    MIDIControllers,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../src";
import { bankOfPatches, type TestPatch } from "../utils/bank_of_patches";
import { GM2_ON, GS_RESET, XG_ON } from "../utils/midi_file";
import {
    makeBank,
    noiseSample,
    sineSample,
    synthWith
} from "../utils/render_bank";

const { analyzeSysEx, gs } = MIDIUtils;
const KEY = 36;
const PATCHES: TestPatch[] = [
    [0, 0, 0, true],
    [127, 0, 0, false]
];
const bank = bankOfPatches(PATCHES);

function kitAt(
    synth: SpessaSynthProcessor,
    program: number,
    bankMSB = 0,
    bankLSB = 0
) {
    synth.controllerChange(9, MIDIControllers.bankSelect, bankMSB);
    synth.controllerChange(9, MIDIControllers.bankSelectLSB, bankLSB);
    synth.programChange(9, program);
    return synth.midiChannels[9].preset?.name;
}
// Set 0 is program 64, the address has room for 8 sets
const setLevel = (set: number, level: number) =>
    gs(0x21, (set << 4) | 0x02, KEY, [level]);
const levelsOf = ({ soundBankManager }: SpessaSynthProcessor) =>
    soundBankManager.userDrumSets.map((set) => set.keyParams[KEY].level);
const channelLevel = (synth: SpessaSynthProcessor) =>
    synth.midiChannels[9].drumParams[KEY].level;

describe("the programs 64 and 65 of a drum channel are the user drum sets", () => {
    test("in GS, and the bank MSB doesn't matter", () => {
        const synth = synthWith(bank);
        synth.systemExclusive(GS_RESET);
        for (const bankMSB of [0, 1]) {
            expect(kitAt(synth, 64, bankMSB)).toBe("User Drum Set 1");
            expect(kitAt(synth, 65, bankMSB)).toBe("User Drum Set 2");
        }
    });

    // The SC-88 and SC-88Pro maps (2 and 3) have them, verified on 88emu.
    // Testcase: FADED88.mid
    test("on every map except the one of the SC-55 (bank LSB 1)", () => {
        const synth = synthWith(bank);
        const kits = [0, 1, 2, 3].map((map) => kitAt(synth, 64, 0, map));
        expect(kits).toEqual([
            "User Drum Set 1",
            "0:0:0 drums",
            "User Drum Set 1",
            "User Drum Set 1"
        ]);
    });

    test("but not when the bank has its own kit there", () => {
        const synth = synthWith(bankOfPatches([...PATCHES, [0, 0, 64, true]]));
        expect(kitAt(synth, 64)).toBe("0:0:64 drums");
        expect(kitAt(synth, 65)).toBe("User Drum Set 2");
    });

    test("but not in XG and GM2", () => {
        const synth = synthWith(bank);
        for (const system of [XG_ON, GM2_ON]) {
            synth.systemExclusive(system);
            synth.programChange(9, 64);
            expect(synth.midiChannels[9].preset?.name).toBe("127:0:0");
        }
    });
});

describe("a message for", () => {
    test("one of the two sets changes only this one", () => {
        const synth = synthWith(bank);
        const [first] = levelsOf(synth);
        synth.systemExclusive(setLevel(1, 80));
        expect(first).not.toBe(80);
        expect(levelsOf(synth)).toEqual([first, 80]);
        expect(analyzeSysEx(setLevel(1, 80))).toMatchObject([
            { type: "User Drum Setup", drumSet: 1, midiNote: KEY, value: 80 }
        ]);
    });

    test("one of the six sets that don't exist is ignored", () => {
        const synth = synthWith(bank);
        const before = levelsOf(synth);
        for (let set = 2; set < 8; set++) {
            const message = setLevel(set, 80);
            synth.systemExclusive(message);
            expect(analyzeSysEx(message)).toMatchObject([
                { type: "Other With Data" }
            ]);
        }
        expect(levelsOf(synth)).toEqual(before);
    });

    test("all levels at once can be too long", () => {
        const synth = synthWith(bank);
        const levels = new Array<number>(129).fill(80);
        synth.systemExclusive(gs(0x29, 0x01, 0, levels));
        const [{ keyParams }, second] = synth.soundBankManager.userDrumSets;
        expect(keyParams).toHaveLength(128);
        expect(new Set(keyParams.map(({ level }) => level))).toEqual(
            new Set([80])
        );
        expect(second.keyParams[KEY].level).not.toBe(80);
    });

    test("the name of a set shows it once, and not for each letter", () => {
        const synth = synthWith(bank);
        synth.setSystemParameter("eventsEnabled", true);
        const events = new Array<string>();
        synth.onEventCall = ({ type }) => {
            events.push(type);
        };
        const name = Array.from("User Drum Set 1 ", (c) => c.charCodeAt(0));
        synth.systemExclusive(gs(0x29, 0x0b, 0x00, name));
        expect(events).toEqual(["displayMessage"]);
    });
});

describe("the locks", () => {
    test("of the user drum sets keep messages out, a program change still uses the values", () => {
        const synth = synthWith(bank);
        synth.systemExclusive(setLevel(0, 30));
        synth.setSystemParameter("userDrumLock", true);
        synth.systemExclusive(setLevel(0, 50));
        expect(kitAt(synth, 64)).toBe("User Drum Set 1");
        expect(channelLevel(synth)).toBe(30);
    });

    test("of the drums keep the values of the channel, also from a user drum set", () => {
        const synth = synthWith(bank);
        synth.systemExclusive(setLevel(0, 30));
        synth.systemExclusive(gs(0x41, 0x02, KEY, [77]));
        synth.setSystemParameter("drumLock", true);
        expect(kitAt(synth, 64)).toBe("User Drum Set 1");
        expect(channelLevel(synth)).toBe(77);
    });
});

test("another sound for a key plays after the next program change", () => {
    const kit = makeBank(sineSample(), {}, (zone, b) => {
        const noise = noiseSample();
        b.addSamples([noise]);
        zone.keyRange = { min: 0, max: 39 };
        zone.parentInstrument.createZone(noise).keyRange = {
            min: 40,
            max: 127
        };
    });
    kit.presets[0].isGMGSDrum = true;
    const synth = synthWith(kit);
    const soundOf30 = () =>
        synth.getVoices(9, 30, 100).map(({ sample }) => sample.name);
    synth.programChange(9, 64);
    // Key 30 with the sound of key 50
    synth.systemExclusive(gs(0x21, 0x0c, 30, [50]));
    expect(soundOf30()).toEqual(["sine"]);
    synth.programChange(9, 64);
    expect(soundOf30()).toEqual(["noise"]);
});
