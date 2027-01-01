// Assertion tests for the XG bulk dumps (43 0n 4C bh bl ah am al data... sum).
// A dump gives the joined results of the parameter changes it stands for, from the same port.
// It is received like S-YXG50 does: no byte count or checksum check, any parameter of a block may start it.
// The data stops at the block end.
// A dump that doesn't start on a parameter, or one with a byte that can't be read, is one Other With Data.
// Nothing of such a dump applies.
import { describe, expect, test } from "vitest";
import {
    type AnalyzedMessage,
    MIDIBuilder,
    MIDIControllers,
    MIDIUtils,
    SongLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../../src";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import {
    splitXGBulkDump,
    XG_BULK_BLOCKS
} from "../../../src/midi/midi_tools/xg_bulk_dump";

SpessaLog.setLogLevel(false, false, false);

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

const OTHER_WITH_DATA = [{ type: "Other With Data" }];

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

describe("a MULTI PART dump", () => {
    const results = MIDIUtils.analyzeSysEx(multiPartDump());

    test("gives the results of the single messages", () => {
        expect(MULTI_PART).toHaveLength(0x29);
        expect(results.length).toBeGreaterThan(0);
        expect(results.map((r) => r.type)).not.toContain("Other With Data");
        expect(results).toEqual(joined(multiPartSingles(), 0));
    });

    test("sets the program of part 1 to 0x10 and the volume to 0x50", () => {
        expect(results).toContainEqual(
            expect.objectContaining({
                type: "Program Change",
                part: 1,
                value: 0x10
            })
        );
        expect(results).toContainEqual(
            expect.objectContaining({
                type: "Controller Change",
                part: 1,
                controller: MIDIControllers.mainVolume,
                value: 0x50
            })
        );
    });

    test("has the detune as one Unsupported Param with both bytes", () => {
        expect(results).toContainEqual(
            expect.objectContaining({
                type: "Unsupported Param",
                parameter: "detune",
                data: [8, 0]
            })
        );
    });

    test("splits into 40 parameter changes with the device number", () => {
        const split = splitXGBulkDump(multiPartDump(3)) ?? [];
        expect(split).toHaveLength(40);
        expect(
            split.filter((m) => m[1] !== 0x13 || m.at(-1) !== 0xf7)
        ).toHaveLength(0);
    });

    for (const port of [1, 2, 4, 5, -1]) {
        test(`from port ${port} gives the results of the single messages from it`, () => {
            expect(MIDIUtils.analyzeSysEx(multiPartDump(), port)).toEqual(
                joined(multiPartSingles(), port)
            );
        });
    }

    // XG part numbers count from the group of 4 ports, port 4 starts the second group
    test("from port 4 reaches part 65", () => {
        expect(MIDIUtils.analyzeSysEx(multiPartDump(), 4)).toContainEqual(
            expect.objectContaining({ type: "Program Change", part: 65 })
        );
    });
});

// The volume and the attenuator become one volume, the master volume lowered by the attenuator like the device plays it
describe("a SYSTEM dump", () => {
    const SYSTEM = [0x00, 0x04, 0x00, 0x00, 0x64, 0x10, 0x43];
    // Volume 0x40 with attenuator 0 plays at half volume, not at full volume
    const HALF_VOLUME = [0x00, 0x04, 0x00, 0x00, 0x40, 0x00, 0x40];
    const systemDump = (data: number[], start = 0) =>
        dump(0, [0x00, 0x00, start], data.slice(start));
    const volumesOf = (syx: number[]) =>
        MIDIUtils.analyzeSysEx(syx).filter(
            (r) => r.type === "Global MIDI Param" && r.parameter === "volume"
        );

    test("sets the master tune, one volume and the transpose", () => {
        expect(MIDIUtils.analyzeSysEx(systemDump(SYSTEM))).toEqual([
            { type: "Global MIDI Param", parameter: "fineTune", value: 0 },
            {
                type: "Global MIDI Param",
                parameter: "volume",
                value: (0x64 / 127) * ((127 - 0x10) / 127)
            },
            { type: "Global MIDI Param", parameter: "keyShift", value: 3 }
        ]);
    });

    test("with volume 0x40 and attenuator 0 is one volume of 0x40, also in the synth", () => {
        const syx = systemDump(HALF_VOLUME);
        expect(volumesOf(syx)).toMatchObject([{ value: 0x40 / 127 }]);
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(syx);
        expect(synth.midiParameters.volume).toBe(0x40 / 127);
    });

    test("from the master volume on is one volume too", () => {
        expect(volumesOf(systemDump(HALF_VOLUME, 4))).toMatchObject([
            { value: 0x40 / 127 }
        ]);
    });

    test("from the attenuator on gives the results of the single messages", () => {
        expect(MIDIUtils.analyzeSysEx(systemDump(SYSTEM, 5))).toEqual(
            joined(
                [xg(0, 0x00, 0x00, 0x05, 0x10), xg(0, 0x00, 0x00, 0x06, 0x43)],
                0
            )
        );
    });

    test("is never a reset, the tracker applies it", () => {
        const midi = new MIDIBuilder({ name: "system dump", format: 0 });
        midi.systemExclusive(0, 0, systemDump(SYSTEM));
        midi.flush();
        const tracker = new MIDIStateTracker(midi);
        const actions = new Array<string | undefined>();
        midi.iterate((e, track) => {
            const { sysExAction } = tracker.process(e, track);
            if (e.statusByte === 0xf0) actions.push(sysExAction);
        });
        expect(actions).toEqual(["apply"]);
    });
});

