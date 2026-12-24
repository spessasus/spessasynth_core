import type { MIDIStateTracker } from "./midi_state_tracker";
import type { TrackedPart } from "./tracked_part";
import type { MIDIMessage } from "../../midi_message";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../../enums";
import { analyzeNRPN, analyzeRPN } from "../midi_utils";
import {
    parameterSelectChange,
    selectedParameter,
    writeControllerTable
} from "./controller_rules";
import {
    acceptsBankLSB,
    acceptsBankMSB,
    acceptsNRPNDataEntry,
    applyProgramChange,
    drumFlagAfterPreset,
    isDefaultDrumPart,
    isMonoPart,
    monoRestoreNote,
    partMIDIKeyShift,
    portamentoGlides,
    selectsUserDrumSet,
    takesToneMap,
    toneMapPatch
} from "./part_rules";
import {
    channelParameterId,
    DRUM_MAP_PARAMETER,
    PITCH_WHEEL_PARAMETER,
    POLY_MODE_PARAMETER,
    POLY_PRESSURE_PARAMETER,
    PRESSURE_PARAMETER,
    PROGRAM_PARAMETER,
    RANDOM_PAN_PARAMETER
} from "./part_parameters";
import { GS_USER_DRUM_SET_PROGRAMS } from "../../../synthesizer/audio_engine/synth_constants";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";

/**
 * Routes a voice message to the parts that receive it, like the sequencer and the processor do.
 * The song's channels end below its channel count, a message on a port above them reaches nothing.
 * @param event The voice message.
 * @param track The index of its track.
 */
export function voiceMessage(
    this: MIDIStateTracker,
    event: MIDIMessage,
    track: number
) {
    const offset = this.ports.offset(track);
    if (offset === undefined) return;
    const channel = offset + (event.statusByte & 0x0f);
    // The parts are made with the tracker, a song that gets more channels later needs a new tracker
    if (channel >= this.parts.length) return;
    this.result.channel = channel;
    const receivers = this.receiversOf(channel);
    this.result.receivers = receivers;
    const data = event.data;
    switch (event.statusByte & 0xf0) {
        case MIDIMessageTypes.noteOn: {
            // Velocity 0 is a note off
            if (data[1] > 0)
                for (const p of receivers)
                    this.noteOn(this.parts[p], data[0], data[1]);
            else
                for (const p of receivers) this.noteOff(this.parts[p], data[0]);
            break;
        }

        case MIDIMessageTypes.noteOff: {
            for (const p of receivers) this.noteOff(this.parts[p], data[0]);
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            for (const p of receivers)
                this.controllerChange(
                    this.parts[p],
                    data[0] as MIDIController,
                    data[1]
                );
            break;
        }

        case MIDIMessageTypes.programChange: {
            for (const p of receivers)
                this.programChange(this.parts[p], data[0]);
            break;
        }

        case MIDIMessageTypes.pitchWheel: {
            // The synthesizer keeps the pitch wheel a whole 0 to 16383 (setMIDIParameter)
            const pitch = Math.min(
                16_383,
                Math.max(0, (data[1] << 7) | data[0])
            );
            for (const p of receivers) {
                const part = this.parts[p];
                part.pitchWheel = pitch;
                this.wrote(part, PITCH_WHEEL_PARAMETER);
            }
            break;
        }

        case MIDIMessageTypes.channelPressure: {
            for (const p of receivers) {
                const part = this.parts[p];
                part.pressure = data[0];
                this.wrote(part, PRESSURE_PARAMETER);
            }
            break;
        }

        // Not tracked, only reported. A key above 127 (a damaged file) changes nothing in the synthesizer
        case MIDIMessageTypes.polyPressure: {
            if (data[0] > 127) break;
            for (const p of receivers)
                this.wrote(this.parts[p], POLY_PRESSURE_PARAMETER);
            break;
        }
    }
}

/**
 * Mirrors MIDIChannel.controllerChange (channel/controller_change.ts) for the tracked state.
 * The controller is written before it is decided, so a refused bank select is still in the table.
 * @param part The part.
 * @param controller The controller number.
 * @param value The 7-bit value.
 * @param fromSysEx If the controller comes from a part SysEx (its bank select is received in GM too).
 */
