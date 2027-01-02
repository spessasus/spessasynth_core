import {
    MIDIControllers,
    NonRegisteredParameterTypesLSB,
    NonRegisteredParameterTypesMSB
} from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("NRPN Sound");

const set = (
    parameter: keyof typeof NonRegisteredParameterTypesLSB,
    value: number
) =>
    test
        .text(`${parameter} ${value}`)
        .nrpn(
            (NonRegisteredParameterTypesMSB.partParameter << 7) |
                NonRegisteredParameterTypesLSB[parameter],
            value
        );

// The vibrato of the synthesizer. The first message of any kind turns it on
test.switchChannel(1).init(0, 0, 81).switchChannel(0).init(0, 0, 81);
test.text("No vibrato").playPair();
set("vibratoDepth", 40).playPair();
set("vibratoDelay", 0).playPair();
set("vibratoRate", 16).playPair();
set("vibratoRate", 100).playPair();
// The mod wheel turns it off, even with this tiny value
test.text("Mod wheel 1").cc(MIDIControllers.modulationWheel, 1).playPair();

// The others are the same as the controllers
const play = (
    parameter: keyof typeof NonRegisteredParameterTypesLSB,
    values: number[],
    key = 48
) => {
    for (const value of values)
        set(parameter, value).note(key, 100, 840).wait(360);
    set(parameter, 64);
};
test.init(0, 0, 56);
play("tvfCutoffFrequency", [64, 20, 100]);
play("tvfResonance", [90, 127]);
test.init(0, 0, 48);
play("envelopeAttackTime", [64, 20, 90]);
play("envelopeReleaseTime", [20, 125]);
test.switchChannel(9);
play("envelopeDecayTime", [30, 124], 57);

// GM ignores them
test.reset("gm").switchChannel(0).init(0, 0, 56);
set("tvfCutoffFrequency", 20).note(48, 100, 840);

export const song = test.make();
export const customVibrato = true;
