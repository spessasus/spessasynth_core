import type { SpessaSynthProcessor } from "../../../processor";
import type { EffectChangeEvent } from "../../../events";
import type {
    GSChorusParameter,
    GSDelayParameter,
    GSReverbParameter
} from "../../../../midi/parameters/gs_effects";
import { SpessaLog } from "../../../../utils/loggin";

/**
 * The macros of an effect. Each one is a list of values for the parameters, in the same order.
 */
interface GSMacroTable<P> {
    parameters: readonly P[];
    macros: readonly (readonly number[])[];
}

/**
 * REVERB MACRO is a macro parameter that allows global setting of reverb parameters.
 * When you select the reverb type with REVERB MACRO, each reverb parameter will be set to their most
 * suitable value (SC-8850 manual page 81).
 *
 * Room1, Room2, Room3
 * These reverbs simulate the reverberation of a room. They provide a well-defined
 * spacious reverberation.
 *
 * Hall1, Hall2
 * These reverbs simulate the reverberation of a concert hall. They provide a deeper
 * reverberation than the Room reverbs.
 *
 * Plate
 * This simulates a plate reverb (a studio device using a metal plate).
 *
 * Delay
 * This is a conventional delay that produces echo effects.
 *
 * Panning Delay
 * This is a special delay in which the delayed sounds move left and right.
 * It is effective when you are listening in stereo.
 *
 * Spessa 1
 * Not a Roland macro. Hall2 with the pre v4.4.11 GS Reverb (dattorro).
 */
const REVERB: GSMacroTable<keyof GSReverbParameter> = {
    parameters: [
        "character",
        "preLowpass",
        "level",
        "time",
        "delayFeedback",
        "preDelayTime"
    ],
    macros: [
        [0, 3, 64, 80, 0, 0], // Room1
        [1, 4, 64, 56, 0, 0], // Room2
        [2, 0, 64, 72, 0, 0], // Room3
        [3, 4, 64, 72, 0, 0], // Hall1
        [4, 0, 64, 64, 0, 0], // Hall2
        [5, 0, 64, 88, 0, 0], // Plate
        [6, 0, 64, 32, 40, 0], // Delay
        [7, 0, 64, 64, 32, 0], // Panning Delay
        [8, 0, 64, 64, 0, 0] // Spessa 1
    ]
};

/**
 * CHORUS MACRO is a macro parameter that allows global setting of chorus parameters.
 * When you select the chorus type with CHORUS MACRO, each chorus parameter will be set to their
 * most suitable value (SC-8850 manual page 83).
 *
 * Chorus1, Chorus2, Chorus3, Chorus4
 * These are conventional chorus effects that add spaciousness and depth to the
 * sound.
 * Feedback Chorus
 * This is a chorus with a flanger-like effect and a soft sound.
 * Flanger
 * This is an effect sounding somewhat like a jet airplane taking off and landing.
 * Short Delay
 * This is a delay with a short delay time.
 * Short Delay (FB)
 * This is a short delay with many repeats.
 */
const CHORUS: GSMacroTable<keyof GSChorusParameter> = {
    parameters: [
        "preLowpass",
        "level",
        "feedback",
        "delay",
        "rate",
        "depth",
        "sendLevelToReverb",
        "sendLevelToDelay"
    ],
    macros: [
        [0, 64, 0, 112, 3, 5, 0, 0], // Chorus1
        [0, 64, 5, 80, 9, 19, 0, 0], // Chorus2
        [0, 64, 8, 80, 3, 19, 0, 0], // Chorus3
        [0, 64, 16, 64, 9, 16, 0, 0], // Chorus4
        [0, 64, 64, 127, 2, 24, 0, 0], // Feedback Chorus
        [0, 64, 112, 127, 1, 5, 0, 0], // Flanger
        [0, 64, 0, 127, 0, 127, 0, 0], // Short Delay
        [0, 64, 80, 127, 0, 127, 0, 0] // Short Delay (FB)
    ]
};

/**
 * DELAY MACRO is a macro parameter that allows global setting of delay parameters.
 * When you select the delay type with DELAY MACRO, each delay parameter will be set to their most
 * suitable value (SC-8850 manual page 85).
 *
 * Delay1, Delay2, Delay3
 * These are conventional delays. 1, 2 and 3 have progressively longer delay times.
 * Delay4
 * This is a delay with a rather short delay time.
 * Pan Delay1. Pan Delay2. Pan Delay3
 * The delay sound moves between left and right. This is effective when listening in
 * stereo. 1, 2 and 3 have progressively longer delay times.
 * Pan Delay4
 * This is a rather short delay with the delayed sound moving between left and
 * right.
 * It is effective when listening in stereo.
 * Dly To Rev
 * Reverb is added to the delay sound, which moves between left and right.
 * It is effective when listening in stereo.
 * PanRepeat
 * The delay sound moves between left and right,
 * but the pan positioning is different from the effects listed above.
 * It is effective when listening in stereo.
 */
const DELAY: GSMacroTable<keyof GSDelayParameter> = {
    parameters: [
        "preLowpass",
        "timeCenter",
        "timeRatioLeft",
        "timeRatioRight",
        "levelCenter",
        "levelLeft",
        "levelRight",
        "level",
        "feedback",
        "sendLevelToReverb"
    ],
    macros: [
        [0, 97, 1, 1, 127, 0, 0, 64, 80, 0], // Delay1
        [0, 106, 1, 1, 127, 0, 0, 64, 80, 0], // Delay2
        [0, 115, 1, 1, 127, 0, 0, 64, 72, 0], // Delay3
        [0, 83, 1, 1, 127, 0, 0, 64, 72, 0], // Delay4
        [0, 105, 12, 24, 0, 125, 60, 64, 74, 0], // Pan Delay1
        [0, 109, 12, 24, 0, 125, 60, 64, 71, 0], // Pan Delay2
        [0, 115, 12, 24, 0, 120, 64, 64, 73, 0], // Pan Delay3
        [0, 93, 12, 24, 0, 120, 64, 64, 72, 0], // Pan Delay4
        [0, 109, 12, 24, 0, 114, 60, 64, 61, 36], // Dly To Rev
        [0, 110, 21, 32, 97, 127, 67, 64, 40, 0] // PanRepeat
    ]
};

const GS_MACROS = { gsReverb: REVERB, gsChorus: CHORUS, gsDelay: DELAY };

/**
 * Applies a macro of a GS system effect, unless the effect is locked.
 * @param effect The effect.
 * @param macro The macro number.
 */
export function setGSMacroInternal(
    this: SpessaSynthProcessor,
    effect: keyof typeof GS_MACROS,
    macro: number
) {
    if (this.systemParameters[`${effect}Lock`]) return;
    const { parameters, macros } = GS_MACROS[effect];
    if (macro >= macros.length) {
        // Invalid macros are ignored
        // Testcase: 18 - Dichromatic Lotus Butterfly ~ Ancients (ZUN).mid
        SpessaLog.warn(`Invalid ${effect} macro: ${macro}`);
        return;
    }
    const processor = this[`${effect}Processor`] as unknown as Record<
        string,
        number
    >;
    for (const [i, parameter] of parameters.entries())
        processor[parameter] = macros[macro][i];
    if (effect === "gsChorus") this.updateActiveGSEffects();
    const report = (parameter: string, value: number) => {
        this.callEvent("effectChange", {
            effect,
            parameter,
            value
        } as EffectChangeEvent);
    };
    for (const parameter of parameters) report(parameter, processor[parameter]);
    // The macro is reported last, after its parameters
    report("macro", macro);
}