export function controllerChange(
    this: MIDIStateTracker,
    part: TrackedPart,
    controller: MIDIController,
    value: number,
    fromSysEx = false
) {
    // The synthesizer refuses a controller number above 127 (a damaged file), nothing changes
    if (controller > 127) return;
    writeControllerTable(part.controllers, controller, value);
    this.wrote(part, controller);
    // The data entry LSB lands in the low bits of the MSB entry, a parameter selection clears the data entry
    if (
        controller === MIDIControllers.dataEntryLSB ||
        (controller >= MIDIControllers.nonRegisteredParameterLSB &&
            controller <= MIDIControllers.registeredParameterMSB)
    )
        this.wrote(part, MIDIControllers.dataEntryMSB);
    switch (controller) {
        // Channel mode messages release every key (held by the pedal or not), then the mode changes
        case MIDIControllers.omniModeOff:
        case MIDIControllers.omniModeOn:
        case MIDIControllers.monoModeOn:
        case MIDIControllers.polyModeOn:
        case MIDIControllers.allNotesOff: {
            part.playingNotes.fill(false);
            if (controller === MIDIControllers.polyModeOn) {
                part.setPolyMode(true);
                this.wrote(part, POLY_MODE_PARAMETER);
            } else if (controller === MIDIControllers.monoModeOn) {
                part.setPolyMode(false);
                this.wrote(part, POLY_MODE_PARAMETER);
            }
            break;
        }

        case MIDIControllers.allSoundOff: {
            // StopAllNotes(true): mono mode has no note left to take over
            part.playingNotes.fill(false);
            part.lastMonoNote = -1;
            break;
        }

        case MIDIControllers.bankSelect: {
            if (acceptsBankMSB(fromSysEx, this.system, part.channel, value))
                part.patch.bankMSB = value;
            break;
        }

        case MIDIControllers.bankSelectLSB: {
            if (acceptsBankLSB(fromSysEx, this.system))
                part.patch.bankLSB = value;
            break;
        }

        case MIDIControllers.registeredParameterLSB:
        case MIDIControllers.registeredParameterMSB:
        case MIDIControllers.nonRegisteredParameterMSB:
        case MIDIControllers.nonRegisteredParameterLSB: {
            part.isRegistered = parameterSelectChange(
                part.controllers,
                controller,
                part.isRegistered
            );
            break;
        }

        case MIDIControllers.dataEntryMSB:
        case MIDIControllers.dataEntryLSB: {
            this.dataEntry(part, controller);
            break;
        }

        case MIDIControllers.resetAllControllers: {
            this.resetRP15(part);
            break;
        }

        // The synthesizer turns random pan off with a pan (not tracked, only reported)
        case MIDIControllers.pan: {
            this.wrote(part, RANDOM_PAN_PARAMETER);
            break;
        }

        case MIDIControllers.portamentoControl: {
            // Portamento from this note on the next note on (MIDI 1.0 specification, page 16)
            part.portamentoNote = value;
            part.portamentoNoteFromNote = false;
            part.portamentoForce = true;
            break;
        }
    }
}

/**
 * Mirrors dataEntry (channel/data_entry.ts) for the tracked state: the selected RPN or NRPN, decoded by the analyzer.
 * Only the coarse and fine tuning and the NRPN part parameters (controllers) are tracked.
 * @param part The part.
 * @param controller The data entry controller, CC 6 or CC 38.
 */
export function dataEntry(
    this: MIDIStateTracker,
    part: TrackedPart,
    controller: MIDIController
) {
    const controllers = part.controllers;
    const value = controllers[MIDIControllers.dataEntryMSB];
    if (part.isRegistered) {
        const rpn = analyzeRPN(
            part.channel,
            selectedParameter(controllers, true),
            value
        );
        if (rpn.type !== "Channel MIDI Param") return;
        this.wrote(part, channelParameterId(rpn.parameter));
        if (rpn.parameter === "keyShift") part.keyShift = rpn.value;
        else if (rpn.parameter === "fineTune") part.fineTune = rpn.value;
        return;
    }
    const selected = selectedParameter(controllers, false);
    if (!acceptsNRPNDataEntry(this.system, selected, controller)) return;
    const nrpn = analyzeNRPN(part.channel, selected, value);
    // The part parameters write their controllers (the custom vibrato and nrpnParamLock are host settings)
    if (nrpn.type === "Controller Change")
        this.controllerChange(part, nrpn.controller, nrpn.value);
    else if (nrpn.type === "Channel MIDI Param")
        this.wrote(part, channelParameterId(nrpn.parameter));
}

