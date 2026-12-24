// Tests for MIDIUtils.fromAnalyzedMessage:
// Analyze a message, encode the result and analyze the encoded messages again, the results must match.
// The messages cover the whole GS and XG address space.
// They also cover the Universal messages the analyzer knows, the RPNs and the NRPNs.
import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import {
    type AnalyzedMessage,
    type MIDIController,
    MIDIControllers,
    type MIDIEncodeOptions,
    type MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog
} from "../../src";
import { hex } from "../utils/describe_message";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
let checked = 0;
const failures = new Map<string, string>();

const hexMessages = (messages: MIDIMessage[]) =>
    messages.map((m) => hex([m.statusByte, ...m.data])).join(" | ");

/**
 * Sorts the object keys, so results with the same content compare equal.
 */
function normalize(msg: AnalyzedMessage.Any) {
    const entries = Object.entries(msg);
    entries.sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(Object.fromEntries(entries));
}

/**
 * Analyzes encoded messages: System Exclusive, channel messages and RPN/NRPN groups
 * (selection MSB, selection LSB, data entry MSB, data entry LSB, the way the encoder writes them).
 */
function analyzeMessages(messages: MIDIMessage[]) {
    const results = new Array<AnalyzedMessage.Any>();
    for (let i = 0; i < messages.length; i++) {
        const { statusByte, data } = messages[i];
        if (statusByte === MIDIMessageTypes.systemExclusive) {
            results.push(...MIDIUtils.analyzeSysEx(data));
            continue;
        }
        const channel = statusByte & 0x0f;
        switch (statusByte & 0xf0) {
            case MIDIMessageTypes.programChange: {
                results.push({
                    type: "Program Change",
                    channel,
                    value: data[0]
                });
                break;
            }
            case MIDIMessageTypes.channelPressure: {
                results.push({
                    type: "Channel MIDI Param",
                    channel,
                    parameter: "pressure",
                    value: data[0]
                });
                break;
            }
            case MIDIMessageTypes.pitchWheel: {
                results.push({
                    type: "Channel MIDI Param",
                    channel,
                    parameter: "pitchWheel",
                    value: data[0] | (data[1] << 7)
                });
                break;
            }
            case MIDIMessageTypes.controllerChange: {
                const controller = data[0] as MIDIController;
                if (
                    controller === MIDIControllers.registeredParameterMSB ||
                    controller === MIDIControllers.nonRegisteredParameterMSB
                ) {
                    const [msb, lsb, first, second] = messages
                        .slice(i, i + 4)
                        .map((m) => m.data[1]);
                    const parameter = (msb << 7) | lsb;
                    // The data entry of an RPN starts with the MSB, the one of an NRPN with the LSB
                    results.push(
                        controller === MIDIControllers.registeredParameterMSB
                            ? MIDIUtils.analyzeRPN(
                                  channel,
                                  parameter,
                                  (first << 7) | second
                              )
                            : MIDIUtils.analyzeNRPN(
                                  channel,
                                  parameter,
                                  (second << 7) | first
                              )
                    );
                    i += 3;
                    break;
                }
                results.push({
                    type: "Controller Change",
                    channel,
                    controller,
                    value: data[1]
                });
                break;
            }
            default: {
                results.push({ type: "Other" });
            }
        }
    }
    return results;
}

/**
 * Encodes one analysis result and analyzes the encoded messages again.
 * @param result The analyzed message.
 * @param source The analyzed bytes, for the report.
 * @param options The encoding options.
 */
