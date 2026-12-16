import type { MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import { insertOnPort, PortTracker, type PortWrap } from "../port_tracker";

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
 *
 * It also passes every event the walk leaves in the file to `onOutput`, in file order, once the step of the
 * current event is over (see {@link finishStep}): the events inserted before it, the event as it ends up
 * (nothing when deleted, its replacement when replaced), then the events inserted after it.
 * @internal
 */
export class EventCursor {
    private readonly midi;
    /**
     * Called with every event the walk leaves in the file, in file order.
     */
    private readonly onOutput;
    /**
     * The current event index of every track, owned by `iterate`.
     */
    private eventIndexes = [0];
    private currentTrack = 0;
    private currentDeleted = false;
    /**
     * The current event as it is now, its replacement after {@link replaceCurrent}.
     */
    private current?: MIDIMessage;
    private currentGroupStart = 0;
    /**
     * The events inserted for the current event that go to `onOutput`, with the port they are for
     * (undefined for the track's own port). The MIDI Port events of a port wrap are not in it.
     */
    private readonly inserted = new Map<MIDIMessage, number | undefined>();
    /**
     * The port and the closing MIDI Port event of the last {@link insertBeforeOnPort}, so the next one can join it.
     */
    private lastWrap?: PortWrap;

    /**
     * @param midi The file being edited.
     * @param onOutput Called with every event the walk leaves in the file, in file order, with its track
     * and the port it was put on with {@link insertBeforeOnPort} (undefined for the track's own port).
     * The MIDI Port events of such a wrap are left out, because a joined wrap deletes the closing MIDI Port event
     * of the wrap before it, after an earlier step passed it on. The track is on its own port before and after
     * every wrap, the receiver has to put the message on its port itself.
     */
    public constructor(
        midi: BasicMIDI,
        onOutput: (
            e: MIDIMessage,
            track: number,
            port: number | undefined
        ) => unknown
    ) {
        this.midi = midi;
        this.onOutput = onOutput;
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
        this.current = this.midi.tracks[track].events[this.currentGroupStart];
        if (this.inserted.size > 0) this.inserted.clear();
    }

    /**
     * Passes the events written for the current event to `onOutput`, in file order:
     * the ones inserted before it, the event itself as it ends up (unless deleted), the ones inserted after it.
     * Call it once the current event is handled. Inserting among them is possible until then.
     */
    public finishStep() {
        const track = this.currentTrack;
        const events = this.midi.tracks[track].events;
        // The walk goes on after the current index, so everything up to it belongs to the current event
        for (let i = this.currentGroupStart; i <= this.index; i++) {
            const e = events[i];
            if (e === this.current) this.onOutput(e, track, undefined);
            else if (this.inserted.has(e))
                this.onOutput(e, track, this.inserted.get(e));
        }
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
        this.insertAt(this.currentTrack, this.index + offset, events, false);
    }

    /**
     * Adds channel messages for another port before the current event, like {@link insertBefore}.
     * They are wrapped in MIDI Port events by {@link insertOnPort}, which has the rules for joining wraps
     * and for the track's start tick. The cursor only inserts around the current event, never inside an earlier wrap.
     * The setup for a cleared system goes in after the meta events at its tick,
     * so it can land inside a wrap there. That's fine too because it only has global parameters.
     * Joining removes the closing MIDI Port event of the previous wrap, an event the walk wrote before.
     * We allow this one edit behind the walk because it only joins the editor's own wraps.
     * The MIDI Port events of a wrap are not passed to `onOutput`, so a join never takes back an event it passed.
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
                // Only the wrap's messages carry a port, the MIDI Port events around them don't
                this.insertAt(
                    track,
                    index,
                    inserted,
                    insertedPort === undefined,
                    insertedPort
                );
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
        this.insertAt(this.currentTrack, this.index + 1, events, false);
    }

    /**
     * Adds events among the ones written for the current event IN ORDER they are in the array,
     * from {@link groupStart} to right after the last one.
     * The events may hold MIDI Port events of their own (a setup with a wrap for another port).
     * Like the wrap of {@link insertBeforeOnPort}, those are not passed to `onOutput`,
     * and the messages are passed with the port they are on.
     * @param index The index the first event goes to.
     * @param port The port of the track at the index, which can be a wrapped port.
     * @param events The events to insert.
     * @throws Error if the index is outside the current event's events.
     */
    public insertInGroup(
        index: number,
        port: number,
        ...events: MIDIMessage[]
    ) {
        if (index < this.currentGroupStart || index > this.index + 1)
            throw new Error(
                "Events can only be inserted among the current event's events."
            );
        for (const e of events) {
            const eventPort = PortTracker.portOf(e);
            if (eventPort !== undefined) port = eventPort;
            this.insertAt(
                this.currentTrack,
                index++,
                [e],
                eventPort !== undefined,
                port
            );
        }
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
        this.current = e;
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
        // An earlier event of the track (like a join's old restore) moves the group back too
        if (track === this.currentTrack && index < this.currentGroupStart)
            this.currentGroupStart--;
    }

    /**
     * Inserts the events at an index of a track IN ORDER they are in the array.
     * Events inserted up to the next event of the track are not visited.
     * @param track The track to insert into.
     * @param index The index the first event goes to.
     * @param events The events to insert.
     * @param silent If the events are left out of `onOutput` (the MIDI Port events of a port wrap).
     * @param port The port the events are for, if not the track's current one.
     */
    private insertAt(
        track: number,
        index: number,
        events: MIDIMessage[],
        silent: boolean,
        port?: number
    ) {
        for (const item of events) {
            this.midi.tracks[track].addEvents(index, item);
            // Move the loop past it, so it is not visited
            if (index <= this.nextIndex(track)) this.eventIndexes[track]++;
            index++;
            if (!silent) this.inserted.set(item, port);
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
