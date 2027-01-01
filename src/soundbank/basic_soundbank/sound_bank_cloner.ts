import type { BasicSoundBank } from "./basic_soundbank";
import { BasicSample } from "./basic_sample";
import { BasicInstrument } from "./basic_instrument";
import { BasicPreset } from "./basic_preset";
import type { SoundBankCloneOptions } from "../types";
import { fillWithDefaults } from "../../utils/fill_with_defaults";
import { CustomCurve } from "./custom_curve";
import type { Modulator } from "./modulator";
import { decodeUTF8, encodeUTF8 } from "../../utils/byte_functions/utf8";

/**
 * The default clone options, matching {@link BasicSoundBank.clonePreset} and the other clone methods:
 * every element with a name already in the bank is reused, and the copies are added to the bank.
 *
 * @group Sound Banks
 */
export const DEFAULT_SOUND_BANK_CLONE_OPTIONS: SoundBankCloneOptions = {
    reuseByName: true,
    reuseChildren: "name",
    addToBank: true
};

type CloneReuse = SoundBankCloneOptions["reuseChildren"];

// Leaves room for "-99" in the 40 bytes of a name
const MAX_BASE_NAME_BYTES = 37;

/**
 * Clones presets, instruments, samples and custom curves into a sound bank, as one session.
 * Elements copied once in a session are reused when something else in the session uses them again,
 * so an instrument used by two cloned presets is only copied once.
 * Stereo pairs are always cloned together. Custom curves used by modulators are cloned like samples.
 *
 * > **Tip**
 * >
 * > With `addToBank: false`, nothing is added to the bank. The new elements are listed in {@link created},
 * > in an order they can be added in (curves and samples first, then instruments, then presets).
 * > Their zones still link to the children they use, like {@link BasicInstrument.createZone} does,
 * > so a reused child in the bank counts them as users.
 *
 * @group Sound Banks
 */
export class SoundBankCloner {
    /**
     * The new elements this session made, in the order they were made. Reused elements are not listed.
     */
    public readonly created = {
        customCurves: new Array<CustomCurve>(),
        samples: new Array<BasicSample>(),
        instruments: new Array<BasicInstrument>(),
        presets: new Array<BasicPreset>()
    };

    /**
     * The bank the elements are cloned into.
     */
    public readonly bank: BasicSoundBank;

    /**
     * The options of this session.
     */
    public readonly options: SoundBankCloneOptions;

    private readonly sampleClones = new Map<BasicSample, BasicSample>();

    private readonly curveClones = new Map<CustomCurve, CustomCurve>();

    private readonly instrumentClones = new Map<
        BasicInstrument,
        BasicInstrument
    >();

    /**
     * The names in the bank and the ones this session gave out, by element kind, built on first use.
     * A name changed or added in the bank from outside between two clone calls of one session is not seen,
     * The worst case is a repeated name, which banks allow
     */
    private readonly takenNames = new Map<
        "presets" | "instruments" | "samples",
        Set<string>
    >();

    /**
     * Creates a new clone session.
     * @param bank The bank to clone elements into.
     * @param options The options for this session.
     */
    public constructor(
        bank: BasicSoundBank,
        options: Partial<SoundBankCloneOptions> = DEFAULT_SOUND_BANK_CLONE_OPTIONS
    ) {
        this.bank = bank;
        this.options = fillWithDefaults(
            options,
            DEFAULT_SOUND_BANK_CLONE_OPTIONS
        );
    }

