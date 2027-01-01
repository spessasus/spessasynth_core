import {
    MIDIBuilder,
    MIDIMessageTypes,
    MIDIUtils,
    SongLoader
} from "../../src";

export const GM_ON = [...MIDIUtils.reset(0, "gm").data];
export const GM2_ON = [...MIDIUtils.reset(0, "gm2").data];
export const GS_RESET = [...MIDIUtils.reset(0, "gs").data];
export const XG_ON = [...MIDIUtils.reset(0, "xg").data];

/**
 * Makes a format 1 MIDI file and reads it back.
 * @param ports The file gets a track for each of these ports, the first one is track 1 (after the conductor track).
 * @param build Adds the events.
 * @param initialTempo The tempo in BPM.
 */
export function midiFile(
    ports: number[],
    build?: (m: MIDIBuilder) => void,
    initialTempo = 120
) {
    const m = new MIDIBuilder({ name: "test", format: 1, initialTempo });
    for (const port of ports) m.addTrack(`port ${port}`, port);
    build?.(m);
    m.flush();
    return SongLoader.fromArrayBuffer(m.writeMIDI());
}

/**
 * Adds a note on with velocity 100 and its note off.
 */
export function addNote(
    m: MIDIBuilder,
    start: number,
    end: number,
    track: number,
    channel: number,
    key = 60
) {
    m.noteOn(start, track, channel, key, 100);
    m.noteOff(end, track, channel, key);
}

/**
 * Adds a marker, `loopStart` and `loopEnd` set the loop.
 */
export function addMarker(
    m: MIDIBuilder,
    ticks: number,
    track: number,
    text: string
) {
    m.addEvent(
        ticks,
        track,
        MIDIMessageTypes.marker,
        Array.from(text, (c) => c.charCodeAt(0))
    );
}

/**
 * Adds a MIDI Port event, the events of the track after it are for that port.
 */
export function addPort(
    m: MIDIBuilder,
    ticks: number,
    track: number,
    port: number
) {
    m.addEvent(ticks, track, MIDIMessageTypes.midiPort, [port]);
}

/**
 * Takes the MIDI Port events out of a track.
 */
export function dropPortEvents(m: MIDIBuilder, track: number) {
    const { events } = m.tracks[track];
    for (let i = events.length - 1; i >= 0; i--)
        if (events[i].statusByte === MIDIMessageTypes.midiPort)
            m.tracks[track].deleteEvent(i);
}
