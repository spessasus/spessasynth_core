/**
 * The analyzed MIDI messages: what {@link MIDIUtils.analyzeSysEx}, {@link MIDIUtils.analyzeRPN} and
 * {@link MIDIUtils.analyzeNRPN} return, and what {@link MIDIUtils.fromAnalyzedMessage} encodes.
 *
 * Each type matches the `type` string of its messages, like `GSReverbParam` for `"GS Reverb Param"`.
 *
 * The synthesizer reads every System Exclusive through {@link MIDIUtils.analyzeSysEx} and applies these results
 * (after its resets, device ID check and locks), so a message it acts on always has a type here.
 * Every result can be written back with {@link MIDIUtils.fromAnalyzedMessage}, except `Other` (an unknown RPN or NRPN).
 *
 * @group MIDI.Protocol
 * @module
 */
import type { GSInsertionParameter } from "../../synthesizer/audio_engine/effects/gs/interface/gs_insertion_block";
import type {
    GSChorusParameter,
    GSDelayParameter,
    GSEqualizerParameter,
    GSReverbParameter
} from "../../synthesizer/audio_engine/effects/gs/types";
import type { GlobalMIDIParameter } from "../../synthesizer/audio_engine/parameters/midi";
import type { MatrixDestination, MatrixSource, MIDIController } from "../enums";
import type {
    DrumParameter,
    SysExAcceptedArray,
    UserDrumSetParameter
} from "../types";
import type { ChannelMIDIParameter } from "../../synthesizer/audio_engine/channel/parameters/midi";
import type { XGVariationConnection } from "../../synthesizer/audio_engine/effects/xg/interface/xg_variation_block";

/**
 * The part a System Exclusive part message addresses.
 * It reaches that part whatever its Rx. channel is, like on the hardware.
 */
export interface PartAddress {
    /**
     * The part, numbered like the synthesizer's channels (it may be above 15 for multi-port setups).
     * It is resolved from the port the message arrived on, in groups of 4 ports.
     * It is -1 when the message reaches no part: the port is -1 (no channels),
     * or an XG part number above 63.
     */
    part: number;
}

/**
 * The MIDI channel of a channel message (a controller, a program change, an RPN or NRPN).
 * It reaches every part that receives this channel (its Rx. channel).
 */
export interface ChannelAddress {
    /**
     * The MIDI channel number (it may be above 15 for multi-port MIDI setups, 16 is the first channel of port B).
     */
    channel: number;
}

/**
 * The `Channel MIDI Param` parameters that have a channel message (a controller, an RPN or a channel voice message).
 * Only these can be sent to a {@link ChannelAddress}, the rest are System Exclusive part messages only.
 */
export type ChannelMessageParameter =
    | "pressure"
    | "pitchWheel"
    | "polyMode"
    | "randomPan"
    | "pitchWheelRange"
    | "modulationDepth"
    | "keyShift"
    | "fineTune";

/**
 * Represents an analyzed global MIDI parameter change message.
 */
export type GlobalMIDIParam = {
    [P in keyof GlobalMIDIParameter]: {
        /**
         * The message type identifier.
         */
        type: "Global MIDI Param";
        /**
         * The global MIDI parameter being modified.
         */
        parameter: P;
        /**
         * The new value of the global MIDI parameter.
         */
        value: GlobalMIDIParameter[P];
    };
}[keyof GlobalMIDIParameter];
/**
 * Represents an analyzed channel MIDI parameter change message.
 * A System Exclusive sets it for a {@link PartAddress}, an RPN or a channel message for a {@link ChannelAddress}.
 */
