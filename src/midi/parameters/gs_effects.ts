/**
 * Parameters shared between all GS system effects.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSSystemEffectParameter {
    /**
     * 0-127
     * This parameter sets the amount of the effect sent to the effect output.
     */
    level: number;

    /**
     * 0-7
     * A low-pass filter can be applied to the sound coming into the effect to cut the high
     * frequency range. Higher values will cut more of the high frequencies, resulting in a
     * more mellow effect sound.
     */
    preLowpass: number;
}

/**
 * GS-compatible reverb parameters.
 *
 * Also see {@link GSReverbProcessor} to see how to implement a custom GS-compatible reverb processor.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSReverbParameter extends GSSystemEffectParameter {
    /**
     * `0-8`
     *
     * This parameter selects the type of reverb. 0-5 are reverb effects, and 6 and 7 are delay
     * effects. 8 is a SpessaSynth extension, the pre v4.4.11 GS Reverb.
     *
     * > **Note**
     * >
     * > If character is not available, it should default to the first one.
     */
    character: number;
    /**
     * `0-127`
     *
     * This parameter sets the time over which the reverberation will continue.
     * Higher values result in longer reverberation.
     */
    time: number;
    /**
     * `0-127`
     *
     * This parameter is used when the Reverb Character is set to 6 or 7, or the Reverb Type
     * is set to Delay or Panning Delay (Rev Character 6, 7). It sets the way in which delays
     * repeat. Higher values result in more delay repeats.
     */
    delayFeedback: number;
    /**
     * `0 - 127 (ms)`
     *
     * This parameter sets the delay time until the reverberant sound is heard.
     * Higher values result in a longer pre-delay time, simulating a larger reverberant space.
     */
    preDelayTime: number;
}

/**
 * GS-compatible chorus parameters.
 *
 * Also see {@link GSChorusProcessor} to see how to implement a custom GS-compatible chorus processor.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSChorusParameter extends GSSystemEffectParameter {
    /**
     * `0-127`
     *
     * This parameter sets the level at which the chorus sound is re-input (fed back) into the
     * chorus. By using feedback, a denser chorus sound can be created.
     * Higher values result in a greater feedback level.
     */
    feedback: number;
    /**
     * `0-127`
     *
     * This parameter sets the delay time of the chorus effect.
     */
    delay: number;
    /**
     * `0-127`
     *
     * This parameter sets the speed (frequency) at which the chorus sound is modulated.
     * Higher values result in faster modulation.
     */
    rate: number;
    /**
     * `0-127`
     *
     * This parameter sets the depth at which the chorus sound is modulated.
     * Higher values result in deeper modulation.
     */
    depth: number;

    /**
     * `0-127`
     *
     * This parameter sets the amount of chorus sound that will be sent to the reverb.
     * Higher values result in more sound being sent.
     */
    sendLevelToReverb: number;

    /**
     * `0-127`
     *
     * This parameter sets the amount of chorus sound that will be sent to the delay.
     * Higher values result in more sound being sent.
     */
    sendLevelToDelay: number;
}

/**
 * GS-compatible delay parameters.
 *
 * Also see {@link GSDelayProcessor} to see how to implement a custom GS-compatible delay processor.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSDelayParameter extends GSSystemEffectParameter {
    /**
     * 1-115
     * 0.1ms-340ms-1000ms
     * The delay effect has three delay times; center, left and
     * right (when listening in stereo). Delay Time Center sets the delay time of the delay
     * located at the center.
     * Refer to SC-8850 Owner's Manual p. 236 for the exact mapping of the values.
     */
    timeCenter: number;

    /**
     * 1-120
     * 4% - 500%
     * This parameter sets the delay time of the delay located at the left as a percentage of
     * the Delay Time Center (up to a max. of 1.0 s).
     * The resolution is 100/24(%).
     */
    timeRatioLeft: number;

    /**
     * 1-120
     * 4%-500%
     * This parameter sets the delay time of the delay located at the right as a percentage of
     * the Delay Time Center (up to a max. of 1.0 s).
     * The resolution is 100/24(%).
     */
    timeRatioRight: number;

    /**
     * 0-127
     * This parameter sets the volume of the central delay. Higher values result in a louder
     * center delay.
     */
    levelCenter: number;

    /**
     * 0-127
     * This parameter sets the volume of the left delay. Higher values result in a louder left
     * delay.
     */
    levelLeft: number;

    /**
     * 0-127
     * This parameter sets the volume of the right delay. Higher values result in a louder
     * right delay.
     */
    levelRight: number;

    /**
     * 0-127
     * (-64)-63
     * This parameter affects the number of times the delay will repeat. With a value of 0,
     * the delay will not repeat. With higher values there will be more repeats.
     * With negative (-) values, the center delay will be fed back with inverted phase.
     * Negative values are effective with short delay times.
     */
    feedback: number;

    /**
     * 0-127
     * This parameter sets the amount of delay sound that is sent to the reverb.
     * Higher values result in more sound being sent.
     */
    sendLevelToReverb: number;
}

