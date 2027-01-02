import {
    type BasicMIDI,
    type MIDIController,
    MIDIControllers,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";
import { describeMessage } from "./describe_message";
import { controllerValue } from "./render_bank";

/**
 * Makes a sequencer with its own synthesizer. It plays from tick 0, because skipping to the first note is a seek.
 */
export function makeSequencer(...songs: BasicMIDI[]) {
    const seq = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    seq.skipToFirstNoteOn = false;
    seq.loadNewSongList(songs);
    return seq;
}

const left = new Float32Array(128);
const right = new Float32Array(128);

/**
 * Processes only the synthesizer, the song waits.
 */
export function renderFor(synth: SpessaSynthProcessor, seconds: number) {
    const end = synth.currentTime + seconds;
    while (synth.currentTime < end) synth.process(left, right);
}

/**
 * Processes the sequencer and its synthesizer for the given time, less if the song ends or `until` is true before.
 */
export function playFor(
    seq: SpessaSynthSequencer,
    seconds: number,
    until = () => false
) {
    const end = seq.synth.currentTime + seconds;
    while (seq.synth.currentTime < end && !seq.isFinished && !until()) {
        seq.processTick();
        seq.synth.process(left, right);
    }
}

/**
 * Plays a song to its end with one sequencer and seeks there with another one. Both have to end up the same.
 */
export function playAndSeek(midi: BasicMIDI) {
    const playing = makeSequencer(midi);
    playing.play();
    playFor(playing, midi.duration + 1);
    const seeking = makeSequencer(midi);
    seeking.currentTime = midi.duration;
    return [
        ["playback", playing],
        ["seek", seeking]
    ] as const;
}

/**
 * Returns the controller value of a part, 0 to 127.
 */
export const controllerOf = (
    seq: SpessaSynthSequencer,
    part: number,
    controller: MIDIController
) => controllerValue(seq.synth, part, controller);

/**
 * Makes a sequencer that sends the messages to an external device.
 * `sent` collects them as text, in front of it is the port if it isn't 0 (`port 1: cc7 ch0=50`).
 */
export function makeExternalSequencer(...songs: BasicMIDI[]) {
    const seq = new SpessaSynthSequencer(new SpessaSynthProcessor(44_100));
    seq.externalMIDIPlayback = true;
    seq.skipToFirstNoteOn = false;
    const sent = new Array<string>();
    seq.onEventCall = (e) => {
        if (e.type !== "midiMessage") return;
        const { message, port } = e.data;
        const text = describeMessage(message);
        sent.push(port === 0 ? text : `port ${port}: ${text}`);
    };
    seq.loadNewSongList(songs);
    return { seq, sent };
}

const allChannels = (controller: number) =>
    Array.from({ length: 16 }, (_, i) => `cc${controller} ch${i}=0`);

/**
 * What the sequencer sends when it stops, for a song with 16 channels.
 */
export const STOP_MESSAGES = [
    ...allChannels(MIDIControllers.sustainPedal),
    ...allChannels(MIDIControllers.allNotesOff)
];

/**
 * What the sequencer sends before a song and before a seek, for a song with 16 channels.
 */
export const RESET_MESSAGES = [...STOP_MESSAGES, "GS reset"];
