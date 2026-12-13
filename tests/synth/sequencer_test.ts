import {
    BasicMIDI,
    MIDIBuilder,
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import {
    check,
    finish,
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample
} from "./sfe/sfe_test_utils";

/*
 * Checks the song list and playback state of the sequencer: empty song lists, songs with a duration of 0,
 * short songs, playing a finished song again, event listeners that seek, change the song or pause
 * in the middle of a tick, and the F5 port select.
 * Usage: tsx sequencer_test.ts
 */
SpessaLog.setLogLevel(false, false, false);

/**
 * A song with a note every `step` ticks. At 120 BPM, 960 ticks last a second.
 */
const createSong = (seconds: number, step = 480) => {
    const song = new MIDIBuilder({ name: "Song", timeDivision: 480 });
    for (let t = 0; t < seconds * 960; t += step) {
        song.noteOn(t, 0, 0, 60, 100);
        song.noteOff(t + step / 2, 0, 0, 60);
    }
    song.flush();
    return song;
};
const createEmptySong = () => {
    const song = new MIDIBuilder({ name: "Empty", timeDivision: 480 });
    song.flush();
    return song;
};
/**
 * A 4 second song with a marker at 2 seconds.
 */
const createMarkedSong = () => {
    const song = createSong(4, 60);
    song.addEvent(1920, 0, MIDIMessageTypes.marker, [0x41]);
    // One more note at the marker's tick, so the tick goes on after the listener
    song.noteOn(1920, 0, 1, 64, 100);
    song.noteOff(1980, 0, 1, 64);
    song.flush();
    return song;
};

const synth = new SpessaSynthProcessor(SAMPLE_RATE);
await synth.ready;
synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
const seq = new SpessaSynthSequencer(synth);

let songsEnded = 0;
let loopChanges = 0;
let lastSongList: unknown[] | undefined;
const songChanges = new Array<number>();
let markersInTick = 0;
let mostMarkersInTick = 0;
let onMarker: (() => unknown) | undefined;
seq.onEventCall = (e) => {
    if (e.type === "songEnded") songsEnded++;
    else if (e.type === "loopCountChange") loopChanges++;
    else if (e.type === "songListChange") lastSongList = e.data.newSongList;
    else if (e.type === "songChange") songChanges.push(e.data.songIndex);
    else if (
        e.type === "metaEvent" &&
        e.data.event.statusByte === MIDIMessageTypes.marker
    ) {
        markersInTick++;
        onMarker?.();
    }
};
let notesInTick = 0;
let mostNotesInTick = 0;
let noteOns = 0;
synth.onEventCall = (e) => {
    if (e.type !== "noteOn") {
        return;
    }

    notesInTick++;
    noteOns++;
};

const left = new Float32Array(QUANTUM);
const right = new Float32Array(QUANTUM);
/**
 * Renders the given time and returns how many ticks threw.
 */
const render = (seconds: number) => {
    let errors = 0;
    const quanta = Math.ceil((seconds * SAMPLE_RATE) / QUANTUM);
    for (let i = 0; i < quanta; i++) {
        notesInTick = 0;
        markersInTick = 0;
        try {
            seq.processTick();
        } catch {
            errors++;
        }
        mostNotesInTick = Math.max(mostNotesInTick, notesInTick);
        mostMarkersInTick = Math.max(mostMarkersInTick, markersInTick);
        synth.process(left, right);
    }
    return errors;
};

// An empty song list during playback
seq.loadNewSongList([createSong(1)]);
seq.play();
render(0.5);
seq.loadNewSongList([]);
check(render(2) === 0, "The ticks don't throw after an empty song list");
check(
    seq.midiData === undefined && seq.paused,
    "An empty song list leaves no song loaded"
);
check(
    lastSongList?.length === 0,
    `An empty song list is reported to the listeners (${lastSongList?.length})`
);

// Songs with a duration of 0 play like any other song, for 0 seconds
songChanges.length = 0;
seq.loadNewSongList([createSong(0.5), createEmptySong(), createSong(2)]);
seq.play();
render(1);
check(
    seq.songIndex === 2 && !seq.paused && seq.currentTime > 0.1,
    "The song list goes on past a song with a duration of 0"
);
check(
    songChanges.join(", ") === "0, 1, 2",
    `A song with a duration of 0 is loaded like any other (song changes ${songChanges.join(", ")})`
);
songChanges.length = 0;
seq.songIndex = 1;
render(0.1);
check(
    seq.songIndex === 2 && !seq.paused && songChanges.join(", ") === "1, 2",
    `Selecting a song with a duration of 0 goes on to the next song (song changes ${songChanges.join(", ")})`
);
// A song without any events, not even the end of a track, has nothing to seek through
songChanges.length = 0;
const songWithoutEvents = new BasicMIDI();
songWithoutEvents.flush();
seq.loadNewSongList([createSong(0.3), songWithoutEvents, createSong(1)]);
render(0.6);
check(
    seq.songIndex === 2 && !seq.paused && songChanges.join(", ") === "0, 1, 2",
    `A song without any events plays for 0 seconds too (song ${seq.songIndex}, song changes ${songChanges.join(", ")})`
);
// With one other song, the list repeats it like any list of several songs
songsEnded = 0;
songChanges.length = 0;
seq.loadNewSongList([createSong(0.3), createEmptySong()]);
render(1);
check(
    !seq.paused &&
        songsEnded === 0 &&
        songChanges.slice(0, 4).join(", ") === "0, 1, 0, 1",
    `A list of one song and one with a duration of 0 repeats the song (song changes ${songChanges.join(", ")})`
);

// Only a list of nothing but songs with a duration of 0 pauses, since it would change songs forever
songsEnded = 0;
seq.loadNewSongList([createEmptySong()]);
check(
    songsEnded === 1 && seq.paused && seq.isFinished && seq.currentTime === 0,
    "A single song with a duration of 0 ends at once"
);
seq.loadNewSongList([createSong(1)]);
seq.play();
render(0.1);
songsEnded = 0;
songChanges.length = 0;
seq.loadNewSongList([createEmptySong(), createEmptySong(), createEmptySong()]);
render(0.1);
check(
    songsEnded === 1 &&
        seq.paused &&
        seq.isFinished &&
        seq.currentTime === 0 &&
        songChanges.join(", ") === "0",
    `A list of only songs with a duration of 0 pauses at once (song changes ${songChanges.join(", ")})`
);
songChanges.length = 0;
seq.play();
render(0.1);
check(
    songsEnded === 1 &&
        seq.paused &&
        songChanges.length === 0 &&
        seq.songIndex === 0,
    `A list of only songs with a duration of 0 refuses to play (song changes ${songChanges.join(", ")})`
);
seq.songIndex = 1;
render(0.1);
check(
    seq.songIndex === 1 && seq.paused,
    `Selecting a song in a list of only songs with a duration of 0 loads it and stays paused (song ${seq.songIndex})`
);

// With autoNextSong off, every song ends like the only one in a list
seq.autoNextSong = false;
seq.loadNewSongList([createSong(0.3), createSong(1)]);
seq.play();
songsEnded = 0;
render(1);
check(
    seq.songIndex === 0 && seq.paused && seq.isFinished && songsEnded === 1,
    `With autoNextSong off, the sequencer stops at the end of the song (song ${seq.songIndex}, ended ${songsEnded})`
);
seq.play();
render(0.1);
check(
    seq.songIndex === 0 && !seq.paused && seq.currentTime < 0.3,
    "Playing again starts the same song over"
);
seq.loadNewSongList([createSong(1), createEmptySong(), createSong(1)]);
seq.play();
seq.songIndex = 2;
render(0.1);
songsEnded = 0;
seq.songIndex = 1;
render(0.1);
check(
    seq.songIndex === 1 && seq.paused && songsEnded === 1,
    `With autoNextSong off, going back to a song with a duration of 0 ends it and stays there (song ${seq.songIndex}, ended ${songsEnded})`
);
seq.autoNextSong = true;

// A listener that pauses on the last event keeps the sequencer at the end of that song
{
    const song = new MIDIBuilder({ name: "Song", timeDivision: 480 });
    song.noteOn(0, 0, 0, 60, 100);
    song.addEvent(240, 0, MIDIMessageTypes.marker, [0x41]);
    song.noteOff(240, 0, 0, 60);
    song.flush();
    seq.loadNewSongList([song, createSong(1)]);
    seq.play();
    onMarker = () => seq.pause();
    render(0.5);
    onMarker = undefined;
    check(
        seq.songIndex === 0 && seq.paused,
        `Pausing on the last event of a song stays on that song (song ${seq.songIndex})`
    );
}

// After a listener pauses, the events after it keep their times
{
    const song = new MIDIBuilder({ name: "Song", timeDivision: 480 });
    song.noteOn(0, 0, 0, 60, 100);
    song.noteOff(240, 0, 0, 60);
    // The marker is at 1 second and the next note at 2 seconds
    song.addEvent(960, 0, MIDIMessageTypes.marker, [0x41]);
    song.noteOn(1920, 0, 0, 62, 100);
    song.noteOff(2160, 0, 0, 62);
    song.flush();
    seq.loadNewSongList([song]);
    seq.play();
    onMarker = () => seq.pause();
    render(1.2);
    onMarker = undefined;
    noteOns = 0;
    seq.play();
    render(0.5);
    const early = noteOns;
    render(1);
    check(
        early === 0 && noteOns === 1,
        `After a pause in a listener, the next note plays at its time (notes before it ${early}, after ${noteOns})`
    );
}

// A short song doesn't change the loop count of the songs after it
seq.loopCount = 2;
loopChanges = 0;
seq.loadNewSongList([createSong(0.1, 60), createSong(1)]);
check(seq.loopCount === 2, "Loading a short song keeps the loop count");
seq.play();
render(0.5);
check(
    seq.songIndex === 1 && loopChanges === 0,
    "The short song plays once without looping"
);
render(3);
check(
    loopChanges === 2 && seq.loopCount === 0,
    "The song after the short one loops"
);
seq.loopCount = 0;

// Playing a finished song again
seq.loadNewSongList([createSong(0.5)]);
seq.play();
render(1);
check(seq.isFinished && seq.paused, "The song finishes");
seq.play();
check(
    !seq.isFinished && !seq.paused,
    "Playing the finished song again clears isFinished"
);

// A listener seeks once
let seeks = 0;
onMarker = () => {
    if (seeks++ === 0) seq.currentTime = 0;
};
seq.loadNewSongList([createMarkedSong()]);
seq.play();
mostNotesInTick = 0;
render(3);
check(seeks === 1, "The listener seeks");
check(
    mostNotesInTick <= 1,
    "A seek from a listener doesn't replay notes at once"
);
check(
    Math.abs(seq.currentTime - 1) < 0.01,
    "The playback goes on from the time of the listener's seek"
);

// A listener seeks at every marker. It would hang if the tick went on after the seek
onMarker = () => {
    // Stops a tick that went on after the seek from looping forever
    if (markersInTick < 20) seq.currentTime = 0;
};
seq.loadNewSongList([createMarkedSong()]);
seq.play();
mostMarkersInTick = 0;
render(5);
check(mostMarkersInTick === 1, "A tick ends at a seek from a listener");

// A listener loads another song
let changed = false;
onMarker = () => {
    if (changed) return;
    changed = true;
    seq.loadNewSongList([createSong(4, 60)]);
};
seq.loadNewSongList([createMarkedSong()]);
seq.play();
mostNotesInTick = 0;
render(3);
check(changed, "The listener loads another song");
check(
    mostNotesInTick <= 1,
    "A song loaded by a listener doesn't play its notes at once"
);
check(
    Math.abs(seq.currentTime - 1) < 0.01,
    "The new song plays from its start"
);

// A listener pauses
onMarker = () => seq.pause();
seq.loadNewSongList([createMarkedSong()]);
seq.play();
render(3);
check(seq.paused, "The listener pauses");
check(
    synth.voiceCount === 0,
    "The notes after the listener's pause don't play"
);
onMarker = undefined;

// The F5 port select (sent by Falcosoft MIDI Player) moves only the live input (processMessage).
// The sequencer's channels already include their port, so it never moves them
const afterPortSelect = (action: () => unknown) => {
    try {
        seq.loadNewSongList([createSong(2)]);
        seq.play();
        render(0.1);
        synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
        action();
        return undefined;
    } catch (error) {
        return error;
    }
};
check(
    afterPortSelect(() => seq.pause()) === undefined,
    "Pausing after a port select doesn't throw"
);
const refused = createSong(1);
refused.embeddedSoundBank = new ArrayBuffer(100);
const refusedError = afterPortSelect(() => seq.loadNewSongList([refused]));
check(
    refusedError instanceof Error && !(refusedError instanceof TypeError),
    "A refused bank after a port select throws only the refusal"
);
check(
    afterPortSelect(() => seq.loadNewSongList([createEmptySong()])) ===
        undefined,
    "A song with a duration of 0 after a port select doesn't throw"
);
check(
    afterPortSelect(() => seq.loadNewSongList([createSong(1)])) === undefined,
    "Loading a song after a port select doesn't throw"
);

const noteChannels = new Array<number>();
const onSynthEvent = synth.onEventCall;
synth.onEventCall = (e) => {
    if (e.type === "noteOn") noteChannels.push(e.data.channel);
    onSynthEvent?.(e);
};

// A live port select moves the live notes, resets keep it, and a direct call isn't live input
seq.pause();
noteChannels.length = 0;
synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
synth.processMessage([0x90, 60, 100]);
synth.reset();
synth.processMessage([0x91, 60, 100]);
synth.systemExclusive([0xf5, 0x03, 0xf7]);
synth.processMessage([0x92, 60, 100]);
synth.noteOn(3, 60, 100);
check(
    noteChannels.join(", ") === "16, 17, 18, 3",
    `Live notes after a port select play on 16, 17, 18, 3 (${noteChannels.join(", ")})`
);
synth.stopAll(true);

// A file's F5 port select is ignored, since the file already has its ports.
// The live port select above is still on and doesn't move the song either
{
    const song = createSong(2);
    song.addEvent(0, 0, MIDIMessageTypes.systemExclusive, [0xf5, 0x02, 0xf7]);
    song.addEvent(
        1440,
        0,
        MIDIMessageTypes.systemExclusive,
        [0xf5, 0x03, 0xf7]
    );
    song.flush();
    noteChannels.length = 0;
    seq.loadNewSongList([song]);
    seq.play();
    // The notes at 0.5 and 1 second come after the first port select
    const errors = render(1.2);
    let seekError: unknown;
    try {
        // Past the second port select
        seq.currentTime = 1.6;
    } catch (error) {
        seekError = error;
    }
    const errorsAfterSeek = render(0.3);
    check(
        errors === 0 && seekError === undefined && errorsAfterSeek === 0,
        `A song with port selects plays and seeks without errors (${errors}, ${String(seekError)}, ${errorsAfterSeek})`
    );
    const used = [...new Set(noteChannels)];
    check(
        used.length === 1 && used[0] === 0,
        `Its notes stay on the first port (channels ${used.join(", ")})`
    );
}
synth.onEventCall = onSynthEvent;

// A seek sends everything it keeps before every message that goes out at once.
// That keeps the order right for a part that receives another channel (Rx), which the seek's tracker doesn't follow.
// Part 2 receives channel 1, a part SysEx sets its bend range to 12, then an RPN on channel 1 sets 2: playback ends at 2
{
    const song = new MIDIBuilder({ name: "Rx order", timeDivision: 480 });
    song.tracks[0].pushEvents(
        MIDIUtils.reset(0, "gs"),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "rxChannel",
                value: 1,
                relative: true
            },
            { ticks: 10 }
        ),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                part: 2,
                parameter: "pitchWheelRange",
                value: 12
            },
            { ticks: 20 }
        ),
        ...MIDIUtils.fromAnalyzedMessage(
            {
                type: "Channel MIDI Param",
                channel: 1,
                parameter: "pitchWheelRange",
                value: 2
            },
            { ticks: 30 }
        )
    );
    song.noteOn(1920, 0, 0, 60, 100);
    song.noteOff(2400, 0, 0, 60);
    song.flush();
    const rxSynth = new SpessaSynthProcessor(SAMPLE_RATE);
    const rxSeq = new SpessaSynthSequencer(rxSynth);
    rxSeq.loadNewSongList([BasicMIDI.fromArrayBuffer(song.writeMIDI())]);
    rxSeq.pause();
    // The first note comes after the seek target
    rxSeq.skipToFirstNoteOn = false;
    rxSeq.currentTime = 1;
    const range = rxSynth.midiChannels[2].midiParameters.pitchWheelRange;
    check(
        range === 2,
        `A seek keeps the order for a part that receives another channel (bend range ${range})`
    );
}

