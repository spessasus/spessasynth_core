// Assertion tests for event listeners that pause, seek or change the song in the middle of a tick.
import { describe, expect, test } from "vitest";
import {
    type MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    SpessaLog,
    type SpessaSynthSequencer
} from "../../src";
import { addMarker, addNote, midiFile } from "../utils/midi_file";
import {
    controllerOf,
    makeSequencer,
    playFor,
    renderFor
} from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

const { mainVolume } = MIDIControllers;

// The marker is where the listener does something, at 0.1 s
const songWithMarker = (build?: (m: MIDIBuilder) => void) =>
    midiFile([0], (m) => {
        addNote(m, 0, 4000, 1, 0);
        addMarker(m, 100, 1, "now");
        build?.(m);
    });

function onMarker(seq: SpessaSynthSequencer, listener: () => unknown) {
    seq.onEventCall = (e) => {
        if (
            e.type === "metaEvent" &&
            e.data.event.statusByte === MIDIMessageTypes.marker
        )
            listener();
    };
}

// Lets 0.3 seconds pass first, so everything up to there comes in one tick
function playInOneTick(seq: SpessaSynthSequencer) {
    seq.play();
    renderFor(seq.synth, 0.3);
    seq.processTick();
}

describe("a listener that pauses", () => {
    test("stops the rest of the tick", () => {
        const midi = songWithMarker((m) => {
            m.controllerChange(100, 1, 0, mainVolume, 20);
            m.controllerChange(101, 1, 0, mainVolume, 30);
        });
        const seq = makeSequencer(midi);
        onMarker(seq, () => seq.pause());
        playInOneTick(seq);
        expect(seq.paused).toBe(true);
        expect(controllerOf(seq, 0, mainVolume)).toBe(100);
    });

    test("doesn't change the times of the events after it", () => {
        const midi = songWithMarker((m) =>
            m.controllerChange(480, 1, 0, mainVolume, 30)
        );
        const seq = makeSequencer(midi);
        onMarker(seq, () => seq.pause());
        seq.play();
        playFor(seq, 0.3);
        expect(seq.paused).toBe(true);
        seq.play();
        playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 30);
        expect(seq.currentTime).toBeNear(0.5, 0.01);
    });

    test("stays on its song when it pauses on the last event", () => {
        const midi = midiFile([0], (m) => {
            m.noteOn(0, 1, 0, 60, 100);
            addMarker(m, 240, 1, "now");
            m.noteOff(240, 1, 0, 60);
        });
        const seq = makeSequencer(
            midi,
            midiFile([0], (m) => addNote(m, 0, 960, 1, 0))
        );
        onMarker(seq, () => seq.pause());
        seq.play();
        playFor(seq, 0.5);
        expect(seq.paused).toBe(true);
        expect(seq.songIndex).toBe(0);
    });
});

describe("a listener that seeks", () => {
    // The seek resets the volume, and the one at tick 50 would come again in the same tick
    test("stops the rest of the tick and goes on from the new time", () => {
        const midi = songWithMarker((m) =>
            m.controllerChange(50, 1, 0, mainVolume, 40)
        );
        const seq = makeSequencer(midi);
        let seeks = 0;
        onMarker(seq, () => {
            if (seeks++ === 0) seq.currentTime = 0;
        });
        playInOneTick(seq);
        expect(seeks).toBe(1);
        expect(controllerOf(seq, 0, mainVolume)).toBe(100);
        expect(seq.currentTime).toBe(0);
        playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 40);
        // Tick 50
        expect(seq.currentTime).toBeNear(0.052, 0.01);
    });

    // The volume at tick 960 is the next event before and after the seek
    test("keeps the times when the next event stays the same", () => {
        const midi = songWithMarker((m) =>
            m.controllerChange(960, 1, 0, mainVolume, 20)
        );
        const seq = makeSequencer(midi);
        let seeks = 0;
        onMarker(seq, () => {
            // The seek passes the marker and reports it again
            if (seeks++ === 0) seq.currentTime = midi.midiTicksToSeconds(200);
        });
        seq.play();
        playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 20);
        expect(seq.currentTime).toBeNear(1, 0.01);
    });

    // A tick that goes on after the seek would play the marker again and never end
    test("back to the start at every marker plays the marker once per round", () => {
        const seq = makeSequencer(songWithMarker());
        let markers = 0;
        onMarker(seq, () => {
            if (++markers < 20) seq.currentTime = 0;
        });
        seq.play();
        playFor(seq, 0.5);
        expect(markers).toBe(4);
    });
});

describe("a listener that changes the song", () => {
    const next = midiFile([0], (m) => {
        m.controllerChange(101, 1, 0, mainVolume, 90);
        addNote(m, 0, 4000, 1, 0);
    });
    for (const [name, change] of [
        ["with its index", (seq) => (seq.songIndex = 1)],
        [
            "with a new list",
            (seq) => {
                seq.loadNewSongList([next]);
            }
        ]
    ] satisfies [string, (seq: SpessaSynthSequencer) => unknown][])
        test(`${name} stops the rest of the tick, and the new song starts at 0`, () => {
            const midi = songWithMarker((m) =>
                m.controllerChange(101, 1, 0, mainVolume, 20)
            );
            const seq = makeSequencer(midi, next);
            onMarker(seq, () => change(seq));
            playInOneTick(seq);
            expect(seq.midiData).toBe(next);
            expect(controllerOf(seq, 0, mainVolume)).toBe(100);
            playFor(seq, 2, () => controllerOf(seq, 0, mainVolume) === 90);
            expect(seq.currentTime).toBeNear(0.105, 0.01);
        });
});
