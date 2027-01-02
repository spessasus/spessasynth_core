import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    EmptySample
} from "../../src";

/**
 * Bank MSB, bank LSB, program and GM/GS drum flag.
 */
export type TestPatch = [number, number, number, boolean];

/**
 * Melodic 0:0:0, 8:0:0 (bank 8) and 0:0:16, GM/GS kits 0 and 16, an XG kit and a GM2 kit.
 */
export const COMMON_PATCHES: TestPatch[] = [
    [0, 0, 0, false],
    [8, 0, 0, false],
    [0, 0, 16, false],
    [0, 0, 0, true],
    [0, 0, 16, true],
    [127, 0, 0, false],
    [120, 0, 0, false]
];

/**
 * Makes a sound bank with a silent preset for each patch, named after it (`8:0:16` or `0:0:16 drums`).
 * @param patches The patches.
 * @param prefix Goes in front of every name.
 */
export function bankOfPatches(patches: TestPatch[], prefix = "") {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    // Without any audio it can't be written to a file
    sample.setAudioData(new Float32Array(64), 44_100);
    bank.addSamples([sample]);
    const instrument = new BasicInstrument();
    instrument.name = "inst";
    instrument.createZone(sample);
    bank.addInstruments([instrument]);
    for (const [bankMSB, bankLSB, program, isGMGSDrum] of patches) {
        const preset = new BasicPreset(bank);
        preset.name = `${prefix}${bankMSB}:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankMSB = bankMSB;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(instrument);
        bank.addPresets([preset]);
    }
    bank.flush();
    return bank;
}
