import type { SpessaSynthSequencer } from "./sequencer";

/**
 * Processes a single sequencer tick, playing all MIDI events up to the current time.
 * Call this every rendering quantum to process the sequencer events in real-time.
 */
export function processTick(this: SpessaSynthSequencer) {
    if (this.paused || !this._midiData) {
        return;
    }
    const currentTime = this.currentTime;
    const { timeline, tracks, loop, duration } = this._midiData;
    const timing = this.timing;
    timing.update();
    const positionChanges = this.positionChanges;
    while (true) {
        // The boundary rule: every event before the stop index plays.
        // Then the song loops or finishes once the boundary's time comes.
        // Without a loop, the stop is right after the last voice event, so events after it never play (issue 21).
        // With an active loop, it is the loop's stop index
        const loopActive = this.loopActive;
        if (
            this.index >= (loopActive ? timing.loopStopIndex : timing.endIndex)
        ) {
            if (currentTime < (loopActive ? timing.loopEndTime : duration))
                return;
            if (loopActive) {
                if (this.loopCount !== Infinity) {
                    this.loopCount--;
                    this.callEvent("loopCountChange", {
                        newCount: this.loopCount
                    });
                    // The callback seeked or loaded another song, which wins over the loop jump
                    if (this.positionChanges !== positionChanges) return;
                }
                if (loop.type === "soft") this.jumpToLoopStart();
                else this.setTimeTicks(loop.start);
            } else this.songIsFinished();
            return;
        }
        if (timing.times[this.index] >= currentTime) return;
        const { tr, ev } = timeline[this.index++];
        this.processEvent(tracks[tr].events[ev], tr);
        // An event callback paused, seeked or loaded another song: the rest waits for the next tick
        if (this.paused || this.positionChanges !== positionChanges) return;
    }
}
