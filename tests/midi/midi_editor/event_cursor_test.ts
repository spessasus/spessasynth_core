// Assertion tests for the MIDI editor's event cursor, without the editor.
// Usage: npx tsx tests/midi/midi_editor/event_cursor_test.ts
import { MIDIBuilder, MIDIMessage, MIDIMessageTypes } from "../../../src";
import { EventCursor } from "../../../src/midi/midi_tools/midi_editor/event_cursor";
import {
    insertOnPort,
    PortTracker,
    portEvent
} from "../../../src/midi/midi_tools/port_tracker";
import { checkEqual, finish } from "../../utils/check";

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
        track: number,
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
            edit(cursor, v, track, output);
        }
        cursor.finishStep();
    });
    return { visited, output, portEvents };
}

// 1. Inserted events land around the current one and are not visited
{
    const midi = newFile([0, 1, 2, 3]);
    const { visited, output } = run(midi, (cursor, v) => {
        if (v !== 1) return;
        cursor.insertBefore(marker(20, 100), marker(20, 101));
        cursor.insertAfter(marker(20, 102), marker(20, 103));
    });
    checkEqual(visited, [0, 1, 2, 3], "1. visited");
    checkEqual(values(midi), [0, 100, 101, 1, 102, 103, 2, 3], "1. order");
    // The cursor passes on every event in file order, the inserted ones and the file's own
    checkEqual(
        output.map(([v]) => v),
        [0, 100, 101, 1, 102, 103, 2, 3],
        "1. output"
    );
}

// 2. After deleting the current event, the cursor points at the event before it.
// A second delete does nothing, and inserting before goes where the deleted event was.
{
    const midi = newFile([0, 1, 2, 3]);
    let afterDelete: number | undefined;
    const { visited } = run(midi, (cursor, v) => {
        if (v !== 2) return;
        const index = cursor.index;
        cursor.deleteCurrent();
        cursor.deleteCurrent();
        afterDelete = value(midi.tracks[0].events[cursor.index]);
        checkEqual(cursor.deleted, true, "2. deleted flag");
        checkEqual(cursor.index, index - 1, "2. index moved back");
        cursor.insertBefore(marker(30, 100));
    });
    checkEqual(visited, [0, 1, 2, 3], "2. visited");
    checkEqual(afterDelete, 1, "2. points at the previous event");
    // One delete: the event before the deleted one stays
    checkEqual(values(midi), [0, 1, 100, 3], "2. order");
}

// 3. The events written for the current event start at groupStart and end at the index,
// Inserting among them puts the events there and they are not visited.
// An event inserted before the current one is passed on at once, nothing can go in before it after that
{
    const midi = newFile([0, 1, 2, 3]);
    const errors = new Array<string>();
    const { visited, output } = run(midi, (cursor, v) => {
        if (v !== 1) return;
        const start = cursor.groupStart;
        cursor.insertInGroup(cursor.groupStart, 0, marker(20, 102));
        cursor.insertBefore(marker(20, 100));
        cursor.insertAfter(marker(20, 101));
        checkEqual(cursor.groupStart, start, "3. group start stays");
        checkEqual(
            cursor.index,
            start + 3,
            "3. index at the last written event"
        );
        try {
            cursor.insertInGroup(cursor.groupStart, 0, marker(20, 104));
        } catch {
            errors.push("before a passed event");
        }
        cursor.insertInGroup(cursor.index + 1, 0, marker(20, 103));
        checkEqual(
            value(cursor.event),
            103,
            "3. still at the last written event"
        );
    });
    checkEqual(errors, ["before a passed event"], "3. throws");
    checkEqual(visited, [0, 1, 2, 3], "3. visited");
    checkEqual(values(midi), [0, 102, 100, 1, 101, 103, 2, 3], "3. order");
    // The events inserted among the group are passed on in file order too
    checkEqual(
        output.map(([v]) => v),
        [0, 102, 100, 1, 101, 103, 2, 3],
        "3. output"
    );
}

// 4. Nothing goes in before the current event's events. A deleted event with nothing written leaves
// An empty group, inserting there puts the events where it was
{
    const midi = newFile([0, 1, 2, 3]);
    const errors = new Array<string>();
    const { visited } = run(midi, (cursor, v) => {
        if (v !== 2) return;
        try {
            cursor.insertInGroup(cursor.groupStart - 1, 0, marker(30, 100));
        } catch {
            errors.push("before the group");
        }
        cursor.deleteCurrent();
        checkEqual(cursor.groupStart, cursor.index + 1, "4. empty group");
        cursor.insertInGroup(cursor.groupStart, 0, marker(30, 101));
    });
    checkEqual(errors, ["before the group"], "4. throws");
    checkEqual(visited, [0, 1, 2, 3], "4. visited");
    checkEqual(values(midi), [0, 1, 101, 3], "4. order");
}

// 5. Replacing the current event
{
    const midi = newFile([0, 1, 2]);
    const { visited } = run(midi, (cursor, v) => {
        if (v === 1) cursor.replaceCurrent(marker(20, 50));
    });
    checkEqual(visited, [0, 1, 2], "5. visited");
    checkEqual(values(midi), [0, 50, 2], "5. order");
}

