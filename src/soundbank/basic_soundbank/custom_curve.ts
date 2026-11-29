import { ModulatorCurve } from "./modulator_curve";
import { ModulatorCurveTypes } from "../enums";
import type { BasicInstrument } from "./basic_instrument";
import type { BasicPreset } from "./basic_preset";
import type { BasicSoundBank } from "./basic_soundbank";
import { SpessaLog } from "../../utils/loggin";
import type { IndexedByteArray } from "../../utils/indexed_array";
import { writeBinaryStringIndexed } from "../../utils/byte_functions/string";
import {
    readLittleEndianIndexed,
    writeWord
} from "../../utils/byte_functions/little_endian";

// Optimization for large (100k+) curve counts.
// Testcase: scva2sfe
// A curve keeps its points in one Uint16Array.
// The start table first, then every x, then every y.
// Entry c of the start table is one more than the last point with x <= c * 512, 0 if there is none,
// So getY only searches the points of one bucket. No output tables are kept, they cost more memory
// And load time than the search they save
const START_SIZE = 33;

// The packed points of a curve that read or copyFrom is making. The constructor takes them over,
// So it never treats a caller's argument as packed data
const PACKED_FOR_CONSTRUCTOR: { data?: Uint16Array } = {};

// The frozen points, made only when asked for. A WeakMap keeps working when a curve is frozen
const POINTS_CACHE = new WeakMap<
    CustomCurve,
    readonly Readonly<CustomCurvePoint>[]
>();

/**
 * An element whose modulators can use a {@link CustomCurve}: an instrument, a preset,
 * or a sound bank (its default modulators).
 *
 * @group Sound Banks.Modulators
 */
export type CustomCurveUser = BasicInstrument | BasicPreset | BasicSoundBank;

/**
 * A single point of a {@link CustomCurve}.
 *
 * @group Sound Banks.Modulators
 */
export interface CustomCurvePoint {
    /**
     * The source value, 0 to 16,384, after the center-max mapping of SFe 4.0, section 7.2.
     * A 7-bit value `v` up to 64 is at `v * 128`, above it at `round(8192 + 8192 * (v - 64) / 63)`, so 127 is 16,384.
     * A 14-bit value `w` up to 8192 is at `w`, above it at `round(8192 + 8192 * (w - 8192) / 8191)`.
     */
    x: number;
    /**
     * The output, 0 to 16,384. A unipolar source outputs `y / 16384`, a bipolar source `(y - 8192) / 8192`.
     */
    y: number;
}

/**
 * A modulator source curve stored in an SFe bank (curve type 4).
 * The value between two points is linearly interpolated.
 *
 * The first point should be at `x = 0` and the last at `x = 16384`. `x` never decreases, and two points at the same `x`
 * make a vertical step.
 *
 * > **Tip**
 * >
 * > Consider reading about [the SFe format.](../../../docs/extra/sfe-format.md)
 *
 * @group Sound Banks.Modulators
 */
export class CustomCurve extends ModulatorCurve {
    /**
     * The name of the curve, up to 40 characters are written.
     */
    public name: string;

    /**
     * The elements that use this curve, one entry for each modulator source using it.
     * The default modulators of a sound bank are listed as the bank.
     *
     * > **Note**
     * >
     * > Duplicate entries are allowed since one element can use the same curve multiple times.
     */
    public readonly linkedTo = new Array<CustomCurveUser>();

    // The start table and the points (see START_SIZE). It is replaced, never changed,
    // So copies can share it
    private data: Uint16Array;

    /**
     * Creates a new custom curve.
     * @param points The points, ordered by `x`. At least two and at most 65,535 are needed.
     * @param name The name of the curve.
     */
    public constructor(points: readonly CustomCurvePoint[], name = "") {
        super(ModulatorCurveTypes.custom);
        this.name = name;
        if (PACKED_FOR_CONSTRUCTOR.data) {
            this.data = PACKED_FOR_CONSTRUCTOR.data;
            PACKED_FOR_CONSTRUCTOR.data = undefined;
        } else {
            this.data = CustomCurve.pack(points);
        }
    }

