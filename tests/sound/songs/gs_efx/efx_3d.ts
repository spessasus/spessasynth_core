import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX 3D");

test.init(0, 0, 81);

// Speakers and headphones only differ at the sides
test.playEFX(0x01, 0x71, "3D Manual", [
    [0x03, 32, "from the left"],
    [0x11, 1, "headphones"],
    [0x03, 96, "from the right"],
    [0x03, 127, "from behind"]
]);
test.playEFX(0x01, 0x70, "3D Auto", [
    [0x04, 100, "speed 100"],
    [0x05, 0, "counterclockwise"],
    [0x11, 1, "headphones"],
    [0x06, 0, "without turning"]
]);

export const song = test.make();
