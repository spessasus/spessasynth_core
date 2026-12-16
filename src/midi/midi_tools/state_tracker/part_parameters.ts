import { DEFAULT_CHANNEL_MIDI_PARAMETERS } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import { CONTROLLER_TABLE_SIZE } from "../../../synthesizer/audio_engine/synth_constants";

// The controllers come first, then the channel MIDI parameters
const CHANNEL_PARAMETER_IDS = new Map(
    Object.keys(DEFAULT_CHANNEL_MIDI_PARAMETERS).map((name, i) => [
        name,
        CONTROLLER_TABLE_SIZE + i
    ])
);

/**
 * The part parameter of the poly pressure, every note as one (after the channel MIDI parameters).
 * @internal
 */
export const POLY_PRESSURE_PARAMETER =
    CONTROLLER_TABLE_SIZE + CHANNEL_PARAMETER_IDS.size;

/**
 * The part parameter of the program, which every program change writes (after the poly pressure).
 * @internal
 */
export const PROGRAM_PARAMETER = POLY_PRESSURE_PARAMETER + 1;

/**
 * How many part parameters there are: the 128 controllers, the channel MIDI parameters, the poly pressure, then the
 * program. A written part parameter is reported as `part * PART_PARAMETER_COUNT + parameter`.
 * @internal
 */
export const PART_PARAMETER_COUNT = PROGRAM_PARAMETER + 1;

/**
 * The part parameter of a channel MIDI parameter.
 * @param name The parameter name.
 * @returns The parameter, or -1 for a name that isn't a channel MIDI parameter.
 * @internal
 */
export function channelParameterId(name: string) {
    return CHANNEL_PARAMETER_IDS.get(name) ?? -1;
}

/**
 * The part parameter of the pitch wheel.
 * @internal
 */
export const PITCH_WHEEL_PARAMETER = channelParameterId("pitchWheel");
/**
 * The part parameter of the channel pressure.
 * @internal
 */
export const PRESSURE_PARAMETER = channelParameterId("pressure");
/**
 * The part parameter of the poly mode.
 * @internal
 */
export const POLY_MODE_PARAMETER = channelParameterId("polyMode");
/**
 * The part parameter of the random pan.
 * @internal
 */
export const RANDOM_PAN_PARAMETER = channelParameterId("randomPan");
/**
 * The part parameter of the drum map.
 * @internal
 */
export const DRUM_MAP_PARAMETER = channelParameterId("drumMap");
