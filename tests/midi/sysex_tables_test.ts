// Checks the System Exclusive address tables that the analyzer and the encoder share:
// No two entries of a table share an address, and every address the analyzer looks up in a table
// Is read as that table says (a switch case with its own rule must not take it first).
// Usage: npx tsx tests/midi/sysex_tables_test.ts
import { MIDIUtils, SpessaLog } from "../../src";
import { check, finish } from "../synth/sfe/sfe_test_utils";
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

// The one result of a message, or undefined when it has another count
function analyze(syx: Uint8Array) {
    const result = MIDIUtils.analyzeSysEx(syx);
    return result.length === 1 ? result[0] : undefined;
}

console.info("Every address once:");
const tableSize = (table: object) => Object.keys(table).length;
check(
    GS_EFFECT_PARAMETER_BY_ADDRESS.size ===
        tableSize(GSReverbAddressMap) +
            tableSize(GSChorusAddressMap) +
            tableSize(GSDelayAddressMap),
    "GS reverb, chorus and delay"
);
check(
    GS_EQUALIZER_PARAMETER_BY_ADDRESS.size === tableSize(GSEqualizerAddressMap),
    "GS equalizer"
);
check(
    GS_INSERTION_PARAMETER_BY_ADDRESS.size === tableSize(GSInsertionAddressMap),
    "GS insertion"
);
check(
    GS_DRUM_PARAMETER_BY_ADDRESS.size === tableSize(GSDrumParamMap),
    "GS drum setup"
);
check(
    XG_DRUM_PARAMETER_BY_ADDRESS.size === tableSize(XGDrumParamMap),
    "XG drum setup"
);
const controllers = Object.values(PartControllerAddressMap);
check(
    XG_PART_CONTROLLER_BY_ADDRESS.size ===
        controllers.filter((a) => a?.xg !== undefined).length -
            OWN_RULE_PART_CONTROLLERS.xg.length,
    "XG part controllers"
);
check(
    GS_PART_CONTROLLER_BY_ADDRESS.size ===
        controllers.filter((a) => a?.gs !== undefined).length -
            OWN_RULE_PART_CONTROLLERS.gs.length,
    "GS part controllers"
);
// Rx. channel, random pan and pitch offset fine have their own rules, the tone map is GS only
const plainParameters = tableSize(PartParamAddressMap) - 3;
check(
    XG_PART_PARAMETER_BY_ADDRESS.size === plainParameters - 1,
    "XG part parameters"
);
check(
    GS_PART_PARAMETER_BY_ADDRESS.size === plainParameters,
    "GS part parameters"
);
for (const [name, layout] of [
    ["reverb", XG_REVERB_LAYOUT],
    ["chorus", XG_CHORUS_LAYOUT],
    ["variation", XG_VARIATION_LAYOUT],
    ["insertion", XG_INSERTION_LAYOUT]
] as const) {
    const l: XGEffectLayout = layout;
    const used = [l.type, l.type + 1, ...Object.values(l.named)];
    for (let i = 0; i < 6; i++) used.push(l.extra + i);
    for (let i = 0; i < 10; i++) {
        if (l.first !== undefined) used.push(l.first + i);
        if (l.wide !== undefined) used.push(l.wide + i * 2);
    }
    check(new Set(used).size === used.length, `XG ${name} layout`);
}

console.info("Read as the table says:");
let wrong = 0;
const expect = (
    what: string,
    syx: Uint8Array,
    fields: Record<string, unknown>
) => {
    const result = analyze(syx) as Record<string, unknown> | undefined;
    if (
        result &&
        Object.entries(fields).every(([key, value]) => result[key] === value)
    )
        return;
    wrong++;
    console.error(`  ${what}: got ${JSON.stringify(result)}`);
};
for (const [address, effect] of GS_EFFECT_PARAMETER_BY_ADDRESS)
    expect(`GS 40 01 ${address.toString(16)}`, gs(0x40, 0x01, address), {
        ...effect,
        value: VALUE
    });
for (const [address, parameter] of GS_EQUALIZER_PARAMETER_BY_ADDRESS)
    expect(`GS 40 02 ${address.toString(16)}`, gs(0x40, 0x02, address), {
        type: "GS Equalizer Param",
        parameter
    });
for (const [address, parameter] of GS_INSERTION_PARAMETER_BY_ADDRESS)
    expect(`GS 40 03 ${address.toString(16)}`, gs(0x40, 0x03, address), {
        type: "GS Insertion Param",
        parameter
    });
for (const [address, parameter] of GS_DRUM_PARAMETER_BY_ADDRESS) {
    // The GS table has a placeholder for the fine pitch, which GS lacks
    if (address > 0x0f) continue;
    expect(`GS 41 0${address.toString(16)}`, gs(0x41, address, 36), {
        type: "Map Drum Setup",
        parameter
    });
}
for (const [address, parameter] of XG_DRUM_PARAMETER_BY_ADDRESS)
    expect(`XG 30 24 ${address.toString(16)}`, xg(0x30, 36, address), {
        type: "Map Drum Setup",
        parameter
    });
for (const [address, controller] of GS_PART_CONTROLLER_BY_ADDRESS)
    expect(
        `GS part ${address.toString(16)}`,
        gs(0x40, ((address >> 8) << 4) | 1, address & 0xff),
        { type: "Controller Change", controller, value: VALUE }
    );
for (const [address, controller] of XG_PART_CONTROLLER_BY_ADDRESS)
    expect(`XG 08 00 ${address.toString(16)}`, xg(0x08, 0, address), {
        type: "Controller Change",
        controller,
        value: VALUE
    });
for (const [address, parameter] of GS_PART_PARAMETER_BY_ADDRESS)
    expect(
        `GS part ${address.toString(16)}`,
        gs(0x40, ((address >> 8) << 4) | 1, address & 0xff),
        { type: "Channel MIDI Param", parameter, value: VALUE }
    );
for (const [address, parameter] of XG_PART_PARAMETER_BY_ADDRESS)
    expect(`XG 08 00 ${address.toString(16)}`, xg(0x08, 0, address), {
        type: "Channel MIDI Param",
        parameter,
        value: VALUE
    });
for (const [a1, a2, type, layout] of [
    [0x02, 0x01, "XG Reverb Param", XG_REVERB_LAYOUT],
    [0x02, 0x01, "XG Chorus Param", XG_CHORUS_LAYOUT],
    [0x02, 0x01, "XG Variation Param", XG_VARIATION_LAYOUT],
    [0x03, 0x00, "XG Insertion Param", XG_INSERTION_LAYOUT]
] as const) {
    for (const [parameter, address] of Object.entries(layout.named))
        expect(`XG ${type} ${parameter}`, xg(a1, a2, address), {
            type,
            parameter,
            value: VALUE
        });
}
check(wrong === 0, "every table address");

finish("sysex_tables_test");
