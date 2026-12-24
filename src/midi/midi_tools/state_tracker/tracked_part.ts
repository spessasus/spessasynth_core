import type {
    MIDIPatch,
    MIDIPatchFull
} from "../../../soundbank/basic_soundbank/midi_patch";
import { CONTROLLER_TABLE_SIZE } from "../../../synthesizer/audio_engine/synth_constants";
import { DEFAULT_CHANNEL_MIDI_PARAMETERS } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import {
    defaultRxChannel,
    defaultRxPort,
    isDefaultDrumPart
} from "./part_rules";

/**
 * The state the MIDI state tracker keeps for one part, named after the fields of the synthesizer's MIDIChannel.
 * @internal
 */
export class TrackedPart {
    /**
     * The absolute part index (the channel number of the part's own address).
     */
    public readonly channel;
    /**
     * The requested patch, like MIDIChannel.patch.
     */
    public readonly patch: MIDIPatch = {
        bankMSB: 0,
        bankLSB: 0,
        program: 0,
        isGMGSDrum: false
    };
    /**
     * The last preset the lookup picked, undefined without a lookup or when it found none.
     * Never a user drum set, see {@link userDrumSet}.
     */
    public preset: Readonly<MIDIPatchFull> | undefined = undefined;
    /**
     * If the part has a preset (MIDIChannel.preset is set). Always true without a lookup.
     */
    public hasPreset = false;
    /**
     * MIDIChannel.drumChannel.
     */
    public drumFlag = false;
    /**
     * The drum map (part mode).
     */
    public drumMap = DEFAULT_CHANNEL_MIDI_PARAMETERS.drumMap;
    /**
     * The GS user drum set the part plays: -1 for none, 0 or 1.
     */
    public userDrumSet = -1;
    /**
     * The 14-bit controller table, like MIDIChannel.midiControllers.
     */
    public readonly controllers = new Int16Array(CONTROLLER_TABLE_SIZE);
    /**
     * If the last selected parameter is registered (RPN), MIDIChannel.lastParameterIsRegistered.
     */
    public isRegistered = true;
    /**
     * The bank select of the last program change. {@link patch} has the received one, which the next program change uses.
     */
    public programBankMSB = 0;
    public programBankLSB = 0;
    /**
     * The pitch wheel (0-16,383).
     */
    public pitchWheel = DEFAULT_CHANNEL_MIDI_PARAMETERS.pitchWheel;
    /**
     * The channel pressure.
     */
    public pressure = DEFAULT_CHANNEL_MIDI_PARAMETERS.pressure;
    /**
     * The part's key shift in semitones (midiParameters.keyShift).
     */
    public keyShift = DEFAULT_CHANNEL_MIDI_PARAMETERS.keyShift;
    /**
     * The part's fine tune in cents (midiParameters.fineTune).
     */
    public fineTune = DEFAULT_CHANNEL_MIDI_PARAMETERS.fineTune;
    /**
     * The part's velocity sense depth (midiParameters.velocitySenseDepth).
     */
    public velocitySenseDepth =
        DEFAULT_CHANNEL_MIDI_PARAMETERS.velocitySenseDepth;
    /**
     * The part's velocity sense offset (midiParameters.velocitySenseOffset).
     */
    public velocitySenseOffset =
        DEFAULT_CHANNEL_MIDI_PARAMETERS.velocitySenseOffset;
    /**
     * The received GS TONE MAP-0 NUMBER (midiParameters.toneMap0).
     */
    public toneMap0 = DEFAULT_CHANNEL_MIDI_PARAMETERS.toneMap0;
    /**
     * The TONE MAP-0 NUMBER in effect, MIDIChannel.activeToneMap: the received one at the last program change of a
     * melodic part. The MIDI resets keep it.
     */
    public activeToneMap = DEFAULT_CHANNEL_MIDI_PARAMETERS.toneMap0;
    /**
     * The GS PITCH OFFSET FINE in Hz (midiParameters.pitchOffsetFine).
     */
    public pitchOffsetFine = DEFAULT_CHANNEL_MIDI_PARAMETERS.pitchOffsetFine;
    /**
     * The absolute channel the part receives, -1 is OFF.
     */
    public rxChannel;
    /**
     * The port the part listens to (GS CHANNEL MSG RX PORT).
     */
    public rxPort;
    /**
     * The last note for portamento, MIDIChannel.lastPortamentoNote. -1 is none.
     */
    public portamentoNote = -1;
    /**
     * If a note set {@link portamentoNote} (not CC 84 or a reset).
     */
    public portamentoNoteFromNote = false;
    /**
     * A CC 84 is pending: the next note glides even with portamento off, MIDIChannel.portamentoForce.
     */
    public portamentoForce = false;
    /**
     * The poly mode (midiParameters.polyMode), false is MONO ON.
     */
    public polyMode = DEFAULT_CHANNEL_MIDI_PARAMETERS.polyMode;
    /**
     * The keys held, by note number, like MIDIChannel.playingNotes. Mono mode plays the highest one again.
     */
    public readonly playingNotes = new Array<boolean>(128).fill(false);
    /**
     * The note a mono part plays, MIDIChannel.lastMonoNote. -1 is none.
     */
    public lastMonoNote = -1;
    /**
     * The velocity of the last note a mono part played, MIDIChannel.lastMonoVelocity (the received velocity,
     * before the velocity sense). A reset keeps it, like the synthesizer.
     */
    public lastMonoVelocity = 0;