    // The cloned elements themselves only reuse by name
    private get ownReuse(): CloneReuse {
        return this.options.reuseByName ? "name" : "none";
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the clone this session made of an element.
     * @param source The sample or instrument that was cloned.
     * @returns The clone, or undefined if the session has not cloned the element.
     */
    public getClone(source: BasicSample): BasicSample | undefined;

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the clone this session made of an element.
     * @param source The sample or instrument that was cloned.
     * @returns The clone, or undefined if the session has not cloned the element.
     */
    public getClone(source: BasicInstrument): BasicInstrument | undefined;

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the clone this session made of an element.
     * @param source The curve that was cloned.
     * @returns The clone, or undefined if the session has not cloned the element.
     */
    public getClone(source: CustomCurve): CustomCurve | undefined;

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets the clone this session made of an element.
     * @param source The sample, instrument or curve that was cloned.
     * @returns The clone, or undefined if the session has not cloned the element.
     */
    public getClone(source: BasicSample | BasicInstrument | CustomCurve) {
        if (source instanceof BasicSample) return this.sampleClones.get(source);
        if (source instanceof CustomCurve) return this.curveClones.get(source);
        return this.instrumentClones.get(source);
    }

    /**
     * Clones a custom curve.
     * @param curve The curve to clone.
     * @returns The clone, or the existing curve with the same name if it is reused.
     */
    public cloneCustomCurve(curve: CustomCurve) {
        return this.copyCurve(curve, this.ownReuse);
    }

    /**
     * Points the modulators at clones of the custom curves they use, by the rules for children.
     * @param modulators The modulators, already copied from the source.
     * @internal
     */
    public cloneCurvesOf(modulators: readonly Modulator[]) {
        for (const m of modulators) {
            for (const source of [m.primarySource, m.secondarySource]) {
                if (source.curve instanceof CustomCurve) {
                    source.curve = this.copyCurve(
                        source.curve,
                        this.options.reuseChildren
                    );
                }
            }
        }
    }

    /**
     * Clones a sample and its stereo partner.
     * The data is shared with the original, not copied.
     * @param sample The sample to clone.
     * @returns The clone, or the existing sample with the same name if it is reused.
     */
    public cloneSample(sample: BasicSample) {
        return this.copySample(sample, this.ownReuse);
    }

    /**
     * Clones an instrument and the samples it uses.
     * @param instrument The instrument to clone.
     * @returns The clone, or the existing instrument with the same name if it is reused.
     */
    public cloneInstrument(instrument: BasicInstrument) {
        return this.copyInstrument(instrument, this.ownReuse);
    }

    /**
     * Clones a preset and the instruments and samples it uses.
     * @param preset The preset to clone.
     * @returns The clone, or the existing preset with the same name if it is reused.
     */
    public clonePreset(preset: BasicPreset) {
        const lists = [this.bank.presets, this.created.presets];
        const existing = this.findReused(preset, lists, this.ownReuse);
        if (existing) {
            return existing;
        }
        const newPreset = new BasicPreset(this.bank);
        newPreset.name = this.getFreeName(preset.name, "presets", lists);
        newPreset.bankMSB = preset.bankMSB;
        newPreset.bankLSB = preset.bankLSB;
        newPreset.isGMGSDrum = preset.isGMGSDrum;
        newPreset.program = preset.program;
        newPreset.library = preset.library;
        newPreset.genre = preset.genre;
        newPreset.morphology = preset.morphology;
        newPreset.globalZone.copyFrom(preset.globalZone);
        this.cloneCurvesOf(newPreset.globalZone.modulators);
        for (const zone of preset.zones) {
            const copiedZone = newPreset.createZone(
                this.copyInstrument(zone.instrument, this.options.reuseChildren)
            );
            copiedZone.copyFrom(zone);
            this.cloneCurvesOf(copiedZone.modulators);
        }
        this.created.presets.push(newPreset);
        if (this.options.addToBank) {
            this.bank.addPresets([newPreset]);
        }
        return newPreset;
    }

    private copyInstrument(instrument: BasicInstrument, reuse: CloneReuse) {
        const cloned = this.instrumentClones.get(instrument);
        if (cloned) {
            return cloned;
        }
        const lists = [this.bank.instruments, this.created.instruments];
        const existing = this.findReused(instrument, lists, reuse);
        if (existing) {
            return existing;
        }
        const newInstrument = new BasicInstrument();
        newInstrument.name = this.getFreeName(
            instrument.name,
            "instruments",
            lists
        );
        newInstrument.globalZone.copyFrom(instrument.globalZone);
        this.cloneCurvesOf(newInstrument.globalZone.modulators);
        for (const zone of instrument.zones) {
            const copiedZone = newInstrument.createZone(
                this.copySample(zone.sample, this.options.reuseChildren)
            );
            copiedZone.copyFrom(zone);
            this.cloneCurvesOf(copiedZone.modulators);
        }
        this.instrumentClones.set(instrument, newInstrument);
        this.created.instruments.push(newInstrument);
        if (this.options.addToBank) {
            this.bank.addInstruments([newInstrument]);
        }
        return newInstrument;
    }

    private copySample(sample: BasicSample, reuse: CloneReuse): BasicSample {
        const cloned = this.sampleClones.get(sample);
        if (cloned) {
            return cloned;
        }
        const lists = [this.bank.samples, this.created.samples];
        const existing = this.findReused(sample, lists, reuse);
        if (existing) {
            return existing;
        }
        const newSample = new BasicSample(
            this.getFreeName(sample.name, "samples", lists),
            sample.sampleRate,
            sample.originalKey,
            sample.pitchCorrection,
            sample.sampleType,
            sample.loopStart,
            sample.loopEnd
        );
        const rawData = sample.getRawData();
        if (sample.hasData && !rawData) {
            newSample.setAudioData(sample.getAudioData(), sample.sampleRate);
        } else if (rawData instanceof Int16Array) {
            newSample.setRawData(rawData);
        } else {
            newSample.setRawData(
                rawData ?? new Uint8Array(0),
                sample.sampleLength
            );
            // A sample loaded without data stays without data, with its length
            if (!rawData) newSample.releaseData();
        }
        this.sampleClones.set(sample, newSample);
        this.created.samples.push(newSample);
        if (this.options.addToBank) {
            this.bank.addSamples([newSample]);
        }

        const linked = sample.linkedSample;
        if (linked) {
            // The pair is always cloned together, a reused partner would be relinked
            // The second of the two does the linking
            const newLinked = this.sampleClones.get(linked);
            if (newLinked) {
                newSample.setLinkedSample(newLinked, sample.sampleType);
            } else {
                this.copySample(linked, "none");
            }
        }
        return newSample;
    }

    private copyCurve(curve: CustomCurve, reuse: CloneReuse) {
        const cloned = this.curveClones.get(curve);
        if (cloned) {
            return cloned;
        }
        // Banks can have over 100k+ curves, so the lists are searched without joining them
        const lists = [this.bank.customCurves, this.created.customCurves];
        let existing: CustomCurve | undefined;
        if (reuse === "name") {
            // Curves are often unnamed, so reusing by name also needs the same points
            for (const list of lists) {
                existing = list.find(
                    (c) => c.name === curve.name && c.isIdentical(curve)
                );
                if (existing) break;
            }
        } else {
            existing = this.findReused(curve, lists, reuse);
        }
        if (existing) {
            return existing;
        }
        // Curve names don't have to be unique (they are often empty), so the name stays
        const newCurve = CustomCurve.copyFrom(curve);
        this.curveClones.set(curve, newCurve);
        this.created.customCurves.push(newCurve);
        if (this.options.addToBank) {
            // The curve is new, so there's no need to check if the bank already has it
            this.bank.customCurves.push(newCurve);
        }
        return newCurve;
    }

    /**
     * Finds the element to use instead of a copy, if the options allow one.
     * The lists are searched in order, without joining them, as this runs for every cloned element.
     */
    private findReused<T extends { name: string }>(
        element: T,
        lists: readonly (readonly T[])[],
        reuse: CloneReuse
    ) {
        switch (reuse) {
            case "none": {
                return undefined;
            }
            case "identity": {
                return lists.some((list) => list.includes(element))
                    ? element
                    : undefined;
            }
            case "name": {
                for (const list of lists) {
                    const found = list.find((e) => e.name === element.name);
                    if (found) return found;
                }
                return undefined;
            }
        }
    }

    private getFreeName(
        name: string,
        kind: "presets" | "instruments" | "samples",
        lists: readonly (readonly { name: string }[])[]
    ) {
        let taken = this.takenNames.get(kind);
        if (!taken) {
            taken = new Set<string>();
            for (const list of lists) for (const e of list) taken.add(e.name);
            this.takenNames.set(kind, taken);
        }
        let free = name;
        if (taken.has(name)) {
            const base = decodeUTF8(encodeUTF8(name, MAX_BASE_NAME_BYTES)).text;
            let count = 1;
            while (taken.has(`${base}-${count}`)) {
                count++;
            }
            free = `${base}-${count}`;
        }
        taken.add(free);
        return free;
    }
}
