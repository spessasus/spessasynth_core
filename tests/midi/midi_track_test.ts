import { expect, test } from "vitest";
import { MIDIMessage, MIDIMessageTypes, MIDITrack } from "../../src";

// More than V8 takes as call arguments with its default stack
const EVENT_COUNT = 400_000;

const eventsFrom = (ticks: number, count: number) =>
    Array.from(
        { length: count },
        (_, i) =>
            new MIDIMessage(
                ticks + i,
                MIDIMessageTypes.controllerChange,
                new Uint8Array([7, 100])
            )
    );

const ticksOf = (track: MIDITrack) => track.events.map((e) => e.ticks);

test("pushEvents adds the list at the end", () => {
    const track = new MIDITrack();
    track.pushEvents(eventsFrom(0, 2));
    track.pushEvents(eventsFrom(10, 2));
    expect(ticksOf(track)).toEqual([0, 1, 10, 11]);
});

test("addEvents adds the list at the index", () => {
    const track = new MIDITrack();
    track.pushEvents(eventsFrom(0, 3));
    track.addEvents(1, eventsFrom(10, 2));
    expect(ticksOf(track)).toEqual([0, 10, 11, 1, 2]);
});

test("both take a very long list", () => {
    const track = new MIDITrack();
    track.pushEvents(eventsFrom(0, EVENT_COUNT));
    track.addEvents(1, eventsFrom(EVENT_COUNT, EVENT_COUNT));
    expect(track.events).toHaveLength(2 * EVENT_COUNT);
    expect(track.events[1].ticks).toBe(EVENT_COUNT);
    expect(track.events[EVENT_COUNT + 1].ticks).toBe(1);
});
