import { GSInsertionControlSources } from "./enums";
import {
    type MIDIController,
    MIDIControllers,
    type MIDIMessageType,
    MIDIMessageTypes
} from "../midi/enums";
import type { BasicPreset } from "../soundbank/basic_soundbank/basic_preset";
import type { MIDIPatch } from "../midi/midi_patch";
import * as MIDIPatchTools from "../midi/midi_patch_tools";
import { IndexedByteArray } from "../utils/indexed_array";
import { SpessaLog } from "../utils/loggin";
import { ConsoleColors, splitmix32 } from "../utils/other";
import type {
    GSChorusProcessor,
    GSDelayProcessor,
    SynthesizerEvent,
    SynthesizerEventCallback,
    SynthesizerPatch,
    SynthMethodOptions,
    SynthProcessorOptions
} from "./types";
import { MIDIChannel } from "./audio_engine/channel/midi_channel";
import {
    mixVoiceSendBuffer,
    VoiceSendBuffer
} from "./audio_engine/channel/render_voice";
import {
    DEFAULT_GLOBAL_SYSTEM_PARAMETERS,
    type GlobalSystemParameter,
    setSystemParameterInternal
} from "./audio_engine/parameters/system";
import { SoundBankManager } from "./audio_engine/sound_bank_manager";
import {
    DEFAULT_SYNTH_METHOD_OPTIONS,
    EMBEDDED_SOUND_BANK_ID
} from "./audio_engine/synth_constants";
import { DEFAULT_SYNTH_MODE, MAX_MIDI_PORT } from "../midi/midi_constants";
import { Voice } from "./audio_engine/voice/voice";
import { CachedVoice } from "./audio_engine/voice/voice_cache";

import { MIDIMessage } from "../midi/midi_message";
import type { SysExAcceptedArray } from "../utils/types";
import type { UserDrumSetParameter } from "../midi/types";
import type { MIDISystem, PresetsWithKeyCombinations } from "../midi/types";
import { DefaultGSChorus } from "./audio_engine/effects/gs/implementation/chorus";
import { DefaultGSDelay } from "./audio_engine/effects/gs/implementation/delay";
import { DefaultGSEqualizer } from "./audio_engine/effects/gs/implementation/equalizer";
import { DefaultGSInsertion } from "./audio_engine/effects/gs/implementation/insertion";
import { DefaultGSReverb } from "./audio_engine/effects/gs/implementation/reverb";
import {
    DEFAULT_GLOBAL_MIDI_PARAMETERS,
    type GlobalMIDIParameter
} from "../midi/parameters/global";
import {
    lockMIDIParameterInternal,
    setMIDIParameterInternal
} from "./audio_engine/parameters/midi";
import type { UserDrumSetChangeEvent, EffectChangeEvent } from "./events";
import { applySysExInternal } from "./audio_engine/system_exclusive/apply_sysex";
import { analyzeSysEx } from "../midi/messages/midi_utils";
import { sysExAction } from "../midi/messages/system_rules";
import { isDefaultDrumPart } from "../midi/rules/part_rules";
import { BasicSoundBank } from "../soundbank/basic_soundbank/basic_soundbank";
import { fillWithDefaults } from "../utils/fill_with_defaults";
import { DEFAULT_SYNTH_OPTIONS } from "./audio_engine/synth_processor_options";
import * as SoundBankLoader from "../soundbank/sound_bank_loader";
import {
    applySnapshot,
    getSynthesizerSnapshot,
    type SynthesizerSnapshot
} from "./audio_engine/synthesizer_snapshot";
import type { GSEqualizerParameter } from "../midi/parameters/gs_effects";
import type {
    GSEqualizerProcessor,
    GSInsertionBlock,
    GSReverbProcessor
} from "./audio_engine/effects/gs/types";
import type { XGVariationBlock } from "./audio_engine/effects/xg/interface/xg_variation_block";
import type { XGReverbBlock } from "./audio_engine/effects/xg/interface/xg_reverb_block";
import type { XGChorusBlock } from "./audio_engine/effects/xg/interface/xg_chorus_block";
import type { XGInsertionBlock } from "./audio_engine/effects/xg/interface/xg_insertion_block";
import { DefaultXGReverb } from "./audio_engine/effects/xg/implementation/reverb";
import { DefaultXGChorus } from "./audio_engine/effects/xg/implementation/chorus";
import { DefaultXGVariation } from "./audio_engine/effects/xg/implementation/variation";
import { DefaultXGInsertion } from "./audio_engine/effects/xg/implementation/insertion";
import { DecodedSampleCache } from "./audio_engine/decoded_sample_cache";
import { selectPreset } from "./audio_engine/channel/program_change";
import { setGSMacroInternal } from "./audio_engine/effects/gs/macros";
import { receiversOfInternal } from "./audio_engine/receivers";

/**
 * Pan smoothing for rapid pan changes
 */
const PAN_SMOOTHING_FACTOR = 0.05;
/**
 * A list of voices for a given key:velocity.
 */
type CachedVoiceList = CachedVoice[];

/**
 * MU2000 has 4 insertion effects. We can do more but leave it at 4 for now
 */
const XG_INSERTION_COUNT = 4;

/**
 * The default GS equalizer parameters (SC-8850 manual p.236).
 */
const DEFAULT_GS_EQUALIZER: GSEqualizerParameter = {
    lowFrequency: 0,
    lowGain: 0x40,
    highFrequency: 0,
    highGain: 0x40
};

/**
 * Moves the voice sends into an effect input buffer, clearing the sends for the next quantum.
 * @param sends The double precision voice sends.
 * @param input The effect input buffer, overwritten.
 * @param sampleCount The number of samples to move.
 */
function moveSends(
    sends: Float64Array,
    input: Float32Array,
    sampleCount: number
) {
    for (let i = 0; i < sampleCount; i++) {
        input[i] = sends[i];
        sends[i] = 0;
    }
}

/**
 * The core synthesis engine of SpessaSynth.
 * This module converts sound bank and MIDI data into PCM audio data.
 * The internal synthesis system is modeled after SoundFont2 synthesis model,
 * with additional extensions and functionality.
 *
 * [MIDI implementation of the synthesizer can be found here.](../../docs/extra/midi-implementation.md)
 *
 * ### Effect processors reference
 *
 * #### GS
 *
 * These are active when {@link GlobalMIDIParameter.system} is set to `gm`, `gm2`, or `gs`.
 *
 * - {@link GSReverbProcessor} - How to implement your own GS reverb processor.
 * - {@link GSChorusProcessor} - How to implement your own GS chorus processor.
 * - {@link GSDelayProcessor} - How to implement your own GS delay processor.
 * - {@link GSInsertionBlock} - How to implement your own GS insertion processor.
 *
 * #### XG
 *
 * These are active when {@link GlobalMIDIParameter.system} is set to `xg`.
 *
 * - {@link XGReverbBlock} - How to implement your own XG reverb processor.
 * - {@link XGChorusBlock} - How to implement your own XG chorus processor.
 * - {@link XGVariationBlock} - How to implement your own XG variation processor.
 * - {@link XGInsertionBlock} - How to implement your own XG insertion processor.
 *
 * ### Managers
 *
 * - {@link SoundBankManager} - Manages the sound banks within the processor.
 *
 * @group Synthesizer
 */
