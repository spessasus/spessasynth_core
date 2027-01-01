// Assertion tests for the shared synth rules (system, part, controller and receive rules).
import { describe, expect, test } from "vitest";
import {
    gsIgnoredFromPort,
    sysExDeviceMatches,
    type SysExAction,
    sysExAction,
    sysExResetSystem
} from "../../src/midi/midi_tools/state_tracker/system_rules";
import {
    acceptsBankLSB,
    acceptsBankMSB,
    acceptsNRPNDataEntry,
    acceptsRxPort,
    applyGSPartMode,
    applyProgramChange,
    applySetDrums,
    defaultDrumMap,
    defaultPortamentoNote,
    defaultRxChannel,
    defaultRxPort,
    drumFlagFollowsRequest,
    hasEquivalentChannelForm,
    isDefaultDrumPart,
    isMonoPart,
    isProtectedDrumPart,
    monoRestoreNote,
    PART_MODE_REFUSED,
    PART_MODE_SET_DRUMS,
    PART_MODE_SET_DRUMS_PROGRAM_0,
    PART_RESET_PARAMETERS,
    partMIDIKeyShift,
    rxChannelAfterRxPort,
    rxPortFromSender,
    selectsUserDrumSet,
    SET_DRUMS_COMMIT,
    SET_DRUMS_REFUSED,
    SET_DRUMS_UNCHANGED,
    xgPartModeAction
} from "../../src/midi/midi_tools/state_tracker/part_rules";
import {
    CONTROLLER_RESET_REPLAY,
    CONTROLLER_RESET_SKIP,
    CONTROLLER_RESET_WRITE,
    DEFAULT_MIDI_CONTROLLERS,
    RP_15_PITCH_WHEEL,
    RP_15_PRESSURE,
    RP_15_RESET_CC_NUMS,
    channelResetAction,
    parameterSelectChange,
    resetParameterSelection,
    selectedParameter,
    writeControllerTable
} from "../../src/midi/midi_tools/state_tracker/controller_rules";
import { DEFAULT_CHANNEL_MIDI_PARAMETERS } from "../../src";
import { buildReceiveTable } from "../../src/midi/midi_tools/state_tracker/receive_rules";
import {
    gsBlockFor,
    gsPartAddress,
    gsRxAddress,
    gsRxPortAddress,
    xgPartAddress,
    xgRxAddress
} from "../../src/midi/midi_tools/midi_utils/addresses";
import {
    type AnalyzedMessage,
    type MIDIController,
    MIDIControllers,
    type MIDIPatch,
    type MIDISystem,
    MIDIUtils
} from "../../src";
import {
    getDefaultBank,
    requestsDrums
} from "../../src/midi/bank_select_hacks";
import { CONTROLLER_TABLE_SIZE } from "../../src/midi/midi_constants";

const GM_ON = [0x7e, 0x7f, 0x09, 0x01, 0xf7];
const GM_OFF = [0x7e, 0x7f, 0x09, 0x02, 0xf7];
const GS_RESET = MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00]);
const XG_ON = MIDIUtils.xg(0x00, 0x00, 0x7e, [0x00]);
const GS_PART_VOLUME = MIDIUtils.gs(0x40, 0x11, 0x19, [100]);
// The block for the other port of a pair (A and B)
const BLOCK_50_RESET = MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00]);
const BLOCK_50_VOLUME = MIDIUtils.gs(0x50, 0x00, 0x04, [127]);

// The first ports of the song. Every 4 ports are a group
const PORTS = [0, 1, 2, 3, 4, 5, 6, 7];