function checkEncoding(
    result: AnalyzedMessage.Any,
    source: string | number[],
    options: Partial<MIDIEncodeOptions>
) {
    // Other With Data is a plain copy of its bytes, checked once below instead of for every address
    if (
        result.type === "Other" ||
        result.type === "Other With Data" ||
        result.type === "Display Data"
    )
        return;
    // A part address that reaches no part (XG part numbers 40-7F) has nothing to encode
    if ("part" in result && result.part !== undefined && result.part < 0)
        return;
    checked++;
    let reanalyzed: string;
    let messages = new Array<MIDIMessage>();
    try {
        messages = MIDIUtils.fromAnalyzedMessage(result, options);
        const sysEx = messages.find(
            (m) => m.statusByte === MIDIMessageTypes.systemExclusive
        );
        const again = analyzeMessages(messages);
        if (
            sysEx &&
            options.deviceID !== undefined &&
            sysEx.data[1] !== options.deviceID
        ) {
            reanalyzed = `device ID ${sysEx.data[1]}`;
        } else {
            // Writing over a million results as JSON is slow, so only the different ones get there
            if (isDeepStrictEqual(again, [result])) return;
            reanalyzed =
                again.length === 1
                    ? normalize(again[0])
                    : JSON.stringify(again);
        }
    } catch (error) {
        const message = (error as Error).message;
        // A standard channel message can not address a channel above 15 (GS block B, XG parts 16 and up)
        if (
            "channel" in result &&
            result.channel > 15 &&
            message.includes("can not be set with a channel message")
        ) {
            checked--;
            return;
        }
        reanalyzed = `threw ${message}`;
    }
    const expected = normalize(result);
    if (reanalyzed === expected) return;
    failed++;
    // One example per analyzed type and parameter is enough to read
    const key = `${result.type} ${"parameter" in result ? String(result.parameter) : ""}${"controller" in result ? result.controller : ""}`;
    if (!failures.has(key)) {
        failures.set(
            key,
            `${typeof source === "string" ? source : hex(source)}\n    analyzed: ${expected}\n    encoded:  ${hexMessages(messages)}\n    again:    ${reanalyzed}`
        );
    }
}

/**
 * Encodes every single-result analysis of a System Exclusive message and analyzes it again.
 * Messages with several results (bulk dumps, the tone number) are decode-only here, see checkEachResult.
 */
function checkSysExEncoding(
    syx: number[],
    preferredSystem: MIDIEncodeOptions["preferredSystem"]
) {
    const results = MIDIUtils.analyzeSysEx(syx);
    if (results.length !== 1) return;
    checkEncoding(results[0], syx, { preferredSystem, deviceID: syx[1] });
}

/**
 * Encodes each result of a System Exclusive message with several results on its own and analyzes it again,
 * for the messages whose results are single parameters (scale tuning, key tuning).
 */
function checkEachResult(
    syx: number[],
    preferredSystem: MIDIEncodeOptions["preferredSystem"],
    expectedCount: number
) {
    const results = MIDIUtils.analyzeSysEx(syx);
    checked++;
    if (results.length !== expectedCount) {
        failed++;
        failures.set(
            `result count ${hex(syx)}`,
            `${results.length} results, expected ${expectedCount}`
        );
        return;
    }
    for (const result of results)
        checkEncoding(result, syx, { preferredSystem });
}

// Data values: the edges and a few in between
const VALUES = [0, 1, 2, 15, 16, 24, 63, 64, 65, 88, 100, 126, 127];

// GS: every address of the blocks the analyzer reads, data padded to four bytes for the multi-byte parameters
for (const a1 of [0x00, 0x21, 0x40, 0x41, 0x50, 0x51]) {
    for (let a2 = 0; a2 < 128; a2++) {
        for (let a3 = 0; a3 < 128; a3++) {
            for (const v of VALUES) {
                // The master tune is four nibbles (block A and B)
                const data =
                    (a1 === 0x40 || a1 === 0x50) && a2 === 0x00 && a3 === 0x00
                        ? [v & 0x0f, 0x04, 0x00, 0x08]
                        : [v, 0x05, 0x0a, 0x03];
                checkSysExEncoding(MIDIUtils.gs(a1, a2, a3, data, 0x10), "gs");
            }
        }
    }
}

