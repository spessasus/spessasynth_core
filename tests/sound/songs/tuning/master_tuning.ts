import { GeneratorTypes, MIDIUtils } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Master Tuning");

// The master tuning changes all parts alike, so comparing two of them can't show it.
// Instead the part and the drums get a narrow filter a bit above their pitch. The closer they are to it, the louder
const setUp = () => {
    const sf2 = 120 << 7;
    test.switchChannel(0).init(0, 0, 81);
    for (const [channel, cents] of [
        [0, 5740],
        [9, 4440]
    ]) {
        const cutoff = (cents - 13_500) / 2;
        test.switchChannel(channel)
            .nrpnOffset(sf2 | GeneratorTypes.initialFilterFc, cutoff)
            .nrpnOffset(sf2 | GeneratorTypes.initialFilterQ, 300);
    }
};
// The drums stay the same, only the XG key shift of their own part reaches them
const play = (name: string, message: number[]) => {
    test.text(name).sysEx(message);
    test.switchChannel(0).note(57, 100, 480);
    test.switchChannel(9).note(45, 100, 240).wait(240);
};

// Four half bytes, 1024 is the center and one step is 0.1 cents
const masterTune = (cents: number) => {
    const value = 1024 + 10 * cents;
    return [0, value >> 8, (value >> 4) & 15, value & 15];
};

setUp();
const { gs, xg, deviceControl } = MIDIUtils;
play("GS master tune, 0 cents", gs(0x40, 0x00, 0x00, masterTune(0)));
play("GS master tune, 40 cents", gs(0x40, 0x00, 0x00, masterTune(40)));
play("GS master tune, -60 cents", gs(0x40, 0x00, 0x00, masterTune(-60)));
play("XG master tune, 20 cents", xg(0x00, 0x00, 0x00, masterTune(20)));
play("Master fine tuning, -50 cents", deviceControl(0x03, [0, 32]));
play("Master fine tuning, 0 cents", deviceControl(0x03, [0, 64]));

play("GS key shift, 5 keys", gs(0x40, 0x00, 0x05, [69]));
play("XG transpose, -12 keys", xg(0x00, 0x00, 0x06, [52]));
play("Master coarse tuning, 2 keys", deviceControl(0x04, [0, 66]));
play("Master coarse tuning, 0 keys", deviceControl(0x04, [0, 64]));

// Only one part
play("GS part key shift, 3 keys", gs(0x40, 0x11, 0x16, [67]));
play("GS part key shift, 0 keys", gs(0x40, 0x11, 0x16, [64]));
play("GS part pitch offset, -6 Hz", gs(0x40, 0x11, 0x17, [4, 4]));
test.reset("xg");
setUp();
play("XG drum part key shift, 1 key", xg(0x08, 0x09, 0x08, [65]));

export const song = test.make();
