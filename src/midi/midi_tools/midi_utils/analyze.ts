import { MIDIMessage } from "../../midi_message";
import {
    MIDIMessageTypes,
    NonRegisteredParameterTypesMSB,
    RegisteredParameterTypes
} from "../../enums";
import type { SysExAcceptedArray } from "../../../utils/types";
import type { MIDISystem } from "../../types";
import type * as AnalyzedMessage from "../analyzed_message";
import { NRPNDrumParamByMSB, NRPNPartParamControllerMap } from "../sysex_data";
import { readBigEndian } from "../../../utils/byte_functions/big_endian";
import {
    gsIgnoredFromPort,
    sysExResetSystem
} from "../state_tracker/system_rules";
import { analyzeGM } from "./analyze_gm";
import { analyzeGS } from "./analyze_gs";
import { analyzeXG } from "./analyze_xg";
import { unrecognized } from "./analyze_shared";
import { readDrumValue } from "./drum_values";

const OTHER = Object.freeze({ type: "Other" as const }) as {
    type: "Other";
};

const UNIVERSAL_NON_REALTIME_ID = 0x7e;
const UNIVERSAL_REALTIME_ID = 0x7f;
const ROLAND_ID = 0x41;
const YAMAHA_ID = 0x43;

/**
 * Finds the MIDI system of a MIDI system exclusive message, from its manufacturer ID.
 * Universal messages (GM and GM2) are reported as `"gm2"`, the system that has all of them.
 * @param syx The message.
 * @returns The MIDI system.
 * @throws If it is not a System Exclusive message or the manufacturer can't be recognized.
 */
export function systemOf(syx: MIDIMessage): MIDISystem {
    // The return type is needed, without it the literals widen to string in an options object

    if (
        syx.statusByte !== MIDIMessageTypes.systemExclusive ||
        syx.data.length === 0
    )
        throw new Error("Not a System Exclusive message.");
    const manufacturer = syx.data[0];
    if (
        manufacturer === UNIVERSAL_NON_REALTIME_ID ||
        manufacturer === UNIVERSAL_REALTIME_ID
    )
        return "gm2";
    if (manufacturer === YAMAHA_ID) return "xg";
    if (manufacturer === ROLAND_ID) return "gs";
    throw new Error(`Unrecognized manufacturer: ${manufacturer.toString(16)}`);
}

/**
 * Reads the tempo of a Set Tempo meta message.
 * @param message The message.
 * @returns The tempo in beats per minute (BPM). An invalid message with a beat length of zero counts as 120 BPM.
 * @throws If it is not a Set Tempo message.
 */
export function getTempo(message: MIDIMessage) {
    if (message.statusByte !== MIDIMessageTypes.setTempo)
        throw new Error("Not a Set Tempo message.");
    // The message has the length of a beat in microseconds
    return 60_000_000 / (readBigEndian(message.data, 3) || 500_000);
}

/**
 * Analyzes a MIDI System Exclusive message
 * and returns an identification and data for it.
 *
 * > **Note**
 * >
 * > Bulk dump and other sysExes are supported so this method may return more than one result.
 *
 * @param syx The System Exclusive message, WITHOUT the first `0xF0` System Exclusive byte!
 * @param port The MIDI port the message arrives on (0 is port A). The parts of part messages are resolved
 * from it like the synthesizer and the hardware do, per group of 4 ports: GS block A reaches the port's own parts,
 * block B the other port of the pair A/B (nothing from positions C and D), XG part numbers count from the group.
 * A port of -1 means no channels, its part messages get part -1 and only global messages apply.
 * Part messages have a {@link AnalyzedMessage.PartAddress}: they reach the part whatever its Rx. channel is.
 * @returns The analysis result(s) of the message.
 */
export function analyzeSysEx(
    syx: SysExAcceptedArray,
    port = 0
): AnalyzedMessage.SysEx[] {
    // At least Manufacturer ID, Device ID and XG/GS model ID
    if (syx.length < 3) return unrecognized(syx);
    const system = gsIgnoredFromPort(syx, port)
        ? undefined
        : sysExResetSystem(syx);
    if (system !== undefined)
        return [
            { type: "Global MIDI Param", parameter: "system", value: system }
        ];
    switch (syx[0]) {
        default: {
            return unrecognized(syx);
        }

        case UNIVERSAL_NON_REALTIME_ID:
        case UNIVERSAL_REALTIME_ID: {
            return analyzeGM(syx, port);
        }

        case ROLAND_ID: {
            return analyzeGS(syx, port);
        }

        case YAMAHA_ID: {
            return analyzeXG(syx, port);
        }
    }
}

/**
 * Analyzes a MIDI Registered Parameter Number
 * and returns an identification and data for it.
 * @param channel The MIDI channel number.
 * @param rpn The 14-bit RPN number.
 * @param value The 14-bit value for that number.
 * @returns The analysis result of the message.
 */
export function analyzeRPN(
    channel: number,
    rpn: number,
    value: number
): AnalyzedMessage.Parameter {
    switch (rpn) {
        default: {
            return OTHER;
        }

        case RegisteredParameterTypes.pitchWheelRange: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "pitchWheelRange",
                // MSB is semitones, LSB is cents
                value: (value >> 7) + (value & 0x7f) / 100
            };
        }

        case RegisteredParameterTypes.fineTuning: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "fineTune",
                value: (value - 8192) / 81.92
            };
        }

        case RegisteredParameterTypes.coarseTuning: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "keyShift",
                value: (value >> 7) - 64
            };
        }

        case RegisteredParameterTypes.modulationDepth: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "modulationDepth",
                // Cents, so data / 128 * 100 is data / 1.28
                value: value / 1.28
            };
        }
    }
}

/**
 * Analyzes a MIDI Non-Registered Parameter Number
 * and returns an identification and data for it.
 * @param channel The MIDI channel number.
 * @param nrpn The 14-bit NRPN number.
 * @param value The 14-bit value for that number.
 * @param drumPitchStep How many semitones a step of the drum pitch coarse counts as.
 * The message doesn't tell the drum map of its channel. XG and the SC-55 map (bank LSB 1) play a semitone per step,
 * the GS maps from the SC-88 on half a semitone.
 * @returns The analysis result of the message.
 */
export function analyzeNRPN(
    channel: number,
    nrpn: number,
    value: number,
    drumPitchStep = 1
): AnalyzedMessage.Parameter {
    const msb = nrpn >> 7;
    const lsb = nrpn & 0x7f;
    if (msb === NonRegisteredParameterTypesMSB.partParameter) {
        // CC alias, look it up
        const controller = NRPNPartParamControllerMap[lsb];
        if (controller === undefined) return OTHER;
        return {
            type: "Controller Change",
            channel,
            controller,
            value: value >> 7
        };
    }

    const parameter = NRPNDrumParamByMSB.get(msb);
    if (parameter === undefined) return OTHER;
    // Drum data entries are analyzed as 7-bit coarse values
    return {
        type: "Channel Drum Setup",
        channel,
        key: lsb,
        parameter,
        value: readDrumValue(parameter, value >> 7, 64, drumPitchStep)
    } as AnalyzedMessage.ChannelDrumSetup;
}
