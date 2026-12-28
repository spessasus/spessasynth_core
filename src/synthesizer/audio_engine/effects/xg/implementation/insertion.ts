import type { XGInsertionBlock } from "../interface/xg_insertion_block";
import type { XGInsertionBlockSnapshot } from "../../../../../midi/parameters/xg_effects";
import { DefaultXGEffect } from "./effect";

/**
 * The default implementation for {@link XGInsertionBlock}.
 *
 * The default type is DISTORTION. It has the same types as the variation block, except that `00 00` is THRU.
 * Unknown types use the type with LSB 0, or THRU if that is missing too.
 *
 * @group Synthesizer.XG Effects
 * @sealed
 */
export class DefaultXGInsertion
    extends DefaultXGEffect
    implements XGInsertionBlock
{
    private part = 127;

    /**
     * Constructs a new default XG insertion processor.
     * @param sampleRate The sample rate, in Hertz.
     * @param maxBufferSize The maximum buffer size the synthesizer can render at once.
     * Processing more samples than this is not supported and produces undefined output.
     */
    public constructor(sampleRate: number, maxBufferSize: number) {
        super("insertion", 0x49_00, 0x00_00, sampleRate, maxBufferSize);
    }

    public get partNumber() {
        return this.part;
    }

    public set partNumber(part) {
        // The block stands still without a part, so its old echo would play on with the next one
        if (part !== this.part) this.clear();
        this.part = part;
    }

    /**
     * Resets this block to default values, including the processor type.
     */
    public reset() {
        super.reset();
        this.partNumber = 127;
    }

    public processInsertion(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        sampleCount: number
    ) {
        this.insert(inputLeft, inputRight, sampleCount);
    }

    /**
     * Gets a snapshot of this XG effect block.
     */
    public getSnapshot() {
        return {
            ...super.getSnapshot(),
            partNumber: this.partNumber
        };
    }

    /**
     * Restores this XG effect block from a snapshot.
     * @param snapshot The snapshot to restore.
     */
    public applySnapshot(snapshot: XGInsertionBlockSnapshot) {
        super.applySnapshot(snapshot);
        this.partNumber = snapshot.partNumber;
    }
}
