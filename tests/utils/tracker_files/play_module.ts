import {
    type BasicMIDI,
    type BasicPreset,
    MIDIControllers,
    MIDIMessageTypes,
    SongLoader,
    SoundBankLoader
} from "../../../src";
import {
    FILTER_CUTOFF_CC,
    FILTER_CUTOFF_FINE_CC,
    FILTER_CUTOFF_RANGE,
    FILTER_RESONANCE_CC,
    FILTER_RESONANCE_FINE_CC,
    FILTER_RESONANCE_RANGE,
    OFFSET_COARSE_CC,
    OFFSET_FINE_CC,
    OFFSET_FINEST_CC
} from "../../../src/tracker/tracker_midi_track";

/**
 * What a MIDI channel of a converted module plays at one tick.
 */
export interface PlayingVoice {
    /**
     * The name of the sample's preset. It ends in "(release)" or "(reverse)" for these variants of the sample.
     */
    sample: string;
    /**
     * The sample point where the note started.
     */
    offset: number;
    /**
     * How many sample points it plays in a second.
     */
    hertz: number;
    /**
     * The volume that the pattern sets, from 0 to 64.
     */
    volume: number;
    /**
     * Everything else that changes the level, from 0 to 1: the global and the channel volume, envelopes and fadeout.
     */
    level: number;
    /**
     * From 0 (left) to 1 (right).
     */
    pan: number;
    /**
     * The filter cutoff in cents below the open filter, 0 without a filter.
     */
    cutoff: number;
    /**
     * The filter resonance in centibels.
     */
    resonance: number;
    /**
     * If a MIDI note starts at this tick.
     */
    starts: boolean;
}

/**
 * Converts a module and reads its MIDI back, tick by tick. A MIDI tick is a tick of the module.
 * @param file The module.
 */
export function playModule(file: Uint8Array<ArrayBuffer>) {
    const midi = SongLoader.fromArrayBuffer(file.buffer);
    const bank = SoundBankLoader.fromArrayBuffer(midi.embeddedSoundBank!);
    // Every track but the first one is a channel, it ends with the song
    const channels = midi.tracks
        .slice(1)
        .map(({ events }) => readChannel(events, bank));
    const samples = new Map(
        bank.presets.map((preset) => [preset.name, sampleOf(preset)])
    );
    return { midi, bank, samples, channels, first: channels[0] };
}

const sampleOf = ({ zones }: BasicPreset) =>
    zones[0].instrument.zones[0].sample;

function readChannel(
    events: BasicMIDI["tracks"][number]["events"],
    { presets }: ReturnType<typeof SoundBankLoader.fromArrayBuffer>
) {
    const controllers = new Uint8Array(128);
    let program = 0;
    let wheel = 0;
    let key = -1;
    let index = 0;
    const ticks = new Array<PlayingVoice | undefined>();
    const end = events.at(-1)!.ticks;
    for (let tick = 0; tick < end; tick++) {
        let starts = false;
        for (; events[index].ticks === tick; index++) {
            const { statusByte, data } = events[index];
            switch (statusByte & 0xf0) {
                case MIDIMessageTypes.noteOn: {
                    key = data[0];
                    starts = true;
                    break;
                }
                case MIDIMessageTypes.noteOff: {
                    key = -1;
                    break;
                }
                case MIDIMessageTypes.controllerChange: {
                    controllers[data[0]] = data[1];
                    break;
                }
                case MIDIMessageTypes.programChange: {
                    program = data[0];
                    break;
                }
                case MIDIMessageTypes.pitchWheel: {
                    wheel = (data[0] | (data[1] << 7)) - 8192;
                }
            }
        }
        if (key === -1) {
            ticks.push(undefined);
            continue;
        }
        const both = (high: number, low: number) =>
            (controllers[high] << 7) | controllers[low];
        const preset = presets.find(
            (p) =>
                p.program === program &&
                p.bankMSB === controllers[MIDIControllers.bankSelect]
        )!;
        const sample = sampleOf(preset);
        // The pitch wheel range is the only parameter that is set
        const semitones =
            key +
            (wheel / 8192) * controllers[MIDIControllers.dataEntryMSB] -
            sample.originalKey;
        ticks.push({
            sample: preset.name,
            // The coarse controller has units of 32,768 points, the fine ones of 256 and 2
            offset:
                both(OFFSET_COARSE_CC, OFFSET_FINE_CC) * 256 +
                controllers[OFFSET_FINEST_CC] * 2,
            hertz: sample.sampleRate * Math.pow(2, semitones / 12),
            // Every whole volume has a controller value of its own
            volume: Math.round(
                64 * Math.pow(controllers[MIDIControllers.mainVolume] / 127, 2)
            ),
            level: Math.pow(controllers[MIDIControllers.expression] / 127, 2),
            pan: (controllers[MIDIControllers.pan] - 1) / 126,
            cutoff:
                (both(FILTER_CUTOFF_CC, FILTER_CUTOFF_FINE_CC) / 16_384) *
                FILTER_CUTOFF_RANGE,
            resonance:
                (both(FILTER_RESONANCE_CC, FILTER_RESONANCE_FINE_CC) / 16_384) *
                FILTER_RESONANCE_RANGE,
            starts
        });
    }
    return ticks;
}

/**
 * The volumes at some ticks, 0 where nothing plays.
 */
export const volumesOf = (
    channel: (PlayingVoice | undefined)[],
    from = 0,
    to = channel.length
) => channel.slice(from, to).map((voice) => voice?.volume ?? 0);

/**
 * The share that the right side has of a voice in IT files, from 0 to 1.
 */
export function rightOf(voice: PlayingVoice | undefined) {
    const right = Math.tan((voice!.pan * Math.PI) / 2);
    return right / (1 + right);
}

/**
 * The ticks where a note starts.
 */
export const startsOf = (channel: (PlayingVoice | undefined)[]) =>
    channel.flatMap((voice, tick) => (voice?.starts ? tick : []));

/**
 * The markers of a song, as their tick and text.
 */
export const markersOf = ({ tracks }: BasicMIDI) =>
    tracks[0].events
        .filter((e) => e.statusByte === MIDIMessageTypes.marker)
        .map(({ ticks, data }) => [ticks, new TextDecoder().decode(data)]);
