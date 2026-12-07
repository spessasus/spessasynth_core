import {
    BasicSoundBank,
    Generator,
    type GeneratorType,
    SoundBankLoader
} from "../../src";
import { check, finish } from "../synth/sfe/sfe_test_utils";

// Writes a DLS from a bank whose preset zone holds a reserved generator (42, "Reserved1").
// Airfont 340 has one, and flattening the preset must skip it, since it has no default value
// Testcase: Airfont_340.sf2

const RESERVED_1 = 42 as GeneratorType;

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);
bank.presets[0].zones[0].addGenerators(new Generator(RESERVED_1, 0));

let dls: ArrayBuffer | undefined;
try {
    dls = bank.writeDLS();
} catch (error) {
    console.error(error);
}
check(dls !== undefined, "writeDLS does not throw");

if (dls) {
    const back = SoundBankLoader.fromArrayBuffer(dls);
    check(
        back.presets.length === bank.presets.length,
        "the DLS reads back with every preset"
    );
}

finish("reserved_generator_dls_test");