// 6. Edits on one track do not move another track's position
{
    const midi = newFile([0, 1, 2], [10, 11, 12]);
    const { visited } = run(midi, (cursor, v) => {
        if (v === 0) cursor.insertAfter(marker(10, 100));
        else if (v === 11) cursor.deleteCurrent();
    });
    checkEqual(visited, [0, 10, 1, 11, 2, 12], "6. visited");
    checkEqual(values(midi, 0), [0, 100, 1, 2], "6. track 0");
    checkEqual(values(midi, 1), [10, 12], "6. track 1");
}

// 7. Each event starts fresh: not deleted
{
    const midi = newFile([0, 1]);
    const states = new Array<boolean>();
    run(midi, (cursor, v) => {
        states.push(cursor.deleted);
        if (v !== 0) return;
        cursor.deleteCurrent();
    });
    checkEqual(states, [false, false], "7. reset per event");
}

// 8. The current event can not be read or replaced after it was deleted
{
    const midi = newFile([0]);
    const errors = new Array<string>();
    run(midi, (cursor) => {
        cursor.deleteCurrent();
        try {
            void cursor.event;
        } catch {
            errors.push("event");
        }
        try {
            cursor.replaceCurrent(marker(10, 1));
        } catch {
            errors.push("replaceCurrent");
        }
    });
    checkEqual(errors, ["event", "replaceCurrent"], "8. throws");
}

// 9. A deleted event is not passed on, a replaced one is passed on as its replacement
{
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
    checkEqual(values(midi), [0, 100, 101, 102, 3], "9. order");
    checkEqual(
        output.map(([v]) => v),
        [0, 100, 101, 102, 3],
        "9. output"
    );
}

// 10. A port wrap passes on its messages with their port, without the wrap's MIDI Port events.
// A wrap that joins the one before takes its closing MIDI Port event away,
// So the cursor never passes that one on
{
    const midi = newFile([0, 1, 2, 3]);
    const isPort = (e: MIDIMessage) => PortTracker.portOf(e) !== undefined;
    const trackPorts = midi.tracks[0].events.filter((e) => isPort(e)).length;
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
    checkEqual(portEvents, filePorts, "10. no wrap port events");
    checkEqual(
        output,
        [
            [0, 0, undefined],
            [100, 0, 1],
            [101, 0, 1],
            [2, 0, undefined],
            [3, 0, undefined]
        ],
        "10. output"
    );
    // One wrap: the first message's closing MIDI Port event is gone
    const ports = midi.tracks[0].events.filter((e) => isPort(e)).length;
    checkEqual(ports, trackPorts + 2, "10. one wrap in the file");
}

// 11. Events with MIDI Port events of their own inserted inside a port wrap (a setup with a wrap for another port):
// Their MIDI Port events are not passed on, and the messages come with the port they are on
{
    const midi = newFile([0, 1, 2]);
    const isPort = (e: MIDIMessage) => PortTracker.portOf(e) !== undefined;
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
    checkEqual(portEvents, filePorts, "11. no inner port events");
    checkEqual(
        output,
        [
            [0, 0, undefined],
            [100, 0, 1],
            [101, 0, 2],
            [102, 0, 1],
            [2, 0, undefined]
        ],
        "11. output"
    );
}

// 12. An event written right after the passed event is passed on at once, like one written before it,
// So the next write after the event sees it. An event inserted for the end waits for finishStep, it comes after them
{
    const midi = newFile([0, 1, 2]);
    let passedAtOnce = new Array<number>();
    const { output } = run(midi, (cursor, v, track, passed) => {
        if (v !== 1) return;
        cursor.insertAfter(marker(20, 101));
        cursor.passEvent();
        cursor.insertForPart(cursor.afterIndex, [marker(20, 100)]);
        passedAtOnce = passed.filter(([, t]) => t === track).map(([p]) => p);
    });
    checkEqual(passedAtOnce, [0, 1, 100], "12. passed at once");
    checkEqual(values(midi), [0, 1, 100, 101, 2], "12. order");
    checkEqual(
        output.map(([v]) => v),
        [0, 1, 100, 101, 2],
        "12. output"
    );
}

// 13. A change writes at its own tick, which can be before the current event
{
    const midi = newFile([0, 1]);
    const ticks = new Array<number>();
    let thrown = "";
    let later = "";
    run(midi, (cursor, v) => {
        if (v !== 1) return;
        cursor.withTicks(15, () => {
            ticks.push(cursor.ticks);
        });
        ticks.push(cursor.ticks);
        try {
            cursor.withTicks(16, () => {
                throw new Error("stop");
            });
        } catch (error) {
            thrown = String(error);
        }
        ticks.push(cursor.ticks);
        try {
            cursor.withTicks(21, () => {
                ticks.push(-1);
            });
        } catch (error) {
            later = String(error);
        }
    });
    checkEqual(ticks, [15, 20, 20], "13. the ticks change only for the writes");
    checkEqual(thrown, "Error: stop", "13. an error in the writes gets out");
    checkEqual(
        later.includes("after the current event"),
        true,
        "13. a tick after the current event throws"
    );
}

finish("event_cursor_test");