// XG: the system, effect, multi part and drum setup blocks
const XG_A1 = [0x00, 0x02, 0x03, 0x08];
for (let setup = 0; setup < 16; setup++) XG_A1.push(0x30 | setup);
for (const a1 of XG_A1) {
    for (let a2 = 0; a2 < 128; a2++) {
        for (let a3 = 0; a3 < 128; a3++) {
            for (const v of VALUES) {
                // The master tune is four nibbles
                const data =
                    a1 === 0x00 && a2 === 0x00 && a3 === 0x00
                        ? [v & 0x0f, 0x04, 0x00, 0x08]
                        : [v, 0x05, 0x0a, 0x03];
                checkSysExEncoding(MIDIUtils.xg(a1, a2, a3, data, 0x10), "xg");
            }
        }
    }
}

// Other device IDs are kept
checkSysExEncoding(MIDIUtils.gs(0x40, 0x01, 0x33, [100], 0x13), "gs");
// For XG the high nibble is the message type (1n parameter change), only the device number changes
checkSysExEncoding(MIDIUtils.xg(0x08, 0x02, 0x0b, [100], 0x11), "xg");
checkSysExEncoding(MIDIUtils.deviceControl(0x01, [0x12, 0x34], 0x00), "gm");

// Universal: device control with 14-bit values, GM2 global parameter control and the GM system messages
for (const subID of [0x01, 0x02, 0x03, 0x04]) {
    for (const lsb of VALUES) {
        for (const msb of VALUES) {
            checkSysExEncoding(
                MIDIUtils.deviceControl(subID, [lsb, msb]),
                "gm"
            );
        }
    }
}
for (const slot of [0x01, 0x02]) {
    for (let parameter = 0; parameter < 5; parameter++) {
        for (const v of [...VALUES, 0x08]) {
            checkSysExEncoding(
                MIDIUtils.deviceControl(0x05, [
                    0x01,
                    0x01,
                    0x01,
                    0x01,
                    slot,
                    parameter,
                    v
                ]),
                "gm2"
            );
        }
    }
}
for (const subID of [0x01, 0x02, 0x03]) {
    checkSysExEncoding([0x7e, 0x7f, 0x09, subID, 0xf7], "gm");
}

// Roland model 16 (MT-32) master volume, read as the master volume
for (const v of [0, 50, 100]) {
    const syx = MIDIUtils.gs(0x10, 0x00, 0x16, [v]);
    syx[2] = 0x16;
    const [result] = MIDIUtils.analyzeSysEx(syx);
    checked++;
    if (
        result.type !== "Global MIDI Param" ||
        result.parameter !== "volume" ||
        result.value !== v / 100
    ) {
        failed++;
        failures.set(`model 16 volume ${v}`, normalize(result));
    }
    // It is written back as the GS master volume, 0 to 127, so only the ends come back exactly
    if (v !== 50) checkEncoding(result, syx, {});
}

// GS scale tuning with several notes in one message, up to B
checkEachResult(MIDIUtils.gs(0x40, 0x11, 0x40, VALUES.slice(0, 12)), "gs", 12);
checkEachResult(MIDIUtils.gs(0x50, 0x13, 0x49, [0, 64, 127, 5]), "gs", 3);

