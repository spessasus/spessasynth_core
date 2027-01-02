/**
 * Various utilities for manipulating {@link DrumParameter}s.
 *
 * @group Synthesizer.Drum Sets
 * @module
 */
import type { DrumParameter, UserDrumSetParameter } from "./types";
import { DEFAULT_DRUM_REVERB } from "./midi_constants";

/**
 * Default drum parameter data.
 */
export const DEFAULT_DATA: readonly DrumParameter[] = Array.from(
    { length: 128 },
    (_, i) => ({
        pitchCoarse: 0,
        pitchFine: 0,
        level: 120,
        assignGroup: 0,
        pan: 64,
        reverbSend: DEFAULT_DRUM_REVERB[i],
        chorusSend: 0,
        variationSend: 0,
        rxNoteOn: true,
        rxNoteOff: false
    })
);
/**
 * Default User Drum parameter data.
 */
export const DEFAULT_USER_DATA: readonly UserDrumSetParameter[] = Array.from(
    { length: 128 },
    (_, i) => ({
        ...DEFAULT_DATA[i],
        sourceNoteNumber: i,
        // Default to 2 which is SC-88 drum set (confirmed with SCVA)
        sourceDrumSet: 2,
        program: 0
    })
);

// A user drum set has more parameters than these, so its copies can't simply go over all of its own
const DRUM_PARAMETERS = Object.keys(DEFAULT_DATA[0]) as (keyof DrumParameter)[];

/**
 * Copies the drum data into a specified drum parameter instance.
 * @param source the drum parameter instance to copy from.
 * @param dest the drum parameter instance to copy into.
 */
export function copyInto(source: DrumParameter, dest: DrumParameter) {
    for (const parameter of DRUM_PARAMETERS)
        dest[parameter] = source[parameter] as never;
}
/**
 * Checks if this drum parameter is the default.
 * @param param the param to check.
 * @param midiNote the MIDI note of this parameter.
 */
export function isDefault(param: DrumParameter, midiNote: number) {
    const d = DEFAULT_DATA[midiNote];
    return DRUM_PARAMETERS.every((p) => param[p] === d[p]);
}

/**
 * Checks if this user Drum Set Parameter is the default.
 * @param param the param to check.
 * @param midiNote the MIDI note of this parameter.
 */
export function isUserDefault(param: UserDrumSetParameter, midiNote: number) {
    const d = DEFAULT_USER_DATA[midiNote];
    return (
        isDefault(param, midiNote) &&
        param.sourceNoteNumber === midiNote &&
        param.sourceDrumSet === d.sourceDrumSet &&
        param.program === d.program
    );
}

/**
 * Copies the user drum data into a specified drum parameter instance.
 * @param source the user drum parameter instance to copy from.
 * @param dest the user drum parameter instance to copy into.
 */
export function copyIntoUser(
    source: UserDrumSetParameter,
    dest: UserDrumSetParameter
) {
    copyInto(source, dest);
    dest.sourceDrumSet = source.sourceDrumSet;
    dest.sourceNoteNumber = source.sourceNoteNumber;
    dest.program = source.program;
}
