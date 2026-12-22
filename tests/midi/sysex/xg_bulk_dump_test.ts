// Assertion tests for the XG bulk dumps (43 0n 4C bh bl ah am al data... sum).
// A dump gives the joined results of the parameter changes it stands for, from the same port.
// It is received like S-YXG50 does: no byte count or checksum check, any parameter of a block may start it.
// The data stops at the block end.
// A dump that doesn't start on a parameter, or one with a byte that can't be read, is one Other With Data.
// Nothing of such a dump applies.
// Usage: npx tsx tests/midi/sysex/xg_bulk_dump_test.ts
import {
    type AnalyzedMessage,
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import {
    splitXGBulkDump,
    XG_BULK_BLOCKS
} from "../../../src/midi/midi_tools/xg_bulk_dump";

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

// A dump without F0, with its checksum and F7
function dump(device: number, address: number[], data: number[]) {
    const body = [data.length >> 7, data.length & 0x7f, ...address, ...data];
    const sum = body.reduce((a, b) => a + b, 0);
    return [0x43, device, 0x4c, ...body, (0x80 - (sum & 0x7f)) & 0x7f, 0xf7];
}

// A parameter change without F0, with F7
const xg = (device: number, ...bytes: number[]) => [
    0x43,
    0x10 | device,
    0x4c,
    ...bytes,
    0xf7
];

const otherWithData = (results: AnalyzedMessage.SysEx[]) =>
    results.length === 1 && results[0].type === "Other With Data";

// MULTI PART of part 1 (08 01 00, 41 bytes): the spec defaults, with program 0x10 and volume 0x50
const MULTI_PART = [
    0x02, 0x00, 0x00, 0x10, 0x01, 0x01, 0x01, 0x00, 0x40, 0x08, 0x00, 0x50,
    0x40, 0x40, 0x40, 0x00, 0x7f, 0x7f, 0x00, 0x28, 0x00, 0x40, 0x40, 0x40,
    0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x0a, 0x00, 0x00, 0x42,
    0x40, 0x40, 0x00, 0x00, 0x00
];
const multiPartDump = (device = 0, data = MULTI_PART) =>
    dump(device, [0x08, 0x01, 0x00], data);

// The 40 single messages of the same values, the detune (09) takes two bytes.
// The part mode (07) comes first, because it sets the bank and program again
function multiPartSingles() {
    const singles = [xg(0, 0x08, 0x01, 0x07, MULTI_PART[7])];
    for (let a = 0; a < MULTI_PART.length; a++) {
        if (a === 0x07 || a === 0x0a) continue;
        const data =
            a === 0x09 ? [MULTI_PART[9], MULTI_PART[10]] : [MULTI_PART[a]];
        singles.push(xg(0, 0x08, 0x01, a, ...data));
    }
    return singles;
}

const joined = (singles: number[][], port: number) =>
    singles.flatMap((s) => MIDIUtils.analyzeSysEx(s, port));

// 1. MULTI PART dump: the results of the single messages, among them the program and the volume
{
    check("MULTI PART data is 41 bytes", MULTI_PART.length === 0x29);
    const results = MIDIUtils.analyzeSysEx(multiPartDump());
    const expected = joined(multiPartSingles(), 0);
    check(
        "MULTI PART dump: same results as the single messages",
        JSON.stringify(results) === JSON.stringify(expected),
        JSON.stringify(results)
    );
    check(
        "MULTI PART dump: no Other With Data",
        results.length > 0 && results.every((r) => r.type !== "Other With Data")
    );
    check(
        "MULTI PART dump: Program Change part 1 value 0x10",
        results.some(
            (r) =>
                r.type === "Program Change" && r.part === 1 && r.value === 0x10
        )
    );
    check(
        "MULTI PART dump: volume 0x50 on part 1",
        results.some(
            (r) =>
                r.type === "Controller Change" &&
                r.part === 1 &&
                r.controller === MIDIControllers.mainVolume &&
                r.value === 0x50
        )
    );
    check(
        "MULTI PART dump: the detune is one Ignored Param with both bytes",
        results.some(
            (r) =>
                r.type === "Ignored Param" &&
                r.parameter === "detune" &&
                JSON.stringify(r.data) === "[8,0]"
        )
    );
    // The split itself
    const split = splitXGBulkDump(multiPartDump(3));
    check(
        "split: 40 parameter changes with the device number",
        split?.length === 40 &&
            split.every((m) => m[1] === 0x13 && m.at(-1) === 0xf7),
        JSON.stringify(split)
    );
}

// 2. From other ports: the results equal the single messages from the same port.
// XG part numbers count from the group of 4 ports, port 4 starts the second group
{
    for (const port of [1, 2, 4, 5, -1]) {
        const results = MIDIUtils.analyzeSysEx(multiPartDump(), port);
        check(
            `port ${port}: same results as the single messages from it`,
            JSON.stringify(results) ===
                JSON.stringify(joined(multiPartSingles(), port)),
            JSON.stringify(results)
        );
    }
    const fromPort4 = MIDIUtils.analyzeSysEx(multiPartDump(), 4);
    check(
        "port 4: the program change reaches part 65",
        fromPort4.some((r) => r.type === "Program Change" && r.part === 65)
    );
}

// 3. SYSTEM dump: master tune, volume and transpose.
// The volume and the attenuator become one volume, the master volume lowered by the attenuator like the device plays it
{
    const data = [0x00, 0x04, 0x00, 0x00, 0x64, 0x10, 0x43];
    const results = MIDIUtils.analyzeSysEx(dump(0, [0x00, 0x00, 0x00], data));
    const expected: AnalyzedMessage.SysEx[] = [
        { type: "Global MIDI Param", parameter: "fineTune", value: 0 },
        {
            type: "Global MIDI Param",
            parameter: "volume",
            value: (0x64 / 127) * ((127 - 0x10) / 127)
        },
        { type: "Global MIDI Param", parameter: "keyShift", value: 3 }
    ];
    check(
        "SYSTEM dump: master tune, joined volume, transpose",
        JSON.stringify(results) === JSON.stringify(expected),
        JSON.stringify(results)
    );
    // Volume 0x40 with attenuator 0 plays at half volume, not at full volume
    const half = MIDIUtils.analyzeSysEx(
        dump(0, [0x00, 0x00, 0x00], [0x00, 0x04, 0x00, 0x00, 0x40, 0x00, 0x40])
    );
    const volumes = half.filter(
        (r) => r.type === "Global MIDI Param" && r.parameter === "volume"
    );
    check(
        "SYSTEM dump: volume 0x40 with attenuator 0 is one volume of 0x40",
        volumes.length === 1 &&
            volumes[0].type === "Global MIDI Param" &&
            volumes[0].value === 0x40 / 127,
        JSON.stringify(half)
    );
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(
        dump(0, [0x00, 0x00, 0x00], [0x00, 0x04, 0x00, 0x00, 0x40, 0x00, 0x40])
    );
    check(
        "SYSTEM dump: the synth plays volume 0x40",
        synth.midiParameters.volume === 0x40 / 127,
        String(synth.midiParameters.volume)
    );
    // A dump is never a reset, the tracker and the synth apply it
    const midi = new MIDIBuilder({ name: "system dump", format: 0 });
    midi.systemExclusive(0, 0, dump(0, [0x00, 0x00, 0x00], data));
    midi.flush();
    const tracker = new MIDIStateTracker(midi);
    midi.iterate((e, track) => {
        const result = tracker.process(e, track);
        if (e.statusByte === 0xf0)
            check(
                "SYSTEM dump: applied, not a reset",
                result.sysExAction === "apply",
                String(result.sysExAction)
            );
    });
}

// 4. Dumps S-YXG50 ignores: one Other With Data
{
    const cases: [string, number[]][] = [
        [
            "starts on the second byte of the detune",
            dump(0, [0x08, 0x01, 0x0a], MULTI_PART.slice(0x0a))
        ],
        [
            "starts on the variation type LSB",
            dump(0, [0x02, 0x01, 0x41], new Array<number>(0x20).fill(0x00))
        ],
        [
            "starts past the block's last address",
            dump(0, [0x08, 0x01, 0x29], [0x00, 0x00])
        ],
        [
            "address outside every block",
            dump(0, [0x01, 0x00, 0x00], new Array<number>(0x10).fill(0x20))
        ],
        ["no data, only the checksum", dump(0, [0x08, 0x01, 0x00], [])],
        ["no byte count", [0x43, 0x00, 0x4c, 0xf7]],
        ["cut in the address", [0x43, 0x00, 0x4c, 0x00, 0x29, 0x08, 0x01]]
    ];
    for (const [name, syx] of cases) {
        const results = MIDIUtils.analyzeSysEx(syx);
        check(
            `ignored, ${name}: Other With Data`,
            otherWithData(results),
            JSON.stringify(results)
        );
    }
}

// 4b. Dumps S-YXG50 receives although the count or the checksum is off, or the start is inside the block
{
    const good = multiPartDump();
    const expected = JSON.stringify(joined(multiPartSingles(), 0));
    const same = (name: string, syx: number[]) => {
        const results = MIDIUtils.analyzeSysEx(syx);
        check(
            `${name}: same results as the single messages`,
            JSON.stringify(results) === expected,
            JSON.stringify(results)
        );
    };
    same(
        "bad checksum",
        good.map((b, i) => (i === good.length - 2 ? (b + 1) & 0x7f : b))
    );
    same(
        "wrong byte count",
        good.map((b, i) => (i === 4 ? 0x05 : b))
    );
    same("no F7", good.slice(0, -1));
    // Bytes past the block end don't spill into the next block (08 01 30)
    const long = dump(0, [0x08, 0x01, 0x00], [...MULTI_PART, 0x11, 0x22]);
    same("data past the block end", long);
    // A start inside the block equals the single messages from there
    const fromVolume = MIDIUtils.analyzeSysEx(
        dump(0, [0x08, 0x01, 0x0b], MULTI_PART.slice(0x0b))
    );
    check(
        "start at the volume: same results as the single messages from there",
        JSON.stringify(fromVolume) ===
            JSON.stringify(
                joined(
                    multiPartSingles().filter((m) => m[5] >= 0x0b),
                    0
                )
            ),
        JSON.stringify(fromVolume)
    );
    // The end of the data cuts the detune (09 0A): the values before it are kept, the detune is left out
    const cut = splitXGBulkDump(
        dump(0, [0x08, 0x01, 0x00], MULTI_PART.slice(0, 0x0a))
    );
    check(
        "data cut in the detune: 00-08 kept, no detune",
        cut?.length === 9 && cut.at(-1)?.[5] === 0x08,
        JSON.stringify(cut)
    );
}

// 4c. Variation dump of 32 bytes (count 0x20): parameters 02 01 40-5F, 02 01 60 is not touched
{
    const variation = new Array<number>(0x20).fill(0x00);
    variation[0] = 0x41;
    const syx = dump(0, [0x02, 0x01, 0x40], variation);
    check("variation dump: count 0x20", syx[4] === 0x20);
    const split = splitXGBulkDump(syx);
    check(
        "variation dump of 32 bytes: 21 parameters up to 02 01 5F",
        split?.length === 21 &&
            split.at(-1)?.[5] === 0x5f &&
            split.every((m) => m[5] !== 0x60),
        JSON.stringify(split)
    );
    const results = MIDIUtils.analyzeSysEx(syx);
    check(
        "variation dump of 32 bytes: decoded",
        results.length > 0 &&
            results.every((r) => r.type !== "Other With Data"),
        JSON.stringify(results)
    );
    const singles = split?.map((m) => [...m]) ?? [];
    check(
        "variation dump of 32 bytes: same results as the single messages",
        JSON.stringify(results) === JSON.stringify(joined(singles, 0))
    );
}

// 4d. A drum setup split in two packets (30 1F 00 count 0E, then 30 1F 0E count 2) equals the 16 single messages
{
    const values = [
        0x40, 0x40, 0x79, 0x00, 0x40, 0x7f, 0x7f, 0x7f, 0x00, 0x00, 0x01, 0x40,
        0x40, 0x40, 0x40, 0x40
    ];
    const first = dump(0, [0x30, 0x1f, 0x00], values.slice(0, 0x0e));
    const second = dump(0, [0x30, 0x1f, 0x0e], values.slice(0x0e));
    const pair = [first, second].flatMap((m) => MIDIUtils.analyzeSysEx(m));
    const singles = joined(
        values.map((v, a) => xg(0, 0x30, 0x1f, a, v)),
        0
    );
    check(
        "drum setup pair: same results as the 16 single messages",
        pair.length === 16 && JSON.stringify(pair) === JSON.stringify(singles),
        JSON.stringify(pair)
    );
}

// 4e. SYSTEM dump from the attenuator: the attenuator and the transpose, like their single messages
{
    const results = MIDIUtils.analyzeSysEx(
        dump(0, [0x00, 0x00, 0x05], [0x10, 0x43])
    );
    check(
        "SYSTEM dump from 00 00 05: same results as the single messages",
        JSON.stringify(results) ===
            JSON.stringify(
                joined(
                    [
                        xg(0, 0x00, 0x00, 0x05, 0x10),
                        xg(0, 0x00, 0x00, 0x06, 0x43)
                    ],
                    0
                )
            ),
        JSON.stringify(results)
    );
    // From the master volume, the volume and the attenuator still become one volume
    const fromVolume = MIDIUtils.analyzeSysEx(
        dump(0, [0x00, 0x00, 0x04], [0x40, 0x00, 0x40])
    );
    const volumes = fromVolume.filter(
        (r) => r.type === "Global MIDI Param" && r.parameter === "volume"
    );
    check(
        "SYSTEM dump from 00 00 04: one volume of 0x40",
        volumes.length === 1 &&
            volumes[0].type === "Global MIDI Param" &&
            volumes[0].value === 0x40 / 127,
        JSON.stringify(fromVolume)
    );
}

// 5. A byte the analyzer can't read spoils the whole dump. Rcv CHANNEL 0x40 is not a channel.
// The program 0x10 next to it is not applied either. An A/D part above 63 has no single message either
{
    const data = [...MULTI_PART];
    data[0x04] = 0x40;
    const syx = multiPartDump(0, data);
    check(
        "Rcv CHANNEL 0x40 alone is Other With Data",
        otherWithData(MIDIUtils.analyzeSysEx(xg(0, 0x08, 0x01, 0x04, 0x40)))
    );
    check(
        "a dump with Rcv CHANNEL 0x40: Other With Data",
        otherWithData(MIDIUtils.analyzeSysEx(syx))
    );
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
    synth.systemExclusive(syx);
    check(
        "a dump with Rcv CHANNEL 0x40: the synth keeps program 0",
        synth.midiChannels[1].patch.program === 0,
        String(synth.midiChannels[1].patch.program)
    );
    const ad = new Array<number>(0x15).fill(0x00);
    check(
        "an A/D part dump for part 0x40: Other With Data",
        otherWithData(MIDIUtils.analyzeSysEx(dump(0, [0x10, 0x40, 0x00], ad)))
    );
    check(
        "an A/D part dump for part 0x3F: decoded",
        MIDIUtils.analyzeSysEx(dump(0, [0x10, 0x3f, 0x00], ad)).every(
            (r) =>
                r.type === "Ignored Param" && "adPart" in r && r.adPart === 0x3f
        )
    );
}

// 6. Every block of the table: the parameters fill the size exactly.
// A dump of zeros (part 1, insertion 1, drum setup 1 key 36) decodes with no Other With Data
{
    for (const block of XG_BULK_BLOCKS) {
        const [a1, a2, a3] = block.address;
        const name = [a1, a2, a3]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ");
        let offset = 0;
        while (offset < block.size) offset += block.wide?.[a3 + offset] ?? 1;
        check(`block ${name}: parameters fill the size`, offset === block.size);
        const number =
            block.kind === "fixed" ? a2 : block.kind === "drum" ? 0x24 : 0x01;
        const address = [a1, number, a3];
        const results = MIDIUtils.analyzeSysEx(
            dump(0, address, new Array<number>(block.size).fill(0))
        );
        check(
            `block ${name}: decoded`,
            results.length > 0 &&
                results.every((r) => r.type !== "Other With Data"),
            JSON.stringify(results)
        );
    }
    // Display letters are one Display Data in the parameter change form
    const letters = Array.from("Hello XG bulk dump test letters!", (c) =>
        c.charCodeAt(0)
    );
    const display = MIDIUtils.analyzeSysEx(
        dump(0, [0x06, 0x00, 0x00], letters)
    );
    check(
        "display letters: one Display Data with all the letters",
        display.length === 1 &&
            display[0].type === "Display Data" &&
            JSON.stringify([...display[0].data]) ===
                JSON.stringify(xg(0, 0x06, 0x00, 0x00, ...letters)),
        JSON.stringify(display)
    );
}

// 6b. EFFECT 2: a dump always holds the one-byte parameters 1-10 (02-0B).
// DELAY L,C,R, DELAY L,R, ECHO and CROSS DELAY take the MSB and LSB form, so for them 02-0B give no result.
// For other types they are read. The variation block has only the MSB and LSB form of its parameters 1-10
{
    const insertion = (typeMSB: number) => {
        const data = new Array<number>(0x12).fill(0x11);
        data[0] = typeMSB;
        data[1] = 0x00;
        return MIDIUtils.analyzeSysEx(dump(0, [0x03, 0x00, 0x00], data));
    };
    const numbered = (results: AnalyzedMessage.SysEx[]) =>
        results.filter(
            (r) =>
                r.type === "XG Insertion Param" &&
                typeof r.parameter === "number" &&
                r.parameter < 10
        );
    for (const type of [0x05, 0x06, 0x07, 0x08]) {
        const results = insertion(type);
        check(
            `insertion type ${type}: no parameters 1-10 from 02-0B`,
            results.length > 0 &&
                results.every((r) => r.type !== "Other With Data") &&
                numbered(results).length === 0,
            JSON.stringify(results)
        );
    }
    const chorus = insertion(0x41);
    check(
        "insertion type 0x41: parameters 1-10 from 02-0B",
        numbered(chorus).length === 10,
        JSON.stringify(chorus)
    );
    // The 14-bit block of a delay type keeps all ten
    const wide = new Array<number>(0x14).fill(0x01);
    const delayWide = MIDIUtils.analyzeSysEx(dump(0, [0x03, 0x00, 0x30], wide));
    check(
        "insertion 03 n 30: ten 14-bit parameters",
        numbered(delayWide).length === 10 &&
            numbered(delayWide).every(
                (r) => r.type === "XG Insertion Param" && r.value === 0x81
            ),
        JSON.stringify(delayWide)
    );
    // The variation block with a delay type: the ten 14-bit parameters
    const variation = new Array<number>(0x21).fill(0x00);
    variation[0] = 0x05;
    for (let i = 2; i < 22; i += 2) variation[i + 1] = 0x22;
    const delayVariation = MIDIUtils.analyzeSysEx(
        dump(0, [0x02, 0x01, 0x40], variation)
    ).filter(
        (r) =>
            r.type === "XG Variation Param" &&
            typeof r.parameter === "number" &&
            r.parameter < 10
    );
    check(
        "variation with a delay type: ten 14-bit parameters",
        delayVariation.length === 10 &&
            delayVariation.every(
                (r) => r.type === "XG Variation Param" && r.value === 0x22
            ),
        JSON.stringify(delayVariation)
    );
}

// 7. A synth that plays the MULTI PART dump has part 1 on program 0x10 and volume 0x50
{
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
    synth.systemExclusive(multiPartDump());
    const channel = synth.midiChannels[1];
    check(
        "synth: part 1 program 0x10",
        channel.patch.program === 0x10,
        String(channel.patch.program)
    );
    check(
        "synth: part 1 volume 0x50",
        channel.midiControllers[MIDIControllers.mainVolume] >> 7 === 0x50,
        String(channel.midiControllers[MIDIControllers.mainVolume] >> 7)
    );
}

// 7b. The part mode of a dump doesn't reset the bank and program of the same dump (verified on S-YXG50)
{
    const cases: [string, number, number, number, number][] = [
        ["a voice with a bank, part mode 0", 11, 64, 34, 0],
        ["a drum kit, part mode 1", 11, 127, 25, 1],
        ["a drum kit, part mode 2", 11, 127, 25, 2],
        ["a drum kit, part mode 0", 11, 127, 25, 0],
        ["a drum kit on part 10, part mode 1", 9, 127, 25, 1],
        ["a melodic bank, part mode 1", 11, 0, 34, 1]
    ];
    for (const [name, part, bankMSB, program, mode] of cases) {
        const data = [...MULTI_PART];
        data[0x01] = bankMSB;
        data[0x03] = program;
        data[0x04] = part;
        data[0x07] = mode;
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
        synth.systemExclusive(dump(0, [0x08, part, 0x00], data));
        const { patch } = synth.midiChannels[part];
        check(
            `synth: ${name} keeps ${bankMSB}:0:${program}`,
            patch.bankMSB === bankMSB && patch.program === program,
            `${patch.bankMSB}:${patch.bankLSB}:${patch.program}`
        );
    }
}

// 8. Device number: a synth with device ID 0x10 ignores the dump of device 1 like a parameter change of device 1.
// It takes the dump of device 0 like its parameter change (43 10)
{
    const make = () => {
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
        synth.setSystemParameter("deviceID", 0x10);
        return synth;
    };
    const other = make();
    other.systemExclusive(multiPartDump(1));
    check(
        "device 1 dump on device ID 0x10: ignored",
        other.midiChannels[1].patch.program === 0,
        String(other.midiChannels[1].patch.program)
    );
    const otherSingle = make();
    otherSingle.systemExclusive(xg(1, 0x08, 0x01, 0x03, 0x10));
    check(
        "device 1 parameter change on device ID 0x10: ignored too",
        otherSingle.midiChannels[1].patch.program === 0
    );
    const same = make();
    same.systemExclusive(multiPartDump(0));
    check(
        "device 0 dump on device ID 0x10: applied",
        same.midiChannels[1].patch.program === 0x10,
        String(same.midiChannels[1].patch.program)
    );
}

// 9. The state tracker takes a dump on a track of port B like its single messages there.
// XG part numbers count from the group of 4 ports, so 08 01 from port B is part 1 too
{
    const trackParts = (messages: number[][]) => {
        const midi = new MIDIBuilder({ name: "dump on port B", format: 1 });
        midi.addTrack("A", 0);
        midi.noteOn(0, 1, 0, 60, 100);
        midi.noteOff(480, 1, 0, 60);
        midi.addTrack("B", 1);
        midi.tracks[2].pushEvents(MIDIUtils.reset(0, "xg"));
        for (const syx of messages) midi.systemExclusive(10, 2, syx);
        midi.noteOn(20, 2, 1, 60, 100);
        midi.noteOff(480, 2, 1, 60);
        midi.flush();
        const parsed = BasicMIDI.fromArrayBuffer(midi.writeMIDI());
        const tracker = new MIDIStateTracker(parsed);
        parsed.iterate((e, track) => tracker.process(e, track));
        return tracker.parts;
    };
    const fromDump = trackParts([multiPartDump()]);
    const fromSingles = trackParts(multiPartSingles());
    check(
        "tracker: the dump sets the parts like its single messages",
        JSON.stringify(fromDump) === JSON.stringify(fromSingles)
    );
    check(
        "tracker: part 1 program 0x10",
        fromDump[1].patch.program === 0x10,
        String(fromDump[1].patch.program)
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All checks passed");
