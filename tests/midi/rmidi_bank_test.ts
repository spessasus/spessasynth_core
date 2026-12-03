// Assertion tests for the RMIDI bank offset correction (BasicMIDI.writeRMIDI with correctBankOffset).
// Each file is written with a bank offset of 1 and read back. The written file is then played with the embedded
// Bank at that offset and a decoy main bank, so a part that misses the embedded bank plays a decoy preset.
// Usage: npx tsx tests/midi/rmidi_bank_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    MIDIControllers,
    type MIDIMessage,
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

// A bank built in code: melodic 0:0:0, 8:0:0 (bank 8) and 0:0:16, GM/GS kits 0 and 16, an XG kit and a GM2 kit
const DEFAULT_PATCHES: [number, number, number, boolean][] = [
    [0, 0, 0, false],
    [8, 0, 0, false],
    [0, 0, 16, false],
    [0, 0, 0, true],
    [0, 0, 16, true],
    [127, 0, 0, false],
    [120, 0, 0, false]
];
function makeBank(prefix: string, patches = DEFAULT_PATCHES) {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    // Written as SF2 for the embedded bank, so it needs some audio
    sample.setAudioData(new Float32Array(64), 44_100);
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    for (const [bankMSB, bankLSB, program, isGMGSDrum] of patches) {
        const preset = new BasicPreset(bank);
        preset.name = `${prefix}${bankMSB}:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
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
const bank = makeBank("");
const bankBinary = bank.writeSF2();
// The main bank of the player: the same patches, so a selection that misses the embedded bank plays one of these
const decoy = makeBank("decoy ");

const OFFSET = 1;

const parse = (m: MIDIBuilder) => {
    m.flush();
    return BasicMIDI.fromArrayBuffer(m.writeMIDI());
};

// Writes the RMIDI with the embedded bank and reads it back
function writeAndRead(
    m: MIDIBuilder,
    bankOffset = OFFSET,
    embedded = bank,
    embeddedBinary = bankBinary
) {
    const mid = parse(m);
    const bytes = mid.writeRMIDI(embeddedBinary, {
        soundBank: embedded,
        bankOffset
    });
    return BasicMIDI.fromArrayBuffer(bytes);
}

// The presets the notes play, as "part:preset" in playing order.
// With the state, also the part's drum flag, MIDI parameters, the sound controllers (70-79, where the NRPN part
// Parameters land) and the drum parameters of the key.
// The receive switches are left out: a GM span that becomes GS receives the bank selects on purpose, and turns
// Rx.NRPN off only before the first NRPN data entry. What they decide shows in the presets and the other values
function playedPresets(
    mid: BasicMIDI,
    main: BasicSoundBank,
    withState = false
) {
    const synth = new SpessaSynthProcessor(11_025, {
        effectsEnabled: false,
        maxBufferSize: 1024
    });
    synth.soundBankManager.addSoundBank(main, "main");
    const played = new Array<string>();
    const original = synth.getVoices.bind(synth);
    synth.getVoices = (channel, midiNote, velocity) => {
        const part = synth.midiChannels[channel];
        const name = `${channel}:${part.preset?.name ?? "none"}`;
        if (!withState) {
            played.push(name);
            return original(channel, midiNote, velocity);
        }
        const { rxBankSelect, rxNRPN, ...parameters } = part.midiParameters;
        void rxBankSelect;
        void rxNRPN;
        const sound = Array.from(
            part.midiControllers.slice(70, 80),
            (v) => v >> 7
        );
        played.push(
            `${name} ${part.drumChannel} ${JSON.stringify(parameters)} ${sound.join(",")} ${JSON.stringify(part.drumParams[midiNote])}`
        );
        return original(channel, midiNote, velocity);
    };
    const seq = new SpessaSynthSequencer(synth);
    seq.preload = false;
    seq.loadNewSongList([mid]);
    seq.play();
    const l = new Float32Array(1024);
    const r = new Float32Array(1024);
    for (let q = 0; q < 10_000 && !seq.paused; q++) {
        seq.processTick();
        if (seq.paused) break;
        synth.process(l, r, 0, 1024);
    }
    return played;
}

// The written file plays the same presets as the original file with the bank as its main bank
function checkPlays(
    name: string,
    m: MIDIBuilder,
    out: BasicMIDI,
    embedded = bank,
    main = decoy
) {
    const before = playedPresets(parse(m), embedded);
    const after = playedPresets(out, main);
    check(
        `${name}: plays the same presets from the embedded bank`,
        before.length > 0 && before.join(", ") === after.join(", "),
        `expected [${before.join(", ")}], got [${after.join(", ")}]`
    );
    const stateBefore = playedPresets(parse(m), embedded, true);
    const stateAfter = playedPresets(out, main, true);
    const differs = stateBefore.findIndex((v, i) => v !== stateAfter[i]);
    check(
        `${name}: keeps the drum flag, the MIDI parameters and the drum parameters`,
        differs === -1 && stateBefore.length === stateAfter.length,
        `expected ${stateBefore[differs]}, got ${stateAfter[differs]}`
    );
}

// The events of a track as "ticks status data", without meta events
function eventsOf(mid: BasicMIDI, track: number) {
    return mid.tracks[track].events
        .filter((e) => e.statusByte >= 0x80 && e.statusByte <= 0xf0)
        .map((e) => describeEvent(e));
}

function describeEvent(e: MIDIMessage) {
    if (e.statusByte === 0xf0)
        return `syx ${Array.from(e.data, (b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    const ch = e.statusByte & 0x0f;
    switch (e.statusByte & 0xf0) {
        case 0xb0: {
            return `cc${e.data[0]} ch${ch}=${e.data[1]}`;
        }
        case 0xc0: {
            return `pc ch${ch}=${e.data[0]}`;
        }
        case 0x90: {
            return `on ch${ch}`;
        }
        case 0x80: {
            return `off ch${ch}`;
        }
        default: {
            return e.statusByte.toString(16);
        }
    }
}

const isGSChecksumValid = (data: ArrayLike<number>) => {
    let sum = 0;
    for (let i = 4; i < data.length - 1; i++) sum += data[i];
    return sum % 128 === 0;
};

// Shared bank: one bank select, then two program changes that need different corrected banks.
// The first keeps its bank select, the second gets its own
{
    const m = new MIDIBuilder({ name: "shared bank", format: 1 });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(0, 1, 0, 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.programChange(480, 1, 0, 16);
    m.noteOn(490, 1, 0, 60, 100);
    m.noteOff(600, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1).join(", ");
    check(
        "shared bank: a bank select before each program change with its own value",
        events.includes("cc0 ch0=9, pc ch0=0") &&
            events.includes("cc0 ch0=1, pc ch0=16"),
        events
    );
    checkPlays("shared bank", m, out);

    // Written again at another offset: the file's own offset is taken off before the lookup
    const again = BasicMIDI.fromArrayBuffer(
        BasicMIDI.copyFrom(out).writeRMIDI(bankBinary, {
            soundBank: bank,
            bankOffset: 2
        })
    );
    const before = playedPresets(parse(m), bank);
    const after = playedPresets(again, decoy);
    check(
        "shared bank: written again at offset 2, plays the same presets",
        out.bankOffset === OFFSET &&
            again.bankOffset === 2 &&
            before.join(", ") === after.join(", "),
        `expected [${before.join(", ")}], got [${after.join(", ")}]`
    );
}

// XG SysEx bank: an XG bank select for part 0 from port B (not on the part's port, so it stays a SysEx),
// Then a program change on channel 0. The SysEx keeps its place with the corrected bank
{
    const m = new MIDIBuilder({ name: "xg sysex bank", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 2, MIDIUtils.xg(0x08, 0x00, 0x01, [8]));
    m.programChange(10, 1, 0, 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(20, 2, 3, 60, 100);
    m.noteOff(100, 2, 3, 60);
    const out = writeAndRead(m);
    const a = eventsOf(out, 1).join(", ");
    const b = eventsOf(out, 2).join(", ");
    check(
        "xg sysex bank: the SysEx stays with the corrected bank byte",
        b.includes("syx 43 10 4c 08 00 01 09 f7") && !a.includes("cc0 ch0"),
        `A: ${a} B: ${b}`
    );
    checkPlays("xg sysex bank", m, out);
}

// GS tone number on a part with its own channel (40 11 is part 1, channel 0): bank and program as one message,
// The corrected bank goes either in the kept SysEx or in a channel pair, never both
{
    const m = new MIDIBuilder({ name: "tone number", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x00, [8, 16]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    const toneNumbers = events.filter((e) =>
        e.startsWith("syx 41 10 42 12 40 11 00")
    );
    const pairs = events.join(", ").includes("cc0 ch0=1, pc ch0=16");
    check(
        "tone number: a channel pair or a corrected SysEx, never both",
        pairs !== toneNumbers.length > 0 &&
            (pairs || toneNumbers.some((e) => e.includes(" 40 11 00 01 10 "))),
        events.join(", ")
    );
    checkPlays("tone number", m, out);
}

// Multi-entry: the GS tone number (bank and program in one message, the analyzer's multi-entry part message)
// For a part without a channel of its own: part 2 (channel 1) also receives channel 0.
// Both entries stay in the SysEx, each corrected, and the checksum follows. Both parts still play their reset patch
// Before the Rx move, so they get their selection on their own channels before it (no channel program 16)
{
    const m = new MIDIBuilder({ name: "multi-entry", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x11, 0x00, [8, 16]));
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x00, [0, 0]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    const tone1 = events.find((e) => e.startsWith("syx 41 10 42 12 40 11 00"));
    const tone2 = events.find((e) => e.startsWith("syx 41 10 42 12 40 12 00"));
    const sysex = out.tracks[1].events.filter((e) => e.statusByte === 0xf0);
    check(
        "multi-entry: both entries kept and corrected",
        tone1?.startsWith("syx 41 10 42 12 40 11 00 01 10 ") === true &&
            tone2?.startsWith("syx 41 10 42 12 40 12 00 01 00 ") === true &&
            events.every((e) => e !== "pc ch0=16"),
        events.join(", ")
    );
    check(
        "multi-entry: the GS checksums are valid",
        sysex.every((e) => e.data[0] !== 0x41 || isGSChecksumValid(e.data))
    );
    checkPlays("multi-entry", m, out);
}

// Rx layer: part 16 listens to channel 0 by RX PORT, a GS volume for part 16 has no channel of its own
{
    const m = new MIDIBuilder({ name: "rx layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.systemExclusive(15, 2, MIDIUtils.gs(0x40, 0x11, 0x19, [90]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const b = eventsOf(out, 2);
    check(
        "rx layer: the part 16 volume stays a SysEx",
        b.some((e) => e.startsWith("syx 41 10 42 12 40 11 19 5a")) &&
            b.every((e) => !e.startsWith("cc7")),
        b.join(", ")
    );
    checkPlays("rx layer", m, out);
}

// GM file: the GM System On becomes a GS reset, so the banks work. GM ignores the bank select,
// So the written file selects what GM picked, at the offset
{
    const m = new MIDIBuilder({ name: "gm file", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(5, 1, 0, 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = out.tracks.flatMap((_, i) => eventsOf(out, i));
    const gsResets = all.filter(
        (e) =>
            e ===
            `syx ${[...MIDIUtils.reset(0, "gs").data].map((b) => b.toString(16).padStart(2, "0")).join(" ")}`
    );
    check(
        "gm file: no GM System On, one GS reset",
        all.every((e) => !e.startsWith("syx 7e 7f 09 01")) &&
            gsResets.length === 1,
        all.join(", ")
    );
    checkPlays("gm file", m, out);
}

// XG SysEx shared bank: two XG program changes after one XG bank select, all from port B.
// The second needs another bank, so an XG bank select goes in before it
{
    const m = new MIDIBuilder({ name: "xg sysex shared bank", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 2, MIDIUtils.xg(0x08, 0x00, 0x01, [8]));
    m.systemExclusive(10, 2, MIDIUtils.xg(0x08, 0x00, 0x03, [0]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 2, MIDIUtils.xg(0x08, 0x00, 0x03, [16]));
    m.noteOn(220, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    m.noteOn(20, 2, 3, 60, 100);
    m.noteOff(100, 2, 3, 60);
    const out = writeAndRead(m);
    const b = eventsOf(out, 2).join(", ");
    check(
        "xg sysex shared bank: the first bank select corrected, another one before the second program",
        b.includes(
            "syx 43 10 4c 08 00 01 09 f7, syx 43 10 4c 08 00 03 00 f7"
        ) &&
            b.includes(
                "syx 43 10 4c 08 00 01 01 f7, syx 43 10 4c 08 00 03 10 f7"
            ),
        b
    );
    checkPlays("xg sysex shared bank", m, out);
}

// A GS part mode change selects the default kit without a program change in the file
{
    const m = new MIDIBuilder({ name: "part mode", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    // Channel 10 (GS part 11) plays drums
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x1a, 0x15, [1]));
    m.noteOn(20, 1, 10, 60, 100);
    m.noteOff(100, 1, 10, 60);
    checkPlays("part mode", m, writeAndRead(m));
}

// A reset clears what the parts selected: the next note needs the corrected bank again
{
    const m = new MIDIBuilder({ name: "reset", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.controllerChange(5, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(5, 1, 0, 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(220, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    checkPlays("reset", m, writeAndRead(m));
}

// A program change two parts receive (part 16 by RX PORT) that needs different banks keeps the file's bank.
// Each part then gets its selection from a part SysEx after it
{
    const m = new MIDIBuilder({ name: "layer conflict", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    // Part 16 is a drum part, part 0 melodic: bank 8 program 0 is 8:0:0 for one (bank 9), the kit 0 for the other (bank 1)
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const a = eventsOf(out, 1).join(", ");
    check(
        "layer conflict: the file's bank select and program stay",
        a.includes("cc0 ch0=8, pc ch0=0"),
        a
    );
    checkPlays("layer conflict", m, out);
}

// A part still at its reset patch is layered by Rx with a part that has its own program.
// It gets its selection on its own channel before the Rx message
{
    const m = new MIDIBuilder({ name: "rx layer after program", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.programChange(5, 1, 0, 16);
    // Part 2 (channel 1) receives channel 0
    m.systemExclusive(10, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    checkPlays("rx layer after program", m, writeAndRead(m));
}

// A layer whose parts need different presets at a note: part 2 turns into a drum part after the layer exists
{
    const m = new MIDIBuilder({ name: "note conflict", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.programChange(10, 1, 0, 16);
    m.systemExclusive(15, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [1]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    checkPlays("note conflict", m, writeAndRead(m));
}

// A GM span before a GS reset: with a bank offset every GM System On becomes a GS reset,
// So the program changes in the GM span reach the embedded bank too
{
    const m = new MIDIBuilder({ name: "gm span", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.programChange(5, 1, 0, 16);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.programChange(205, 1, 0, 16);
    m.noteOn(210, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    const out = writeAndRead(m);
    const all = out.tracks.flatMap((_, i) => eventsOf(out, i));
    check(
        "gm span: no GM System On left",
        all.every((e) => !e.startsWith("syx 7e 7f 09 01")),
        all.join(", ")
    );
    checkPlays("gm span", m, out);
    // At offset 0 a GM span before a GS reset stays GM
    const zero = writeAndRead(m, 0);
    check(
        "gm span: kept at offset 0",
        zero.tracks.some((t) =>
            t.events.some(
                (e) =>
                    e.statusByte === 0xf0 &&
                    e.data[0] === 0x7e &&
                    e.data[3] === 0x01
            )
        )
    );
}

// A pending bank select a note's program change relies on is used, a later program change gets its own
{
    const m = new MIDIBuilder({ name: "pending bank", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.controllerChange(1, 1, 0, MIDIControllers.bankSelect, 8);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.programChange(480, 1, 0, 0);
    m.noteOn(490, 1, 0, 60, 100);
    m.noteOff(600, 1, 0, 60);
    checkPlays("pending bank", m, writeAndRead(m, 8));
}

// XG drums from a part mode that fall back to a GS kit keep the drum bank (part 3 shares channel 3 with part 4)
{
    const kitOnly = makeBank("", [
        [0, 0, 0, false],
        [0, 0, 0, true]
    ]);
    const m = new MIDIBuilder({ name: "xg part mode fallback", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x04, 0x04, [0x03]));
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x02]));
    m.noteOn(20, 1, 3, 60, 100);
    m.noteOff(100, 1, 3, 60);
    const out = writeAndRead(m, 1, kitOnly, kitOnly.writeSF2());
    const events = eventsOf(out, 1);
    // After the part mode nothing sets another bank on part 3
    const afterPartMode = events.slice(
        events.indexOf("syx 43 10 4c 08 03 07 02 f7") + 1
    );
    check(
        "xg part mode fallback: part 3 keeps its drum bank",
        afterPartMode.every(
            (e) =>
                !e.startsWith("syx 43 10 4c 08 03 01") &&
                !e.startsWith("cc0 ch3")
        ),
        events.join(", ")
    );
}

// A target a data byte can't hold (a bank LSB of 200 in the sound bank) is not written
{
    const wideLSB = makeBank("", [[0, 200, 0, false]]);
    const m = new MIDIBuilder({ name: "wide lsb", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.programChange(5, 1, 0, 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    const out = writeAndRead(m, 1, wideLSB, bankBinary);
    const bytes = out.tracks.flatMap((t) =>
        t.events
            .filter((e) => e.statusByte >= 0x80 && e.statusByte <= 0xf0)
            .flatMap((e) =>
                [...e.data].filter((b, i, d) => i < d.length - 1 || b !== 0xf7)
            )
    );
    check(
        "wide lsb: no data byte above 127",
        bytes.every((b) => b <= 127),
        bytes.filter((b) => b > 127).join(", ")
    );
}

// The protected XG drum part refuses a melodic bank: the file's program change stays as it is
{
    const melodicOnly = makeBank("", [[0, 0, 0, false]]);
    const m = new MIDIBuilder({ name: "xg drum part refuses", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.programChange(10, 1, 9, 25);
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(100, 1, 9, 36);
    const out = writeAndRead(m, 1, melodicOnly, melodicOnly.writeSF2());
    const events = eventsOf(out, 1);
    check(
        "xg drum part refuses: PC 25 stays, no bank select on channel 10",
        events.includes("pc ch9=25") &&
            events.every((e) => !e.startsWith("cc0 ch9")),
        events.join(", ")
    );
}

// A file that ends in GM with notes before its GM System On gets a GS reset at the start too
{
    const m = new MIDIBuilder({ name: "late gm on", format: 1 });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(0, 1, 0, 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.noteOn(210, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    const out = writeAndRead(m);
    const gsReset = MIDIUtils.reset(0, "gs").data;
    const resets = out.tracks.flatMap((t) =>
        t.events.filter(
            (e) =>
                e.statusByte === 0xf0 &&
                e.data.length === gsReset.length &&
                e.data.every((b, i) => b === gsReset[i])
        )
    );
    check(
        "late gm on: a GS reset at tick 0 and one in place of the GM System On",
        resets.length === 2 &&
            resets.some((e) => e.ticks === 0) &&
            resets.some((e) => e.ticks === 200),
        resets.map((e) => e.ticks).join(", ")
    );
}

// GM receives GS messages too, so a GS Rx inside a GM span applies in the source and in the written file:
// It stays. Part 2 (channel 1) receives channel 0, so the program change and the note reach both parts
{
    const m = new MIDIBuilder({ name: "gm span sysex", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    const rx = MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]);
    m.systemExclusive(5, 1, rx);
    m.programChange(10, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = out.tracks.flatMap((_, i) => eventsOf(out, i));
    const rxEvent = `syx ${rx.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    check(
        "gm span sysex: the GS Rx stays",
        all.filter((e) => e === rxEvent).length === 1,
        all.join(", ")
    );
    checkPlays("gm span sysex", m, out);
}

// GM ignores NRPN data entries (Rx.NRPN is off), the GS file would read them. Every part that receives them
// Ignores them, so they go and the RPN ones stay, no Rx.NRPN OFF goes in
{
    const m = new MIDIBuilder({ name: "gm span nrpn", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    // NRPN vibrato rate (01 08) = 100
    m.controllerChange(2, 1, 0, MIDIControllers.nonRegisteredParameterMSB, 1);
    m.controllerChange(2, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.controllerChange(2, 1, 0, MIDIControllers.dataEntryMSB, 100);
    // RPN pitch wheel range = 12
    m.controllerChange(3, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    m.controllerChange(3, 1, 0, MIDIControllers.registeredParameterLSB, 0);
    m.controllerChange(3, 1, 0, MIDIControllers.dataEntryMSB, 12);
    // NRPN selected again, then only the RPN MSB: the RPN is selected again
    m.controllerChange(4, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.controllerChange(4, 1, 0, MIDIControllers.dataEntryMSB, 90);
    m.controllerChange(5, 1, 0, MIDIControllers.registeredParameterMSB, 0);
    m.controllerChange(5, 1, 0, MIDIControllers.dataEntryMSB, 7);
    m.programChange(10, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(210, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    const out = writeAndRead(m);
    const span = out.tracks[1].events
        .filter((e) => e.ticks < 200 && (e.statusByte & 0xf0) === 0xb0)
        .map((e) => describeEvent(e));
    const all = eventsOf(out, 1);
    check(
        "gm span nrpn: the NRPN data entries go, the RPN ones stay, no Rx.NRPN OFF",
        span.filter((e) => e.startsWith("cc6 ")).join(", ") ===
            "cc6 ch0=12, cc6 ch0=7" &&
            all.every((e) => !e.startsWith("syx 41 10 42 12 40 11 0a")),
        all.join(", ")
    );
    checkPlays("gm span nrpn", m, out);
}

// A GM span where part 1 turns its receive switches on and part 2 receives channel 0 with them off:
// Part 1 selects bank 8 and reads the NRPN in the source too, part 2 ignores both.
// The parts disagree, so the data entries stay and only part 2 gets Rx.NRPN OFF (once). The parts get their own banks
{
    const m = new MIDIBuilder({ name: "gm span switches", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x11, 0x23, [1]));
    m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x11, 0x0a, [1]));
    m.systemExclusive(1, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(2, 1, 0, 0);
    // NRPN vibrato rate (01 08) = 100
    m.controllerChange(3, 1, 0, MIDIControllers.nonRegisteredParameterMSB, 1);
    m.controllerChange(3, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.controllerChange(3, 1, 0, MIDIControllers.dataEntryMSB, 100);
    m.controllerChange(4, 1, 0, MIDIControllers.dataEntryMSB, 110);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = eventsOf(out, 1);
    const off = (part: number) =>
        `syx ${MIDIUtils.gs(0x40, part, 0x0a, [0])
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ")}`;
    check(
        "gm span switches: the data entries stay, Rx.NRPN OFF for part 2 only, once, before the first one",
        all.filter((e) => e === off(0x12)).length === 1 &&
            !all.includes(off(0x11)) &&
            all.indexOf(off(0x12)) === all.indexOf("cc6 ch0=100") - 1 &&
            all.includes("cc6 ch0=110"),
        all.join(", ")
    );
    checkPlays("gm span switches", m, out);
}

// A GM span where a data entry reaches two parts: part 1 with an NRPN selected (ignored, Rx.NRPN is off),
// Part 2 with an RPN selected (the pitch bend range, received). The data entry stays for part 2,
// Only part 1 gets Rx.NRPN OFF
{
    const m = new MIDIBuilder({ name: "gm span rpn and nrpn", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    // NRPN vibrato rate (01 08) on part 1, RPN 0 (pitch bend range) on part 2
    m.controllerChange(1, 1, 0, MIDIControllers.nonRegisteredParameterMSB, 1);
    m.controllerChange(1, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.controllerChange(1, 1, 1, MIDIControllers.registeredParameterMSB, 0);
    m.controllerChange(1, 1, 1, MIDIControllers.registeredParameterLSB, 0);
    // Part 2 receives channel 0 too
    m.systemExclusive(2, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00]));
    m.controllerChange(3, 1, 0, MIDIControllers.dataEntryMSB, 12);
    m.programChange(4, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = eventsOf(out, 1);
    const off = (part: number) =>
        `syx ${MIDIUtils.gs(0x40, part, 0x0a, [0])
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ")}`;
    check(
        "gm span rpn and nrpn: the data entry stays, Rx.NRPN OFF for part 1 only",
        all.includes("cc6 ch0=12") &&
            all.filter((e) => e === off(0x11)).length === 1 &&
            !all.includes(off(0x12)),
        all.join(", ")
    );
    checkPlays("gm span rpn and nrpn", m, out);
}

// A part with Rcv BANK SELECT off: its XG bank select SysEx is written directly, a channel CC 0 would be blocked,
// So the SysEx is not turned into channel messages. The bank of such a part stays as the file has it (a known limit)
{
    const m = new MIDIBuilder({ name: "sysex bank switch off", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(1, 1, MIDIUtils.xg(0x08, 0x00, 0x40, [0]));
    m.systemExclusive(2, 1, MIDIUtils.xg(0x08, 0x00, 0x01, [8]));
    m.programChange(3, 1, 0, 0);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const all = eventsOf(writeAndRead(m), 1);
    check(
        "sysex bank switch off: the XG bank select SysEx stays a SysEx",
        all.includes("syx 43 10 4c 08 00 01 08 f7") &&
            all.every((e) => !e.startsWith("cc0 ")),
        all.join(", ")
    );
}

// Writing the RMIDI twice on the same file: the second write starts from the first one's offset
{
    const m = new MIDIBuilder({ name: "write twice", format: 1 });
    m.addTrack("A", 0);
    m.controllerChange(0, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(0, 1, 0, 0);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const mid = parse(m);
    const first = BasicMIDI.fromArrayBuffer(
        mid.writeRMIDI(bankBinary, { soundBank: bank, bankOffset: 1 })
    );
    const second = BasicMIDI.fromArrayBuffer(
        mid.writeRMIDI(bankBinary, { soundBank: bank, bankOffset: 1 })
    );
    const a = playedPresets(first, decoy).join(", ");
    const b = playedPresets(second, decoy).join(", ");
    check(
        "write twice: the second output plays like the first",
        a === b,
        `${a} / ${b}`
    );
}

// Part System Exclusives that go in use the file's own GS device ID
{
    const m = new MIDIBuilder({ name: "device id", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00], 0x11));
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x00], 0x11));
    m.programChange(10, 1, 0, 16);
    m.systemExclusive(15, 1, MIDIUtils.gs(0x40, 0x12, 0x15, [1], 0x11));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const inserted = eventsOf(out, 1).filter(
        (e) => e.startsWith("syx 41 ") && e.includes(" 42 12 40 12 00 ")
    );
    check(
        "device id: the inserted tone number uses device 11",
        inserted.length > 0 &&
            inserted.every((e) => e.startsWith("syx 41 11 ")),
        eventsOf(out, 1).join(", ")
    );
    checkPlays("device id", m, out);
}

// An XG part mode change keeps the program the written file holds: drums to melodic after the program change
// Became a fallback kit's program 0, so the melodic part needs its own program again
{
    const patches: [number, number, number, boolean][] = [
        [0, 0, 0, false],
        [0, 0, 25, false],
        [127, 0, 0, false]
    ];
    const embedded = makeBank("", patches);
    const m = new MIDIBuilder({ name: "xg part mode program", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
    m.programChange(5, 1, 3, 25);
    m.noteOn(10, 1, 3, 60, 100);
    m.noteOff(100, 1, 3, 60);
    m.systemExclusive(200, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x00]));
    m.noteOn(210, 1, 3, 60, 100);
    m.noteOff(300, 1, 3, 60);
    checkPlays(
        "xg part mode program",
        m,
        writeAndRead(m, 0, embedded, embedded.writeSF2()),
        embedded,
        makeBank("decoy ", patches)
    );
}

// Voice messages before the first reset (an XG reset here) get a GS reset at the start when there is a bank offset
{
    const m = new MIDIBuilder({ name: "voice before reset", format: 1 });
    m.addTrack("A", 0);
    m.programChange(0, 1, 0, 16);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.noteOn(210, 1, 0, 60, 100);
    m.noteOff(300, 1, 0, 60);
    const out = writeAndRead(m);
    const gsReset = MIDIUtils.reset(0, "gs").data;
    const first = out.tracks.flatMap((t) =>
        t.events.filter(
            (e) =>
                e.ticks === 0 &&
                e.statusByte === 0xf0 &&
                e.data.length === gsReset.length &&
                e.data.every((b, i) => b === gsReset[i])
        )
    );
    check("voice before reset: a GS reset at tick 0", first.length === 1);
    checkPlays("voice before reset", m, out);
}

// A drum edit right after a reset: the corrected selection goes right after the reset, before the edit,
// So the program change doesn't reset the drum parameters
{
    const m = new MIDIBuilder({ name: "drum edit after reset", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    // NRPN drum pan (1C) of key 36
    m.controllerChange(
        5,
        1,
        9,
        MIDIControllers.nonRegisteredParameterMSB,
        0x1c
    );
    m.controllerChange(5, 1, 9, MIDIControllers.nonRegisteredParameterLSB, 36);
    m.controllerChange(5, 1, 9, MIDIControllers.dataEntryMSB, 100);
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(100, 1, 9, 36);
    checkPlays("drum edit after reset", m, writeAndRead(m));
}

// The same with a GS drum setup System Exclusive (map 1, pan of key 36)
{
    const m = new MIDIBuilder({ name: "drum setup after reset", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(100, 1, 9, 36);
    checkPlays("drum setup after reset", m, writeAndRead(m));
}

// XG: a melodic part asks for the SFX kit bank (126), which makes it a drum setup part. The bank has no such kit,
// The melodic fallback's bank must not take the part out of its drum setup
{
    const m = new MIDIBuilder({ name: "xg kit class", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.controllerChange(5, 1, 1, MIDIControllers.bankSelect, 126);
    m.programChange(5, 1, 1, 0);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    const out = writeAndRead(m);
    const before = playedPresets(parse(m), bank, true).map((v) =>
        v.slice(v.search(/ (true|false) \{/))
    );
    const after = playedPresets(out, decoy, true).map((v) =>
        v.slice(v.search(/ (true|false) \{/))
    );
    check(
        "xg kit class: the part keeps its drum setup",
        before.join(", ") === after.join(", "),
        `expected ${before.join(", ")}, got ${after.join(", ")}`
    );
}

// A drum setup from port A reaches the drum part of port C, which port A can't address.
// The part gets its selection at the reset, on a track of its own port, so the drum setup still applies
{
    const m = new MIDIBuilder({ name: "unaddressable drum setup", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x41, 0x04, 36, [100]));
    m.noteOn(20, 2, 9, 36, 100);
    m.noteOff(100, 2, 9, 36);
    checkPlays("unaddressable drum setup", m, writeAndRead(m));
}

// The parts of a layered program change get part System Exclusives after it. Once part 16 has gone back to
// Port B, part 0's program change without a bank select must not rewrite them
{
    const m = new MIDIBuilder({ name: "layer then alone", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.systemExclusive(200, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
    m.programChange(300, 1, 0, 16);
    m.noteOn(310, 1, 0, 60, 100);
    m.noteOff(400, 1, 0, 60);
    checkPlays("layer then alone", m, writeAndRead(m));
}

// The note scan follows the same selections as the main walk: an XG part on a drum bank whose kit falls back
// To a melodic preset is not a drum part, so its part mode change selects program 0 (a selection point)
{
    const patches: [number, number, number, boolean][] = [
        [0, 0, 0, false],
        [0, 0, 16, false]
    ];
    const melodicOnly = makeBank("", patches);
    const m = new MIDIBuilder({ name: "scan selections", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.controllerChange(5, 1, 3, MIDIControllers.bankSelect, 127);
    m.programChange(5, 1, 3, 0);
    m.systemExclusive(10, 1, MIDIUtils.xg(0x08, 0x03, 0x07, [0x01]));
    m.systemExclusive(100, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.noteOn(120, 1, 3, 60, 100);
    m.noteOff(200, 1, 3, 60);
    checkPlays(
        "scan selections",
        m,
        writeAndRead(m, 1, melodicOnly, melodicOnly.writeSF2()),
        melodicOnly,
        makeBank("decoy ", patches)
    );
}

// A leading GS reset goes before a track name that comes after tick 0, so it stays at tick 0 first
{
    const m = new MIDIBuilder({ name: "late name", format: 0 });
    m.programChange(0, 0, 0, 16);
    m.noteOn(10, 0, 0, 60, 100);
    m.noteOff(100, 0, 0, 60);
    const mid = parse(m);
    // Move the track name after the start
    const nameEvent = mid.tracks[0].events.find((e) => e.statusByte === 0x03);
    if (nameEvent) nameEvent.ticks = 5;
    mid.tracks[0].events.sort((a, b) => a.ticks - b.ticks);
    mid.flush();
    const out = BasicMIDI.fromArrayBuffer(
        mid.writeRMIDI(bankBinary, { soundBank: bank, bankOffset: 1 })
    );
    const first = out.tracks[0].events[0];
    check(
        "late name: the GS reset is the first event, at tick 0",
        first.statusByte === 0xf0 && first.ticks === 0,
        `${first.statusByte.toString(16)} at ${first.ticks}`
    );
}

console.info(failed === 0 ? "\nAll passed." : `\n${failed} failed.`);
if (failed > 0) process.exit(1);
