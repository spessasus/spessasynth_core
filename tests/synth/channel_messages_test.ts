// Assertion tests for the messages of a channel: controllers, the channel mode, the pitch wheel and program changes.
import { describe, expect, test, vi } from "vitest";
import {
    GeneratorTypes,
    type MIDIController,
    MIDIControllers,
    MIDIUtils
} from "../../src";
import {
    controllerValue,
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";
import { renderFor } from "../utils/run_sequencer";

const {
    allNotesOff,
    bankSelect,
    brightness,
    dataEntryMSB,
    expression,
    modulationWheel,
    modulationWheelLSB,
    monoModeOn,
    pan,
    polyModeOn,
    registeredParameterLSB,
    registeredParameterMSB,
    resetAllControllers,
    reverbDepth,
    sustainPedal,
    variationDepth
} = MIDIControllers;
const { fineTune, initialFilterFc, reverbEffectsSend } = GeneratorTypes;

describe("the pan controller", () => {
    // Some synthesizers play 0 like 1
    for (const value of [0, 1, 100])
        test(`has the value ${value} as it is`, () => {
            const synth = synthWith();
            synth.controllerChange(0, pan, value);
            expect(controllerValue(synth, 0, pan)).toBe(value);
            expect(synth.midiChannels[0].midiParameters.randomPan).toBe(false);
        });

    test("of 0 in GS SysEx is a random pan", () => {
        const synth = synthWith();
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x1c, [0]));
        expect(synth.midiChannels[0].midiParameters.randomPan).toBe(true);
    });
});

test("the GS master pan goes from 0, which is left, to 127", () => {
    const synth = synthWith();
    const panAt = (value: number) => {
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x06, [value]));
        return synth.midiParameters.pan;
    };
    expect([0, 64, 127].map((value) => panAt(value))).toEqual([-1, 0, 1]);
});

test("the XG variation send of a part is CC 94", () => {
    const synth = synthWith();
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x00, 0x14, [77]));
    expect(controllerValue(synth, 0, variationDepth)).toBe(77);
});

describe("the start values", () => {
    const CUTOFF = 6000;
    const synth = synthWith(
        makeBank(sineSample(), { [initialFilterFc]: CUTOFF })
    );
    synth.noteOn(0, 69, 100);
    const [{ modulatedGenerators }] = voicesOf(synth, 69);

    test("the reverb send (CC 91) is 40 of 127, so 31 %", () => {
        expect(controllerValue(synth, 0, reverbDepth)).toBe(40);
        expect(modulatedGenerators[reverbEffectsSend]).toBeNear(312, 1);
    });

    // There is no lower limit of 1500
    test("the brightness (CC 74) is in the middle, and reaches 4800 cents both ways", () => {
        expect(controllerValue(synth, 0, brightness)).toBe(64);
        expect(modulatedGenerators[initialFilterFc]).toBe(CUTOFF);
        synth.controllerChange(0, brightness, 127);
        expect(modulatedGenerators[initialFilterFc]).toBeNear(10_800, 100);
        synth.controllerChange(0, brightness, 0);
        expect(modulatedGenerators[initialFilterFc]).toBe(1200);
    });
});

test("CC 1 and CC 33 don't change each other (SFe 4.0, section 11.3)", () => {
    const synth = synthWith();
    const values = () => [
        controllerValue(synth, 0, modulationWheel),
        controllerValue(synth, 0, modulationWheelLSB)
    ];
    synth.controllerChange(0, modulationWheelLSB, 5);
    synth.controllerChange(0, modulationWheel, 10);
    expect(values()).toEqual([10, 5]);
    synth.controllerChange(0, modulationWheelLSB, 7);
    expect(values()).toEqual([10, 7]);
});

// Every controller that isn't in the recommended practice RP-015 keeps its value (SFe 4.0, section 11.5)
test("Reset All Controllers leaves the LSB of the wheel and of the expression alone", () => {
    const synth = synthWith();
    const expressionLSB = 43 as MIDIController;
    for (const controller of [
        modulationWheel,
        modulationWheelLSB,
        expression,
        expressionLSB
    ])
        synth.controllerChange(0, controller, 50);
    synth.controllerChange(0, resetAllControllers, 0);
    const { midiControllers } = synth.midiChannels[0];
    expect(midiControllers[modulationWheel]).toBe(0);
    expect(midiControllers[modulationWheelLSB]).toBe(50 << 7);
    expect(midiControllers[expression]).toBe(127 << 7);
    expect(midiControllers[expressionLSB]).toBe(50 << 7);
});

