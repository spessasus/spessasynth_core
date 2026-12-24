import {
    type GeneratorTypes,
    type GenericRange,
    MIDIControllers,
    type Modulator
} from "../../src";
import { MIDITestMaker } from "./midi_test_maker";

/**
 * The bank MSB of all sounds that come from a song.
 */
export const SONG_BANK_MSB = 64;

export type Generators = Partial<Record<keyof typeof GeneratorTypes, number>>;

// The units of the generators
export const seconds = (time: number) => Math.round(1200 * Math.log2(time));
export const hertz = (frequency: number) =>
    Math.round(1200 * Math.log2(frequency / 8.176));

/**
 * One zone of a sound. Everything it doesn't have stays at the default.
 */
export interface SoundZone extends Generators {
    /**
     * The name of a sample in the test bank.
     */
    sample: string;
    keys?: GenericRange;
    velocities?: GenericRange;
    modulators?: Modulator[];
}

/**
 * Makes a song that comes with its own sounds. The test bank has them as presets.
 */
export class BankTestMaker extends MIDITestMaker {
    /**
     * The bank LSB of the sounds, another one for each song.
     */
    public readonly bankLSB;
    /**
     * The sounds in the order of their programs.
     */
    public readonly sounds = new Array<{ name: string; zones: SoundZone[] }>();

    public constructor(name: string, bankLSB: number) {
        super(name);
        this.bankLSB = bankLSB;
    }

    /**
     * Adds a sound to the test bank and selects it.
     * @param name The name, also for the text event.
     * @param zones The zones that play at the same time.
     */
    public sound(name: string, ...zones: SoundZone[]) {
        this.sounds.push({ name, zones });
        return this.text(name)
            .cc(MIDIControllers.bankSelect, SONG_BANK_MSB)
            .cc(MIDIControllers.bankSelectLSB, this.bankLSB)
            .programChangeOnly(this.sounds.length - 1);
    }

    /**
     * Adds sounds with a single zone and plays each one.
     * @param common What all of them have.
     * @param play Plays the sound that was just added.
     * @param sounds The names, each with what is different.
     */
    public playEach(
        common: SoundZone,
        play: () => void,
        sounds: Record<string, Generators>
    ) {
        for (const [name, generators] of Object.entries(sounds)) {
            this.sound(name, { ...common, ...generators });
            play();
        }
    }
}
