import type { XGVariationBlock } from "../interface/xg_variation_block";
import type { XGVariationBlockSnapshot } from "../../../../../midi/parameters/xg_effects";
import { DefaultXGSystemEffect } from "./system_effect";

/**
 * The default implementation for {@link XGVariationBlock}.
 *
 * The default type is DELAY L,C,R in the insertion connection.
 * Unknown types use the type with LSB 0, or THRU if that is missing too.
 *
 * @group Synthesizer.XG Effects
 * @sealed
 */
export class DefaultXGVariation
    extends DefaultXGSystemEffect
    implements XGVariationBlock
{
    public sendToReverb = 0;

    public sendToChorus = 0;

    private insertion = true;

    private part = 127;

    /**
     * Constructs a new default XG variation processor.
     * @param sampleRate The sample rate, in Hertz.
     * @param maxBufferSize The maximum buffer size the synthesizer can render at once.
     * Processing more samples than this is not supported and produces undefined output.
     */
    public constructor(sampleRate: number, maxBufferSize: number) {
        super("variation", 0x05_00, 0x40_00, sampleRate, maxBufferSize);
    }

    public get insertionMode() {
        return this.insertion;
    }

    public set insertionMode(insertion) {
        if (insertion !== this.insertion) this.clear();
        this.insertion = insertion;
    }

    public get partNumber() {
        return this.part;
    }

    public set partNumber(part) {
        // The block stands still without a part, so its old echo would play on with the next one
        // The system connection does not use the part
        if (part !== this.part && this.insertion) this.clear();
        this.part = part;
    }

    /**
     * Resets this block to default values, including the processor type.
     */
    public reset() {
        super.reset();
        this.insertionMode = true;
        this.partNumber = 127;
        this.sendToReverb = 0;
        this.sendToChorus = 0;
    }

    public process(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        outputLeft: Float32Array,
        outputRight: Float32Array,
        chorusLeft: Float32Array,
        chorusRight: Float32Array,
        reverbLeft: Float32Array,
        reverbRight: Float32Array,
        startIndex: number,
        sampleCount: number
    ) {
        this.run(inputLeft, inputRight, sampleCount, false);
        this.mixSystemEffect(outputLeft, outputRight, startIndex, sampleCount);

        this.sendToBlock(
            chorusLeft,
            chorusRight,
            this.sendToChorus,
            sampleCount
        );
        this.sendToBlock(
            reverbLeft,
            reverbRight,
            this.sendToReverb,
            sampleCount
        );
    }

    public processInsertion(
        inputLeft: Float32Array,
        inputRight: Float32Array,
        sampleCount: number
    ) {
        // In insertion mode, the effect output replaces the part's signal (no sends)
        // See MU128 manual page 154
        this.insert(inputLeft, inputRight, sampleCount);
    }

    /**
     * Gets a snapshot of this XG effect block.
     */
    public getSnapshot() {
        return {
            ...super.getSnapshot(),
            insertionMode: this.insertionMode,
            partNumber: this.partNumber,
            sendToReverb: this.sendToReverb,
            sendToChorus: this.sendToChorus
        };
    }

    /**
     * Restores this XG effect block from a snapshot.
     * @param snapshot The snapshot to restore.
     */
    public applySnapshot(snapshot: XGVariationBlockSnapshot) {
        super.applySnapshot(snapshot);
        this.insertionMode = snapshot.insertionMode;
        this.partNumber = snapshot.partNumber;
        this.sendToReverb = snapshot.sendToReverb;
        this.sendToChorus = snapshot.sendToChorus;
    }
}