export type ChannelMIDIParam =
    | ({
          [P in Exclude<keyof ChannelMIDIParameter, "rxChannel">]: {
              /**
               * The message type identifier.
               */
              type: "Channel MIDI Param";
              /**
               * The channel MIDI parameter being modified.
               */
              parameter: P;
              /**
               * The new value of the channel MIDI parameter.
               */
              value: ChannelMIDIParameter[P];
          };
      }[Exclude<keyof ChannelMIDIParameter, "rxChannel">] &
          PartAddress)
    | ({
          /**
           * The message type identifier.
           */
          type: "Channel MIDI Param";
          /**
           * The channel the part receives (Rx. channel).
           */
          parameter: "rxChannel";
          /**
           * The channel, -1 is off.
           */
          value: number;
          /**
           * If the value is a channel (0-15) on the port the part listens to, like GS writes it.
           * Otherwise it is an absolute channel, like XG writes it (counted from the sender's group of 4 ports).
           */
          relative: boolean;
      } & PartAddress)
    | ({
          [P in ChannelMessageParameter]: {
              /**
               * The message type identifier.
               */
              type: "Channel MIDI Param";
              /**
               * The channel MIDI parameter being modified.
               */
              parameter: P;
              /**
               * The new value of the channel MIDI parameter.
               */
              value: ChannelMIDIParameter[P];
          };
      }[ChannelMessageParameter] &
          ChannelAddress)
    | ({
          /**
           * The message type identifier.
           */
          type: "Channel MIDI Param";
          /**
           * The port the part listens to (GS CHANNEL MSG RX PORT). The part's Rx. channel moves to a channel on it.
           */
          parameter: "rxPort";
          /**
           * The absolute port the part listens to (counted from the sender's group of 4 ports).
           * It means nothing when the message reaches no part.
           */
          value: number;
      } & PartAddress);
/**
 * Represents an analyzed GS Reverb Processor change.
 */
export type GSReverbParam =
    | {
          [P in keyof GSReverbParameter]: {
              /**
               * The message type identifier.
               */
              type: "GS Reverb Param";
              /**
               * The GS reverb parameter being modified.
               */
              parameter: P;
              /**
               * The new value of the GS reverb parameter.
               */
              value: GSReverbParameter[P];
          };
      }[keyof GSReverbParameter]
    | {
          /**
           * The message type identifier.
           */
          type: "GS Reverb Param";
          /**
           * The GS reverb parameter being modified.
           */
          parameter: "macro";
          /**
           * The new value of the GS reverb parameter.
           */
          value: number;
      };
/**
 * Represents an analyzed GS Chorus Processor change.
 */
export type GSChorusParam =
    | {
          [P in keyof GSChorusParameter]: {
              /**
               * The message type identifier.
               */
              type: "GS Chorus Param";
              /**
               * The GS chorus parameter being modified.
               */
              parameter: P;
              /**
               * The new value of the GS chorus parameter.
               */
              value: GSChorusParameter[P];
          };
      }[keyof GSChorusParameter]
    | {
          /**
           * The message type identifier.
           */
          type: "GS Chorus Param";
          /**
           * The GS chorus parameter being modified.
           */
          parameter: "macro";
          /**
           * The new value of the GS chorus parameter.
           */
          value: number;
      };
/**
 * Represents an analyzed GS Delay Processor change.
 */
export type GSDelayParam =
    | {
          [P in keyof GSDelayParameter]: {
              /**
               * The message type identifier.
               */
              type: "GS Delay Param";
              /**
               * The GS delay parameter being modified.
               */
              parameter: P;
              /**
               * The new value of the GS delay parameter.
               */
              value: GSDelayParameter[P];
          };
      }[keyof GSDelayParameter]
    | {
          /**
           * The message type identifier.
           */
          type: "GS Delay Param";
          /**
           * The GS delay parameter being modified.
           */
          parameter: "macro";
          /**
           * The new value of the GS delay parameter.
           */
          value: number;
      };
/**
 * Represents an analyzed GS Equalizer Processor change.
 */
export type GSEqualizerParam = {
    [P in keyof GSEqualizerParameter]: {
        /**
         * The message type identifier.
         */
        type: "GS Equalizer Param";
        /**
         * The GS equalizer parameter being modified.
         */
        parameter: P;
        /**
         * The new value of the GS equalizer parameter.
         */
        value: GSEqualizerParameter[P];
    };
}[keyof GSEqualizerParameter];
/**
 * Represents an analyzed GS Insertion Processor change.
 */
