// Assertion tests for the shared synth rules (system, part, controller and receive rules).
// Usage: npx tsx tests/midi/state_rules_test.ts
import {
    gsIgnoredFromPort,
    sysExDeviceMatches,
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
    drumFlagAfterPreset,
    drumFlagFollowsRequest,
    hasEquivalentChannelForm,
    isDefaultDrumPart,
    isMonoPart,
    isProtectedDrumPart,
    monoRestoreNote,
    PART_RESET_PARAMETERS,
    partMIDIKeyShift,
    resetBankMSB,
    rxChannelAfterRxPort,
    rxPortFromSender,
    selectsUserDrumSet,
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
import { buildReceiveTable } from "../../src/midi/midi_tools/state_tracker/receive_rules";
import {
    gsBlockFor,
    gsPartAddress,
    gsRxAddress,
    gsRxPortAddress,
    xgPartAddress,
    xgRxAddress
} from "../../src/midi/midi_tools/midi_utils";
import { type MIDIController, MIDIControllers, MIDIUtils } from "../../src";
import * as BankSelectHacks from "../../src/utils/bank_select_hacks";
import { CONTROLLER_TABLE_SIZE } from "../../src/synthesizer/audio_engine/synth_constants";
import { check, finish } from "../utils/check";

const gsReset = [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7];
const modeSet = (v: number) => [
    0x41,
    0x10,
    0x42,
    0x12,
    0x00,
    0x00,
    0x7f,
    v,
    0x00,
    0xf7
];
const gsVolume = [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x64, 0x32, 0xf7];
const xgOn = [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7];
const xgPart = [0x43, 0x10, 0x4c, 0x08, 0x00, 0x0b, 0x64, 0xf7];
check(
    sysExResetSystem(gsReset) === "gs" &&
        sysExResetSystem(modeSet(0)) === "gs" &&
        sysExResetSystem(modeSet(1)) === "gs" &&
        sysExResetSystem(modeSet(2)) === undefined &&
        sysExResetSystem(modeSet(0x81)) === undefined &&
        // GS exit is a GS reset, no device goes to GM (verified on hardware)
        sysExResetSystem([
            0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x7f, 0x42, 0xf7
        ]) === "gs" &&
        // A data byte above 127 or a cut off message is not a reset, like it sets no other parameter
        sysExResetSystem([
            0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x85, 0x00, 0xf7
        ]) === undefined &&
        sysExResetSystem([0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0xf7]) ===
            undefined &&
        sysExResetSystem([0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0xf7]) ===
            undefined &&
        sysExResetSystem([
            0x41, 0x10, 0x42, 0x12, 0x50, 0x00, 0x7f, 0x00, 0x31, 0xf7
        ]) === "gs" &&
        sysExResetSystem([
            0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x01, 0x40, 0xf7
        ]) === undefined &&
        sysExResetSystem(xgOn) === "xg" &&
        sysExResetSystem([0x43, 0x10, 0x4c, 0x00, 0x00, 0x7f, 0x00, 0xf7]) ===
            "xg" &&
        sysExResetSystem([0x43, 0x00, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]) ===
            undefined &&
        sysExResetSystem([0x7e, 0x7f, 0x09, 0x01, 0xf7]) === "gm" &&
        sysExResetSystem([0x7e, 0x7f, 0x09, 0x02, 0xf7]) === "gs" &&
        sysExResetSystem([0x7e, 0x7f, 0x09, 0x03, 0xf7]) === "gm2" &&
        sysExResetSystem([0x7e, 0x7f, 0x09, 0x04, 0xf7]) === undefined &&
        sysExResetSystem([0x7f, 0x7f, 0x09, 0x01, 0xf7]) === undefined &&
        sysExResetSystem([0x41, 0x10]) === undefined &&
        sysExResetSystem(gsVolume) === undefined,
    "which SysEx is a reset, and to which system"
);
check(
    sysExResetSystem([
        0x43, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x00, 0x01, 0xf7
    ]) === undefined &&
        sysExResetSystem([0x41, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]) ===
            undefined,
    "a reset with another manufacturer's ID is not a reset"
);
check(
    sysExDeviceMatches(gsVolume, -1) &&
        sysExDeviceMatches(gsVolume, 0x10) &&
        !sysExDeviceMatches(gsVolume, 0x11) &&
        sysExDeviceMatches([0x7e, 0x7f, 0x09, 0x01, 0xf7], 0x11),
    "a SysEx reaches the device ID it names, or every device"
);

const patch = (
    bankMSB: number,
    bankLSB: number,
    program: number,
    isGMGSDrum: boolean
) => ({ bankMSB, bankLSB, program, isGMGSDrum });
check(
    !acceptsBankMSB(false, "gm", 0, 8) &&
        acceptsBankMSB(false, "gs", 0, 8) &&
        acceptsBankMSB(false, "gm2", 0, 8) &&
        !acceptsBankMSB(false, "xg", 9, 0) &&
        acceptsBankMSB(false, "xg", 9, 127) &&
        acceptsBankMSB(false, "xg", 9, 120) &&
        acceptsBankMSB(false, "xg", 9, 126) &&
        !acceptsBankMSB(false, "xg", 25, 0) &&
        acceptsBankMSB(false, "xg", 3, 0) &&
        acceptsBankMSB(false, "gm2", 9, 121) &&
        !acceptsBankLSB(false, "gm") &&
        acceptsBankLSB(false, "gs") &&
        acceptsBankLSB(false, "gm2") &&
        acceptsBankLSB(false, "xg"),
    "bank select: GM ignores the channel message, GM2, GS and XG receive it"
);
check(
    acceptsBankMSB(true, "gm", 0, 8) &&
        acceptsBankMSB(true, "gs", 0, 8) &&
        acceptsBankMSB(true, "xg", 9, 127) &&
        !acceptsBankMSB(true, "xg", 9, 0) &&
        acceptsBankLSB(true, "gm"),
    "a SysEx bank is received in GM, the protected drum part still decides"
);
check(
    !PART_RESET_PARAMETERS.includes("rxBankSelect" as never) &&
        !PART_RESET_PARAMETERS.includes("rxNRPN" as never),
    "a part reset restores no receive switches"
);
check(
    isDefaultDrumPart(9) &&
        isDefaultDrumPart(25) &&
        !isDefaultDrumPart(10) &&
        isProtectedDrumPart("xg", 41) &&
        !isProtectedDrumPart("gm2", 9) &&
        !isProtectedDrumPart("xg", 3),
    "which parts are drum parts by default and which stay drums in XG"
);
const p1 = patch(0, 5, 0, true);
const p3 = patch(0, 0, 0, true);
const g = patch(0, 0, 0, true);
check(
    applyProgramChange(p1, "xg", 3, 0, 10) === 3 &&
        !p1.isGMGSDrum &&
        p1.bankLSB === 0 &&
        p1.bankMSB === 127 &&
        p1.program === 10 &&
        applyProgramChange(patch(0, 0, 0, false), "xg", 3, 3, 4) === 0 &&
        applyProgramChange(patch(127, 0, 0, false), "xg", 9, 2, 1) === 2 &&
        applyProgramChange(patch(127, 0, 0, false), "xg", 3, 2, 1) === 2 &&
        applyProgramChange(p3, "gs", 3, 0, 7) === 0 &&
        p3.isGMGSDrum &&
        p3.bankMSB === 0 &&
        p3.program === 7 &&
        applyProgramChange(patch(0, 0, 0, true), "gs", 3, 1, 7) === 1 &&
        applyProgramChange(g, "gm2", 3, 0, 0) === 0 &&
        g.bankMSB === 120,
    "a program change picks the bank and the drum map of the system"
);
check(
    selectsUserDrumSet(patch(0, 0, 64, true), "gs", undefined) &&
        selectsUserDrumSet(patch(0, 0, 64, true), "gm", undefined) &&
        !selectsUserDrumSet(patch(0, 1, 64, true), "gs", undefined) &&
        !selectsUserDrumSet(patch(0, 0, 64, true), "xg", undefined) &&
        !selectsUserDrumSet(patch(0, 0, 64, true), "gm2", undefined) &&
        !selectsUserDrumSet(patch(0, 0, 64, false), "gs", undefined) &&
        !selectsUserDrumSet(
            patch(0, 0, 64, true),
            "gs",
            patch(0, 0, 64, true)
        ) &&
        selectsUserDrumSet(patch(0, 0, 64, true), "gs", patch(0, 0, 0, true)),
    "programs 64 and 65 select a User Drum Set only as a new GS or GM drum patch"
);
const d1 = patch(0, 0, 5, true);
const d2 = patch(127, 0, 5, false);
const d3 = patch(120, 0, 0, false);
const d4 = patch(0, 0, 0, false);
const d5 = patch(127, 0, 5, true);
const d6 = patch(127, 0, 5, true);
check(
    applySetDrums(d1, "xg", 3, true) === 1 &&
        d1.bankMSB === 127 &&
        !d1.isGMGSDrum &&
        applySetDrums(d2, "xg", 3, true) === 0 &&
        d2.bankMSB === 127 &&
        applySetDrums(d5, "xg", 3, true) === 0 &&
        !d5.isGMGSDrum &&
        applySetDrums(d6, "xg", 9, false) === -1 &&
        !d6.isGMGSDrum &&
        d6.bankMSB === 127 &&
        applySetDrums(d3, "gm2", 9, false) === 1 &&
        d3.bankMSB === 121 &&
        applySetDrums(d4, "gs", 3, true) === 1 &&
        d4.isGMGSDrum &&
        applySetDrums(d4, "gs", 3, true) === 0,
    "turning drums on or off picks the bank of the system"
);
check(
    xgPartModeAction("xg", 9, 0, true) === -1 &&
        xgPartModeAction("xg", 3, 2, false) === 1 &&
        xgPartModeAction("xg", 3, 2, true) === 0 &&
        xgPartModeAction("xg", 3, 0, true) === 0 &&
        xgPartModeAction("gm2", 9, 0, true) === 0,
    "the XG part mode only turns drums on or off where it is allowed"
);
const m1 = patch(8, 3, 20, false);
check(
    applyGSPartMode(m1, 0, 1) &&
        m1.bankMSB === 0 &&
        m1.bankLSB === 0 &&
        m1.isGMGSDrum &&
        !applyGSPartMode(patch(0, 0, 0, true), 1, 1) &&
        applyGSPartMode(patch(0, 0, 0, true), 1, 2),
    "the GS part mode resets the bank and only reports a change"
);
check(
    defaultDrumMap("gs", 9) === 1 &&
        defaultDrumMap("xg", 25) === 2 &&
        defaultDrumMap("gs", 3) === 0 &&
        defaultDrumMap("gm2", 9) === 1 &&
        defaultPortamentoNote("xg") === 60 &&
        defaultPortamentoNote("gs") === -1 &&
        defaultRxChannel(20) === 20,
    "the default drum map, portamento note and receive channel"
);
const c = new Int16Array(CONTROLLER_TABLE_SIZE);
writeControllerTable(c, 6, 12);
const a = c[6] === 12 << 7;
writeControllerTable(c, 38, 34);
const b = c[6] === ((12 << 7) | 34) && c[38] === 34 << 7;
writeControllerTable(c, 6, 13);
const d = c[6] === ((13 << 7) | 34);
check(a && b && d, "the controller table joins the MSB and the LSB");
const kept = c[6];
const keepsDataEntry = !parameterSelectChange(c, 7, false) && c[6] === kept;
check(
    keepsDataEntry &&
        parameterSelectChange(c, 101, false) &&
        c[6] === 0 &&
        parameterSelectChange(c, 100, false) &&
        !parameterSelectChange(c, 99, true) &&
        !parameterSelectChange(c, 98, true) &&
        parameterSelectChange(c, 7, true),
    "selecting a parameter clears the data entry only when it changes"
);
const table = new Array<number[]>();
const rx = [0, 0, -1, 5, 17];
buildReceiveTable([0, 1, 2, 3, 4], (p) => rx[p], table);
const oldList = table[0];
check(
    table[0].join(",") === "0,1" &&
        table[5].join(",") === "3" &&
        table[17].join(",") === "4" &&
        Object.values(table).every((l) => !l.includes(2)),
    "the receive table lists the parts of each channel"
);
buildReceiveTable([0, 1], (p) => rx[p], table);
check(
    table[0] !== oldList && oldList.join(",") === "0,1" && table.length === 1,
    "a rebuilt receive table leaves the old lists alone"
);
writeControllerTable(c, 101, 0);
writeControllerTable(c, 100, 5);
writeControllerTable(c, 99, 0x7f);
writeControllerTable(c, 98, 0x7f);
check(
    selectedParameter(c, true) === 5 && selectedParameter(c, false) === 0x3f_ff,
    "the selected parameter joins the MSB and the LSB"
);
const t = new Int16Array(CONTROLLER_TABLE_SIZE).fill(5 << 7);
check(
    channelResetAction(84) === CONTROLLER_RESET_SKIP &&
        channelResetAction(6) === CONTROLLER_RESET_SKIP &&
        channelResetAction(99) === CONTROLLER_RESET_SKIP &&
        channelResetAction(38) === CONTROLLER_RESET_REPLAY &&
        channelResetAction(7) === CONTROLLER_RESET_REPLAY &&
        channelResetAction(119) === CONTROLLER_RESET_REPLAY &&
        channelResetAction(120) === CONTROLLER_RESET_WRITE &&
        channelResetAction(127) === CONTROLLER_RESET_WRITE &&
        resetParameterSelection(t) &&
        t[101] === 127 << 7 &&
        t[98] === 127 << 7 &&
        t[6] === 0 &&
        t[38] === 0 &&
        t[7] === 5 << 7 &&
        RP_15_RESET_CC_NUMS.length === 12 &&
        RP_15_RESET_CC_NUMS.includes(64) &&
        !RP_15_RESET_CC_NUMS.includes(7) &&
        DEFAULT_MIDI_CONTROLLERS[11] === 127 << 7,
    "which controllers a channel reset skips, sends again or writes"
);

check(
    drumFlagFollowsRequest("gs") &&
        drumFlagFollowsRequest("gm") &&
        !drumFlagFollowsRequest("xg") &&
        !drumFlagFollowsRequest("gm2"),
    "only GS and GM keep the requested drum flag without a preset"
);

check(
    defaultRxPort(20) === 1 &&
        defaultRxPort(3) === 0 &&
        gsRxAddress(5, 1) === 21 &&
        gsRxAddress(0x10, 1) === -1 &&
        gsRxAddress(0x7f, 0) === -1,
    "the default receive port and the GS receive channel per port"
);

check(
    gsPartAddress(0x40, 1, 0) === 0 &&
        gsPartAddress(0x40, 1, 1) === 16 &&
        gsPartAddress(0x50, 1, 0) === 16 &&
        gsPartAddress(0x50, 1, 1) === 0 &&
        gsPartAddress(0x50, 1, 2) === -1 &&
        gsPartAddress(0x50, 1, 3) === -1 &&
        gsPartAddress(0x40, 1, 2) === 32 &&
        gsPartAddress(0x40, 0, 3) === 57 &&
        gsPartAddress(0x40, 1, -1) === -1 &&
        gsPartAddress(0x50, 1, 4) === 80 &&
        gsPartAddress(0x50, 1, 5) === 64 &&
        gsPartAddress(0x50, 1, 6) === -1 &&
        gsPartAddress(0x40, 1, 6) === 96,
    "the part of a GS address on each port"
);
check(
    xgPartAddress(20, 0) === 20 &&
        xgPartAddress(20, 3) === 20 &&
        xgPartAddress(20, 4) === 84 &&
        xgPartAddress(0x40, 0) === -1 &&
        xgPartAddress(5, -1) === -1 &&
        xgRxAddress(0x23, 1) === 35 &&
        xgRxAddress(0x23, 5) === 99 &&
        xgRxAddress(0x7f, 0) === -1 &&
        xgRxAddress(0x40, 0) === undefined &&
        xgRxAddress(0x7e, 4) === undefined &&
        xgPartAddress(0x3f, 4) === 127 &&
        xgPartAddress(0x02, 0) === 2 &&
        xgPartAddress(0x40, 0) === -1 &&
        xgPartAddress(0x7f, 0) === -1 &&
        xgPartAddress(0x02, -1) === -1,
    "the part of an XG address on each port"
);
check(
    gsBlockFor(0, 0) === 0x40 &&
        gsBlockFor(16, 0) === 0x50 &&
        gsBlockFor(0, 1) === 0x50 &&
        gsBlockFor(16, 1) === 0x40 &&
        gsBlockFor(32, 0) === -1 &&
        gsBlockFor(32, 2) === 0x40 &&
        gsBlockFor(0, 2) === -1 &&
        gsBlockFor(16, -1) === -1 &&
        gsBlockFor(80, 4) === 0x50 &&
        gsBlockFor(64, 5) === 0x50 &&
        gsBlockFor(64, 4) === 0x40 &&
        gsBlockFor(16, 4) === -1 &&
        gsBlockFor(112, 6) === -1 &&
        gsBlockFor(96, 6) === 0x40,
    "the GS block that reaches a part from each port"
);
const gs50Volume = [0x41, 0x10, 0x42, 0x12, 0x50, 0x00, 0x04, 0x00, 0x2c, 0xf7];
check(
    gsIgnoredFromPort(gs50Volume, 2) &&
        gsIgnoredFromPort(gs50Volume, 3) &&
        !gsIgnoredFromPort(gs50Volume, 1) &&
        !gsIgnoredFromPort(gs50Volume, -1) &&
        !gsIgnoredFromPort(
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 0x00, 0x3c, 0xf7],
            3
        ) &&
        gsIgnoredFromPort(
            [0x41, 0x10, 0x42, 0x12, 0x51, 0x02, 0x3c, 0x40, 0x31, 0xf7],
            2
        ) &&
        !gsIgnoredFromPort(
            [0x43, 0x10, 0x42, 0x12, 0x50, 0x00, 0x04, 0x00, 0x2c, 0xf7],
            2
        ) &&
        !gsIgnoredFromPort(
            [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7],
            2
        ) &&
        !gsIgnoredFromPort(gs50Volume, 4) &&
        !gsIgnoredFromPort(gs50Volume, 5) &&
        gsIgnoredFromPort(gs50Volume, 6) &&
        gsIgnoredFromPort(gs50Volume, 7),
    "a GS 50 message from port C or D is ignored"
);
// A global message has no channel check of its own, so only the port validation can throw here
check(
    (() => {
        let threw = 0;
        for (const port of [-1, 0.5, 1.5]) {
            try {
                MIDIUtils.fromAnalyzedMessage(
                    {
                        type: "Global MIDI Param",
                        parameter: "volume",
                        value: 1
                    },
                    { port }
                );
            } catch {
                threw++;
            }
        }
        try {
            MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Controller Change",
                    channel: 24,
                    controller: 7,
                    value: 1
                },
                { port: 1.5 }
            );
        } catch {
            threw++;
        }
        return threw === 4;
    })(),
    "the encoder throws for a port that isn't a whole number"
);

