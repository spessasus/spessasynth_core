/**
 * Modulator_curve.ts
 * the modulator source curves. The built-in curves precompute their output for every source value, polarity and direction,
 * so the synthesizer only reads a table when computing a modulator. Custom curves are evaluated from their points.
 */
import { type ModulatorCurveType, ModulatorCurveTypes } from "../enums";

/**
 * A modulator source curve: how the source's minimum value approaches its maximum value.
 * The four SF2 curves are built in, {@link CustomCurve} is a curve stored in an SFe bank.
 *
 * @group Sound Banks.Modulators
 */
export abstract class ModulatorCurve {
    /**
     * The curve type, as written in the source enum.
     */
    public readonly type: ModulatorCurveType;

    /**
     * The precomputed output of a built-in curve, one table per transform (0bRPD: resolution, polarity, direction),
     * indexed by the 7-bit or 14-bit source value. The entry after the highest value is for No Controller.
     * Custom curves have no tables.
     * @internal
     */
    public readonly tables = new Array<Float32Array>();

    protected constructor(type: ModulatorCurveType) {
        this.type = type;
    }

    /**
     * Gets the curve for a curve type. Built-in curves are shared.
     * A custom curve or an unknown type gives a curve that outputs 0 until a real curve is assigned.
     * @param type the curve type
     * @internal
     */
    public static fromType(type: ModulatorCurveType): ModulatorCurve {
        const builtIn = BUILT_IN_CURVES[type];
        if (builtIn) return builtIn;
        let unresolved = UNRESOLVED_CURVES.get(type);
        if (!unresolved) {
            unresolved = new UnresolvedCurve(type);
            UNRESOLVED_CURVES.set(type, unresolved);
        }
        return unresolved;
    }

    /**
     * Checks if two curves give the same output.
     * @param other The curve to compare against.
     */
    public isIdentical(other: ModulatorCurve) {
        // A custom curve is only identical to a custom curve with the same points, never to an unresolved one
        return (
            other === this ||
            (other.type === this.type &&
                this.type !== ModulatorCurveTypes.custom)
        );
    }

    public toString() {
        return (
            Object.keys(ModulatorCurveTypes).find(
                (k) =>
                    ModulatorCurveTypes[
                        k as keyof typeof ModulatorCurveTypes
                    ] === this.type
            ) ?? this.type.toString()
        );
    }
}

// The SF2 curve, for a position from 0 to 1.
// The equation is taken from FluidSynth as it's the standard for soundFonts
// More precisely, the gen_conv.c file
const concave = (position: number) =>
    Math.min(1, (5 / 12) * Math.log10(1 / (1 - position)));

/**
 * One of the four SF2 curve types (SFe 4.0, section 7.2).
 */
class BuiltInCurve extends ModulatorCurve {
    public constructor(type: ModulatorCurveType) {
        super(type);
        // 7-bit and 14-bit
        for (const range of [128, 16_384])
            for (const isBipolar of [false, true])
                for (const isNegative of [false, true]) {
                    const table = new Float32Array(range + 1);
                    for (let value = 0; value < range; value++)
                        table[value] = this.evaluate(
                            value,
                            range,
                            isBipolar,
                            isNegative
                        );
                    // No Controller is always 1. "It should not be a means to turn off a modulator" (SF2 section 8.2.1)
                    table[range] = 1;
                    this.tables.push(table);
                }
    }

    private evaluate(
        value: number,
        range: number,
        isBipolar: boolean,
        isNegative: boolean
    ) {
        const center = range / 2;
        if (this.type === ModulatorCurveTypes.switch) {
            // The center (64) is already on. The negative direction is the exact opposite, off from the center up
            const on = value >= center !== isNegative;
            return on ? 1 : isBipolar ? -1 : 0;
        }
        // The other types never reach 1, SF2 maps 127 to 127/128 (section 9.5.3)
        const max = range - 1;
        const highest = max / range;
        if (isBipolar) {
            // 0 at the center in both directions
            const position =
                (isNegative ? center - value : value - center) / center;
            return Math.min(
                highest,
                Math.sign(position) * this.shape(Math.abs(position))
            );
        }
        const position = isNegative ? max - value : value;
        return this.type === ModulatorCurveTypes.linear
            ? position / range
            : Math.min(highest, this.shape(position / max));
    }

    // From 0 to 1
    private shape(position: number) {
        switch (this.type) {
            case ModulatorCurveTypes.concave: {
                return concave(position);
            }

            case ModulatorCurveTypes.convex: {
                return 1 - concave(1 - position);
            }

            default: {
                return position;
            }
        }
    }
}

// A custom curve that was never assigned, or a curve type this version does not know
class UnresolvedCurve extends ModulatorCurve {
    public constructor(type: ModulatorCurveType) {
        super(type);
        const zeros = new Float32Array(16_385);
        for (let i = 0; i < 8; i++) this.tables.push(zeros);
    }
}

// Indexed by the curve type
const BUILT_IN_CURVES: (ModulatorCurve | undefined)[] = [
    new BuiltInCurve(ModulatorCurveTypes.linear),
    new BuiltInCurve(ModulatorCurveTypes.concave),
    new BuiltInCurve(ModulatorCurveTypes.convex),
    new BuiltInCurve(ModulatorCurveTypes.switch)
];
const UNRESOLVED_CURVES = new Map<ModulatorCurveType, ModulatorCurve>();
