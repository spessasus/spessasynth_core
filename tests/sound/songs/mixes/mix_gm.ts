import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";
import { type BandRole, playBand } from "../../play_band";

const test = new MIDITestMaker("Mix GM", { system: "gm" });

// Ten parts, the drums on channel 10
const PARTS: { role: BandRole; program: number; pan: number }[] = [
    { role: "melody", program: 80, pan: 64 },
    { role: "chords", program: 48, pan: 30 },
    { role: "bass", program: 33, pan: 64 },
    { role: "arpeggio", program: 11, pan: 100 },
    { role: "chords", program: 16, pan: 90 },
    { role: "arpeggio", program: 24, pan: 20 },
    { role: "melody", program: 60, pan: 50 },
    { role: "chords", program: 90, pan: 70 },
    { role: "bass", program: 38, pan: 64 },
    { role: "drums", program: 0, pan: 64 }
];

for (const [channel, { program, pan }] of PARTS.entries()) {
    test.switchChannel(channel)
        .init(0, 0, program, {
            mainVolume: 90,
            reverbDepth: 50,
            chorusDepth: channel % 2 === 0 ? 40 : 0
        })
        .cc(MIDIControllers.pan, pan);
}
const roles = PARTS.map(({ role }) => role);
test.text("All parts");
playBand(test, roles, 4);

test.text("Other programs, softer");
for (const [channel, program] of [4, 52, 34, 14, 20, 28, 65, 95, 36].entries())
    test.switchChannel(channel)
        .programChangeOnly(program)
        .cc(MIDIControllers.expression, 80);
playBand(test, roles, 4);

test.text("Without the chords");
playBand(
    test,
    roles.map((role) => (role === "chords" ? undefined : role)),
    2
);

export const song = test.make();
