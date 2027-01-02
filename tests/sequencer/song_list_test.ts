// Assertion tests for the song list of the sequencer and what happens at the end of a song.
import { afterEach, describe, expect, test, vi } from "vitest";
import { BasicMIDI, SpessaLog, type SpessaSynthSequencer } from "../../src";
import { makeBank, sineSample } from "../utils/render_bank";
import { addNote, midiFile } from "../utils/midi_file";
import { makeSequencer, playFor, renderFor } from "../utils/run_sequencer";

SpessaLog.setLogLevel(false, false, false);

afterEach(() => {
    vi.restoreAllMocks();
});

// 960 ticks last a second
const songOf = (seconds: number) =>
    midiFile([0], (m) => addNote(m, 0, seconds * 960, 1, 0));
const emptySong = () => midiFile([0]);

// Loads a list while another song plays, the events are those of the new list
function loadAndListen(
    songs: BasicMIDI[],
    setUp?: (seq: SpessaSynthSequencer) => void
) {
    const seq = makeSequencer(songOf(1));
    setUp?.(seq);
    seq.play();
    playFor(seq, 0.1);
    const events = new Array<string>();
    seq.onEventCall = (e) => {
        switch (e.type) {
            case "songListChange": {
                events.push(`list of ${e.data.newSongList.length}`);
                break;
            }
            case "songChange": {
                events.push(`song ${e.data.songIndex}`);
                break;
            }
            case "songEnded": {
                events.push("ended");
                break;
            }
            case "loopCountChange": {
                events.push(`${e.data.newCount} loops left`);
            }
        }
    };
    seq.loadNewSongList(songs);
    return { seq, events };
}

test("an empty song list unloads the song and pauses", () => {
    const { seq, events } = loadAndListen([]);
    playFor(seq, 0.5);
    expect(events).toEqual(["list of 0"]);
    expect(seq.midiData).toBeUndefined();
    expect(seq.paused).toBe(true);
});

test("shuffle mode plays every song once, in another order", () => {
    // It always takes the middle one of the songs that are left
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const seq = makeSequencer();
    seq.shuffleMode = true;
    seq.loadNewSongList([songOf(1), songOf(2), songOf(3)]);
    const durations = [0, 1, 2].map((index) => {
        seq.songIndex = index;
        return seq.midiData?.duration;
    });
    expect(durations).toEqual([2, 3, 1]);
});

describe("a song with a duration of 0", () => {
    // A song without any events, not even the end of a track, has nothing to seek through
    const withoutEvents = new BasicMIDI();
    withoutEvents.flush();

    for (const [name, song] of [
        ["without notes", emptySong()],
        ["without events", withoutEvents]
    ] as const)
        test(`${name} plays like any other in a list, for 0 seconds`, () => {
            const { seq, events } = loadAndListen([
                songOf(0.5),
                song,
                songOf(1)
            ]);
            playFor(seq, 0.7);
            expect(events).toEqual(["list of 3", "song 0", "song 1", "song 2"]);
            expect(seq.paused).toBe(false);
            expect(seq.currentTime).toBeNear(0.2, 0.01);
        });

    test("goes on to the next song when it is selected", () => {
        const { seq, events } = loadAndListen([
            songOf(0.5),
            emptySong(),
            songOf(1)
        ]);
        seq.songIndex = 1;
        playFor(seq, 0.1);
        expect(events).toEqual(["list of 3", "song 0", "song 1", "song 2"]);
        expect(seq.paused).toBe(false);
    });

    test("with one other song repeats that one", () => {
        const { seq, events } = loadAndListen([songOf(0.3), emptySong()]);
        playFor(seq, 0.7);
        expect(events).toEqual([
            "list of 2",
            "song 0",
            "song 1",
            "song 0",
            "song 1",
            "song 0"
        ]);
        expect(seq.paused).toBe(false);
    });

    test("stops the notes of the song before it", () => {
        const seq = makeSequencer(songOf(60));
        seq.synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
        seq.play();
        playFor(seq, 0.1);
        expect(seq.synth.voiceCount).toBe(1);
        seq.loadNewSongList([midiFile([0])]);
        renderFor(seq.synth, 0.3);
        expect(seq.synth.voiceCount).toBe(0);
    });

    test("on its own ends at once", () => {
        const { seq, events } = loadAndListen([emptySong()]);
        expect(events).toEqual(["list of 1", "song 0", "ended"]);
        expect(seq.paused).toBe(true);
        expect(seq.isFinished).toBe(true);
        expect(seq.currentTime).toBe(0);
    });

    // It would change songs forever
    describe("in a list of nothing but such songs", () => {
        const songs = [emptySong(), emptySong(), emptySong()];

        test("ends at once and refuses to play", () => {
            const { seq, events } = loadAndListen(songs);
            seq.play();
            playFor(seq, 0.1);
            expect(events).toEqual(["list of 3", "song 0", "ended"]);
            expect(seq.paused).toBe(true);
            expect(seq.isFinished).toBe(true);
            expect(seq.currentTime).toBe(0);
        });

        test("loads when it is selected and stays paused", () => {
            const { seq, events } = loadAndListen(songs);
            seq.songIndex = 1;
            playFor(seq, 0.1);
            expect(events).toEqual(["list of 3", "song 0", "ended", "song 1"]);
            expect(seq.paused).toBe(true);
        });
    });
});