export class SpessaSynthProcessor {
    /**
     * A `Promise` that must be awaited before
     * the processor can be used with a compressed sound bank.
     *
     */
    public readonly ready = BasicSoundBank.ready;
    /**
     * Voices of this synthesizer, as a fixed voice pool.
     * @internal
     */
    public readonly voices: Voice[] = [];
    /**
     * All MIDI channels of the synthesizer.
     */
    public readonly midiChannels: MIDIChannel[] = [];
    /**
     * The maximum allowed buffer size to render.
     * @internal
     */
    public readonly maxBufferSize: number;
    /**
     * The buffer to use when rendering a voice.
     * @internal
     */
    public readonly voiceBuffer;
    /**
     * The voice buffer used when a channel has no free voice send buffers.
     * @internal
     */
    public readonly sharedVoiceSendBuffer;
    /**
     * The GS insertion processor's left input buffer.
     * @internal
     */
    public readonly insertionInputL;
    /**
     * The GS insertion processor's right input buffer.
     * @internal
     */
    public readonly insertionInputR;
    /**
     * The GS equalizer's left input buffer.
     * @internal
     */
    public readonly equalizerInputL;
    /**
     * The GS equalizer's right input buffer.
     * @internal
     */
    public readonly equalizerInputR;
    /**
     * The GS reverb processor's input buffer.
     * @internal
     */
    public readonly gsReverbInput;
    /**
     * The GS chorus processor's input buffer.
     * @internal
     */
    public readonly gsChorusInput;
    /**
     * The GS delay processor's input buffer.
     * @internal
     */
    public readonly gsDelayInput;
    /**
     * The XG reverb block's left input buffer.
     * XG effects are stereo, unlike GS effects (except insertion).
     * @internal
     */
    public readonly xgReverbInputL;
    /**
     * The XG reverb block's right input buffer.
     * @internal
     */
    public readonly xgReverbInputR;
    /**
     * The XG chorus block's left input buffer.
     * @internal
     */
    public readonly xgChorusInputL;
    /**
     * The XG chorus block's right input buffer.
     * @internal
     */
    public readonly xgChorusInputR;
    /**
     * The XG variation block's left input buffer (system mode).
     * @internal
     */
    public readonly xgVariationInputL;
    /**
     * The XG variation block's right input buffer (system mode).
     * @internal
     */
    public readonly xgVariationInputR;
    /**
     * Voice sends for {@link gsReverbInput}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly gsReverbSend;
    /**
     * Voice sends for {@link gsChorusInput}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly gsChorusSend;
    /**
     * Voice sends for {@link gsDelayInput}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly gsDelaySend;
    /**
     * Voice sends for {@link xgReverbInputL}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgReverbSendL;
    /**
     * Voice sends for {@link xgReverbInputR}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgReverbSendR;
    /**
     * Voice sends for {@link xgChorusInputL}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgChorusSendL;
    /**
     * Voice sends for {@link xgChorusInputR}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgChorusSendR;
    /**
     * Voice sends for {@link xgVariationInputL}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgVariationSendL;
    /**
     * Voice sends for {@link xgVariationInputR}.
     *
     * F64 instead of f32 here, as that is faster in JS than float32 for the voice path.
     * This is moved into f32 effect input buffers once per quantum.
     * @internal
     */
    public readonly xgVariationSendR;
    /**
     * Delay is not used outside SC-88+ MIDIs, this is an optimization.
     * @internal
     */
    public gsDelayActive = false;
    /**
     * The sample rate, in Hertz.
     */
    public readonly sampleRate;
    /**
     * This.tunings[program * 128 + key] = midiNote,cents (fraction)
     * All MIDI Tuning Standard tunings, 128 keys for each of 128 programs.
     * -1 means no change.
     * @internal
     */
    public readonly tunings = new Float32Array(128 * 128).fill(-1);
    /**
     * An object indicating if a Global MIDI parameter, at the equivalent key, is locked
     * (i.e., not allowed changing).
     * A locked parameter cannot be modified.
     * @internal
     */
    public readonly lockedMIDIParameters = Object.fromEntries(
        // This funky code takes DEFAULT_PARAMETERS and sets the values to false
        (
            Object.keys(
                DEFAULT_GLOBAL_MIDI_PARAMETERS
            ) as (keyof GlobalMIDIParameter)[]
        ).map((key) => [key, false])
    ) as Record<keyof GlobalMIDIParameter, boolean>;
    /**
     * The global MIDI parameters of the synthesizer.
     * These are only editable via MIDI messages.
     */
    public readonly midiParameters: Readonly<GlobalMIDIParameter> = {
        ...DEFAULT_GLOBAL_MIDI_PARAMETERS
    }; // Copy, not set!
    /**
     * The global system parameters of the synthesizer.
     * These are only editable via the API.
     *
     * Use {@link SpessaSynthProcessor.setSystemParameter} to set them.
     */
    public readonly systemParameters: Readonly<GlobalSystemParameter> = {
        ...DEFAULT_GLOBAL_SYSTEM_PARAMETERS
    }; // Copy, not set!
    /**
     * The current time of the synthesizer, in seconds.
     */
    public readonly currentTime;
    /**
     * Synth's default (reset) preset.
     * @internal
     */
    public defaultPreset: SynthesizerPatch | undefined;
    /**
     * Synth's default (reset) drum preset.
     * @internal
     */
    public drumPreset: SynthesizerPatch | undefined;
    /**
     * Pan smoothing factor, adjusted to the sample rate.
     * @internal
     */
    public readonly panSmoothingFactor: number;
    /**
     * The numbers for random pan. Every synthesizer has its own generator with the same start,
     * so its notes don't depend on what other synthesizers play.
     * @internal
     */
    public readonly randomGenerator = splitmix32(81_572);
    /**
     * This property can be defined as a function that listens for events.
     * All events are defined in {@link SynthesizerEvent}.
     * It is not called while the `eventsEnabled` system parameter is false.
     *
     * > **Warning**
     * >
     * > A {@link SpessaSynthSequencer} calls the synthesizer in the middle of its seeks, so this is called then too.
     * > It must not change that sequencer (seek, change or load songs, switch external MIDI playback):
     * > the seek running at that moment would end up in a wrong state.
     *
     * @param event The event that occurred.
     */
    public onEventCall?: (event: SynthesizerEventCallback) => unknown;
    /**
     * Cached voices for all presets for this synthesizer.
     * Nesting is calculated in getCachedVoiceIndex, returns a list of voices for this note.
     * @internal
     */
    public readonly cachedVoices = new Map<number, CachedVoiceList>();
    /**
     * Insertion is not used outside SC-88Pro+ MIDIs, this is an optimization.
     * @internal
     */
    public gsInsertionActive = false;
    /**
     * The synthesizer's XG variation block.
     *
     * Variation is public so voice render can check if sends should be routed to it.
     *
     * Used when {@link GlobalMIDIParameter.system} is `xg`.
     * @internal
     */
    public readonly xgVariationBlock: XGVariationBlock;
    /**
     * The synthesizer's GS insertion block.
     *
     * Used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
     * Public so the channels can pass the EFX control sources to it.
     * @internal
     */
    public readonly gsInsertionBlock: GSInsertionBlock;
    /**
     * Keeps the decoded sample data under the budget from the options.
     * @internal
     */
    protected readonly decodedSamples: DecodedSampleCache;
    /**
     * The sound bank manager, which manages all sound banks and presets.
     */
    public readonly soundBankManager: SoundBankManager = new SoundBankManager(
        this.updatePresetList.bind(this),
        (bank) => {
            // Created later in the constructor, a bank can not be removed before that
            this.decodedSamples.forget(bank.samples);
        }
    );
    /**
     * The synthesizer's GS reverb processor.
     *
     * Used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
     * @internal
     */
    protected readonly gsReverbProcessor: GSReverbProcessor;
    /**
     * The synthesizer's GS chorus processor.
     *
     * Used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
     * @internal
     */
    protected readonly gsChorusProcessor: GSChorusProcessor;
    /**
     * The synthesizer's GS delay processor.
     *
     * Used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
     * @internal
     */
    protected readonly gsDelayProcessor: GSDelayProcessor;
    /**
     * The synthesizer's GS equalizer processor.
     *
     * Used when {@link GlobalMIDIParameter.system} is `gm` `gm2` or `gs`.
     * @internal
     */
    protected readonly gsEqualizerProcessor: GSEqualizerProcessor;
    /**
     * The synthesizer's XG reverb block.
     *
     * Used when {@link GlobalMIDIParameter.system} is `xg`.
     * @internal
     */
    protected readonly xgReverbBlock: XGReverbBlock;
    /**
     * The synthesizer's XG chorus block.
     *
     * Used when {@link GlobalMIDIParameter.system} is `xg`.
     * @internal
     */
    protected readonly xgChorusBlock: XGChorusBlock;
    /**
     * XG insertion effect blocks.
     *
     * Used when {@link GlobalMIDIParameter.system} is `xg`.
     * @internal
     */
    protected readonly xgInsertionBlocks: XGInsertionBlock[];
    /**
     * The channel each XG insertion block's part number reaches, -1 for none.
     * The part counts from the group of 4 ports the message came from, so it can't be read from the block alone.
     * It lives here, not on the blocks, because custom blocks don't know about it.
     * @internal
     */
    public readonly xgInsertionPartChannels;
    /**
     * The channel the XG variation block's part number reaches (in insertion mode), -1 for none.
     * The part counts from the group of 4 ports the message came from.
     * @internal
     */
    public xgVariationPartChannel = -1;

    /**
     * Set when a channel's receive channel changes or channels are added,
     * the receive table is rebuilt on the next channel message.
     * @internal
     */
    public receiversDirty = true;
    /**
     * The channels that receive each channel number (the receive table).
     * A sysEx may set a "Part" (channel) to receive on a different channel number,
     * so a number can reach several channels (layering) or none (Rx OFF).
     * @internal
     */
    public readonly receivers = new Array<MIDIChannel[]>();
    /**
     * The channels that receive a channel message (see {@link receiversOfInternal}).
     */
    private readonly receiversOf: typeof receiversOfInternal;
    /**
     * Applies a macro of the GS reverb, chorus or delay (see {@link setGSMacroInternal}).
     * @internal
     */
    protected readonly setGSMacro: typeof setGSMacroInternal;
    /**
     * Applies an analyzed System Exclusive (see {@link applySysExInternal}).
     * @internal
     */
    public readonly applySysEx: typeof applySysExInternal;
    /**
     * The port an F5 port select chose for live input (processMessage), -1 for none.
     * It replaces the port of every later live message until the next F5. Resets keep it, because the player
     * sends it once before the song, whose own resets must not undo it.
     * @internal
     */
    public portSelect = -1;
    /**
     * Left float32 buffer for processing XG insertion effects in-place.
     * (channel outputs are double precision)
     */
    private readonly xgInsertionBufferL;
    /**
     * Right float32 buffer for processing XG insertion effects in-place.
     */
    private readonly xgInsertionBufferR;
    /**
     * Synth's event queue from the main thread
     */
    private eventQueue: {
        message: SysExAcceptedArray;
        port: number;
        time: number;
    }[] = [];
    /**
     * The time of a single sample, in seconds.
     */
    private readonly sampleTime: number;

