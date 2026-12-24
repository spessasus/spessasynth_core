// Checks the System Exclusive address tables that the analyzer and the encoder share:
// No two entries of a table share an address.
// Every address the analyzer looks up in a table is read as that table says.
// A switch case with its own rule must not take it first.
import { describe, expect, test } from "vitest";
import { MIDIUtils, SpessaLog } from "../../src";
import {
    GS_DRUM_PARAMETER_BY_ADDRESS,
    GS_EFFECT_PARAMETER_BY_ADDRESS,
    GS_EQUALIZER_PARAMETER_BY_ADDRESS,
    GS_INSERTION_PARAMETER_BY_ADDRESS,
    GS_PART_CONTROLLER_BY_ADDRESS,
    GS_PART_PARAMETER_BY_ADDRESS,
    GSChorusAddressMap,
    GSDelayAddressMap,
    GSDrumParamMap,
    GSEqualizerAddressMap,
    GSInsertionAddressMap,
    GSReverbAddressMap,
    OWN_RULE_PART_CONTROLLERS,
    PartControllerAddressMap,
    PartParamAddressMap,
    XG_CHORUS_LAYOUT,
    XG_DRUM_PARAMETER_BY_ADDRESS,
    XG_INSERTION_LAYOUT,
    XG_PART_CONTROLLER_BY_ADDRESS,
    XG_PART_PARAMETER_BY_ADDRESS,
    XG_REVERB_LAYOUT,
    XG_VARIATION_LAYOUT,
    XGDrumParamMap,
    type XGEffectLayout
} from "../../src/midi/midi_tools/sysex_data";

SpessaLog.setLogLevel(false, false, false);

const VALUE = 0x21;

function gs(a1: number, a2: number, a3: number) {
    const sum = a1 + a2 + a3 + VALUE;
    return new Uint8Array([
        0x41,
        0x10,
        0x42,
        0x12,
        a1,
        a2,
        a3,
        VALUE,
        (128 - (sum % 128)) % 128,
        0xf7
    ]);
}

function xg(a1: number, a2: number, a3: number) {
    return new Uint8Array([0x43, 0x10, 0x4c, a1, a2, a3, VALUE, 0xf7]);
}

describe("no two entries of a table share an address", () => {
    const tableSize = (table: object) => Object.keys(table).length;

    test("GS reverb, chorus and delay", () => {
        expect(
            tableSize(GSReverbAddressMap) +
                tableSize(GSChorusAddressMap) +
                tableSize(GSDelayAddressMap)
        ).toBe(GS_EFFECT_PARAMETER_BY_ADDRESS.size);
    });

    test("GS equalizer", () => {
        expect(tableSize(GSEqualizerAddressMap)).toBe(
            GS_EQUALIZER_PARAMETER_BY_ADDRESS.size
        );
    });

    test("GS insertion", () => {
        expect(tableSize(GSInsertionAddressMap)).toBe(
            GS_INSERTION_PARAMETER_BY_ADDRESS.size
        );
    });

    test("GS drum setup", () => {
        expect(tableSize(GSDrumParamMap)).toBe(
            GS_DRUM_PARAMETER_BY_ADDRESS.size
        );
    });

    test("XG drum setup", () => {
        expect(tableSize(XGDrumParamMap)).toBe(
            XG_DRUM_PARAMETER_BY_ADDRESS.size
        );
    });

    const controllers = Object.values(PartControllerAddressMap);

    test("XG part controllers", () => {
        expect(
            controllers.filter((a) => a?.xg !== undefined).length -
                OWN_RULE_PART_CONTROLLERS.xg.length
        ).toBe(XG_PART_CONTROLLER_BY_ADDRESS.size);
    });

    test("GS part controllers", () => {
        expect(
            controllers.filter((a) => a?.gs !== undefined).length -
                OWN_RULE_PART_CONTROLLERS.gs.length
        ).toBe(GS_PART_CONTROLLER_BY_ADDRESS.size);
    });

    // Rx. channel, random pan and pitch offset fine have their own rules, the tone map is GS only
    const plainParameters = tableSize(PartParamAddressMap) - 3;

    test("XG part parameters", () => {
        expect(plainParameters - 1).toBe(XG_PART_PARAMETER_BY_ADDRESS.size);
    });

    test("GS part parameters", () => {
        expect(plainParameters).toBe(GS_PART_PARAMETER_BY_ADDRESS.size);
    });

    for (const [name, layout] of [
        ["reverb", XG_REVERB_LAYOUT],
        ["chorus", XG_CHORUS_LAYOUT],
        ["variation", XG_VARIATION_LAYOUT],
        ["insertion", XG_INSERTION_LAYOUT]
    ] as const) {
        test(`XG ${name}`, () => {
            const l: XGEffectLayout = layout;
            const used = [l.type, l.type + 1, ...Object.values(l.named)];
            for (let i = 0; i < 6; i++) used.push(l.extra + i);
            for (let i = 0; i < 10; i++) {
                if (l.first !== undefined) used.push(l.first + i);
                if (l.wide !== undefined) used.push(l.wide + i * 2);
            }
            expect(new Set(used).size).toBe(used.length);
        });
    }
});

