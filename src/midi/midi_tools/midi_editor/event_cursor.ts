import { isNoteOn, type MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import { insertOnPort, PortTracker, type PortWrap } from "../port_tracker";
import type { LockUnit, UnitWrite } from "./lock_units";

/**
 * Where an insert goes relative to the current event: among the events before it (`before`), among the events
 * written right after it (`after`), or after everything written for it so far (`end`).
 */
type InsertPlace = "before" | "after" | "end";

/**
 * The editor's position in `BasicMIDI.iterate`, with the inserts and deletes around the current event.
 * The walk never edits behind itself: it deletes or replaces only the current event,
 * and inserts only among the events written for it (see {@link groupStart}), never before one it passed on.
 *
 * `iterate` owns the event index array. The current track's index points at the current event
 * and moves forward after the callback, the other tracks' indexes point at their next event.
 * So the cursor keeps the indexes in step with the edits:
 * - Inserted events are not visited, unless they land after the next event of their track.
 * - Deleting an event that was already visited (the current one included) moves the index back by one.
 *   After deleting the current event, the cursor points at the event before it.
 *
 * It also passes every event the walk leaves in the file to `onOutput`, in file order.
 * An event inserted before the current event is passed at once: it always lands right before the event,
 * after everything passed so far, so the rest of the step sees it.
 * {@link passEvent} passes the event as it ends up (nothing when deleted, its replacement when replaced).
 * The walk then writes what goes right after the event, each insert is passed at once the same way.
 * {@link finishStep} passes the rest (the events inserted for the end, see {@link insertAfter}).
 * @internal
 */
export class EventCursor {
    /**
     * The port and the closing MIDI Port event of the last port wrap, so the next one can join it.
     */
    public lastWrap?: PortWrap;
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
    private currentTicks = 0;
    private currentGroupStart = 0;
    /**
     * The index right after the current event, or right after the place it had when deleted.
     * The events before it are the ones inserted before the event and the event itself.
     */
    private eventEnd = 0;
    /**
     * The index right after the events written right after the current event (see {@link afterIndex}).
     */
    private afterEnd = 0;
    /**
     * The index of the next event to pass to `onOutput`.
     */
    private passFrom = 0;
    /**
     * If {@link passEvent} ran for the current event.
     */
    private eventPassed = false;
    /**
     * The events inserted for the current event that go to `onOutput`, with the port they are for
     * (undefined for the track's own port). The MIDI Port events of a port wrap are not in it.
     */
    private readonly inserted = new Map<MIDIMessage, number | undefined>();
    /**
     * The lock unit that the events written with one part's value are for (see {@link markFor}).
     */
    private readonly owners = new Map<MIDIMessage, UnitWrite>();
    /**
     * Per track, for {@link canWrap}: if it has a MIDI Port event, and how many note ons it has left.
     * Counted at the first question about the track, then kept up to date by the inserts and deletes.
     */
    private readonly wrapState = new Array<
        { hasPort: boolean; noteOns: number } | undefined
    >();
    /**
     * Called when the walk deletes the last note on of a track without MIDI Port events,
     * which can then take port wraps (see {@link canWrap}).
     */
    private readonly onWrapAllowed;

    /**
     * @param midi The file being edited.
     * @param onOutput Called with every event the walk leaves in the file, in file order, with its track,
     * the port it was put on in a port wrap (undefined for the track's own port), and the lock unit it was written
     * for (see {@link markFor}), undefined for the others.
     * The MIDI Port events of such a wrap are left out, because a joined wrap deletes the closing MIDI Port event
     * of the wrap before it, after an earlier step passed it on. The track is on its own port before and after
     * every wrap, the receiver has to put the message on its port itself.
     * @param onWrapAllowed Called when the walk deletes the last note on of a track without MIDI Port events.
     */
    public constructor(
        midi: BasicMIDI,
        onOutput: (
            e: MIDIMessage,
            track: number,
            port: number | undefined,
            owner: UnitWrite | undefined
        ) => unknown,
        onWrapAllowed: (track: number) => unknown = () => undefined
    ) {
        this.midi = midi;
        this.onOutput = onOutput;
        this.onWrapAllowed = onWrapAllowed;
    }

    /**
     * The index of the track of the current event.
     */
    public get track() {
        return this.currentTrack;
    }

    /**
     * The tick time of the current event, also after it was deleted.
     */
    public get ticks() {
        return this.currentTicks;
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
     * Where an event goes right before the current event (or the place it had when deleted).
     */
    public get beforeIndex() {
        // The event sits right before its end, a deleted one left its place there
        return this.currentDeleted ? this.eventEnd : this.eventEnd - 1;
    }

    /**
     * Where an event goes right after the current event as it ends up and the events written right after it
     * so far, before the events inserted after it in other ways (like a setup). Only after {@link passEvent}.
     */
    public get afterIndex() {
        return this.afterEnd;
    }

    /**
     * If {@link passEvent} ran for the current event, inserts then go after it.
     */
    public get passed() {
        return this.eventPassed;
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
        this.eventPassed = false;
        const start = eventIndexes[track];
        this.currentGroupStart = start;
        this.eventEnd = start + 1;
        this.afterEnd = start + 1;
        this.passFrom = start;
        this.current = this.midi.tracks[track].events[start];
        this.currentTicks = this.current.ticks;
        if (this.inserted.size > 0) this.inserted.clear();
        if (this.owners.size > 0) this.owners.clear();
    }

    /**
     * Passes the current event as it ends up to `onOutput` (unless deleted).
     * After that, inserts can only go after the event.
     */
    public passEvent() {
        this.pass(this.eventEnd);
        this.eventPassed = true;
    }

    /**
     * Passes the rest of the events written for the current event to `onOutput`, in file order
     * (all of them, without {@link passEvent}). Call it once the current event is handled.
     */
    public finishStep() {
        this.pass(this.index + 1);
        this.eventPassed = true;
    }

    /**
     * Adds the events before the current one IN ORDER they are in the array,
     * So the first event in the array will end up as the first one before the current event.
     * @param events The events to insert.
     */
    public insertBefore(...events: MIDIMessage[]) {
        this.insertAt(this.beforeIndex, events, false, "before");
    }

    /**
     * Marks events the step writes with one part's value (a lock, or the part's fine tune written again),
     * `onOutput` gets the part and the lock unit with them. Call it before inserting them.
     * @param part The part.
     * @param unit The lock unit they write.
     * @param events The events.
     */
    public markFor(part: number, unit: LockUnit, events: MIDIMessage[]) {
        const owner = { part, unit };
        for (const e of events) this.owners.set(e, owner);
    }

    /**
     * If MIDI Port events can go into a track, like `canInsertOnPort`, without scanning the track every time.
     * @param track The track.
     */
    public canWrap(track: number) {
        let state = this.wrapState[track];
        if (!state) {
            let noteOns = 0;
            let hasPort = false;
            const events = this.midi.tracks[track].events;
            for (const e of events) {
                if (PortTracker.portOf(e) !== undefined) hasPort = true;
                else if (isNoteOn(e)) noteOns++;
            }
            state = { hasPort, noteOns };
            this.wrapState[track] = state;
        }
        return state.hasPort || state.noteOns === 0;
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
        const wrap = insertOnPort(
            this.midi.tracks[this.currentTrack].events,
            this.beforeIndex,
            port,
            trackPort,
            events,
            this.lastWrap,
            (index, inserted, insertedPort) => {
                this.insertForPart(index, inserted, insertedPort);
            },
            (index) => {
                this.removeForPart(index);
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
        this.insertAt(this.index + 1, events, false, "end");
    }

    /**
     * Adds events among the ones written for the current event IN ORDER they are in the array,
     * from {@link groupStart} to right after the last one, but not before an event already passed to `onOutput`.
     * The events may hold MIDI Port events of their own (a setup with a wrap for another port).
     * Like the wrap of {@link insertBeforeOnPort}, those are not passed to `onOutput`,
     * and the messages are passed with the port they are on.
     * @param index The index the first event goes to.
     * @param port The port of the track at the index, which can be a wrapped port.
     * @param events The events to insert.
     * @throws Error if the index is outside the current event's events or before an event passed on.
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
            this.insertAt(index++, [e], eventPort !== undefined, "end", port);
        }
    }

    /**
     * Inserts events for `placeForPart`, right before the current event or, after {@link passEvent},
     * among the events written right after it. MIDI Port events (of a port wrap) are not passed to `onOutput`.
     * @param index The index the first event goes to, around the current event.
     * @param events The events.
     * @param port The port the events are for when they sit in a port wrap, undefined for the track's port.
     */
    public insertForPart(index: number, events: MIDIMessage[], port?: number) {
        const place = this.eventPassed ? "after" : "before";
        for (const e of events)
            this.insertAt(
                index++,
                [e],
                PortTracker.portOf(e) !== undefined,
                place,
                port
            );
    }

    /**
     * Deletes an event for `placeForPart`: only the closing MIDI Port event of the last port wrap,
     * right before the insert point, when the next wrap joins it.
     * @param index The index of the event.
     */
    public removeForPart(index: number) {
        this.removeAt(this.currentTrack, index);
    }

    /**
     * Deletes the current event, once.
     */
    public deleteCurrent() {
        if (this.currentDeleted) return;
        this.currentDeleted = true;
        const state = this.wrapState[this.currentTrack];
        if (
            state &&
            isNoteOn(
                this.midi.tracks[this.currentTrack].events[this.eventEnd - 1]
            ) &&
            --state.noteOns === 0 &&
            !state.hasPort
        )
            this.onWrapAllowed(this.currentTrack);
        this.removeAt(this.currentTrack, this.eventEnd - 1);
    }

    /**
     * Replaces the current event in place.
     * @param e The new event.
     * @throws Error if the current event was deleted.
     */
    public replaceCurrent(e: MIDIMessage) {
        if (this.currentDeleted)
            throw new Error("The current event was deleted.");
        this.midi.tracks[this.currentTrack].events[this.eventEnd - 1] = e;
        this.current = e;
    }

    /**
     * Passes the not yet passed events written for the current event before an index to `onOutput`.
     * @param end The index to stop at.
     */
    private pass(end: number) {
        const track = this.currentTrack;
        const events = this.midi.tracks[track].events;
        for (let i = this.passFrom; i < end; i++) {
            const e = events[i];
            if (e === this.current)
                this.onOutput(e, track, undefined, undefined);
            else if (this.inserted.has(e))
                this.onOutput(
                    e,
                    track,
                    this.inserted.get(e),
                    this.owners.get(e)
                );
        }
        if (end > this.passFrom) this.passFrom = end;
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
        if (track !== this.currentTrack) return;
        // An earlier event of the track (like a join's old restore) moves the group back too
        if (index < this.currentGroupStart) this.currentGroupStart--;
        if (index < this.eventEnd) this.eventEnd--;
        if (index < this.afterEnd) this.afterEnd--;
        if (index < this.passFrom) this.passFrom--;
    }

    /**
     * Inserts events into the current track IN ORDER they are in the array.
     * Events inserted up to the next event of the track are not visited.
     * @param index The index the first event goes to.
     * @param events The events to insert.
     * @param silent If the events are left out of `onOutput` (the MIDI Port events of a port wrap).
     * @param place Where the events go relative to the current event, for an index right at the event's end.
     * @param port The port the events are for, if not the track's current one.
     */
    private insertAt(
        index: number,
        events: MIDIMessage[],
        silent: boolean,
        place: InsertPlace,
        port?: number
    ) {
        const track = this.currentTrack;
        if (index < this.passFrom) {
            // The output tracker already has what follows, only the MIDI Port events of a wrap may be in between
            const trackEvents = this.midi.tracks[track].events;
            for (let i = index; i < this.passFrom; i++) {
                const e = trackEvents[i];
                if (e === this.current || this.inserted.has(e))
                    throw new Error(
                        "Events can not go in before an event that was already passed on."
                    );
            }
            this.passFrom = index;
        }
        for (const item of events) {
            this.midi.tracks[track].addEvents(index, item);
            const state = this.wrapState[track];
            if (state && PortTracker.portOf(item) !== undefined)
                state.hasPort = true;
            // Move the loop past it, so it is not visited
            if (index <= this.nextIndex(track)) this.eventIndexes[track]++;
            if (
                index < this.eventEnd ||
                (index === this.eventEnd && place === "before")
            )
                this.eventEnd++;
            if (
                index < this.afterEnd ||
                (index === this.afterEnd && place !== "end")
            )
                this.afterEnd++;
            index++;
            if (!silent) this.inserted.set(item, port);
        }
        // Everything before the current event is final, the output tracker gets it now.
        // So is everything written right after the passed event, the events inserted for the end come after it
        if (!this.eventPassed) this.pass(this.beforeIndex);
        else if (place === "after") this.pass(this.afterEnd);
    }

    /**
     * The index of the next event `iterate` visits on a track.
     * @param track The track.
     */
    private nextIndex(track: number) {
        return this.eventIndexes[track] + (track === this.currentTrack ? 1 : 0);
    }
}
