// Assertion tests for the GS and XG parameters the synthesizer has no sound for (the Ignored Param result).
// The analyzer decodes them and the encoder writes them back byte for byte.
// The synthesizer and the state tracker pass them by.
// XG SCALE TUNING is not one of them, it decodes to Scale Tuning (section 6).
// The GS ones are in section 7.
// Usage: npx tsx tests/midi/sysex/ignored_param_test.ts
import {
    type AnalyzedMessage,
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor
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

// The message without F0, with F7
const xg = (...bytes: number[]) => [0x43, 0x10, 0x4c, ...bytes, 0xf7];

/**
 * Analyzes a message, checks that it gives one Ignored Param with the expected fields
 * and that encoding it again from the same port gives the same bytes.
 */
function checkIgnored(
    name: string,
    syx: number[],
    expected: Record<string, unknown>,
    port = 0
) {
    const results = MIDIUtils.analyzeSysEx(syx, port);
    const result = results[0];
    check(
        `${name}: one Ignored Param`,
        results.length === 1 && result.type === "Ignored Param",
        JSON.stringify(results)
    );
    if (result.type !== "Ignored Param") return;
    const wrong = Object.entries(expected).filter(
        ([key, value]) =>
            JSON.stringify(result[key as keyof typeof result]) !==
            JSON.stringify(value)
    );
    check(`${name}: fields`, wrong.length === 0, JSON.stringify(result));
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
            check(
                `${name}: no ${field}`,
                !Object.hasOwn(result, field),
                JSON.stringify(result)
            );
    const encoded = MIDIUtils.fromAnalyzedMessage(result, {
        port,
        deviceID: syx[1]
    });
    check(
        `${name}: encodes back`,
        encoded.length === 1 && hex(encoded[0].data) === hex(syx),
        encoded.map((e) => hex(e.data)).join(", ")
    );
}

// 1. The analyzer and the encoder, one message of each address kind
{
    checkIgnored("multi EQ type", xg(0x02, 0x40, 0x00, 0x01), {
        system: "xg",
        parameter: "multiEQType",
        data: [1]
    });
    checkIgnored("part EQ bass", xg(0x08, 0x01, 0x72, 0x40), {
        system: "xg",
        parameter: "partEQBass",
        part: 1,
        data: [0x40]
    });
    // XG part numbers count from the sender's group of 4 ports: port 1 is in the first group, port 4 in the second
    checkIgnored(
        "part EQ bass from port 1",
        xg(0x08, 0x01, 0x72, 0x40),
        { parameter: "partEQBass", part: 1, data: [0x40] },
        1
    );
    checkIgnored(
        "part EQ bass from port 4",
        xg(0x08, 0x01, 0x72, 0x40),
        { parameter: "partEQBass", part: 65, data: [0x40] },
        4
    );
    checkIgnored("detune", xg(0x08, 0x01, 0x09, 0x08, 0x00), {
        parameter: "detune",
        part: 1,
        data: [8, 0]
    });
    checkIgnored("drum filter cutoff", xg(0x30, 0x24, 0x0b, 0x40), {
        system: "xg",
        parameter: "drumFilterCutoff",
        drumMap: 2,
        key: 0x24,
        data: [0x40]
    });
    checkIgnored("drum EQ bass, setup 2", xg(0x31, 0x26, 0x20, 0x40), {
        parameter: "drumEQBass",
        drumMap: 3,
        key: 0x26,
        data: [0x40]
    });
    checkIgnored("AC1 insertion control depth", xg(0x03, 0x00, 0x10, 0x40), {
        parameter: "ac1InsertionControlDepth",
        insertionNumber: 0,
        data: [0x40]
    });
    checkIgnored("A/D part volume", xg(0x10, 0x01, 0x0b, 0x64), {
        parameter: "adVolume",
        adPart: 1,
        data: [0x64]
    });
    checkIgnored("plugin board part assign", xg(0x70, 0x00, 0x03, 0x02), {
        parameter: "pluginBoardPartAssign",
        board: 0,
        serial: 3,
        data: [2]
    });
    checkIgnored("source drum kit", xg(0x30, 0x24, 0x70, 0x7f, 0, 0, 0x24), {
        parameter: "drumSourceDrumKit",
        drumMap: 2,
        key: 0x24,
        data: [0x7f, 0, 0, 0x24]
    });
    // A device ID other than 0 is kept
    checkIgnored(
        "rcv pitch bend, device 3",
        [0x43, 0x13, 0x4c, 0x08, 0x02, 0x30, 0x00, 0xf7],
        { parameter: "rcvPitchBend", part: 2, data: [0] }
    );
}

// 2. What stays Other With Data: an address outside the tables, a part above 63, a cut off message,
// A spec byte without a name and an address that is decoded but ignores the value (Rcv CHANNEL 40-7E)
{
    for (const [name, syx] of [
        // 08 nn 7F is EQ TREBLE shape (table 3-7-3), 6F is past the part table
        ["no such address", xg(0x08, 0x01, 0x6f, 0x00)],
        ["not used multi EQ byte", xg(0x02, 0x40, 0x08, 0x00)],
        ["A/D part above 63", xg(0x10, 0x49, 0x00, 0x00)],
        ["detune cut off", xg(0x08, 0x01, 0x09, 0x08)],
        ["source drum kit cut off", xg(0x30, 0x24, 0x70, 0x7f, 0, 0)],
        ["Rcv CHANNEL 40", xg(0x08, 0x01, 0x04, 0x40)]
    ] as const) {
        const results = MIDIUtils.analyzeSysEx([...syx]);
        check(
            `${name}: Other With Data`,
            results.length === 1 && results[0].type === "Other With Data",
            JSON.stringify(results)
        );
    }
    // A part number above 63 reaches no part, like the other part parameters
    const high = MIDIUtils.analyzeSysEx(xg(0x08, 0x41, 0x72, 0x40))[0];
    check(
        "part EQ bass of part 41: part -1",
        high.type === "Ignored Param" && "part" in high && high.part === -1,
        JSON.stringify(high)
    );
}

// 3. The encoder refuses entries it can't write
{
    const throws = (name: string, message: AnalyzedMessage.Encodable) => {
        let threw = false;
        try {
            MIDIUtils.fromAnalyzedMessage(message);
        } catch {
            threw = true;
        }
        check(`encoder refuses ${name}`, threw);
    };
    throws("a wrong data length", {
        type: "Ignored Param",
        system: "xg",
        parameter: "detune",
        part: 0,
        data: [8]
    });
    throws("a part parameter without a part", {
        type: "Ignored Param",
        system: "xg",
        parameter: "partEQBass",
        data: [0x40]
    });
    throws("a part outside the port's group", {
        type: "Ignored Param",
        system: "xg",
        parameter: "partEQBass",
        part: 70,
        data: [0x40]
    });
    throws("a data byte above 127", {
        type: "Ignored Param",
        system: "xg",
        parameter: "multiEQType",
        data: [0x80]
    });
    throws("an A/D part above 63", {
        type: "Ignored Param",
        system: "xg",
        parameter: "adVolume",
        adPart: 0x50,
        data: [0x64]
    });
}

// 4. The synthesizer passes it by: nothing logged as unsupported or unrecognized, the snapshot stays the same
{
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
    check(
        "synth: no unsupported or unrecognized log",
        logs.every(
            (l) => !l.includes("Unsupported") && !l.includes("Other With Data")
        ),
        logs.join("\n")
    );
    check(
        "synth: snapshot unchanged",
        JSON.stringify(synth.getSnapshot()) === before
    );
}

// 5. The state tracker applies it and no part changes
{
    const midi = new MIDIBuilder({ name: "ignored", format: 1 });
    midi.addTrack("track 1");
    midi.tracks[0].pushEvents(MIDIUtils.reset(0, "xg"));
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
        check(
            "tracker: sysExAction apply",
            result.sysExAction === "apply",
            String(result.sysExAction)
        );
        check(
            "tracker: analyzed as Ignored Param",
            result.analyzed.length === 1 &&
                result.analyzed[0].type === "Ignored Param",
            JSON.stringify(result.analyzed)
        );
        check(
            "tracker: no part reached",
            result.parts.length === 0,
            JSON.stringify(result.parts)
        );
        check("tracker: no part state changed", state() === before);
    });
    check("tracker: the message was found", checked);
}

