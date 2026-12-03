import { FirstOrderFilter } from "../../../../dsp/first_order_filter";
import { SVFSection } from "../../../../dsp/svf_section";
import { eqFrequency, eqGain, eqQ } from "../conversion";

/**
 * The parameter ranges of an input EQ: the shelves (low frequency 32 Hz-2 kHz, low gain, high frequency 500 Hz-16 kHz,
 * high gain) and the mid band (frequency 100 Hz-10 kHz, gain, width).
 * @param shelves The first shelf parameter (0-based).
 * @param mid The first mid band parameter, if the type has the band.
 * @returns The ranges by parameter.
 * @internal
 */
export function inputEQRanges(shelves: number, mid?: number) {
    const ranges: Record<number, readonly [number, number]> = {
        [shelves]: [4, 40],
        [shelves + 1]: [52, 76],
        [shelves + 2]: [28, 58],
        [shelves + 3]: [52, 76]
    };
    if (mid !== undefined) {
        ranges[mid] = [14, 54];
        ranges[mid + 1] = [52, 76];
        ranges[mid + 2] = [10, 120];
    }
    return ranges;
}

/**
 * The stereo input EQ of the delays, the modulation types, the phasers and the auto wah, and the whole of the 2-band
 * EQ. Per side a first order low shelf then a first order high shelf, each set at the corner on the edge of its band
 * (`setLowShelfPlateau`), from four parameters in a row: low frequency, low gain, high frequency, high gain. The
 * modulation types put the peaking mid band of the 3-band EQ in front, from three more: frequency, gain, width. The
 * types run it on the dry path as well.
 * @internal
 */
export class InputEQ {
    private readonly lowLeft;
    private readonly highLeft;
    private readonly lowRight;
    private readonly highRight;
    private readonly midLeft;
    private readonly midRight;
    /**
     * The first shelf parameter and the first mid band parameter (0-based, -1 without the band).
     */
    private readonly shelves;
    private readonly mid;

    /**
     * @param sampleRate The sample rate.
     * @param shelves The first shelf parameter (0-based).
     * @param mid The first mid band parameter, if the type has the band.
     */
    public constructor(sampleRate: number, shelves: number, mid?: number) {
        this.shelves = shelves;
        this.mid = mid ?? -1;
        this.lowLeft = new FirstOrderFilter(sampleRate);
        this.highLeft = new FirstOrderFilter(sampleRate);
        this.lowRight = new FirstOrderFilter(sampleRate);
        this.highRight = new FirstOrderFilter(sampleRate);
        this.midLeft = mid === undefined ? null : new SVFSection(sampleRate);
        this.midRight = mid === undefined ? null : new SVFSection(sampleRate);
    }

    /**
     * @param parameters The type's raw parameters.
     */
    public set(parameters: Int16Array) {
        const s = this.shelves;
        const lowFrequency = eqFrequency(parameters[s]);
        const lowGain = eqGain(parameters[s + 1]);
        const highFrequency = eqFrequency(parameters[s + 2]);
        const highGain = eqGain(parameters[s + 3]);
        this.lowLeft.setLowShelfPlateau(lowFrequency, lowGain);
        this.lowRight.setLowShelfPlateau(lowFrequency, lowGain);
        this.highLeft.setHighShelfPlateau(highFrequency, highGain);
        this.highRight.setHighShelfPlateau(highFrequency, highGain);
        const { midLeft, midRight, mid } = this;
        if (midLeft === null || midRight === null) return;
        const gain = eqGain(parameters[mid + 1]);
        if (gain === 0) {
            midLeft.setOff();
            midRight.setOff();
            return;
        }
        const frequency = eqFrequency(parameters[mid]);
        const q = eqQ(parameters[mid + 2]);
        midLeft.setPeaking(frequency, q, gain);
        midRight.setPeaking(frequency, q, gain);
    }

    public processLeft(x: number) {
        const mid = this.midLeft;
        const y = mid === null ? x : mid.process(x);
        return this.highLeft.process(this.lowLeft.process(y));
    }

    public processRight(x: number) {
        const mid = this.midRight;
        const y = mid === null ? x : mid.process(x);
        return this.highRight.process(this.lowRight.process(y));
    }

    public clear() {
        this.lowLeft.clear();
        this.highLeft.clear();
        this.lowRight.clear();
        this.highRight.clear();
        this.midLeft?.clear();
        this.midRight?.clear();
    }
}
