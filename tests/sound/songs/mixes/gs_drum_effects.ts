import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Drum Effects", { channel: 9 });

// Kick, snare, hi-hat and two toms
const KICK = [36];
const SNARE = [38];
const HAT = [42, 46];
const TOMS = [45, 48];

const play = () => {
    for (const keys of [KICK, HAT, SNARE, HAT, KICK, TOMS, SNARE, TOMS])
        for (const key of keys) test.note(key, 110, 480 / keys.length);
    return test.wait(960);
};

test.init(0, 0, 0, {
    reverbDepth: 127,
    chorusDepth: 127,
    variationDepth: 127
});
test.text("The sends of the kit");
play();

test.text("Dry kick, snare to reverb, hi-hat to chorus, toms to delay");
for (const [keys, reverb, chorus, delay] of [
    [KICK, 0, 0, 0],
    [SNARE, 127, 0, 0],
    [HAT, 0, 127, 0],
    [TOMS, 0, 0, 127]
] as const) {
    for (const key of keys) {
        test.gs(0x41, 0x05, key, [reverb])
            .gs(0x41, 0x06, key, [chorus])
            .gs(0x41, 0x09, key, [delay]);
    }
}
play();

test.text("The whole kit through a compressor");
const efx = test.efx(0x01, 0x30);
play();
test.text("The compressor sends to reverb and delay");
efx.setParam(0x17, 80).setParam(0x19, 80);
play();

export const song = test.make();
