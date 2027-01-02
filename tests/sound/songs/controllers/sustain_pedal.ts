import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Sustain Pedal");

// The organ sounds for as long as it is held
test.init(0, 0, 16);

const pedal = (value: number) => test.cc(MIDIControllers.sustainPedal, value);

test.text("Pressed before the notes");
pedal(127).note(48, 100, 240).note(55, 100, 240).note(64, 100, 240).wait(480);
pedal(0).wait(480);

test.text("Pressed while a note is on");
test.noteOn(48, 100).wait(240);
pedal(127).wait(240).noteOff(48).wait(480);
pedal(0).wait(480);

// The key is still held, so the note goes on
test.text("Released while a note is on");
pedal(127).noteOn(48, 100).wait(240);
pedal(0).wait(480).noteOff(48).wait(480);

test.text("The same key again and again");
pedal(127);
for (let i = 0; i < 4; i++) test.note(60, 100, 120).wait(240);
pedal(0).wait(480);

test.text("63 is up");
pedal(63).note(60, 100, 240).wait(480);
test.text("64 is down");
pedal(64).note(60, 100, 240).wait(480);
pedal(0).programChangeOnly(48).wait(480);

// The strings fade out slowly, but a note that has ended can't be caught anymore
test.text("Pressed after the note").note(60, 100, 720).wait(60);
pedal(127).wait(960);
pedal(0);

export const song = test.make();
