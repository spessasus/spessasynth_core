import type { SpessaSynthSequencer } from "./sequencer";
import { seek } from "./seek";

/**
 * Plays the MIDI file to a specific time or ticks, see {@link seek}.
 * @param time in seconds, the clock is set to it after the seek.
 * @param ticks optional MIDI ticks, when given they decide where the seek stops instead of time.
 * @returns true if the MIDI file is not finished.
 */
export function setTimeToInternal(
    this: SpessaSynthSequencer,
    time: number,
    ticks: number | undefined = undefined
): boolean {
    this.positionChanges++;
    return seek.call(this, time, ticks);
}
