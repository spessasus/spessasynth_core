// Assertion tests for the GS and XG parameters the synthesizer has no sound for (the Unsupported Param result).
// The analyzer decodes them and the encoder writes them back byte for byte.
// The synthesizer and the state tracker pass them by.
// XG SCALE TUNING is not one of them, it decodes to Scale Tuning (section 6).
// The GS ones are in section 7.
import { describe, expect, test } from "vitest";
import {
    type AnalyzedMessage,
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor
} from "../../../src";
import { hex } from "../../utils/describe_message";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";

SpessaLog.setLogLevel(false, false, false);

// The message without F0, with F7
const xg = (...bytes: number[]) => [0x43, 0x10, 0x4c, ...bytes, 0xf7];
// The same with the checksum
const gsMsg = (a1: number, a2: number, a3: number, ...data: number[]) =>
    MIDIUtils.gs(a1, a2, a3, data);
const RESERVE = [10, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0];

/**
 * Analyzes a message, checks that it gives one Unsupported Param with the expected fields
 * and that encoding it again from the same port gives the same bytes.
 */
function checkIgnored(
    syx: number[],
    expected: Record<string, unknown>,
    port = 0
) {
    const results = MIDIUtils.analyzeSysEx(syx, port);
    expect(results).toMatchObject([{ type: "Unsupported Param", ...expected }]);
    const [result] = results;
    if (result.type !== "Unsupported Param") return;
    // Only the fields of its address
    for (const field of [
        "part",
        "drumMap",
        "key",
        "insertionNumber",
        "adPart",
        "board",
        "serial"
    ])
        if (!Object.hasOwn(expected, field))
            expect(result).not.toHaveProperty(field);
    const encoded = MIDIUtils.fromAnalyzedMessage(result, {
        port,
        deviceID: syx[1]
    });
    expect(encoded.map((e) => hex(e.data))).toEqual([hex(syx)]);
}

describe("the analyzer and the encoder, one message of each address kind", () => {
    test("multi EQ type", () => {
        checkIgnored(xg(0x02, 0x40, 0x00, 0x01), {
            system: "xg",
            parameter: "multiEQType",
            data: [1]
        });
    });

    test("part EQ bass", () => {
        checkIgnored(xg(0x08, 0x01, 0x72, 0x40), {
            system: "xg",
            parameter: "partEQBass",
            part: 1,
            data: [0x40]
        });
    });

    // XG part numbers count from the sender's group of 4 ports: port 1 is in the first group, port 4 in the second
    test("part EQ bass from port 1", () => {
        checkIgnored(
            xg(0x08, 0x01, 0x72, 0x40),
            { parameter: "partEQBass", part: 1, data: [0x40] },
            1
        );
    });

    test("part EQ bass from port 4", () => {
        checkIgnored(
            xg(0x08, 0x01, 0x72, 0x40),
            { parameter: "partEQBass", part: 65, data: [0x40] },
            4
        );
    });

    test("detune", () => {
        checkIgnored(xg(0x08, 0x01, 0x09, 0x08, 0x00), {
            parameter: "detune",
            part: 1,
            data: [8, 0]
        });
    });

    test("drum filter cutoff", () => {
        checkIgnored(xg(0x30, 0x24, 0x0b, 0x40), {
            system: "xg",
            parameter: "drumFilterCutoff",
            drumMap: 2,
            key: 0x24,
            data: [0x40]
        });
    });

    test("drum EQ bass, setup 2", () => {
        checkIgnored(xg(0x31, 0x26, 0x20, 0x40), {
            parameter: "drumEQBass",
            drumMap: 3,
            key: 0x26,
            data: [0x40]
        });
    });

    test("AC1 insertion control depth", () => {
        checkIgnored(xg(0x03, 0x00, 0x10, 0x40), {
            parameter: "ac1InsertionControlDepth",
            insertionNumber: 0,
            data: [0x40]
        });
    });

    test("A/D part volume", () => {
        checkIgnored(xg(0x10, 0x01, 0x0b, 0x64), {
            parameter: "adVolume",
            adPart: 1,
            data: [0x64]
        });
    });

    test("plugin board part assign", () => {
        checkIgnored(xg(0x70, 0x00, 0x03, 0x02), {
            parameter: "pluginBoardPartAssign",
            board: 0,
            serial: 3,
            data: [2]
        });
    });

    test("source drum kit", () => {
        checkIgnored(xg(0x30, 0x24, 0x70, 0x7f, 0, 0, 0x24), {
            parameter: "drumSourceDrumKit",
            drumMap: 2,
            key: 0x24,
            data: [0x7f, 0, 0, 0x24]
        });
    });

    // A device ID other than 0 is kept
    test("rcv pitch bend, device 3", () => {
        checkIgnored([0x43, 0x13, 0x4c, 0x08, 0x02, 0x30, 0x00, 0xf7], {
            parameter: "rcvPitchBend",
            part: 2,
            data: [0]
        });
    });
});