// MIDI Tuning Standard: single note tuning (with and without a bank), keys with "no change" are left out
const SINGLE_NOTE = [
    [60, 61, 0x00, 0x00],
    [61, 60, 0x40, 0x00],
    [62, 0x7f, 0x7f, 0x7f],
    [127, 0x7f, 0x7f, 0x7e],
    [0, 0x00, 0x00, 0x01]
];
checkEachResult(
    [0x7f, 0x7f, 0x08, 0x02, 0x05, 5, ...SINGLE_NOTE.flat(), 0xf7],
    "gm2",
    4
);
checkEachResult(
    [0x7e, 0x7f, 0x08, 0x07, 0x02, 0x05, 5, ...SINGLE_NOTE.flat(), 0xf7],
    "gm2",
    4
);
// The bulk tuning dump: every key but one moved up by a quarter tone
{
    const keys = new Array<number>();
    for (let key = 0; key < 128; key++)
        keys.push(...(key === 64 ? [0x7f, 0x7f, 0x7f] : [key, 0x20, 0x00]));
    const name = Array.from("Quarter tones   ", (c) => c.charCodeAt(0));
    checkEachResult(
        [0x7e, 0x7f, 0x08, 0x01, 0x07, ...name, ...keys, 0x00, 0xf7],
        "gm2",
        127
    );
}
// Octave scale tuning 1-byte form on channels 1, 9 and 16
checkEachResult(
    [0x7f, 0x7f, 0x08, 0x08, 0x02, 0x02, 0x01, ...VALUES.slice(0, 12), 0xf7],
    "gm2",
    3
);
// Short and cut off tuning messages are not recognized
for (const syx of [
    // A single note tuning with fewer keys than it says
    [0x7f, 0x7f, 0x08, 0x02, 0x05, 2, 60, 61, 0x00, 0x00, 0xf7],
    // An octave scale tuning with 11 notes
    [0x7f, 0x7f, 0x08, 0x08, 0x00, 0x00, 0x01, ...VALUES.slice(0, 11), 0xf7],
    // A 2-byte octave scale tuning cut off in its last note
    [
        0x7e,
        0x7f,
        0x08,
        0x09,
        0x00,
        0x00,
        0x01,
        ...new Array<number>(23).fill(0x40),
        0xf7
    ],
    // A bulk tuning dump without its last key
    [
        0x7e,
        0x7f,
        0x08,
        0x01,
        0x00,
        ...new Array<number>(16 + 127 * 3).fill(0x20),
        0xf7
    ]
]) {
    checked++;
    const results = MIDIUtils.analyzeSysEx(syx);
    if (results.length === 1 && results[0].type === "Other With Data") continue;
    failed++;
    failures.set(`cut off ${hex(syx.slice(0, 8))}`, JSON.stringify(results));
}

// Two-byte parameters cut off after their first data byte are not recognized
for (const syx of [
    // XG reverb type with F7 where the LSB goes
    [0x43, 0x10, 0x4c, 0x02, 0x01, 0x00, 0x01, 0xf7],
    [0x43, 0x10, 0x4c, 0x02, 0x01, 0x00, 0x01, 0xf7, 0xf7],
    // XG master tune with two of its four nibbles
    [0x43, 0x10, 0x4c, 0x00, 0x00, 0x00, 0x00, 0x04, 0xf7],
    // GS EFX type and part fine tune with one data byte and the checksum
    MIDIUtils.gs(0x40, 0x03, 0x00, [0x01]),
    MIDIUtils.gs(0x40, 0x11, 0x2a, [0x40]),
    // GS master tune with two of its four nibbles
    MIDIUtils.gs(0x40, 0x00, 0x00, [0x00, 0x04])
]) {
    checked++;
    const results = MIDIUtils.analyzeSysEx(syx);
    if (results.length === 1 && results[0].type === "Other With Data") continue;
    failed++;
    failures.set(`cut off ${hex(syx)}`, JSON.stringify(results));
}

// RPNs: every parameter the analyzer knows, the pitch wheel range cents stay below 100
const DATA_14 = [
    0, 1, 99, 127, 128, 1000, 8191, 8192, 8193, 12_000, 16_255, 16_383
];
for (const channel of [0, 9, 15]) {
    for (const rpn of [0x00_00, 0x00_01, 0x00_02, 0x00_05]) {
        for (const value of DATA_14) {
            if (rpn === 0 && (value & 0x7f) > 99) continue;
            checkEncoding(
                MIDIUtils.analyzeRPN(channel, rpn, value),
                `RPN ${rpn} = ${value} on ${channel}`,
                {}
            );
        }
    }
}

