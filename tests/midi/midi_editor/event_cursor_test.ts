// Assertion tests for the MIDI editor's event cursor, without the editor.
import { expect, test } from "vitest";
import { MIDIBuilder, MIDIMessage, MIDIMessageTypes } from "../../../src";
import { EventCursor } from "../../../src/midi/midi_tools/midi_editor/event_cursor";
import {
    insertOnPort,
    PortTracker,
    portEvent
} from "../../../src/midi/midi_tools/port_tracker";

// Every test event is a volume CC, its value names it
const marker = (ticks: number, value: number) =>
    MIDIMessage.controllerChange(ticks, 0, 7, value);
const value = (e: MIDIMessage | undefined) =>
    e && (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        ? e.data[1]
        : undefined;

/**
 * A file with one track per list, a marker every 10 ticks.
 */
function newFile(...tracks: number[][]) {
    const midi = new MIDIBuilder({ name: "cursor", format: 1 });
    for (const [t, values] of tracks.entries()) {
        midi.addTrack(`track ${t}`);
        midi.tracks[t].pushEvents(
            ...values.map((v, i) => marker((i + 1) * 10, v))
        );
    }
    return midi;
}

/**
 * Puts messages for port 1 before the current event of track 0 (on port 0) in a port wrap, the way the editor's
 * placer does: through the cursor's insertForPart and removeForPart, joining the last wrap.
 */
function wrapBefore(
    midi: MIDIBuilder,
    cursor: EventCursor,
    ...events: MIDIMessage[]
) {
    const wrap = insertOnPort(
        midi.tracks[0].events,
        cursor.beforeIndex,
        1,
        0,
        events,
        cursor.lastWrap,
        (index, inserted, insertedPort) => {
            cursor.insertForPart(index, inserted, insertedPort);
        },
        (index) => {
            cursor.removeForPart(index);
        }
    );
    if (!wrap) throw new Error("The wrap can't go into the track.");
    cursor.lastWrap = wrap;
}

const values = (midi: MIDIBuilder, track = 0) =>
    midi.tracks[track].events
        .map((e) => value(e))
        .filter((v) => v !== undefined);

/**
 * Runs the cursor over the file, calling the edit for every marker with the events passed on so far.
 * @returns The visited marker values and the events the cursor passed on, in the order it passed them
 * (marker value, track, port, and the MIDI Port events counted apart).
 */
function run(
    midi: MIDIBuilder,
    edit: (
        cursor: EventCursor,
        v: number,
        output: readonly [number, number, number | undefined][]
    ) => void
) {
    const visited = new Array<number>();
    const output = new Array<[number, number, number | undefined]>();
    let portEvents = 0;
    const cursor = new EventCursor(midi, (e, track, port) => {
        const v = value(e);
        if (v === undefined) {
            if (PortTracker.portOf(e) !== undefined) portEvents++;
            return;
        }
        output.push([v, track, port]);
    });
    midi.iterate((e, track, eventIndexes) => {
        cursor.begin(track, eventIndexes);
        const v = value(e);
        if (v !== undefined) {
            visited.push(v);
            edit(cursor, v, output);
        }
        cursor.finishStep();
    });
    return { visited, output, portEvents };
}

// The marker values that the cursor passed on
const passed = (output: readonly (readonly [number, ...unknown[]])[]) =>
    output.map(([v]) => v);
const isPort = (e: MIDIMessage) => PortTracker.portOf(e) !== undefined;

test("inserted events land around the current one and are not visited", () => {
    const midi = newFile([0, 1, 2, 3]);
    const { visited, output } = run(midi, (cursor, v) => {
        if (v !== 1) return;
        cursor.insertBefore(marker(20, 100), marker(20, 101));
        cursor.insertAfter(marker(20, 102), marker(20, 103));
    });
    expect(visited).toEqual([0, 1, 2, 3]);
    expect(values(midi)).toEqual([0, 100, 101, 1, 102, 103, 2, 3]);
    // The cursor passes on every event in file order, the inserted ones and the file's own
    expect(passed(output)).toEqual([0, 100, 101, 1, 102, 103, 2, 3]);
});

// A second delete does nothing, and inserting before goes where the deleted event was
test("after deleting the current event, the cursor points at the event before it", () => {
    const midi = newFile([0, 1, 2, 3]);
    let afterDelete: number | undefined;
    const { visited } = run(midi, (cursor, v) => {
        if (v !== 2) return;
        const index = cursor.index;
        cursor.deleteCurrent();
        cursor.deleteCurrent();
        afterDelete = value(midi.tracks[0].events[cursor.index]);
        expect(cursor.deleted).toBe(true);
        expect(cursor.index).toBe(index - 1);
        cursor.insertBefore(marker(30, 100));
    });
    expect(visited).toEqual([0, 1, 2, 3]);
    expect(afterDelete).toBe(1);
    expect(values(midi)).toEqual([0, 1, 100, 3]);
});

// Events inserted among them go in there and are not visited.
// An event inserted before the current one is passed on at once, nothing can go in before it after that
test("the events written for the current event start at groupStart and end at the index", () => {
    const midi = newFile([0, 1, 2, 3]);
    const { visited, output } = run(midi, (cursor, v) => {
        if (v !== 1) return;
        const start = cursor.groupStart;
        cursor.insertInGroup(cursor.groupStart, 0, marker(20, 102));
        cursor.insertBefore(marker(20, 100));
        cursor.insertAfter(marker(20, 101));
        expect(cursor.groupStart).toBe(start);
        expect(cursor.index).toBe(start + 3);
        expect(() => {
            cursor.insertInGroup(cursor.groupStart, 0, marker(20, 104));
        }).toThrow("before an event that was already passed on");
        // An insert at the end of the group moves the index to it
        cursor.insertInGroup(cursor.index + 1, 0, marker(20, 103));
        expect(value(cursor.event)).toBe(103);
    });
    expect(visited).toEqual([0, 1, 2, 3]);
    expect(values(midi)).toEqual([0, 102, 100, 1, 101, 103, 2, 3]);
    expect(passed(output)).toEqual([0, 102, 100, 1, 101, 103, 2, 3]);
});

// A deleted event with nothing written leaves an empty group, inserting there puts the events where it was
test("nothing goes in before the current event's events", () => {
    const midi = newFile([0, 1, 2, 3]);
    const { visited } = run(midi, (cursor, v) => {
        if (v !== 2) return;
        expect(() => {
            cursor.insertInGroup(cursor.groupStart - 1, 0, marker(30, 100));
        }).toThrow("only be inserted among the current event's events");
        cursor.deleteCurrent();
        expect(cursor.groupStart).toBe(cursor.index + 1);
        cursor.insertInGroup(cursor.groupStart, 0, marker(30, 101));
    });
    expect(visited).toEqual([0, 1, 2, 3]);
    expect(values(midi)).toEqual([0, 1, 101, 3]);
});

test("a replacement takes the place of the current event", () => {
    const midi = newFile([0, 1, 2]);
    const { visited } = run(midi, (cursor, v) => {
        if (v === 1) cursor.replaceCurrent(marker(20, 50));
    });
    expect(visited).toEqual([0, 1, 2]);
    expect(values(midi)).toEqual([0, 50, 2]);
});

test("edits on one track do not move another track's position", () => {
    const midi = newFile([0, 1, 2], [10, 11, 12]);
    const { visited } = run(midi, (cursor, v) => {
        if (v === 0) cursor.insertAfter(marker(10, 100));
        else if (v === 11) cursor.deleteCurrent();
    });
    expect(visited).toEqual([0, 10, 1, 11, 2, 12]);
    expect(values(midi, 0)).toEqual([0, 100, 1, 2]);
    expect(values(midi, 1)).toEqual([10, 12]);
});

test("the next event doesn't count as deleted", () => {
    const midi = newFile([0, 1]);
    const states = new Array<boolean>();
    run(midi, (cursor, v) => {
        states.push(cursor.deleted);
        if (v !== 0) return;
        cursor.deleteCurrent();
    });
    expect(states).toEqual([false, false]);
});

test("the current event can not be read or replaced after it was deleted", () => {
    const midi = newFile([0]);
    const { visited } = run(midi, (cursor) => {
        cursor.deleteCurrent();
        expect(() => cursor.event).toThrow("deleted");
        expect(() => {
            cursor.replaceCurrent(marker(10, 1));
        }).toThrow("deleted");
    });
    expect(visited).toEqual([0]);
});

test("a deleted event is not passed on, a replaced one is passed on as its replacement", () => {
    const midi = newFile([0, 1, 2, 3]);
    const { output } = run(midi, (cursor, v) => {
        if (v === 1) {
            cursor.deleteCurrent();
            cursor.insertBefore(marker(20, 100));
            cursor.insertAfter(marker(20, 101));
        } else if (v === 2) {
            cursor.replaceCurrent(marker(30, 102));
        }
    });
    expect(values(midi)).toEqual([0, 100, 101, 102, 3]);
    expect(passed(output)).toEqual([0, 100, 101, 102, 3]);
});

// A wrap that joins the one before takes its closing MIDI Port event away, so the cursor never passes that one on
test("a port wrap passes on its messages with their port, without the wrap's MIDI Port events", () => {
    const midi = newFile([0, 1, 2, 3]);
    const portsOn0 = () =>
        midi.tracks[0].events.filter((e) => isPort(e)).length;
    const trackPorts = portsOn0();
    const filePorts = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => isPort(e)).length;
    const { output, portEvents } = run(midi, (cursor, v) => {
        if (v === 1) {
            cursor.deleteCurrent();
            wrapBefore(midi, cursor, marker(20, 100));
        } else if (v === 2) {
            wrapBefore(midi, cursor, marker(30, 101));
        }
    });
    // Only the file's own MIDI Port events come through
    expect(portEvents).toBe(filePorts);
    expect(output).toEqual([
        [0, 0, undefined],
        [100, 0, 1],
        [101, 0, 1],
        [2, 0, undefined],
        [3, 0, undefined]
    ]);
    // One wrap: the first message's closing MIDI Port event is gone
    expect(portsOn0()).toBe(trackPorts + 2);
});