describe("a System Exclusive resets", () => {
    for (const [name, syx, system] of [
        ["GS reset", GS_RESET, "gs"],
        ["GS reset to block 50", BLOCK_50_RESET, "gs"],
        // No device goes to GM (verified on hardware)
        ["GS exit", MIDIUtils.gs(0x40, 0x00, 0x7f, [0x7f]), "gs"],
        ["single module mode", MIDIUtils.gs(0x00, 0x00, 0x7f, [0x00]), "gs"],
        ["double module mode", MIDIUtils.gs(0x00, 0x00, 0x7f, [0x01]), "gs"],
        ["XG System On", XG_ON, "xg"],
        ["XG all parameter reset", MIDIUtils.xg(0, 0, 0x7f, [0x00]), "xg"],
        // Real files have these. The device is in XG from the start, so it can ignore them
        [
            "XG System On in the form of a bulk dump",
            [0x43, 0x00, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
            "xg"
        ],
        [
            "XG System On with the device byte FF",
            [0x43, 0xff, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
            "xg"
        ],
        ["GM System On", GM_ON, "gm"],
        ["GM System Off", GM_OFF, "gs"],
        ["GM2 System On", [0x7e, 0x7f, 0x09, 0x03, 0xf7], "gm2"]
    ] satisfies [string, number[], MIDISystem][]) {
        test(`to ${system}: ${name}`, () => {
            expect(sysExResetSystem(syx)).toBe(system);
            expect(MIDIUtils.analyzeSysEx(syx)).toEqual([
                {
                    type: "Global MIDI Param",
                    parameter: "system",
                    value: system
                }
            ]);
        });
    }
});

describe("a System Exclusive is no reset", () => {
    for (const [name, syx] of [
        ["a GS mode set of 1", MIDIUtils.gs(0x40, 0x00, 0x7f, [0x01])],
        ["a module mode of 2", MIDIUtils.gs(0x00, 0x00, 0x7f, [0x02])],
        // Like the next three it sets no other parameter either
        [
            "a data byte above 127",
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x85, 0x00, 0xf7]
        ],
        [
            "a cut off GS reset",
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0xf7]
        ],
        ["a cut off XG System On", [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0xf7]],
        ["two bytes", [0x41, 0x10]],
        [
            "a request for XG System On",
            [0x43, 0x30, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]
        ],
        ["an unknown GM message", [0x7e, 0x7f, 0x09, 0x04, 0xf7]],
        ["GM System On as realtime", [0x7f, 0x7f, 0x09, 0x01, 0xf7]],
        ["a GS part volume", GS_PART_VOLUME],
        ["a GS reset with Yamaha's ID", [0x43, ...GS_RESET.slice(1)]],
        ["XG System On with Roland's ID", [0x41, ...XG_ON.slice(1)]]
    ] satisfies [string, number[]][]) {
        test(name, () => {
            expect(sysExResetSystem(syx)).toBeUndefined();
        });
    }
});

test("a System Exclusive reaches the device ID it names, or every device", () => {
    expect(sysExDeviceMatches(GS_PART_VOLUME, 0x10)).toBe(true);
    expect(sysExDeviceMatches(GS_PART_VOLUME, 0x11)).toBe(false);
    expect(sysExDeviceMatches(GM_ON, 0x11)).toBe(true);
    // A device ID of -1 takes every message
    expect(sysExDeviceMatches(GS_PART_VOLUME, -1)).toBe(true);
});

describe("GS block 50 to 5F", () => {
    test("is ignored from the third and fourth port of a group", () => {
        const ignored = [-1, ...PORTS].filter((port) =>
            gsIgnoredFromPort(BLOCK_50_VOLUME, port)
        );
        expect(ignored).toEqual([2, 3, 6, 7]);
        const part = MIDIUtils.gs(0x51, 0x02, 0x3c, [0x40]);
        expect(gsIgnoredFromPort(part, 2)).toBe(true);
    });

    test("is the only one with that rule", () => {
        const block40 = MIDIUtils.gs(0x40, 0x00, 0x04, [0x00]);
        const yamaha = [0x43, ...BLOCK_50_VOLUME.slice(1)];
        expect(gsIgnoredFromPort(block40, 3)).toBe(false);
        expect(gsIgnoredFromPort(yamaha, 2)).toBe(false);
        expect(gsIgnoredFromPort(XG_ON, 2)).toBe(false);
    });
});

describe("the synth", () => {
    for (const [name, action, syx, port, deviceID] of [
        ["ignores a port select", "ignore", [0xf5, 0x02, 0xf7], 0, -1],
        [
            "ignores a message for another device",
            "ignore",
            GS_PART_VOLUME,
            0,
            0x11
        ],
        ["ignores a reset for another device", "ignore", GS_RESET, 0, 0x11],
        ["ignores block 50 from port C", "ignore", BLOCK_50_VOLUME, 2, -1],
        [
            "ignores a reset to block 50 from port C",
            "ignore",
            BLOCK_50_RESET,
            2,
            -1
        ],
        ["resets with a GS reset", "gs", GS_RESET, 0, -1],
        ["resets with GM System On", "gm", GM_ON, 0, -1],
        ["resets with GM System Off", "gs", GM_OFF, 0, -1],
        // In every mode, GM included (verified on hardware)
        ["applies a GS part message", "apply", GS_PART_VOLUME, 0, -1],
        [
            "applies an XG part message",
            "apply",
            MIDIUtils.xg(0x08, 0x00, 0x0b, [100]),
            0,
            -1
        ],
        [
            "applies a module mode above 127",
            "apply",
            [0x41, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x81, 0x00, 0xf7],
            0,
            -1
        ]
    ] satisfies [string, SysExAction, number[], number, number][]) {
        test(name, () => {
            expect(sysExAction(syx, port, deviceID)).toBe(action);
        });
    }
});

const patch = (
    bankMSB: number,
    bankLSB: number,
    program: number,
    isGMGSDrum: boolean
) => ({ bankMSB, bankLSB, program, isGMGSDrum });

