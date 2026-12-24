import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";
import { type BandRole, playBand } from "../../play_band";

const test = new MIDITestMaker("Mix XG", { system: "xg" });

// Sixteen parts with other banks, the drums on channels 10 and 11
const PARTS: {
    role: BandRole;
    bankMSB: number;
    bankLSB: number;
    program: number;
    pan: number;
}[] = [
    { role: "melody", bankMSB: 0, bankLSB: 3, program: 81, pan: 64 },
    { role: "chords", bankMSB: 0, bankLSB: 0, program: 27, pan: 40 },
    { role: "bass", bankMSB: 0, bankLSB: 0, program: 33, pan: 64 },
    { role: "chords", bankMSB: 0, bankLSB: 0, program: 48, pan: 64 },
    { role: "arpeggio", bankMSB: 0, bankLSB: 0, program: 11, pan: 10 },
    { role: "arpeggio", bankMSB: 0, bankLSB: 0, program: 24, pan: 118 },
    { role: "chords", bankMSB: 0, bankLSB: 6, program: 80, pan: 80 },
    { role: "melody", bankMSB: 0, bankLSB: 66, program: 80, pan: 50 },
    { role: "chords", bankMSB: 0, bankLSB: 0, program: 16, pan: 100 },
    { role: "drums", bankMSB: 127, bankLSB: 0, program: 0, pan: 64 },
    { role: "drums", bankMSB: 127, bankLSB: 0, program: 25, pan: 90 },
    { role: "bass", bankMSB: 0, bankLSB: 0, program: 38, pan: 64 },
    { role: "arpeggio", bankMSB: 0, bankLSB: 0, program: 104, pan: 30 },
    { role: "chords", bankMSB: 0, bankLSB: 0, program: 90, pan: 64 },
    { role: "melody", bankMSB: 0, bankLSB: 0, program: 60, pan: 70 },
    { role: "chords", bankMSB: 0, bankLSB: 0, program: 54, pan: 20 }
];

// Hall 2, Chorus 3 and Cross Delay as a system effect
test.xg(0x02, 0x01, 0x00, [0x01, 0x01])
    .xg(0x02, 0x01, 0x20, [0x41, 0x02])
    .xg(0x02, 0x01, 0x40, [0x08, 0x00])
    .xg(0x02, 0x01, 0x5a, [1]);

for (const [channel, part] of PARTS.entries()) {
    test.switchChannel(channel)
        .init(part.bankMSB, part.bankLSB, part.program, {
            mainVolume: 80,
            reverbDepth: 50,
            chorusDepth: 8 * channel,
            variationDepth: channel === 0 ? 60 : 0
        })
        .cc(MIDIControllers.pan, part.pan);
}
const roles = PARTS.map(({ role }) => role);
test.text("All parts");
playBand(test, roles, 4);

test.text("Two insertion effects, darker chords, other drums");
// Distortion on part 2 and the rotary speaker on part 9
test.xg(0x03, 0x00, 0x00, [0x49, 0x00])
    .xg(0x03, 0x00, 0x0c, [1])
    .xg(0x03, 0x01, 0x00, [0x45, 0x00])
    .xg(0x03, 0x01, 0x0c, [8]);
test.switchChannel(3).cc(MIDIControllers.brightness, 34);
// The pitch of the snare
test.xg(0x30, 38, 0x00, [54]);
playBand(test, roles, 4);

export const song = test.make();
