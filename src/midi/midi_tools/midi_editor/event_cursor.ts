import type { MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import { insertOnPort, type PortWrap } from "../port_tracker";

/**
 * The editor's position in `BasicMIDI.iterate`, with the inserts and deletes around the current event.
 * The walk never edits behind itself: it deletes or replaces only the current event,
 * and inserts only among the events written for it (see {@link groupStart}).
 *
 * `iterate` owns the event index array. The current track's index points at the current event
 * and moves forward after the callback, the other tracks' indexes point at their next event.
 * So the cursor keeps the indexes in step with the edits:
 * - Inserted events are not visited, unless they land after the next event of their track.
 * - Deleting an event that was already visited (the current one included) moves the index back by one.
 *   After deleting the current event, the cursor points at the event before it.
 * @internal
 */
export class EventCursor {
    private readonly midi;
    /**
     * Called after an event was inserted.
     */
    private readonly onInsert;
    /**
     * The current event index of every track, owned by `iterate`.
     */
    private eventIndexes = [0];
    private currentTrack = 0;
    private currentDeleted = false;
    private currentGroupStart = 0;
    /**
     * The port and the closing MIDI Port event of the last {@link insertBeforeOnPort}, so the next one can join it.
     */
    private lastWrap?: PortWrap;

    /**
     * @param midi The file being edited.
     * @param onInsert Called after an event was inserted, with the event, its track
     * and the port it was put on with {@link insertBeforeOnPort} (undefined for the track's own port).
     */
    public constructor(
        midi: BasicMIDI,
        onInsert: (
            e: MIDIMessage,
            track: number,
            port: number | undefined
        ) => unknown
    ) {
        this.midi = midi;
        this.onInsert = onInsert;
    }

    /**
     * The index of the track of the current event.
     */
    public get track() {
        return this.currentTrack;
    }

    /**
     * If the current event has already been deleted.
     */
    public get deleted() {
        return this.currentDeleted;
    }

    /**
     * The index of the current event in its track.
     * After the current event was deleted, this is the index of the event before it.
     * After inserting after the current event, this is the index of the last inserted event.
     */
    public get index() {
        return this.eventIndexes[this.currentTrack];
    }

    /**
     * The index where the events written for the current event start in its track:
     * the ones inserted before it, then the event itself (unless deleted), then the ones inserted after it,
     * up to {@link index}. Empty when the event was deleted and nothing was written in its place.
     */
    public get groupStart() {
        return this.currentGroupStart;
    }

    /**
     * The current event.
     * @throws Error if it was deleted. The index then points at the event before it.
     */
    public get event() {
        if (this.currentDeleted)
            throw new Error("The current event was deleted.");
        return this.midi.tracks[this.currentTrack].events[this.index];
    }

    /**
     * Moves the cursor to a new event, called for every event of `iterate`.
     * @param track The index of the track the event is on.
     * @param eventIndexes The current event index of every track, owned by `iterate`.
     */
    public begin(track: number, eventIndexes: number[]) {
        this.currentTrack = track;
        this.eventIndexes = eventIndexes;
        this.currentDeleted = false;
        this.currentGroupStart = eventIndexes[track];
    }

    /**
     * Adds the events before the current one IN ORDER they are in the array,
     * So the first event in the array will end up as the first one before the current event.
     * @param events The events to insert.
     */
    public insertBefore(...events: MIDIMessage[]) {
        // After deleting the current event, the index points at the event before it,
        // So the current event's place is one further
        const offset = this.currentDeleted ? 1 : 0;
        this.insertAt(this.currentTrack, this.index + offset, events);
    }

    /**
     * Adds channel messages for another port before the current event, like {@link insertBefore}.
     * They are wrapped in MIDI Port events by {@link insertOnPort}, which has the rules for joining wraps
     * and for the track's start tick. The cursor only inserts around the current event, never inside an earlier wrap.
     * The setup for a cleared system goes in after the meta events at its tick,
     * so it can land inside a wrap there. That's fine too because it only has global parameters.
     * Joining removes the closing MIDI Port event of the previous wrap, an event the walk wrote before.
     * We allow this one edit behind the walk because it only joins the editor's own wraps.
     * @param port The port the messages are for.
     * @param trackPort The current port of the track.
     * @param events The messages to insert.
     * @returns False if nothing was inserted because a port event would change the file's port routing.
     */
    public insertBeforeOnPort(
        port: number,
        trackPort: number,
        ...events: MIDIMessage[]
    ) {
        if (events.length === 0) return true;
        const track = this.currentTrack;
        const wrap = insertOnPort(
            this.midi.tracks[track].events,
            // Where insertBefore puts the events
            this.index + (this.currentDeleted ? 1 : 0),
            port,
            trackPort,
            events,
            this.lastWrap,
            (index, inserted, insertedPort) => {
                this.insertAt(track, index, inserted, insertedPort);
            },
            (index) => {
                this.removeAt(track, index);
            }
        );
        if (!wrap) return false;
        this.lastWrap = wrap;
        return true;
    }

    /**
     * Adds the events after the current one IN ORDER they are in the array,
     * So the first event in the array will end up as the first one after the current event.
     * @param events The events to insert.
     */
    public insertAfter(...events: MIDIMessage[]) {
        this.insertAt(this.currentTrack, this.index + 1, events);
    }

    /**
     * Adds events among the ones written for the current event IN ORDER they are in the array,
     * from {@link groupStart} to right after the last one.
     * @param index The index the first event goes to.
     * @param events The events to insert.
     * @throws Error if the index is outside the current event's events.
     */
    public insertInGroup(index: number, ...events: MIDIMessage[]) {
        if (index < this.currentGroupStart || index > this.index + 1)
            throw new Error(
                "Events can only be inserted among the current event's events."
            );
        this.insertAt(this.currentTrack, index, events);
    }

    /**
     * Deletes the current event, once.
     */
    public deleteCurrent() {
        if (this.currentDeleted) return;
        this.currentDeleted = true;
        this.removeAt(this.currentTrack, this.index);
    }

    /**
     * Replaces the current event in place.
     * @param e The new event.
     * @throws Error if the current event was deleted.
     */
    public replaceCurrent(e: MIDIMessage) {
        if (this.currentDeleted)
            throw new Error("The current event was deleted.");
        this.midi.tracks[this.currentTrack].events[this.index] = e;
    }

    /**
     * Deletes an event from a track and keeps the loop position valid:
     * the loop moves back if the current (or a previous) event was deleted,
     * so it doesn't skip over the shifted events.
     * @param track The track to delete the event from.
     * @param index The index of the event to delete.
     */
    private removeAt(track: number, index: number) {
        this.midi.tracks[track].deleteEvent(index);
        if (index < this.nextIndex(track)) {
            this.eventIndexes[track]--;
        }
        if (track === this.currentTrack && index < this.currentGroupStart)
            this.currentGroupStart--;
    }

    /**
     * Inserts the events at an index of a track IN ORDER they are in the array.
     * Events inserted up to the next event of the track are not visited.
     * @param track The track to insert into.
     * @param index The index the first event goes to.
     * @param events The events to insert.
     * @param port The port the events are for, if not the track's current one.
     */
    private insertAt(
        track: number,
        index: number,
        events: MIDIMessage[],
        port?: number
    ) {
        for (const item of events) {
            this.midi.tracks[track].addEvents(index, item);
            // Move the loop past it, so it is not visited
            if (index <= this.nextIndex(track)) this.eventIndexes[track]++;
            index++;
            this.onInsert(item, track, port);
        }
    }

    /**
     * The index of the next event `iterate` visits on a track.
     * @param track The track.
     */
    private nextIndex(track: number) {
        return this.eventIndexes[track] + (track === this.currentTrack ? 1 : 0);
    }
}
