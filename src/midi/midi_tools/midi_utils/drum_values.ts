import type { UserDrumSetParameter } from "../../types";

/**
 * Reads the value of a drum parameter from its data byte, {@link writeDrumValue} is the opposite.
 * @param parameter The drum parameter.
 * @param byte The data byte.
 * @param pitchCenter The byte for a coarse pitch of 0: the PLAY NOTE of GS counts from 60, XG and the NRPNs from 64.
 * @param pitchStep How many semitones a step of the coarse pitch counts as.
 * @internal
 */
export function readDrumValue(
    parameter: keyof UserDrumSetParameter,
    byte: number,
    pitchCenter: number,
    pitchStep = 1
) {
    switch (parameter) {
        default: {
            return byte;
        }

        case "pitchCoarse": {
            return (byte - pitchCenter) * pitchStep;
        }

        case "pitchFine": {
            return byte - 64;
        }

        case "rxNoteOff":
        case "rxNoteOn": {
            return byte === 1;
        }
    }
}

/**
 * Turns the value of a drum parameter into its data byte, {@link readDrumValue} is the opposite.
 * The result can be out of range, the caller checks it.
 * @param parameter The drum parameter.
 * @param value The value.
 * @param pitchCenter The byte for a coarse pitch of 0.
 * @param pitchStep How many semitones a step of the coarse pitch counts as.
 * @internal
 */
export function writeDrumValue(
    parameter: keyof UserDrumSetParameter,
    value: number | boolean,
    pitchCenter: number,
    pitchStep = 1
) {
    const number = Number(value);
    switch (parameter) {
        default: {
            return number;
        }

        case "pitchCoarse": {
            return Math.round(number / pitchStep) + pitchCenter;
        }

        case "pitchFine": {
            return Math.round(number) + 64;
        }
    }
}
