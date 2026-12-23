import type { MIDIPatchFull } from "../../src";
import {
    BasicPreset,
    BasicSoundBank,
    MIDIPatchTools,
    SpessaSynthProcessor
} from "../../src";
import { check, finish } from "../utils/check";

// GS drum kits of one program, told apart by the bank LSB (the SC map)
const kit = (bankLSB: number, name: string, bankMSB = 0): MIDIPatchFull => ({
    program: 0,
    bankMSB,
    bankLSB,
    isGMGSDrum: true,
    isDrum: true,
    name
});
const patches = [
    kit(0, "SC-55"),
    kit(2, "SC-88"),
    kit(3, "SC-88Pro"),
    kit(0, "GM2", 120)
];

for (const lsb of [0, 2, 3]) {
    const p = MIDIPatchTools.selectPatch(
        patches,
        { program: 0, bankMSB: 0, bankLSB: lsb, isGMGSDrum: true },
        "gs"
    );
    check(p.bankLSB === lsb, `LSB ${lsb} selects its own kit`);
}
// Unknown LSB falls back to a kit of the same program
const fallback = MIDIPatchTools.selectPatch(
    patches,
    { program: 0, bankMSB: 0, bankLSB: 9, isGMGSDrum: true },
    "gs"
);
check(fallback.program === 0, "unknown LSB still finds a kit");
// A junk MSB still finds the kit of its LSB
const msb = MIDIPatchTools.selectPatch(
    patches,
    { program: 0, bankMSB: 5, bankLSB: 2, isGMGSDrum: true },
    "gs"
);
check(msb.bankLSB === 2, "junk MSB still finds the LSB kit");
// GM2 kits (MSB 120, LSB 0) stay apart from the default kit
const gm2 = MIDIPatchTools.selectPatch(
    patches,
    { program: 0, bankMSB: 120, bankLSB: 0, isGMGSDrum: true },
    "gs"
);
check(gm2.name === "GM2", "MSB 120 selects the GM2 kit");
const def = MIDIPatchTools.selectPatch(
    patches,
    { program: 0, bankMSB: 0, bankLSB: 0, isGMGSDrum: true },
    "gs"
);
check(def.name === "SC-55", "MSB 0 LSB 0 selects the default kit");

// The synthesizer's preset list must keep every kit,
// Not only the first per program!
const bank = new BasicSoundBank();
for (const [msb, lsb] of [
    [0, 0],
    [0, 2],
    [0, 3],
    [120, 0]
]) {
    const preset = new BasicPreset(bank);
    preset.name = `Kit ${lsb}`;
    preset.program = 0;
    preset.bankMSB = msb;
    preset.bankLSB = lsb;
    preset.isGMGSDrum = true;
    bank.addPresets([preset]);
}
const synth = new SpessaSynthProcessor(44_100);
synth.soundBankManager.addSoundBank(bank, "test");
const kits = synth.soundBankManager.presetList.filter(
    (p) => p.isGMGSDrum && p.program === 0
);
check(
    kits.map((k) => `${k.bankMSB}:${k.bankLSB}`).join(",") ===
        "0:0,0:2,0:3,120:0",
    "preset list keeps all LSB kits"
);

// MIDI string check, plus the older format without an LSB
const str = MIDIPatchTools.toMIDIString(patches[1]);
const parsed = MIDIPatchTools.fromMIDIString(str);
check(
    str === "DRUM:0:2:0" && parsed.bankLSB === 2 && parsed.isGMGSDrum,
    "MIDI string keeps the LSB"
);
const old = MIDIPatchTools.fromMIDIString("DRUM:5");
check(
    old.program === 5 && old.bankLSB === 0,
    "older DRUM:program string still parses"
);

finish("drum_lsb_test");
