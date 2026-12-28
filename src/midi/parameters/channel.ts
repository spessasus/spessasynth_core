import type { MIDIController } from "../enums";
import { MELODIC_MAP } from "../midi_tools/sysex_data";

/**
 * Channel MIDI Parameters are MIDI-only parameters
 * that affect a single MIDI channel.
 *
 * They are MIDI Parameters, meaning that they can only be changed via MIDI messages,
 * and not via the API. They get reset via MIDI reset messages.
 *
 * {@link DEFAULT_CHANNEL_MIDI_PARAMETERS} is provided with the library,
 * containing the defaults.
 *
 * They also have an associated event ({@link ChannelMIDIParameterChangeEvent}) and can be locked.
 *
 * Examples:
 *
 * - `pitchWheel`
 * - `pressure`
 *
 * @group Synthesizer.Parameters
 */
export interface ChannelMIDIParameter {
    /**
     * The current pressure (aftertouch) of this channel.
     */
    pressure: number;

    /**
     * The current pitch wheel value (0-16,383) of this channel.
     */
    pitchWheel: number;

    /**
     * The current pitch wheel range, in semitones.
     */
    pitchWheelRange: number;

    /**
     * The modulation depth range (RPN 5) in cents.
     * Banks read it through the Modulation Depth Range modulator source,
     * where the default modulation wheel to vibrato modulator is 50 cents at the default.
     */
    modulationDepth: number;

    /**
     * The channel's receiving number (0-based index).
     * This allows triggering multiple parts (channels) with a single note message.
     *
     * -1 indicates OFF (no channel).
     *
     * > **Note**
     * >
     * > {@link DEFAULT_CHANNEL_MIDI_PARAMETERS} reports the default as 0, but it is initialized with the corresponding channel's number.
     */
    rxChannel: number;

    /**
     * If the channel is in the poly mode.
     * - `true` - POLY ON - regular playback.
     * - `false` - MONO ON - one note per channel,
     * highest still pressed note is restored after releasing the currently playing one.
     *
     * > **Tip**
     * >
     * > Consider reading [the MIDI Implementation of mono mode.](../../../docs/extra/midi-implementation.md#polymono-implementation)
     */
    polyMode: boolean;

    /**
     * The key shift of the channel (in semitones).
     * Drum channels ignore this value.
     *
     * > **Note**
     * >
     * > For `xg` drum channels this instead changes the pitch in semitones.
     */
    keyShift: number;

    /**
     * Cents, RPN/SysEx for fine-tuning.
     * Drum channels ignore this value.
     */
    fineTune: number;

    /**
     * Enables random panning for every note played on this channel.
     *
     * Disabled on any pan (CC#10) changes.
     */
    randomPan: boolean;

    /**
     * Assign mode for the channel:
     * - `0` - A new note will kill the previous one on the same key if it is still playing.
     * - Any other value - A new note will not kill the previous notes (default).
     *
     * While GS and XG differentiate 1 (Limited Multi for GS/Multi for XG) and 2 (Full Multi for GS/Inst (for Drum)),
     * SpessaSynth treats them both as full Multi. (no note killing is performed)
     *
     * This may be useful for emulating SC-55 hi-hat cutoff or MSGS note cutoff.
     *
     * > **Tip**
     * >
     * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 238 for more description.
     * > Note that `SAME NOTE NUMBER KEY ON ASSIGN` in XG is also recognized as assign mode.
     */
    assignMode: number;

    /**
     * Indicates whether this channel uses the GS insertion EFX processor.
     */
    efxAssign: boolean;

    /**
     * Indicates whether this channel passes through the GS equalizer (see {@link GSEqualizerProcessor}).
     * Default is `true`, like on the Sound Canvas.
     *
     * > **Note**
     * >
     * > Channels with {@link efxAssign} enabled ignore this.
     * > Their equalizer routing is set by {@link GSInsertionParameter.sendEQSwitch} instead.
     */
    eqEnabled: boolean;

    /**
     * CC1 for GS controller matrix.
     * An arbitrary MIDI controller, which can be bound to any synthesis parameter.
     * Default is 16.
     */
    cc1: MIDIController;

    /**
     * CC2 for GS controller matrix.
     * An arbitrary MIDI controller, which can be bound to any synthesis parameter.
     * Default is 17.
     */
    cc2: MIDIController;

