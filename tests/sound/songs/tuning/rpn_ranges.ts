import { MIDIControllers, RegisteredParameterTypes } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("RPN Ranges");

test.switchChannel(1).init(0, 0, 81).switchChannel(0).init(0, 0, 81);

const setRange = (
    range: "pitchWheelRange" | "modulationDepth",
    semitones: number,
    lsb = 0
) => test.rpn(RegisteredParameterTypes[range], (semitones << 7) | lsb);

// The wheel stays at the top, and channel 2 plays the key this should reach
test.pitch(16_383).playPair(60, 62);
for (const semitones of [12, 24, 1, 0])
    setRange("pitchWheelRange", semitones).playPair(60, 60 + semitones);
// The LSB is in cents, so this is a quarter tone below key 67
setRange("pitchWheelRange", 6, 50).playPair(60, 67);

// Nothing is selected after this, so the data entry must not change the range
test.text("RPN NULL")
    .cc(MIDIControllers.registeredParameterMSB, 127)
    .cc(MIDIControllers.registeredParameterLSB, 127)
    .cc(MIDIControllers.dataEntryMSB, 2)
    .playPair(60, 67);

test.noteOn(48, 100).wait(480);
setRange("pitchWheelRange", 12).wait(480).noteOff(48);

// The mod wheel moves the pitch by this much. The LSB counts 128 steps in a semitone
test.pitch(8192).cc(MIDIControllers.modulationWheel, 127).playPair();
for (const [semitones, lsb] of [
    [0, 0],
    [2, 0],
    [0, 16],
    [12, 0]
])
    setRange("modulationDepth", semitones, lsb).playPair();

export const song = test.make();