// 6. XG SCALE TUNING decodes to Scale Tuning like the GS one and writes back as XG when the preferred system is XG.
// The synthesizer plays it.
{
    const syx = xg(0x08, 0x00, 0x41, 0x40 + 20);
    const results = MIDIUtils.analyzeSysEx(syx);
    const result = results[0];
    check(
        "XG scale tuning C: one Scale Tuning",
        results.length === 1 &&
            result.type === "Scale Tuning" &&
            result.part === 0 &&
            result.note === 0 &&
            result.value === 20,
        JSON.stringify(results)
    );
    const b = MIDIUtils.analyzeSysEx(xg(0x08, 0x02, 0x4c, 0x40 - 10))[0];
    check(
        "XG scale tuning B: note 11, -10 cents",
        b.type === "Scale Tuning" &&
            b.part === 2 &&
            b.note === 11 &&
            b.value === -10,
        JSON.stringify(b)
    );
    if (result.type === "Scale Tuning") {
        const asXG = MIDIUtils.fromAnalyzedMessage(result, {
            preferredSystem: "xg",
            deviceID: 0x10
        });
        check(
            "XG scale tuning: encodes back as XG",
            asXG.length === 1 && hex(asXG[0].data) === hex(syx),
            asXG.map((e) => hex(e.data)).join(", ")
        );
        // The GS form is the default, part 0 is GS part 1 (40 11 40)
        const asGS = MIDIUtils.fromAnalyzedMessage(result);
        check(
            "XG scale tuning: GS form by default",
            asGS.length === 1 &&
                hex(asGS[0].data.slice(0, 8)) === "41 10 42 12 40 11 40 54",
            asGS.map((e) => hex(e.data)).join(", ")
        );
    }
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(xg(0x00, 0x00, 0x7e, 0x00));
    const before = synth.getSnapshot().midiChannels[0].octaveTuning[60];
    synth.systemExclusive(syx);
    const after = synth.getSnapshot().midiChannels[0].octaveTuning[60];
    check(
        "XG scale tuning C +20: key 60 of channel 0 is 20 cents higher",
        after - before === 20,
        `${before} -> ${after}`
    );
}