// NRPNs: the drum parameters (data entry MSB only, like the analyzer reads them) and the controller aliases
for (const channel of [0, 9, 15]) {
    for (let msb = 0; msb < 128; msb++) {
        for (const lsb of [0, 1, 35, 36, 64, 127]) {
            for (const coarse of VALUES) {
                const nrpn = (msb << 7) | lsb;
                checkEncoding(
                    MIDIUtils.analyzeNRPN(channel, nrpn, coarse << 7),
                    `NRPN ${msb} ${lsb} = ${coarse} on ${channel}`,
                    {}
                );
            }
        }
    }
}

// Messages without a form, or with values that do not fit, throw
function throws(name: string, run: () => unknown) {
    checked++;
    try {
        run();
    } catch {
        return;
    }
    failed++;
    failures.set(`throws: ${name}`, "did not throw");
}
// @ts-expect-error Testing if it throws
throws("Other", () => MIDIUtils.fromAnalyzedMessage({ type: "Other" }));

// An unrecognized message is written back as it came, device ID and all
{
    const syx = [0x41, 0x11, 0x42, 0x11, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7];
    const [result] = MIDIUtils.analyzeSysEx(syx);
    checked++;
    const encoded = MIDIUtils.fromAnalyzedMessage(result, { ticks: 5 });
    const bytes = encoded.map((m) => Array.from(m.toBytes()).join(","));
    const expected = [[0xf0, ...syx].join(",")];
    if (
        result.type !== "Other With Data" ||
        encoded[0].ticks !== 5 ||
        JSON.stringify(bytes) !== JSON.stringify(expected)
    ) {
        failed++;
        failures.set(
            "Other With Data",
            `${result.type}: ${bytes.join(" | ")} at ${encoded[0]?.ticks}`
        );
    }
}
// Display data and the names shown on the display are written back as they came, device ID and all
for (const syx of [
    [0x41, 0x11, 0x45, 0x12, 0x10, 0x00, 0x00, 0x41, 0x42, 0x2d, 0xf7],
    [0x43, 0x10, 0x4c, 0x06, 0x00, 0x00, 0x41, 0x42, 0xf7],
    MIDIUtils.gs(
        0x40,
        0x01,
        0x00,
        Array.from("Patch", (c) => c.charCodeAt(0))
    ),
    MIDIUtils.gs(
        0x51,
        0x10,
        0x00,
        Array.from("Map", (c) => c.charCodeAt(0))
    ),
    MIDIUtils.gs(
        0x21,
        0x10,
        0x00,
        Array.from("Set", (c) => c.charCodeAt(0))
    ),
    MIDIUtils.gs(
        0x29,
        0x0b,
        0x00,
        Array.from("Dump", (c) => c.charCodeAt(0))
    )
]) {
    const [result] = MIDIUtils.analyzeSysEx(syx);
    checked++;
    const encoded = MIDIUtils.fromAnalyzedMessage(result, {
        ticks: 5,
        preferredSystem: "xg",
        deviceID: 0x13
    });
    const bytes = encoded.map((m) => Array.from(m.toBytes()).join(","));
    const expected = [[0xf0, ...syx].join(",")];
    if (
        result.type === "Display Data" &&
        encoded[0].ticks === 5 &&
        JSON.stringify(bytes) === JSON.stringify(expected)
    )
        continue;
    failed++;
    failures.set(
        `Display Data ${hex(syx.slice(0, 6))}`,
        `${result.type}: ${bytes.join(" | ")} at ${encoded[0]?.ticks}`
    );
}
// The User Drum names of sets 2 to 7 are not display data, the Sound Canvas only has two sets
{
    checked++;
    const [result] = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x21, 0x20, 0x00, [0x41])
    );
    if (result.type !== "Other With Data") {
        failed++;
        failures.set("User Drum Set 2 name", normalize(result));
    }
}
throws("Controller Matrix modulation wheel on LFO1 pitch", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Matrix",
        part: 0,
        system: "gs",
        source: 0,
        destination: 4,
        value: 64
    })
);
throws("Controller Matrix pitch wheel on pitch", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Matrix",
        part: 0,
        system: "xg",
        source: 1,
        destination: 0,
        value: 64
    })
);
throws("Controller Matrix XG LFO1 rate", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Matrix",
        part: 0,
        system: "xg",
        source: 2,
        destination: 3,
        value: 64
    })
);
throws("Controller Matrix source 6", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Matrix",
        part: 0,
        system: "gs",
        // @ts-expect-error Testing if it throws
        source: 6,
        destination: 0,
        value: 64
    })
);
throws("Key Tuning of no change", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Key Tuning",
        program: 0,
        key: 0,
        value: 127 + 16_383 / 16_384
    })
);
throws("Scale Tuning note 12", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Scale Tuning",
        part: 0,
        note: 12,
        value: 0
    })
);
// A Scale Tuning beyond the GS range can't be written
throws("Scale Tuning -65", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Scale Tuning",
        part: 0,
        note: 1,
        value: -65
    })
);
// An octave tuning with fractions comes back in the 2-byte form with the same values
checkEachResult(
    [
        0x7e,
        0x7f,
        0x08,
        0x09,
        0x00,
        0x00,
        0x06,
        ...[0, 0, 0x40, 0x00, 0x7f, 0x7f, 0x26, 0x41].concat(
            new Array<number>(16).fill(0x40)
        ),
        0xf7
    ],
    "gm2",
    2
);
// An octave tuning on a channel of another port can't be written from this one
throws("Octave Tuning on port B from port A", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Octave Tuning",
        part: 16,
        values: new Array<number>(12).fill(0)
    })
);
throws("controller on channel 16", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Change",
        channel: 16,
        controller: MIDIControllers.mainVolume,
        value: 100
    })
);
// Random pan off on a part is a centered part pan, not a pan of 0 (which is random pan)
for (const preferredSystem of ["gs", "xg"] as const) {
    checked++;
    const [off] = MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            part: 0,
            parameter: "randomPan",
            value: false
        },
        { preferredSystem }
    );
    const [again] = MIDIUtils.analyzeSysEx(off.data);
    if (
        again.type === "Controller Change" &&
        again.controller === MIDIControllers.pan &&
        again.value === 64
    ) {
        continue;
    }

    failed++;
    failures.set(`random pan off ${preferredSystem}`, hex(off.data));
}
// The pitch wheel is continuous, so it is rounded and clamped instead
{
    checked++;
    const [{ data }] = MIDIUtils.fromAnalyzedMessage({
        type: "Channel MIDI Param",
        channel: 0,
        parameter: "pitchWheel",
        value: 20_000.4
    });
    if (data[0] !== 0x7f || data[1] !== 0x7f) {
        failed++;
        failures.set("pitch wheel clamp", hex(data));
    }
}
throws("program out of range", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Program Change",
        channel: 0,
        value: 128
    })
);
throws("controller value 300", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Controller Change",
        channel: 0,
        controller: MIDIControllers.mainVolume,
        value: 300
    })
);
throws("fractional channel pressure", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel MIDI Param",
        channel: 0,
        parameter: "pressure",
        value: 1.5
    })
);
throws("GS receive channel 16", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel MIDI Param",
        part: 0,
        parameter: "rxChannel",
        value: 16,
        relative: true
    })
);
throws("GS receive channel 17 (GS reads it as off too)", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel MIDI Param",
        part: 0,
        parameter: "rxChannel",
        value: 17,
        relative: true
    })
);
// A drum pitch step counts as a semitone everywhere. GS SysEx counts from 60, XG SysEx and the NRPN from 64
for (const [name, message, data] of [
    [
        "GS",
        {
            type: "Map Drum Setup",
            system: "gs",
            drumMap: 1,
            key: 38,
            parameter: "pitchCoarse",
            value: 4
        },
        64
    ],
    [
        "XG",
        {
            type: "Map Drum Setup",
            system: "xg",
            drumMap: 2,
            key: 38,
            parameter: "pitchCoarse",
            value: 4
        },
        68
    ],
    [
        "NRPN",
        {
            type: "Channel Drum Setup",
            channel: 9,
            key: 38,
            parameter: "pitchCoarse",
            value: 4
        },
        68
    ]
] as [string, Parameters<typeof MIDIUtils.fromAnalyzedMessage>[0], number][]) {
    checked++;
    const messages = MIDIUtils.fromAnalyzedMessage(message);
    const written =
        messages.length === 1
            ? messages[0].data.at(name === "GS" ? -3 : -2)
            : messages[3].data[1];
    const back =
        messages.length === 1
            ? MIDIUtils.analyzeSysEx(messages[0].data)[0]
            : MIDIUtils.analyzeNRPN(9, (0x18 << 7) | 38, data << 7);
    if (written === data && "value" in back && back.value === 4) continue;
    failed++;
    console.info(
        `FAIL ${name} drum pitch: wrote ${written}, read back ${JSON.stringify(back)}`
    );
}
throws("drum key 128", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel Drum Setup",
        channel: 9,
        key: 128,
        parameter: "level",
        value: 100
    })
);
throws("drum parameter without an NRPN", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel Drum Setup",
        channel: 9,
        key: 36,
        parameter: "assignGroup",
        value: 1
    })
);
throws("GS block C part", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Channel MIDI Param",
        part: 32,
        parameter: "drumMap",
        value: 1
    })
);
throws("value out of range", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "GS Reverb Param",
        parameter: "level",
        value: 128
    })
);

