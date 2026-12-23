import { expect, test } from "vitest";
import {
    BasicPreset,
    MIDIControllers,
    MIDIUtils,
    SpessaSynthProcessor
} from "../../src";
import {
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample
} from "./sfe/sfe_test_utils";

const NOTES = 8;

const bank = makeBank(sineSample());
const kit = new BasicPreset(bank);
kit.isGMGSDrum = true;
kit.createZone(bank.instruments[0]);
bank.addPresets([kit]);

/**
 * Plays notes with a random pan on several synthesizers, one quantum on each in turns.
 * @returns both channels of each synthesizer.
 */
function renderInTurns(count: number) {
    const synths = Array.from({ length: count }, () => {
        const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
            effectsEnabled: false,
            eventsEnabled: false
        });
        synth.soundBankManager.addSoundBank(bank, "test");
        // Random pan for part 1 and for drum key 60
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x1c, [0]));
        for (const [controller, value] of [
            [MIDIControllers.nonRegisteredParameterMSB, 0x1c],
            [MIDIControllers.nonRegisteredParameterLSB, 60],
            [MIDIControllers.dataEntryMSB, 0]
        ] as const)
            synth.controllerChange(9, controller, value);
        return {
            synth,
            left: new Float32Array(NOTES * QUANTUM),
            right: new Float32Array(NOTES * QUANTUM)
        };
    });
    for (let note = 0; note < NOTES; note++) {
        for (const { synth, left, right } of synths) {
            synth.noteOn(note % 2 === 0 ? 0 : 9, 60, 127);
            synth.process(left, right, note * QUANTUM, QUANTUM);
            synth.stopAll(true);
        }
    }
    return synths.map(({ left, right }) => ({ left, right }));
}

test("every note has its own pan", () => {
    const [{ left, right }] = renderInTurns(1);
    const pans = Array.from({ length: NOTES }, (_, note) => {
        // The last point of the note
        const i = (note + 1) * QUANTUM - 1;
        return (left[i] / right[i]).toFixed(3);
    });
    expect(new Set(pans).size).toBe(NOTES);
});

test("two synthesizers don't take random numbers from each other", () => {
    const [alone] = renderInTurns(1);
    expect(renderInTurns(2)).toEqual([alone, alone]);
});