    /**
     * The number of modulator sources using this curve.
     */
    public get useCount() {
        return this.linkedTo.length;
    }

    /**
     * The curve points, ordered by `x`. They are frozen, use {@link setPoints} to change them.
     */
    public get points() {
        let points = POINTS_CACHE.get(this);
        if (!points) {
            const count = this.pointCount;
            const list = new Array<Readonly<CustomCurvePoint>>(count);
            for (let i = 0; i < count; i++) {
                list[i] = Object.freeze({
                    x: this.data[START_SIZE + i],
                    y: this.data[START_SIZE + count + i]
                });
            }
            points = Object.freeze(list);
            POINTS_CACHE.set(this, points);
        }
        return points;
    }

    /**
     * The number of points in the curve.
     * @privateRemarks
     * Unlike `points.length`, it does not build the points list.
     */
    public get pointCount() {
        return (this.data.length - START_SIZE) >> 1;
    }

    /**
     * Reads a curve's points from its record in the CURV chunk, without making point objects.
     * @param data The chunk data, at the first point.
     * @param pointCount The number of points in the record.
     * @param name The name of the curve.
     * @returns The curve.
     * @throws Error if the points are invalid. The data's index is then left inside the record.
     * @internal
     */
    public static read(
        data: IndexedByteArray,
        pointCount: number,
        name: string
    ) {
        const packed = new Uint16Array(START_SIZE + 2 * pointCount);
        for (let i = 0; i < pointCount; i++) {
            const x = readLittleEndianIndexed(data, 2);
            const y = readLittleEndianIndexed(data, 2);
            if (x > 16_384 || y > 16_384) {
                throw new Error(
                    `Custom curve point ${i} (${x}, ${y}) is out of range!`
                );
            }
            packed[START_SIZE + i] = x;
            packed[START_SIZE + pointCount + i] = y;
        }
        CustomCurve.finishPacked(packed);
        return CustomCurve.fromPacked(packed, name);
    }

    /**
     * Copies a curve. The copy shares the packed points, since they are never changed in place.
     * @param curve The curve to copy.
     * @returns The copy, with the same name and points and no users.
     * @internal
     */
    public static copyFrom(curve: CustomCurve) {
        return CustomCurve.fromPacked(curve.data, curve.name);
    }

    // Makes a curve from packed points that are already checked
    private static fromPacked(data: Uint16Array, name: string) {
        PACKED_FOR_CONSTRUCTOR.data = data;
        return new CustomCurve([], name);
    }

    // Validates the points and packs them, so they can't change without rebuilding the start table
    private static pack(points: readonly CustomCurvePoint[]) {
        if (points.length > 0xff_ff) {
            throw new Error(
                `A custom curve can have at most 65535 points, got ${points.length}.`
            );
        }
        const count = points.length;
        const data = new Uint16Array(START_SIZE + 2 * count);
        for (let i = 0; i < count; i++) {
            const { x, y } = points[i];
            // Checked before storing, as the array would wrap or truncate the value
            if (
                !Number.isSafeInteger(x) ||
                !Number.isSafeInteger(y) ||
                x < 0 ||
                x > 16_384 ||
                y < 0 ||
                y > 16_384
            ) {
                throw new Error(
                    `Custom curve point ${i} (${x}, ${y}) is out of range.`
                );
            }
            data[START_SIZE + i] = x;
            data[START_SIZE + count + i] = y;
        }
        CustomCurve.finishPacked(data);
        return data;
    }

    // Checks the count and the order of the packed points and fills the start table.
    // The range is checked by pack and read, as they store the points
    private static finishPacked(data: Uint16Array) {
        const count = (data.length - START_SIZE) >> 1;
        if (count < 2) {
            throw new Error(
                `A custom curve needs at least 2 points, got ${count}.`
            );
        }
        for (let i = 1; i < count; i++) {
            const x = data[START_SIZE + i];
            if (x < data[START_SIZE + i - 1]) {
                throw new Error(
                    `Custom curve point ${i} goes back in x (${data[START_SIZE + i - 1]} to ${x}).`
                );
            }
        }
        let i = -1;
        for (let c = 0; c < START_SIZE; c++) {
            const x = c * 512;
            while (i < count - 1 && data[START_SIZE + i + 1] <= x) i++;
            data[c] = i + 1;
        }
    }