throws("XG drum setup out of range", () =>
    MIDIUtils.fromAnalyzedMessage(
        {
            type: "Map Drum Setup",
            system: "xg",
            drumMap: 18,
            key: 36,
            parameter: "level",
            value: 100
        },
        { preferredSystem: "xg" }
    )
);
throws("GS drum map out of range", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "Map Drum Setup",
        system: "gs",
        drumMap: 9,
        key: 36,
        parameter: "level",
        value: 100
    })
);
throws("User Drum Set 2", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "User Drum Setup",
        drumSet: 2,
        midiNote: 36,
        parameter: "level",
        value: 100
    })
);
throws("invalid XG variation connection", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "XG Variation Param",
        parameter: "connection",
        value: "parallel" as "system"
    })
);
throws("negative XG insertion value", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "XG Insertion Param",
        insertionNumber: 0,
        parameter: 2,
        value: -1
    })
);
throws("XG reverb type out of range", () =>
    MIDIUtils.fromAnalyzedMessage({
        type: "XG Reverb Param",
        parameter: "type",
        value: 0x80_00
    })
);

// GM2 only has the reverb and chorus macros 0-5, the others stay GS
for (const type of ["GS Reverb Param", "GS Chorus Param"] as const) {
    for (const [value, manufacturer] of [
        [5, 0x7f],
        [6, 0x41],
        [7, 0x41]
    ]) {
        checked++;
        const [{ data }] = MIDIUtils.fromAnalyzedMessage(
            { type, parameter: "macro", value },
            { preferredSystem: "gm2" }
        );
        if (data[0] === manufacturer) continue;
        failed++;
        failures.set(`GM2 ${type} macro ${value}`, hex(data));
    }
}

test("every message is the same after encoding and analyzing it again", () => {
    expect(
        Array.from(failures, ([key, example]) => `${key}\n    ${example}`)
    ).toEqual([]);
    expect(failed).toBe(0);
    // An analyzer that recognizes nothing would leave nothing to check
    expect(checked).toBeGreaterThan(1_400_000);
});

// XG plays no more than 200 cents, so a larger depth would come back as 200
test("a modulation depth of 600 cents has a part message in GS, not in XG", () => {
    const encode = (preferredSystem: "gs" | "xg") =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 0,
                parameter: "modulationDepth",
                value: 600
            },
            { preferredSystem }
        );
    expect(MIDIUtils.analyzeSysEx(encode("gs")[0].data)).toMatchObject([
        { parameter: "modulationDepth", value: 600 }
    ]);
    expect(() => encode("xg")).toThrow("600 cents");
});
