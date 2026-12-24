import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
    AudioFiles,
    type BasicPreset,
    type BasicSoundBank,
    MIDIControllers,
    SoundBankLoader,
    SpessaSynthProcessor
} from "../../src";
import { SONG_BANK_MSB } from "./bank_test_maker";
import { makeTestBank } from "./test_bank";

const SAMPLE_RATE = 44_100;
const QUANTUM = 128;

const bank = await makeTestBank();
const kits = bank.presets.filter((p) => p.isDrum);
const melodic = bank.presets.filter(
    (p) => !p.isDrum && p.bankMSB === 0 && p.bankLSB === 0
);

/**
 * Selects a preset by its bank numbers and program, then plays the keys one after another.
 */
function play(preset: BasicPreset, keys: number[], secondsPerKey: number) {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(bank, "test");
    const channel = preset.isDrum ? 9 : 0;
    synth.controllerChange(channel, MIDIControllers.bankSelect, preset.bankMSB);
    synth.controllerChange(
        channel,
        MIDIControllers.bankSelectLSB,
        preset.bankLSB
    );
    synth.programChange(channel, preset.program);
    const length = Math.ceil((secondsPerKey * SAMPLE_RATE) / QUANTUM) * QUANTUM;
    const left = new Float32Array(keys.length * length);
    const right = new Float32Array(keys.length * length);
    for (const [i, key] of keys.entries()) {
        synth.noteOn(channel, key, 127);
        for (let start = 0; start < length; start += QUANTUM)
            synth.process(left, right, i * length + start, QUANTUM);
    }
    let peak = 0;
    for (const point of [...left, ...right])
        peak = Math.max(peak, Math.abs(point));
    return {
        left,
        peak,
        voices: synth.voiceCount,
        name: synth.midiChannels[channel].preset?.name
    };
}

// SF2 stores one bank number, which changes the order
const namesOf = ({ presets }: BasicSoundBank) =>
    Object.fromEntries(presets.map((p) => [p.name, p.program]));
// Vitest takes minutes to show the difference of whole samples
const checksumsOf = ({ samples }: BasicSoundBank) =>
    samples.map((s) => [
        s.name,
        createHash("sha256")
            .update(s.getRawData() ?? s.getAudioData())
            .digest("hex")
    ]);

test("has all 128 programs and two different kits", () => {
    expect(melodic.map((p) => p.program)).toEqual(
        Array.from({ length: 128 }, (_, i) => i)
    );
    expect(kits.map((p) => p.program)).toEqual([0, 16, 25, 64]);
    const [first, ...others] = kits.map((kit) => play(kit, [36], 0.1).left);
    expect(others[0]).not.toEqual(first);
    expect(others[1]).toEqual(others[0]);
});

// The synthesizer plays a user drum set at program 64, whatever the bank has there.
// The sounds that come with a song are tested there
test.each(
    bank.presets.filter((p) => p !== kits[3] && p.bankMSB !== SONG_BANK_MSB)
)("$name can be heard", (preset) => {
    const { peak, name } = play(preset, [preset.isDrum ? 36 : 60], 1);
    expect(name).toBe(preset.name);
    expect(peak).toBeGreaterThan(0.02);
    expect(peak).toBeLessThan(1);
});

test.each([35, 38, 40, 41, 43, 45, 47, 48, 50, 49, 51, 57, 59, 42, 44, 46])(
    "drum key %i can be heard",
    (key) => {
        expect(play(kits[0], [key], 0.5).peak).toBeGreaterThan(0.02);
    }
);

test("the closed hi-hat stops the open one", () => {
    // Cutting takes up to 0.2 seconds
    expect(play(kits[0], [46, 42], 0.25).voices).toBe(1);
    // The snare doesn't cut anything
    expect(play(kits[0], [46, 38], 0.25).voices).toBe(2);
});

test("one sample is compressed", () => {
    const formats = bank.samples.map((s) => {
        const rawData = s.getRawData();
        return rawData && AudioFiles.getFormat(rawData);
    });
    expect(formats.filter((f) => f === "vorbis")).toHaveLength(1);
});

test("two banks have the same samples", async () => {
    expect(checksumsOf(await makeTestBank())).toEqual(checksumsOf(bank));
});

test.each([
    ["SF2", () => bank.writeSF2()],
    ["SF3", () => bank.writeSF3()],
    ["SFe", () => bank.writeSFe()],
    ["DLS", () => bank.writeDLS()]
])("comes back from %s", (_, write) => {
    const copy = SoundBankLoader.fromArrayBuffer(write());
    expect(namesOf(copy)).toEqual(namesOf(bank));
});
