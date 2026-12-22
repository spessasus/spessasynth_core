// Assertion tests for the GS TONE MAP-0 NUMBER (40 4x 01).
// It waits for the part's next program change like CC 32, which puts it in effect. Bank LSB 0 on a melodic GS or GM
// Part then selects the map in effect, the patch keeps its own bank LSB. A MIDI reset keeps the map in effect and drops
// A received value no program change used, a reset from the API clears both (verified on 88emu).
// Usage: npx tsx tests/midi/sysex/tone_map_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIPatchTools,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";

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

const hex = (bytes: ArrayLike<number>) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");

const toneMap0 = (part: number, value: number) =>
    MIDIUtils.gs(0x40, 0x40 | part, 0x01, [value]);
const GS_RESET = [...MIDIUtils.reset(0, "gs").data];
const XG_RESET = [...MIDIUtils.reset(0, "xg").data];
const GM_ON = [0x7e, 0x7f, 0x09, 0x01, 0xf7];
// USE FOR RHYTHM PART of part 1 (channel 0): map 1, a drum part
const RHYTHM_PART_0 = MIDIUtils.gs(0x40, 0x11, 0x15, [1]);

// A bank with every melodic program the tests use at bank LSB 0 to 3, and GS kit 0 at LSB 0 and 1
function makeBank() {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    const add = (bankLSB: number, program: number, isGMGSDrum: boolean) => {
        const preset = new BasicPreset(bank);
        preset.name = `0:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(inst);
        bank.addPresets([preset]);
    };
    for (const program of [0, 3, 5, 7, 48])
        for (let lsb = 0; lsb < 4; lsb++) add(lsb, program, false);
    add(0, 0, true);
    add(1, 0, true);
    bank.flush();
    return bank;
}
const bank = makeBank();
const getPreset = (
    p: Parameters<typeof MIDIPatchTools.selectPatch>[1],
    s: Parameters<typeof MIDIPatchTools.selectPatch>[2],
    c10: boolean
) => MIDIPatchTools.selectPatch(bank.presets, p, s, c10);
const newSynth = () => {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    return synth;
};

// A message for the synthesizer and the tracker: a SysEx (without F0), a program change or a CC 32
type Step =
    | { syx: number[] }
    | { program: number; channel: number }
    | { bankLSB: number; channel: number };

const sysEx = (syx: number[]): Step => ({ syx });
const program = (value: number, channel = 0): Step => ({
    program: value,
    channel
});
const bankLSB = (value: number, channel = 0): Step => ({
    bankLSB: value,
    channel
});

/**
 * Plays the steps into a synthesizer and into the state tracker (as a file) and returns the bank LSB of the preset the
 * given channel plays in both, its patch bank LSB, and the received TONE MAP-0 in both.
 */
function play(
    steps: Step[],
    channel = 0,
    prepare?: (synth: SpessaSynthProcessor) => void
) {
    const synth = newSynth();
    prepare?.(synth);
    const m = new MIDIBuilder({ name: "tone map", format: 1 });
    m.addTrack("A", 0);
    let tick = 0;
    for (const step of steps) {
        if ("syx" in step) {
            synth.systemExclusive(step.syx);
            m.addEvent(tick++, 1, MIDIMessageTypes.systemExclusive, step.syx);
        } else if ("program" in step) {
            synth.programChange(step.channel, step.program);
            m.programChange(tick++, 1, step.channel, step.program);
        } else {
            synth.controllerChange(
                step.channel,
                MIDIControllers.bankSelectLSB,
                step.bankLSB
            );
            m.controllerChange(
                tick++,
                1,
                step.channel,
                MIDIControllers.bankSelectLSB,
                step.bankLSB
            );
        }
    }
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const tracker = new MIDIStateTracker(midi, { getPreset });
    tracker.reset();
    midi.iterate((e, track) => {
        tracker.process(e, track);
    });
    const ch = synth.midiChannels[channel];
    const part = tracker.parts[channel];
    return {
        synth: ch.preset?.bankLSB,
        tracker: part.preset?.bankLSB,
        synthDrum: ch.preset?.isGMGSDrum,
        patchLSB: ch.patch.bankLSB,
        trackerPatchLSB: part.patch.bankLSB,
        toneMap0: ch.midiParameters.toneMap0,
        trackerToneMap0: part.toneMap0
    };
}

function checkMap(
    name: string,
    steps: Step[],
    expected: number,
    channel = 0,
    prepare?: (synth: SpessaSynthProcessor) => void,
    trackerToo = true
) {
    const r = play(steps, channel, prepare);
    check(
        `${name}: synth plays bank LSB ${expected}`,
        r.synth === expected,
        String(r.synth)
    );
    if (trackerToo) {
        check(
            `${name}: tracker picks bank LSB ${expected}`,
            r.tracker === expected,
            String(r.tracker)
        );
        check(
            `${name}: tracker and synth have the same patch and TONE MAP-0`,
            r.toneMap0 === r.trackerToneMap0 &&
                r.patchLSB === r.trackerPatchLSB,
            `${r.toneMap0} ${r.trackerToneMap0} ${r.patchLSB} ${r.trackerPatchLSB}`
        );
    }
    return r;
}

// 1. The analyzer and the encoder
{
    const syx = toneMap0(1, 1);
    const results = MIDIUtils.analyzeSysEx(syx);
    const result = results[0];
    check(
        "40 41 01 01: one Channel MIDI Param toneMap0 = 1 on part 0",
        results.length === 1 &&
            result.type === "Channel MIDI Param" &&
            result.parameter === "toneMap0" &&
            result.part === 0 &&
            result.value === 1,
        JSON.stringify(results)
    );
    const encoded = MIDIUtils.fromAnalyzedMessage(result);
    check(
        "40 41 01 01: encodes back",
        encoded.length === 1 && hex(encoded[0].data) === hex(syx),
        encoded.map((e) => hex(e.data)).join(", ")
    );
    // Part 10 is 40 40 01, part 11 is 40 4A 01
    const part9 = MIDIUtils.analyzeSysEx(toneMap0(0, 2))[0];
    check(
        "40 40 01 02: part 9",
        part9.type === "Channel MIDI Param" &&
            part9.parameter === "toneMap0" &&
            part9.part === 9 &&
            part9.value === 2,
        JSON.stringify(part9)
    );
    // Block B reaches the other port of the pair
    const blockB = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x50, 0x41, 0x01, [3])
    )[0];
    check(
        "50 41 01 03: part 16",
        blockB.type === "Channel MIDI Param" &&
            blockB.parameter === "toneMap0" &&
            blockB.part === 16,
        JSON.stringify(blockB)
    );
    // XG has no TONE MAP-0 NUMBER
    let threw = false;
    try {
        MIDIUtils.fromAnalyzedMessage(result, { preferredSystem: "xg" });
    } catch {
        threw = true;
    }
    check("XG output writes it as GS", !threw);
}

// 2. The synthesizer and the tracker
{
    const r = checkMap(
        "GS reset, TONE MAP-0 1, program change",
        [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(0)],
        1
    );
    check("the patch keeps its bank LSB 0", r.patchLSB === 0);
}
checkMap(
    "CC 32 = 2 before the program change wins",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), bankLSB(2), program(0)],
    2
);
{
    const r = checkMap(
        "no program change: it waits",
        [sysEx(GS_RESET), program(3), sysEx(toneMap0(1, 1))],
        0
    );
    check("no program change: the value is stored", r.toneMap0 === 1);
}
// Review Focus: both program changes pick the map, the GS reset keeps it and its own program 0 already uses it
checkMap(
    "TONE MAP-0 1, program change, GS reset",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(5), sysEx(GS_RESET)],
    1
);
checkMap(
    "TONE MAP-0 1, program change, GS reset, program change",
    [
        sysEx(GS_RESET),
        sysEx(toneMap0(1, 1)),
        program(5),
        sysEx(GS_RESET),
        program(3)
    ],
    1
);
checkMap(
    "TONE MAP-0 1, program change, GM System On, GS reset, program change",
    [
        sysEx(GS_RESET),
        sysEx(toneMap0(1, 1)),
        program(5),
        sysEx(GM_ON),
        sysEx(GS_RESET),
        program(3)
    ],
    1
);
{
    // The hardware drops a value no program change used
    const r = checkMap(
        "TONE MAP-0 1, GS reset, program change",
        [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), sysEx(GS_RESET), program(3)],
        0
    );
    check("the reset drops the unused value", r.toneMap0 === 0);
}
checkMap(
    "TONE MAP-0 1, GM System On, program change",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), sysEx(GM_ON), program(3)],
    0
);
checkMap(
    "GM: GM System On, TONE MAP-0 1, program change",
    [sysEx(GM_ON), sysEx(toneMap0(1, 1)), program(3)],
    1
);
checkMap(
    "TONE MAP-0 1, program change, GM System On, program change",
    [
        sysEx(GS_RESET),
        sysEx(toneMap0(1, 1)),
        program(5),
        sysEx(GM_ON),
        program(3)
    ],
    1
);
checkMap(
    "a second TONE MAP-0 acts at the next program change",
    [
        sysEx(GS_RESET),
        sysEx(toneMap0(1, 1)),
        program(5),
        sysEx(toneMap0(1, 2)),
        program(3)
    ],
    2
);
checkMap(
    "TONE MAP-0 0 goes back to the default map",
    [
        sysEx(GS_RESET),
        sysEx(toneMap0(1, 1)),
        program(5),
        sysEx(toneMap0(1, 0)),
        program(3)
    ],
    0
);
checkMap(
    "a second TONE MAP-0 waits, the map in effect stays",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(5), sysEx(toneMap0(1, 2))],
    1
);
checkMap(
    "drum part: ignored",
    [sysEx(GS_RESET), sysEx(toneMap0(0, 1)), program(0, 9)],
    0,
    9
);
{
    // A melodic part with map 1 in effect turned into a drum part keeps the kit of bank LSB 0
    const r = checkMap(
        "melodic part with a map turned to drums",
        [
            sysEx(GS_RESET),
            sysEx(toneMap0(1, 1)),
            program(5),
            sysEx(RHYTHM_PART_0),
            program(0)
        ],
        0
    );
    check("melodic part turned to drums plays a kit", r.synthDrum === true);
}
{
    // Part 10 made melodic gets map 1 in effect. The GS reset plays program 0 on it while it is still melodic,
    // Then turns it to drums, which must not take the map
    const r = checkMap(
        "part 10 melodic with a map, then a GS reset",
        [
            sysEx(GS_RESET),
            sysEx(MIDIUtils.gs(0x40, 0x10, 0x15, [0])),
            sysEx(toneMap0(0, 1)),
            program(5, 9),
            sysEx(GS_RESET)
        ],
        0,
        9
    );
    check("part 10 after the GS reset plays a kit", r.synthDrum === true);
}
checkMap(
    "XG: changes nothing",
    [sysEx(XG_RESET), sysEx(toneMap0(1, 1)), program(0)],
    0
);
checkMap(
    "another part: changes nothing",
    [sysEx(GS_RESET), sysEx(toneMap0(2, 1)), program(0)],
    0
);
// A locked CC 32 keeps the part on its bank. The tracker doesn't know the synthesizer's locks
checkMap(
    "locked CC 32",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(0)],
    0,
    0,
    (synth) =>
        synth.midiChannels[0].lockController(
            MIDIControllers.bankSelectLSB,
            true
        ),
    false
);

// 3. A reset from the API starts like a new synthesizer, the tone map goes back to 0
{
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 1));
    synth.programChange(0, 0);
    synth.reset();
    synth.programChange(0, 0);
    check(
        "API reset clears it",
        synth.midiChannels[0].midiParameters.toneMap0 === 0 &&
            synth.midiChannels[0].preset?.bankLSB === 0,
        String(synth.midiChannels[0].preset?.bankLSB)
    );
}

// 4. A snapshot keeps the map in effect and the received value
{
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.programChange(0, 0);
    synth.systemExclusive(toneMap0(1, 3));
    const snapshot = synth.getSnapshot();
    const other = newSynth();
    other.applySnapshot(snapshot);
    const ch = other.midiChannels[0];
    const before = ch.preset?.bankLSB;
    other.programChange(0, 5);
    check(
        "snapshot: plays map 2, keeps the received 3 for the next program change",
        before === 2 &&
            ch.midiParameters.toneMap0 === 3 &&
            ch.preset?.bankLSB === 3 &&
            ch.patch.bankLSB === 0,
        `${before} ${ch.midiParameters.toneMap0} ${ch.preset?.bankLSB} ${ch.patch.bankLSB}`
    );
}

// 5. After a MIDI reset the host hears the kept value (hosts put every parameter back to its default at "reset")
{
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.programChange(0, 0);
    const events = new Array<string>();
    synth.onEventCall = (e) => {
        if (e.type === "reset") events.push("reset");
        if (e.type === "channelParamChange" && e.data.parameter === "toneMap0")
            events.push(`${e.data.channel}:${String(e.data.value)}`);
    };
    synth.systemExclusive(GS_RESET);
    check(
        "reset event, then the kept TONE MAP-0 of part 0 only",
        events.join(",") === "reset,0:2",
        events.join(",")
    );
}

// 6. A seek ends like playback: the value keeps its place before the program change and survives the reset
{
    const m = new MIDIBuilder({ name: "tone map seek", format: 1 });
    m.addTrack("A", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 1));
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(2, 2));
    m.programChange(20, 1, 0, 5);
    m.programChange(20, 1, 1, 7);
    m.addEvent(30, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.programChange(40, 1, 1, 3);
    m.noteOn(400, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    const synth = newSynth();
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    const ch0 = synth.midiChannels[0];
    // Before the reset: the program change must come after the value, not before it
    seq.currentTime = midi.midiTicksToSeconds(25);
    check(
        "seek: the program change after the value picks map 1",
        ch0.preset?.bankLSB === 1 && ch0.patch.program === 5,
        `${ch0.preset?.bankLSB}:${ch0.patch.program}`
    );
    seq.currentTime = midi.midiTicksToSeconds(300);
    const ch1 = synth.midiChannels[1];
    check(
        "seek: both parts keep their map over the reset, part 1 with its program change after it",
        ch0.preset?.bankLSB === 1 &&
            ch0.patch.program === 0 &&
            ch1.preset?.bankLSB === 2 &&
            ch1.patch.program === 3,
        `${ch0.preset?.bankLSB}:${ch0.patch.program} ${ch1.preset?.bankLSB}:${ch1.patch.program}`
    );
}

// 7. The external seek: the device gets the value before the program change, and the reset doesn't drop it
{
    const m = new MIDIBuilder({ name: "tone map external seek", format: 1 });
    m.addTrack("A", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 1));
    m.programChange(20, 1, 0, 5);
    m.addEvent(30, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.programChange(40, 1, 0, 3);
    m.noteOn(400, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    const midi = BasicMIDI.fromArrayBuffer(m.writeMIDI());
    for (const [ticks, program] of [
        [25, 5],
        [300, 3]
    ]) {
        const ext = new SpessaSynthSequencer(newSynth());
        ext.externalMIDIPlayback = true;
        ext.skipToFirstNoteOn = false;
        const sent = new Array<number[]>();
        ext.onEventCall = (e) => {
            if (e.type === "midiMessage") sent.push([...e.data.message]);
        };
        ext.loadNewSongList([midi]);
        ext.pause();
        sent.length = 0;
        ext.currentTime = midi.midiTicksToSeconds(ticks);
        // The device: a synthesizer that gets what the seek sent
        const device = newSynth();
        for (const message of sent) device.processMessage(message);
        const ch = device.midiChannels[0];
        check(
            `external seek to tick ${ticks}: map 1, program ${program}`,
            ch.preset?.bankLSB === 1 && ch.patch.program === program,
            `${ch.preset?.bankLSB}:${ch.patch.program}`
        );
    }
}

// 8. The editor: a patch lock removes the part's TONE MAP-0 like its bank selects, a TONE MAP-0 lock is refused
const editorFile = () => {
    const m = new MIDIBuilder({ name: "tone map editor", format: 1 });
    m.addTrack("A", 0);
    m.addEvent(0, 1, MIDIMessageTypes.systemExclusive, GS_RESET);
    m.addEvent(10, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 3));
    m.programChange(20, 1, 0, 5);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.addEvent(110, 1, MIDIMessageTypes.systemExclusive, toneMap0(1, 2));
    m.programChange(120, 1, 0, 7);
    m.noteOn(130, 1, 0, 60, 100);
    m.noteOff(480, 1, 0, 60);
    m.flush();
    return BasicMIDI.fromArrayBuffer(m.writeMIDI());
};
// The used programs follow the map in effect, the RMIDI writer and the preloading use them
{
    const used = editorFile().getUsedProgramsAndKeys(bank);
    const names = [...used.keys()].map((p) => p.name);
    names.sort((a, b) => a.localeCompare(b));
    check(
        "used programs: the maps in effect",
        names.join(",") === "0:2:7,0:3:5",
        names.join(",")
    );
}

{
    const midi = editorFile();
    midi.modify([
        {
            ticks: 0,
            change: {
                channels: new Map([
                    [
                        0,
                        {
                            patch: {
                                bankMSB: 0,
                                bankLSB: 0,
                                program: 48,
                                isGMGSDrum: false
                            }
                        }
                    ]
                ])
            }
        }
    ]);
    let toneMaps = 0;
    midi.iterate((e) => {
        if (
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            MIDIUtils.analyzeSysEx(e.data).some(
                (a) =>
                    a.type === "Channel MIDI Param" &&
                    a.parameter === "toneMap0"
            )
        )
            toneMaps++;
    });
    check("patch lock: the TONE MAP-0 messages are gone", toneMaps === 0);
    const synth = newSynth();
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    seq.currentTime = midi.midiTicksToSeconds(470);
    const preset = synth.midiChannels[0].preset;
    check(
        "patch lock: the synth plays 0:0:48",
        preset?.bankLSB === 0 && preset.program === 48,
        `${preset?.bankLSB}:${preset?.program}`
    );
    const tracker = new MIDIStateTracker(midi, { getPreset });
    tracker.reset();
    midi.iterate((e, track) => {
        tracker.process(e, track);
    });
    const pick = tracker.parts[0].preset;
    check(
        "patch lock: the tracker picks 0:0:48",
        pick?.bankLSB === 0 && pick.program === 48,
        `${pick?.bankLSB}:${pick?.program}`
    );
}
{
    let message = "";
    try {
        editorFile().modify([
            {
                ticks: 0,
                change: {
                    channels: new Map([[0, { midiParams: { toneMap0: 2 } }]])
                }
            }
        ]);
    } catch (error) {
        message = (error as Error).message;
    }
    check(
        "a TONE MAP-0 lock is refused",
        message.includes("TONE MAP-0"),
        message
    );
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.midiChannels[0].lockMIDIParameter("toneMap0", true);
    const warnings = new Array<string>();
    const warn = SpessaLog.logFunctions.warn;
    SpessaLog.setLogLevel(false, true, false);
    SpessaLog.logFunctions.warn = (...m: unknown[]) => {
        warnings.push(m.map(String).join(" "));
    };
    let threw = false;
    try {
        editorFile().applySnapshot(synth.getSnapshot());
    } catch {
        threw = true;
    }
    SpessaLog.setLogLevel(false, false, false);
    SpessaLog.logFunctions.warn = warn;
    check(
        "applySnapshot skips a locked TONE MAP-0 with a warning",
        !threw && warnings.some((w) => w.includes("TONE MAP-0")),
        `${threw} ${warnings.join(" | ")}`
    );
}

// A preset lock from a snapshot locks the preset the map in effect plays
{
    const synth = newSynth();
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 3));
    synth.programChange(0, 48);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    const midi = editorFile();
    midi.applySnapshot(synth.getSnapshot());
    const player = newSynth();
    const seq = new SpessaSynthSequencer(player);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    seq.currentTime = midi.midiTicksToSeconds(470);
    const preset = player.midiChannels[0].preset;
    check(
        "snapshot preset lock: the file plays 0:3:48",
        preset?.bankLSB === 3 && preset.program === 48,
        `${preset?.bankLSB}:${preset?.program}`
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All tone map checks passed");