    /**
     * Initializes a new MIDI Synthesizer engine.
     * @param sampleRate The sample rate of the synthesizer, in Hertz.
     * @param opts Additional options when initializing the synthesizer.
     */
    public constructor(
        sampleRate: number,
        opts: Partial<SynthProcessorOptions> = {}
    ) {
        const options = fillWithDefaults(opts, DEFAULT_SYNTH_OPTIONS);
        if (
            !Number.isFinite(options.initialTime) ||
            !Number.isFinite(sampleRate)
        ) {
            throw new TypeError(
                `Initial time or sample rate is invalid! initial time: ${options.initialTime}, sample rate: ${sampleRate}`
            );
        }
        this.sampleRate = sampleRate;
        this.sampleTime = 1 / sampleRate;
        this.currentTime = options.initialTime;
        // Replace the stubs with bound functions for less overhead
        this.lockMIDIParameter = lockMIDIParameterInternal.bind(this);
        this.setSystemParameter = setSystemParameterInternal.bind(this);
        this.setMIDIParameter = setMIDIParameterInternal.bind(this);
        this.receiversOf = receiversOfInternal.bind(this);
        this.setGSMacro = setGSMacroInternal.bind(this);
        this.applySysEx = applySysExInternal.bind(this);

        this.setSystemParameter("effectsEnabled", options.effectsEnabled);
        this.setSystemParameter("eventsEnabled", options.eventsEnabled);
        this.maxBufferSize = options.maxBufferSize;
        this.decodedSamples = new DecodedSampleCache(
            options.decodedSampleBudget,
            this.cachedVoices
        );

        // For GS user drum set
        this.soundBankManager.systemGetter = () => this.midiParameters.system;
        // The pan smoothing factor was tested on 44,100 Hz, adjust it to the target sample rate here
        this.panSmoothingFactor = PAN_SMOOTHING_FACTOR * (44_100 / sampleRate);

        const bufSize = this.maxBufferSize;
        // Initialize effects
        this.gsReverbProcessor =
            options.gsReverbProcessor ??
            new DefaultGSReverb(sampleRate, bufSize);
        this.gsChorusProcessor =
            options.gsChorusProcessor ??
            new DefaultGSChorus(sampleRate, bufSize);
        this.gsDelayProcessor =
            options.gsDelayProcessor ?? new DefaultGSDelay(sampleRate, bufSize);
        this.gsEqualizerProcessor =
            options.gsEqualizerProcessor ?? new DefaultGSEqualizer(sampleRate);
        this.gsInsertionBlock =
            options.gsInsertionBlock ??
            new DefaultGSInsertion(sampleRate, bufSize);

        this.xgReverbBlock =
            options.xgReverbBlock ?? new DefaultXGReverb(sampleRate, bufSize);
        this.xgChorusBlock =
            options.xgChorusBlock ?? new DefaultXGChorus(sampleRate, bufSize);
        this.xgVariationBlock =
            options.xgVariationBlock ??
            new DefaultXGVariation(sampleRate, bufSize);
        this.xgInsertionBlocks =
            options.xgInsertionBlocks ??
            Array.from(
                { length: XG_INSERTION_COUNT },
                () => new DefaultXGInsertion(sampleRate, bufSize)
            );
        this.xgInsertionPartChannels = new Int16Array(
            this.xgInsertionBlocks.length
        ).fill(-1);

        // Initialize buffers
        this.voiceBuffer = new Float64Array(bufSize);
        this.sharedVoiceSendBuffer = new VoiceSendBuffer(bufSize);
        this.insertionInputL = new Float32Array(bufSize);
        this.insertionInputR = new Float32Array(bufSize);
        this.equalizerInputL = new Float32Array(bufSize);
        this.equalizerInputR = new Float32Array(bufSize);
        this.gsReverbInput = new Float32Array(bufSize);
        this.gsChorusInput = new Float32Array(bufSize);
        this.gsDelayInput = new Float32Array(bufSize);
        this.xgReverbInputL = new Float32Array(bufSize);
        this.xgReverbInputR = new Float32Array(bufSize);
        this.xgChorusInputL = new Float32Array(bufSize);
        this.xgChorusInputR = new Float32Array(bufSize);
        this.xgVariationInputL = new Float32Array(bufSize);
        this.xgVariationInputR = new Float32Array(bufSize);
        this.gsReverbSend = new Float64Array(bufSize);
        this.gsChorusSend = new Float64Array(bufSize);
        this.gsDelaySend = new Float64Array(bufSize);
        this.xgReverbSendL = new Float64Array(bufSize);
        this.xgReverbSendR = new Float64Array(bufSize);
        this.xgChorusSendL = new Float64Array(bufSize);
        this.xgChorusSendR = new Float64Array(bufSize);
        this.xgVariationSendL = new Float64Array(bufSize);
        this.xgVariationSendR = new Float64Array(bufSize);
        this.xgInsertionBufferL = new Float32Array(bufSize);
        this.xgInsertionBufferR = new Float32Array(bufSize);

        // Initialize voices
        this.allocateNewVoices(this.systemParameters.voiceCap);

        for (let i = 0; i < 16; i++) {
            // Don't send events as we're creating the initial channels
            this.createMIDIChannelInternal(false);
        }
        void this.ready.then(() => {
            SpessaLog.info("%cSpessaSynth is ready!", ConsoleColors.recognized);
        });
    }

    /**
     * Current total amount of voices that are playing.
     */
    private _voiceCount = 0;

    /**
     * Current total amount of voices that are playing.
     */
    public get voiceCount(): number {
        return this._voiceCount;
    }

    /**
     * The decoded sample data kept under {@link SynthProcessorOptions.decodedSampleBudget}, in bytes.
     * It is only counted when a budget is set.
     */
    public get decodedSampleBytes() {
        return this.decodedSamples.totalBytes;
    }

    /**
     * Locks or unlocks a given {@link GlobalMIDIParameter}.
     * This prevents any changes to it until it's unlocked.
     * @param parameter The Global MIDI Parameter to lock.
     * @param isLocked If the parameter should be locked.
     */
    public lockMIDIParameter<P extends keyof GlobalMIDIParameter>(
        parameter: P,
        isLocked: boolean
    ) {
        // Patched with the actual function in the constructor.
        void parameter;
        void isLocked;
    }

    /**
     * Sets a {@link GlobalSystemParameter} of the synthesizer.
     * @param parameter The type of the system parameter to set.
     * @param value The value to set for the system parameter.
     */
    public setSystemParameter<P extends keyof GlobalSystemParameter>(
        parameter: P,
        value: GlobalSystemParameter[P]
    ) {
        // Patched with the actual function in the constructor.
        void parameter;
        void value;
    }

    /**
     * A handler for missing presets during program change.
     * By default, it warns to console, unless no sound bank has been added yet.
     * It may be useful for allowing the synthesizer to work without any sound banks.
     * @param patch The MIDI patch that was requested.
     * @param system The MIDI System for the request.
     * @returns If a {@link BasicPreset} instance is returned, it will be used by the channel as a fallback.
     */
    public onMissingPreset = (
        patch: MIDIPatch,
        system: MIDISystem
    ): BasicPreset | undefined => {
        // Nothing to warn about before any sound bank is added.
        // The channels look up their presets again once one is
        if (this.soundBankManager.soundBankList.length === 0) return undefined;
        SpessaLog.warn(
            `No preset found for ${MIDIPatchTools.toMIDIString(patch)}! Did you forget to add a sound bank?`
        );
        // Make tsc happy!
        void system;
        return undefined;
    };

    /**
     * Executes a system exclusive message for the synthesizer.
     *
     * > **Tip**
     * >
     * > Refer to the [MIDI Implementation](../../docs/extra/midi-implementation.md)
     * > for the list of supported System Exclusives.
     *
     * @param syx The system exclusive message as an array of bytes, without the starting `F0` byte.
     * @param options Additional options: the MIDI port the message arrives on (0 is port A).
     * The port decides which parts the part messages (GS, XG, universal per channel) reach.
     * A port of -1 means no channels: its part messages reach no part, only the global parameters apply.
     * Part messages that reach a channel the synthesizer doesn't have are dropped.
     * The GS mode set doesn't change the channel count, create the channels with {@link createMIDIChannel}.
     * An F5 port select does nothing here, it only works on live input ({@link processMessage}).
     */
    public systemExclusive(
        this: SpessaSynthProcessor,
        syx: SysExAcceptedArray,
        options: Partial<Pick<SynthMethodOptions, "port">> = {}
    ) {
        const { port } = fillWithDefaults(
            options,
            DEFAULT_SYNTH_METHOD_OPTIONS
        );
        if (!Number.isSafeInteger(port) || port < -1) {
            throw new Error(`Invalid MIDI port: ${port}.`);
        }
        const manufacturer = syx[0];
        if (manufacturer === 0xf5) {
            SpessaLog.info(
                "%cPort select ignored, it only works on live input (processMessage).",
                ConsoleColors.warn
            );
            return;
        }
        // Device ID and GS block B from position C or D (see sysExAction)
        const action = sysExAction(syx, port, this.systemParameters.deviceID);
        if (action === "ignore") return;
        // GS Mode Set 01 (double module) is a GS reset too. Both modes have 32 parts,
        // Double module only means two sets of system effects (SC-88Pro manual p.115-116)
        if (action !== "apply") {
            SpessaLog.coolInfo(
                "MIDI System",
                {
                    gm: "General MIDI 1",
                    gm2: "General MIDI 2",
                    gs: "Roland GS",
                    xg: "Yamaha XG"
                }[action]
            );
            this.resetInternal(action, false);
            return;
        }

        // The analyzer is the only decoder
        this.applySysEx(syx, analyzeSysEx(syx, port), port);
    }

