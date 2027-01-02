// Assertion tests for MIDIMessage.toBytes.
import { describe, expect, test } from "vitest";
import {
    MIDIControllers,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaSynthProcessor
} from "../../src";

const bytes = (m: MIDIMessage) => Array.from(m.toBytes());

test("a voice message is its status byte with the channel, then the data", () => {
    const volume = MIDIMessage.controllerChange(
        0,
        3,
        MIDIControllers.mainVolume,
        100
    );
    expect(bytes(volume)).toEqual([0xb3, 7, 100]);
    expect(bytes(MIDIMessage.programChange(0, 9, 25))).toEqual([0xc9, 25]);
});

test("a System Exclusive is 0xF0, then the data up to the closing 0xF7", () => {
    expect(bytes(MIDIUtils.reset(0, "gm"))).toEqual([
        0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7
    ]);
});

test("a System Exclusive escape is the data as it is", () => {
    const escape = new MIDIMessage(
        0,
        MIDIMessageTypes.systemExclusiveEscape,
        new Uint8Array([0xf3, 0x01])
    );
    expect(bytes(escape)).toEqual([0xf3, 0x01]);
});

test("the returned array is a copy", () => {
    const message = MIDIMessage.programChange(0, 0, 5);
    message.toBytes()[1] = 99;
    expect(message.data[0]).toBe(5);
});

describe("a Meta Event", () => {
    const tempo = new MIDIMessage(
        0,
        MIDIMessageTypes.setTempo,
        new Uint8Array([0x07, 0xa1, 0x20])
    );

    test("throws", () => {
        expect(() => tempo.toBytes()).toThrow("Meta Event");
    });

    // So it must not call toBytes() for them
    test("is ignored by the synth", () => {
        const synth = new SpessaSynthProcessor(44_100);
        expect(() => {
            synth.processMessage(tempo);
        }).not.toThrow();
    });
});
