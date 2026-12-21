// Assertion tests for the GS TONE MAP-0 NUMBER (40 4x 01).
// It waits for the part's next program change like CC 32 and then plays like CC 32 = value with that program change.
// Only melodic GS parts use it. The MIDI resets keep it, a reset from the API clears it (verified on 88emu).
// Usage: npx tsx tests/midi/sysex/tone_map_test.ts
import {
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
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
 * Plays the steps into a synthesizer and into the state tracker (as a file) and returns the bank LSB of the given
 * channel's patch in both, with the synthesizer's TONE MAP-0 NUMBER.
 */
function play(steps: Step[], channel = 0) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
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
    const tracker = new MIDIStateTracker(midi);
    tracker.reset();
    midi.iterate((e, track) => {
        tracker.process(e, track);
    });
    return {
        synth: synth.midiChannels[channel].patch.bankLSB,
        tracker: tracker.parts[channel].patch.bankLSB,
        toneMap0: synth.midiChannels[channel].midiParameters.toneMap0,
        trackerToneMap0: tracker.parts[channel].toneMap0,
        processor: synth
    };
}

function checkBank(name: string, steps: Step[], expected: number, channel = 0) {
    const r = play(steps, channel);
    check(
        `${name}: synth bank LSB ${expected}`,
        r.synth === expected,
        String(r.synth)
    );
    check(
        `${name}: tracker bank LSB ${expected}`,
        r.tracker === expected,
        String(r.tracker)
    );
    check(
        `${name}: tracker and synth have the same TONE MAP-0`,
        r.toneMap0 === r.trackerToneMap0,
        `${r.toneMap0} ${r.trackerToneMap0}`
    );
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
checkBank(
    "GS reset, TONE MAP-0 1, program change",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(0)],
    1
);
checkBank(
    "CC 32 = 2 before the program change wins",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), bankLSB(2), program(0)],
    2
);
{
    const r = checkBank(
        "no program change: it waits",
        [sysEx(GS_RESET), sysEx(toneMap0(1, 1))],
        0
    );
    check("no program change: the value is stored", r.toneMap0 === 1);
}
// Review Focus: both program changes pick the map, the GS reset keeps it and its own program 0 already uses it
checkBank(
    "TONE MAP-0 1, program change, GS reset",
    [sysEx(GS_RESET), sysEx(toneMap0(1, 1)), program(5), sysEx(GS_RESET)],
    1
);
checkBank(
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
checkBank(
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
checkBank(
    "drum part: ignored",
    [sysEx(GS_RESET), sysEx(toneMap0(0, 1)), program(0, 9)],
    0,
    9
);
checkBank(
    "XG: changes nothing",
    [sysEx(XG_RESET), sysEx(toneMap0(1, 1)), program(0)],
    0
);
checkBank(
    "another part: changes nothing",
    [sysEx(GS_RESET), sysEx(toneMap0(2, 1)), program(0)],
    0
);

// 3. A reset from the API starts like a new synthesizer, the tone map goes back to 0
{
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 1));
    synth.programChange(0, 0);
    synth.reset();
    synth.programChange(0, 0);
    check(
        "API reset clears it",
        synth.midiChannels[0].midiParameters.toneMap0 === 0 &&
            synth.midiChannels[0].patch.bankLSB === 0,
        String(synth.midiChannels[0].patch.bankLSB)
    );
}

// 4. A snapshot keeps it
{
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.systemExclusive(GS_RESET);
    synth.systemExclusive(toneMap0(1, 2));
    synth.programChange(0, 0);
    const snapshot = synth.getSnapshot();
    const other = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    other.applySnapshot(snapshot);
    other.programChange(0, 4);
    check(
        "snapshot: keeps the value and the bank",
        other.midiChannels[0].midiParameters.toneMap0 === 2 &&
            other.midiChannels[0].patch.bankLSB === 2,
        `${other.midiChannels[0].midiParameters.toneMap0} ${other.midiChannels[0].patch.bankLSB}`
    );
}

// 5. A seek ends like playback: the value keeps its place before the program change and survives the reset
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
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const seq = new SpessaSynthSequencer(synth);
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList([midi]);
    seq.pause();
    const ch0 = synth.midiChannels[0];
    // Before the reset: the program change must come after the value, not before it
    seq.currentTime = midi.midiTicksToSeconds(25);
    check(
        "seek: the program change after the value picks map 1",
        ch0.patch.bankLSB === 1 && ch0.patch.program === 5,
        `${ch0.patch.bankLSB}:${ch0.patch.program}`
    );
    seq.currentTime = midi.midiTicksToSeconds(300);
    const ch1 = synth.midiChannels[1];
    check(
        "seek: both parts keep their map over the reset, part 1 with its program change after it",
        ch0.patch.bankLSB === 1 &&
            ch0.patch.program === 0 &&
            ch1.patch.bankLSB === 2 &&
            ch1.patch.program === 3,
        `${ch0.patch.bankLSB}:${ch0.patch.program} ${ch1.patch.bankLSB}:${ch1.patch.program}`
    );
}

// 6. The external seek: the device gets the value before the program change, and the reset doesn't drop it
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
        const ext = new SpessaSynthSequencer(
            new SpessaSynthProcessor(44_100, { effectsEnabled: false })
        );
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
        const device = new SpessaSynthProcessor(44_100, {
            effectsEnabled: false
        });
        for (const message of sent) device.processMessage(message);
        const patch = device.midiChannels[0].patch;
        check(
            `external seek to tick ${ticks}: map 1, program ${program}`,
            patch.bankLSB === 1 && patch.program === program,
            `${patch.bankLSB}:${patch.program}`
        );
    }
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All tone map checks passed");