describe("a bank select", () => {
    test("is ignored in GM and received in GM2, GS and XG", () => {
        expect(acceptsBankMSB(false, "gm", 0, 8)).toBe(false);
        expect(acceptsBankLSB(false, "gm")).toBe(false);
        for (const system of ["gm2", "gs", "xg"] as const) {
            expect(acceptsBankMSB(false, system, 0, 8), system).toBe(true);
            expect(acceptsBankLSB(false, system), system).toBe(true);
        }
    });

    test("only selects drum banks on the protected drum part of XG", () => {
        const received = [0, 8, 120, 126, 127].filter((bank) =>
            acceptsBankMSB(false, "xg", 9, bank)
        );
        expect(received).toEqual([120, 126, 127]);
        expect(acceptsBankMSB(false, "xg", 25, 0)).toBe(false);
        expect(acceptsBankMSB(false, "xg", 3, 0)).toBe(true);
        expect(acceptsBankMSB(false, "gm2", 9, 121)).toBe(true);
    });

    test("from a System Exclusive is received in GM too, the protected drum part still decides", () => {
        expect(acceptsBankMSB(true, "gm", 0, 8)).toBe(true);
        expect(acceptsBankLSB(true, "gm")).toBe(true);
        expect(acceptsBankMSB(true, "gs", 0, 8)).toBe(true);
        expect(acceptsBankMSB(true, "xg", 9, 127)).toBe(true);
        expect(acceptsBankMSB(true, "xg", 9, 0)).toBe(false);
    });
});

describe("an NRPN", () => {
    const { dataEntryMSB, dataEntryLSB } = MIDIControllers;
    const number = (msb: number, lsb: number) => (msb << 7) | lsb;
    const vibratoRate = number(1, 0x08);

    test("is ignored in GM and received in GM2, GS and XG", () => {
        expect(acceptsNRPNDataEntry("gm", vibratoRate, dataEntryMSB)).toBe(
            false
        );
        for (const system of ["gm2", "gs", "xg"] as const)
            expect(
                acceptsNRPNDataEntry(system, vibratoRate, dataEntryMSB)
            ).toBe(true);
        // The null never applies
        expect(acceptsNRPNDataEntry("gs", number(127, 127), dataEntryMSB)).toBe(
            false
        );
    });

    test("only listens to the LSB if it is one of the AWE32", () => {
        for (const [nrpn, expected] of [
            [vibratoRate, false],
            // Drum level
            [number(0x1a, 36), false],
            // SoundFont 2
            [number(120, 8), false],
            [number(127, 8), true]
        ] as const)
            expect(acceptsNRPNDataEntry("gs", nrpn, dataEntryLSB)).toBe(
                expected
            );
        expect(acceptsNRPNDataEntry("gm", number(127, 8), dataEntryLSB)).toBe(
            false
        );
    });
});

test("channel 10 of every port is a drum part by default, only XG protects it", () => {
    const channels = [3, 9, 10, 25, 41];
    expect(channels.filter((c) => isDefaultDrumPart(c))).toEqual([9, 25, 41]);
    expect(channels.filter((c) => isProtectedDrumPart("xg", c))).toEqual([
        9, 25, 41
    ]);
    expect(isProtectedDrumPart("gm2", 9)).toBe(false);
});

describe("a program change", () => {
    // The part's drum map and patch after it
    const change = (
        before: MIDIPatch,
        system: MIDISystem,
        channel: number,
        drumMap: number,
        program: number
    ) => {
        const after = { ...before };
        const map = applyProgramChange(
            after,
            system,
            channel,
            drumMap,
            program
        );
        return [map, after];
    };
    const drums = patch(0, 5, 0, true);
    const xgDrums = patch(127, 0, 0, false);

    test("turns the drum flag into the drum bank in XG and GM2", () => {
        expect(change(drums, "xg", 9, 2, 10)).toEqual([
            2,
            patch(127, 0, 10, false)
        ]);
        expect(change(drums, "gm2", 3, 0, 0)).toEqual([
            0,
            patch(120, 0, 0, false)
        ]);
    });

    test("keeps the drum flag and the drum map in GS", () => {
        for (const map of [0, 1])
            expect(change(drums, "gs", 3, map, 7)).toEqual([
                map,
                patch(0, 5, 7, true)
            ]);
    });

    test("to a drum kit gives a melodic XG part Drum Setup 2, which is map 3", () => {
        expect(change(drums, "xg", 3, 0, 10)).toEqual([
            3,
            patch(127, 0, 10, false)
        ]);
    });

    test("to a melodic voice takes Drum Setup 2 away again", () => {
        expect(change(patch(0, 0, 0, false), "xg", 3, 3, 4)).toEqual([
            0,
            patch(0, 0, 4, false)
        ]);
    });

    test("to another drum kit keeps Drum Setup 1, which is map 2", () => {
        for (const channel of [3, 9])
            expect(change(xgDrums, "xg", channel, 2, 1)).toEqual([
                2,
                patch(127, 0, 1, false)
            ]);
    });
});