    /**
     * Links the curve to an element that uses it.
     * @param user The element.
     * @internal
     */
    public linkTo(user: CustomCurveUser) {
        this.linkedTo.push(user);
    }

    /**
     * Unlinks the curve from an element.
     * @param user The element that no longer uses it.
     * @internal
     */
    public unlinkFrom(user: CustomCurveUser) {
        const index = this.linkedTo.indexOf(user);
        if (index === -1) {
            SpessaLog.warn(
                `Cannot unlink ${"soundBankInfo" in user ? "the default modulators" : user.name} from curve ${this.toString()}: not linked.`
            );
            return;
        }
        this.linkedTo.splice(index, 1);
    }

    /**
     * Replaces the points of the curve. Every modulator using this curve follows the change.
     * @param points The new points, ordered by `x`. At least two and at most 65,535 are needed.
     * @throws Error if the points are invalid. The curve is left unchanged then.
     */
    public setPoints(points: readonly CustomCurvePoint[]) {
        this.data = CustomCurve.pack(points);
        POINTS_CACHE.delete(this);
    }

    /**
     * Checks if two curves have the same points.
     * @param other The curve to compare against.
     */
    public isIdentical(other: ModulatorCurve) {
        if (other === this) return true;
        if (!(other instanceof CustomCurve)) return false;
        const a = this.data;
        const b = other.data;
        if (a === b) return true;
        if (a.length !== b.length) return false;
        // The start tables are made from the points, so they match when the points do
        for (let i = START_SIZE; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    /**
     * Gets the curve's `y` for a source value.
     * At a vertical step, the last point with that `x` wins.
     * @param x The source value, 0 to 16,384.
     * @returns The interpolated `y`, 0 to 16,384.
     * @internal
     */
    public getY(x: number) {
        const data = this.data;
        const count = (data.length - START_SIZE) >> 1;
        const last = count - 1;
        const ys = START_SIZE + count;
        // The last point with px <= x is between the start entries of this bucket and the next.
        // Binary search
        const bucket = x >> 9;
        let i = data[bucket] - 1;
        let high = bucket < START_SIZE - 1 ? data[bucket + 1] - 1 : last;
        while (i < high) {
            const middle = (i + high + 1) >> 1;
            if (data[START_SIZE + middle] <= x) i = middle;
            else high = middle - 1;
        }
        if (i < 0) return data[ys];
        if (i === last) return data[ys + last];
        const ax = data[START_SIZE + i];
        const ay = data[ys + i];
        return (
            ay +
            ((data[ys + i + 1] - ay) * (x - ax)) /
                (data[START_SIZE + i + 1] - ax)
        );
    }

    /**
     * Gets the output of a source using this curve.
     * @param raw The source value, 0 to 16,384.
     * @param isBipolar If the source is bipolar.
     * @param isNegative If the source direction is negative.
     * @returns The output, 0 to 1, or -1 to 1 when bipolar.
     * @internal
     */
    public getValue(raw: number, isBipolar: boolean, isNegative: boolean) {
        // The reversed value is 16384 - x like the SF2 curves, so 64 stays the center
        const x = isNegative ? 16_384 - raw : raw;
        const y = this.getY(x);
        // Rounded to a float like the built-in curve tables
        return Math.fround(isBipolar ? (y - 8192) / 8192 : y / 16_384);
    }

    public toString() {
        return this.name || `Custom curve (${this.pointCount} points)`;
    }

    /**
     * Writes the curve's record of the CURV chunk: the name, the point count and the points.
     * @param data The array to write to.
     * @internal
     */
    public write(data: IndexedByteArray) {
        const count = this.pointCount;
        writeBinaryStringIndexed(data, this.name, 40);
        writeWord(data, count);
        for (let i = 0; i < count; i++) {
            writeWord(data, this.data[START_SIZE + i]);
            writeWord(data, this.data[START_SIZE + count + i]);
        }
    }

    protected evaluate(value: number, isBipolar: boolean) {
        return this.getValue(Math.round(value * 16_384), isBipolar, false);
    }
}