// An address outside the tables, a part above 63, a cut off message. Also a spec byte without a name
// And an address that is decoded but ignores the value (Rcv CHANNEL 40-7E)
describe("what stays Other With Data", () => {
    for (const [name, syx] of [
        // 08 nn 7F is EQ TREBLE shape (table 3-7-3), 6F is past the part table
        ["no such address", xg(0x08, 0x01, 0x6f, 0x00)],
        ["not used multi EQ byte", xg(0x02, 0x40, 0x08, 0x00)],
        ["A/D part above 63", xg(0x10, 0x49, 0x00, 0x00)],
        ["detune cut off", xg(0x08, 0x01, 0x09, 0x08)],
        ["source drum kit cut off", xg(0x30, 0x24, 0x70, 0x7f, 0, 0)],
        ["Rcv CHANNEL 40", xg(0x08, 0x01, 0x04, 0x40)],
        ["GS partial reserve cut off", gsMsg(0x40, 0x01, 0x10, 1, 2, 3)],
        ["GS no data", [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x05]],
        ["GS unnamed byte 40 1x 25", gsMsg(0x40, 0x11, 0x25, 0)]
    ] as const) {
        test(name, () => {
            expect(MIDIUtils.analyzeSysEx([...syx])).toMatchObject([
                { type: "Other With Data" }
            ]);
        });
    }

    // It reaches nothing at all
    test("GS block B from position 2 of a port group", () => {
        expect(
            MIDIUtils.analyzeSysEx(gsMsg(0x50, 0x11, 0x0d, 0), 2)
        ).toMatchObject([{ type: "Other With Data" }]);
    });
});

test("a part number above 63 reaches no part, like the other part parameters", () => {
    expect(MIDIUtils.analyzeSysEx(xg(0x08, 0x41, 0x72, 0x40))[0]).toMatchObject(
        { type: "Unsupported Param", part: -1 }
    );
});

describe("the encoder refuses", () => {
    const type = "Unsupported Param";
    for (const [name, message] of [
        [
            "a wrong data length",
            { type, system: "xg", parameter: "detune", part: 0, data: [8] }
        ],
        [
            "a part parameter without a part",
            { type, system: "xg", parameter: "partEQBass", data: [0x40] }
        ],
        [
            "a part outside the port's group",
            {
                type,
                system: "xg",
                parameter: "partEQBass",
                part: 70,
                data: [0x40]
            }
        ],
        [
            "a data byte above 127",
            { type, system: "xg", parameter: "multiEQType", data: [0x80] }
        ],
        [
            "an A/D part above 63",
            {
                type,
                system: "xg",
                parameter: "adVolume",
                adPart: 0x50,
                data: [0x64]
            }
        ],
        [
            "a GS part parameter without a part",
            { type, system: "gs", parameter: "rxPanpot", data: [0] }
        ],
        [
            "a GS wrong data length",
            { type, system: "gs", parameter: "partialReserve", data: [0] }
        ],
        [
            "a GS data byte above 127",
            { type, system: "gs", parameter: "rxPanpot", part: 0, data: [0x80] }
        ],
        [
            "an XG name in a GS entry",
            { type, system: "gs", parameter: "detune", part: 0, data: [0] }
        ],
        [
            "a device port the sender can't reach",
            {
                type,
                system: "gs",
                parameter: "partialReserve",
                devicePort: 5,
                data: RESERVE
            }
        ],
        [
            "a partial reserve without a device port",
            { type, system: "gs", parameter: "partialReserve", data: RESERVE }
        ]
    ] satisfies [string, AnalyzedMessage.Encodable][]) {
        test(name, () => {
            expect(() => MIDIUtils.fromAnalyzedMessage(message)).toThrow();
        });
    }
});