describe("dumps S-YXG50 ignores are one Other With Data", () => {
    for (const [name, syx] of [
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
    ] as const) {
        test(name, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toMatchObject(
                OTHER_WITH_DATA
            );
        });
    }
});

describe("dumps S-YXG50 receives", () => {
    const good = multiPartDump();
    for (const [name, syx] of [
        [
            "a bad checksum",
            good.map((b, i) => (i === good.length - 2 ? (b + 1) & 0x7f : b))
        ],
        ["a wrong byte count", good.map((b, i) => (i === 4 ? 0x05 : b))],
        ["no F7", good.slice(0, -1)],
        // They don't spill into the next block (08 01 30)
        [
            "data past the block end",
            dump(0, [0x08, 0x01, 0x00], [...MULTI_PART, 0x11, 0x22])
        ]
    ] as const) {
        test(`${name}: the results of the single messages`, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toEqual(
                joined(multiPartSingles(), 0)
            );
        });
    }

    test("a start inside the block: the results of the single messages from there", () => {
        const fromVolume = dump(0, [0x08, 0x01, 0x0b], MULTI_PART.slice(0x0b));
        expect(MIDIUtils.analyzeSysEx(fromVolume)).toEqual(
            joined(
                multiPartSingles().filter((m) => m[5] >= 0x0b),
                0
            )
        );
    });

    test("data that ends in the detune (09 0A): the values before it are kept, the detune is left out", () => {
        const cut = splitXGBulkDump(
            dump(0, [0x08, 0x01, 0x00], MULTI_PART.slice(0, 0x0a))
        );
        expect(cut?.map((m) => m[5])).toEqual([7, 0, 1, 2, 3, 4, 5, 6, 8]);
    });

    test("a variation dump of 32 bytes: parameters 02 01 40-5F, 02 01 60 is not touched", () => {
        const variation = new Array<number>(0x20).fill(0x00);
        variation[0] = 0x41;
        const syx = dump(0, [0x02, 0x01, 0x40], variation);
        expect(syx[4], "the byte count").toBe(0x20);
        const split = splitXGBulkDump(syx) ?? [];
        expect(split).toHaveLength(21);
        expect(split.at(-1)?.[5]).toBe(0x5f);
        const results = MIDIUtils.analyzeSysEx(syx);
        expect(results.map((r) => r.type)).not.toContain("Other With Data");
        expect(results).toEqual(joined(split, 0));
    });

    test("a drum setup split in two packets (30 1F 00 count 0E, then 30 1F 0E count 2): the results of the 16 single messages", () => {
        const values = [
            0x40, 0x40, 0x79, 0x00, 0x40, 0x7f, 0x7f, 0x7f, 0x00, 0x00, 0x01,
            0x40, 0x40, 0x40, 0x40, 0x40
        ];
        const pair = [
            dump(0, [0x30, 0x1f, 0x00], values.slice(0, 0x0e)),
            dump(0, [0x30, 0x1f, 0x0e], values.slice(0x0e))
        ].flatMap((m) => MIDIUtils.analyzeSysEx(m));
        expect(pair).toHaveLength(16);
        expect(pair).toEqual(
            joined(
                values.map((v, a) => xg(0, 0x30, 0x1f, a, v)),
                0
            )
        );
    });
});

