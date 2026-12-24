// Assertion tests for the ports of the GS and XG part messages.
// The analyzer gets the part that an address means on a port, and the encoder the address of a part.
// GS block 40 is for the parts of the message's own port. Block 50 is for the other port of the pair A and B.
// An XG part number counts from port A of the group of 4 ports.
import { describe, expect, test } from "vitest";
import { MIDIControllers, MIDIUtils, SpessaLog } from "../../../src";
import type { MIDISystem } from "../../../src/soundbank/types";
import { describeMessage } from "../../utils/describe_message";

SpessaLog.setLogLevel(false, false, false);

describe("the analyzer", () => {
    test("counts the part of a GS message from the port it arrives on", () => {
        const volume = MIDIUtils.gs(0x40, 0x11, 0x19, [100]);
        const partOn = (port: number) =>
            (MIDIUtils.analyzeSysEx(volume, port)[0] as { part: number }).part;
        expect(partOn(0)).toBe(0);
        expect(partOn(1)).toBe(16);
        // Port -1 has no parts
        expect(partOn(-1)).toBe(-1);
    });
});

function encode(
    message: Parameters<typeof MIDIUtils.fromAnalyzedMessage>[0],
    port: number,
    system: MIDISystem
) {
    const encoded = MIDIUtils.fromAnalyzedMessage(message, {
        port,
        preferredSystem: system
    });
    return encoded.map((m) => describeMessage([m.statusByte, ...m.data]));
}

describe("the encoder writes", () => {
    const velocitySense = (part: number) =>
        ({
            type: "Channel MIDI Param",
            part,
            parameter: "velocitySenseDepth",
            value: 80
        }) as const;
    const dryLevel = (part: number) =>
        ({
            type: "Channel MIDI Param",
            part,
            parameter: "dryLevel",
            value: 50
        }) as const;

    for (const [part, port, expected] of [
        [16, 1, "gs 40 11 1a 50"],
        [36, 2, "gs 40 15 1a 50"],
        [0, 1, "gs 50 11 1a 50"],
        [16, 0, "gs 50 11 1a 50"],
        // The second group
        [64, 5, "gs 50 11 1a 50"]
    ] as const)
        test(`GS part ${part} on port ${port} as ${expected}`, () => {
            expect(encode(velocitySense(part), port, "gs")).toEqual([expected]);
        });

    for (const [part, port, expected] of [
        [20, 1, "xg 08 14 11 32"],
        [84, 5, "xg 08 14 11 32"]
    ] as const)
        test(`XG part ${part} on port ${port} as ${expected}`, () => {
            expect(encode(dryLevel(part), port, "xg")).toEqual([expected]);
        });

    test("the channel of a controller within its port", () => {
        const volume = {
            type: "Controller Change",
            channel: 20,
            controller: MIDIControllers.mainVolume,
            value: 90
        } as const;
        expect(encode(volume, 1, "gs")).toEqual(["cc7 ch4=90"]);
    });

    test("nothing for a part that no address reaches from the port", () => {
        expect(() => encode(velocitySense(32), 1, "gs")).toThrow(
            "32 can not be addressed from port 1"
        );
        expect(() => encode(dryLevel(84), 0, "xg")).toThrow(
            "84 can not be addressed from port 0"
        );
    });

    test("an address that the analyzer reads as the same part", () => {
        const [encoded] = MIDIUtils.fromAnalyzedMessage(velocitySense(0), {
            port: 1
        });
        expect(MIDIUtils.analyzeSysEx(encoded.data, 1)).toEqual([
            velocitySense(0)
        ]);
    });
});
