import type { MIDIChannel } from "./midi_channel";
import {
    type MIDIController,
    MIDIControllers,
    NonRegisteredParameterTypesMSB
} from "../../../midi/enums";
import {
    parameterSelectChange,
    writeControllerTable
} from "../../../midi/midi_tools/state_tracker/controller_rules";
import {
    acceptsBankLSB,
    acceptsBankMSB
} from "../../../midi/midi_tools/state_tracker/part_rules";
import { GeneratorTypes } from "../../../soundbank/basic_soundbank/generator_types";

/**
 * Handles MIDI controller changes for a channel.
 * @param controller The MIDI controller number (0-127).
 * @param value The value of the controller (0-127).
 * @param sendEvent If an event should be emitted.
 * @param fromSysEx If the controller comes from a part SysEx. Its bank select is a direct parameter write that
 * Rx.BANK SELECT doesn't block.
 * @remarks
 * This function processes MIDI controller changes, updating the channel's
 * midiControllers table and handling special cases like bank select,
 * data entry, and sustain pedal. It also computes modulators for all voices
 * in the channel based on the controller change.
 */
export function controllerChange(
    this: MIDIChannel,
    controller: MIDIController,
    value: number,
    sendEvent = true,
    fromSysEx = false
) {
    if (controller > 127 || value < 0)
        throw new Error("Invalid MIDI Controller.");

    // The data entry LSB is the lower 7 bits of the data entry (CC 6).
    // A lock on the data entry or on its LSB keeps the 14-bit value
    if (
        controller === MIDIControllers.dataEntryLSB &&
        this.lockedControllers[MIDIControllers.dataEntryMSB]
    )
        return;
    if (this.lockedControllers[controller]) return;
    writeControllerTable(this._midiControllers, controller, value);

    // Interpret special CCs
    {
        switch (controller) {
            // Channel mode messages
            // Mono and Poly On act as All Notes Off too, as MIDI 1.0 asks (SFe 4.0, section 11.5)
            case MIDIControllers.omniModeOff:
            case MIDIControllers.omniModeOn:
            case MIDIControllers.monoModeOn:
            case MIDIControllers.polyModeOn:
            case MIDIControllers.allNotesOff: {
                if (
                    this._midiControllers[MIDIControllers.sustainPedal] >=
                        8192 &&
                    (this._midiParameters.polyMode || this._drumChannel)
                ) {
                    // A note off for every voice: the pedal holds them, like GS and XG devices do.
                    // Voices that ignore note off are not held, so they get released
                    this.noteOnID.fill(0);
                    this.noteOffID.fill(0);
                    this.playingNotes.fill(false);
                    let vc = 0;
                    if (this._voiceCount > 0)
                        for (const v of this.synthCore.voices) {
                            if (!(v.channel === this.channel && v.isActive)) {
                                continue;
                            }

                            if (
                                v.modulatedGenerators[
                                    GeneratorTypes.ignoreNoteOff
                                ] !== 0
                            )
                                v.releaseVoice(this.synthCore.currentTime);
                            else if (!v.isInRelease) v.isHeld = true;
                            if (++vc >= this._voiceCount) break; // We already checked all the voices
                        }
                } else this.stopAllNotes();
                // The mode changes after the notes off, so they follow the previous mode
                if (controller === MIDIControllers.polyModeOn) {
                    this.setMIDIParameter("polyMode", true);
                } else if (controller === MIDIControllers.monoModeOn) {
                    this.setMIDIParameter("polyMode", false);
                }
                break;
            }

            case MIDIControllers.allSoundOff: {
                this.stopAllNotes(true);
                break;
            }

            // Special case: bank select
            case MIDIControllers.bankSelect: {
                if (
                    acceptsBankMSB(
                        this._midiParameters.rxBankSelect,
                        fromSysEx,
                        this.channelSystem,
                        this.channel,
                        value
                    )
                )
                    this.setBankMSB(value);
                break;
            }

            case MIDIControllers.bankSelectLSB: {
                if (
                    acceptsBankLSB(this._midiParameters.rxBankSelect, fromSysEx)
                )
                    this.setBankLSB(value);
                break;
            }

            case MIDIControllers.pan: {
                // Pan disables random pan
                if (this._midiParameters.randomPan)
                    this.setMIDIParameter("randomPan", false);
                this.computeModulatorsAll(1, controller);
                break;
            }

            case MIDIControllers.variationDepth: {
                this.synthCore.updateActiveGSEffects();
                // The send itself is a modulator (variationEffectsSend)
                this.computeModulatorsAll(1, controller);
                break;
            }

            case MIDIControllers.registeredParameterLSB:
            case MIDIControllers.registeredParameterMSB: {
                this.lastParameterIsRegistered = parameterSelectChange(
                    this._midiControllers,
                    controller,
                    this.lastParameterIsRegistered
                );
                break;
            }

            case MIDIControllers.nonRegisteredParameterMSB: {
                // Sf spec section 9.6.2
                this.sf2NRPNGeneratorLSB = 0;
                this.lastParameterIsRegistered = parameterSelectChange(
                    this._midiControllers,
                    controller,
                    this.lastParameterIsRegistered
                );
                break;
            }

            case MIDIControllers.nonRegisteredParameterLSB: {
                if (
                    this._midiControllers[
                        MIDIControllers.nonRegisteredParameterMSB
                    ] >>
                        7 ===
                    NonRegisteredParameterTypesMSB.SF2
                ) {
                    // If a <100 value has already been sent, reset!
                    if (this.sf2NRPNGeneratorLSB % 100 !== 0)
                        this.sf2NRPNGeneratorLSB = 0;

                    switch (value) {
                        case 100: {
                            this.sf2NRPNGeneratorLSB += 100;

                            break;
                        }
                        case 101: {
                            this.sf2NRPNGeneratorLSB += 1000;

                            break;
                        }
                        case 102: {
                            this.sf2NRPNGeneratorLSB += 10_000;

                            break;
                        }
                        default: {
                            if (value < 100) this.sf2NRPNGeneratorLSB += value;
                        }
                    }
                }

                this.lastParameterIsRegistered = parameterSelectChange(
                    this._midiControllers,
                    controller,
                    this.lastParameterIsRegistered
                );
                break;
            }

            case MIDIControllers.dataEntryMSB:
            case MIDIControllers.dataEntryLSB: {
                this.dataEntry();
                break;
            }

            case MIDIControllers.resetAllControllers: {
                this.resetRP15();
                break;
            }

            case MIDIControllers.sustainPedal: {
                if (value < 64) {
                    let vc = 0;
                    if (this._voiceCount > 0)
                        for (const v of this.synthCore.voices) {
                            if (!(
                                v.channel === this.channel &&
                                v.isActive &&
                                v.isHeld
                            )) {
                                continue;
                            }

                            v.isHeld = false;
                            v.releaseVoice(this.synthCore.currentTime);
                            if (++vc >= this._voiceCount) break; // We already checked all the voices
                        }
                }
                // The pedal is still a modulator source (SFe 4.0, section 7.4)
                this.computeModulatorsAll(1, controller);
                break;
            }

            case MIDIControllers.portamentoControl: {
                // Force portamento (MIDI 1.0 specification, page 16)
                // Even if portamento on/off (cc#65) is off
                this.lastPortamentoNote = value;
                this.portamentoForce = true;
                this.computeModulatorsAll(1, controller);
                break;
            }

            // Default: just compute modulators
            default: {
                this.computeModulatorsAll(1, controller);
                break;
            }
        }
    }
    if (!sendEvent) return;

    this.synthCore.callEvent("controllerChange", {
        channel: this.channel,
        controller: controller,
        value: value
    });
}