test("the synthesizer passes them by, without a log about it or a change in the snapshot", () => {
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(xg(0x00, 0x00, 0x7e, 0x00));
    const before = JSON.stringify(synth.getSnapshot());
    const logs = new Array<string>();
    const info = SpessaLog.logFunctions.info;
    SpessaLog.setLogLevel(true, true, false);
    SpessaLog.logFunctions.info = (...m: unknown[]) => {
        logs.push(m.map((x) => JSON.stringify(x)).join(" "));
    };
    SpessaLog.logFunctions.warn = SpessaLog.logFunctions.info;
    for (const syx of [
        xg(0x08, 0x01, 0x72, 0x40),
        xg(0x02, 0x40, 0x00, 0x01),
        xg(0x30, 0x24, 0x0b, 0x40),
        xg(0x03, 0x00, 0x10, 0x40),
        xg(0x08, 0x01, 0x09, 0x08, 0x00)
    ])
        synth.systemExclusive(syx);
    SpessaLog.setLogLevel(false, false, false);
    SpessaLog.logFunctions.info = info;
    // The log of every message names its result, the warning starts with the color of its text
    expect(logs.filter((l) => /%cUnsupported|Other With Data/.test(l))).toEqual(
        []
    );
    expect(JSON.stringify(synth.getSnapshot())).toBe(before);
});

