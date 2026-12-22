// Assertion tests for the preset a channel keeps: in a snapshot, in a file exported from a snapshot
// (BasicMIDI.applySnapshot) and after SpessaSynthProcessor.refreshPresets.
// Usage: npx tsx tests/synth/channel_preset_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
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

// A bank with presets given as bank MSB, bank LSB, program and GM/GS drum flag. They are named after these
type Patch = [number, number, number, boolean];
function makeBank(patches: Patch[]) {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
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

const MELODIC: Patch[] = [
    [0, 0, 0, false],
    [0, 0, 1, false],
    [0, 0, 5, false],
    [8, 0, 5, false],
    [0, 0, 16, false],
    [0, 1, 16, false]
];
const GS_KITS: Patch[] = [
    [0, 0, 0, true],
    [0, 0, 16, true]
];
const XG_KITS: Patch[] = [
    [127, 0, 0, false],
    [127, 0, 16, false],
    [120, 0, 0, false],
    [120, 0, 16, false]
];
const gsBank = makeBank([...MELODIC, ...GS_KITS]);
const xgBank = makeBank([...MELODIC, ...XG_KITS]);

function newSynth(bank: BasicSoundBank) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    return synth;
}

const presetOf = (synth: SpessaSynthProcessor, channel: number) =>
    synth.midiChannels[channel].preset?.name ?? "none";

/**
 * Plays a file up to a tick.
 */
function playTo(
    midi: BasicMIDI,
    ticks: number,
    bank: BasicSoundBank,
    synth = newSynth(bank)
) {
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const seconds = midi.midiTicksToSeconds(ticks);
    for (let i = 0; i < Math.ceil((seconds * 44_100) / 128); i++) {
        seq.processTick();
        synth.process(left, right, 0, 128);
    }
    return { synth, seq };
}

/**
 * A file with a reset (or none) and what the function adds, on track 1.
 */
function makeFile(
    system: "gs" | "gm" | "gm2" | "xg" | undefined,
    add: (midi: MIDIBuilder) => void
) {
    const midi = new MIDIBuilder({ name: "preset test", format: 1 });
    midi.addTrack("A");
    if (system) midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    add(midi);
    midi.flush();
    return BasicMIDI.fromArrayBuffer(midi.writeMIDI());
}

/**
 * Takes a snapshot of the synth and checks what channel 0 plays with it: in the exported file at a tick, and on a
 * second synthesizer.
 */
function checkSnapshot(
    name: string,
    synth: SpessaSynthProcessor,
    file: () => BasicMIDI,
    wanted: string,
    ticks: number
) {
    check(
        `${name}: the channel plays ${wanted}`,
        presetOf(synth, 0) === wanted,
        presetOf(synth, 0)
    );
    const exported = file();
    exported.applySnapshot(synth.getSnapshot());
    const played = presetOf(playTo(exported, ticks, gsBank).synth, 0);
    check(`${name}: the exported file plays it`, played === wanted, played);
    const other = newSynth(gsBank);
    other.applySnapshot(synth.getSnapshot());
    check(
        `${name}: a synth with the snapshot plays it`,
        presetOf(other, 0) === wanted,
        presetOf(other, 0)
    );
    return other;
}

const toneMapFile = () =>
    makeFile("gs", (midi) => {
        midi.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
        midi.programChange(10, 1, 0, 16);
        midi.noteOn(20, 1, 0, 60, 100);
        midi.noteOff(1900, 1, 0, 60);
    });

