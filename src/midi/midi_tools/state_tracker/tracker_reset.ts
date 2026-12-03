import type { MIDIStateTracker } from "./midi_state_tracker";
import type { TrackedPart } from "./tracked_part";
import type { MIDISystem } from "../../../soundbank/types";
import type { MIDIController } from "../../enums";
import { CONTROLLER_TABLE_SIZE } from "../../../synthesizer/audio_engine/synth_constants";
import { DEFAULT_CHANNEL_MIDI_PARAMETERS } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import { DEFAULT_GLOBAL_MIDI_PARAMETERS } from "../../../synthesizer/audio_engine/parameters/midi";
import { MELODIC_MAP } from "../sysex_data";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import {
    channelResetAction,
    CONTROLLER_RESET_SKIP,
    CONTROLLER_RESET_WRITE,
    DEFAULT_MIDI_CONTROLLERS,
    resetParameterSelection,
    RP_15_PITCH_WHEEL,
    RP_15_PRESSURE,
    RP_15_RESET_CC_NUMS
} from "./controller_rules";
import {
    applyGSPartMode,
    applySetDrums,
    defaultDrumMap,
    defaultPortamentoNote,
    defaultRxBankSelect,
    defaultRxChannel,
    defaultRxNRPN,
    defaultRxPort,
    drumFlagFollowsRequest,
    isDefaultDrumPart,
    PART_MODE_REFUSED,
    PART_MODE_SET_DRUMS_PROGRAM_0,
    PART_RESET_PARAMETERS,
    resetBankMSB,
    rxChannelAfterRxPort,
    SET_DRUMS_COMMIT,
    xgPartModeAction
} from "./part_rules";
import {
    PART_PARAMETER_COUNT,
    PITCH_WHEEL_PARAMETER,
    POLY_PRESSURE_PARAMETER,
    PRESSURE_PARAMETER
} from "./part_parameters";

/**
 * Mirrors SpessaSynthProcessor.reset (processor.ts) for the tracked state: the system and the master key shift,
 * then every part reset. The user drum set memory is not tracked.
 * @param system The system to reset to.
 */
export function resetSystem(this: MIDIStateTracker, system: MIDISystem) {
    this.system = system;
    this.masterKeyShift = DEFAULT_GLOBAL_MIDI_PARAMETERS.keyShift;
    for (const part of this.parts) this.resetPart(part);
}

/**
 * Mirrors resetChannelInternal (channel/reset.ts) for the tracked state, in the same order.
 * The controllers replay through the controller handler, so a data entry LSB still applies the selected parameter.
 * @param part The part.
 */
export function resetPart(this: MIDIStateTracker, part: TrackedPart) {
    // A channel reset writes every part parameter
    for (let parameter = 0; parameter < PART_PARAMETER_COUNT; parameter++)
        this.wrote(part, parameter);
    const controllers = part.controllers;
    for (let cc = 0; cc < CONTROLLER_TABLE_SIZE; cc++) {
        const resetValue = DEFAULT_MIDI_CONTROLLERS[cc];
        if (controllers[cc] === resetValue) continue;
        const action = channelResetAction(cc);
        if (action === CONTROLLER_RESET_SKIP) continue;
        if (action === CONTROLLER_RESET_WRITE) {
            controllers[cc] = resetValue;
            continue;
        }
        this.controllerChange(part, cc as MIDIController, resetValue >> 7);
    }

    part.rxPort = defaultRxPort(part.channel);
    for (const parameter of PART_RESET_PARAMETERS) {
        switch (parameter) {
            case "pressure": {
                part.pressure = DEFAULT_CHANNEL_MIDI_PARAMETERS.pressure;
                break;
            }

            case "pitchWheel": {
                part.pitchWheel = DEFAULT_CHANNEL_MIDI_PARAMETERS.pitchWheel;
                break;
            }

            case "rxChannel": {
                const rx = defaultRxChannel(part.channel);
                if (rx !== part.rxChannel) this.receiversDirty = true;
                part.rxChannel = rx;
                break;
            }

            case "polyMode": {
                part.setPolyMode(DEFAULT_CHANNEL_MIDI_PARAMETERS.polyMode);
                break;
            }

            case "keyShift": {
                part.keyShift = DEFAULT_CHANNEL_MIDI_PARAMETERS.keyShift;
                break;
            }

            case "drumMap": {
                part.drumMap = defaultDrumMap(this.system, part.channel);
                break;
            }

            case "rxBankSelect": {
                part.rxBankSelect = defaultRxBankSelect(this.system);
                break;
            }

            case "rxNRPN": {
                part.rxNRPN = defaultRxNRPN(this.system);
                break;
            }
        }
    }

    part.playingNotes.fill(false);
    part.portamentoNote = defaultPortamentoNote(this.system);
    part.portamentoNoteFromNote = false;
    part.portamentoForce = false;
    part.lastMonoNote = -1;
    part.isRegistered = resetParameterSelection(controllers);

    // The default bank goes in directly, without the bank select rules
    part.patch.bankMSB = resetBankMSB(this.system);
    part.patch.bankLSB = 0;
    this.programChange(part, 0);
    this.setDrums(part, isDefaultDrumPart(part.channel));
}

