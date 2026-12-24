// Measures what custom curves cost, compared with the SF2 curves that come from a table.
// It needs no file, but times are different on every computer, so there is nothing to check
import {
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../../src";
import {
    type CurveMode,
    renderCurve,
    WIGGLY_CURVE
} from "../../synth/sfe/curve_render";

const PASSES = 5;
const SECONDS = 20;

const times: Record<CurveMode, number[]> = { sf2: [], custom: [], wiggly: [] };
for (let pass = 0; pass < PASSES; pass++) {
    // Alternate the order so warm-up does not favor one mode
    const order: CurveMode[] =
        pass % 2 === 0
            ? ["sf2", "custom", "wiggly"]
            : ["wiggly", "custom", "sf2"];
    for (const mode of order) {
        const { time } = await renderCurve(mode, SECONDS);
        times[mode].push(time);
    }
}

const median = (mode: CurveMode) => {
    const sorted = [...times[mode]];
    sorted.sort((a, b) => a - b);
    return sorted[Math.floor(PASSES / 2)];
};
console.info(`32 voices, ${SECONDS} s, median of ${PASSES}:`);
for (const mode of ["sf2", "custom", "wiggly"] as const) {
    const percent = (median(mode) / median("sf2")) * 100;
    console.info(
        `  ${mode}: ${median(mode).toFixed(0)} ms (${percent.toFixed(1)} %)`
    );
}

// Raw lookups, without the synthesizer around them.
// One loop per case, a shared callback would turn megamorphic and favor whichever ran first.
const LOOKUPS = 20_000_000;
const sf2Table = new ModulatorSource(
    ModulatorControllerSources.pitchWheel,
    ModulatorCurveTypes.linear,
    false,
    true
).curve.tables[0b10];
const benchmarks: [string, () => number][] = [
    [
        "SF2 table",
        () => {
            let sum = 0;
            for (let i = 0; i < LOOKUPS; i++)
                sum += sf2Table[(i * 7919) & 16_383];
            return sum;
        }
    ],
    [
        "custom, 7-bit grid",
        () => {
            let sum = 0;
            for (let i = 0; i < LOOKUPS; i++)
                sum += WIGGLY_CURVE.getValue((i * 7919) & 16_256, true, false);
            return sum;
        }
    ],
    [
        "custom, 14-bit",
        () => {
            let sum = 0;
            for (let i = 0; i < LOOKUPS; i++)
                sum += WIGGLY_CURVE.getValue((i * 7919) & 16_383, true, false);
            return sum;
        }
    ]
];
console.info(`Raw lookups, ${LOOKUPS}:`);
for (const [name, run] of benchmarks) {
    const start = performance.now();
    const sum = run();
    const ns = ((performance.now() - start) * 1e6) / LOOKUPS;
    console.info(
        `  ${name}: ${ns.toFixed(2)} ns per lookup (sum ${sum.toFixed(0)})`
    );
}
