import {
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers
} from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("SF2 NRPN");

// This sound has a filter with an envelope and both LFOs. Channel 2 plays it without any changes
test.switchChannel(1).init(0, 0, 56).switchChannel(0).init(0, 0, 56);

const set = (generator: GeneratorType, offset: number) =>
    test.nrpnOffset((120 << 7) | generator, offset);

test.text("Unchanged").playPair(48);
for (const [name, offset] of [
    ["modLfoToPitch", 40],
    ["vibLfoToPitch", 60],
    ["modEnvToPitch", 60],
    ["initialFilterFc", -900],
    ["initialFilterQ", 200],
    ["modLfoToFilterFc", 900],
    ["modEnvToFilterFc", -1800],
    ["modLfoToVolume", 120],
    ["pan", -500],
    ["pan", 500],
    ["delayModEnv", 5300],
    ["attackVolEnv", 5600],
    ["sustainVolEnv", 300],
    ["releaseVolEnv", 900],
    ["initialAttenuation", 200],
    ["coarseTune", 5],
    ["fineTune", 20],
    ["scaleTuning", -10]
] as const) {
    test.text(`${name} ${offset}`);
    set(GeneratorTypes[name], offset).playPair(48);
    set(GeneratorTypes[name], 0);
}

// An LSB of 100 adds 100 to the number. So this one is 108, which doesn't exist, and not the filter cutoff
test.text("Number 108")
    .cc(MIDIControllers.nonRegisteredParameterMSB, 120)
    .cc(MIDIControllers.nonRegisteredParameterLSB, 100)
    .cc(MIDIControllers.nonRegisteredParameterLSB, 8)
    .cc(MIDIControllers.dataEntryMSB, 32)
    .playPair(48);

test.text("initialAttenuation under a held note").noteOn(48, 100);
for (let offset = 0; offset < 640; offset += 20)
    set(GeneratorTypes.initialAttenuation, offset).wait(30);
test.noteOff(48).wait(240);

test.reset("gs").init(0, 0, 56).note(48, 100, 840);

export const song = test.make();
