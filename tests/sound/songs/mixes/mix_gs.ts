import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";
import { type BandRole, playBand } from "../../play_band";

const test = new MIDITestMaker("Mix GS");

// Sixteen parts with other banks, the drums on channels 10 and 11
const PARTS: { role: BandRole; bank: number; program: number; pan: number }[] =
    [
        { role: "melody", bank: 0, program: 81, pan: 64 },
        { role: "chords", bank: 0, program: 27, pan: 40 },
        { role: "bass", bank: 0, program: 33, pan: 64 },
        { role: "chords", bank: 0, program: 48, pan: 64 },
        { role: "arpeggio", bank: 8, program: 11, pan: 10 },
        { role: "arpeggio", bank: 16, program: 24, pan: 118 },
        { role: "chords", bank: 1, program: 80, pan: 80 },
        { role: "melody", bank: 1, program: 81, pan: 50 },
        { role: "chords", bank: 0, program: 16, pan: 100 },
        { role: "drums", bank: 0, program: 0, pan: 64 },
        { role: "drums", bank: 0, program: 25, pan: 90 },
        { role: "bass", bank: 0, program: 38, pan: 64 },
        { role: "arpeggio", bank: 0, program: 104, pan: 30 },
        { role: "chords", bank: 0, program: 90, pan: 64 },
        { role: "melody", bank: 0, program: 60, pan: 70 },
        { role: "chords", bank: 0, program: 54, pan: 20 }
    ];

// Hall 2, Chorus 3 and Pan Delay 1
test.gs(0x40, 0x01, 0x30, [4])
    .gs(0x40, 0x01, 0x38, [2])
    .gs(0x40, 0x01, 0x50, [4]);
// Channel 11 plays drums from the second map
test.gs(0x40, 0x1a, 0x15, [2]);

for (const [channel, { bank, program, pan }] of PARTS.entries()) {
    test.switchChannel(channel)
        .init(bank, 0, program, {
            mainVolume: 80,
            reverbDepth: 50,
            chorusDepth: 8 * channel,
            variationDepth: channel === 0 ? 60 : 0
        })
        .cc(MIDIControllers.pan, pan);
}
const roles = PARTS.map(({ role }) => role);
test.text("All parts");
playBand(test, roles, 4);

test.text("Part 2 through the overdrive, darker chords, other drums");
test.switchChannel(1).efx(0x01, 0x10).setParam(0x17, 40);
// The filter of part 4, the snare of the first map and the hi-hat of the second
test.switchChannel(3).nrpn(0xa0, 34);
test.gs(0x41, 0x01, 38, [54]).gs(0x41, 0x14, 42, [1]);
playBand(test, roles, 4);

export const song = test.make();
