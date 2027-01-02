import { MIDIControllers, MIDIUtils } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GM And GM2", { system: "gm" });

const play = () => {
    test.switchChannel(9).note(38, 110, 120).wait(120);
    return test.switchChannel(0).chord();
};
// The next reset takes all of this back
const playChanged = () => {
    test.text("Changed controllers")
        .switchChannel(0)
        .programChangeOnly(81)
        .cc(MIDIControllers.pan, 0)
        .cc(MIDIControllers.reverbDepth, 127)
        .pitch(12_288);
    play();
};

test.text("GM On");
play();
playChanged();
test.reset("gm");
play();
playChanged();
test.reset("gm2");
play();

// GM2 has its melodic banks at 121 and the drums at 120
test.programChange(121, 3, 81);
play();
test.switchChannel(10).programChange(120, 0, 25);
test.note(38, 110, 240).note(36, 110, 240);

// The effects have their own GM2 messages
const REVERB = 1;
const CHORUS = 2;
const setEffect = (effect: number, parameter: number, value: number) =>
    test.sysEx(
        MIDIUtils.deviceControl(0x05, [1, 1, 1, 1, effect, parameter, value])
    );

test.switchChannel(0).init(121, 0, 27, { reverbDepth: 127 });
for (const [parameter, value, name] of [
    [0, 0, "Small Room"],
    [0, 4, "Large Hall"],
    [0, 8, "Plate"],
    [1, 127, "longest time"]
] as const) {
    test.text(`Reverb, ${name}`);
    setEffect(REVERB, parameter, value);
    play();
}
test.cc(MIDIControllers.reverbDepth, 0).cc(MIDIControllers.chorusDepth, 127);
for (const [parameter, value, name] of [
    [0, 0, "Chorus 1"],
    [0, 5, "Flanger"],
    [1, 40, "faster"],
    [2, 127, "deeper"],
    [3, 100, "more feedback"],
    [4, 127, "into the reverb"]
] as const) {
    test.text(`Chorus, ${name}`);
    setEffect(CHORUS, parameter, value);
    play();
}

test.text("GM Off, back to GS").sysEx([0x7e, 0x7f, 0x09, 0x02, 0xf7]);
play();

export const song = test.make();
