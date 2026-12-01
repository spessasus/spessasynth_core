import type { MIDIMessage } from "../midi/midi_message";
import { MIDIMessageTypes } from "../midi/enums";
import type { SpessaSynthSequencer } from "./sequencer";
import { setTimeToExternal } from "./seek_external";

/**
 * Plays the MIDI file to a specific time or ticks.
 *
 * For the internal synthesizer every event goes through the same path as in playback, so the synthesizer ends up
 * in the same state (receive channels, resets, effects, portamento and the parts each message reaches all follow
 * the synth's own rules). The synth plays nothing while seeking (notes only update their bookkeeping)
 * and its controller events are merged into one per value.
 * External playback can't send every message again, it has its own seek ({@link setTimeToExternal}).
 * A seek to the end follows the boundary rule of the playback: without an active loop it plays the whole last
 * tick and leaves the position at the end, so the next tick finishes the song. With an active loop, a seek to the
 * loop end or later stops before the loop end's tick, and the next tick goes on like playback.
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
    if (this.externalMIDIPlayback)
        return setTimeToExternal.call(this, time, ticks);
    if (!this._midiData) {
        return false;
    }
    // Reset everything
    this.sendMIDIReset();
    this.index = 0;

    // Save tempo changes
    // Testcase:
    // Piano Concerto No. 2 in G minor, Op 16 - I. Cadenza (Ky6000).mid
    // With 46k changes!
    let savedTempo: MIDIMessage | undefined = undefined;
    let savedTempoTrack = 0;

    const { timeline, tracks } = this._midiData;
    // The boundary rule of the playback
    const stopIndex = this.seekStopIndex(time, ticks);

    // The seeking mode always ends, also when a message handler throws
    try {
        this.synth.seeking = true;
        // Start with the same ports as a fresh playback, MIDI port events update them
        this.ports!.reset();

        for (; this.index < stopIndex; this.index++) {
            const { tr, ev } = timeline[this.index];
            const event = tracks[tr].events[ev];
            if (event.statusByte === MIDIMessageTypes.setTempo) {
                savedTempo = event;
                savedTempoTrack = tr;
            } else this.processEvent(event, tr);
        }
    } finally {
        // The notes held at the target never sounded, resuming must not strike them again
        for (const notes of this.playingNotes) notes.clear();
        this.synth.endSeek();
    }

    // Restoring tempo
    if (savedTempo) {
        this.callEvent("metaEvent", {
            event: savedTempo,
            trackIndex: savedTempoTrack
        });
    }

    return this.completeSeek(stopIndex, time);
}