// A reset leaves CC 84 in the controller table, so a seek gives the synth the CC 84 the file sent before it
{
    const song = new MIDIBuilder({
        name: "CC 84 and reset",
        timeDivision: 480
    });
    song.controllerChange(0, 0, 0, MIDIControllers.portamentoControl, 60);
    song.addEvent(
        10,
        0,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00])
    );
    song.controllerChange(960, 0, 0, MIDIControllers.portamentoControl, 72);
    song.noteOn(2880, 0, 0, 60, 100);
    song.noteOff(3360, 0, 0, 60);
    song.flush();
    const portaSynth = new SpessaSynthProcessor(SAMPLE_RATE);
    const portaSeq = new SpessaSynthSequencer(portaSynth);
    portaSeq.loadNewSongList([BasicMIDI.fromArrayBuffer(song.writeMIDI())]);
    portaSeq.pause();
    portaSeq.skipToFirstNoteOn = false;
    // After the second CC 84, then back before it
    portaSeq.currentTime = 1.5;
    portaSeq.currentTime = 0.5;
    const cc84 =
        portaSynth.midiChannels[0].midiControllers[
            MIDIControllers.portamentoControl
        ] >> 7;
    check(cc84 === 60, `A seek keeps the CC 84 a reset leaves (CC 84 ${cc84})`);
}