    /**
     * Executes a MIDI controller change message on the specified channel.
     * @param channel The MIDI channel to change the controller on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param controller The MIDI controller number (0-127).
     * Refer to the [MIDI Implementation](../../docs/extra/midi-implementation.md) for the list of controllers
     * supported by default.
     * @param value The value of the controller (0-127).
     */
    public controllerChange(
        channel: number,
        controller: MIDIController,
        value: number
    ) {
        for (const ch of this.receiversOf(channel)) {
            ch.controllerChange(controller, value);
            ch.efxControl(controller, value);
        }
    }

    /**
     * Executes a MIDI Note On message on the specified channel.
     * Starts playing a note.
     * @param channel The MIDI channel to send the note on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param midiNote The MIDI note number to play.
     * Ranges from 0 to 127.
     * @param velocity The velocity of the note, from 0 to 127.
     * Ranges from 0 to 127, where 127 is the loudest and 1 is the quietest.
     * If the velocity is 0, it will be treated as a Note Off message.
     */
    public noteOn(channel: number, midiNote: number, velocity: number) {
        for (const ch of this.receiversOf(channel))
            ch.noteOn(midiNote, velocity);
    }

    /**
     * Executes a MIDI Note Off message on the specified channel.
     * Stops playing a note.
     * @param channel The MIDI channel to send the note off.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param midiNote The MIDI note number to stop playing.
     * Ranges from 0 to 127.
     */
    public noteOff(channel: number, midiNote: number) {
        for (const ch of this.receiversOf(channel)) ch.noteOff(midiNote);
    }

    /**
     * Executes a MIDI Poly Pressure (Aftertouch) message on the specified channel.
     * This differs from the Channel Pressure in that it's per-note and not for the whole channel.
     * @param channel The MIDI channel to send the poly pressure on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param midiNote The MIDI note number to apply the pressure to.
     * Ranges from 0 to 127.
     * @param pressure The pressure value, from 0 to 127.
     */
    public polyPressure(channel: number, midiNote: number, pressure: number) {
        for (const ch of this.receiversOf(channel))
            ch.polyPressure(midiNote, pressure);
    }

    /**
     * Executes a MIDI Channel Pressure (Aftertouch) message on the specified channel.
     * @param channel The MIDI channel to send the channel pressure on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param pressure The pressure value, from 0 to 127.
     */
    public channelPressure(channel: number, pressure: number) {
        const source = GSInsertionControlSources.channelPressure;
        for (const ch of this.receiversOf(channel)) {
            ch.setMIDIParameter("pressure", pressure);
            ch.efxControl(source, pressure);
        }
    }

    /**
     * Executes a MIDI Pitch Wheel message on the specified channel.
     * @param channel The MIDI channel to send the pitch wheel on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param pitch The new 14-bit MIDI pitch value (0-16,383). 8,192 is center.
     * @param midiNote The MIDI note number for the per-note pitch wheel mode.
     * Leave unset or set it to -1 for the regular pitch wheel.
     */
    public pitchWheel(channel: number, pitch: number, midiNote = -1) {
        // The per-note pitch wheel is not an EFX control source
        const source =
            midiNote === -1
                ? GSInsertionControlSources.pitchBend
                : GSInsertionControlSources.off;
        for (const ch of this.receiversOf(channel)) {
            ch.pitchWheel(pitch, midiNote);
            ch.efxControl(source, pitch);
        }
    }

    /**
     * Executes a MIDI Program Change message on the specified channel.
     * @param channel The MIDI channel to send the program change on.
     * It usually ranges from 0 to 15, but it depends on the channel count.
     * @param programNumber The program number to change to, from 0 to 127.
     */
    public programChange(channel: number, programNumber: number) {
        for (const ch of this.receiversOf(channel))
            ch.programChange(programNumber);
    }

    /**
     * Assigns the first available voice for use.
     * If none is available, it takes the least important one.
     * @internal
     */
    public assignVoice() {
        const cap = this.systemParameters.voiceCap;
        for (let i = 0; i < cap; i++) {
            const v = this.voices[i];
            if (!v.isActive) return v;
        }
        if (this.systemParameters.autoAllocateVoices) {
            SpessaLog.info(
                `%cAllocating a new voice, total count %c${cap + 1}.`,
                ConsoleColors.info,
                ConsoleColors.value
            );
            // Allocate a new voice and return it. A limit that was lowered before left some above it
            if (cap === this.voices.length) this.allocateNewVoices(1);
            // @ts-expect-error Setter here, readonly for consumers
            this.systemParameters.voiceCap++;
            return this.voices[cap];
        }
        SpessaLog.info(
            "%cPolyphony exceeded, stealing a voice",
            ConsoleColors.warn
        );
        let leastImportant = this.voices[0];
        let lowestPriority = Infinity;
        for (let i = 0; i < cap; i++) {
            const voice = this.voices[i];
            // The new notes would count as silent and steal each other's voices.
            // Voices with a delay (SFe) wait for their start
            if (voice.startTime >= this.currentTime) continue;
            // Less velocity = less important
            let priority = voice.velocity / 25; // Map to 0-5
            // Drums are important
            if (this.midiChannels[voice.channel].drumChannel) priority += 5;
            // Released voices aren't, even if their note off came just now
            if (this.currentTime >= voice.releaseStartTime) priority -= 5;
            // The newer, more important
            // Decay 2 (SFe) and sustain count the same, so a sustaining voice ranks as it always did
            priority -= Math.min(4, voice.volEnv.state);
            priority -= voice.volEnv.attenuationCb / 200;
            if (!(priority < lowestPriority)) {
                continue;
            }

            leastImportant = voice;
            lowestPriority = priority;
        }
        return leastImportant;
    }

    /**
     * Stops all notes on all channels.
     * @param force If true, all notes are stopped immediately,
     * otherwise they are stopped gracefully.
     */
    public stopAll(force = false) {
        SpessaLog.info("%cStop all received!", ConsoleColors.info);
        for (const channel of this.midiChannels) {
            channel.stopAllNotes(force);
        }
    }

