import { expect, test } from "vitest";
import {
    BasicSoundBank,
    Generator,
    type GeneratorType,
    SoundBankLoader
} from "../../src";

const RESERVED_1 = 42 as GeneratorType;

// Airfont 340 has a preset zone with this generator. Flattening the preset must skip it, since it has no default value
// Testcase: Airfont_340.sf2
test("a preset zone with a reserved generator can be written as DLS", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    bank.presets[0].zones[0].addGenerators([new Generator(RESERVED_1, 0)]);

    const back = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    expect(back.presets).toHaveLength(bank.presets.length);
});
