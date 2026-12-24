// Assertion tests for adding and changing sound banks while the synthesizer runs: the channels follow with their presets.
import { describe, expect, test } from "vitest";
import {
    BasicPreset,
    type BasicSoundBank,
    MIDIControllers,
    type SpessaSynthProcessor
} from "../../src";
import { bankOfPatches } from "../utils/bank_of_patches";
import { XG_ON } from "../utils/midi_file";
import {
    controllerValue,
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";
import { renderFor } from "../utils/run_sequencer";
import { warningsOf } from "../utils/warnings_of";

function addPreset(bank: BasicSoundBank, program: number) {
    const preset = new BasicPreset(bank);
    preset.name = "new";
    preset.program = program;
    preset.createZone(bank.instruments[0]);
    bank.addPresets([preset]);
    bank.flush();
}
function replacePreset(bank: BasicSoundBank) {
    bank.deletePreset(bank.presets[0]);
    addPreset(bank, 0);
}
const presetOf = (synth: SpessaSynthProcessor, channel: number) =>
    synth.midiChannels[channel].preset?.name;

test("without a sound bank the channels have no preset, and nothing warns about it", () => {
    const presets = new Array<unknown>();
    const warnings = warningsOf(() => {
        const synth = synthWith();
        synth.programChange(0, 5);
        presets.push(...synth.midiChannels.map(({ preset }) => preset));
    });
    expect(presets).toHaveLength(16);
    expect(new Set(presets)).toEqual(new Set([undefined]));
    expect(warnings).toEqual([]);
});

test("the first sound bank gives all channels their preset", () => {
    const synth = synthWith();
    const bank = makeBank(sineSample());
    const warnings = warningsOf(() => {
        synth.soundBankManager.addSoundBank(bank, "main");
    });
    const presets = synth.midiChannels.map(({ preset }) => preset?.name);
    expect(new Set(presets)).toEqual(new Set(["test"]));
    expect(warnings).toEqual([]);
});

describe("refreshPresets after a change in the bank", () => {
    test("lets the channels select a new preset", () => {
        const bank = makeBank(sineSample());
        const synth = synthWith(bank);
        addPreset(bank, 5);
        synth.programChange(1, 5);
        expect(presetOf(synth, 1)).toBe("test");
        synth.refreshPresets();
        synth.programChange(1, 5);
        expect(presetOf(synth, 1)).toBe("new");
    });

    test("gives the channels the preset that is there now, also a locked one", () => {
        const bank = makeBank(sineSample());
        const synth = synthWith(bank);
        synth.midiChannels[2].setSystemParameter("presetLock", true);
        replacePreset(bank);
        synth.refreshPresets();
        expect(presetOf(synth, 0)).toBe("new");
        expect(presetOf(synth, 2)).toBe("new");
        expect(synth.midiChannels[2].systemParameters.presetLock).toBe(true);
    });

    test("keeps the notes and the controllers", () => {
        const bank = makeBank(sineSample());
        const synth = synthWith(bank);
        synth.controllerChange(0, MIDIControllers.mainVolume, 50);
        synth.noteOn(0, 60, 100);
        renderFor(synth, 0.03);
        const [voice] = voicesOf(synth, 60);
        replacePreset(bank);
        synth.refreshPresets();
        renderFor(synth, 0.03);
        expect(voicesOf(synth, 60)).toHaveLength(1);
        expect(voicesOf(synth, 60)[0]).toBe(voice);
        expect(voice.isInRelease).toBe(false);
        expect(controllerValue(synth, 0, MIDIControllers.mainVolume)).toBe(50);
    });

    test("keeps the kit that XG channel 10 plays when the bank MSB 126 has none", () => {
        const synth = synthWith(
            bankOfPatches([
                [0, 0, 1, false],
                [127, 0, 0, false],
                [127, 0, 16, false]
            ])
        );
        synth.systemExclusive(XG_ON);
        synth.controllerChange(9, MIDIControllers.bankSelect, 126);
        synth.programChange(9, 16);
        expect(presetOf(synth, 9)).toBe("127:0:16");
        synth.refreshPresets();
        expect(presetOf(synth, 9)).toBe("127:0:16");
    });

    test("only tells the host about the new list", () => {
        const bank = makeBank(sineSample());
        const synth = synthWith(bank);
        synth.setSystemParameter("eventsEnabled", true);
        const events = new Array<string>();
        synth.onEventCall = ({ type }) => {
            events.push(type);
        };
        replacePreset(bank);
        synth.refreshPresets();
        expect(events).toEqual(["presetListChange"]);
    });
});

// An SFX kit that moved to 127 would hide the drum kit there
test.each([
    [1, ["1:0", "120:0", "126:0", "126:1", "126:126", "127:0"]],
    [3, ["3:0", "120:0", "126:0", "126:1", "127:0"]]
])(
    "a bank offset of %i moves everything but the XG drum kits",
    (offset, expected) => {
        const synth = synthWith();
        const kits = bankOfPatches([
            [0, 0, 0, false],
            [120, 0, 0, false],
            // Melodic, on 128 it can't be selected anymore
            [125, 0, 126, false],
            [126, 0, 0, false],
            [126, 0, 1, false],
            [127, 0, 0, false]
        ]);
        synth.soundBankManager.addSoundBank(kits, "main", offset);
        const places = synth.soundBankManager.presetList
            .filter((p) => !p.isGMGSDrum)
            .map((p) => `${p.bankMSB}:${p.program}`);
        expect(new Set(places)).toEqual(new Set(expected));
    }
);

describe("another sound bank", () => {
    test("tells the host the preset of every channel, also of a locked one", () => {
        const synth = synthWith(makeBank(sineSample()));
        synth.setSystemParameter("eventsEnabled", true);
        synth.midiChannels[2].setSystemParameter("presetLock", true);
        const channels = new Set<number>();
        synth.onEventCall = ({ type, data }) => {
            if (type === "programChange") channels.add(data.channel);
        };
        synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
        expect(channels).toEqual(new Set(Array.from({ length: 16 }).keys()));
        expect(synth.midiChannels[2].systemParameters.presetLock).toBe(true);
    });

    // An embedded one makes the preset list twice and resets the synthesizer to GS in between,
    // Where the bank MSB 127 isn't drums
    test("keeps a locked drum kit in the system it was locked in", () => {
        const synth = synthWith(
            bankOfPatches([
                [0, 0, 0, true],
                [0, 0, 25, false]
            ])
        );
        synth.systemExclusive(XG_ON);
        // XG has no kit of its own here, so it plays the GS one
        synth.controllerChange(0, MIDIControllers.bankSelect, 127);
        synth.programChange(0, 25);
        expect(presetOf(synth, 0)).toBe("0:0:0 drums");
        const [channel] = synth.midiChannels;
        channel.setSystemParameter("presetLock", true);
        const embedded = bankOfPatches([[0, 0, 0, false]], "embedded ");
        synth.setEmbeddedSoundBank(embedded.writeSF2(), 1);
        expect(presetOf(synth, 1)).toBe("embedded 0:0:0");
        expect(presetOf(synth, 0)).toBe("0:0:0 drums");
        expect(channel).toMatchObject({
            drumChannel: true,
            lockedSystem: "xg"
        });
    });
});