describe("with autoNextSong off", () => {
    const load = (songs: BasicMIDI[]) =>
        loadAndListen(songs, (seq) => {
            seq.autoNextSong = false;
        });

    test("every song ends like the only one, and play starts it over", () => {
        const { seq, events } = load([songOf(0.3), songOf(1)]);
        playFor(seq, 1);
        expect(events).toEqual(["list of 2", "song 0", "ended"]);
        expect(seq.paused).toBe(true);
        expect(seq.isFinished).toBe(true);
        seq.play();
        playFor(seq, 0.1);
        expect(seq.paused).toBe(false);
        expect(seq.isFinished).toBe(false);
        expect(seq.songIndex).toBe(0);
        expect(seq.currentTime).toBeNear(0.1, 0.01);
    });

    test("a song with a duration of 0 ends and stays when it is selected", () => {
        const { seq, events } = load([songOf(1), emptySong(), songOf(1)]);
        seq.songIndex = 2;
        playFor(seq, 0.1);
        seq.songIndex = 1;
        playFor(seq, 0.1);
        expect(events).toEqual([
            "list of 3",
            "song 0",
            "song 2",
            "song 1",
            "ended"
        ]);
        expect(seq.paused).toBe(true);
    });
});

// Songs of 0.2 seconds or less don't loop
test("a short song plays once and leaves the loop count for the next song", () => {
    const { seq, events } = loadAndListen([songOf(0.1), songOf(1)], (s) => {
        s.loopCount = 2;
    });
    playFor(seq, 0.5);
    expect(events).toEqual(["list of 2", "song 0", "song 1"]);
    playFor(seq, 2);
    expect(events).toEqual([
        "list of 2",
        "song 0",
        "song 1",
        "1 loops left",
        "0 loops left"
    ]);
});

test("an edit that shortens the playing song ends it without errors", () => {
    const midi = midiFile([0], (m) => {
        for (let i = 0; i < 8; i++) addNote(m, i * 480, i * 480 + 240, 1, 0);
    });
    const { seq, events } = loadAndListen([midi]);
    playFor(seq, 1.2);
    // Keeps the first two notes and the end of the track
    const track = midi.tracks[1];
    for (let i = track.events.length - 2; track.events[i].ticks > 720; i--)
        track.deleteEvent(i);
    midi.flush();
    playFor(seq, 0.1);
    expect(events).toEqual(["list of 1", "song 0", "ended"]);
});
