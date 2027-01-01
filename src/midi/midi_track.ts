import { MIDIMessage } from "./midi_message";
import { IndexedByteArray } from "../utils/indexed_array";
import type { Writable } from "../utils/writable";

/**
 * This class represents a single MIDI track in a {@link BasicMIDI} sequence.
 *
 * @group MIDI.Sequence
 */
export class MIDITrack {
    /**
     * The name of this track.
     * Empty if the track has no name.
     */
    public readonly name: string = "";
    /**
     * The MIDI port number the track starts on: the last MIDI Port event at the tick of its first one.
     * MIDI Port events later in the track switch it during playback.
     * A track without any MIDI Port event takes the port its name gives (A01 or PartA is port 0, when every such track
     * with notes has one), or the lowest port that plays notes (0 if there is none).
     */
    public readonly port: number = 0;
    /**
     * A set that contains the MIDI channel numbers (0-15) that have note on events in this track.
     */
    public readonly channels: ReadonlySet<number> = new Set();
    /**
     * All the MIDI messages of this track, ordered by their tick time.
     */
    public events: Omit<
        MIDIMessage[],
        "push" | "splice" | "shift" | "unshift"
    > = [];

    /**
     * Creates a copy of a `MIDITrack`.
     * @param track The track to copy.
     * @returns The new copy.
     */
    public static copyFrom(track: MIDITrack) {
        const t = new MIDITrack();
        t.copyFrom(track);
        return t;
    }

    /**
     * Copies a `MIDITrack` into this track.
     * @param track The track to copy.
     */
    public copyFrom(track: MIDITrack) {
        const copy = this as Writable<MIDITrack>;
        copy.name = track.name;
        copy.port = track.port;
        copy.channels = new Set(track.channels);
        copy.events = track.events.map(
            (e) =>
                new MIDIMessage(
                    e.ticks,
                    e.statusByte,
                    new IndexedByteArray(e.data)
                )
        );
    }

    /**
     * Adds events to the track.
     * @param index The index at which to add these events.
     * @param events The events to add.
     */
    public addEvents(index: number, events: readonly MIDIMessage[]) {
        // In parts, a very long list doesn't fit into the arguments of one call
        for (let i = 0; i < events.length; i += 10_000)
            (this.events as MIDIMessage[]).splice(
                index + i,
                0,
                ...events.slice(i, i + 10_000)
            );
    }

    /**
     * Removes an event from the track.
     * @param index The index of the event to remove.
     */
    public deleteEvent(index: number) {
        (this.events as MIDIMessage[]).splice(index, 1);
    }

    /**
     * Appends events to the end of the track.
     * @param events The events to add.
     */
    public pushEvents(events: readonly MIDIMessage[]) {
        for (const event of events) (this.events as MIDIMessage[]).push(event);
    }
}
