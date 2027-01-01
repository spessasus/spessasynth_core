import type { MIDISystem } from "./types";

/**
 * The highest MIDI port, for live input (processMessage) and for the MIDI Port meta event.
 * @internal
 */
export const MAX_MIDI_PORT = 127;
/**
 * Default MIDI drum channel number, 0 based index.
 *
 * @group Synthesizer.Constants
 */
export const MIDI_DRUM_CHANNEL = 9;
/**
 * Default bank select and SysEx mode.
 *
 * @group Synthesizer.Constants
 */
export const DEFAULT_SYNTH_MODE: Exclude<MIDISystem, "gm"> = "gs";
/**
 * The amount of MIDI controllers (128)
 * @internal
 */
export const CONTROLLER_TABLE_SIZE = 128;
/**
 * RPN NULL per MIDI spec.
 * @internal
 */
export const DEFAULT_RPN = 0x7f;
/**
 * Per MIDI spec, avoids handling AWE32 in data entry code.
 * @internal
 */
export const DEFAULT_NRPN = 127;
/**
 * The programs of the GS User Drum Sets, in the order of the sound bank manager's user drum sets
 * (index 0 is User Drum Set 1).
 * @internal
 */
export const GS_USER_DRUM_SET_PROGRAMS: readonly [number, number] = [64, 65];

/**
 * Default reverb level for each drum instrument.
 *
 * @group Synthesizer.Drum Sets
 */
export const DEFAULT_DRUM_REVERB = new Int8Array(128).fill(127);
// Kicks have no reverb
DEFAULT_DRUM_REVERB[35] = 0;
DEFAULT_DRUM_REVERB[36] = 0;

/**
 * In GS, 0 is melodic and 1 is the first drum map.
 */
export const DEFAULT_GS_DRUM_MAP = 1;

/**
 * In XG, 0 is melodic, 1 is a non-editable drum and 2 is the first drum map.
 */
export const DEFAULT_XG_DRUM_MAP = 2;

/**
 * The drum map number meaning melodic (not a drum channel).
 * Shared by GS and XG.
 */
export const MELODIC_MAP = 0;
