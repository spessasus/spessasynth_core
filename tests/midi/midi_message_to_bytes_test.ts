// Assertion tests for MIDIMessage.toBytes.
// Usage: npx tsx tests/midi/midi_message_to_bytes_test.ts
import {
    MIDIControllers,
    MIDIMessage,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaSynthProcessor
} from "../../src";
import { checkEqual, finish } from "../utils/check";

const bytes = (m: MIDIMessage) => Array.from(m.toBytes());

checkEqual(
    bytes(MIDIMessage.controllerChange(0, 3, MIDIControllers.mainVolume, 100)),
    [0xb3, 7, 100],
    "controller change: status byte with the channel, then the data"
);
checkEqual(
    bytes(MIDIMessage.programChange(0, 9, 25)),
    [0xc9, 25],
    "program change"
);
checkEqual(
    bytes(MIDIUtils.reset(0, "gm")),
    [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7],
    "System Exclusive: 0xF0, then the data up to the closing 0xF7"
);
checkEqual(
    bytes(
        new MIDIMessage(
            0,
            MIDIMessageTypes.systemExclusiveEscape,
            new Uint8Array([0xf3, 0x01])
        )
    ),
    [0xf3, 0x01],
    "System Exclusive escape: the data as it is"
);

const message = MIDIMessage.programChange(0, 0, 5);
const copy = message.toBytes();
copy[1] = 99;
checkEqual(message.data[0], 5, "the returned array is a copy");

let error = "";
try {
    new MIDIMessage(
        0,
        MIDIMessageTypes.setTempo,
        new Uint8Array([0x07, 0xa1, 0x20])
    ).toBytes();
} catch (error_) {
    error = String(error_);
}
checkEqual(error.includes("Meta Event"), true, "a Meta Event throws");

// The synth ignored Meta Events before toBytes() existed, so it still has to
let synthError = "";
try {
    new SpessaSynthProcessor(44_100).processMessage(
        new MIDIMessage(
            0,
            MIDIMessageTypes.setTempo,
            new Uint8Array([0x07, 0xa1, 0x20])
        )
    );
} catch (error_) {
    synthError = String(error_);
}
checkEqual(synthError, "", "processMessage ignores a Meta Event");

finish("midi_message_to_bytes_test");