describe("a drum patch", () => {
    const drums = patch(0, 0, 64, true);

    test("selects a User Drum Set in GS and GM", () => {
        expect(selectsUserDrumSet(drums, "gs", undefined)).toBe(true);
        expect(selectsUserDrumSet(drums, "gm", undefined)).toBe(true);
        expect(selectsUserDrumSet(drums, "xg", undefined)).toBe(false);
        expect(selectsUserDrumSet(drums, "gm2", undefined)).toBe(false);
    });

    test("selects none in the SC-55 map", () => {
        const sc55 = patch(0, 1, 64, true);
        expect(selectsUserDrumSet(sc55, "gs", undefined)).toBe(false);
    });

    test("selects none when the sound bank has a kit at its program", () => {
        const otherKit = patch(0, 0, 0, true);
        expect(selectsUserDrumSet(drums, "gs", drums)).toBe(false);
        expect(selectsUserDrumSet(drums, "gs", otherKit)).toBe(true);
    });

    test("must be one, a melodic patch selects no User Drum Set", () => {
        const melodic = patch(0, 0, 64, false);
        expect(selectsUserDrumSet(melodic, "gs", undefined)).toBe(false);
    });
});

describe("turning the drums of a part", () => {
    // What it did and the patch after it
    const setDrums = (
        before: MIDIPatch,
        system: MIDISystem,
        channel: number,
        isDrum: boolean
    ) => {
        const after = { ...before };
        return [applySetDrums(after, system, channel, isDrum), after];
    };

    // A leftover drum flag would force drums on whatever bank comes next
    test("on selects the drum bank in XG and clears the drum flag", () => {
        expect(setDrums(patch(0, 0, 5, true), "xg", 3, true)).toEqual([
            SET_DRUMS_COMMIT,
            patch(127, 0, 5, false)
        ]);
        for (const drumFlag of [true, false])
            expect(setDrums(patch(127, 0, 5, drumFlag), "xg", 3, true)).toEqual(
                [SET_DRUMS_UNCHANGED, patch(127, 0, 5, false)]
            );
    });

    test("off is refused on the protected drum part of XG", () => {
        expect(setDrums(patch(127, 0, 5, true), "xg", 9, false)).toEqual([
            SET_DRUMS_REFUSED,
            patch(127, 0, 5, false)
        ]);
    });

    test("off selects the melodic bank in GM2", () => {
        expect(setDrums(patch(120, 0, 0, false), "gm2", 9, false)).toEqual([
            SET_DRUMS_COMMIT,
            patch(121, 0, 0, false)
        ]);
    });

    test("on only sets the drum flag in GS", () => {
        const drums = patch(0, 0, 0, true);
        expect(setDrums(patch(0, 0, 0, false), "gs", 3, true)).toEqual([
            SET_DRUMS_COMMIT,
            drums
        ]);
        expect(setDrums(drums, "gs", 3, true)).toEqual([
            SET_DRUMS_UNCHANGED,
            drums
        ]);
    });
});

describe("a part mode", () => {
    test("in XG selects program 0 when it turns a melodic part into drums", () => {
        expect(xgPartModeAction("xg", 3, 2, false)).toBe(
            PART_MODE_SET_DRUMS_PROGRAM_0
        );
        expect(xgPartModeAction("xg", 3, 2, true)).toBe(PART_MODE_SET_DRUMS);
        expect(xgPartModeAction("xg", 3, 0, true)).toBe(PART_MODE_SET_DRUMS);
    });

    test("in XG can't make the protected drum part melodic, in GM2 it can", () => {
        expect(xgPartModeAction("xg", 9, 0, true)).toBe(PART_MODE_REFUSED);
        expect(xgPartModeAction("gm2", 9, 0, true)).toBe(PART_MODE_SET_DRUMS);
    });

    test("in GS resets the bank and keeps the tone map", () => {
        const changed = patch(8, 3, 20, false);
        applyGSPartMode(changed, 1);
        expect(changed).toEqual(patch(0, 3, 20, true));
        applyGSPartMode(changed, 0);
        expect(changed).toEqual(patch(0, 3, 20, false));
    });
});

describe("drums", () => {
    test("are asked for by the drum flag in GS, by bank 127 in XG and by bank 120 in GM2", () => {
        const flag = patch(0, 0, 0, true);
        const bank120 = patch(120, 0, 0, false);
        const bank127 = patch(127, 0, 0, false);
        expect(requestsDrums(flag, "gs", false)).toBe(true);
        expect(requestsDrums(bank127, "gs", false)).toBe(false);
        expect(requestsDrums(bank127, "xg", false)).toBe(true);
        expect(requestsDrums(bank120, "gm2", false)).toBe(true);
    });

    test("are asked for by bank 126 only on channel 10 of XG", () => {
        const bank126 = patch(126, 0, 0, false);
        expect(requestsDrums(bank126, "xg", true)).toBe(true);
        expect(requestsDrums(bank126, "xg", false)).toBe(false);
        expect(requestsDrums(bank126, "gm2", true)).toBe(false);
    });

    test("follow the request in GS and GM", () => {
        expect(drumFlagFollowsRequest("gs")).toBe(true);
        expect(drumFlagFollowsRequest("gm")).toBe(true);
        expect(drumFlagFollowsRequest("xg")).toBe(false);
        expect(drumFlagFollowsRequest("gm2")).toBe(false);
    });
});

