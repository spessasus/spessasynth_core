import { MIDIControllers } from "../../../../src";
import { splitmix32 } from "../../../../src/utils/other";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Random Notes");

const random = splitmix32(4503);
const pick = (count: number) => Math.floor(random() * count);

const CONTROLLERS = [
    MIDIControllers.modulationWheel,
    MIDIControllers.portamentoTime,
    MIDIControllers.mainVolume,
    MIDIControllers.pan,
    MIDIControllers.expression,
    MIDIControllers.sustainPedal,
    MIDIControllers.portamentoOnOff,
    MIDIControllers.softPedal,
    MIDIControllers.filterResonance,
    MIDIControllers.releaseTime,
    MIDIControllers.attackTime,
    MIDIControllers.brightness,
    MIDIControllers.decayTime,
    MIDIControllers.vibratoRate,
    MIDIControllers.vibratoDepth,
    MIDIControllers.vibratoDelay,
    MIDIControllers.reverbDepth,
    MIDIControllers.chorusDepth,
    MIDIControllers.variationDepth
];

// Channels 3 to 10, so the drums play too
for (let step = 0; step < 224; step++) {
    if (step % 16 === 0) test.text(`Step ${step}`);
    test.switchChannel(2 + pick(8));
    switch (pick(8)) {
        case 0: {
            test.programChangeOnly(pick(128));
            break;
        }

        case 1: {
            test.pitch(pick(16_384));
            break;
        }

        case 2: {
            test.pressure(pick(128));
            break;
        }

        default: {
            test.cc(CONTROLLERS[pick(CONTROLLERS.length)], pick(128));
        }
    }

    // Three notes for each change, up to a second long
    for (let i = 0; i < 3; i++) {
        test.switchChannel(2 + pick(8));
        const length = 60 + pick(900);
        test.note(36 + pick(60), 40 + pick(88), length).wait(-length);
    }
    test.wait(120);
}
test.wait(960);

export const song = test.make();