// 1. A locked preset keeps the TONE MAP-0 NUMBER it was selected with over a seek (which resets the channels)
{
    const { synth, seq } = playTo(toneMapFile(), 100, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    checkSnapshot("tone map lock", synth, toneMapFile, "0:1:16", 100);
    seq.currentTime = 0.5;
    checkSnapshot("tone map lock and seek", synth, toneMapFile, "0:1:16", 100);
    // The map of the old song doesn't come back when the preset is unlocked and the next song plays
    synth.midiChannels[0].setSystemParameter("presetLock", false);
    const next = makeFile("gs", (midi) => {
        midi.programChange(10, 1, 0, 16);
        midi.noteOn(20, 1, 0, 60, 100);
        midi.noteOff(1900, 1, 0, 60);
    });
    synth.reset();
    playTo(next, 100, gsBank, synth);
    check(
        "tone map lock: the next song has no map after the unlock",
        presetOf(synth, 0) === "0:0:16",
        presetOf(synth, 0)
    );
}

// 2. A CC 32 lock that comes after the preset lock changes nothing on the locked preset
{
    const { synth } = playTo(toneMapFile(), 100, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    synth.midiChannels[0].lockController(MIDIControllers.bankSelectLSB, true);
    checkSnapshot(
        "tone map lock with CC 32 locked",
        synth,
        toneMapFile,
        "0:1:16",
        100
    );
}

// 3. A bank select that waits for its program change isn't part of the preset the channel plays
{
    const file = () =>
        makeFile("gs", (midi) => {
            midi.programChange(10, 1, 0, 5);
            midi.noteOn(20, 1, 0, 60, 100);
            midi.controllerChange(100, 1, 0, MIDIControllers.bankSelect, 8);
            midi.noteOff(1900, 1, 0, 60);
        });
    const { synth } = playTo(file(), 200, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    checkSnapshot("waiting bank select, locked", synth, file, "0:0:5", 200);
    // Not locked, the bank select still waits in the snapshot
    const open = playTo(file(), 200, gsBank).synth;
    const other = newSynth(gsBank);
    other.applySnapshot(open.getSnapshot());
    check(
        "waiting bank select: a synth with the snapshot plays 0:0:5",
        presetOf(other, 0) === "0:0:5",
        presetOf(other, 0)
    );
    other.programChange(0, 5);
    check(
        "waiting bank select: the next program change of that synth takes it",
        presetOf(other, 0) === "8:0:5",
        presetOf(other, 0)
    );
    open.refreshPresets();
    check(
        "waiting bank select: a preset refresh keeps 0:0:5",
        presetOf(open, 0) === "0:0:5",
        presetOf(open, 0)
    );
}

// 4. A kit locked in XG or GM2 is a drum kit in any exported file, also with a bank that has no XG kits.
// The system decides if a bank MSB selects drums, and the file can have another one than the synth had
for (const locked of ["xg", "gm2"] as const)
    for (const target of ["gs", "gm", undefined, "xg", "gm2"] as const)
        for (const mapLock of [false, true])
            for (const bank of [gsBank, xgBank]) {
                const synth = newSynth(xgBank);
                synth.systemExclusive([...MIDIUtils.reset(0, locked).data]);
                synth.programChange(9, 16);
                synth.midiChannels[9].setSystemParameter("presetLock", true);
                if (mapLock)
                    synth.midiChannels[9].lockMIDIParameter("drumMap", true);
                const midi = makeFile(target, (m) => {
                    m.programChange(10, 1, 9, 0);
                    m.noteOn(20, 1, 9, 38, 100);
                    m.noteOff(1900, 1, 9, 38);
                });
                midi.applySnapshot(synth.getSnapshot());
                const part = playTo(midi, 100, bank).synth.midiChannels[9];
                check(
                    `${locked} kit 16 in a ${target ?? "no reset"} song${mapLock ? ", drum map locked" : ""}, ` +
                        `bank with ${bank === gsBank ? "GS" : "XG"} kits: plays kit 16`,
                    part.drumChannel &&
                        part.preset?.isDrum === true &&
                        part.preset.program === 16,
                    `${part.preset?.name} drums ${part.drumChannel}`
                );
            }

// 5. XG channel 10 on the SFX bank (126) falls back to a kit when the sound bank has none there.
// A refresh finds the same preset
{
    const synth = newSynth(xgBank);
    synth.systemExclusive([...MIDIUtils.reset(0, "xg").data]);
    synth.controllerChange(9, MIDIControllers.bankSelect, 126);
    synth.programChange(9, 1);
    const before = presetOf(synth, 9);
    synth.refreshPresets();
    check(
        "a preset refresh keeps the kit of XG channel 10",
        synth.midiChannels[9].preset?.isDrum === true &&
            presetOf(synth, 9) === before,
        `${before} became ${presetOf(synth, 9)}`
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All checks passed");