describe("every address is read as its table says", () => {
    const hex = (address: number) => address.toString(16);

    test("GS reverb, chorus and delay", () => {
        for (const [address, effect] of GS_EFFECT_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(gs(0x40, 0x01, address)),
                `40 01 ${hex(address)}`
            ).toMatchObject([{ ...effect, value: VALUE }]);
    });

    test("GS equalizer", () => {
        for (const [address, parameter] of GS_EQUALIZER_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(gs(0x40, 0x02, address)),
                `40 02 ${hex(address)}`
            ).toMatchObject([{ type: "GS Equalizer Param", parameter }]);
    });

    test("GS insertion", () => {
        for (const [address, parameter] of GS_INSERTION_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(gs(0x40, 0x03, address)),
                `40 03 ${hex(address)}`
            ).toMatchObject([{ type: "GS Insertion Param", parameter }]);
    });

    test("GS drum setup", () => {
        for (const [address, parameter] of GS_DRUM_PARAMETER_BY_ADDRESS) {
            // The GS table has a placeholder for the fine pitch, which GS lacks
            if (address > 0x0f) continue;
            expect(
                MIDIUtils.analyzeSysEx(gs(0x41, address, 36)),
                `41 0${hex(address)}`
            ).toMatchObject([{ type: "Map Drum Setup", parameter }]);
        }
    });

    test("XG drum setup", () => {
        for (const [address, parameter] of XG_DRUM_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(xg(0x30, 36, address)),
                `30 24 ${hex(address)}`
            ).toMatchObject([{ type: "Map Drum Setup", parameter }]);
    });

    // The high byte of a GS address picks the block (4x 1n xx or 4x 2n xx)
    const gsPart = (address: number) =>
        gs(0x40, ((address >> 8) << 4) | 1, address & 0xff);

    test("GS part controllers", () => {
        for (const [address, controller] of GS_PART_CONTROLLER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(gsPart(address)),
                hex(address)
            ).toMatchObject([
                { type: "Controller Change", controller, value: VALUE }
            ]);
    });

    test("XG part controllers", () => {
        for (const [address, controller] of XG_PART_CONTROLLER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(xg(0x08, 0, address)),
                `08 00 ${hex(address)}`
            ).toMatchObject([
                { type: "Controller Change", controller, value: VALUE }
            ]);
    });

    test("GS part parameters", () => {
        for (const [address, parameter] of GS_PART_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(gsPart(address)),
                hex(address)
            ).toMatchObject([
                { type: "Channel MIDI Param", parameter, value: VALUE }
            ]);
    });

    test("XG part parameters", () => {
        for (const [address, parameter] of XG_PART_PARAMETER_BY_ADDRESS)
            expect(
                MIDIUtils.analyzeSysEx(xg(0x08, 0, address)),
                `08 00 ${hex(address)}`
            ).toMatchObject([
                { type: "Channel MIDI Param", parameter, value: VALUE }
            ]);
    });

    for (const [name, type, a1, a2, layout] of [
        ["reverb", "XG Reverb Param", 0x02, 0x01, XG_REVERB_LAYOUT],
        ["chorus", "XG Chorus Param", 0x02, 0x01, XG_CHORUS_LAYOUT],
        ["variation", "XG Variation Param", 0x02, 0x01, XG_VARIATION_LAYOUT],
        ["insertion", "XG Insertion Param", 0x03, 0x00, XG_INSERTION_LAYOUT]
    ] as const) {
        test(`XG ${name}`, () => {
            for (const [parameter, address] of Object.entries(layout.named))
                expect(
                    MIDIUtils.analyzeSysEx(xg(a1, a2, address)),
                    parameter
                ).toMatchObject([{ type, parameter, value: VALUE }]);
        });
    }
});