    /**
     * Processes a raw MIDI message and allows scheduling it at a specific time.
     * This is the live input: it creates the channels of its port and follows the F5 port select.
     *
     * > **Warning**
     * >
     * > A port above 127 throws an error.
     *
     * @param message The binary MIDI message data to process.
     * @param options Additional options: the time to schedule the message at and the MIDI port it arrives on.
     */
    public processMessage(
        message: SysExAcceptedArray | MIDIMessage,
        options: Partial<SynthMethodOptions> = DEFAULT_SYNTH_METHOD_OPTIONS
    ) {
        // Ignore meta
        if (message instanceof MIDIMessage && message.statusByte < 0x80) return;
        const raw =
            message instanceof MIDIMessage ? message.toBytes() : message;

        // Read directly, this runs for every message
        const time = options.time ?? DEFAULT_SYNTH_METHOD_OPTIONS.time;
        const port = options.port ?? DEFAULT_SYNTH_METHOD_OPTIONS.port;
        if (!Number.isSafeInteger(port) || port < -1 || port > MAX_MIDI_PORT) {
            throw new Error(`Invalid MIDI port: ${port}.`);
        }
        if (time > this.currentTime) {
            // Most messages are scheduled in order, so look for the place from the end.
            // Messages with the same time stay in the order they came in
            let index = this.eventQueue.length;
            while (index > 0 && this.eventQueue[index - 1].time > time) index--;
            this.eventQueue.splice(index, 0, { message: raw, port, time });
        } else {
            this.processMessageInternal(raw, port);
        }
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Processes multiple MIDI messages and allows scheduling them at a specific time, like {@link processMessage}.
     *
     * > **Warning**
     * >
     * > A port above 127 throws an error.
     *
     * @param messages The binary MIDI messages to process.
     * @param options Additional options: the time to schedule the messages at and the MIDI port they arrive on.
     */
    public processMessages(
        messages: (SysExAcceptedArray | MIDIMessage)[],
        options: Partial<SynthMethodOptions> = DEFAULT_SYNTH_METHOD_OPTIONS
    ) {
        for (const message of messages) this.processMessage(message, options);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Removes all messages that were scheduled with the `time` option and haven't been played yet.
     *
     * > **Tip**
     * >
     * > The note offs are removed too, so call {@link stopAll} as well to end the notes that are already playing.
     */
    public clearEventQueue() {
        this.eventQueue.length = 0;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Destroy the synthesizer processor, clearing all channels and voices.
     *
     * > **Warning**
     * >
     * > This is irreversible, so use with caution.
     */
    public destroy() {
        this.voices.length = 0;
        for (const c of this.midiChannels) c.destroy();
        this.clearCache();
        this.midiChannels.length = 0;
        this.receiversDirty = true;
        this.soundBankManager.destroy();
    }

    /**
     * @param channel channel to get voices for
     * @param midiNote the MIDI note to use
     * @param velocity the velocity to use
     * @returns output is an array of Voices
     * @internal
     */
    public getVoices(
        channel: number,
        midiNote: number,
        velocity: number
    ): CachedVoiceList {
        const channelObject = this.midiChannels[channel];

        const preset = channelObject.preset;

        // Warning is handled in program change
        return preset
            ? this.getVoicesForPreset(preset, midiNote, velocity)
            : [];
    }

    /**
     * Applies the snapshot to this `SpessaSynthProcessor` instance.
     *
     * > **Warning**
     * >
     * > This method overrides the existing System Parameters with the ones from the snapshot.
     *
     * If this processor has more XG insertion blocks than the snapshot,
     * the blocks without snapshot data are reset to their defaults.
     *
     * @param snapshot The snapshot to apply.
     */
    public applySnapshot(snapshot: SynthesizerSnapshot) {
        applySnapshot.call(this, snapshot);
        // Don't reset here, I don't know why I put a reset here previously.
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets a synthesizer snapshot from this processor instance.
     */
    public getSnapshot(): SynthesizerSnapshot {
        return getSynthesizerSnapshot.call(this);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Sets the embedded sound bank.
     * @param bank The sound bank file to set.
     * @param offset The bank offset of the embedded sound bank.
     * @internal
     */
    public setEmbeddedSoundBank(bank: ArrayBuffer, offset: number) {
        // The embedded bank is set as the first bank in the manager,
        // With a special ID that is randomized.
        const loadedFont = SoundBankLoader.fromArrayBuffer(bank);
        this.soundBankManager.addSoundBank(
            loadedFont,
            EMBEDDED_SOUND_BANK_ID,
            offset
        );
        // Rearrange so the embedded is first (most important as it overrides all others)
        const order = this.soundBankManager.priorityOrder.filter(
            (id) => id !== EMBEDDED_SOUND_BANK_ID
        );
        order.unshift(EMBEDDED_SOUND_BANK_ID);
        this.soundBankManager.priorityOrder = order;
        SpessaLog.info(
            `%cEmbedded sound bank set at offset %c${offset}`,
            ConsoleColors.recognized,
            ConsoleColors.value
        );
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Removes the embedded sound bank from the synthesizer.
     * @internal
     */
    public clearEmbeddedSoundBank() {
        if (
            this.soundBankManager.soundBankList.some(
                (s) => s.id === EMBEDDED_SOUND_BANK_ID
            )
        ) {
            this.soundBankManager.deleteSoundBank(EMBEDDED_SOUND_BANK_ID);
        }
    }

    /**
     * Creates a new MIDI channel and adds it to the synthesizer.
     * Emits a {@link SynthesizerEvent.channelAdded} event.
     */
    public createMIDIChannel() {
        this.createMIDIChannelInternal(true);
    }

    /**
     * Executes a full system reset of the synthesizer.
     * This will stop all notes and reset all controllers to their default values,
     * except for the locked controllers.
     * Unlike a reset System Exclusive, it also clears {@link ChannelMIDIParameter.toneMap0}, like turning the device on.
     * @param system The MIDI system to reset the synthesizer to. Defaults to `gs`.
     */
    public reset(system: MIDISystem = DEFAULT_SYNTH_MODE) {
        this.resetInternal(system, true);
    }

    /**
     * The reset of {@link reset} and the reset System Exclusives.
     * @param system The MIDI system to reset to.
     * @param clearToneMaps If TONE MAP-0 NUMBER goes back to its default. The MIDI resets keep it (verified on 88emu).
     */
    private resetInternal(system: MIDISystem, clearToneMaps: boolean) {
        // Listeners get this before anything is reset
        this.callEvent("reset", system);
        this.stopAll();
        // Reset MIDI parameters
        this.setMIDIParameter("system", system);
        for (const parameter of [
            "volume",
            "pan",
            "keyShift",
            "fineTune"
        ] as const)
            this.setMIDIParameter(
                parameter,
                DEFAULT_GLOBAL_MIDI_PARAMETERS[parameter]
            );
        // Reset private props
        // The F5 port select stays, it belongs to the live input, not to the synthesizer state
        this.tunings.fill(-1); // Set all to no change
        // Clear the GS effects, then set their defaults
        const locks = this.systemParameters;
        if (!locks.gsReverbLock) this.gsReverbProcessor.reset();
        if (!locks.gsChorusLock) this.gsChorusProcessor.reset();
        if (!locks.gsDelayLock) this.gsDelayProcessor.reset();
        // Hall2 default
        this.setGSMacro("gsReverb", 4);
        // Chorus3 default
        this.setGSMacro("gsChorus", 2);
        // Delay1 default
        this.setGSMacro("gsDelay", 0);
        const report = <E extends EffectChangeEvent["effect"]>(
            effect: E,
            parameters: Partial<
                Record<
                    Extract<EffectChangeEvent, { effect: E }>["parameter"],
                    number | string
                >
            >
        ) => {
            for (const [parameter, value] of Object.entries(parameters))
                this.callEvent("effectChange", {
                    effect,
                    parameter,
                    value
                } as EffectChangeEvent);
        };
        if (!locks.gsEqualizerLock) {
            this.gsEqualizerProcessor.reset();
            Object.assign(this.gsEqualizerProcessor, DEFAULT_GS_EQUALIZER);
            report("gsEqualizer", DEFAULT_GS_EQUALIZER);
        }
        if (!locks.gsInsertionLock) {
            this.gsInsertionBlock.reset();
            report("gsInsertion", { type: this.gsInsertionBlock.getType() });
        }

        // Reset XG params
        if (!locks.xgReverbLock) {
            const reverb = this.xgReverbBlock;
            reverb.reset();
            report("xgReverb", {
                type: reverb.getType(),
                return: reverb.return,
                pan: reverb.pan
            });
        }
        if (!locks.xgChorusLock) {
            const chorus = this.xgChorusBlock;
            chorus.reset();
            report("xgChorus", {
                type: chorus.getType(),
                return: chorus.return,
                pan: chorus.pan,
                sendToReverb: chorus.sendToReverb
            });
        }
        if (!locks.xgVariationLock) {
            const variation = this.xgVariationBlock;
            variation.reset();
            this.xgVariationPartChannel = -1;
            report("xgVariation", {
                type: variation.getType(),
                return: variation.return,
                pan: variation.pan,
                sendToReverb: variation.sendToReverb,
                sendToChorus: variation.sendToChorus,
                connection: variation.insertionMode ? "insertion" : "system",
                partNumber: variation.partNumber
            });
        }
        if (!locks.xgInsertionLock) {
            for (
                let insertionNumber = 0;
                insertionNumber < this.xgInsertionBlocks.length;
                insertionNumber++
            ) {
                const insertion = this.xgInsertionBlocks[insertionNumber];
                insertion.reset();
                this.xgInsertionPartChannels[insertionNumber] = -1;
                this.callEvent("effectChange", {
                    effect: "xgInsertion",
                    insertionNumber,
                    parameter: "type",
                    value: insertion.getType()
                });
                this.callEvent("effectChange", {
                    effect: "xgInsertion",
                    insertionNumber,
                    parameter: "partNumber",
                    value: insertion.partNumber
                });
            }
        }

        // Reset GS user drums
        if (!locks.userDrumLock)
            for (const userDrum of this.soundBankManager.userDrumSets)
                userDrum.reset();

        // Reset channels
        // Do not send CC changes as we call reset
        for (const ch of this.midiChannels) ch.reset(false, clearToneMaps);

        // The GS delay stops at a reset, and its reset above leaves no tail for later.
        // A locked delay keeps its line and runs on, since the lock switches it back on below.
        this.gsDelayActive = false;
        this.gsDelaySend.fill(0);
        this.gsDelayInput.fill(0);
        // Update if the effects should still be active.
        this.updateActiveGSEffects();
    }

    /**
     * Renders Float32 PCM audio data to stereo outputs; buffer size must be equal or smaller than {@link SynthProcessorOptions.maxBufferSize `maxBufferSize`}.
     * All float arrays must have the same length.
     *
     * The audio is added to the existing contents of the output arrays,
     * so make sure to clear them when reusing them.
     *
     * > **Warning**
     * >
     * > This method renders a single quantum of audio.
     * > The LFOs and envelopes are only processed at the beginning.
     * > `sampleCount` cannot exceed `maxBufferSize`. Larger values will throw an exception!
     *
     * > **Tip**
     * >
     * > The legacy `processSplit` method has been superseded in 4.4.0 by process with visualization channels.
     * > This approach allows visualization with insertion effects and upcoming EQ.
     *
     * @param left The left output buffer for PCM data.
     * @param right The right output buffer for PCM data.
     * @param startIndex The offset at which to start rendering audio in the provided arrays. Default is 0.
     * @param sampleCount The number of samples to render.
     * Default is the entire length, starting from `startIndex`.
     * @param channelOutputs optional stereo channel outputs with dry (no effects) PCM data of specific channels.
     * These shouldn't be added to the `left` and `right` outputs. Recommended use-case is visualization.
     */
    public process(
        left: Float32Array,
        right: Float32Array,
        startIndex = 0,
        sampleCount = 0,
        channelOutputs?: Float32Array[][]
    ) {
        /**
         * The main rendering pipeline, renders all voices and processes the effects:
         * ```
         *                   ┌────────────────────────────────┐
         *                   │        Voice Processor         │
         *                   └───────────────┬────────────────┘
         *                                   │
         *                   ┌───────────────┴────────────────┐
         *                   │      Insertion Processor       │
         *                   │      (Bypass or Process)       │
         *                   └───────────────┬────────────────┘
         *                                   │
         *              ┌──────────┬─────────┼────────────────────────┐
         *              │          │         │                        │
         *              │          │         v                        │
         *              │          │ ┌───────┴───────┐                │
         *              │          │ │    Chorus     │                │
         *              │          │ │   Processor   ├──────────┐     │
         *              │          │ └─┬──────────┬──┘          │     │
         *         ┌────┴────┐     │   │          │             │     │
         *         │Equalizer│     │   │          │             │     │
         *         │or Bypass│     │   │          │             │     │
         *         └────┬────┘     │   │          │             │     │
         *              │          │   │          v             v     v
         *              │          │   │ ┌────────┴───────┐   ┌─┴─────┴────────┐
         *              │          └───┼>┤     Delay      ├─>>┤     Reverb     │
         *              │              │ │   Processor    │   │   Processor    │
         *              │              │ └────────┬───────┘   └───────┬────────┘
         *              │              │          │                   │
         *              │              │          │                   │
         *              │              │          │                   │
         *              │              │          │                   │
         *              v              v          v                   v
         *    ┌─────────┴──────────────┴──────────┴───────────────────┴────┐
         *    │                        Stereo Output                       │
         *    └────────────────────────────────────────────────────────────┘
         * ```
         */
        // Process event queue
        if (this.eventQueue.length > 0) {
            const time = this.currentTime;
            while (this.eventQueue[0]?.time <= time) {
                const q = this.eventQueue.shift();
                if (q) {
                    this.processMessageInternal(q.message, q.port);
                }
            }
        }

        // Validate
        startIndex = Math.max(startIndex, 0);
        sampleCount ||= left.length - startIndex;
        if (sampleCount > this.maxBufferSize)
            throw new Error(
                `Requested ${sampleCount} samples, but maxBufferSize is ${this.maxBufferSize}`
            );

        const isXG = this.midiParameters.system === "xg";
        const variationInsertion = this.xgVariationBlock.insertionMode;
        const fx = this.systemParameters.effectsEnabled;
        const eq = fx && !isXG;

        // For XG, renderVoice always checks if insertion is assigned to bypass effect sends
        // Cache it here
        if (isXG && fx) {
            for (const channel of this.midiChannels)
                channel.xgInsertionAssigned = false;

            for (const part of this.xgInsertionPartChannels) {
                const channel = this.midiChannels[part];
                if (channel) channel.xgInsertionAssigned = true;
            }
            if (variationInsertion) {
                const channel = this.midiChannels[this.xgVariationPartChannel];
                if (channel) channel.xgInsertionAssigned = true;
            }
        }

        // Clear the buffers
        // (The effect inputs are overwritten with the voice sends after rendering)
        if (this.gsInsertionActive) {
            this.insertionInputL.fill(0);
            this.insertionInputR.fill(0);
        }
        if (eq) {
            this.equalizerInputL.fill(0);
            this.equalizerInputR.fill(0);
        }
        for (const c of this.midiChannels) {
            // And voice count
            c.clearVoiceCount();
            // Silent channels are already cleared
            if (!c.outputDirty) {
                continue;
            }

            c.outputRight.fill(0);
            c.outputLeft.fill(0);
            c.outputDirty = false;
        }
        this._voiceCount = 0;

        // Process voices
        const cap = this.systemParameters.voiceCap;
        const outputCount = channelOutputs?.length ?? 0;
        for (let i = 0; i < cap; i++) {
            const v = this.voices[i];
            if (!v.isActive) continue;
            const ch = this.midiChannels[v.channel];

            ch.renderVoice(v, this.currentTime, sampleCount);

            // Update voice count
            ch.voiceCount++;
            ch.outputDirty = true;
            this._voiceCount++;
        }
        for (const c of this.midiChannels) {
            if (!(c.voiceSendBufferCount > 0)) {
                continue;
            }

            for (let i = 0; i < c.voiceSendBufferCount; i++)
                mixVoiceSendBuffer(c, c.voiceSendBuffers[i], sampleCount);
            c.voiceSendBufferCount = 0;
        }

        // Move the voice sends into the effect inputs
        if (isXG) {
            // Not worth inlining after testing with node
            moveSends(this.xgReverbSendL, this.xgReverbInputL, sampleCount);
            moveSends(this.xgReverbSendR, this.xgReverbInputR, sampleCount);
            moveSends(this.xgChorusSendL, this.xgChorusInputL, sampleCount);
            moveSends(this.xgChorusSendR, this.xgChorusInputR, sampleCount);
            moveSends(
                this.xgVariationSendL,
                this.xgVariationInputL,
                sampleCount
            );
            moveSends(
                this.xgVariationSendR,
                this.xgVariationInputR,
                sampleCount
            );
        } else {
            moveSends(this.gsReverbSend, this.gsReverbInput, sampleCount);
            moveSends(this.gsChorusSend, this.gsChorusInput, sampleCount);
            if (this.gsDelayActive)
                moveSends(this.gsDelaySend, this.gsDelayInput, sampleCount);
        }

        // Process insertion effects
        if (isXG && fx) {
            for (let i = 0; i < this.xgInsertionBlocks.length; i++) {
                const channel =
                    this.midiChannels[this.xgInsertionPartChannels[i]];
                if (channel)
                    this.processXGInsertion(
                        this.xgInsertionBlocks[i],
                        channel,
                        sampleCount
                    );
            }

            // Variation is processed last
            // See MU128 manual, page 154
            if (variationInsertion) {
                const channel = this.midiChannels[this.xgVariationPartChannel];
                if (channel)
                    this.processXGInsertion(
                        this.xgVariationBlock,
                        channel,
                        sampleCount
                    );
            }

            // If a channel has insertion assigned (or variation in insertion mode) then its sends are routed globally (not in renderVoice)
            // If effectsEnabled is false it does not matter, so the code here can also be skipped.
            // The reverb and chorus gains apply here too, like they do in renderVoice
            const { reverbGain, chorusGain } = this.systemParameters;
            for (const ch of this.midiChannels) {
                if (!ch.xgInsertionAssigned) continue;

                const revSend =
                    (reverbGain *
                        (ch.midiControllers[MIDIControllers.reverbDepth] >>
                            7)) /
                    127;
                const choSend =
                    (chorusGain *
                        (ch.midiControllers[MIDIControllers.chorusDepth] >>
                            7)) /
                    127;
                if (revSend <= 0 && choSend <= 0) continue;

                const { outputLeft, outputRight } = ch;
                for (let i = 0; i < sampleCount; i++) {
                    const wetL = outputLeft[i];
                    const wetR = outputRight[i];
                    this.xgReverbInputL[i] += wetL * revSend;
                    this.xgReverbInputR[i] += wetR * revSend;
                    this.xgChorusInputL[i] += wetL * choSend;
                    this.xgChorusInputR[i] += wetR * choSend;
                }
            }
        }

        // Mix channel data
        for (let channel = 0; channel < this.midiChannels.length; channel++) {
            const ch = this.midiChannels[channel];
            // Nothing to mix
            if (!ch.outputDirty) continue;
            const { outputLeft, outputRight, midiParameters } = ch;
            // Mix visualization first
            if (outputCount) {
                const out = channelOutputs![channel % outputCount];
                const outL = out[0];
                const outR = out[1];

                for (let i = 0; i < sampleCount; i++) {
                    const idx = startIndex + i;
                    outL[idx] += outputLeft[i];
                    outR[idx] += outputRight[i];
                }
            }

            // Straight into the insertion EFX, but only if it is active
            if (midiParameters.efxAssign && fx && this.gsInsertionActive) {
                const insertionL = this.insertionInputL;
                const insertionR = this.insertionInputR;
                // Index is 0-based here as it's internal
                for (let i = 0; i < sampleCount; i++) {
                    insertionL[i] += outputLeft[i];
                    insertionR[i] += outputRight[i];
                }
                continue;
            }

            // Into the equalizer instead of the output
            if (eq && midiParameters.eqEnabled) {
                const equalizerL = this.equalizerInputL;
                const equalizerR = this.equalizerInputR;
                for (let i = 0; i < sampleCount; i++) {
                    equalizerL[i] += outputLeft[i];
                    equalizerR[i] += outputRight[i];
                }
                continue;
            }

            // Dry level is only active in XG with variation connection set to SYSTEM.
            if (isXG && !variationInsertion) {
                // Mix down taking dry level into account
                const gain = midiParameters.dryLevel / 127;
                for (let i = 0; i < sampleCount; i++) {
                    const idx = startIndex + i;
                    left[idx] += outputLeft[i] * gain;
                    right[idx] += outputRight[i] * gain;
                }
            } else {
                // Mix down normally
                for (let i = 0; i < sampleCount; i++) {
                    const idx = startIndex + i;
                    left[idx] += outputLeft[i];
                    right[idx] += outputRight[i];
                }
            }
        }

        // Process effects
        // An effect that does not run stands still, so what was left in it plays on once it runs again
        // This happens while the effects are disabled, and to a locked effect while the other system is selected
        if (fx) {
            const {
                gsChorusInput,
                gsDelayInput,
                gsReverbInput,
                insertionInputR,
                insertionInputL
            } = this;

            if (isXG) {
                // Variation system first, feeds the chorus and reverb
                if (!variationInsertion) {
                    this.xgVariationBlock.process(
                        this.xgVariationInputL,
                        this.xgVariationInputR,
                        left,
                        right,
                        this.xgChorusInputL,
                        this.xgChorusInputR,
                        this.xgReverbInputL,
                        this.xgReverbInputR,
                        startIndex,
                        sampleCount
                    );
                }
                // Chorus feeds reverb, reverb goes straight to the output
                this.xgChorusBlock.process(
                    this.xgChorusInputL,
                    this.xgChorusInputR,
                    left,
                    right,
                    this.xgReverbInputL,
                    this.xgReverbInputR,
                    startIndex,
                    sampleCount
                );

                // Reverb last, doesn't feed to anything.
                this.xgReverbBlock.process(
                    this.xgReverbInputL,
                    this.xgReverbInputR,
                    left,
                    right,
                    startIndex,
                    sampleCount
                );
            } else {
                // Insertion first
                if (this.gsInsertionActive) {
                    const insertion = this.gsInsertionBlock;
                    // The send EQ switch routes the insertion output into the equalizer
                    const toEqualizer = eq && insertion.sendEQSwitch;
                    insertion.process(
                        insertionInputL,
                        insertionInputR,
                        toEqualizer ? this.equalizerInputL : left,
                        toEqualizer ? this.equalizerInputR : right,
                        gsReverbInput,
                        gsChorusInput,
                        gsDelayInput,
                        toEqualizer ? 0 : startIndex,
                        sampleCount
                    );
                }

                // Then the equalizer, the system effects do not pass through it
                if (eq) {
                    this.gsEqualizerProcessor.process(
                        this.equalizerInputL,
                        this.equalizerInputR,
                        left,
                        right,
                        startIndex,
                        sampleCount
                    );
                }

                // Chorus first, it feeds to reverb and delay
                this.gsChorusProcessor.process(
                    gsChorusInput,
                    left,
                    right,
                    gsReverbInput,
                    gsDelayInput,
                    startIndex,
                    sampleCount
                );
                if (this.gsDelayActive) {
                    // Process delay
                    this.gsDelayProcessor.process(
                        gsDelayInput,
                        left,
                        right,
                        gsReverbInput,
                        startIndex,
                        sampleCount
                    );
                }
                // Finally process the reverb processor (it goes directly into the output buffer)
                this.gsReverbProcessor.process(
                    gsReverbInput,
                    left,
                    right,
                    startIndex,
                    sampleCount
                );
            }
        }

        // Advance the time appropriately
        // @ts-expect-error This is readonly to consumers
        this.currentTime += sampleCount * this.sampleTime;
    }

    /**
     * Loads the voices for these keys, so the first notes that need them play without a delay.
     * The sequencer does this by default for the songs it loads (it can be disabled: {@link SpessaSynthSequencer.preload}).
     * @param used The presets and their keys and velocities, for example from {@link BasicMIDI.getUsedProgramsAndKeys}
     * with the {@link SpessaSynthProcessor.soundBankManager} of this synthesizer.
     *
     * @example
     *
     * ```ts
     * synth.preload(midi.getUsedProgramsAndKeys(synth.soundBankManager, 0));
     * ```
     */
    public preload(used: PresetsWithKeyCombinations<SynthesizerPatch>) {
        SpessaLog.groupCollapsed(`%cPreloading samples...`, ConsoleColors.info);
        try {
            for (const [preset, keys] of used) {
                SpessaLog.info(
                    `%cPreloading used samples on %c${preset.name}%c...`,
                    ConsoleColors.info,
                    ConsoleColors.recognized,
                    ConsoleColors.info
                );
                for (const [midiNote, velocities] of keys)
                    for (const velocity of velocities)
                        this.getVoicesForPreset(preset, midiNote, velocity);
            }
        } finally {
            SpessaLog.groupEnd();
        }
    }

    /**
     * Gets voices for a preset.
     * @param preset The preset to get voices for.
     * @param midiNote The MIDI note to use.
     * @param velocity The velocity to use.
     * @returns Output is an array of voices.
     * @internal
     */
    public getVoicesForPreset(
        preset: SynthesizerPatch,
        midiNote: number,
        velocity: number
    ): CachedVoiceList {
        const key = this.getCachedVoiceIndex(preset, midiNote, velocity);
        let voices = this.cachedVoices.get(key);
        if (voices === undefined) {
            // Not cached, create the voices
            voices = new Array<CachedVoice>();
            for (const voiceParams of preset.getVoiceParameters(
                midiNote,
                velocity
            )) {
                voices.push(
                    new CachedVoice(
                        voiceParams,
                        midiNote,
                        velocity,
                        this.sampleRate
                    )
                );
            }
            this.cachedVoices.set(key, voices);
        }
        if (this.decodedSamples.enabled) {
            for (const v of voices) {
                // A sample played as silence has no data to keep
                if (v.sampleData)
                    this.decodedSamples.touch(
                        v.sample,
                        key,
                        v.sampleData.byteLength
                    );
            }
        }
        return voices;
    }

    /**
     * Updates the synthesizer after the added sound banks were edited.
     * It rebuilds the preset list, clears the voice cache,
     * and points every channel at the current preset for its patch.
     *
     * Unlike adding a sound bank, this does not reset the synthesizer or send program changes,
     * so playback continues. Voices that are already playing keep the old data until they end.
     *
     * > **Tip**
     * >
     * > Call it after adding, removing or renumbering presets in a sound bank that is already added.
     * > For edits inside existing presets, {@link clearCache} is enough.
     */
    public refreshPresets() {
        this.soundBankManager.refresh();
    }

    /**
     * Clears the synthesizer's voice cache.
     * This can be used to hear the changes after editing a {@link BasicSoundBank}
     */
    public clearCache() {
        this.cachedVoices.clear();
        // A default modulator edited in place may change which ones are duplicates
        for (const entry of this.soundBankManager.soundBankList)
            entry.soundBank.clearDefaultModulatorCache();
    }

    /**
     * Copied callback so MIDI channels can call it.
     * @internal
     */
    public callEvent<K extends keyof SynthesizerEvent>(
        type: K,
        data: SynthesizerEvent[K]
    ) {
        if (!this.systemParameters.eventsEnabled) return;
        const event = { type, data } as SynthesizerEventCallback;
        this.onEventCall?.(event);
    }

    /**
     * @internal
     * Checks if we can disable insertion and delay effects.
     */
    public updateActiveGSEffects() {
        // Locked effects are always active.
        // Otherwise, a fresh synthesizer would keep them disabled for the entire offline render.
        // And it's just an optimization case, so always active is fine.
        this.gsInsertionActive =
            this.systemParameters.gsInsertionLock ||
            this.midiChannels.some((c) => c.midiParameters.efxAssign);
        // The delay only switches on here, and a reset switches it off.
        // Most GS, GM and GM2 files never use it, and once one does, stopping it would freeze its tail
        // And play the rest of it the next time something sends to it.
        // A voice with a variation send switches it on too (render_voice.ts).
        if (
            this.systemParameters.gsDelayLock ||
            (this.midiParameters.system !== "xg" &&
                (this.gsChorusProcessor.sendLevelToDelay > 0 ||
                    this.gsInsertionBlock.sendLevelToDelay > 0 ||
                    this.midiChannels.some(
                        (c) =>
                            c.midiControllers[MIDIControllers.variationDepth] >
                            0
                    )))
        ) {
            this.gsDelayActive = true;
        }
    }

    /**
     * Removes every cached voice of the given patch.
     * @internal
     */
    public purgeCachedPatch(patch: MIDIPatch) {
        // The patch occupies the lowest digits of the cache key (below 256 * 128 * 128)
        const patchKey = this.getCachedVoiceIndex(patch, 0, 0);
        for (const key of this.cachedVoices.keys()) {
            if (key % 4_194_304 === patchKey) this.cachedVoices.delete(key);
        }
    }

    /**
     * Sets a global MIDI parameter of the synthesizer.
     * @param parameter The type of the global MIDI parameter to set.
     * @param value The value to set for the global MIDI parameter.
     * @internal
     */
    protected setMIDIParameter<P extends keyof GlobalMIDIParameter>(
        parameter: P,
        value: GlobalMIDIParameter[P]
    ) {
        // Patched with the actual function in the constructor.
        void parameter;
        void value;
    }

    /**
     * @internal
     */
    protected setUserDrumSetParam<K extends keyof UserDrumSetParameter>(
        drumSet: number,
        midiNote: number,
        parameter: K,
        value: UserDrumSetParameter[K]
    ) {
        const set = this.soundBankManager.userDrumSets[drumSet];
        // Optimization for bulk dump
        // Testcase FADED88.mid
        if (set.keyParams[midiNote][parameter] === value) {
            return;
        }
        set.keyParams[midiNote][parameter] = value;
        this.callEvent("userDrumSetChange", {
            midiNote,
            drumSet,
            parameter,
            value
        } as UserDrumSetChangeEvent);
        SpessaLog.gsInfo(
            `User Drum Set ${drumSet} ${parameter}, key ${midiNote}`,
            value.toString()
        );
    }

    /**
     * Allocates new voices.
     * @param count
     * @internal
     */
    protected allocateNewVoices(count: number) {
        for (let i = 0; i < count; i++)
            this.voices.push(new Voice(this.sampleRate, this.maxBufferSize));
    }

    /**
     * Processes an XG insertion block in-place on a channel's output.
     * Channel outputs are double precision, while insertion blocks take float32 buffers.
     * @param block The insertion block to process.
     * @param channel The channel assigned to the block.
     * @param sampleCount The number of samples to process.
     */
    private processXGInsertion(
        block: XGInsertionBlock,
        channel: MIDIChannel,
        sampleCount: number
    ) {
        const bufferL = this.xgInsertionBufferL;
        const bufferR = this.xgInsertionBufferR;
        const { outputLeft, outputRight } = channel;
        for (let i = 0; i < sampleCount; i++) {
            bufferL[i] = outputLeft[i];
            bufferR[i] = outputRight[i];
        }
        block.processInsertion(bufferL, bufferR, sampleCount);
        for (let i = 0; i < sampleCount; i++) {
            outputLeft[i] = bufferL[i];
            outputRight[i] = bufferR[i];
        }
        // The insertion output (including its tail) is now in the channel
        channel.outputDirty = true;
    }

    private createMIDIChannelInternal(sendEvent: boolean) {
        const channel: MIDIChannel = new MIDIChannel(
            this,
            this.defaultPreset,
            this.drumPreset,
            this.midiChannels.length
        );
        this.midiChannels.push(channel);
        this.receiversDirty = true;
        // Channel is added first, then reset
        if (sendEvent) this.callEvent("channelAdded", undefined);
        // New channels need the default controllers, otherwise they are silent (CC7 = 0)
        channel.reset(false);
    }

    private processMessageInternal(message: SysExAcceptedArray, port: number) {
        const byte = message[0] as MIDIMessageType;
        // Port select (Falcosoft MIDI Player), F0 F5 pp F7 with a 1-based port
        // https://www.vogons.org/viewtopic.php?p=1404746#p1404746
        if (byte === MIDIMessageTypes.systemExclusive && message[1] === 0xf5) {
            const pp = message[2];
            if (pp === undefined || pp > 0x7f) {
                SpessaLog.info(
                    "%cInvalid port select ignored.",
                    ConsoleColors.warn
                );
                return;
            }
            // 00 is treated as the first port
            this.portSelect = Math.max(0, pp - 1);
            this.createLivePort(this.portSelect);
            return;
        }
        // The port select replaces the port of every live message
        if (this.portSelect >= 0) port = this.portSelect;
        // Only channel messages and SysEx create the port's channels, a clock or stray data byte on a high port must not.
        // Any SysEx creates them, so a part setup sent before the port's first note reaches its part
        if (byte >= 0x80 && byte <= 0xf0) this.createLivePort(port);
        let status: MIDIMessageType;
        let channel = 0;
        if (byte >= 0x80 && byte < 0xf0) {
            // Voice message
            status = (byte & 0xf0) as MIDIMessageType;
            channel = byte & 0x0f;
        } else {
            status = byte;
        }

        // A port without channels (-1) receives no channel messages
        if (port < 0 && status < MIDIMessageTypes.systemExclusive) return;
        channel += port * 16;
        // Process the event
        switch (status) {
            case MIDIMessageTypes.noteOn: {
                const velocity = message[2];
                if (velocity > 0) {
                    this.noteOn(channel, message[1], velocity);
                } else {
                    this.noteOff(channel, message[1]);
                }
                break;
            }

            case MIDIMessageTypes.noteOff: {
                this.noteOff(channel, message[1]);
                break;
            }

            case MIDIMessageTypes.pitchWheel: {
                // LSB | (MSB << 7)
                this.pitchWheel(channel, (message[2] << 7) | message[1]);
                break;
            }

            case MIDIMessageTypes.controllerChange: {
                this.controllerChange(
                    channel,
                    message[1] as MIDIController,
                    message[2]
                );
                break;
            }

            case MIDIMessageTypes.programChange: {
                this.programChange(channel, message[1]);
                break;
            }

            case MIDIMessageTypes.polyPressure: {
                this.polyPressure(channel, message[1], message[2]);
                break;
            }

            case MIDIMessageTypes.channelPressure: {
                this.channelPressure(channel, message[1]);
                break;
            }

            case MIDIMessageTypes.systemExclusive: {
                this.systemExclusive(new IndexedByteArray(message.slice(1)), {
                    port
                });
                break;
            }

            case MIDIMessageTypes.reset: {
                this.reset();
                break;
            }

            default: {
                break;
            }
        }
    }

    /**
     * Creates the channels of a live input port the synthesizer doesn't have yet.
     * @param port The port, -1 has no channels.
     */
    private createLivePort(port: number) {
        const needed = (port + 1) * 16;
        if (this.midiChannels.length >= needed) return;
        SpessaLog.info(
            `%cLive input on port %c${port}%c. Creating its channels!`,
            ConsoleColors.info,
            ConsoleColors.value,
            ConsoleColors.info
        );
        while (this.midiChannels.length < needed) this.createMIDIChannel();
    }

    private updatePresetList(resetSynth: boolean) {
        const mainFont = this.soundBankManager.presetList;
        this.clearCache();
        this.callEvent("presetListChange", mainFont);
        this.getDefaultPresets();
        for (const c of this.midiChannels) {
            if (!resetSynth) {
                // Only point the channel at the new preset object.
                // No program change, so controllers, drum parameters and playing voices stay as they are
                const preset = this.soundBankManager.getPlayedPreset(
                    c.lookupPatch,
                    c.channelSystem,
                    isDefaultDrumPart(c.channel)
                );
                if (preset) c.preset = preset;
                continue;
            }
            if (!c.systemParameters.presetLock) {
                c.programChange(c.patch.program);
                continue;
            }
            // A locked channel keeps its patch and the system it was locked in, also while there is no sound bank.
            // A program change would look up the MIDI patch in the current system,
            // Which can turn a locked drum kit melodic.
            // It gets unlocked for a moment, because the new preset can turn it into a drum channel or back
            const { lockedSystem } = c;
            c.setSystemParameter("presetLock", false);
            selectPreset.call(c, lockedSystem);
            c.setSystemParameter("presetLock", true);
            c.lockedSystem = lockedSystem;
            c.updateInternalParams();
        }
        if (resetSynth) this.reset();
    }

    private getDefaultPresets() {
        // Override this to XG, to set the default preset to NOT be XG drums!
        this.defaultPreset = this.soundBankManager.getPlayedPreset(
            {
                bankLSB: 0,
                bankMSB: 0,
                program: 0,
                isGMGSDrum: false
            },
            "xg"
        );
        this.drumPreset = this.soundBankManager.getPlayedPreset(
            {
                bankLSB: 0,
                bankMSB: 0,
                program: 0,
                isGMGSDrum: true
            },
            "gs"
        );
    }

    private getCachedVoiceIndex(
        patch: MIDIPatch,
        midiNote: number,
        velocity: number
    ) {
        const { isGMGSDrum, program, bankLSB } = patch;
        // Bank MSB is 0-127, GM/GS drums use 128-255 so they stay apart from melodic patches
        // The drum MSB and LSB both pick the kit
        const bankMSB = isGMGSDrum ? 128 + patch.bankMSB : patch.bankMSB;
        // 256x128x128x128x128 array!
        return (
            bankMSB + // 1
            bankLSB * 256 + // 256 * 128 ^ 0
            program * 32_768 + // 256 * 128 ^ 1
            4_194_304 * midiNote + // 256 * 128 ^ 2
            536_870_912 * velocity // 256 * 128 ^ 3
        );
    }
}