    /**
     * @param channel The absolute part index.
     */
    public constructor(channel: number) {
        this.channel = channel;
        this.rxChannel = defaultRxChannel(channel);
        this.rxPort = defaultRxPort(channel);
        this.initialize();
    }

    /**
     * Puts the part in the state of a newly created synthesizer channel, before its first reset.
     * Mirrors the constructor of MIDIChannel: drum part 10 starts as a drum channel with the drum preset.
     */
    public initialize() {
        const drums = isDefaultDrumPart(this.channel);
        this.patch.bankMSB = 0;
        this.patch.bankLSB = 0;
        this.patch.program = 0;
        this.patch.isGMGSDrum = drums;
        this.programBankMSB = 0;
        this.programBankLSB = 0;
        this.preset = undefined;
        this.hasPreset = false;
        this.drumFlag = drums;
        this.drumMap = DEFAULT_CHANNEL_MIDI_PARAMETERS.drumMap;
        this.userDrumSet = -1;
        this.controllers.fill(0);
        this.isRegistered = true;
        this.pitchWheel = DEFAULT_CHANNEL_MIDI_PARAMETERS.pitchWheel;
        this.pressure = DEFAULT_CHANNEL_MIDI_PARAMETERS.pressure;
        this.keyShift = DEFAULT_CHANNEL_MIDI_PARAMETERS.keyShift;
        this.fineTune = DEFAULT_CHANNEL_MIDI_PARAMETERS.fineTune;
        this.velocitySenseDepth =
            DEFAULT_CHANNEL_MIDI_PARAMETERS.velocitySenseDepth;
        this.velocitySenseOffset =
            DEFAULT_CHANNEL_MIDI_PARAMETERS.velocitySenseOffset;
        this.toneMap0 = DEFAULT_CHANNEL_MIDI_PARAMETERS.toneMap0;
        this.activeToneMap = DEFAULT_CHANNEL_MIDI_PARAMETERS.toneMap0;
        this.pitchOffsetFine = DEFAULT_CHANNEL_MIDI_PARAMETERS.pitchOffsetFine;
        this.rxChannel = defaultRxChannel(this.channel);
        this.rxPort = defaultRxPort(this.channel);
        this.portamentoNote = -1;
        this.portamentoNoteFromNote = false;
        this.portamentoForce = false;
        this.polyMode = DEFAULT_CHANNEL_MIDI_PARAMETERS.polyMode;
        this.playingNotes.fill(false);
        this.lastMonoNote = -1;
        this.lastMonoVelocity = 0;
    }

    /**
     * Mirrors MIDIChannel.setDrumFlag: mono mode skips drum parts, so the note it played is forgotten.
     * @param isDrum If the part plays drums.
     */
    public setDrumFlag(isDrum: boolean) {
        if (this.drumFlag === isDrum) return;
        this.drumFlag = isDrum;
        this.lastMonoNote = -1;
    }

    /**
     * Mirrors the poly mode in setMIDIParameter: a mode switch starts mono mode without a note to take over.
     * The same mode again keeps the note.
     * @param polyMode The poly mode, false is MONO ON.
     */
    public setPolyMode(polyMode: boolean) {
        if (this.polyMode !== polyMode) this.lastMonoNote = -1;
        this.polyMode = polyMode;
    }
}