describe("a part starts", () => {
    test("with the drum map of its system on channel 10", () => {
        expect(defaultDrumMap("gs", 9)).toBe(1);
        expect(defaultDrumMap("gm2", 9)).toBe(1);
        expect(defaultDrumMap("xg", 25)).toBe(2);
        expect(defaultDrumMap("gs", 3)).toBe(0);
    });

    test("on its own channel and port", () => {
        expect(defaultRxChannel(20)).toBe(20);
        expect(defaultRxPort(20)).toBe(1);
        expect(defaultRxPort(3)).toBe(0);
    });

    test("with a portamento note only in XG", () => {
        expect(defaultPortamentoNote("xg")).toBe(60);
        expect(defaultPortamentoNote("gs")).toBe(-1);
    });

    test("with bank 121 in GM2 and 0 in the other systems", () => {
        expect(getDefaultBank("gm2")).toBe(121);
        expect(getDefaultBank("gs")).toBe(0);
        expect(getDefaultBank("xg")).toBe(0);
    });
});

test("a part reset puts back every parameter except the tone map, which has a rule of its own", () => {
    expect(new Set([...PART_RESET_PARAMETERS, "toneMap0"])).toEqual(
        new Set(Object.keys(DEFAULT_CHANNEL_MIDI_PARAMETERS))
    );
});

test("the key shifts of a part add up, a drum part has none", () => {
    expect(partMIDIKeyShift(false, 2, 3)).toBe(5);
    expect(partMIDIKeyShift(false, -12, 0)).toBe(-12);
    expect(partMIDIKeyShift(true, 2, 3)).toBe(0);
});

test("only a melodic part can be mono", () => {
    expect(isMonoPart(false, false)).toBe(true);
    expect(isMonoPart(false, true)).toBe(false);
    expect(isMonoPart(true, false)).toBe(false);
});

test("releasing the sounding key of a mono part plays the highest held one again", () => {
    const held = new Array<boolean>(128).fill(false);
    expect(monoRestoreNote(held, 60, 60)).toBe(-1);
    held[50] = true;
    held[70] = true;
    expect(monoRestoreNote(held, 60, 60)).toBe(70);
    expect(monoRestoreNote(held, 70, 60)).toBe(-1);
});

const {
    dataEntryMSB,
    dataEntryLSB,
    mainVolume,
    nonRegisteredParameterLSB,
    nonRegisteredParameterMSB,
    portamentoControl,
    registeredParameterLSB,
    registeredParameterMSB
} = MIDIControllers;

describe("the controller table", () => {
    test("joins the data entry MSB and LSB", () => {
        const table = new Int16Array(CONTROLLER_TABLE_SIZE);
        writeControllerTable(table, dataEntryMSB, 12);
        expect(table[dataEntryMSB]).toBe(12 << 7);
        writeControllerTable(table, dataEntryLSB, 34);
        expect(table[dataEntryMSB]).toBe((12 << 7) | 34);
        expect(table[dataEntryLSB]).toBe(34 << 7);
        writeControllerTable(table, dataEntryMSB, 13);
        expect(table[dataEntryMSB]).toBe((13 << 7) | 34);
    });

    for (const [name, controller, isRegistered] of [
        ["RPN MSB", registeredParameterMSB, true],
        ["RPN LSB", registeredParameterLSB, true],
        ["NRPN MSB", nonRegisteredParameterMSB, false],
        ["NRPN LSB", nonRegisteredParameterLSB, false]
    ] as const) {
        test(`loses its data entry when an ${name} selects a parameter`, () => {
            const table = new Int16Array(CONTROLLER_TABLE_SIZE);
            writeControllerTable(table, dataEntryMSB, 12);
            // The last parameter was of the other kind
            expect(
                parameterSelectChange(table, controller, !isRegistered)
            ).toBe(isRegistered);
            expect(table[dataEntryMSB]).toBe(0);
        });
    }

    // The last LSB that was sent counts, also one from before the selection (SF2 section 9.6.1)
    test("keeps its data entry when an NRPN of SoundFont 2 is selected", () => {
        const table = new Int16Array(CONTROLLER_TABLE_SIZE);
        writeControllerTable(table, dataEntryLSB, 34);
        writeControllerTable(table, nonRegisteredParameterMSB, 120);
        for (const controller of [
            nonRegisteredParameterMSB,
            nonRegisteredParameterLSB
        ]) {
            expect(parameterSelectChange(table, controller, true)).toBe(false);
            expect(table[dataEntryMSB]).toBe(34);
        }
        parameterSelectChange(table, registeredParameterMSB, false);
        expect(table[dataEntryMSB]).toBe(0);
    });

    test("keeps its data entry when another controller changes", () => {
        const table = new Int16Array(CONTROLLER_TABLE_SIZE);
        writeControllerTable(table, dataEntryMSB, 12);
        expect(parameterSelectChange(table, mainVolume, false)).toBe(false);
        expect(parameterSelectChange(table, mainVolume, true)).toBe(true);
        expect(table[dataEntryMSB]).toBe(12 << 7);
    });

    test("joins the MSB and LSB of the selected parameter", () => {
        const table = new Int16Array(CONTROLLER_TABLE_SIZE);
        writeControllerTable(table, registeredParameterMSB, 0);
        writeControllerTable(table, registeredParameterLSB, 5);
        writeControllerTable(table, nonRegisteredParameterMSB, 0x7f);
        writeControllerTable(table, nonRegisteredParameterLSB, 0x7f);
        expect(selectedParameter(table, true)).toBe(5);
        expect(selectedParameter(table, false)).toBe(0x3f_ff);
    });
});