describe("a byte the analyzer can't read spoils the whole dump", () => {
    test("Rcv CHANNEL 0x40, which is not a channel", () => {
        expect(
            MIDIUtils.analyzeSysEx(xg(0, 0x08, 0x01, 0x04, 0x40))
        ).toMatchObject(OTHER_WITH_DATA);
        const data = [...MULTI_PART];
        data[0x04] = 0x40;
        const syx = multiPartDump(0, data);
        expect(MIDIUtils.analyzeSysEx(syx)).toMatchObject(OTHER_WITH_DATA);
        // The program 0x10 next to it is not applied either
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
        synth.systemExclusive(syx);
        expect(synth.midiChannels[1].patch.program).toBe(0);
    });

    // It has no single message either
    test("an A/D part above 63", () => {
        const data = new Array<number>(0x15).fill(0x00);
        expect(
            MIDIUtils.analyzeSysEx(dump(0, [0x10, 0x40, 0x00], data))
        ).toMatchObject(OTHER_WITH_DATA);
        const last = MIDIUtils.analyzeSysEx(dump(0, [0x10, 0x3f, 0x00], data));
        expect(last).toMatchObject(
            last.map(() => ({ type: "Unsupported Param", adPart: 0x3f }))
        );
    });
});

describe("the parameters fill the size of the block exactly, and a dump of zeros decodes", () => {
    for (const block of XG_BULK_BLOCKS) {
        const [a1, a2, a3] = block.address;
        const name = [a1, a2, a3]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ");
        test(`block ${name}`, () => {
            let offset = 0;
            while (offset < block.size)
                offset += block.wide?.[a3 + offset] ?? 1;
            expect(offset).toBe(block.size);
            // Part 1, insertion 1, drum setup 1 key 36
            const number =
                block.kind === "fixed"
                    ? a2
                    : block.kind === "drum"
                      ? 0x24
                      : 0x01;
            const results = MIDIUtils.analyzeSysEx(
                dump(0, [a1, number, a3], new Array<number>(block.size).fill(0))
            );
            expect(results.length).toBeGreaterThan(0);
            expect(results.map((r) => r.type)).not.toContain("Other With Data");
        });
    }
});

test("display letters are one Display Data in the parameter change form", () => {
    const letters = Array.from("Hello XG bulk dump test letters!", (c) =>
        c.charCodeAt(0)
    );
    const display = MIDIUtils.analyzeSysEx(
        dump(0, [0x06, 0x00, 0x00], letters)
    );
    expect(display).toMatchObject([
        { type: "Display Data", data: xg(0, 0x06, 0x00, 0x00, ...letters) }
    ]);
});

// DELAY L,C,R, DELAY L,R, ECHO and CROSS DELAY take the MSB and LSB form, so for them 02-0B give no result.
// For other types they are read. The variation block has only the MSB and LSB form of its parameters 1-10
describe("EFFECT 2: a dump always holds the one-byte parameters 1-10 (02-0B)", () => {
    const insertion = (typeMSB: number) => {
        const data = new Array<number>(0x12).fill(0x11);
        data[0] = typeMSB;
        data[1] = 0x00;
        return MIDIUtils.analyzeSysEx(dump(0, [0x03, 0x00, 0x00], data));
    };
    // The values of the parameters 1-10
    const numbered = (results: AnalyzedMessage.SysEx[]) =>
        results.flatMap((r) =>
            (r.type === "XG Insertion Param" ||
                r.type === "XG Variation Param") &&
            typeof r.parameter === "number" &&
            r.parameter < 10
                ? r.value
                : []
        );

    for (const type of [0x05, 0x06, 0x07, 0x08]) {
        test(`the delay type ${type} doesn't read them`, () => {
            const results = insertion(type);
            expect(results.length).toBeGreaterThan(0);
            expect(results.map((r) => r.type)).not.toContain("Other With Data");
            expect(numbered(results)).toHaveLength(0);
        });
    }

    test("type 0x41 reads them", () => {
        expect(numbered(insertion(0x41))).toHaveLength(10);
    });

    test("the 14-bit block 03 n 30 of a delay type keeps all ten", () => {
        const wide = new Array<number>(0x14).fill(0x01);
        expect(
            numbered(MIDIUtils.analyzeSysEx(dump(0, [0x03, 0x00, 0x30], wide)))
        ).toEqual(new Array(10).fill(0x81));
    });

    test("the variation block with a delay type has the ten 14-bit parameters", () => {
        const variation = new Array<number>(0x21).fill(0x00);
        variation[0] = 0x05;
        for (let i = 2; i < 22; i += 2) variation[i + 1] = 0x22;
        expect(
            numbered(
                MIDIUtils.analyzeSysEx(dump(0, [0x02, 0x01, 0x40], variation))
            )
        ).toEqual(new Array(10).fill(0x22));
    });
});

