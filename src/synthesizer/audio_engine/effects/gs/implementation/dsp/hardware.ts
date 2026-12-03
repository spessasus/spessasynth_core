/**
 * The sample rate the Sound Canvas DSP runs at. The hardware's delays, poles and per sample laws are all set at it.
 * @internal
 */
export const HARDWARE_RATE = 32_000;

/**
 * The corner of the DC blocking high pass that the delays, reverbs, drives and Lo-Fi types put on their input.
 * @internal
 */
export const DC_BLOCKER_HZ = 19.88;