describe("a channel reset", () => {
    const controllersWith = (action: number) =>
        Array.from({ length: 128 }, (_, controller) => controller).filter(
            (controller) => channelResetAction(controller) === action
        );

    test("skips the data entry, CC 84 and the parameter selection", () => {
        expect(controllersWith(CONTROLLER_RESET_SKIP)).toEqual([
            dataEntryMSB,
            portamentoControl,
            nonRegisteredParameterLSB,
            nonRegisteredParameterMSB,
            registeredParameterLSB,
            registeredParameterMSB
        ]);
    });

    test("only writes the channel mode messages and sends the others again", () => {
        expect(controllersWith(CONTROLLER_RESET_WRITE)).toEqual([
            120, 121, 122, 123, 124, 125, 126, 127
        ]);
        expect(controllersWith(CONTROLLER_RESET_REPLAY)).toHaveLength(
            128 - 6 - 8
        );
    });

    test("selects no parameter and clears the data entry", () => {
        const table = new Int16Array(CONTROLLER_TABLE_SIZE).fill(5 << 7);
        expect(resetParameterSelection(table)).toBe(true);
        expect(selectedParameter(table, true)).toBe(0x3f_ff);
        expect(selectedParameter(table, false)).toBe(0x3f_ff);
        expect(table[dataEntryMSB]).toBe(0);
        expect(table[dataEntryLSB]).toBe(0);
        expect(table[mainVolume]).toBe(5 << 7);
    });

    test("puts the expression back to 127", () => {
        expect(DEFAULT_MIDI_CONTROLLERS[MIDIControllers.expression]).toBe(
            127 << 7
        );
    });
});

test("Reset All Controllers resets 10 controllers, the pitch wheel and the pressure", () => {
    // SFe 4.0, section 11.5
    expect(RP_15_RESET_CC_NUMS.toString()).toBe(
        "1,11,64,65,66,67,101,100,99,98"
    );
    expect(RP_15_PITCH_WHEEL).toBe(8192);
    expect(RP_15_PRESSURE).toBe(0);
});

describe("the receive table", () => {
    const rxChannels = [0, 0, -1, 5, 17];
    const table = new Array<number[]>();
    buildReceiveTable([0, 1, 2, 3, 4], (part) => rxChannels[part], table);

    test("lists the parts of each channel", () => {
        expect(Object.entries(table)).toEqual([
            ["0", [0, 1]],
            ["5", [3]],
            ["17", [4]]
        ]);
    });

    // A caller may still be going through one
    test("leaves its old lists alone when it is built again", () => {
        const [oldList] = table;
        buildReceiveTable([0], (part) => rxChannels[part], table);
        expect(table).toEqual([[0]]);
        expect(oldList).toEqual([0, 1]);
    });
});

describe("the part of a GS address", () => {
    const partFrom = (block: number, port: number) =>
        gsPartAddress(block, 1, port);

    test("is on the sender's own port for block 40", () => {
        expect(PORTS.map((port) => partFrom(0x40, port))).toEqual([
            0, 16, 32, 48, 64, 80, 96, 112
        ]);
        expect(partFrom(0x40, -1)).toBe(-1);
        // Part number 0 is channel 10
        expect(gsPartAddress(0x40, 0, 3)).toBe(48 + 9);
    });

    test("is on the other port of the pair for block 50, the third and fourth port of a group have none", () => {
        expect(PORTS.map((port) => partFrom(0x50, port))).toEqual([
            16, 0, -1, -1, 80, 64, -1, -1
        ]);
    });

    test("needs the block that belongs to the sender's port", () => {
        const blocksFrom = (port: number) =>
            PORTS.map((partPort) => gsBlockFor(partPort * 16, port));
        const none = -1;
        expect(blocksFrom(0).slice(0, 4)).toEqual([0x40, 0x50, none, none]);
        expect(blocksFrom(1).slice(0, 4)).toEqual([0x50, 0x40, none, none]);
        expect(blocksFrom(2).slice(0, 4)).toEqual([none, none, 0x40, none]);
        expect(blocksFrom(4)).toEqual([
            none,
            none,
            none,
            none,
            0x40,
            0x50,
            none,
            none
        ]);
        expect(blocksFrom(5).slice(4)).toEqual([0x50, 0x40, none, none]);
        expect(blocksFrom(6).slice(4)).toEqual([none, none, 0x40, none]);
        expect(gsBlockFor(16, -1)).toBe(none);
    });
});

