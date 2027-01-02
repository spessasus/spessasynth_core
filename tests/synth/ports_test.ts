// Assertion tests for ports and receive channels: which channels of the synthesizer a message reaches.
// The ones about part messages and the receive channels are verified on hardware.
import { describe, expect, test } from "vitest";
import {
    type MIDIController,
    MIDIControllers,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../src";
import { GM_ON, GS_RESET, XG_ON } from "../utils/midi_file";
import { controllerValue, QUANTUM, synthWith } from "../utils/render_bank";

const { gs, xg } = MIDIUtils;
const { brightness, mainVolume } = MIDIControllers;

// Every port has 16 channels
function synthWithPorts(count: number) {
    const synth = synthWith();
    while (synth.midiChannels.length < count * 16) synth.createMIDIChannel();
    return synth;
}
// The channels with another value than at the start
const changed = (
    synth: SpessaSynthProcessor,
    controller: MIDIController,
    start: number
) =>
    Object.fromEntries(
        synth.midiChannels
            .map((_, i) => [i, controllerValue(synth, i, controller)])
            .filter(([, value]) => value !== start)
    ) as Record<number, number>;
const brightnessOf = (synth: SpessaSynthProcessor) =>
    changed(synth, brightness, 64);
const volumeOf = (synth: SpessaSynthProcessor) =>
    changed(synth, mainVolume, 100);

// A message for the first channel of a port, which `brightnessOf` shows
const setBrightness = (value: number) => [0xb0, brightness, value];
const portSelect = (port: number) => [0xf0, 0xf5, port, 0xf7];

describe("a live message", () => {
    test("reaches the channels of its port", () => {
        const synth = synthWithPorts(3);
        synth.processMessage(setBrightness(50), { port: 1 });
        synth.processMessage([0xb3, brightness, 51], { port: 2 });
        expect(brightnessOf(synth)).toEqual({ 16: 50, 35: 51 });
    });

    test("creates the channels up to its port", () => {
        const synth = synthWith();
        synth.processMessage([0xb3, brightness, 70], { port: 5 });
        expect(synth.midiChannels).toHaveLength(96);
        expect(brightnessOf(synth)).toEqual({ 83: 70 });
    });

    test("with a later time creates them when it plays", () => {
        const synth = synthWith();
        synth.processMessage(setBrightness(70), { port: 1, time: 0.001 });
        expect(synth.midiChannels).toHaveLength(16);
        const [left, right] = [1, 2].map(() => new Float32Array(QUANTUM));
        for (let i = 0; i < 2; i++) synth.process(left, right);
        expect(brightnessOf(synth)).toEqual({ 16: 70 });
    });

    test("for no channel creates none", () => {
        const synth = synthWith();
        // Clock, active sensing and a data byte without its status
        for (const byte of [0xf8, 0xfe, 0x40])
            synth.processMessage([byte], { port: 120 });
        expect(synth.midiChannels).toHaveLength(16);
    });

    test("without a port (-1) reaches no channel", () => {
        const synth = synthWithPorts(2);
        synth.processMessage(setBrightness(50), { port: -1 });
        expect(brightnessOf(synth)).toEqual({});
    });

    test("has a whole port number from -1 to 127", () => {
        const synth = synthWith();
        for (const port of [-2, 1.5, 128]) {
            const error = `Invalid MIDI port: ${port}.`;
            expect(() => {
                synth.processMessage(setBrightness(50), { port });
            }).toThrow(error);
            expect(() => {
                synth.processMessages([setBrightness(50)], { port });
            }).toThrow(error);
        }
    });
});

describe("the port select (F5)", () => {
    test("moves all live messages after it, whatever port they have", () => {
        const synth = synthWithPorts(3);
        synth.processMessage(portSelect(2));
        for (const [value, port] of [
            [50, 0],
            [51, 2],
            [52, -1]
        ]) {
            synth.processMessage(setBrightness(value), { port });
            expect(brightnessOf(synth)).toEqual({ 16: value });
        }
    });

    test("counts from 1, and 0 is the first port too", () => {
        const synth = synthWith();
        const ports = [1, 0, 2].map((port) => {
            synth.processMessage(portSelect(port));
            return synth.portSelect;
        });
        expect(ports).toEqual([0, 0, 1]);
    });

    test("creates the channels of its port", () => {
        const synth = synthWith();
        synth.processMessage(portSelect(2));
        expect(synth.midiChannels).toHaveLength(32);
    });

    test("without a port from 0 to 127 is ignored", () => {
        const synth = synthWith();
        for (const message of [
            [0xf0, 0xf5],
            [0xf0, 0xf5, 0xf7],
            portSelect(0x81)
        ])
            synth.processMessage(message);
        expect(synth.portSelect).toBe(-1);
        expect(synth.midiChannels).toHaveLength(16);
    });

    test("is only for live input", () => {
        const synth = synthWith();
        synth.systemExclusive([0xf5, 0x03, 0xf7]);
        expect(synth.portSelect).toBe(-1);
        synth.processMessage(portSelect(2));
        synth.controllerChange(0, brightness, 60);
        expect(brightnessOf(synth)).toEqual({ 0: 60 });
    });

    test("stays after a reset", () => {
        const synth = synthWith();
        synth.processMessage(portSelect(2));
        synth.processMessage([0xf0, ...GS_RESET]);
        synth.processMessage(setBrightness(53));
        expect(brightnessOf(synth)).toEqual({ 16: 53 });
    });
});

describe("a System Exclusive for a part", () => {
    // The channels it reaches from no port (-1) and from the ports A to G
    const reachedFromPorts = (message: number[]) =>
        [-1, 0, 1, 2, 3, 4, 5, 6].map((port) => {
            const synth = synthWithPorts(8);
            synth.systemExclusive(message, { port });
            return Object.keys(volumeOf(synth)).map(Number);
        });

    test("reaches the part of its port with GS block 40", () => {
        expect(reachedFromPorts(gs(0x40, 0x11, 0x19, [10]))).toEqual([
            [],
            [0],
            [16],
            [32],
            [48],
            [64],
            [80],
            [96]
        ]);
    });

    // A Sound Canvas has the ports A to D. E to H work like them, for more channels
    test("reaches the part of the other port with GS block 50, only A and B have it", () => {
        expect(reachedFromPorts(gs(0x50, 0x11, 0x19, [10]))).toEqual([
            [],
            [16],
            [0],
            [],
            [],
            [80],
            [64],
            []
        ]);
    });

    test("counts the parts of all four ports in XG, so up to 64", () => {
        expect(reachedFromPorts(xg(0x08, 20, 0x0b, [10]))).toEqual([
            [],
            [20],
            [20],
            [20],
            [20],
            [84],
            [84],
            [84]
        ]);
        expect(reachedFromPorts(xg(0x08, 64, 0x0b, [10])).flat()).toEqual([]);
    });

    test("counts the same way for the part of an XG insertion effect", () => {
        const synth = synthWithPorts(8);
        synth.systemExclusive(xg(0x03, 0x00, 0x0c, [2]), { port: 4 });
        const { xgInsertionBlocks, xgInsertionPartChannels } =
            synth.getSnapshot();
        expect(xgInsertionBlocks[0].partNumber).toBe(2);
        expect(xgInsertionPartChannels[0]).toBe(66);
        synth.systemExclusive(XG_ON);
        expect(synth.getSnapshot().xgInsertionPartChannels[0]).toBe(-1);
    });

    test("creates no channels", () => {
        const synth = synthWith();
        synth.systemExclusive(gs(0x40, 0x11, 0x19, [10]), { port: 128 });
        expect(synth.midiChannels).toHaveLength(16);
    });
});

describe("a System Exclusive", () => {
    test("for a channel reaches the one of its port", () => {
        // The scale tuning of the first channel, C is 10 cents higher
        const notes = [74, ...new Array<number>(11).fill(64)];
        const message = [0x7e, 0x7f, 8, 8, 0x00, 0x00, 0x01, ...notes, 0xf7];
        const tuned = [-1, 0, 1].map((port) => {
            const synth = synthWithPorts(3);
            synth.systemExclusive(message, { port });
            return synth
                .getSnapshot()
                .midiChannels.map(({ octaveTuning }) => octaveTuning[0])
                .flatMap((cents, i) => (cents === 10 ? i : []));
        });
        expect(tuned).toEqual([[], [0], [16]]);
    });

    test("for all channels in GS block 50 is ignored from ports C and D", () => {
        const after = [-1, 0, 1, 2, 3].map((port) => {
            const synth = synthWithPorts(4);
            synth.systemExclusive(XG_ON);
            synth.systemExclusive(gs(0x50, 0x00, 0x04, [0]), { port });
            const { volume } = synth.midiParameters;
            synth.systemExclusive(gs(0x50, 0x00, 0x7f, [0]), { port });
            return [volume, synth.midiParameters.system];
        });
        expect(after).toEqual([
            [0, "gs"],
            [0, "gs"],
            [0, "gs"],
            [1, "xg"],
            [1, "xg"]
        ]);
    });

    test("has a whole port number from -1", () => {
        const synth = synthWith();
        for (const port of [-2, 1.5])
            expect(() => {
                synth.systemExclusive(GM_ON, { port });
            }).toThrow(`Invalid MIDI port: ${port}.`);
    });
});

const rxOf = (synth: SpessaSynthProcessor, channel: number) => {
    const { rxPort, midiParameters } = synth.midiChannels[channel];
    return { port: rxPort, channel: midiParameters.rxChannel };
};

describe("a receive channel", () => {
    // GS Rx CHANNEL of the parts 1 to 9
    const setRxChannel = (part: number, value: number) =>
        gs(0x40, 0x10 | part, 0x02, [value]);

    test("can be the one of another part, both get its messages then", () => {
        const synth = synthWith();
        synth.systemExclusive(setRxChannel(5, 0));
        synth.controllerChange(0, brightness, 30);
        synth.controllerChange(4, brightness, 40);
        expect(brightnessOf(synth)).toEqual({ 0: 30, 4: 30 });
    });

    test("is off with a value above 15", () => {
        for (const value of [0x10, 0x11]) {
            const synth = synthWith();
            synth.systemExclusive(setRxChannel(3, value));
            synth.controllerChange(2, brightness, 40);
            expect(brightnessOf(synth)).toEqual({});
            expect(rxOf(synth, 2).channel).toBe(-1);
        }
    });

    test("is on the port of the port select for live input", () => {
        const synth = synthWithPorts(2);
        synth.midiChannels[20].setMIDIParameter("rxChannel", 16);
        synth.processMessage(portSelect(2));
        synth.processMessage(setBrightness(50));
        expect(brightnessOf(synth)).toEqual({ 16: 50, 20: 50 });
    });

    test("counts from the group of ports in XG, and stays with a value above 63", () => {
        const synth = synthWithPorts(8);
        synth.systemExclusive(xg(0x08, 22, 0x04, [35]), { port: 1 });
        synth.systemExclusive(xg(0x08, 3, 0x04, [1]), { port: 4 });
        synth.systemExclusive(xg(0x08, 3, 0x04, [69]), { port: 4 });
        expect(rxOf(synth, 22).channel).toBe(35);
        expect(rxOf(synth, 67).channel).toBe(65);
    });

    test("goes back to the own one with a reset", () => {
        for (const reset of [GS_RESET, GM_ON, XG_ON]) {
            const synth = synthWith();
            synth.systemExclusive(setRxChannel(3, 0x10));
            synth.systemExclusive(setRxChannel(5, 0));
            synth.systemExclusive(reset);
            for (const { channel } of synth.midiChannels)
                synth.controllerChange(channel, brightness, channel);
            const values = synth.midiChannels.map((_, i) =>
                controllerValue(synth, i, brightness)
            );
            expect(values).toEqual([...Array.from({ length: 16 }).keys()]);
        }
    });
});

describe("the receive port", () => {
    // GS CHANNEL MSG RX PORT, a part is 0x01 to 0x10 for port A, 0x11 to 0x20 for port B and so on
    const setRxPort = (
        synth: SpessaSynthProcessor,
        part: number,
        value: number,
        port = 0
    ) => {
        synth.systemExclusive(gs(0x00, 0x01, part, [value]), { port });
    };
    const B01 = 0x11;

    test("is the own one at the start", () => {
        const synth = synthWithPorts(2);
        expect(rxOf(synth, 3)).toEqual({ port: 0, channel: 3 });
        expect(rxOf(synth, 20)).toEqual({ port: 1, channel: 20 });
    });

    test("can be another one of the same four ports", () => {
        const synth = synthWithPorts(8);
        // The port of the message only says which four
        setRxPort(synth, B01, 0, 3);
        expect(rxOf(synth, 16)).toEqual({ port: 0, channel: 0 });
        setRxPort(synth, B01, 0, 5);
        expect(rxOf(synth, 80)).toEqual({ port: 4, channel: 64 });

        synth.processMessage(setBrightness(40), { port: 0 });
        synth.processMessage(setBrightness(41), { port: 1 });
        synth.processMessage(setBrightness(45), { port: 4 });
        expect(brightnessOf(synth)).toEqual({ 0: 40, 16: 40, 64: 45, 80: 45 });
    });

    test("stays with a wrong value, a wrong part or without a port", () => {
        const synth = synthWithPorts(8);
        setRxPort(synth, B01, 0);
        setRxPort(synth, B01, 4);
        setRxPort(synth, B01, 0x7f, -1);
        expect(rxOf(synth, 16).port).toBe(0);
        // Channel 65 exists, but not in this group
        setRxPort(synth, 0x41, 1);
        expect(rxOf(synth, 64).port).toBe(4);
        setRxPort(synth, 0x01, 1, -1);
        expect(rxOf(synth, 0)).toEqual({ port: 0, channel: 0 });
    });

    test("moves the receive channel, but not the messages for the part", () => {
        const synth = synthWithPorts(2);
        setRxPort(synth, B01, 0);
        // Block 40 from port B is still the part B01, from port A it is A01
        synth.systemExclusive(gs(0x40, 0x11, 0x02, [3]), { port: 1 });
        expect(rxOf(synth, 16)).toEqual({ port: 0, channel: 3 });
        synth.systemExclusive(gs(0x40, 0x11, 0x19, [5]), { port: 0 });
        expect(volumeOf(synth)).toEqual({ 0: 5 });
    });

    test("doesn't turn a part on again", () => {
        const synth = synthWithPorts(2);
        synth.systemExclusive(gs(0x40, 0x12, 0x02, [0x10]));
        setRxPort(synth, 0x02, 1);
        expect(rxOf(synth, 1)).toEqual({ port: 1, channel: -1 });
    });

    test("goes back with a reset, but not when the receive channel is locked", () => {
        const synth = synthWithPorts(2);
        const [first, , third] = [0, 1, 2].map((i) => synth.midiChannels[i]);
        for (const part of [0x01, 0x03]) setRxPort(synth, part, 1);
        third.lockMIDIParameter("rxChannel", true);
        expect(first.rxPort).toBe(1);

        setRxPort(synth, 0x03, 0);
        synth.systemExclusive(GS_RESET);
        expect(rxOf(synth, 0)).toEqual({ port: 0, channel: 0 });
        expect(rxOf(synth, 2)).toEqual({ port: 1, channel: 18 });

        third.lockMIDIParameter("rxChannel", false);
        synth.systemExclusive(GM_ON);
        expect(rxOf(synth, 2)).toEqual({ port: 0, channel: 2 });
    });

    test("can change in GM too", () => {
        const synth = synthWithPorts(2);
        synth.systemExclusive(GM_ON);
        setRxPort(synth, B01, 0);
        expect(rxOf(synth, 16)).toEqual({ port: 0, channel: 0 });
    });

    test("is in a snapshot", () => {
        const synth = synthWithPorts(2);
        synth.midiChannels[20].rxPort = 0;
        // The channel is on the port the part listens to
        synth.systemExclusive(gs(0x40, 0x15, 0x02, [5]), { port: 1 });
        const moved = { port: 0, channel: 5 };
        expect(rxOf(synth, 20)).toEqual(moved);
        const snapshot = synth.getSnapshot();
        expect(snapshot.midiChannels[20].rxPort).toBe(0);
        synth.reset();
        expect(rxOf(synth, 20)).toEqual({ port: 1, channel: 20 });
        synth.applySnapshot(snapshot);
        expect(rxOf(synth, 20)).toEqual(moved);
    });
});