/**
 * Mirrors resetRP15 (channel/reset.ts): Reset All Controllers (CC 121) for the tracked state.
 * @param part The part.
 */
export function resetRP15(this: MIDIStateTracker, part: TrackedPart) {
    part.pitchWheel = RP_15_PITCH_WHEEL;
    part.pressure = RP_15_PRESSURE;
    this.wrote(part, PITCH_WHEEL_PARAMETER);
    this.wrote(part, PRESSURE_PARAMETER);
    this.wrote(part, POLY_PRESSURE_PARAMETER);
    const controllers = part.controllers;
    for (const cc of RP_15_RESET_CC_NUMS) {
        // CC 121 writes every one of them, also those already at the default (only a change runs the handler)
        this.wrote(part, cc);
        const resetValue = DEFAULT_MIDI_CONTROLLERS[cc];
        if (resetValue !== controllers[cc])
            this.controllerChange(part, cc, resetValue >> 7);
    }
}

/**
 * Mirrors MIDIChannel.setDrums (midi_channel.ts): switches drums and commits with a program change.
 * @param part The part.
 * @param isDrum If the part should play drums.
 * @returns If the program change ran.
 */
export function setDrums(
    this: MIDIStateTracker,
    part: TrackedPart,
    isDrum: boolean
) {
    const action = applySetDrums(part.patch, this.system, part.channel, isDrum);
    // Refused and unchanged do nothing
    if (action !== SET_DRUMS_COMMIT) return false;
    this.programChange(part, part.patch.program);
    if (!part.hasPreset && drumFlagFollowsRequest(this.system))
        part.setDrumFlag(isDrum);
    return true;
}

/**
 * Mirrors MIDIChannel.setPartMode (midi_channel.ts): the GS USE FOR RHYTHM PART and the XG PART MODE.
 * @param part The part.
 * @param value The part mode, 0 is melodic.
 * @returns If a program change ran (the part selected a preset again).
 */
export function setPartMode(
    this: MIDIStateTracker,
    part: TrackedPart,
    value: number
) {
    const isDrum = value !== MELODIC_MAP;
    if (BankSelectHacks.isSystemXG(this.system)) {
        const action = xgPartModeAction(
            this.system,
            part.channel,
            value,
            part.drumFlag
        );
        if (action === PART_MODE_REFUSED) return false;
        part.drumMap = value;
        const committed = this.setDrums(part, isDrum);
        if (action !== PART_MODE_SET_DRUMS_PROGRAM_0) return committed;
        this.programChange(part, 0);
        return true;
    }
    const previous = part.drumMap;
    part.drumMap = value;
    if (!applyGSPartMode(part.patch, previous, value)) return false;
    this.programChange(part, 0);
    // Without any preset the drum flag takes the request, like setDrums
    if (!part.hasPreset) part.setDrumFlag(isDrum);
    return true;
}

/**
 * Mirrors MIDIChannel.setRxPort (midi_channel.ts): the part listens to another port, on the same channel number.
 * @param part The part.
 * @param rxPort The new port.
 */
export function setRxPort(
    this: MIDIStateTracker,
    part: TrackedPart,
    rxPort: number
) {
    part.rxPort = rxPort;
    const rx = rxChannelAfterRxPort(part.rxChannel, rxPort);
    // The receive table only depends on the receive channels
    if (rx !== part.rxChannel) this.receiversDirty = true;
    part.rxChannel = rx;
}