test("an XG part number counts from the first port of the sender's group", () => {
    expect(xgPartAddress(2, 0)).toBe(2);
    expect(xgPartAddress(20, 0)).toBe(20);
    expect(xgPartAddress(20, 3)).toBe(20);
    expect(xgPartAddress(20, 4)).toBe(64 + 20);
    expect(xgPartAddress(0x3f, 4)).toBe(64 + 0x3f);
    // 40 to 7F reach nothing, like a message without a port
    expect(xgPartAddress(0x40, 0)).toBe(-1);
    expect(xgPartAddress(0x7f, 0)).toBe(-1);
    expect(xgPartAddress(2, -1)).toBe(-1);
});

describe("the receive channel", () => {
    test("of a GS part is on the port it listens to, 0x10 and above is off", () => {
        expect(gsRxAddress(5, 1)).toBe(16 + 5);
        expect(gsRxAddress(0x10, 1)).toBe(-1);
        expect(gsRxAddress(0x7f, 0)).toBe(-1);
    });

    test("of an XG part counts from the sender's group, 0x7f is off and 0x40 to 0x7e are ignored", () => {
        expect(xgRxAddress(0x23, 1)).toBe(0x23);
        expect(xgRxAddress(0x23, 5)).toBe(64 + 0x23);
        expect(xgRxAddress(0x7f, 0)).toBe(-1);
        expect(xgRxAddress(0x40, 0)).toBeUndefined();
        expect(xgRxAddress(0x7e, 4)).toBeUndefined();
    });
});

describe("RX PORT", () => {
    test("takes the values 0 to 3", () => {
        expect(acceptsRxPort(0)).toBe(true);
        expect(acceptsRxPort(3)).toBe(true);
        expect(acceptsRxPort(4)).toBe(false);
        expect(acceptsRxPort(0x7f)).toBe(false);
    });

    test("names a port in the sender's group", () => {
        expect(rxPortFromSender(0, 3)).toBe(3);
        expect(rxPortFromSender(5, 1)).toBe(4 + 1);
        expect(rxPortFromSender(7, 3)).toBe(4 + 3);
    });

    test("moves the part to the same channel of the new port, a part that is off stays off", () => {
        expect(rxChannelAfterRxPort(16, 0)).toBe(0);
        expect(rxChannelAfterRxPort(35, 1)).toBe(16 + 3);
        expect(rxChannelAfterRxPort(-1, 2)).toBe(-1);
    });

    // The high digit is the port in the group, the low one the GS part number (0 is channel 10)
    test("reaches the part of its address", () => {
        expect(gsRxPortAddress(0x11, 0)).toBe(16);
        expect(gsRxPortAddress(0x00, 3)).toBe(9);
        expect(gsRxPortAddress(0x3a, 0)).toBe(48 + 10);
        expect(gsRxPortAddress(0x11, 4)).toBe(64 + 16);
        expect(gsRxPortAddress(0x3a, 7)).toBe(64 + 48 + 10);
        expect(gsRxPortAddress(0x40, 0)).toBe(-1);
        expect(gsRxPortAddress(0x11, -1)).toBe(-1);
    });
});

// The global message has no channel, so only the port itself can be wrong there
test("the encoder throws for a port that isn't a whole number of 0 or more", () => {
    for (const port of [-1, 0.5, 1.5])
        expect(() =>
            MIDIUtils.fromAnalyzedMessage(
                { type: "Global MIDI Param", parameter: "volume", value: 1 },
                { port }
            )
        ).toThrow(`Invalid MIDI port: ${port}`);
    expect(() =>
        MIDIUtils.fromAnalyzedMessage(
            {
                type: "Controller Change",
                channel: 24,
                controller: mainVolume,
                value: 1
            },
            { port: 1.5 }
        )
    ).toThrow("Invalid MIDI port: 1.5");
});