/**
 * Mirrors MIDIChannel.programChange (channel/program_change.ts) for the tracked state.
 * The preset lookup gets the patch as the rules left it, the drum flag follows the selected preset.
 * It writes the program, and the drum map when it switches the XG drum setup.
 * @param part The part.
 * @param program The program number.
 */
export function programChange(
    this: MIDIStateTracker,
    part: TrackedPart,
    program: number
) {
    const system = this.system;
    const patch = part.patch;
    this.wrote(part, PROGRAM_PARAMETER);
    const drumMap = applyProgramChange(
        patch,
        system,
        part.channel,
        part.drumMap,
        program
    );
    if (drumMap !== part.drumMap) this.wrote(part, DRUM_MAP_PARAMETER);
    part.drumMap = drumMap;
    part.programBankMSB = patch.bankMSB;
    part.programBankLSB = patch.bankLSB;
    if (takesToneMap(patch)) part.activeToneMap = part.toneMap0;
    const channel10 = isDefaultDrumPart(part.channel);
    const getPreset = this.options.getPreset;
    let presetIsDrum: boolean;
    if (getPreset) {
        // The tracker doesn't know the synthesizer's locks, CC 32 counts as unlocked
        const pick = getPreset(
            toneMapPatch(system, patch, part.activeToneMap, false),
            system,
            channel10
        );
        part.preset = pick;
        if (!pick) {
            // No preset: the part plays nothing and keeps its drum flag
            part.hasPreset = false;
            part.userDrumSet = -1;
            return;
        }
        // The sound bank manager swaps in a user drum set (always a drum preset) where the rule picks one
        part.userDrumSet = selectsUserDrumSet(patch, system, pick)
            ? GS_USER_DRUM_SET_PROGRAMS.indexOf(patch.program)
            : -1;
        presetIsDrum = part.userDrumSet >= 0 || pick.isDrum;
    } else {
        // Without a lookup every patch has a preset, the drum flag comes from the patch (see the class limits)
        part.userDrumSet = selectsUserDrumSet(patch, system, undefined)
            ? GS_USER_DRUM_SET_PROGRAMS.indexOf(patch.program)
            : -1;
        presetIsDrum = BankSelectHacks.requestsDrums(patch, system, channel10);
    }
    part.hasPreset = true;
    part.setDrumFlag(drumFlagAfterPreset(part.drumFlag, presetIsDrum));
}

/**
 * Mirrors the bookkeeping of MIDIChannel.noteOn (channel/note_on.ts): a note the part plays becomes the portamento
 * start note, a held key, and the note and velocity of a mono part.
 * @param part The part.
 * @param note The MIDI note number.
 * @param velocity The received velocity.
 */
export function noteOn(
    this: MIDIStateTracker,
    part: TrackedPart,
    note: number,
    velocity: number
) {
    if (!part.hasPreset || note > 127 || note < 0) return;
    // The key shift may push the note out of range (with the default system key shift parameters)
    const key =
        note +
        Math.trunc(
            partMIDIKeyShift(part.drumFlag, this.masterKeyShift, part.keyShift)
        );
    if (key > 127 || key < 0) return;
    // A note that glides uses up a pending CC 84
    if (
        portamentoGlides(
            part.portamentoForce,
            part.controllers[MIDIControllers.portamentoOnOff],
            part.controllers[MIDIControllers.portamentoTime] >> 7,
            part.drumFlag,
            part.portamentoNote,
            note
        )
    )
        part.portamentoForce = false;
    part.portamentoNote = note;
    part.portamentoNoteFromNote = true;
    part.playingNotes[note] = true;
    if (!isMonoPart(part.polyMode, part.drumFlag)) return;
    part.lastMonoNote = note;
    part.lastMonoVelocity = velocity;
}

/**
 * Mirrors the bookkeeping of MIDIChannel.noteOff (channel/note_off.ts): the key is released,
 * and a mono part plays the highest key still held again.
 * @param part The part.
 * @param note The MIDI note number.
 */
export function noteOff(
    this: MIDIStateTracker,
    part: TrackedPart,
    note: number
) {
    if (note > 127 || note < 0) return;
    part.playingNotes[note] = false;
    if (!isMonoPart(part.polyMode, part.drumFlag)) return;
    const restore = monoRestoreNote(part.playingNotes, part.lastMonoNote, note);
    if (restore !== -1) this.noteOn(part, restore, part.lastMonoVelocity);
}