// A seek gives the synth everything it keeps before a reset: the synth may ignore the reset (another device ID),
// While the seek's tracker accepts every device ID. Playback keeps CC 7 = 40 here
{
    const song = new MIDIBuilder({
        name: "Other device ID",
        timeDivision: 480
    });
    song.controllerChange(0, 0, 0, MIDIControllers.mainVolume, 40);
    song.addEvent(
        10,
        0,
        MIDIMessageTypes.systemExclusive,
        MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00], 0x11)
    );
    song.noteOn(2880, 0, 0, 60, 100);
    song.noteOff(3360, 0, 0, 60);
    song.flush();
    const idSynth = new SpessaSynthProcessor(SAMPLE_RATE);
    idSynth.setSystemParameter("deviceID", 0x10);
    const idSeq = new SpessaSynthSequencer(idSynth);
    idSeq.loadNewSongList([BasicMIDI.fromArrayBuffer(song.writeMIDI())]);
    idSeq.pause();
    idSeq.skipToFirstNoteOn = false;
    idSeq.currentTime = 1;
    const volume =
        idSynth.midiChannels[0].midiControllers[MIDIControllers.mainVolume] >>
        7;
    check(
        volume === 40,
        `A seek keeps the values before a reset the synth ignores (volume ${volume})`
    );
}

finish("sequencer_test");