// The analyzer decides the GS mode set like the synth (shared rule), block B included
const systemOf = (syx: number[], port: number) => {
    const [r] = MIDIUtils.analyzeSysEx(syx, port);
    return r.type === "Global MIDI Param" && r.parameter === "system"
        ? r.value
        : undefined;
};
const volumeOf = (syx: number[], port: number) => {
    const [r] = MIDIUtils.analyzeSysEx(syx, port);
    return r.type === "Global MIDI Param" && r.parameter === "volume"
        ? r.value
        : undefined;
};
check(
    systemOf(MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00]), 1) === "gs" &&
        systemOf(MIDIUtils.gs(0x50, 0x00, 0x7f, [0x7f]), 0) === "gs" &&
        systemOf(MIDIUtils.gs(0x50, 0x00, 0x7f, [0x7f]), 2) === undefined &&
        systemOf(MIDIUtils.gs(0x50, 0x00, 0x7f, [0x00]), 2) === undefined &&
        systemOf(MIDIUtils.gs(0x00, 0x00, 0x7f, [0x7f]), 0) === undefined &&
        systemOf(MIDIUtils.gs(0x40, 0x00, 0x7f, [0x01]), 0) === undefined &&
        volumeOf(MIDIUtils.gs(0x50, 0x00, 0x04, [127]), 1) === 1,
    "the analyzer reads GS 50 messages by port like the synth"
);

