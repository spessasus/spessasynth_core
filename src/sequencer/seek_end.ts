import type { SpessaSynthSequencer } from "./sequencer";

/**
 * Where a seek stops, by the boundary rule of the playback (see processTick).
 * The end is decided in ticks and indexes, never by comparing summed times.
 * @param time the target time in seconds, used when ticks are not given.
 * @param ticks the target MIDI ticks.
 * @returns the first timeline index the seek leaves out.
 */
export function seekStopIndex(
    this: SpessaSynthSequencer,
    time: number,
    ticks: number | undefined
) {
    const m = this._midiData!;
    const timing = this.timing;
    timing.update();
    const target =
        ticks === undefined
            ? timing.firstIndexAtTime(time)
            : timing.firstIndexAtTick(ticks);
    // A seek never applies an active loop's end tick, the next tick plays it (or loops before it)
    if (this.loopActive) return Math.min(target, timing.loopSeekIndex);
    // At the end, the whole last tick plays
    if (
        ticks === undefined ? time >= m.duration : ticks >= m.lastVoiceEventTick
    )
        return timing.endIndex;
    return Math.min(target, timing.endIndex);
}

/**
 * Ends a seek after its events: sets the position and the clock.
 * Without an active loop, a seek that reached the song end leaves the position at the end,
 * and the next tick finishes the song like playback.
 * @param stopIndex the seek's stop index.
 * @param time the time to set the clock to.
 * @returns true if the MIDI file is not finished.
 */
export function completeSeek(
    this: SpessaSynthSequencer,
    stopIndex: number,
    time: number
) {
    const m = this._midiData!;
    this.index = stopIndex;
    const finished = !this.loopActive && stopIndex >= this.timing.endIndex;
    if (finished) {
        // Outside the seeking mode and after any restored values, so the stop really stops
        this.sendMIDIAllOff();
        time = m.duration;
    }
    if (this.paused) {
        this.pausedTime = time;
    }
    this.recalculateStartTime(time);
    return !finished;
}
