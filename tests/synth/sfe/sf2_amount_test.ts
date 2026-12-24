// Assertion tests for the amount of effect send modulators in SF2 files.
// A send modulator of the default form is written as a fifth, rounded, and the reader multiplies by 5.
// So the first file isn't exact, but every later one stays the same.
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../../src";
import { makeBank, sineSample } from "../../utils/render_bank";
import { readBackSF2 } from "./read_back";

const linear = (cc: 1 | 91 | 93) =>
    new ModulatorSource(cc, ModulatorCurveTypes.linear, true);
const reverbSend = (amount: number) =>
    new Modulator(
        linear(MIDIControllers.reverbDepth),
        new ModulatorSource(),
        GeneratorTypes.reverbEffectsSend,
        amount
    );
const chorusSend = (amount: number) =>
    new Modulator(
        linear(MIDIControllers.chorusDepth),
        new ModulatorSource(),
        GeneratorTypes.chorusEffectsSend,
        amount
    );

const bankWith = (...modulators: Modulator[]) =>
    makeBank(sineSample(), {}, (zone) => {
        zone.addModulators(...modulators);
    });
const amountsIn = (bank: BasicSoundBank) =>
    bank.instruments[0].zones[0].modulators.map((m) => m.transformAmount);

describe("a send amount", () => {
    for (const [amount, expected] of [
        [1000, 1000],
        [800, 800],
        [150, 150],
        [503, 505],
        [0, 0],
        [-500, -500],
        // SF2 can't have more than a full send
        [1200, 1000],
        [6000, 1000]
    ])
        test(`of ${amount} reads back as ${expected}, also the second time`, () => {
            const first = readBackSF2(
                bankWith(reverbSend(amount), chorusSend(amount))
            );
            expect(amountsIn(first)).toEqual([expected, expected]);
            expect(amountsIn(readBackSF2(first))).toEqual([expected, expected]);
        });

    test("follows the same rule in the default modulators (DMOD)", () => {
        const bank = bankWith();
        bank.defaultModulators = [reverbSend(503)];
        expect(readBackSF2(bank).defaultModulators[0].transformAmount).toBe(
            505
        );
    });

    test("of 1000 is 200 in the file", () => {
        const file = new Uint8Array(bankWith(reverbSend(1000)).writeSF2());
        // Its record: CC 91, the reverb send and the amount, two bytes each
        const record = [0xdb, 0, GeneratorTypes.reverbEffectsSend, 0, 200, 0];
        const isInFile = file.some((_, i) =>
            record.every((byte, j) => file[i + j] === byte)
        );
        expect(isInFile).toBe(true);
    });
});

test("only the sends change, and only in the first file", () => {
    const vibrato = new Modulator(
        linear(MIDIControllers.modulationWheel),
        new ModulatorSource(ModulatorControllerSources.modulationDepthRange),
        GeneratorTypes.vibLfoToPitch,
        1504
    );
    const attack = new Modulator(
        new ModulatorSource(ModulatorControllerSources.noteOnVelocity),
        new ModulatorSource(),
        GeneratorTypes.attackVolEnv,
        -479
    );
    const modulatorsIn = (bank: BasicSoundBank) =>
        bank.instruments[0].zones[0].modulators.map(String);
    const first = readBackSF2(
        bankWith(reverbSend(101), chorusSend(-53), vibrato, attack)
    );
    expect(modulatorsIn(first)).toEqual(
        [reverbSend(100), chorusSend(-55), vibrato, attack].map(String)
    );
    expect(modulatorsIn(readBackSF2(first))).toEqual(modulatorsIn(first));
});
