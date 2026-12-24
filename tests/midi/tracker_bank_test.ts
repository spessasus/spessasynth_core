// Assertion tests for the sound bank that the reader makes from a tracker module (IT).
import { expect, test } from "vitest";
import {
    BasicMIDI,
    type BasicSoundBank,
    GeneratorTypes,
    SoundBankLoader
} from "../../src";
import { buildITFile } from "../utils/it_file_builder";
import { readBackSF2 } from "../utils/read_back";

const midi = BasicMIDI.fromArrayBuffer(buildITFile().buffer, "test.it");
const file = midi.embeddedSoundBank!;
const bank = SoundBankLoader.fromArrayBuffer(file);

const attenuationIn = ({ instruments }: BasicSoundBank) =>
    instruments[0].globalZone.getGenerator(
        GeneratorTypes.initialAttenuation,
        null
    );

test("it is an SFe bank", () => {
    expect(bank.type).toBe("sfe");
});

// SF2 has 2.5 times the value
test("it has the attenuation of the module, also after it was SF2", () => {
    expect(attenuationIn(bank)).toBe(39);
    expect(attenuationIn(readBackSF2(bank))).toBe(39);
});

test("an RMI file made from the module has the same bank", () => {
    const rmi = midi.writeRMIDI(file, { correctBankOffset: false });
    expect(BasicMIDI.fromArrayBuffer(rmi).embeddedSoundBank).toEqual(file);
});