export type GSInsertionParam =
    | {
          /**
           * An insertion effect processor parameter message (Roland GS).
           */
          type: "GS Insertion Param";
          /**
           * The type of the insertion processor.
           */
          parameter: "type";
          /**
           * The value, stored as `MSB << 8 | LSB`.
           */
          value: number;
      }
    | {
          /**
           * An insertion effect processor parameter message (Roland GS).
           */
          type: "GS Insertion Param";
          /**
           * The parameter name that was modified in the processor: a send level or an EFX control setting.
           */
          parameter: Exclude<keyof GSInsertionParameter, "sendEQSwitch">;
          /**
           * The new value of the parameter.
           */
          value: number;
      }
    | {
          /**
           * An insertion effect processor parameter message (Roland GS).
           */
          type: "GS Insertion Param";
          /**
           * The send EQ switch, see {@link GSInsertionParameter.sendEQSwitch}.
           */
          parameter: "sendEQSwitch";
          /**
           * If the insertion output goes through the equalizer.
           */
          value: boolean;
      }
    | {
          /**
           * An insertion effect processor parameter message (Roland GS).
           */
          type: "GS Insertion Param";
          /**
           * The parameter number that was modified in the processor, a 0-based number.
           * These are effect-specific.
           */
          parameter: number;
          /**
           * The new value of the parameter.
           */
          value: number;
      };

/**
 * Represents an analyzed Yamaha XG Reverb Processor change.
 */
export type XGReverbParam =
    | {
          /**
           * A reverb effect processor parameter message (Yamaha XG).
           */
          type: "XG Reverb Param";
          /**
           * The reverb type, stored as a 16-bit number `MSB << 8 | LSB`.
           */
          parameter: "type";
          /**
           * The value, stored as `MSB << 8 | LSB`.
           */
          value: number;
      }
    | {
          /**
           * A reverb effect processor parameter message (Yamaha XG).
           */
          type: "XG Reverb Param";
          /**
           * Mixer setting for the reverb block.
           */
          parameter: "return" | "pan";
          /**
           * The new value of the parameter (0-127).
           */
          value: number;
      }
    | {
          /**
           * A reverb effect processor parameter message (Yamaha XG).
           */
          type: "XG Reverb Param";
          /**
           * The 0-based type-specific parameter number (0-15).
           * Meaning depends on the current `type`.
           */
          parameter: number;
          /**
           * The new value of the parameter (0-127).
           */
          value: number;
      };
/**
 * Represents an analyzed Yamaha XG Chorus Processor change.
 */
export type XGChorusParam =
    | {
          /**
           * A chorus effect processor parameter message (Yamaha XG).
           */
          type: "XG Chorus Param";
          /**
           * The chorus type, stored as a 16-bit number `MSB << 8 | LSB`.
           */
          parameter: "type";
          /**
           * The value, stored as `MSB << 8 | LSB`.
           */
          value: number;
      }
    | {
          /**
           * A chorus effect processor parameter message (Yamaha XG).
           */
          type: "XG Chorus Param";
          /**
           * Mixer/routing setting for the chorus block.
           */
          parameter: "return" | "pan" | "sendToReverb";
          /**
           * The new value of the parameter (0-127).
           */
          value: number;
      }
    | {
          /**
           * A chorus effect processor parameter message (Yamaha XG).
           */
          type: "XG Chorus Param";
          /**
           * The 0-based type-specific parameter number (0-15).
           * Meaning depends on the current `type`.
           */
          parameter: number;
          /**
           * The new value of the parameter (0-127).
           */
          value: number;
      };
/**
 * Represents an analyzed Yamaha XG Variation Processor change.
 *
 * Variation runs either as a system effect (all channels via sends, similarly to reverb and chorus and using the same CC as the GS delay)
 * or as an insertion effect (single `partNumber` channel routed straight
 * through it), selected by `connection`.
 */
