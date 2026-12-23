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
    MIDIMessage,
    MIDIMessageTypes,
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

// Takes the MIDI Port events out of track A (track 1). A track with notes and no port event can't get one,
// The RMIDI writer can't put a selection for another port on it then
function dropPortEvents(m: MIDIBuilder) {
    const events = m.tracks[1].events;
    for (let i = events.length - 1; i >= 0; i--)
        if (events[i].statusByte === MIDIMessageTypes.midiPort)
            m.tracks[1].deleteEvent(i);
}

// The presets the notes play, as "part:preset" in playing order.
// With the state, also the part's drum flag, MIDI parameters, the sound controllers (70-79, where the NRPN part
// Parameters land) and the drum parameters of the key.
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
        const parameters = part.midiParameters;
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

// The events of track A (track 1) with its MIDI Port events, as "port N"
function eventsWithPortsOf(mid: BasicMIDI) {
    return mid.tracks[1].events
        .filter(
            (e) =>
                e.statusByte === MIDIMessageTypes.midiPort ||
                (e.statusByte >= 0x80 && e.statusByte <= 0xf0)
        )
        .map((e) =>
            e.statusByte === MIDIMessageTypes.midiPort
                ? `port ${e.data[0]}`
                : describeEvent(e)
        );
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

// XG MULTI PART bulk dumps from port B for part 1. The writer corrects the parameter change layout only.
// The dump with the program is written as its parameter changes with the corrected bank.
// The second MULTI PART block (08 01 30) has no bank or program, so it stays one message.
// At offset 0 nothing needs a correction and the dumps stay as they are
{
    // MULTI PART of part 1: the spec defaults, Rcv CHANNEL 1
    const multiPartData = [
        0x02, 0x00, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00, 0x40, 0x08, 0x00, 0x64,
        0x40, 0x40, 0x40, 0x00, 0x7f, 0x7f, 0x00, 0x28, 0x00, 0x40, 0x40, 0x40,
        0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0a, 0x00, 0x00, 0x42,
        0x40, 0x40, 0x00, 0x00, 0x00
    ];
    const bulk = (address: number[], data: number[]) => {
        const body = [0x00, data.length, ...address, ...data];
        const sum = body.reduce((a, b) => a + b, 0);
        return [0x43, 0x00, 0x4c, ...body, (0x80 - (sum & 0x7f)) & 0x7f, 0xf7];
    };
    const multiPart = bulk([0x08, 0x01, 0x00], multiPartData);
    const receive = bulk([0x08, 0x01, 0x30], new Array<number>(0x3f).fill(1));
    const describe = (bytes: number[]) =>
        `syx ${bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    const m = new MIDIBuilder({ name: "xg bulk dump bank", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 2, multiPart);
    m.systemExclusive(5, 2, receive);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    m.noteOn(20, 2, 3, 60, 100);
    m.noteOff(100, 2, 3, 60);
    const out = writeAndRead(m);
    const b = eventsOf(out, 2);
    check(
        "xg bulk dump bank: part 1's dump becomes parameter changes with the corrected bank",
        !b.includes(describe(multiPart)) &&
            b.includes("syx 43 10 4c 08 01 01 01 f7") &&
            b.includes("syx 43 10 4c 08 01 03 00 f7"),
        b.join(", ")
    );
    check(
        "xg bulk dump bank: the dump without a bank or program stays one message",
        b.includes(describe(receive)),
        b.join(", ")
    );
    checkPlays("xg bulk dump bank", m, out);
    const same = eventsOf(writeAndRead(m, 0), 2);
    check(
        "xg bulk dump bank: at offset 0 both dumps stay",
        same.includes(describe(multiPart)) && same.includes(describe(receive)),
        same.join(", ")
    );
}

// A one-port XG file with a MULTI PART dump for part 1 on the track of its notes. Part 1 is the only part on
// Channel 1, but the dump's messages never become channel messages. At offset 0 nothing needs a correction and the
// Dump is written back byte for byte. At offset 1 part 1's bank moves, so the dump is written as parameter changes
{
    const data = [
        0x02, 0x00, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00, 0x40, 0x08, 0x00, 0x64,
        0x40, 0x40, 0x40, 0x00, 0x7f, 0x7f, 0x00, 0x28, 0x00, 0x40, 0x40, 0x40,
        0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0a, 0x00, 0x00, 0x42,
        0x40, 0x40, 0x00, 0x00, 0x00
    ];
    const body = [0x00, data.length, 0x08, 0x01, 0x00, ...data];
    const sum = body.reduce((a, b) => a + b, 0);
    const multiPart = [
        0x43,
        0x00,
        0x4c,
        ...body,
        (0x80 - (sum & 0x7f)) & 0x7f,
        0xf7
    ];
    const dumpText = `syx ${multiPart.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    const m = new MIDIBuilder({ name: "xg bulk dump one port", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 1, multiPart);
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    const kept = eventsOf(writeAndRead(m, 0), 1);
    check(
        "xg bulk dump one port: at offset 0 the dump is written back as one event",
        kept.filter((e) => e.startsWith("syx 43")).length === 2 &&
            kept.includes(dumpText) &&
            kept.every((e) => !e.startsWith("cc") && !e.startsWith("pc")),
        kept.join(", ")
    );
    const out = writeAndRead(m);
    const moved = eventsOf(out, 1);
    check(
        "xg bulk dump one port: at offset 1 the dump is split with the corrected bank",
        !moved.includes(dumpText) &&
            moved.includes("syx 43 10 4c 08 01 01 01 f7"),
        moved.join(", ")
    );
    checkPlays("xg bulk dump one port", m, out);
}

// One-port XG files with dumps that hold part of the MULTI PART block, received like S-YXG50: one from 08 01 01
// (bank MSB to program) and a short one from 08 01 00 with a wrong byte count and checksum. At offset 0 each stays
// One event, at offset 1 it is split with the corrected bank
{
    const partial = (address: number, data: number[]) => [
        0x43,
        0x00,
        0x4c,
        0x00,
        0x7f,
        0x08,
        0x01,
        address,
        ...data,
        0x00,
        0xf7
    ];
    const dumps: [string, number[]][] = [
        ["mid-block", partial(0x01, [0x00, 0x00, 0x00, 0x01])],
        ["short", partial(0x00, [0x02, 0x00, 0x00, 0x00])]
    ];
    for (const [name, dump] of dumps) {
        const dumpText = `syx ${dump.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
        const m = new MIDIBuilder({ name: `xg ${name} dump`, format: 1 });
        m.addTrack("A", 0);
        m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
        m.systemExclusive(5, 1, dump);
        m.noteOn(20, 1, 1, 60, 100);
        m.noteOff(100, 1, 1, 60);
        const kept = eventsOf(writeAndRead(m, 0), 1);
        check(
            `xg ${name} dump: at offset 0 the dump is written back as one event`,
            kept.includes(dumpText),
            kept.join(", ")
        );
        const out = writeAndRead(m);
        const moved = eventsOf(out, 1);
        check(
            `xg ${name} dump: at offset 1 the dump is split with the corrected bank`,
            !moved.includes(dumpText) &&
                moved.includes("syx 43 10 4c 08 01 01 01 f7"),
            moved.join(", ")
        );
        checkPlays(`xg ${name} dump`, m, out);
    }
}

// A one-port GS file with a SYSTEM/PATCH packet that holds part 1's record (bank 8, program 0).
// The packet is on the track of the notes. At offset 0 it is written back byte for byte.
// At offset 1 part 1's bank moves, so the packet is written as its real time messages, which stay part SysEx
{
    const record = new Array<number>(0x38).fill(0x40);
    record[0x00] = 8;
    record[0x01] = 0;
    record[0x02] = 0xff;
    record[0x03] = 0xff;
    record[0x04] = 0x00;
    record[0x05] = 0x81;
    record[0x07] = 0x80;
    record[0x08] = 100;
    record[0x18] = 0x00;
    record[0x2b] = 0x00;
    record[0x37] = 0x00;
    // Part 1's record starts at decoded offset B8, nibble offset 170
    const nibbles = record.flatMap((b) => [b >> 4, b & 0x0f]);
    const sum = [0x48, 0x02, 0x70, ...nibbles].reduce((a, b) => a + b, 0);
    const packet = [
        0x41,
        0x10,
        0x42,
        0x12,
        0x48,
        0x02,
        0x70,
        ...nibbles,
        (0x80 - (sum & 0x7f)) & 0x7f,
        0xf7
    ];
    const packetText = `syx ${packet.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    const m = new MIDIBuilder({ name: "gs bulk dump one port", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, packet);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const kept = eventsOf(writeAndRead(m, 0), 1);
    check(
        "gs bulk dump one port: at offset 0 the packet is written back as one event",
        kept.filter((e) => e.startsWith("syx 41")).length === 2 &&
            kept.includes(packetText) &&
            kept.every((e) => !e.startsWith("cc") && !e.startsWith("pc")),
        kept.join(", ")
    );
    const out = writeAndRead(m);
    const moved = eventsOf(out, 1);
    check(
        "gs bulk dump one port: at offset 1 the packet is split with the corrected bank",
        !moved.includes(packetText) &&
            moved.some((e) =>
                e.startsWith("syx 41 10 42 12 40 11 00 09 00 ")
            ) &&
            moved.every((e) => !e.startsWith("cc") && !e.startsWith("pc")),
        moved.join(", ")
    );
    checkPlays("gs bulk dump one port", m, out);

    // The same packet with a wrong checksum, which a device drops. Its real time messages get wrong checksums too,
    // And the synth, which checks none, still plays the corrected bank
    const bad = [...packet];
    bad[bad.length - 2] = (bad[bad.length - 2] + 5) & 0x7f;
    const badMIDI = new MIDIBuilder({ name: "gs bad checksum", format: 1 });
    badMIDI.addTrack("A", 0);
    badMIDI.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    badMIDI.systemExclusive(5, 1, bad);
    badMIDI.noteOn(20, 1, 0, 60, 100);
    badMIDI.noteOff(100, 1, 0, 60);
    const badOut = writeAndRead(badMIDI);
    const split = badOut.tracks[1].events.filter(
        (e) => e.statusByte === 0xf0 && e.data[0] === 0x41 && e.data[5] !== 0
    );
    const checksumOK = (data: Uint8Array) => {
        let sum = 0;
        for (let i = 4; i < data.length - 1; i++) sum += data[i];
        return (sum & 0x7f) === 0;
    };
    check(
        "gs bulk dump with a wrong checksum: split, every message keeps a wrong checksum",
        split.length > 1 &&
            split.some((e) => e.data[5] === 0x11 && e.data[7] === 9) &&
            split.every((e) => !checksumOK(e.data)),
        eventsOf(badOut, 1).join(", ")
    );
    checkPlays("gs bulk dump with a wrong checksum", badMIDI, badOut);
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
// For a part without a channel on the track's port: block B from port B reaches parts 1 and 2 of port A.
// Both entries stay in the SysEx, each corrected, and the checksum follows (no channel program 16)
{
    const m = new MIDIBuilder({ name: "multi-entry", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x50, 0x11, 0x00, [8, 16]));
    m.systemExclusive(10, 2, MIDIUtils.gs(0x50, 0x12, 0x00, [0, 0]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(20, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    const out = writeAndRead(m);
    const events = [...eventsOf(out, 1), ...eventsOf(out, 2)];
    const tone1 = events.find((e) => e.startsWith("syx 41 10 42 12 50 11 00"));
    const tone2 = events.find((e) => e.startsWith("syx 41 10 42 12 50 12 00"));
    const sysex = out.tracks[2].events.filter((e) => e.statusByte === 0xf0);
    check(
        "multi-entry: both entries kept and corrected",
        tone1?.startsWith("syx 41 10 42 12 50 11 00 01 10 ") === true &&
            tone2?.startsWith("syx 41 10 42 12 50 12 00 01 00 ") === true &&
            events.every((e) => e !== "pc ch0=16"),
        events.join(", ")
    );
    check(
        "multi-entry: the GS checksums are valid",
        sysex.every((e) => e.data[0] !== 0x41 || isGSChecksumValid(e.data))
    );
    checkPlays("multi-entry", m, out);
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

// A part tone number that stays as it is (a GM span that stays GM at offset 0) is not rewritten: a message with two
// F7 bytes at the end keeps every byte, and a wrong checksum stays wrong
for (const variant of ["two F7", "bad checksum"]) {
    const m = new MIDIBuilder({
        name: `kept tone number ${variant}`,
        format: 1
    });
    m.addTrack("A", 0);
    const tone = MIDIUtils.gs(0x40, 0x11, 0x00, [1, 5]);
    if (variant === "two F7") tone.push(0xf7);
    else tone[tone.length - 2] ^= 0x01;
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.systemExclusive(5, 1, tone);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(50, 1, 0, 60);
    m.systemExclusive(100, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(110, 1, 0, 60, 100);
    m.noteOff(150, 1, 0, 60);
    const out = writeAndRead(m, 0);
    const written = out.tracks[1].events.find(
        (e) =>
            e.statusByte === 0xf0 &&
            e.data[4] === 0x40 &&
            e.data[5] === 0x11 &&
            e.data[6] === 0x00
    );
    check(
        `kept tone number ${variant}: the message keeps every byte`,
        written?.data.join(" ") === tone.join(" "),
        `${written?.data.join(" ")} against ${tone.join(" ")}`
    );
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

// XG drums from a part mode that fall back to a GS kit keep the drum bank
{
    const kitOnly = makeBank("", [
        [0, 0, 0, false],
        [0, 0, 0, true]
    ]);
    const m = new MIDIBuilder({ name: "xg part mode fallback", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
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

// GM receives GS messages too, so a GS part message inside a GM span applies in the source and in the written file:
// It stays. Part 1 (channel 0) gets a key shift of +5
{
    const m = new MIDIBuilder({ name: "gm span sysex", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    const keyShift = MIDIUtils.gs(0x40, 0x11, 0x16, [0x45]);
    m.systemExclusive(5, 1, keyShift);
    m.programChange(10, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = out.tracks.flatMap((_, i) => eventsOf(out, i));
    const keyShiftEvent = `syx ${keyShift.map((b) => b.toString(16).padStart(2, "0")).join(" ")}`;
    check(
        "gm span sysex: the GS key shift stays",
        all.filter((e) => e === keyShiftEvent).length === 1,
        all.join(", ")
    );
    checkPlays("gm span sysex", m, out);
}

// GM ignores NRPN data entries, the GS file would read them. So they go and the RPN ones stay,
// No receive switch message goes in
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
        "gm span nrpn: the NRPN data entries go, the RPN ones stay, no Rx.NRPN message",
        span.filter((e) => e.startsWith("cc6 ")).join(", ") ===
            "cc6 ch0=12, cc6 ch0=7" &&
            all.every((e) => !e.startsWith("syx 41 10 42 12 40 11 0a")),
        all.join(", ")
    );
    checkPlays("gm span nrpn", m, out);
}

// GM2 receives NRPN, so the data entries of a GM2 file stay
{
    const m = new MIDIBuilder({ name: "gm2 nrpn", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    // NRPN vibrato rate (01 08) = 100
    m.controllerChange(2, 1, 0, MIDIControllers.nonRegisteredParameterMSB, 1);
    m.controllerChange(2, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.controllerChange(2, 1, 0, MIDIControllers.dataEntryMSB, 100);
    m.programChange(10, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = eventsOf(out, 1);
    check(
        "gm2 nrpn: the NRPN data entry stays",
        all.includes("cc6 ch0=100"),
        all.join(", ")
    );
    checkPlays("gm2 nrpn", m, out);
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

// Part System Exclusives that go in use the file's own GS device ID: a part mode change from port B (block B)
// For part 2 of port A, whose selection then goes in from port B
{
    const m = new MIDIBuilder({ name: "device id", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00], 0x11));
    m.programChange(10, 1, 1, 16);
    m.systemExclusive(15, 2, MIDIUtils.gs(0x50, 0x12, 0x15, [1], 0x11));
    m.noteOn(20, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    m.noteOn(20, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    const out = writeAndRead(m);
    const inserted = eventsOf(out, 2).filter(
        (e) => e.startsWith("syx 41 ") && e.includes(" 42 12 50 12 00 ")
    );
    check(
        "device id: the inserted tone number uses device 11",
        inserted.length > 0 &&
            inserted.every((e) => e.startsWith("syx 41 11 ")),
        eventsOf(out, 2).join(", ")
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

// Rx moves part 2 (channel 1) to channel 0: a program change on channel 1 reaches no part, so it stays as the file
// Has it. A program change on channel 0 reaches parts 1 and 2, which need the same bank here, so it is corrected in place
{
    const m = new MIDIBuilder({ name: "follows rx", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    m.programChange(10, 1, 1, 16);
    m.programChange(11, 1, 0, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    const bank = events.indexOf("cc0 ch0=1");
    check(
        "follows rx: the program change of channel 0 gets the corrected bank before it",
        bank !== -1 && bank < events.indexOf("pc ch0=16"),
        events.join(", ")
    );
    check(
        "follows rx: the program change nobody receives stays as it is",
        events.includes("pc ch1=16") &&
            events.every((e) => !e.startsWith("cc0 ch1")),
        events.join(", ")
    );
    checkPlays("follows rx", m, out);
}

// A part with Rx OFF receives nothing: its program change is not corrected and its selection is not heard
{
    const m = new MIDIBuilder({ name: "rx off", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]));
    m.programChange(10, 1, 1, 16);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(30, 1, 1, 60, 100);
    m.noteOff(100, 1, 1, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    check(
        "rx off: nothing is added or corrected for the part",
        events.includes("pc ch1=16") &&
            events.every((e) => !e.startsWith("cc0 ch1")),
        events.join(", ")
    );
    checkPlays("rx off", m, out);
}

// A file that moves parts with Rx keeps its part System Exclusives: the reverb send of part 2 (channel 1, now
// Listening to channel 0) as CC 91 on channel 1 would reach no part
{
    const m = new MIDIBuilder({ name: "rx keeps sysex", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x12, 0x22, [100]));
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    check(
        "rx keeps sysex: the reverb send stays a part System Exclusive",
        events.some((e) => e.startsWith("syx 41 10 42 12 40 12 22 64 ")) &&
            events.every((e) => !e.startsWith("cc91 ")),
        events.join(", ")
    );
}

// The reset comes from port A, part 64 (channel 0 of port E, another group of 4 ports) is only reached later,
// When track B switches to port E. Its selection goes in right after the reset, between MIDI Port events for port E.
// When track A has notes and no port event, nothing can carry it there, so it waits for the first event that reaches
// The part and goes in on channel 0 right before that note. Track B plays a note on port A first, so track A
// Gets port A
for (const portLess of [false, true]) {
    const m = new MIDIBuilder({ name: "pending selection", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(1, 2, 3, 60, 100);
    m.noteOff(5, 2, 3, 60);
    m.addEvent(10, 2, MIDIMessageTypes.midiPort, [4]);
    m.noteOn(20, 2, 0, 60, 100);
    m.noteOff(100, 2, 0, 60);
    if (portLess) dropPortEvents(m);
    const out = writeAndRead(m);
    const a = eventsWithPortsOf(out).join(", ");
    const b = eventsOf(out, 2);
    const bank = b.indexOf("cc0 ch0=1");
    if (portLess)
        check(
            "pending selection port-less: the corrected bank goes in on track B before its note",
            out.midiChannelCount === 80 &&
                bank !== -1 &&
                bank < b.indexOf("on ch0") &&
                !a.includes("port"),
            `${out.midiChannelCount} channels: ${a} | ${b.join(", ")}`
        );
    else
        check(
            "pending selection: the corrected bank goes in on track A right after the reset, on port E",
            out.midiChannelCount === 80 &&
                /^port 0, syx 41 10 42 12 40 00 7f 00 41 f7, (cc0 ch\d+=1, pc ch\d+=0, )*port 4, cc0 ch0=1, pc ch0=0, port 0/.test(
                    a
                ) &&
                bank === -1,
            `${out.midiChannelCount} channels: ${a} | ${b.join(", ")}`
        );
    checkPlays(`pending selection ${portLess}`, m, out);
}

// The same with Rx and a track A without port events. Part 65 (channel 1 of port E) listens to its own channel 1,
// Or to channel 0 of port E as a drum part, which makes a layer with part 64. Part 65 gets its selection on channel 1
// Before the Rx message, where only it receives channel 1. Part 64 still waits at the note, and no channel reaches only
// It there, so its selection goes in as part System Exclusives from port E.
// Without the layer the channel selection stays
for (const layer of [false, true]) {
    const m = new MIDIBuilder({ name: "pending selection rx", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(10, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(1, 2, 3, 60, 100);
    m.noteOff(5, 2, 3, 60);
    m.addEvent(10, 2, MIDIMessageTypes.midiPort, [4]);
    if (layer) {
        m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
        m.systemExclusive(13, 2, MIDIUtils.gs(0x40, 0x12, 0x15, [1]));
    }
    m.noteOn(20, 2, 0, 60, 100);
    m.noteOff(100, 2, 0, 60);
    dropPortEvents(m);
    const out = writeAndRead(m);
    const events = eventsOf(out, 2);
    const note = events.indexOf("on ch0");
    if (layer)
        check(
            "pending selection rx layer: part tone numbers for both parts go in on track B before the note",
            events.some((e) =>
                e.startsWith("syx 41 10 42 12 40 11 00 01 00 ")
            ) &&
                events.some((e) =>
                    e.startsWith("syx 41 10 42 12 40 12 00 01 00 ")
                ) &&
                events.indexOf("cc0 ch1=1") <
                    events.findIndex((e) =>
                        e.startsWith("syx 41 10 42 12 40 12 02 00")
                    ) &&
                events.every((e) => !e.startsWith("cc0 ch0")),
            events.join(", ")
        );
    else
        check(
            "pending selection rx: the channel selection goes in on track B before the note",
            events.includes("cc0 ch0=1") && events.indexOf("cc0 ch0=1") < note,
            events.join(", ")
        );
    checkPlays(`pending selection rx ${layer}`, m, out);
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

// A program change two parts receive (part 16 by RX PORT) that needs different banks keeps the file's bank.
// Each part gets its corrected selection as a part System Exclusive after it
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
    check(
        "layer conflict: each part gets a part tone number after the program change",
        a.includes("syx 41 10 42 12 40 11 00 09 00") &&
            a.includes("syx 41 10 42 12 50 11 00 01 00") &&
            a.indexOf("pc ch0=0") < a.indexOf("syx 41 10 42 12 40 11 00 09 00"),
        a
    );
    checkPlays("layer conflict", m, out);
}

// Once part 16 has gone back to port B, part 0's program change without a bank select must not rewrite the
// Selections the layered one got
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
    const out = writeAndRead(m);
    // Part 2 has a channel of its own at the reset, so its selection goes on channel 1, before the Rx message
    const events = eventsOf(out, 1);
    const rxMessage = events.findIndex((e) =>
        e.startsWith("syx 41 10 42 12 40 12 02")
    );
    check(
        "rx layer after program: part 2 gets its selection on channel 1 before the Rx message",
        rxMessage !== -1 &&
            events.includes("cc0 ch1=1") &&
            events.indexOf("cc0 ch1=1") < rxMessage,
        events.join(", ")
    );
    checkPlays("rx layer after program", m, out);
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

// An XG layer: part 2 (channel 1) listens to channel 0 on the drum bank and part 1 is melodic. The program change
// On channel 0 needs a different bank for each, so the part that needs a new one gets it as part System Exclusives
{
    const m = new MIDIBuilder({ name: "xg layer conflict", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x01, 0x04, [0]));
    m.systemExclusive(6, 1, MIDIUtils.xg(0x08, 0x01, 0x01, [127]));
    m.programChange(21, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    const change = events.indexOf("pc ch0=0");
    check(
        "xg layer conflict: part 0 gets its bank as part System Exclusives after the program change",
        change !== -1 &&
            events.some(
                (e, i) => i > change && e.startsWith("syx 43 10 4c 08 00 01 01")
            ),
        events.join(", ")
    );
    checkPlays("xg layer conflict", m, out);
}

// A part on a port with no track that plays only through Rx: XG part 16 (port B) listens to channel 0 where part 0 is
// A drum part, so part 16 needs the bank. It is addressed from port A by its XG part number
{
    const m = new MIDIBuilder({ name: "silent port layer", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "xg").data]);
    m.systemExclusive(5, 1, MIDIUtils.xg(0x08, 0x10, 0x04, [0]));
    m.systemExclusive(6, 1, MIDIUtils.xg(0x08, 0x00, 0x01, [127]));
    m.programChange(21, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    const change = events.indexOf("pc ch0=0");
    check(
        "silent port layer: part 16 gets its bank as part System Exclusives after the program change",
        out.midiChannelCount === 32 &&
            change !== -1 &&
            events.some(
                (e, i) => i > change && e.startsWith("syx 43 10 4c 08 10 01 01")
            ),
        `${out.midiChannelCount}: ${events.join(", ")}`
    );
    checkPlays("silent port layer", m, out);
}

// The layered part can't be addressed from the port of the program change: part 32 (port C) listens to port A by
// RX PORT and is a drum part, port A has no block for port C. Its selection goes in right after the program change,
// As part System Exclusives from port C between two MIDI Port events
{
    const m = new MIDIBuilder({ name: "layer other port", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    // A note on port C so it counts as a port
    m.noteOn(40, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    const out = writeAndRead(m);
    const a = eventsWithPortsOf(out).join(", ");
    check(
        "layer other port: the part 32 selection goes on track A after the program change, on port C",
        /pc ch0=0, .*port 2, syx 41 10 42 12 40 11 00 01 00 [0-9a-f]{2} f7, port 0, on ch0/.test(
            a
        ),
        a
    );
    checkPlays("layer other port", m, out);
}

// A drum hit on channel 9 right after the program change, the notes on channel 0 come later.
// The selection of part 32 goes in between the program change and the drum hit
{
    const m = new MIDIBuilder({ name: "layer other port drum hit", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.noteOn(20, 1, 9, 36, 100);
    m.noteOff(25, 1, 9, 36);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(40, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    const out = writeAndRead(m);
    const a = eventsWithPortsOf(out).join(", ");
    check(
        "layer other port drum hit: the part 32 tone number goes on track A before the drum hit",
        /pc ch0=0, .*port 2, syx 41 10 42 12 40 11 00 01 00 [0-9a-f]{2} f7, port 0, on ch9/.test(
            a
        ),
        a
    );
    checkPlays("layer other port drum hit", m, out);
}

// Track B (port A) sends a program change at the same tick that reaches part 32 too. Part 32 gets its selection right
// After the program change of track A, on track A, and the later program change corrects it again.
// Nothing goes in on track C
{
    const m = new MIDIBuilder({
        name: "layer other port two changes",
        format: 1
    });
    m.addTrack("A", 0);
    m.addTrack("B", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 3, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 3, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.programChange(20, 2, 0, 16);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(40, 3, 5, 60, 100);
    m.noteOff(100, 3, 5, 60);
    const out = writeAndRead(m);
    const tones = out.tracks[3].events.filter(
        (e) =>
            e.statusByte === 0xf0 &&
            e.data[4] === 0x40 &&
            e.data[5] === 0x11 &&
            e.data[6] === 0x00
    );
    check(
        "layer other port two changes: no tone number on track C that the later program change would undo",
        tones.length === 0,
        [1, 2, 3].map((t) => eventsOf(out, t).join(", ")).join(" | ")
    );
    checkPlays("layer other port two changes", m, out);
}

// Track B (port A) changes part 2 at the same tick as the second reset of track A: it listens to channel 0 of port C
// After that. The selection of part 32 (channel 0 of port C) goes in on track A right after each reset, by channel
// Between MIDI Port events, before track B's messages make that channel reach part 2 too
{
    const m = new MIDIBuilder({ name: "inserted channel checked", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(10, 3, 0, 60, 100);
    m.noteOff(50, 3, 0, 60);
    m.systemExclusive(200, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(200, 2, MIDIUtils.gs(0x40, 0x12, 0x02, [0]));
    m.systemExclusive(200, 2, MIDIUtils.gs(0x00, 0x01, 0x01, [2]));
    m.noteOn(210, 3, 0, 60, 100);
    m.noteOff(300, 3, 0, 60);
    const out = writeAndRead(m);
    const a = eventsWithPortsOf(out).join(", ");
    const c = eventsOf(out, 3);
    check(
        "inserted channel checked: the part 32 selection goes in on track A after both resets, nothing on track C",
        a.split("port 2, cc0 ch0=1, pc ch0=0, port 0").length === 3 &&
            c.every((e) => !e.startsWith("cc0") && !e.startsWith("pc")),
        `${a} | ${c.join(", ")}`
    );
    checkPlays("inserted channel checked", m, out);
}

// A waiting selection whose part a System Exclusive moves with Rx: part 32 (port C) waits at the reset, as track A has
// Notes and no port event. Part 33 turns Rx OFF, then track C (now on port C) sets the Rx of part 32 to channel 1.
// The selection goes in right before that message on channel 0, which reaches only part 32 there, not on channel 1.
// Track C plays a note on port A first, so track A gets port A
{
    const m = new MIDIBuilder({ name: "waiting selection moved", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.noteOn(1, 2, 3, 60, 100);
    m.noteOff(5, 2, 3, 60);
    m.addEvent(10, 2, MIDIMessageTypes.midiPort, [2]);
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]));
    m.systemExclusive(14, 2, MIDIUtils.gs(0x40, 0x11, 0x02, [1]));
    m.noteOn(20, 2, 1, 60, 100);
    m.noteOff(100, 2, 1, 60);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    dropPortEvents(m);
    const out = writeAndRead(m);
    const c = eventsOf(out, 2);
    const rx = c.findIndex((e) => e.startsWith("syx 41 10 42 12 40 11 02 01"));
    const bank = c.indexOf("cc0 ch0=1");
    check(
        "waiting selection moved: a channel 0 selection before the Rx message, none on channel 1",
        rx !== -1 &&
            bank !== -1 &&
            bank < rx &&
            c.every((e) => !e.startsWith("cc0 ch1")),
        c.join(", ")
    );
    checkPlays("waiting selection moved", m, out);
}

// A layered part that port A can't address: part 32 (port C) listens to port A, and a note on channel 0 at the same
// Tick as the program change (or later) reaches it. Its selection goes in on track A between the program change and
// That note, wrapped in MIDI Port events. When track A has notes and no port event, nothing can carry it there, so it
// Waits and goes in before the first later event of port C that reaches the part (a part volume at tick 100).
// Track D plays a note on port A, so track A gets port A then
for (const portLess of [false, true])
    for (const sameTick of [true, false]) {
        const m = new MIDIBuilder({ name: "waiting layer", format: 1 });
        m.addTrack("A", 0);
        m.addTrack("C", 2);
        m.addTrack("D", 0);
        m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
        m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
        m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
        m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
        m.programChange(20, 1, 0, 0);
        m.noteOn(sameTick ? 20 : 30, 1, 0, 60, 100);
        m.noteOff(60, 1, 0, 60);
        m.noteOn(40, 1, 0, 60, 100);
        m.noteOff(60, 1, 0, 60);
        m.systemExclusive(100, 2, MIDIUtils.gs(0x40, 0x11, 0x19, [90]));
        m.noteOn(110, 2, 5, 60, 100);
        m.noteOff(150, 2, 5, 60);
        m.noteOn(1, 3, 3, 60, 100);
        m.noteOff(5, 3, 3, 60);
        if (portLess) dropPortEvents(m);
        const out = writeAndRead(m);
        const name = `waiting layer ${portLess ? "port-less " : ""}${sameTick}`;
        if (portLess) {
            const tone = out.tracks[2].events.find(
                (e) =>
                    e.statusByte === 0xf0 &&
                    e.data.length > 8 &&
                    e.data[5] === 0x11 &&
                    e.data[6] === 0x00 &&
                    e.data[4] === 0x40
            );
            check(
                `${name}: the part tone number of part 32 goes in on track C at tick 100`,
                tone?.ticks === 100,
                String(tone?.ticks)
            );
        } else {
            const a = eventsWithPortsOf(out).join(", ");
            check(
                `${name}: the part tone number of part 32 goes in on track A before the note`,
                /pc ch0=0, .*port 2, syx 41 10 42 12 40 11 00 01 00 [0-9a-f]{2} f7, port 0, on ch0/.test(
                    a
                ),
                a
            );
            checkPlays(name, m, out);
        }
    }

// Track B (port B, between tracks A and C) switches to port A at the tick of the layered program change and plays a
// Note on channel 0 there, which reaches part 32 (listening to port A by RX PORT). The selection of part 32 must come
// Before that note, so it goes in on track A right after the program change, as part System Exclusives from port C
// Between two MIDI Port events
{
    const m = new MIDIBuilder({ name: "layer port change between", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 3, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 3, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.addEvent(20, 2, MIDIMessageTypes.midiPort, [0]);
    m.noteOn(20, 2, 0, 60, 100);
    m.noteOff(60, 2, 0, 60);
    m.noteOn(40, 3, 5, 60, 100);
    m.noteOff(100, 3, 5, 60);
    const out = writeAndRead(m);
    const a = eventsWithPortsOf(out).join(", ");
    check(
        "layer port change between: the part 32 tone number goes in on track A right after the program change, on port C",
        /pc ch0=0, .*port 2, syx 41 10 42 12 40 11 00 01 00 [0-9a-f]{2} f7, port 0$/.test(
            a
        ),
        a
    );
    checkPlays("layer port change between", m, out);
}

// A GS reset on track B at the tick of the layered program change resets part 32 (Rx, drum map and patch).
// Track B switches from port B to port C first, so part 32 gets its selection after the reset on track B by channel.
// That selection must be the last one part 32 gets, the one for the program change comes before it
{
    const patches: [number, number, number, boolean][] = [
        ...DEFAULT_PATCHES,
        [8, 0, 16, false]
    ];
    const embedded = makeBank("", patches);
    const m = new MIDIBuilder({ name: "layer reset between", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.addTrack("C", 2);
    m.addEvent(20, 2, MIDIMessageTypes.midiPort, [2]);
    m.systemExclusive(20, 2, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 3, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 3, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 16);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(40, 3, 0, 60, 100);
    m.noteOff(100, 3, 0, 60);
    const source = parse(m);
    const bytes = source.writeRMIDI(embedded.writeSF2(), {
        soundBank: embedded,
        bankOffset: OFFSET
    });
    const before = playedPresets(parse(m), embedded);
    const after = playedPresets(
        BasicMIDI.fromArrayBuffer(bytes),
        makeBank("decoy ", patches)
    );
    check(
        "layer reset between: plays the same presets from the embedded bank",
        before.join(", ") === after.join(", "),
        `expected [${before.join(", ")}], got [${after.join(", ")}]`
    );
}

// A drum setup at the tick of the layered program change that doesn't reach part 32 (map 2, part 32 uses map 1)
// Doesn't hold its selection back, so the next notes of port A play part 32 with its kit
{
    const m = new MIDIBuilder({ name: "layer other map setup", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("C", 2);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(10, 2, MIDIUtils.gs(0x00, 0x01, 0x21, [0]));
    m.systemExclusive(12, 2, MIDIUtils.gs(0x40, 0x11, 0x15, [1]));
    m.controllerChange(20, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 0);
    m.systemExclusive(20, 1, MIDIUtils.gs(0x41, 0x14, 36, [100]));
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.noteOn(40, 2, 5, 60, 100);
    m.noteOff(100, 2, 5, 60);
    checkPlays("layer other map setup", m, writeAndRead(m));
}

// In a GM span that becomes GS the data entry is ignored by every part, also by a part that only has the default
// Null RPN selected. Part 0 selected an NRPN, Rx makes part 2 listen to channel 0
{
    const m = new MIDIBuilder({ name: "gm span null rpn", format: 1 });
    m.addTrack("A", 0);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.controllerChange(1, 1, 0, MIDIControllers.nonRegisteredParameterMSB, 1);
    m.controllerChange(1, 1, 0, MIDIControllers.nonRegisteredParameterLSB, 8);
    m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x13, 0x02, [0]));
    m.controllerChange(10, 1, 0, MIDIControllers.dataEntryMSB, 100);
    m.noteOn(20, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const events = eventsOf(out, 1);
    check(
        "gm span null rpn: the data entry GM ignored is removed",
        events.every((e) => !e.startsWith("cc6 ")),
        events.join(", ")
    );
    checkPlays("gm span null rpn", m, out);
}

// A shared bank select: channel 0 reaches parts 0 and 16 (RX PORT), then part 16 goes back to port B
// And a program change on channel 0 reaches only part 0. The bank select stays for part 16, part 0 gets its own.
// Part 16 then edits the shared one (it holds it alone now) and needs no bank select of its own on track B
{
    const m = new MIDIBuilder({ name: "shared bank select", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.systemExclusive(1, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
    m.systemExclusive(3, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [1]));
    m.programChange(20, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    m.programChange(110, 2, 0, 16);
    m.noteOn(120, 2, 0, 60, 100);
    m.noteOff(200, 2, 0, 60);
    const out = writeAndRead(m);
    const a = eventsOf(out, 1);
    const b = eventsOf(out, 2);
    check(
        "shared bank select: part 0 gets its own bank select, part 16 changes the shared one",
        a.filter((e) => e === "cc0 ch0=9").length === 1 &&
            a.includes("cc0 ch0=1") &&
            b.every((e) => !e.startsWith("cc0 ")),
        `${a.join(", ")} | ${b.join(", ")}`
    );
    checkPlays("shared bank select", m, out);
}

// The other direction: part 16 joins channel 0 after the bank select, so it doesn't hold it
{
    const m = new MIDIBuilder({ name: "shared bank select later", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
    m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
    m.systemExclusive(3, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.programChange(20, 1, 0, 0);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    checkPlays("shared bank select later", m, writeAndRead(m));
}

// A GM span that becomes GS with a layer: the GM ignored bank select and the program change reach two parts
{
    const m = new MIDIBuilder({ name: "gm span layer", format: 1 });
    m.addTrack("A", 0);
    m.addTrack("B", 1);
    m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gm").data]);
    m.systemExclusive(1, 2, MIDIUtils.gs(0x00, 0x01, 0x11, [0]));
    m.controllerChange(2, 1, 0, MIDIControllers.bankSelect, 8);
    m.programChange(20, 1, 0, 16);
    m.noteOn(30, 1, 0, 60, 100);
    m.noteOff(100, 1, 0, 60);
    const out = writeAndRead(m);
    const all = out.tracks.flatMap((_, i) => eventsOf(out, i));
    check(
        "gm span layer: no GM System On left",
        all.every((e) => !e.startsWith("syx 7e 7f 09 01")),
        all.join(", ")
    );
    checkPlays("gm span layer", m, out);
}

// The TONE MAP-0 NUMBER (40 4x 01) picks the map of bank LSB 0. The writer selects the embedded preset by its own bank
// LSB, so a map left in the file would send that selection to another map of the main bank.
// The map comes as a single message, between program changes and inside a part dump packet
{
    const patches: typeof DEFAULT_PATCHES = [
        [0, 0, 0, false],
        [0, 0, 33, false],
        [0, 0, 0, true]
    ];
    const embedded = makeBank("", patches);
    const embeddedBinary = embedded.writeSF2();
    const main = makeBank("decoy ", [
        ...patches,
        [0, 1, 0, false],
        [0, 1, 33, false],
        [1, 1, 33, false],
        [0, 1, 0, true]
    ]);
    const forms: [string, (m: MIDIBuilder) => void][] = [
        [
            "single message",
            (m) => {
                m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
                m.programChange(10, 1, 0, 33);
            }
        ],
        [
            "message before a second program change",
            (m) => {
                m.programChange(5, 1, 0, 0);
                m.systemExclusive(6, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
                m.programChange(10, 1, 0, 33);
            }
        ],
        [
            "message with a bank LSB of the file",
            (m) => {
                m.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
                m.controllerChange(6, 1, 0, MIDIControllers.bankSelectLSB, 2);
                m.programChange(10, 1, 0, 33);
            }
        ],
        [
            "part extension packet",
            (m) => {
                // Part 1's extension record starts at decoded offset 7A8, its second byte is the map
                const offset = 0x7_a9 * 2;
                m.systemExclusive(
                    5,
                    1,
                    MIDIUtils.gs(0x48, offset >> 7, offset & 0x7f, [0, 1])
                );
                m.programChange(10, 1, 0, 33);
            }
        ]
    ];
    for (const [name, add] of forms)
        for (const offset of [0, 1]) {
            const m = new MIDIBuilder({ name: "tone map", format: 1 });
            m.addTrack("A", 0);
            m.systemExclusive(0, 1, [...MIDIUtils.reset(0, "gs").data]);
            add(m);
            m.noteOn(20, 1, 0, 60, 100);
            m.noteOff(100, 1, 0, 60);
            const out = writeAndRead(m, offset, embedded, embeddedBinary);
            const played = playedPresets(out, main);
            check(
                `tone map, ${name}, offset ${offset}: plays the embedded preset`,
                played.join(", ") === "0:0:0:33",
                `${played.join(", ")} | ${eventsOf(out, 1).join(", ")}`
            );
        }
}

// A TONE MAP-0 NUMBER in a GM section that is followed by another reset. GM ignores the bank selects of a corrected
// Selection, so the section becomes GS at offset 0 too. A reset keeps the map in effect
{
    type Patches = typeof DEFAULT_PATCHES;
    const patches: Patches = [
        [0, 0, 0, false],
        [0, 0, 5, false],
        [0, 0, 0, true]
    ];
    const maps: Patches = [
        [0, 3, 0, false],
        [0, 3, 5, false]
    ];
    const main = makeBank("decoy ", [...patches, ...maps]);
    const reset = (system: "gm" | "gs") => [...MIDIUtils.reset(0, system).data];
    // Map 3 for the first part of the port
    const toneMap = (deviceID = 0x10) =>
        MIDIUtils.gs(0x40, 0x41, 0x01, [3], deviceID);
    const note = (
        m: MIDIBuilder,
        ticks: number,
        track: number,
        channel: number
    ) => {
        m.noteOn(ticks, track, channel, 60, 100);
        m.noteOff(ticks + 50, track, channel, 60);
    };
    const songs: [string, () => MIDIBuilder][] = [
        ...[0x10, 0x90].flatMap((deviceID): typeof songs =>
            [false, true].map((selects) => [
                `device ${deviceID}, ${selects ? "a program change" : "the program of the reset"} after it`,
                () => {
                    const m = new MIDIBuilder({ name: "gm map", format: 1 });
                    m.addTrack("A", 0);
                    m.systemExclusive(0, 1, reset("gm"));
                    m.systemExclusive(5, 1, toneMap(deviceID));
                    m.programChange(10, 1, 0, 5);
                    note(m, 20, 1, 0);
                    m.systemExclusive(200, 1, reset("gs"));
                    if (selects) m.programChange(210, 1, 0, 0);
                    note(m, 220, 1, 0);
                    return m;
                }
            ])
        ),
        [
            "the map comes from a GS section before it",
            () => {
                const m = new MIDIBuilder({ name: "gs map", format: 1 });
                m.addTrack("A", 0);
                m.systemExclusive(0, 1, reset("gs"));
                m.systemExclusive(5, 1, toneMap());
                m.programChange(10, 1, 0, 5);
                note(m, 20, 1, 0);
                m.systemExclusive(100, 1, reset("gm"));
                m.programChange(110, 1, 0, 5);
                note(m, 120, 1, 0);
                m.systemExclusive(200, 1, reset("gs"));
                m.programChange(210, 1, 0, 5);
                note(m, 220, 1, 0);
                return m;
            }
        ],
        [
            "a part of port C, the resets on a track without a port",
            () => {
                const m = new MIDIBuilder({ name: "port map", format: 1 });
                m.addTrack("A", 0);
                m.addTrack("B", 1);
                m.addTrack("C", 2);
                m.systemExclusive(0, 1, reset("gm"));
                note(m, 20, 1, 1);
                note(m, 20, 2, 1);
                m.systemExclusive(5, 3, toneMap());
                m.programChange(10, 3, 0, 5);
                note(m, 20, 3, 0);
                m.systemExclusive(200, 1, reset("gs"));
                m.programChange(210, 3, 0, 5);
                note(m, 220, 3, 0);
                m.flush();
                dropPortEvents(m);
                return m;
            }
        ]
    ];
    for (const [name, song] of songs)
        for (const hasMaps of [true, false]) {
            const embedded = makeBank(
                "",
                hasMaps ? [...patches, ...maps] : patches
            );
            let played: string[];
            const before = playedPresets(parse(song()), embedded);
            try {
                // Only SFe keeps the bank LSB
                played = playedPresets(
                    writeAndRead(song(), 0, embedded, embedded.writeSFe()),
                    main
                );
            } catch (error) {
                played = [String(error)];
            }
            check(
                `tone map in a GM section, ${name}, ${hasMaps ? "with" : "without"} presets on that map: ` +
                    "plays the same presets",
                before.some((preset) => preset.includes("0:3:")) === hasMaps &&
                    before.join(", ") === played.join(", "),
                `expected [${before.join(", ")}], got [${played.join(", ")}]`
            );
        }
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
