// Assertion tests for BasicMIDI.getUsedProgramsAndKeys and the preloading that uses it.
// Usage: npx tsx tests/midi/used_programs_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    type MIDIPatchFull,
    MIDIUtils,
    type PresetsWithKeyCombinations,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

// A bank built in code: melodic 0:0:0, 8:0:0 (bank 8) and 0:0:16, GM/GS kits 0 and 16, an XG kit and a GM2 kit
function makeTestBank() {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    const patches: [number, number, number, boolean][] = [
        [0, 0, 0, false],
        [8, 0, 0, false],
        [0, 0, 16, false],
        [0, 0, 0, true],
        [0, 0, 16, true],
        [127, 0, 0, false],
        [120, 0, 0, false]
    ];
    for (const [bankMSB, bankLSB, program, isGMGSDrum] of patches) {
        const preset = new BasicPreset(bank);
        preset.name = `${bankMSB}:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankMSB = bankMSB;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(inst);
        bank.addPresets([preset]);
    }
    bank.flush();
    return bank;
}
const bank = makeTestBank();

const parse = (m: MIDIBuilder) => {
    m.flush();
    return BasicMIDI.fromArrayBuffer(m.writeMIDI());
};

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

const describe = (used: Map<string, string>) =>
    [...used].map(([name, keys]) => `${name} [${keys}]`).join(", ");

// Layer: part 16 takes program 16 on port B, then listens to port A with RX PORT.
// A note on channel 0 plays on part 0 (program 0) and part 16 (program 16)
{
    const m = new MIDIBuilder({ name: "layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B setup", 1);
    m.programChange(5, 2, 0, 16);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.noteOn(500, 1, 0, 64, 90);
    m.noteOff(600, 1, 0, 64);
    const used = usedOf(parse(m).getUsedProgramsAndKeys(bank));
    check(
        "layer: both parts' presets with the same keys",
        used.get("0:0:0") === "60,64" && used.get("0:0:16") === "60,64",
        describe(used)
    );
}

// Rx OFF: part 0 receives nothing, so its program is never heard
{
    const m = new MIDIBuilder({ name: "rx off", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x11, 0x02, [0x10]));
    m.programChange(5, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.noteOn(20, 1, 1, 62, 100);
    m.noteOff(480, 1, 1, 62);
    const used = usedOf(parse(m).getUsedProgramsAndKeys(bank));
    check(
        "rx off: the part's preset is absent",
        describe(used) === "0:0:0 [62]",
        describe(used)
    );
}

// Silent port layer: XG parts 16-29 on port B (no notes) listen to port A channels and take program 16.
// The file needs 32 channels, the parts get the notes and their programs count
{
    const m = new MIDIBuilder({ name: "silent port layer", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    m.addTrack("A", 0);
    m.addTrack("B setup", 1);
    const channels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13];
    for (const c of channels) {
        // The program goes to part 16 + c first, then the part listens to channel c of port A
        m.programChange(5, 2, c, 16);
        m.addEvent(
            10,
            2,
            MIDIMessageTypes.systemExclusive,
            MIDIUtils.xg(0x08, 16 + c, 0x04, [c])
        );
        m.noteOn(20, 1, c, 60 + c, 100);
        m.noteOff(480, 1, c, 60 + c);
    }
    const parsed = parse(m);
    const used = usedOf(parsed.getUsedProgramsAndKeys(bank));
    const keys = channels.map((c) => 60 + c).join(",");
    check(
        "silent port layer: 32 channels, the parts of port B get the notes",
        parsed.midiChannelCount === 32 &&
            parsed.usedParts.size === channels.length * 2 &&
            channels.every(
                (c) => parsed.usedParts.has(c) && parsed.usedParts.has(16 + c)
            ),
        `${parsed.midiChannelCount} ${[...parsed.usedParts].join(",")}`
    );
    check(
        "silent port layer: both programs with the same keys",
        used.get("0:0:0") === keys && used.get("0:0:16") === keys,
        describe(used)
    );
}

// A reset sets the program back to 0
{
    const m = new MIDIBuilder({ name: "reset program", format: 1 });
    m.addTrack("A", 0);
    m.programChange(5, 1, 0, 16);
    m.systemExclusive(10, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const used = usedOf(parse(m).getUsedProgramsAndKeys(bank));
    check(
        "reset program: program 0 is used, 16 is not",
        describe(used) === "0:0:0 [60]",
        describe(used)
    );
}

// A bank select without a program change keeps the preset
{
    const m = new MIDIBuilder({ name: "bank after program", format: 1 });
    m.addTrack("A", 0);
    m.programChange(5, 1, 0, 0);
    m.controllerChange(10, 1, 0, MIDIControllers.bankSelect, 8);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const used = usedOf(parse(m).getUsedProgramsAndKeys(bank));
    check(
        "bank after program: the preset of the last program change",
        describe(used) === "0:0:0 [60]",
        describe(used)
    );
}

// XG: bank 127 makes part 3 a drum part, which ignores the key shift
{
    const m = new MIDIBuilder({ name: "xg drum", format: 1 });
    m.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
    m.addTrack("A", 0);
    m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
    m.programChange(5, 1, 3, 0);
    // Coarse tune +2
    m.registeredParameter(6, 1, 3, 2, 66 << 7);
    m.noteOn(20, 1, 3, 36, 100);
    m.noteOff(480, 1, 3, 36);
    const used = usedOf(parse(m).getUsedProgramsAndKeys(bank));
    check(
        "xg drum: the XG kit at the unshifted key",
        used.get("127:0:0") === "36" && used.size === 1,
        describe(used)
    );
}

// GS user drum set 1 on part 10: key 36 is bound to key 38 of kit 16 (set in memory, committed by the program change),
// Key 40 keeps the default binding (the same key of the standard kit)
const userDrumFile = () => {
    const m = new MIDIBuilder({ name: "user drum", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0b, 36, [16]));
    m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0a, 36, [0]));
    m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0c, 36, [38]));
    m.programChange(5, 1, 9, 64);
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(480, 1, 9, 36);
    m.noteOn(20, 1, 9, 40, 100);
    m.noteOff(480, 1, 9, 40);
    return parse(m);
};
{
    const used = usedOf(userDrumFile().getUsedProgramsAndKeys(bank));
    check(
        "user drum: the source presets at the source keys",
        used.get("0:0:16 drums") === "38" &&
            used.get("0:0:0 drums") === "40" &&
            used.size === 2,
        describe(used)
    );
}

// The synth's preloading looks the presets up through the sound bank manager and counts the same ones
{
    const m = new MIDIBuilder({ name: "manager", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0b, 36, [16]));
    m.systemExclusive(0, 1, MIDIUtils.gs(0x21, 0x0a, 36, [0]));
    m.programChange(5, 1, 9, 64);
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(480, 1, 9, 36);
    m.programChange(5, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    const midi = parse(m);
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    const preloaded = new Map<string, Set<number>>();
    const original = synth.getVoicesForPreset.bind(synth);
    synth.getVoicesForPreset = (preset, midiNote, velocity) => {
        const name = (preset as unknown as { name: string }).name;
        let keys = preloaded.get(name);
        if (!keys) {
            keys = new Set();
            preloaded.set(name, keys);
        }
        keys.add(midiNote);
        return original(preset, midiNote, velocity);
    };
    midi.preloadSynth(synth);
    const fromManager = new Map<string, string>();
    for (const [name, keys] of preloaded) {
        const sorted = [...keys];
        sorted.sort((a, b) => a - b);
        fromManager.set(name, sorted.join(","));
    }
    const fromBank = usedOf(midi.getUsedProgramsAndKeys(bank));
    check(
        "manager: preloading counts the same presets as the bank",
        describe(fromManager) === describe(fromBank) &&
            fromBank.get("0:0:16 drums") === "36" &&
            fromBank.get("0:0:16") === "60",
        `${describe(fromManager)} / ${describe(fromBank)}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