export type XGVariationParam =
    | {
          /**
           * A variation effect processor parameter message (Yamaha XG).
           */
          type: "XG Variation Param";
          /**
           * The variation type, stored as a 16-bit number `MSB << 8 | LSB`.
           */
          parameter: "type";
          /**
           * The value, stored as `MSB << 8 | LSB`.
           */
          value: number;
      }
    | {
          /**
           * A variation effect processor parameter message (Yamaha XG).
           */
          type: "XG Variation Param";
          /**
           * Mixer/routing setting for the variation block.
           *
           * `partNumber` is the part routed through the variation effect in the insertion mode, as sent
           * (0-63 count from the group of 4 ports the message came from, 64-127 no part).
           */
          parameter:
              "return" | "pan" | "sendToReverb" | "sendToChorus" | "partNumber";
          /**
           * The new value of the parameter (0-127).
           */
          value: number;
      }
    | {
          /**
           * A variation effect processor parameter message (Yamaha XG).
           */
          type: "XG Variation Param";
          /**
           * Switches the variation block between system and insertion mode.
           */
          parameter: "connection";
          /**
           * The connection mode.
           */
          value: XGVariationConnection;
      }
    | {
          /**
           * A variation effect processor parameter message (Yamaha XG).
           */
          type: "XG Variation Param";
          /**
           * The 0-based type-specific parameter number (0-15).
           * Meaning depends on the current `type`.
           */
          parameter: number;
          /**
           * The new value of the parameter: two-byte params as
           * `(MSB << 7) | LSB`, single-byte params raw (lower 7 bits).
           */
          value: number;
      };

/**
 * Represents an analyzed Yamaha XG Insertion Processor change (EFFECT 2).
 *
 * Insertion runs like variation in `insertion` mode, where it attaches to a single `partNumber` channel and its audio is routed straight through it.
 */
export type XGInsertionParam =
    | {
          /**
           * An insertion effect processor parameter message (Yamaha XG).
           */
          type: "XG Insertion Param";
          /**
           * The insertion effect number.
           * For example 0 is the first insertion effect.
           */
          insertionNumber: number;
          /**
           * The insertion type, stored as a 16-bit number `MSB << 8 | LSB`.
           */
          parameter: "type";
          /**
           * The value, stored as `MSB << 8 | LSB`.
           */
          value: number;
      }
    | {
          /**
           * An insertion effect processor parameter message (Yamaha XG).
           */
          type: "XG Insertion Param";
          /**
           * The insertion effect number (second address byte).
           */
          insertionNumber: number;
          /**
           * The part routed through the insertion effect, as sent
           * (0-63 count from the group of 4 ports the message came from, 64-127 no part).
           */
          parameter: "partNumber";
          /**
           * The new value of the parameter.
           */
          value: number;
      }
    | {
          /**
           * An insertion effect processor parameter message (Yamaha XG).
           */
          type: "XG Insertion Param";
          /**
           * The insertion effect number (second address byte).
           */
          insertionNumber: number;
          /**
           * The 0-based type-specific parameter number (0-15).
           * Meaning depends on the current `type`.
           */
          parameter: number;
          /**
           * The new value of the parameter: two-byte params as
           * `(MSB << 7) | LSB`, single-byte params raw (lower 7 bits).
           */
          value: number;
      };

/**
 * Represents an analyzed channel drum setup parameter change, set via NRPN.
 *
 * > **Note**
 * >
 * > Channel number may be above 15 for multi-port MIDI setups.
 */
export type ChannelDrumSetup = {
    [K in keyof DrumParameter]: {
        /**
         * A drum setup parameter message, set by NRPN.
         */
        type: "Channel Drum Setup";
        /**
         * The MIDI channel number (it may be above 15).
         */
        channel: number;
        /**
         * The MIDI drum note number being modified.
         */
        key: number;
        /**
         * The drum parameter name.
         */
        parameter: K;
        /**
         * The value for the drum parameter.
         */
        value: DrumParameter[K];
    };
}[keyof DrumParameter];
/**
 * Represents an analyzed map drum setup parameter change, set via System Exclusive.
 */