test("the state tracker applies them and no part changes", () => {
    const midi = new MIDIBuilder({ name: "unsupported", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents([MIDIUtils.reset(0, "xg")]);
    midi.systemExclusive(0, 1, xg(0x08, 0x01, 0x72, 0x40));
    midi.noteOn(0, 1, 1, 60, 100);
    midi.noteOff(480, 1, 1, 60);
    midi.flush();
    const tracker = new MIDIStateTracker(midi);
    const state = () => JSON.stringify(tracker.parts);
    let before = "";
    let checked = false;
    midi.iterate((e, track) => {
        const sysEx =
            e.statusByte === MIDIMessageTypes.systemExclusive &&
            e.data[3] === 0x08;
        if (!sysEx) {
            tracker.process(e, track);
            return;
        }
        before = state();
        const result = tracker.process(e, track);
        checked = true;
        expect(result).toMatchObject({
            sysExAction: "apply",
            analyzed: [{ type: "Unsupported Param" }],
            parts: []
        });
        expect(state()).toBe(before);
    });
    expect(checked, "the message is in the song").toBe(true);
});

describe("XG SCALE TUNING decodes to Scale Tuning like the GS one", () => {
    const syx = xg(0x08, 0x00, 0x41, 0x40 + 20);

    test("the note and the cents are read", () => {
        expect(MIDIUtils.analyzeSysEx(syx)).toMatchObject([
            { type: "Scale Tuning", part: 0, note: 0, value: 20 }
        ]);
        expect(
            MIDIUtils.analyzeSysEx(xg(0x08, 0x02, 0x4c, 0x40 - 10))
        ).toMatchObject([
            { type: "Scale Tuning", part: 2, note: 11, value: -10 }
        ]);
    });

    test("it writes back as XG when the preferred system is XG, and as GS by default", () => {
        const [result] = MIDIUtils.analyzeSysEx(
            syx
        ) as AnalyzedMessage.Encodable[];
        const asXG = MIDIUtils.fromAnalyzedMessage(result, {
            preferredSystem: "xg",
            deviceID: 0x10
        });
        expect(asXG.map((e) => hex(e.data))).toEqual([hex(syx)]);
        // Part 0 is GS part 1 (40 11 40)
        const asGS = MIDIUtils.fromAnalyzedMessage(result);
        expect(asGS.map((e) => hex(e.data.slice(0, 8)))).toEqual([
            "41 10 42 12 40 11 40 54"
        ]);
    });

    test("the synthesizer plays it", () => {
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(xg(0x00, 0x00, 0x7e, 0x00));
        const tuning = () =>
            synth.getSnapshot().midiChannels[0].octaveTuning[60];
        const before = tuning();
        synth.systemExclusive(syx);
        expect(tuning() - before).toBe(20);
    });
});

describe("the GS parameters without sound", () => {
    test("Rx PROGRAM CHANGE off", () => {
        const syx = gsMsg(0x40, 0x11, 0x05, 0);
        expect(hex(syx), "the example bytes").toBe(
            "41 10 42 12 40 11 05 00 2a f7"
        );
        checkIgnored(syx, {
            system: "gs",
            parameter: "rxProgramChange",
            part: 0,
            data: [0]
        });
    });

    // GS part 11 (0x1A) is channel 10
    test("keyboard range low, part 11", () => {
        checkIgnored(gsMsg(0x40, 0x1a, 0x1d, 0x24), {
            parameter: "keyboardRangeLow",
            part: 10,
            data: [0x24]
        });
    });

    test("keyboard range high", () => {
        checkIgnored(gsMsg(0x40, 0x10, 0x1e, 0x60), {
            parameter: "keyboardRangeHigh",
            part: 9,
            data: [0x60]
        });
    });

    test("output assign", () => {
        checkIgnored(gsMsg(0x40, 0x41, 0x21, 2), {
            parameter: "outputAssign",
            part: 0,
            data: [2]
        });
    });

    test("Rx PANPOT, block B from port 0 reaches the parts of port 1", () => {
        checkIgnored(gsMsg(0x50, 0x11, 0x0d, 0), {
            parameter: "rxPanpot",
            part: 16,
            data: [0]
        });
    });

    test("Rx PANPOT, block B from port 1 reaches the parts of port 0", () => {
        checkIgnored(
            gsMsg(0x50, 0x11, 0x0d, 0),
            { parameter: "rxPanpot", part: 0, data: [0] },
            1
        );
    });

    // The SC-55 REVERB SEND LEVEL TO CHORUS reaches one device port like PARTIAL RESERVE
    test("reverb send to chorus", () => {
        checkIgnored(gsMsg(0x40, 0x01, 0x36, 0x20), {
            system: "gs",
            parameter: "reverbSendToChorus",
            devicePort: 0,
            data: [0x20]
        });
        // Block B
        checkIgnored(gsMsg(0x50, 0x01, 0x36, 0x20), {
            parameter: "reverbSendToChorus",
            devicePort: 1,
            data: [0x20]
        });
    });

    test("Rx BANK SELECT stays a decoded value only", () => {
        checkIgnored(gsMsg(0x40, 0x12, 0x23, 0), {
            parameter: "rxBankSelect",
            part: 1,
            data: [0]
        });
        checkIgnored(gsMsg(0x40, 0x12, 0x24, 1), {
            parameter: "rxBankSelectLSB",
            part: 1,
            data: [1]
        });
    });

    test("PARTIAL RESERVE reaches the 16 parts of one device port: block A the sender's, block B the other of the pair", () => {
        const [blockA, blockB] = [0x40, 0x50].map((block) =>
            gsMsg(block, 0x01, 0x10, ...RESERVE)
        );
        const expected = {
            system: "gs",
            parameter: "partialReserve",
            data: RESERVE
        };
        checkIgnored(blockA, { ...expected, devicePort: 0 });
        checkIgnored(blockA, { ...expected, devicePort: 3 }, 3);
        checkIgnored(blockB, { ...expected, devicePort: 1 });
        checkIgnored(blockB, { ...expected, devicePort: 0 }, 1);
    });

    test("every receive switch a GS bulk dump emits (40 1x 03-12) is decoded and encoded for every part", () => {
        const names = [
            "rxPitchBend",
            "rxChannelPressure",
            "rxProgramChange",
            "rxControlChange",
            "rxPolyPressure",
            "rxNoteMessage",
            "rxRPN",
            "rxNRPN",
            "rxModulation",
            "rxVolume",
            "rxPanpot",
            "rxExpression",
            "rxHold1",
            "rxPortamento",
            "rxSostenuto",
            "rxSoft"
        ];
        for (let part = 0; part < 16; part++)
            for (const [i, parameter] of names.entries())
                checkIgnored(gsMsg(0x40, 0x10 | part, 0x03 + i, 1), {
                    parameter,
                    // Part 10 comes first in GS
                    part: part === 0 ? 9 : part < 10 ? part - 1 : part
                });
    });

    test("the synthesizer passes them by: a part still takes the program change with Rx PROGRAM CHANGE off", () => {
        const synth = new SpessaSynthProcessor(44_100);
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00]));
        synth.systemExclusive(gsMsg(0x40, 0x11, 0x05, 0));
        synth.systemExclusive(gsMsg(0x40, 0x11, 0x06, 0));
        synth.systemExclusive(gsMsg(0x40, 0x01, 0x10, ...RESERVE));
        synth.programChange(0, 5);
        expect(synth.midiChannels[0].patch.program).toBe(5);
    });
});
