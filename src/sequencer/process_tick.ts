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
    const positionChanges = this.positionChanges;
    // An event callback that pauses stops the rest of the tick
    while (!this.paused && this.playedTime < currentTime) {
        // Find the next event and process it
        const { timeline, tracks, lastVoiceEventTick, loop } = this._midiData;
        const e = timeline[this.index++];
        if (e === undefined) {
            // Past the end (for example, after jumping beyond the last event)
            this.songIsFinished();
            return;
        }
        const event = tracks[e.tr].events[e.ev];
        this.processEvent(event, e.tr);
        // An event callback seeked or loaded another song, the rest of the tick belongs to the old position
        if (this.positionChanges !== positionChanges) return;

        // Check for loop
        if (
            this.loopCount > 0 &&
            !this.loopDisabled &&
            loop.end <= event.ticks
        ) {
            if (this.loopCount !== Infinity) {
                this.loopCount--;
                this.callEvent("loopCountChange", {
                    newCount: this.loopCount
                });
                if (this.positionChanges !== positionChanges) return;
            }
            if (loop.type === "soft") this.jumpToTick(loop.start);
            else this.setTimeTicks(loop.start);

            return;
        }
        // Check for end of track
        if (
            this.index >= timeline.length ||
            // https://github.com/spessasus/spessasynth_core/issues/21
            event.ticks >= lastVoiceEventTick
        ) {
            // Stop the playback. A listener that paused on the last event keeps the sequencer on this song
            if (!this.paused) this.songIsFinished();
            return;
        }

        const nE = timeline[this.index];
        const nextEvent = tracks[nE.tr].events[nE.ev];
        this.playedTime +=
            this.oneTickToSeconds * (nextEvent.ticks - event.ticks);
    }
}