export type MapDrumSetup = {
    [K in keyof DrumParameter]: {
        /**
         * A drum setup parameter message, set by SysEx.
         */
        type: "Map Drum Setup";
        /**
         * The drum map (or drum setup in XG) number, specifying which drum set to edit.
         */
        drumMap: number;
        /**
         * The system the message came from. It decides the GS `pitchCoarse` steps, see `value`.
         */
        system: "gs" | "xg";
        /**
         * The MIDI drum note number being modified.
         */
        key: number;
        /**
         * The drum parameter name.
         */
        parameter: K;
        /**
         * The value for the drum parameter.
         * GS `pitchCoarse` is converted to semitones assuming the SC-88 resolution (50 cents per step).
         * A part on the SC-55 map (bank LSB 1) plays twice that, as its steps are 100 cents.
         */
        value: DrumParameter[K];
    };
}[keyof DrumParameter];
/**
 * The analysis result of an RPN (Registered Parameter Number) or NRPN (Non-Registered Parameter Number) MIDI message.
 *
 * > **Note**
 * >
 * > Channel number may be above 15 for multi-port MIDI setups.
 */
export type Parameter =
    | Extract<ChannelMIDIParam | ControllerChange, ChannelAddress>
    | ChannelDrumSetup
    | Other;
/**
 * Represents an unrecognized RPN or NRPN parameter, from {@link MIDIUtils.analyzeRPN} and {@link MIDIUtils.analyzeNRPN}.
 * An unrecognized System Exclusive message is an {@link OtherWithData} instead.
 */
export interface Other {
    /**
     * The message type identifier.
     */
    type: "Other";
}

/**
 * Represents an unrecognized System Exclusive message with its data.
 */
export interface OtherWithData {
    /**
     * The message type identifier.
     */
    type: "Other With Data";

    /**
     * The data of the System Exclusive message, excluding the starting F0 byte.
     * It is the array that was analyzed, not a copy.
     */
    data: SysExAcceptedArray;
}

/**
 * The XG parameters the synthesizer has no sound for, named like in the XG specification (v1.32, tables 3-3 to 3-9)
 * and the PLUGIN BOARD table of the MU128 and MU2000 manuals. A name the specification uses in more than one block
 * starts with the block.
 */