    /**
     * Drum map for system exclusive tracking.
     * Only used for selecting the correct channel when setting drum parameters through sysEx,
     * as those don't specify the channel, but the drum number.
     *
     * For `GS`, default is `1` for channel `9` and `0` for all others.
     *
     * For `XG`, default is `2` for channel `9` and `0` for all others.
     *
     * Setting this to any value other than 0 turns the channel into a drum channel.
     * When it is locked, a part mode message acts like one that repeats it.
     *
     * > **Note**
     * >
     * > {@link DEFAULT_CHANNEL_MIDI_PARAMETERS} reports the default as 0, but each channel is initialized depending on the channel number. See above for details.
     */
    drumMap: number;

    /**
     * The relation between the input and the actual velocity.
     *
     * If Velocity Depth is increased, small differences in your playing dynamics will make a large difference in the loudness of the sound.
     * If Velocity Depth is decreased, even large differences in your playing dynamics will make only a small difference in the loudness of the sound.
     *
     * Examples (with offset being set to normal):
     *
     * - 64 is normal.
     * - 32 is half velocity at max volume.
     * - 127 is max velocity at half volume.
     *
     * > **Tip**
     * >
     * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 56.
     */
    velocitySenseDepth: number;

    /**
     * The offset to add to the input velocity.
     *
     * If Velocity Offset is set higher than 64, even softly played notes (i.e., notes with a low velocity)
     * will be sounded loudly. If Velocity Offset is set lower than 64,
     * even strongly played notes (i.e., notes with a high velocity) will be sounded softly.
     *
     * Examples (with depth set to normal):
     *
     * - 64 is normal.
     * - 32 is silent until half velocity, max velocity is half volume.
     * - 96 starts at half volume and reaches max volume at half velocity.
     * - 127 always forces velocity to max.
     *
     * > **Tip**
     * >
     * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 56.
     */
    velocitySenseOffset: number;

    /**
     * The dry audio data amount being sent to the output.
     * 127 is full, 0 is none (only effect audio).
     * For example setting dry to 0 and reverb send to 127 results in only reverb.
     * Setting dry to 0 and all sends to 0 effectively mutes the channel.
     *
     * > **Important**
     * >
     * > This parameter is only active when {@link GlobalMIDIParameter.system} is set to `xg` and variation connection is set to system.
     */
    dryLevel: number;

    /**
     * The received GS TONE MAP-0 NUMBER: the map that bank LSB (CC 32) 0 selects on a melodic part in GS and GM.
     * It waits for the part's next program change like CC 32, which puts it in effect. The patch keeps its own bank LSB,
     * only the preset lookup uses the map.
     *
     * - 0 is the synthesizer's own default map (no change).
     * - 1 to 4 select the SC-55, SC-88, SC-88Pro and SC-8850 maps like CC 32 does.
     *
     * The MIDI resets (GS, XG, GM System On) keep the map in effect and set this value back to it, so a value that no
     * program change used is dropped. {@link SpessaSynthProcessor.reset} sets both back to 0.
     * Drum parts, a locked CC 32, XG and GM2 ignore it.
     */
    toneMap0: number;

    /**
     * The GS PITCH OFFSET FINE: a pitch offset in Hz, from -12 to 12 in steps of 0.1 Hz.
     * It is added to every note of a melodic part. The same Hz is more cents on a low key than on a high one.
     * The cents are about 1706.5 × Hz ÷ (key frequency + 11 Hz).
     * For example, +12 Hz is about +45 cents on A4 (440 Hz) and about +268 cents on C2 (65.4 Hz).
     *
     * Drum parts ignore it, the MIDI resets and {@link SpessaSynthProcessor.reset} set it back to 0.
     */
    pitchOffsetFine: number;
}
/**
 * The default values for {@link ChannelMIDIParameter}s.
 *
 * > **Warning**
 * >
 * > {@link ChannelMIDIParameter.rxChannel `rxChannel`} and {@link ChannelMIDIParameter.drumMap `drumMap`}
 * > have defaults which depend on the channel number.
 * > Please check their descriptions for more details.
 *
 * @group Synthesizer.Parameters
 */
export const DEFAULT_CHANNEL_MIDI_PARAMETERS: ChannelMIDIParameter = {
    pressure: 0,
    pitchWheel: 8192,
    pitchWheelRange: 2,
    modulationDepth: 50,
    rxChannel: 0,
    polyMode: true,
    keyShift: 0,
    fineTune: 0,
    randomPan: false,
    assignMode: 2,
    efxAssign: false,
    eqEnabled: true,
    cc1: 0x10,
    cc2: 0x11,
    drumMap: MELODIC_MAP,
    velocitySenseDepth: 64,
    velocitySenseOffset: 64,
    dryLevel: 127,
    toneMap0: 0,
    pitchOffsetFine: 0
};
