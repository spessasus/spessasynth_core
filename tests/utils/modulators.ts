import {
    type GeneratorType,
    GeneratorTypes,
    type MIDIController,
    MIDIControllers,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../src";

/**
 * A MIDI controller as a source: 0 at 0, half of the amount at 64 and 127/128 of it at 127.
 */
export const linearCC = (controller: MIDIController) =>
    new ModulatorSource(controller, ModulatorCurveTypes.linear, true);

/**
 * A linear modulator from a MIDI controller.
 */
export const fromCC = (
    controller: MIDIController,
    destination: GeneratorType,
    amount: number
) =>
    new Modulator(
        linearCC(controller),
        new ModulatorSource(),
        destination,
        amount
    );

/**
 * A modulator without a source, it always adds its amount.
 */
export const fixed = (destination: GeneratorType, amount: number) =>
    new Modulator(
        new ModulatorSource(),
        new ModulatorSource(),
        destination,
        amount
    );

/**
 * The vibrato of the modulation wheel in the SFe form, with the Modulation Depth Range as its amount source.
 */
export const vibrato = (
    amount: number,
    destination: GeneratorType = GeneratorTypes.vibLfoToPitch
) =>
    new Modulator(
        linearCC(MIDIControllers.modulationWheel),
        new ModulatorSource(ModulatorControllerSources.modulationDepthRange),
        destination,
        amount
    );