export type XGIgnoredParameter =
    | "mwVariationControlDepth"
    | "bendVariationControlDepth"
    | "catVariationControlDepth"
    | "ac1VariationControlDepth"
    | "ac2VariationControlDepth"
    | "multiEQType"
    | "multiEQGain1"
    | "multiEQFrequency1"
    | "multiEQQ1"
    | "multiEQShape1"
    | "multiEQGain2"
    | "multiEQFrequency2"
    | "multiEQQ2"
    | "multiEQGain3"
    | "multiEQFrequency3"
    | "multiEQQ3"
    | "multiEQGain4"
    | "multiEQFrequency4"
    | "multiEQQ4"
    | "multiEQGain5"
    | "multiEQFrequency5"
    | "multiEQQ5"
    | "multiEQShape5"
    | "mwInsertionControlDepth"
    | "bendInsertionControlDepth"
    | "catInsertionControlDepth"
    | "ac1InsertionControlDepth"
    | "ac2InsertionControlDepth"
    | "elementReserve"
    | "detune"
    | "noteLimitLow"
    | "noteLimitHigh"
    | "rcvPitchBend"
    | "rcvChannelAfterTouch"
    | "rcvProgramChange"
    | "rcvControlChange"
    | "rcvPolyAfterTouch"
    | "rcvNoteMessage"
    | "rcvRPN"
    | "rcvNRPN"
    | "rcvModulation"
    | "rcvVolume"
    | "rcvPan"
    | "rcvExpression"
    | "rcvHold1"
    | "rcvPortamento"
    | "rcvSostenuto"
    | "rcvSoftPedal"
    | "rcvBankSelect"
    | "pitchEGInitialLevel"
    | "pitchEGAttackTime"
    | "pitchEGReleaseLevel"
    | "pitchEGReleaseTime"
    | "velocityLimitLow"
    | "velocityLimitHigh"
    | "bendPitchLowControl"
    | "filterEGDepth"
    | "partEQBass"
    | "partEQTreble"
    | "partEQMidBass"
    | "partEQMidTreble"
    | "partEQBassFrequency"
    | "partEQTrebleFrequency"
    | "partEQMidBassFrequency"
    | "partEQMidTrebleFrequency"
    | "partEQBassQ"
    | "partEQTrebleQ"
    | "partEQMidBassQ"
    | "partEQMidTrebleQ"
    | "partEQBassShape"
    | "partEQTrebleShape"
    | "noteAssign"
    | "noteFilter"
    | "pressureControlNumber"
    | "pressureControlDepth"
    | "embouchureControlNumber"
    | "embouchureControlDepth"
    | "tonguingControlNumber"
    | "tonguingControlDepth"
    | "screamControlNumber"
    | "screamControlDepth"
    | "breathControlNumber"
    | "breathControlDepth"
    | "growlControlNumber"
    | "growlControlDepth"
    | "throatFormantControlNumber"
    | "throatFormantControlDepth"
    | "harmonicEnhancerControlNumber"
    | "harmonicEnhancerControlDepth"
    | "dampingControlNumber"
    | "dampingControlDepth"
    | "absorptionControlNumber"
    | "absorptionControlDepth"
    | "partOutputSelect"
    | "partHighPassFilterCutoff"
    | "partHighPassFilterResonance"
    | "mwHPFControlDepth"
    | "bendHPFControlDepth"
    | "catHPFControlDepth"
    | "patHPFControlDepth"
    | "ac1HPFControlDepth"
    | "ac2HPFControlDepth"
    | "adInputGain"
    | "adBankSelectMSB"
    | "adBankSelectLSB"
    | "adProgramNumber"
    | "adRcvChannel"
    | "adVolume"
    | "adPan"
    | "adDryLevel"
    | "adChorusSend"
    | "adReverbSend"
    | "adVariationSend"
    | "adRcvProgramChange"
    | "adRcvControlChange"
    | "adRcvVolume"
    | "adRcvPan"
    | "adRcvExpression"
    | "adRcvBankSelect"
    | "adAC1ControllerNumber"
    | "adAC2ControllerNumber"
    | "adMonoStereoMode"
    | "drumKeyAssign"
    | "drumFilterCutoff"
    | "drumFilterResonance"
    | "drumEGAttack"
    | "drumEGDecay1"
    | "drumEGDecay2"
    | "drumEQBass"
    | "drumEQTreble"
    | "drumEQMidBass"
    | "drumEQMidTreble"
    | "drumEQBassFrequency"
    | "drumEQTrebleFrequency"
    | "drumEQMidBassFrequency"
    | "drumEQMidTrebleFrequency"
    | "drumEQBassQ"
    | "drumEQTrebleQ"
    | "drumEQMidBassQ"
    | "drumEQMidTrebleQ"
    | "drumEQBassShape"
    | "drumEQTrebleShape"
    | "drumOutputSelect"
    | "drumHighPassFilterCutoff"
    | "drumHighPassFilterResonance"
    | "drumVelocityPitchSense"
    | "drumVelocityLPFCutoffSense"
    | "drumSourceDrumKit"
    | "pluginBoardPartAssign";

/**
 * The GS parameters the synthesizer has no sound for, named like in the Sound Canvas manuals that list them
 * (SC-55, SC-88Pro and SC-8850).
 * The receive switches and the keyboard range are decoded only.
 */
export type GSIgnoredParameter =
    | "partialReserve"
    | "reverbSendToChorus"
    | "rxPitchBend"
    | "rxChannelPressure"
    | "rxProgramChange"
    | "rxControlChange"
    | "rxPolyPressure"
    | "rxNoteMessage"
    | "rxRPN"
    | "rxNRPN"
    | "rxModulation"
    | "rxVolume"
    | "rxPanpot"
    | "rxExpression"
    | "rxHold1"
    | "rxPortamento"
    | "rxSostenuto"
    | "rxSoft"
    | "keyboardRangeLow"
    | "keyboardRangeHigh"
    | "rxBankSelect"
    | "rxBankSelectLSB"
    | "outputAssign";

/**
 * The parameters an {@link IgnoredParam} can have.
 */
export type IgnoredParameter = XGIgnoredParameter | GSIgnoredParameter;

/**
 * Represents a GS or XG parameter that the specification defines and the synthesizer has no sound for,
 * like the XG multi EQ, part EQ or the receive switches. The synthesizer passes it by, it is decoded so that
 * a file keeps it. The encoder writes a message that reaches a part back as it came. An entry with part -1 (a part
 * outside the 64 that a port group reaches) can't be encoded.
 *
 * It has the fields of its address: a part parameter has a {@link PartAddress}, a drum setup parameter a `drumMap`
 * and a `key`, an XG insertion parameter an `insertionNumber`, an XG A/D part parameter an `adPart` and an XG plugin
 * board parameter a `board` and a `serial`. A system parameter has none of them.
 */