// 7. The GS parameters without sound
{
    // The message without F0, with the checksum and F7
    const gsMsg = (a1: number, a2: number, a3: number, ...data: number[]) =>
        MIDIUtils.gs(a1, a2, a3, data);
    checkIgnored("GS Rx PROGRAM CHANGE off", gsMsg(0x40, 0x11, 0x05, 0), {
        system: "gs",
        parameter: "rxProgramChange",
        part: 0,
        data: [0]
    });
    check(
        "GS Rx PROGRAM CHANGE: the example bytes",
        hex(gsMsg(0x40, 0x11, 0x05, 0)) === "41 10 42 12 40 11 05 00 2a f7",
        hex(gsMsg(0x40, 0x11, 0x05, 0))
    );
    // GS part 11 (0x1A) is channel 10
    checkIgnored(
        "GS keyboard range low, part 11",
        gsMsg(0x40, 0x1a, 0x1d, 0x24),
        {
            parameter: "keyboardRangeLow",
            part: 10,
            data: [0x24]
        }
    );
    checkIgnored("GS keyboard range high", gsMsg(0x40, 0x10, 0x1e, 0x60), {
        parameter: "keyboardRangeHigh",
        part: 9,
        data: [0x60]
    });
    checkIgnored("GS output assign", gsMsg(0x40, 0x41, 0x21, 2), {
        parameter: "outputAssign",
        part: 0,
        data: [2]
    });
    // Block B from port 0 reaches the parts of port 1
    checkIgnored("GS Rx PANPOT, block B", gsMsg(0x50, 0x11, 0x0d, 0), {
        parameter: "rxPanpot",
        part: 16,
        data: [0]
    });
    checkIgnored(
        "GS Rx PANPOT, block B from port 1",
        gsMsg(0x50, 0x11, 0x0d, 0),
        { parameter: "rxPanpot", part: 0, data: [0] },
        1
    );
    // Block B from position 2 of a group reaches nothing at all
    const dropped = MIDIUtils.analyzeSysEx(gsMsg(0x50, 0x11, 0x0d, 0), 2);
    check(
        "GS Rx PANPOT, block B from port 2: Other With Data",
        dropped.length === 1 && dropped[0].type === "Other With Data",
        JSON.stringify(dropped)
    );
    const reserve = [10, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0];
    checkIgnored("GS partial reserve", gsMsg(0x40, 0x01, 0x10, ...reserve), {
        system: "gs",
        parameter: "partialReserve",
        data: reserve
    });
    // The SC-55 REVERB SEND LEVEL TO CHORUS reaches one device port like PARTIAL RESERVE
    checkIgnored("GS reverb send to chorus", gsMsg(0x40, 0x01, 0x36, 0x20), {
        system: "gs",
        parameter: "reverbSendToChorus",
        devicePort: 0,
        data: [0x20]
    });
    checkIgnored(
        "GS reverb send to chorus, block B",
        gsMsg(0x50, 0x01, 0x36, 0x20),
        { parameter: "reverbSendToChorus", devicePort: 1, data: [0x20] }
    );
    // Rx BANK SELECT stays a decoded value only
    checkIgnored("GS Rx BANK SELECT", gsMsg(0x40, 0x12, 0x23, 0), {
        parameter: "rxBankSelect",
        part: 1,
        data: [0]
    });
    checkIgnored("GS Rx BANK SELECT LSB", gsMsg(0x40, 0x12, 0x24, 1), {
        parameter: "rxBankSelectLSB",
        part: 1,
        data: [1]
    });

    // Every receive switch a GS bulk dump emits (40 1x 03-12) is decoded for every part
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
    let allDecoded = true;
    for (let part = 0; part < 16; part++)
        for (let i = 0; i < 16; i++) {
            const syx = gsMsg(0x40, 0x10 | part, 0x03 + i, 1);
            const result = MIDIUtils.analyzeSysEx(syx)[0];
            const back =
                result.type === "Ignored Param"
                    ? MIDIUtils.fromAnalyzedMessage(result)
                    : [];
            if (
                result.type !== "Ignored Param" ||
                result.parameter !== names[i] ||
                !("part" in result) ||
                back.length !== 1 ||
                hex(back[0].data) !== hex(syx)
            )
                allDecoded = false;
        }
    check(
        "GS: the 16 receive switches of the 16 parts decode and encode",
        allDecoded
    );

    // Cut off, or a data byte above 127
    for (const [name, syx] of [
        ["partial reserve cut off", gsMsg(0x40, 0x01, 0x10, 1, 2, 3)],
        ["no data", [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x05]],
        ["unnamed byte 40 1x 25", gsMsg(0x40, 0x11, 0x25, 0)]
    ] as const) {
        const results = MIDIUtils.analyzeSysEx([...syx]);
        check(
            `GS ${name}: Other With Data`,
            results.length === 1 && results[0].type === "Other With Data",
            JSON.stringify(results)
        );
    }

    const throwsGS = (name: string, message: AnalyzedMessage.Encodable) => {
        let threw = false;
        try {
            MIDIUtils.fromAnalyzedMessage(message);
        } catch {
            threw = true;
        }
        check(`encoder refuses ${name}`, threw);
    };
    throwsGS("a GS part parameter without a part", {
        type: "Ignored Param",
        system: "gs",
        parameter: "rxPanpot",
        data: [0]
    });
    throwsGS("a GS wrong data length", {
        type: "Ignored Param",
        system: "gs",
        parameter: "partialReserve",
        data: [0]
    });
    throwsGS("a GS data byte above 127", {
        type: "Ignored Param",
        system: "gs",
        parameter: "rxPanpot",
        part: 0,
        data: [0x80]
    });
    throwsGS("an XG name in a GS entry", {
        type: "Ignored Param",
        system: "gs",
        parameter: "detune",
        part: 0,
        data: [0]
    });

    // PARTIAL RESERVE reaches the 16 parts of one device port: block A the sender's, block B the other of the pair
    checkIgnored(
        "GS partial reserve, device port",
        gsMsg(0x40, 0x01, 0x10, ...reserve),
        {
            devicePort: 0
        }
    );
    checkIgnored(
        "GS partial reserve, block B",
        gsMsg(0x50, 0x01, 0x10, ...reserve),
        { devicePort: 1, data: reserve }
    );
    checkIgnored(
        "GS partial reserve, block B from port 1",
        gsMsg(0x50, 0x01, 0x10, ...reserve),
        { devicePort: 0 },
        1
    );
    checkIgnored(
        "GS partial reserve from port 3",
        gsMsg(0x40, 0x01, 0x10, ...reserve),
        { devicePort: 3 },
        3
    );
    throwsGS("a device port the sender can't reach", {
        type: "Ignored Param",
        system: "gs",
        parameter: "partialReserve",
        devicePort: 5,
        data: reserve
    });
    throwsGS("a partial reserve without a device port", {
        type: "Ignored Param",
        system: "gs",
        parameter: "partialReserve",
        data: reserve
    });

    // The synthesizer passes it by: the part still takes the program change with Rx PROGRAM CHANGE off
    const synth = new SpessaSynthProcessor(44_100);
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00]));
    synth.systemExclusive(gsMsg(0x40, 0x11, 0x05, 0));
    synth.systemExclusive(gsMsg(0x40, 0x11, 0x06, 0));
    synth.systemExclusive(gsMsg(0x40, 0x01, 0x10, ...reserve));
    synth.programChange(0, 5);
    check(
        "synth: Rx PROGRAM CHANGE off still changes the program",
        synth.midiChannels[0].patch.program === 5,
        String(synth.midiChannels[0].patch.program)
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All checks passed");
