/**
 * The analyzed MIDI messages: what {@link MIDIUtils.analyzeSysEx}, {@link MIDIUtils.analyzeRPN} and
 * {@link MIDIUtils.analyzeNRPN} return, and what {@link MIDIUtils.fromAnalyzedMessage} encodes.
 *
 * Each type matches the `type` string of its messages, like `GSReverbParam` for `"GS Reverb Param"`.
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
import type { MIDIController } from "../enums";
import type {
    DrumParameter,
    SysExAcceptedArray,
    UserDrumSetParameter
} from "../types";
import type { ChannelMIDIParameter } from "../../synthesizer/audio_engine/channel/parameters/midi";
import type { XGVariationConnection } from "../../synthesizer/audio_engine/effects/xg/interface/xg_variation_block";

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
 *
 * > **Note**
 * >
 * > Channel number may be above 15 for multi-port MIDI setups.
 */
export type ChannelMIDIParam =
    | {
          [P in keyof ChannelMIDIParameter]: {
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
              /**
               * The MIDI channel number (it may be above 15 for multi-port MIDI setups).
               * For a system exclusive it is resolved from the port it arrived on, -1 when that port is -1 (no channels).
               * The value of `rxChannel` differs per system: GS gives the raw value of the message
               * (a channel on the port the part listens to), XG an absolute channel (counted from the sender's group of 4 ports).
               */
              channel: number;
          };
      }[keyof ChannelMIDIParameter]
    | {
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
           */
          value: number;
          /**
           * The part's channel, resolved from the sender's group of 4 ports. It is -1 when the message reaches no part:
           * the port is -1 (no channels) or the address byte is above 0x3F. The value means nothing then.
           */
          channel: number;
      };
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
         * For a system exclusive it is resolved from the port it arrived on, -1 when that port is -1 (no channels).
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
    ChannelMIDIParam | ChannelDrumSetup | Other | ControllerChange;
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
 * Represents an analyzed controller change, set via NRPN or System Exclusive.
 */
export interface ControllerChange {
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
    /**
     * The MIDI channel number (it may be above 15).
     * For a system exclusive it is resolved from the port it arrived on, -1 when that port is -1 (no channels).
     */
    channel: number;
}
/**
 * The analysis result of a System Exclusive (SysEx) or (N)RPN MIDI message.
 *
 * Represents various parsed MIDI events, including effect parameters, channel setups,
 * program changes, display data, global parameters, user drum setups, and other analyzed parameters.
 */
export type Any =
    | Parameter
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
    | DisplayData;

/**
 * The messages {@link MIDIUtils.fromAnalyzedMessage} accepts: everything but the `Other` of an unknown RPN or NRPN.
 * `Display Data` does not carry its letters or bitmap yet, so encoding it still throws.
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
 * Represents an analyzed program change, set via System Exclusive.
 */
export interface ProgramChange {
    /**
     * A MIDI program change message configured via System Exclusive.
     */
    type: "Program Change";
    /**
     * The MIDI channel number (it may be above 15).
     * For a system exclusive it is resolved from the port it arrived on, -1 when that port is -1 (no channels).
     */
    channel: number;
    /**
     * The MIDI program number (0-127).
     */
    value: number;
}
/**
 * Represents an analyzed display data message.
 */
export interface DisplayData {
    /**
     * A System Exclusive display data message (e.g., Roland GS or Yamaha XG LCD text or graphic display data).
     */
    type: "Display Data";
}
/**
 * The analysis result of a System Exclusive (SysEx) MIDI message.
 */
export type SysEx = Exclude<Any, ChannelDrumSetup | Other>;