export type IgnoredParam = {
    /**
     * The message type identifier.
     */
    type: "Ignored Param";
    /**
     * The system the message came from.
     */
    system: "gs" | "xg";
    /**
     * The parameter, named like in the specification.
     */
    parameter: IgnoredParameter;
    /**
     * The data bytes as they were sent, so the message encodes back byte for byte.
     */
    data: readonly number[];
} & (
    | PartAddress
    | Record<never, never>
    | {
          /**
           * The drum map, counted like the `drumMap` of a {@link MapDrumSetup}.
           */
          drumMap: number;
          /**
           * The MIDI drum note number.
           */
          key: number;
      }
    | {
          /**
           * The XG insertion effect number, 0 is the first insertion effect.
           */
          insertionNumber: number;
      }
    | {
          /**
           * The XG A/D part number, 0 is the first A/D part.
           */
          adPart: number;
      }
    | {
          /**
           * The device port a GS parameter of the whole port reaches (PARTIAL RESERVE), -1 for none.
           * Block B (`50`) reaches the other port of the pair, like it does for the parts.
           */
          devicePort: number;
      }
    | {
          /**
           * The XG plugin board type (0 is the PLG100-VL, 1 the PLG100-SG, 2 the PLG100-DX).
           */
          board: number;
          /**
           * The serial number of the board.
           */
          serial: number;
      }
);

/**
 * Represents an analyzed controller change.
 * An NRPN sets it for a {@link ChannelAddress}, a System Exclusive for a {@link PartAddress}.
 */
export type ControllerChange = {
    /**
     * A standard MIDI controller change mapped from an NRPN or parameter.
     */
    type: "Controller Change";
    /**
     * The MIDI controller being modified.
     */
    controller: MIDIController;
    /**
     * The 7-bit controller value (0-127).
     */
    value: number;
} & (PartAddress | ChannelAddress);
/**
 * The analysis result of a System Exclusive (SysEx) or (N)RPN MIDI message.
 *
 * Represents various parsed MIDI events, including effect parameters, channel setups,
 * program changes, display data, global parameters, user drum setups, and other analyzed parameters.
 */
export type Any =
    | Parameter
    | ChannelMIDIParam
    | ControllerChange
    | OtherWithData
    | GSReverbParam
    | GSChorusParam
    | GSDelayParam
    | GSEqualizerParam
    | GSInsertionParam
    | XGReverbParam
    | XGChorusParam
    | XGVariationParam
    | XGInsertionParam
    | GlobalMIDIParam
    | UserDrumSetup
    | MapDrumSetup
    | ProgramChange
    | DisplayData
    | ControllerMatrix
    | ScaleTuning
    | OctaveTuning
    | KeyTuning
    | IgnoredParam;

/**
 * The messages {@link MIDIUtils.fromAnalyzedMessage} accepts: everything but the `Other` of an unknown RPN or NRPN.
 */
export type Encodable = Exclude<Any, Other>;

/**
 * Represents an analyzed User Drum Set parameter change, set via System Exclusive.
 */
export type UserDrumSetup = {
    [K in keyof UserDrumSetParameter]: {
        /**
         * A user drum set parameter setup message.
         */
        type: "User Drum Setup";
        /**
         * The 0-based user drum set index (0 or 1).
         */
        drumSet: number;
        /**
         * The MIDI note number within the user drum set.
         */
        midiNote: number;
        /**
         * The user drum set parameter name.
         */
        parameter: K;
        /**
         * The value for the user drum set parameter.
         * `pitchCoarse` is in GS steps, see {@link UserDrumSetParameter.pitchCoarse}.
         */
        value: UserDrumSetParameter[K];
    };
}[keyof UserDrumSetParameter];
/**
 * Represents an analyzed program change.
 * A System Exclusive sets it for a {@link PartAddress}, a program change message for a {@link ChannelAddress}.
 */
