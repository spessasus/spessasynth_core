import {
    MIDIControllers,
    NonRegisteredParameterTypesMSB
} from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Effect Sends");

const EFFECTS = [
    {
        name: "reverb",
        controller: MIDIControllers.reverbDepth,
        nrpn: NonRegisteredParameterTypesMSB.drumReverb,
        // The addresses in the GS and the XG drum setup
        gs: 0x05,
        xg: 0x05
    },
    {
        name: "chorus",
        controller: MIDIControllers.chorusDepth,
        nrpn: NonRegisteredParameterTypesMSB.drumChorus,
        gs: 0x06,
        xg: 0x06
    },
    {
        name: "delay",
        controller: MIDIControllers.variationDepth,
        nrpn: NonRegisteredParameterTypesMSB.drumVariation,
        gs: 0x09,
        xg: 0x07
    }
];
const SNARE = 38;
const TOM = 45;

// A short note, then the effects alone
const play = (key: number) => test.note(key, 110, 120).wait(600);

// One send at a time, from a drum and from a part
const playSends = (system: "gs" | "xg") => {
    test.switchChannel(9).init(0, 0, 0, {
        reverbDepth: 127,
        chorusDepth: 127,
        variationDepth: 127
    });
    const setUpTom = (address: number, value: number) =>
        system === "gs"
            ? test.gs(0x41, address, TOM, [value])
            : test.xg(0x30, TOM, address, [value]);
    for (const effect of EFFECTS) {
        test.nrpn((effect.nrpn << 7) | SNARE, 0);
        setUpTom(effect[system], 0);
    }
    test.text(`${system}, drums without sends`);
    play(SNARE);
    play(TOM);
    for (const effect of EFFECTS) {
        const nrpn = (effect.nrpn << 7) | SNARE;
        test.text(`${system}, drum NRPN, ${effect.name}`).nrpn(nrpn, 127);
        play(SNARE).nrpn(nrpn, 0);
    }
    for (const effect of EFFECTS) {
        test.text(`${system}, drum setup, ${effect.name}`);
        setUpTom(effect[system], 127);
        play(TOM);
        setUpTom(effect[system], 0);
    }

    test.switchChannel(0).init(0, 0, 27);
    for (const effect of EFFECTS) {
        test.text(`${system}, part, ${effect.name}`).cc(effect.controller, 127);
        play(60).cc(effect.controller, 0);
    }
};

playSends("gs");

// The AWE32 sends are 0 to 255, counted from the center of the data entry
for (const [nrpn, name] of [
    [25, "chorus"],
    [26, "reverb"]
] as const) {
    test.text(`AWE32 NRPN, ${name}`).nrpn((127 << 7) | nrpn, 65, 127);
    play(60).nrpn((127 << 7) | nrpn, 64);
}

test.reset("xg");
// The variation as a system effect
test.xg(0x02, 0x01, 0x5a, [1]);
playSends("xg");

export const song = test.make();