test("a synth that plays the MULTI PART dump has part 1 on program 0x10 and volume 0x50", () => {
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
    synth.systemExclusive(multiPartDump());
    const channel = synth.midiChannels[1];
    expect(channel.patch.program).toBe(0x10);
    expect(channel.midiControllers[MIDIControllers.mainVolume] >> 7).toBe(0x50);
});

// Verified on S-YXG50
describe("the part mode of a dump doesn't reset the bank and program of the same dump", () => {
    for (const [name, part, bankMSB, program, mode] of [
        ["a voice with a bank, part mode 0", 11, 64, 34, 0],
        ["a drum kit, part mode 1", 11, 127, 25, 1],
        ["a drum kit, part mode 2", 11, 127, 25, 2],
        ["a drum kit, part mode 0", 11, 127, 25, 0],
        ["a drum kit on part 10, part mode 1", 9, 127, 25, 1],
        ["a melodic bank, part mode 1", 11, 0, 34, 1]
    ] as const) {
        test(name, () => {
            const data = [...MULTI_PART];
            data[0x01] = bankMSB;
            data[0x03] = program;
            data[0x04] = part;
            data[0x07] = mode;
            const synth = new SpessaSynthProcessor(44_100);
            synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
            synth.systemExclusive(dump(0, [0x08, part, 0x00], data));
            expect(synth.midiChannels[part].patch).toMatchObject({
                bankMSB,
                program
            });
        });
    }
});

// The device number of a dump counts like the one of a parameter change
describe("a synth with device ID 0x10", () => {
    for (const [name, syx, program] of [
        ["ignores the dump of device 1", multiPartDump(1), 0],
        [
            "ignores a parameter change of device 1",
            xg(1, 0x08, 0x01, 0x03, 0x10),
            0
        ],
        ["applies the dump of device 0", multiPartDump(0), 0x10]
    ] as const) {
        test(name, () => {
            const synth = new SpessaSynthProcessor(44_100);
            synth.systemExclusive(xg(0, 0x00, 0x00, 0x7e, 0x00));
            synth.setSystemParameter("deviceID", 0x10);
            synth.systemExclusive(syx);
            expect(synth.midiChannels[1].patch.program).toBe(program);
        });
    }
});

// XG part numbers count from the group of 4 ports, so 08 01 from port B is part 1 too
test("the state tracker takes a dump on a track of port B like its single messages there", () => {
    const trackParts = (messages: number[][]) => {
        const midi = new MIDIBuilder({ name: "dump on port B", format: 1 });
        midi.addTrack("A", 0);
        midi.noteOn(0, 1, 0, 60, 100);
        midi.noteOff(480, 1, 0, 60);
        midi.addTrack("B", 1);
        midi.tracks[2].pushEvents([MIDIUtils.reset(0, "xg")]);
        for (const syx of messages) midi.systemExclusive(10, 2, syx);
        midi.noteOn(20, 2, 1, 60, 100);
        midi.noteOff(480, 2, 1, 60);
        midi.flush();
        const parsed = SongLoader.fromArrayBuffer(midi.writeMIDI());
        const tracker = new MIDIStateTracker(parsed);
        parsed.iterate((e, track) => tracker.process(e, track));
        return tracker.parts;
    };
    const fromDump = trackParts([multiPartDump()]);
    expect(fromDump).toEqual(trackParts(multiPartSingles()));
    expect(fromDump[1].patch.program).toBe(0x10);
});