export type ProgramChange = {
    /**
     * A MIDI program change message.
     */
    type: "Program Change";
    /**
     * The MIDI program number (0-127).
     */
    value: number;
} & (PartAddress | ChannelAddress);
/**
 * Represents an analyzed display data message: the Roland display (model 45) and the Yamaha XG display letters and
 * bitmap, and the names the Sound Canvas shows (the GS patch name, drum map names and User Drum set names).
 * The analyzer does not decode the letters or the bitmap, it passes the message as it came.
 */
export interface DisplayData {
    /**
     * The message type identifier.
     */
    type: "Display Data";

    /**
     * The data of the System Exclusive message, excluding the starting F0 byte.
     * It is the array that was analyzed, not a copy.
     */
    data: SysExAcceptedArray;
}

/**
 * Represents an analyzed controller matrix cell of a part: how much a source (like the modulation wheel)
 * moves a destination (like the pitch), set by the GS `40 2n` and XG `08 nn` controller parameters.
 *
 * The two cells that GS and XG treat as other parameters are `Channel MIDI Param` messages instead: the modulation
 * wheel on the LFO1 pitch depth is `modulationDepth`, the pitch wheel on the pitch is `pitchWheelRange`.
 */
export type ControllerMatrix = {
    /**
     * The message type identifier.
     */
    type: "Controller Matrix";
    /**
     * The system that sent the depth. GS and XG scale some depths differently, so the raw byte only means something
     * together with its system.
     */
    system: "gs" | "xg";
    /**
     * The source, see {@link MatrixSources}.
     */
    source: MatrixSource;
    /**
     * The destination, see {@link MatrixDestinations}. XG has only the pitch, cutoff, amplitude and the LFO1 depths.
     */
    destination: MatrixDestination;
    /**
     * The raw depth byte (0-127, 64 is no change for most destinations).
     */
    value: number;
} & PartAddress;

/**
 * Represents an analyzed scale tuning of one note of the octave on a part: every C, every C# and so on
 * play a few cents higher or lower. Set by the GS Scale Tuning (`40 1n 40` to `4B`, one result for each note) and the
 * XG SCALE TUNING (`08 nn 41` to `4C`). The encoder writes the XG form when the preferred system is XG, the GS form
 * otherwise.
 */
export type ScaleTuning = {
    /**
     * The message type identifier.
     */
    type: "Scale Tuning";
    /**
     * The note of the octave, 0 is C and 11 is B.
     */
    note: number;
    /**
     * The tuning in cents, from -64 to 63.
     */
    value: number;
} & PartAddress;

/**
 * Represents an analyzed octave tuning of a part: all 12 notes of the octave at once.
 * Set by the MIDI Tuning Standard Scale/Octave Tuning (1-byte and 2-byte forms), one result for each channel it
 * reaches.
 */
export type OctaveTuning = {
    /**
     * The message type identifier.
     */
    type: "Octave Tuning";
    /**
     * The tuning of each note in cents, 0 is C and 11 is B. The 1-byte form goes from -64 to 63, the 2-byte form
     * from -100 to almost 100 with a fraction.
     */
    values: number[];
} & PartAddress;

/**
 * Represents an analyzed MIDI Tuning Standard key tuning: a key of a tuning program plays another pitch.
 * Set by the Single Note Tuning Change messages and the Bulk Tuning Dump (one result per key).
 *
 * The synthesizer uses the tuning program that matches the program number of the part's preset.
 * A tuning bank (of the Single Note Tuning Change with bank) is not kept.
 */
export interface KeyTuning {
    /**
     * The message type identifier.
     */
    type: "Key Tuning";
    /**
     * The tuning program (0-127).
     */
    program: number;
    /**
     * The key that is tuned (0-127).
     */
    key: number;
    /**
     * The pitch the key plays, in semitones with a fraction: 60.5 is a quarter tone above the middle C.
     */
    value: number;
}
/**
 * The analysis result of a System Exclusive (SysEx) MIDI message.
 * Its part messages always have a {@link PartAddress}.
 */
export type SysEx = Exclude<Any, ChannelDrumSetup | Other | ChannelAddress>;
