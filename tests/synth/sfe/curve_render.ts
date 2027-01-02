// Plays the same modulators with SF2 linear curves and with custom curves
import {
    CustomCurve,
    GeneratorTypes,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource,
    SpessaSynthProcessor
} from "../../../src";
import {
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";

const CC = 16;

// Same output as the SF2 linear curve for every raw value in the positive direction
const identity = new CustomCurve([
    { x: 0, y: 0 },
    { x: 16_384, y: 16_384 }
]);
// A curve with many points, to exercise the segment search off the 7-bit grid
export const WIGGLY_CURVE = new CustomCurve(
    Array.from({ length: 64 }, (_, i) => ({
        x: Math.round((i / 63) * 16_383),
        y: Math.round(8192 + Math.sin(i / 4) * 8000)
    }))
);

export type CurveMode = "sf2" | "custom" | "wiggly";

function bankFor(mode: CurveMode) {
    const curve =
        mode === "sf2"
            ? ModulatorCurveTypes.linear
            : mode === "custom"
              ? identity
              : WIGGLY_CURVE;
    return makeBank(sineSample(), {}, (zone) => {
        zone.addModulators(
            // CC to tuning and to cutoff, both on the 7-bit grid
            [
                new Modulator(
                    new ModulatorSource(CC, curve, true, true),
                    new ModulatorSource(),
                    GeneratorTypes.fineTune,
                    50
                ),
                new Modulator(
                    new ModulatorSource(CC, curve, true, false),
                    new ModulatorSource(),
                    GeneratorTypes.initialFilterFc,
                    -2400
                ),
                // Pitch wheel (14-bit, mostly off the grid) to tuning and to volume
                new Modulator(
                    new ModulatorSource(
                        ModulatorControllerSources.pitchWheel,
                        curve,
                        false,
                        true
                    ),
                    new ModulatorSource(),
                    GeneratorTypes.fineTune,
                    30
                ),
                new Modulator(
                    new ModulatorSource(
                        ModulatorControllerSources.pitchWheel,
                        curve,
                        false,
                        false
                    ),
                    new ModulatorSource(),
                    GeneratorTypes.initialAttenuation,
                    100
                )
            ]
        );
    });
}

/**
 * Plays 32 voices while the pitch wheel (14-bit) and a CC (7-bit) change every quantum.
 * @returns The left channel and how many milliseconds it took.
 */
export async function renderCurve(mode: CurveMode, seconds: number) {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(bankFor(mode), "main");
    await synth.ready;
    const count = seconds * SAMPLE_RATE;
    const left = new Float32Array(count);
    const right = new Float32Array(count);
    for (let k = 0; k < 32; k++) synth.noteOn(0, 40 + k, 100);
    // Deterministic, so every mode gets the same events
    let seed = 1;
    const start = performance.now();
    for (let i = 0; i < count; i += QUANTUM) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        synth.pitchWheel(0, seed % 16_384);
        synth.controllerChange(0, CC, (seed >> 14) % 128);
        synth.process(left, right, i, Math.min(QUANTUM, count - i));
    }
    return { time: performance.now() - start, left };
}
