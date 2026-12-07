import {
    BasicSoundBank,
    MIDIBuilder,
    MIDIMessageTypes,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import { check, finish, makeBank, sineSample } from "./sfe/sfe_test_utils";

/*
 * Checks that a song whose embedded sound bank can't be loaded doesn't play.
 * Usage: tsx refused_song_test.ts
 */
SpessaLog.setLogLevel(false, false, false);

const createSong = (refusedBank: boolean) => {
    const song = new MIDIBuilder({ name: "Song", timeDivision: 480 });
    for (let i = 0; i < 32; i++) {
        song.noteOn(i * 480, 0, 0, 60, 100);
        song.noteOff(i * 480 + 240, 0, 0, 60);
    }
    song.flush();
    if (refusedBank) song.embeddedSoundBank = new ArrayBuffer(100);
    return song;
};

const synth = new SpessaSynthProcessor(44_100);
await synth.ready;
const seq = new SpessaSynthSequencer(synth);
const left = new Float32Array(128);
const right = new Float32Array(128);
const render = (quanta: number) => {
    for (let i = 0; i < quanta; i++) {
        seq.processTick();
        synth.process(left, right);
    }
};
const loadRefused = () => {
    try {
        seq.loadNewSongList([createSong(true)]);
        return false;
    } catch {
        return true;
    }
};

seq.loadNewSongList([createSong(false)]);
seq.play();
render(1000);
check(loadRefused(), "Loading a refused bank throws");
check(seq.midiData === undefined, "The refused song doesn't count as loaded");

// Apps call play right after loading
seq.pause();
seq.play();
check(seq.paused, "Play doesn't start the refused song");

seq.loadNewSongList([createSong(false)]);
seq.play();
render(100);
check(!seq.paused && seq.currentTime > 0.2, "The next song plays");

// A playlist reaches a song whose bank is refused
seq.loadNewSongList([createSong(false), createSong(true)]);
seq.loopCount = 0;
seq.play();
let errors = 0;
let quanta = 0;
while (!seq.isFinished && quanta < 20_000) {
    try {
        render(1);
    } catch {
        errors++;
    }
    quanta++;
}
check(errors === 1, "The playlist throws once at the refused song");
check(seq.isFinished && seq.paused, "The sequencer is finished and paused");
check(seq.currentTime === 0, "The time is 0, as there is no song");

// The bank loads, but the song fails after that
const failing = createSong(false);
failing.embeddedSoundBank = BasicSoundBank.getSampleSoundBankFile();
const failPreload = () => {
    throw new Error("Failed to preload");
};
failing.preloadSynth = failPreload;
try {
    seq.loadNewSongList([failing]);
} catch {
    // Expected
}
check(
    synth.soundBankManager.soundBankList.length === 0,
    "The bank of a refused song doesn't stay"
);

// A failed preload unloads the old song, like a refused bank
seq.loadNewSongList([createSong(false)]);
seq.play();
render(100);
const broken = createSong(false);
broken.preloadSynth = failPreload;
try {
    seq.loadNewSongList([broken]);
    check(false, "A failed preload throws");
} catch {
    // Expected
}
check(
    seq.midiData === undefined && seq.songs[0] === broken && seq.paused,
    "A failed preload leaves the new list without a loaded song"
);

// Songs are preloaded with the banks they play with
const embedded = createSong(false);
embedded.embeddedSoundBank = BasicSoundBank.getSampleSoundBankFile();
seq.loadNewSongList([embedded]);
let bankCount = -1;
const next = createSong(false);
next.preloadSynth = (s) => {
    bankCount = s.soundBankManager.soundBankList.length;
};
seq.loadNewSongList([next]);
check(
    bankCount === 0,
    "The embedded bank of the old song isn't used for preloading"
);

// A song with a duration of 0 stops the notes of the song before it
synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
const held = new MIDIBuilder({ name: "Held", timeDivision: 480 });
held.noteOn(0, 0, 0, 60, 100);
held.noteOff(480 * 60, 0, 0, 60);
held.flush();
seq.loadNewSongList([held]);
seq.play();
render(100);
check(synth.voiceCount > 0, "The held note plays");
const empty = new MIDIBuilder({ name: "Empty", timeDivision: 480 });
empty.flush();
check(empty.duration === 0, "The empty song has a duration of 0");
seq.loadNewSongList([empty]);
render(2000);
check(synth.voiceCount === 0, "The held note stops at the empty song");
check(seq.paused && seq.currentTime === 0, "The empty song doesn't play");

// An event listener loads a refused song in the middle of a tick
const marked = createSong(false);
marked.addEvent(960, 0, MIDIMessageTypes.marker, [0x41]);
// One more event at the same tick, so the tick goes on after the listener
marked.noteOn(960, 0, 1, 64, 100);
marked.noteOff(1200, 0, 1, 64);
marked.flush();
let listenerRan = false;
seq.onEventCall = (e) => {
    if (
        e.type !== "metaEvent" ||
        e.data.event.statusByte !== MIDIMessageTypes.marker ||
        listenerRan
    )
        return;
    listenerRan = true;
    loadRefused();
};
seq.loadNewSongList([marked]);
seq.play();
errors = 0;
for (let i = 0; i < 1000; i++) {
    try {
        render(1);
    } catch {
        errors++;
    }
}
seq.onEventCall = undefined;
check(listenerRan, "The listener loads the refused song");
check(
    errors === 0,
    "A refused song loaded by a listener doesn't break the tick"
);
check(
    seq.midiData === undefined && seq.paused,
    "The refused song from the listener isn't loaded"
);

// A presetListChange listener that throws doesn't keep the old notes playing
seq.loadNewSongList([held]);
seq.play();
render(100);
check(synth.voiceCount > 0, "The held note plays again");
synth.onEventCall = (e) => {
    if (e.type === "presetListChange") throw new Error("Listener error");
};
const withBank = createSong(false);
withBank.embeddedSoundBank = BasicSoundBank.getSampleSoundBankFile();
try {
    seq.loadNewSongList([withBank]);
    check(false, "The throwing listener makes the load throw");
} catch {
    // Expected
}
synth.onEventCall = undefined;
render(2000);
check(
    synth.voiceCount === 0,
    "The held note stops when a presetListChange listener throws"
);
check(
    seq.paused && seq.midiData === undefined,
    "The song isn't loaded when a presetListChange listener throws"
);
check(
    synth.soundBankManager.soundBankList.length === 1,
    "The embedded bank doesn't stay when a presetListChange listener throws"
);

finish("refused_song_test");
