import type { MIDISystem } from "../types";
import { DEFAULT_SYNTH_MODE } from "../midi_constants";

/**
 * Global MIDI Parameters are MIDI-only parameters
 * that affect the entire synthesizer.
 *
 * They are MIDI Parameters, meaning that they can only be changed via MIDI messages,
 * and not via the API. They get reset via MIDI reset messages.
 *
 * {@link DEFAULT_GLOBAL_MIDI_PARAMETERS} is provided with the library,
 * containing the defaults.
 *
 * They also have an associated event ({@link GlobalMIDIParameterChangeEvent}) and can be locked.
 *
 * Examples:
 *
 * - `system`
 * - `keyShift`
 *
 * @group Synthesizer.Parameters
 */
export interface GlobalMIDIParameter {
    /**
     * The currently enabled MIDI system used by the synthesizer.
     * It changes how the synthesizer behaves,
     * including things such as effects or bank selection.
     *
     * It can be changed with a System Exclusive reset message.
     * (GM, GM2, GS, XG)
     */
    system: MIDISystem;
    /**
     * The global key shift in semitones.
     *
     * > **Important**
     * >
     * > Drum channels ignore this value.
     */
    keyShift: number;
    /**
     * The global tuning in cents.
     *
     * > **Important**
     * >
     * > Drum channels ignore this value.
     */
    fineTune: number;

    /**
     * The master volume.
     * From 0 (silent) to 1 (full volume).
     *
     * > **Note**
     * >
     * > This differs from the {@link GlobalSystemParameter.gain `gain`} system parameter in that it is squared internally.
     */
    volume: number;

    /**
     * The master pan.
     * From -1 (left) to 1 (right). 0 is center.
     *
     * This uses the cosine panning law, so the perceived loudness remains constant as the pan changes.
     */
    pan: number;
}
/**
 * Default values for {@link GlobalMIDIParameter}s.
 *
 * @group Synthesizer.Parameters
 */
export const DEFAULT_GLOBAL_MIDI_PARAMETERS: GlobalMIDIParameter = {
    volume: 1,
    pan: 0,
    keyShift: 0,
    fineTune: 0,
    system: DEFAULT_SYNTH_MODE
};
