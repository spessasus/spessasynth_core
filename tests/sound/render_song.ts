import {
    type BasicMIDI,
    type BasicSoundBank,
    type GlobalSystemParameter,
    type InterpolationType,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";

export const SAMPLE_RATE = 44_100;
const BLOCK_SIZE = 128;
// The reverb and the released notes sound on after the last event
const SECONDS_AFTER_END = 2;

export interface RenderSettings {
    /**
     * System exclusives to send before the song.
     */
    messages: number[][];
    /**
     * The system parameters to turn on after these messages, such as `gsReverbLock`.
     */
    locks: Extract<keyof GlobalSystemParameter, `${string}Lock`>[];
    /**
     * If the vibrato NRPNs control the synthesizer's own vibrato. No MIDI message can turn that on.
     */
    customVibrato?: boolean;
    interpolationType?: InterpolationType;
}

/**
 * Plays a song in full.
 * @param song The song to play.
 * @param bank The sound bank to play it with.
 * @param settings The settings of the synthesizer.
 * @returns The left and the right channel.
 */
export async function renderSong(
    song: BasicMIDI,
    bank: BasicSoundBank,
    settings: RenderSettings
) {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        eventsEnabled: false
    });
    await synth.ready;
    synth.soundBankManager.addSoundBank(bank, "test");
    for (const message of settings.messages) synth.systemExclusive(message);
    for (const lock of settings.locks) synth.setSystemParameter(lock, true);
    if (settings.customVibrato) synth.setSystemParameter("customVibrato", true);
    if (settings.interpolationType !== undefined)
        synth.setSystemParameter(
            "interpolationType",
            settings.interpolationType
        );

    const sequencer = new SpessaSynthSequencer(synth);
    // So the time in the sound is the time in the song
    sequencer.skipToFirstNoteOn = false;
    sequencer.loadNewSongList([song]);
    sequencer.play();

    const length = Math.ceil((song.duration + SECONDS_AFTER_END) * SAMPLE_RATE);
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    for (let i = 0; i < length; i += BLOCK_SIZE) {
        sequencer.processTick();
        synth.process(left, right, i, Math.min(BLOCK_SIZE, length - i));
    }
    return [left, right];
}