// Such as a setup with a wrap for another port
test("events with MIDI Port events of their own go inside a port wrap, and come with the port they are on", () => {
    const midi = newFile([0, 1, 2]);
    const filePorts = midi.tracks
        .flatMap((t) => t.events)
        .filter((e) => isPort(e)).length;
    const { output, portEvents } = run(midi, (cursor, v) => {
        if (v !== 1) return;
        cursor.deleteCurrent();
        wrapBefore(midi, cursor, marker(20, 100));
        // Right after the wrapped message, inside the wrap
        const at = midi.tracks[0].events.findIndex((e) => value(e) === 100);
        cursor.insertInGroup(
            at + 1,
            1,
            portEvent(20, 2),
            marker(20, 101),
            portEvent(20, 1),
            marker(20, 102)
        );
    });
    expect(portEvents).toBe(filePorts);
    expect(output).toEqual([
        [0, 0, undefined],
        [100, 0, 1],
        [101, 0, 2],
        [102, 0, 1],
        [2, 0, undefined]
    ]);
});

// So the next write after the event sees it. An event inserted for the end waits for finishStep, it comes after them
test("an event written right after the passed event is passed on at once, like one written before it", () => {
    const midi = newFile([0, 1, 2]);
    let passedAtOnce = new Array<number>();
    const { output } = run(midi, (cursor, v, soFar) => {
        if (v !== 1) return;
        cursor.insertAfter(marker(20, 101));
        cursor.passEvent();
        cursor.insertForPart(cursor.afterIndex, [marker(20, 100)]);
        passedAtOnce = passed(soFar);
    });
    expect(passedAtOnce).toEqual([0, 1, 100]);
    expect(values(midi)).toEqual([0, 1, 100, 101, 2]);
    expect(passed(output)).toEqual([0, 1, 100, 101, 2]);
});

test("a change writes at its own tick, which can be before the current event", () => {
    const midi = newFile([0, 1]);
    const ticks = new Array<number>();
    run(midi, (cursor, v) => {
        if (v !== 1) return;
        cursor.withTicks(15, () => {
            ticks.push(cursor.ticks);
        });
        ticks.push(cursor.ticks);
        // An error in the writes gets out and leaves the ticks as they were
        expect(() => {
            cursor.withTicks(16, () => {
                throw new Error("stop");
            });
        }).toThrow("stop");
        ticks.push(cursor.ticks);
        expect(() => {
            cursor.withTicks(21, () => {
                ticks.push(-1);
            });
        }).toThrow("after the current event");
    });
    expect(ticks).toEqual([15, 20, 20]);
});