check(
    acceptsRxPort(0) &&
        acceptsRxPort(3) &&
        !acceptsRxPort(4) &&
        !acceptsRxPort(0x7f) &&
        rxChannelAfterRxPort(16, 0) === 0 &&
        rxChannelAfterRxPort(-1, 2) === -1 &&
        rxChannelAfterRxPort(35, 1) === 19 &&
        gsRxPortAddress(0x11, 0) === 16 &&
        gsRxPortAddress(0x00, 3) === 9 &&
        gsRxPortAddress(0x3a, 0) === 58 &&
        gsRxPortAddress(0x40, 0) === -1 &&
        gsRxPortAddress(0x11, 4) === 80 &&
        gsRxPortAddress(0x3a, 7) === 122 &&
        gsRxPortAddress(0x11, -1) === -1,
    "RX PORT rules"
);

const partVolume = MIDIUtils.gs(0x40, 0x11, 0x19, [5]);
check(
    sysExAction([0xf5, 0x02, 0xf7], 0, -1) === "ignore" &&
        sysExAction(partVolume, 0, 0x11) === "ignore" &&
        sysExAction(MIDIUtils.gs(0x50, 0x11, 0x19, [5]), 2, -1) === "ignore" &&
        // Block B mode set from position C: ignored before the reset rule
        sysExAction(MIDIUtils.gs(0x50, 0x00, 0x7f, [0]), 2, -1) === "ignore" &&
        sysExAction(MIDIUtils.reset(0, "gs").data, 0, -1) === "gs" &&
        // A reset for another device is ignored
        sysExAction(MIDIUtils.reset(0, "gs").data, 0, 0x11) === "ignore" &&
        sysExAction([0x7e, 0x7f, 0x09, 0x01, 0xf7], 0, -1) === "gm" &&
        sysExAction([0x7e, 0x7f, 0x09, 0x02, 0xf7], 0, -1) === "gs" &&
        // GS and XG part messages apply in every mode, GM included (verified on hardware)
        sysExAction(partVolume, 0, -1) === "apply" &&
        sysExAction(xgPart, 0, -1) === "apply" &&
        sysExAction(modeSet(0x81), 0, -1) === "apply",
    "what a SysEx does: ignored, a reset or applied"
);
check(
    drumFlagAfterPreset(true, undefined) &&
        !drumFlagAfterPreset(true, false) &&
        drumFlagAfterPreset(false, true),
    "the drum flag follows the preset that was found"
);
check(
    !acceptsNRPNDataEntry("gm", 0x01_08) &&
        acceptsNRPNDataEntry("gm2", 0x01_08) &&
        acceptsNRPNDataEntry("gs", 0x01_08) &&
        acceptsNRPNDataEntry("xg", 0x01_08) &&
        // The NRPN NULL never applies
        !acceptsNRPNDataEntry("gs", 0x3f_ff),
    "NRPN reception: GM ignores NRPN, GM2, GS and XG receive it"
);
check(
    rxPortFromSender(0, 3) === 3 &&
        rxPortFromSender(5, 1) === 5 &&
        rxPortFromSender(7, 3) === 7,
    "the RX PORT value names a port in the sender's group"
);
check(
    resetBankMSB("xg") === 0 &&
        resetBankMSB("gs") === 0 &&
        resetBankMSB("gm2") === 121 &&
        PART_RESET_PARAMETERS.includes("rxChannel") &&
        PART_RESET_PARAMETERS.includes("keyShift") &&
        PART_RESET_PARAMETERS.includes("drumMap"),
    "the bank MSB and the parameters that a reset puts back"
);
check(
    partMIDIKeyShift(false, 2, 3) === 5 &&
        partMIDIKeyShift(true, 2, 3) === 0 &&
        partMIDIKeyShift(false, -12, 0) === -12,
    "a part's key shifts add up, a drum part has none"
);
check(
    RP_15_PITCH_WHEEL === 8192 && RP_15_PRESSURE === 0,
    "the pitch wheel and pressure after Reset All Controllers"
);
{
    const held = new Array<boolean>(128).fill(false);
    held[50] = true;
    held[70] = true;
    check(
        isMonoPart(false, false) &&
            !isMonoPart(true, false) &&
            !isMonoPart(false, true) &&
            monoRestoreNote(held, 60, 60) === 70 &&
            monoRestoreNote(held, 70, 60) === -1 &&
            monoRestoreNote(new Array<boolean>(128).fill(false), 60, 60) === -1,
        "when a part is mono, and which held key plays again"
    );
}
check(
    BankSelectHacks.requestsDrums(
        { bankMSB: 0, bankLSB: 0, program: 0, isGMGSDrum: true },
        "gs",
        false
    ) &&
        !BankSelectHacks.requestsDrums(
            { bankMSB: 127, bankLSB: 0, program: 0, isGMGSDrum: false },
            "gs",
            false
        ) &&
        BankSelectHacks.requestsDrums(
            { bankMSB: 127, bankLSB: 0, program: 0, isGMGSDrum: false },
            "xg",
            false
        ) &&
        BankSelectHacks.requestsDrums(
            { bankMSB: 120, bankLSB: 0, program: 0, isGMGSDrum: false },
            "gm2",
            false
        ) &&
        !BankSelectHacks.requestsDrums(
            { bankMSB: 126, bankLSB: 0, program: 0, isGMGSDrum: false },
            "xg",
            false
        ) &&
        BankSelectHacks.requestsDrums(
            { bankMSB: 126, bankLSB: 0, program: 0, isGMGSDrum: false },
            "xg",
            true
        ) &&
        !BankSelectHacks.requestsDrums(
            { bankMSB: 126, bankLSB: 0, program: 0, isGMGSDrum: false },
            "gm2",
            true
        ),
    "which patch asks for drums in each system"
);
// The XG poly/mono part parameter is the mode only (the synth does not release keys or write CC 126/127), like GS
{
    const [xgMono] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x03, 0x05, [0])
    );
    const [xgPoly] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x03, 0x05, [1])
    );
    check(
        xgMono.type === "Channel MIDI Param" &&
            xgMono.parameter === "polyMode" &&
            !xgMono.value &&
            xgMono.part === 3 &&
            xgPoly.type === "Channel MIDI Param" &&
            xgPoly.parameter === "polyMode" &&
            xgPoly.value,
        "XG poly/mono analysis"
    );
}