describe("the pitch wheel", () => {
    test("is a whole number from 0 to 16383", () => {
        const synth = synthWith();
        const wheelAt = (value: number) => {
            synth.pitchWheel(0, value);
            return synth.midiChannels[0].midiParameters.pitchWheel;
        };
        expect(wheelAt(16_384)).toBe(16_383);
        expect(wheelAt(8192.6)).toBe(8193);
        expect(wheelAt(-5)).toBe(0);
    });

    test("follows a new range (RPN 0) during a note", () => {
        const synth = synthWith(makeBank(sineSample()));
        synth.noteOn(0, 60, 100);
        synth.pitchWheel(0, 16_383);
        const [{ modulatedGenerators }] = voicesOf(synth, 60);
        expect(modulatedGenerators[fineTune]).toBeNear(200, 2);
        synth.controllerChange(0, registeredParameterMSB, 0);
        synth.controllerChange(0, registeredParameterLSB, 0);
        synth.controllerChange(0, dataEntryMSB, 12);
        expect(modulatedGenerators[fineTune]).toBeNear(1200, 12);
    });
});

// SFe 4.0, section 11.5
for (const [name, controller] of [
    ["All Notes Off", allNotesOff],
    ["Mono On", monoModeOn],
    ["Poly On", polyModeOn]
] as const)
    describe(`${name} ends the notes of the channel`, () => {
        const play = (pedal: number) => {
            const synth = synthWith(makeBank(sineSample()));
            synth.controllerChange(0, sustainPedal, pedal);
            synth.noteOn(0, 60, 100);
            // The shortest note has 0.03 s
            renderFor(synth, 0.06);
            const [voice] = voicesOf(synth, 60);
            synth.controllerChange(0, controller, 0);
            renderFor(synth, 0.01);
            return { synth, voice };
        };

        test("at once without the pedal", () => {
            expect(play(0).voice.isInRelease).toBe(true);
        });

        test("when the pedal goes up", () => {
            const { synth, voice } = play(127);
            expect(voice).toMatchObject({
                isActive: true,
                isHeld: true,
                isInRelease: false
            });
            synth.controllerChange(0, sustainPedal, 0);
            renderFor(synth, 0.01);
            expect(voice.isInRelease).toBe(true);
        });
    });

test("Mono On and Poly On set the mode of the channel", () => {
    const synth = synthWith();
    const { midiParameters } = synth.midiChannels[0];
    expect(midiParameters.polyMode).toBe(true);
    synth.controllerChange(0, monoModeOn, 1);
    expect(midiParameters.polyMode).toBe(false);
    synth.controllerChange(0, polyModeOn, 0);
    expect(midiParameters.polyMode).toBe(true);
});

// Sending the messages again would switch it to mono first
test("a reset goes straight back to poly mode", () => {
    const synth = synthWith();
    const [channel] = synth.midiChannels;
    synth.controllerChange(0, monoModeOn, 1);
    const spy = vi.spyOn(channel, "setMIDIParameter");
    synth.reset("gs");
    const modes = spy.mock.calls
        .filter(([parameter]) => parameter === "polyMode")
        .map(([, value]) => value);
    expect(modes).toEqual([true]);
    expect(channel.midiParameters.polyMode).toBe(true);
});

test("a program change without a preset sends an empty name", () => {
    const synth = synthWith();
    synth.setSystemParameter("eventsEnabled", true);
    const events = new Array<unknown>();
    synth.onEventCall = ({ type, data }) => {
        if (type === "programChange") events.push(data);
    };
    synth.controllerChange(0, bankSelect, 5);
    synth.programChange(0, 42);
    expect(events).toMatchObject([
        { channel: 0, name: "", bankMSB: 5, program: 42 }
    ]);
    expect(synth.midiChannels[0].preset).toBeUndefined();
});
