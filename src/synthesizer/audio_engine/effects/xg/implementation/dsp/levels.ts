/**
 * The level conventions of the XG types: the input level and the Dry/Wet laws. The gains of one type (a tap against
 * its line, a measured wet/THRU ratio) stay with the type.
 */
import { type XGMixLaw, XGMixLaws } from "./enums";

/**
 * How loud the MU2000 feeds a part into an effect, against the part's dry signal (+6 dB). The output comes back down by
 * as much, so only a type that clips needs it. A full send in the system connection drives it as hard (within 0.6 dB).
 * @internal
 */
export const INPUT_LEVEL = 2;

/**
 * The balance law of a Dry/Wet parameter (the reverbs, delays, early reflections and karaoke, and the reverbs' Er/Rev
 * balance): both sides are at full level at 64 (D=W), the other side falls off with the square of the distance.
 * @param value The Dry/Wet parameter (1-127, 0 acts as 1).
 * @returns The dry gain.
 * @internal
 */
export function balanceDry(value: number) {
    return value > 64 ? ((127 - value) / 63) ** 2 : 1;
}

/**
 * @param value The Dry/Wet parameter (1-127, 0 acts as 1).
 * @returns The wet gain of the balance law (see `balanceDry`).
 * @internal
 */
export function balanceWet(value: number) {
    return value < 64 ? ((Math.max(1, value) - 1) / 63) ** 2 : 1;
}

/**
 * The dry gain of a Dry/Wet law. The equal power law (the choruses, celestes, flangers, symphonic, rotary speaker,
 * phasers, auto wah and drives) is a quarter sine crossfade, both sides at -3 dB at 64.
 * @param law The type's Dry/Wet law.
 * @param value The Dry/Wet parameter (1-127, 0 acts as 1).
 * @returns The dry gain in the insertion connection (0 without Dry/Wet, the effect alone).
 * @internal
 */
export function dryGain(law: XGMixLaw, value: number) {
    switch (law) {
        case XGMixLaws.balance: {
            return balanceDry(value);
        }
        case XGMixLaws.equalPower: {
            return Math.cos((Math.PI / 2) * ((Math.max(1, value) - 1) / 126));
        }
        case XGMixLaws.none: {
            return 0;
        }
    }
}

/**
 * The wet gain of a Dry/Wet law (see `dryGain`).
 * @param law The type's Dry/Wet law.
 * @param value The Dry/Wet parameter (1-127, 0 acts as 1).
 * @returns The wet gain in the insertion connection (1 without Dry/Wet).
 * @internal
 */
export function wetGain(law: XGMixLaw, value: number) {
    switch (law) {
        case XGMixLaws.balance: {
            return balanceWet(value);
        }
        case XGMixLaws.equalPower: {
            return Math.sin((Math.PI / 2) * ((Math.max(1, value) - 1) / 126));
        }
        case XGMixLaws.none: {
            return 1;
        }
    }
}
