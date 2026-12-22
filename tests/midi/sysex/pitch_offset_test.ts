// Assertion tests for the GS PITCH OFFSET FINE (40 1x 17, two nibbles, 0x80 is 0 Hz, 0.1 Hz steps).
// A melodic part plays it as a pitch offset in Hz, a drum part ignores it, every reset sets it back to 0
// (verified on 88emu, which also gave the cents per key).
// Usage: npx tsx tests/midi/sysex/pitch_offset_test.ts
import {
    BasicMIDI,
    BasicPreset,
    MIDIBuilder,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../../src";
import {
    frequency,
    makeBank,
    renderLeft,
    sineSample
} from "../../synth/sfe/sfe_test_utils";
import type { RenderEvent } from "../../synth/sfe/sfe_test_utils";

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

// The message for a byte value, the part is the second address byte's lower nibble: 1 is part 1 (channel 0), 0 is part 10
const offset = (part: number, byte: number) =>
    MIDIUtils.gs(0x40, 0x10 | part, 0x17, [byte >> 4, byte & 0xf]);
const GS_RESET = [...MIDIUtils.reset(0, "gs").data];
const XG_RESET = [...MIDIUtils.reset(0, "xg").data];
const GM_ON = [0x7e, 0x7f, 0x09, 0x01, 0xf7];
const hz = (value: number) => 0x80 + Math.round(value * 10);

// 1. The analyzer and the encoder
{
    const syx = offset(1, 0xf8);
    const results = MIDIUtils.analyzeSysEx(syx);
    const result = results[0];
    check(
        "40 11 17 0F 08: one Channel MIDI Param pitchOffsetFine = 12 on part 0",
        results.length === 1 &&
            result.type === "Channel MIDI Param" &&
            result.parameter === "pitchOffsetFine" &&
            result.part === 0 &&
            result.value === 12,
        JSON.stringify(results)
    );
    const encoded = MIDIUtils.fromAnalyzedMessage(result);
    check(
        "40 11 17 0F 08: encodes back",
        encoded.length === 1 && hex(encoded[0].data) === hex(syx),
        encoded.map((e) => hex(e.data)).join(", ")
    );
    for (const [byte, value] of [
        [0x80, 0],
        [0x08, -12],
        [0xb7, 5.5],
        [0x7f, -0.1]
    ]) {
        const read = MIDIUtils.analyzeSysEx(offset(1, byte))[0];
        check(
            `byte ${byte.toString(16)} is ${value} Hz`,
            read.type === "Channel MIDI Param" &&
                read.parameter === "pitchOffsetFine" &&
                Math.abs(read.value - value) < 1e-9,
            JSON.stringify(read)
        );
        const back = MIDIUtils.fromAnalyzedMessage(read);
        check(
            `byte ${byte.toString(16)} encodes back`,
            hex(back[0].data) === hex(offset(1, byte)),
            hex(back[0].data)
        );
    }
    // Outside the range the byte is clamped, like on the hardware
    for (const [byte, value] of [
        [0x00, -12],
        [0x07, -12],
        [0xf9, 12],
        [0xff, 12]
    ]) {
        const read = MIDIUtils.analyzeSysEx(offset(1, byte))[0];
        check(
            `byte ${byte.toString(16)} is clamped to ${value} Hz`,
            read.type === "Channel MIDI Param" &&
                read.parameter === "pitchOffsetFine" &&
                read.value === value,
            JSON.stringify(read)
        );
    }
    // The second nibble is missing
    const cut = MIDIUtils.analyzeSysEx(MIDIUtils.gs(0x40, 0x11, 0x17, [0x0f]));
    check(
        "one data byte is not recognized",
        cut.length === 1 && cut[0].type !== "Channel MIDI Param",
        JSON.stringify(cut)
    );
    const part9 = MIDIUtils.analyzeSysEx(offset(0, 0xf8))[0];
    check(
        "40 10 17: part 10 is channel 9",
        part9.type === "Channel MIDI Param" && part9.part === 9,
        JSON.stringify(part9)
    );
    // XG has no pitch offset fine
    let threw = false;
    try {
        MIDIUtils.fromAnalyzedMessage(result, { preferredSystem: "xg" });
    } catch {
        threw = true;
    }
    check("XG output writes it as GS", !threw);
}

// 2. The synthesizer value and the resets
{
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const value = (channel = 0) =>
        synth.midiChannels[channel].midiParameters.pitchOffsetFine;
    check("default is 0", value() === 0);
    synth.systemExclusive(offset(1, 0xf8));
    check(
        "the message sets 12 Hz on part 1 only",
        value() === 12 && value(1) === 0
    );
    synth.systemExclusive(offset(1, 0x08));
    check("-12 Hz", value() === -12);
    synth.midiChannels[0].setMIDIParameter("pitchOffsetFine", 20);
    check("the API clamps 20 to 12", value() === 12, String(value()));
    synth.midiChannels[0].setMIDIParameter("pitchOffsetFine", -20);
    check("the API clamps -20 to -12", value() === -12, String(value()));
    for (const [name, reset] of [
        ["GS reset", GS_RESET],
        ["XG reset", XG_RESET],
        ["GM System On", GM_ON]
    ] as const) {
        synth.systemExclusive(offset(1, hz(5)));
        synth.systemExclusive(offset(2, hz(-3)));
        synth.systemExclusive(reset);
        check(
            `${name} sets it back to 0`,
            value(0) === 0 && value(1) === 0,
            `${value(0)} ${value(1)}`
        );
    }
    synth.systemExclusive(offset(1, hz(5)));
    synth.reset();
    check("the API reset sets it back to 0", value() === 0);
    // A lock holds the value
    synth.midiChannels[0].lockMIDIParameter("pitchOffsetFine", true);
    synth.systemExclusive(offset(1, hz(7)));
    check("a locked value ignores the message", value() === 0);
    synth.midiChannels[0].lockMIDIParameter("pitchOffsetFine", false);
    // The snapshot keeps it
    synth.systemExclusive(offset(3, hz(2.5)));
    const copy = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    copy.applySnapshot(synth.getSnapshot());
    check(
        "the snapshot keeps it",
        copy.midiChannels[2].midiParameters.pitchOffsetFine === 2.5,
        String(copy.midiChannels[2].midiParameters.pitchOffsetFine)
    );
}

// 3. The pitch. The sine bank plays 440 Hz on key 69
const bank = makeBank(sineSample());
// The same sine as GS drum kit 0
const drumKit = new BasicPreset(bank);
drumKit.name = "drums";
drumKit.isGMGSDrum = true;
drumKit.createZone(bank.instruments[0]);
bank.addPresets([drumKit]);
bank.flush();
const sysex = (time: number, syx: number[]): RenderEvent => ({
    time,
    run: (s) => s.systemExclusive(syx)
});
const noteOn = (channel: number, key: number): RenderEvent => ({
    time: 0.01,
    run: (s) => s.noteOn(channel, key, 127)
});
const pitchOf = async (events: RenderEvent[]) =>
    frequency(await renderLeft(bank, events, 0.5), 0.15, 0.45);
const keyHz = (key: number) => 440 * 2 ** ((key - 69) / 12);

{
    const plain = await pitchOf([noteOn(0, 69)]);
    check("no offset: 440 Hz", Math.abs(plain - 440) < 0.5, String(plain));
    const up = await pitchOf([sysex(0, offset(1, 0xf8)), noteOn(0, 69)]);
    check("+12 Hz on key 69: 452 Hz", Math.abs(up - 452) < 0.5, String(up));
    const down = await pitchOf([sysex(0, offset(1, 0x08)), noteOn(0, 69)]);
    check(
        "-12 Hz on key 69: 428.6 Hz",
        Math.abs(down - 428.6) < 0.5,
        String(down)
    );
    // The 88emu measurement of the SC-88Pro: 65.77 Hz and 45.96 Hz on key 33 (55 Hz)
    const low = await pitchOf([sysex(0, offset(1, 0xf8)), noteOn(0, 33)]);
    check("+12 Hz on key 33: 65.8 Hz", Math.abs(low - 65.8) < 0.4, String(low));
    const lowDown = await pitchOf([sysex(0, offset(1, 0x08)), noteOn(0, 33)]);
    check(
        "-12 Hz on key 33: 46 Hz",
        Math.abs(lowDown - 46) < 0.4,
        String(lowDown)
    );
    // The same Hz is more cents on a low key
    check(
        "the low key moves more cents than the high key",
        Math.log2(low / keyHz(33)) > 4 * Math.log2(up / 440)
    );
    const other = await pitchOf([sysex(0, offset(2, 0xf8)), noteOn(0, 69)]);
    check(
        "another part's offset does not reach part 1",
        Math.abs(other - 440) < 0.5,
        String(other)
    );
    // A reset ends it
    const reset = await pitchOf([
        sysex(0, offset(1, 0xf8)),
        sysex(0.005, GS_RESET),
        noteOn(0, 69)
    ]);
    check(
        "a GS reset ends the offset",
        Math.abs(reset - 440) < 0.5,
        String(reset)
    );
    // A held note follows a change of the offset
    const held = frequency(
        await renderLeft(
            bank,
            [noteOn(0, 69), sysex(0.2, offset(1, 0xf8))],
            0.5
        ),
        0.3,
        0.45
    );
    check(
        "a held note follows the offset",
        Math.abs(held - 452) < 0.5,
        String(held)
    );
    // The drum part (part 10) ignores it, a melodic part switched to drums too
    const drumOn = await pitchOf([sysex(0, offset(0, 0xf8)), noteOn(9, 69)]);
    const drumOff = await pitchOf([noteOn(9, 69)]);
    check(
        "a drum part ignores it",
        Math.abs(drumOn - drumOff) < 0.1,
        `${drumOn} against ${drumOff}`
    );
    const toDrums = await pitchOf([
        sysex(0, offset(1, 0xf8)),
        sysex(0.01, MIDIUtils.gs(0x40, 0x11, 0x15, [1])),
        { time: 0.02, run: (s) => s.noteOn(0, 69, 127) }
    ]);
    const toDrumsPlain = await pitchOf([
        sysex(0.01, MIDIUtils.gs(0x40, 0x11, 0x15, [1])),
        { time: 0.02, run: (s) => s.noteOn(0, 69, 127) }
    ]);
    check(
        "a melodic part switched to drums ignores it",
        toDrums > 0 && Math.abs(toDrums - toDrumsPlain) < 0.1,
        `${toDrums} against ${toDrumsPlain}`
    );
    // A key shift of -12 sounds key 69 as key 57 (220 Hz), where +12 Hz is +88.7 cents: 231.5 Hz.
    // With the pitch based key shift the voice keeps key 69 and the shift sounds as cents
    for (const pitchBased of [false, true]) {
        const shifted = await pitchOf([
            {
                time: 0,
                run: (s) =>
                    s.setSystemParameter("pitchBasedKeyShift", pitchBased)
            },
            sysex(0, MIDIUtils.gs(0x40, 0x11, 0x16, [64 - 12])),
            sysex(0, offset(1, 0xf8)),
            noteOn(0, 69)
        ]);
        check(
            `key shift -12 with +12 Hz, pitch based ${pitchBased}: 231.5 Hz`,
            Math.abs(shifted - 231.5) < 0.5,
            String(shifted)
        );
    }
    const backToMelodic = await pitchOf([
        sysex(0, offset(1, 0xf8)),
        sysex(0.005, MIDIUtils.gs(0x40, 0x11, 0x15, [1])),
        sysex(0.01, MIDIUtils.gs(0x40, 0x11, 0x15, [0])),
        noteOn(0, 69)
    ]);
    check(
        "the offset plays again when the part goes back to melodic",
        Math.abs(backToMelodic - 452) < 0.5,
        String(backToMelodic)
    );
}

// 4. The editor: a lock acts at once and the file's own messages are replaced
{
    const midi = new MIDIBuilder({ name: "pitch offset", format: 1 });
    midi.addTrack("A", 0);
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "gs"));
    midi.addEvent(10, 1, 0xf0, offset(1, hz(3)));
    midi.noteOn(480, 1, 0, 60, 100);
    midi.noteOff(720, 1, 0, 60);
    midi.flush();
    const file = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
    file.modify([
        {
            ticks: 0,
            change: {
                channels: new Map([[0, { midiParams: { pitchOffsetFine: 5 } }]])
            }
        }
    ]);
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([file]);
    seq.play();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    let atNote = NaN;
    for (let i = 0; i < Math.ceil((1.2 * 44_100) / 128); i++) {
        seq.processTick();
        synth.process(left, right, 0, 128);
        if (atNote !== atNote && seq.currentTime > 0.6)
            atNote = synth.midiChannels[0].midiParameters.pitchOffsetFine;
    }
    check(
        "a locked offset of 5 Hz holds over the file's own 3 Hz",
        atNote === 5,
        String(atNote)
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("pitch_offset_test: all checks passed");