describe("the analyzer", () => {
    test("reads GS block 50 by port like the synth", () => {
        const gsExit = MIDIUtils.gs(0x50, 0x00, 0x7f, [0x7f]);
        const reset = {
            type: "Global MIDI Param",
            parameter: "system",
            value: "gs"
        };
        expect(MIDIUtils.analyzeSysEx(BLOCK_50_RESET, 1)).toEqual([reset]);
        expect(MIDIUtils.analyzeSysEx(gsExit, 0)).toEqual([reset]);
        expect(MIDIUtils.analyzeSysEx(BLOCK_50_VOLUME, 1)).toEqual([
            { type: "Global MIDI Param", parameter: "volume", value: 1 }
        ]);
        for (const syx of [BLOCK_50_RESET, gsExit, BLOCK_50_VOLUME])
            expect(MIDIUtils.analyzeSysEx(syx, 2)).toMatchObject([
                { type: "Other With Data" }
            ]);
    });

    test("reads a GS mode set that is no reset as other data", () => {
        for (const syx of [
            MIDIUtils.gs(0x00, 0x00, 0x7f, [0x7f]),
            MIDIUtils.gs(0x40, 0x00, 0x7f, [0x01])
        ])
            expect(MIDIUtils.analyzeSysEx(syx, 0)).toMatchObject([
                { type: "Other With Data" }
            ]);
    });

    // The synth doesn't release the keys or write CC 126 and 127 for it, like for the GS one
    test("reads the XG poly/mono parameter as the mode only", () => {
        for (const [value, polyMode] of [
            [0, false],
            [1, true]
        ] as const)
            expect(
                MIDIUtils.analyzeSysEx(MIDIUtils.xg(0x08, 0x03, 0x05, [value]))
            ).toEqual([
                {
                    type: "Channel MIDI Param",
                    parameter: "polyMode",
                    value: polyMode,
                    part: 3
                }
            ]);
    });
});

describe("a part System Exclusive", () => {
    const hasChannelForm = (syx: number[], system: MIDISystem) =>
        MIDIUtils.analyzeSysEx(syx).map((entry) =>
            hasEquivalentChannelForm(entry, system)
        );
    const xgBank = MIDIUtils.xg(0x08, 0x00, 0x01, [8]);
    const xgVolume = MIDIUtils.xg(0x08, 0x00, 0x0b, [90]);
    const gsToneNumber = MIDIUtils.gs(0x40, 0x11, 0x00, [8, 16]);

    test("has an equal channel message for the bank, the program and the volume", () => {
        const xgProgram = MIDIUtils.xg(0x08, 0x00, 0x03, [5]);
        expect(hasChannelForm(xgBank, "gs")).toEqual([true]);
        expect(hasChannelForm(xgProgram, "gs")).toEqual([true]);
        expect(hasChannelForm(xgVolume, "gs")).toEqual([true]);
        expect(hasChannelForm(gsToneNumber, "gs")).toEqual([true, true]);
    });

    test("has none for the bank in GM, which ignores the channel message", () => {
        expect(hasChannelForm(xgBank, "gm")).toEqual([false]);
        expect(hasChannelForm(gsToneNumber, "gm")).toEqual([false, true]);
        expect(hasChannelForm(xgVolume, "gm")).toEqual([true]);
    });

    for (const [name, syx] of [
        ["the GS poly/mono mode", MIDIUtils.gs(0x40, 0x11, 0x13, [0])],
        ["the XG poly/mono mode", MIDIUtils.xg(0x08, 0x00, 0x05, [0])],
        ["the pitch bend range", MIDIUtils.xg(0x08, 0x00, 0x23, [66])],
        ["the key shift", MIDIUtils.gs(0x40, 0x11, 0x16, [70])],
        ["the fine tune", MIDIUtils.gs(0x40, 0x11, 0x2a, [0x40, 0x10])],
        ["the modulation depth", MIDIUtils.xg(0x08, 0x00, 0x20, [10])],
        ["random pan", MIDIUtils.gs(0x40, 0x11, 0x1c, [0])],
        ["the receive channel", MIDIUtils.gs(0x40, 0x11, 0x02, [1])]
    ] satisfies [string, number[]][]) {
        test(`has none for ${name}`, () => {
            expect(hasChannelForm(syx, "gs")).toEqual([false]);
        });
    }

    const controllerEntry = (
        controller: number,
        value: number
    ): AnalyzedMessage.SysEx => ({
        type: "Controller Change",
        part: 0,
        controller: controller as MIDIController,
        value
    });

    // They act on more than a value
    test("has none for the data entry, the parameter selection and the channel mode messages", () => {
        const without = Array.from({ length: 128 }, (_, cc) => cc).filter(
            (cc) => !hasEquivalentChannelForm(controllerEntry(cc, 0), "gs")
        );
        expect(without).toEqual([
            6, 38, 96, 97, 98, 99, 100, 101, 120, 121, 122, 123, 124, 125, 126,
            127
        ]);
    });

    test("has none for a value a data byte can't hold", () => {
        expect(
            hasEquivalentChannelForm(controllerEntry(mainVolume, 200), "gs")
        ).toBe(false);
        expect(
            hasEquivalentChannelForm(
                { type: "Program Change", part: 0, value: 128 },
                "gs"
            )
        ).toBe(false);
    });
});
