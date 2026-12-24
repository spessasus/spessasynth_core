import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS EFX Switch");

test.init(0, 0, 81, { reverbDepth: 60 });

// The type changes while the notes go on
test.noteOn(48, 80).noteOn(55, 80).noteOn(64, 80);
for (const [typeMSB, typeLSB, name] of [
    [0x01, 0x10, "Overdrive"],
    [0x01, 0x42, "Stereo Chorus"],
    [0x01, 0x50, "Stereo Delay"],
    [0x01, 0x60, "2 Voice Pitch Shifter"],
    [0x01, 0x25, "Tremolo"],
    [0x01, 0x55, "Reverb"],
    [0x11, 0x03, "Overdrive 1 and 2"],
    [0x04, 0x00, "Guitar Multi 1"],
    [0x00, 0x00, "Thru"]
] as const) {
    test.text(name).efx(typeMSB, typeLSB);
    test.wait(960);
}
for (const [assign, name] of [
    [0, "Without the effect"],
    [1, "Through the effect again"]
] as const) {
    test.text(name).gs(0x40, 0x41, 0x22, [assign]).wait(960);
}
test.text("Overdrive while the notes end").efx(0x01, 0x10);
test.noteOff(48).noteOff(55).noteOff(64).wait(480);

export const song = test.make();
