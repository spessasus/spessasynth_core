// Assertion tests for the MIDI systems (GM, GM2, GS and XG): what selects them, and what GM doesn't receive.
import { describe, expect, test } from "vitest";
import {
    MIDIControllers,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../src";
import { GM2_ON, GM_ON, GS_RESET, XG_ON } from "../utils/midi_file";
import { controllerValue, synthWith } from "../utils/render_bank";

const { gs, xg } = MIDIUtils;
const {
    bankSelect,
    bankSelectLSB,
    brightness,
    dataEntryMSB,
    mainVolume,
    nonRegisteredParameterLSB,
    nonRegisteredParameterMSB,
    registeredParameterLSB,
    registeredParameterMSB
} = MIDIControllers;

function synthIn(system: number[]) {
    const synth = synthWith();
    synth.systemExclusive(system);
    return synth;
}
function selectBank(synth: SpessaSynthProcessor, msb: number, lsb: number) {
    synth.controllerChange(0, bankSelect, msb);
    synth.controllerChange(0, bankSelectLSB, lsb);
}
// The NRPN 1 32 of the filter cutoff sets the brightness (CC 74), which starts at 64
function setCutoff(synth: SpessaSynthProcessor, value: number) {
    synth.controllerChange(0, nonRegisteredParameterMSB, 1);
    synth.controllerChange(0, nonRegisteredParameterLSB, 0x20);
    synth.controllerChange(0, dataEntryMSB, value);
}
const patchOf = ({ midiChannels }: SpessaSynthProcessor) => {
    const { bankMSB, bankLSB, program } = midiChannels[0].patch;
    return `${bankMSB}:${bankLSB}:${program}`;
};

describe("a reset to the system by", () => {
    for (const [name, message, expected] of [
        ["GM System On", GM_ON, "gm"],
        ["GM2 System On", GM2_ON, "gm2"],
        ["GS Reset", GS_RESET, "gs"],
        // Verified on hardware, it isn't a way back to GM
        ["GS Exit", gs(0x40, 0x00, 0x7f, [0x7f]), "gs"],
        ["XG System On", XG_ON, "xg"],
        ["SYSTEM MODE SET 0", gs(0x00, 0x00, 0x7f, [0]), "gs"],
        // The mode for two modules, but it makes no second port
        ["SYSTEM MODE SET 1", gs(0x00, 0x00, 0x7f, [1]), "gs"]
    ] as const)
        test(`${name}, from every system`, () => {
            for (const start of [GM_ON, GM2_ON, GS_RESET, XG_ON]) {
                const synth = synthIn(start);
                synth.controllerChange(0, mainVolume, 30);
                synth.systemExclusive([...message]);
                expect(synth.midiParameters.system).toBe(expected);
                expect(controllerValue(synth, 0, mainVolume)).toBe(100);
                expect(synth.midiChannels).toHaveLength(16);
            }
        });
});

test("SYSTEM MODE SET 2 doesn't exist and does nothing", () => {
    const synth = synthIn(XG_ON);
    synth.controllerChange(0, mainVolume, 30);
    synth.systemExclusive(gs(0x00, 0x00, 0x7f, [2]));
    expect(synth.midiParameters.system).toBe("xg");
    expect(controllerValue(synth, 0, mainVolume)).toBe(30);
});

// The messages that turn the reception of NRPN and of bank selects on or off, for the first channel
const receive = (value: 0 | 1) => [
    gs(0x40, 0x11, 0x0a, [value]),
    gs(0x40, 0x11, 0x23, [value]),
    xg(0x08, 0x00, 0x37, [value]),
    xg(0x08, 0x00, 0x40, [value])
];

describe("GM", () => {
    test("ignores NRPN and bank selects, also when they are turned on", () => {
        const synth = synthIn(GM_ON);
        const tryBoth = () => {
            setCutoff(synth, 100);
            selectBank(synth, 8, 3);
            synth.programChange(0, 5);
            expect(controllerValue(synth, 0, brightness)).toBe(64);
            expect(patchOf(synth)).toBe("0:0:5");
        };
        tryBoth();
        for (const message of receive(1)) synth.systemExclusive(message);
        tryBoth();
    });

    test("receives RPN", () => {
        const synth = synthIn(GM_ON);
        synth.controllerChange(0, registeredParameterMSB, 0);
        synth.controllerChange(0, registeredParameterLSB, 0);
        synth.controllerChange(0, dataEntryMSB, 7);
        expect(synth.midiChannels[0].midiParameters.pitchWheelRange).toBe(7);
    });

    test("receives the volume of a part and the master volume in SysEx", () => {
        const synth = synthIn(GM_ON);
        synth.systemExclusive(gs(0x40, 0x11, 0x19, [33]));
        expect(controllerValue(synth, 0, mainVolume)).toBe(33);
        synth.systemExclusive(xg(0x08, 0x00, 0x0b, [44]));
        expect(controllerValue(synth, 0, mainVolume)).toBe(44);
        synth.systemExclusive([0x7f, 0x7f, 0x04, 0x01, 0x00, 0x40, 0xf7]);
        expect(synth.midiParameters.volume).toBeNear(0.5, 0.001);
    });

    // Verified on hardware. The program change uses the bank that is there, like on a Yamaha
    describe("receives a bank in SysEx, which stays for the next program change:", () => {
        test("the GS tone number and tone map", () => {
            const synth = synthIn(GM_ON);
            synth.systemExclusive(gs(0x40, 0x11, 0x00, [8, 48]));
            synth.systemExclusive(gs(0x40, 0x41, 0x00, [3]));
            expect(patchOf(synth)).toBe("8:3:48");
            expect(controllerValue(synth, 0, bankSelect)).toBe(8);
            selectBank(synth, 16, 1);
            synth.programChange(0, 49);
            expect(patchOf(synth)).toBe("8:3:49");
        });

        test("the XG bank select", () => {
            const synth = synthIn(GM_ON);
            synth.systemExclusive(xg(0x08, 0x00, 0x01, [64]));
            synth.systemExclusive(xg(0x08, 0x00, 0x02, [28]));
            selectBank(synth, 0, 0);
            synth.programChange(0, 1);
            expect(patchOf(synth)).toBe("64:28:1");
        });
    });
});

// The synthesizer passes these messages by
describe("bank selects and NRPN work, also when they are turned off, in", () => {
    for (const [name, system] of [
        ["GM2", GM2_ON],
        ["GS", GS_RESET],
        ["XG", XG_ON]
    ] as const)
        test(name, () => {
            const synth = synthIn(system);
            for (const message of receive(0)) synth.systemExclusive(message);
            setCutoff(synth, 30);
            selectBank(synth, 16, 3);
            expect(controllerValue(synth, 0, brightness)).toBe(30);
            expect(patchOf(synth)).toBe("16:3:0");
        });
});
