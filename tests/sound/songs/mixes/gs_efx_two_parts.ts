import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS EFX Two Parts");

// Both parts send to the same reverb
const sends = { reverbDepth: 100 };
test.init(0, 0, 27, sends).switchChannel(1).init(0, 0, 16, sends);

const playBoth = () =>
    test
        .switchChannel(1)
        .noteOn(72, 60)
        .switchChannel(0)
        .riff()
        .switchChannel(1)
        .noteOff(72)
        .wait(480);

test.text("Without the effect");
playBoth();
test.text("Part 1 through the distortion").switchChannel(0);
const efx = test.efx(0x01, 0x11);
playBoth();
test.text("The distortion sends to the reverb");
efx.setParam(0x17, 100);
playBoth();
test.text("Both parts through the distortion").gs(0x40, 0x42, 0x22, [1]);
playBoth();
test.text("Only part 2 through the distortion").gs(0x40, 0x41, 0x22, [0]);
playBoth();

export const song = test.make();