// A part SysEx entry has an equivalent channel message only for controller and program changes
{
    const [xgBank] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x01, [8])
    );
    const [xgProgram] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x03, [5])
    );
    const [xgVolume] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x0b, [90])
    );
    const toneNumber = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x40, 0x11, 0x00, [8, 16])
    );
    const [gsMono] = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x40, 0x11, 0x13, [0])
    );
    const [xgMono] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x05, [0])
    );
    const [xgBendRange] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x23, [66])
    );
    const [gsKeyShift] = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x40, 0x11, 0x16, [70])
    );
    const [gsFineTune] = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x40, 0x11, 0x2a, [0x40, 0x10])
    );
    const [xgModDepth] = MIDIUtils.analyzeSysEx(
        MIDIUtils.xg(0x08, 0x00, 0x20, [10])
    );
    const [gsRandomPan] = MIDIUtils.analyzeSysEx(
        MIDIUtils.gs(0x40, 0x11, 0x1c, [0])
    );
    const [gsRx] = MIDIUtils.analyzeSysEx(MIDIUtils.gs(0x40, 0x11, 0x02, [1]));
    check(
        hasEquivalentChannelForm(xgBank, "gs") &&
            hasEquivalentChannelForm(xgProgram, "gs") &&
            hasEquivalentChannelForm(xgVolume, "gs") &&
            toneNumber.length === 2 &&
            toneNumber.every((e) => hasEquivalentChannelForm(e, "gs")),
        "equivalent channel form: bank select, program change, volume and both tone number entries"
    );
    check(
        !hasEquivalentChannelForm(xgBank, "gm") &&
            !hasEquivalentChannelForm(toneNumber[0], "gm") &&
            hasEquivalentChannelForm(toneNumber[1], "gm") &&
            hasEquivalentChannelForm(xgVolume, "gm"),
        "equivalent channel form: a bank select only outside GM, which ignores the channel message"
    );
    check(
        !hasEquivalentChannelForm(gsMono, "gs") &&
            !hasEquivalentChannelForm(xgMono, "gs") &&
            !hasEquivalentChannelForm(xgBendRange, "gs") &&
            !hasEquivalentChannelForm(gsKeyShift, "gs") &&
            !hasEquivalentChannelForm(gsFineTune, "gs") &&
            !hasEquivalentChannelForm(xgModDepth, "gs") &&
            !hasEquivalentChannelForm(gsRandomPan, "gs") &&
            !hasEquivalentChannelForm(gsRx, "gs"),
        "equivalent channel form: not poly/mono, the RPN forms, random pan or Rx"
    );
    // Data entry, the parameter selection and the channel mode messages act on more than a value
    const special = [
        6, 38, 96, 97, 98, 99, 100, 101, 120, 121, 122, 123, 124, 125, 126, 127
    ];
    check(
        special.every(
            (controller) =>
                !hasEquivalentChannelForm(
                    {
                        type: "Controller Change",
                        part: 0,
                        controller: controller as MIDIController,
                        value: 0
                    },
                    "gs"
                )
        ) &&
            [0, 5, 7, 37, 39, 95, 102, 119].every((controller) =>
                hasEquivalentChannelForm(
                    {
                        type: "Controller Change",
                        part: 0,
                        controller: controller as MIDIController,
                        value: 0
                    },
                    "gs"
                )
            ),
        "equivalent channel form: not data entry, parameter selection or channel mode controllers"
    );
    check(
        !hasEquivalentChannelForm(
            {
                type: "Controller Change",
                part: 0,
                controller: MIDIControllers.mainVolume,
                value: 200
            },
            "gs"
        ) &&
            !hasEquivalentChannelForm(
                {
                    type: "Program Change",
                    part: 0,
                    value: 128
                },
                "gs"
            ),
        "equivalent channel form: not a value a data byte can't hold"
    );
}

finish("state_rules_test");