/**
 * GS-compatible equalizer parameters.
 *
 * Also see {@link GSEqualizerProcessor} to see how to implement a custom GS-compatible equalizer processor.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSEqualizerParameter {
    /**
     * 0-1
     * 200 Hz, 400 Hz
     * This parameter sets the frequency of the low range shelf.
     */
    lowFrequency: number;

    /**
     * 52-76 (`0x34`-`0x4C`)
     * -12 dB - 0 dB - +12 dB
     * This parameter sets the amount of boost or cut for the low frequency range.
     * 64 is 0 dB, each step is 1 dB.
     */
    lowGain: number;

    /**
     * 0-1
     * 3 kHz, 6 kHz
     * This parameter sets the frequency of the high range shelf.
     */
    highFrequency: number;

    /**
     * 52-76 (`0x34`-`0x4C`)
     * -12 dB - 0 dB - +12 dB
     * This parameter sets the amount of boost or cut for the high frequency range.
     * 64 is 0 dB, each step is 1 dB.
     */
    highGain: number;
}

/**
 * GS-compatible insertion effect (EFX) parameters.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSInsertionParameter {
    /**
     * `0-127`
     *
     * This parameter sets the amount of insertion sound that will be sent to the reverb.
     * Higher values result in more sound being sent.
     */
    sendLevelToReverb: number;

    /**
     * `0-127`
     *
     * This parameter sets the amount of insertion sound that will be sent to the chorus.
     * Higher values result in more sound being sent.
     */
    sendLevelToChorus: number;

    /**
     * `0-127`
     *
     * This parameter sets the amount of insertion sound that will be sent to the delay.
     * Higher values result in more sound being sent.
     */
    sendLevelToDelay: number;

    /**
     * EFX send EQ switch: routes the insertion output through the equalizer (see {@link GSEqualizerProcessor})
     * when on, or straight to the output when off.
     * Default is `true` (on).
     *
     * In the SysEx message, `0` is off and any other value is on.
     */
    sendEQSwitch: boolean;

    /**
     * `0-127`
     *
     * EFX control source 1: the controller that modulates the first controlled parameter of the type
     * (marked with `+` in the SC-8850 manual).
     * `1-95` selects a control change number, see {@link GSInsertionControlSources} for the others.
     * Only the parts with EFX assigned (see {@link ChannelMIDIParameter.efxAssign}) control it.
     */
    controlSource1: number;

    /**
     * `0-127`
     *
     * EFX control depth 1: how far control source 1 moves its parameter,
     * from `0` (-100%) through `64` (0%) to `127` (+100%) of the full parameter range.
     */
    controlDepth1: number;

    /**
     * `0-127`
     *
     * EFX control source 2: the controller that modulates the second controlled parameter of the type
     * (marked with `#` in the SC-8850 manual). See {@link controlSource1}.
     */
    controlSource2: number;

    /**
     * `0-127`
     *
     * EFX control depth 2, see {@link controlDepth1}.
     */
    controlDepth2: number;
}
/**
 * A snapshot of a {@link GSInsertionBlock}.
 *
 * @group Synthesizer.GS Effects
 */
export interface GSInsertionBlockSnapshot extends GSInsertionParameter {
    /**
     * The EFX type of this block, stored as `MSB << 8 | LSB`.
     * For example `0x30`, `0x10` is `0x3010`.
     *
     * This is the requested type, even if the block does not support it.
     *
     * > **Tip**
     * >
     * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf) (p.88, 237) for more information.
     */
    type: number;

    /**
     * The 20 EFX parameters (0-19). Their meaning depends on the effect type.
     *
     * Value `255` means the parameter has not been changed since the type was set, so it uses the type default.
     */
    params: Uint8Array;

    /**
     * The last controller values of the two EFX control sources (signed, pitch bend is centered at 0).
     */
    controlValues: number[];
}
