import type { SpessaSynthProcessor } from "../../processor";
import type * as AnalyzedMessage from "../../../midi/midi_tools/analyzed_message";
import type { SysExAcceptedArray } from "../../../utils/types";
import { MIDIControllers } from "../../../midi/enums";
import {
    drumSetupReaches,
    rxChannelFromEntry
} from "../../../midi/midi_tools/state_tracker/part_rules";
import { xgPartAddress } from "../../../midi/midi_tools/midi_utils/addresses";
import { SpessaLog } from "../../../utils/loggin";
import { arrayToHexString } from "../../../utils/other";

/**
 * Applies an analyzed System Exclusive to the synthesizer, after the resets and the device ID were decided
 * (see {@link SpessaSynthProcessor.systemExclusive}). The seek passes the results it already has.
 * @param syx The message, for the log.
 * @param analyzed The results of {@link MIDIUtils.analyzeSysEx} for the message and port.
 * @param port The port the message arrived on.
 * @internal
 */
export function applySysExInternal(
    this: SpessaSynthProcessor,
    syx: SysExAcceptedArray,
    analyzed: readonly AnalyzedMessage.SysEx[],
    port: number
) {
    if (SpessaLog.infoEnabled)
        SpessaLog.info(
            `System Exclusive ${arrayToHexString(syx)}:`,
            analyzed.length === 1 ? analyzed[0] : analyzed
        );
    for (const entry of analyzed) applyAnalyzed.call(this, entry, port);
}

/**
 * Applies one result of {@link MIDIUtils.analyzeSysEx} to the synthesizer.
 * The decoding is done, this only checks the locks, calls the setters and fires the events.
 * Results for parts the synthesizer doesn't have are dropped, nothing here may throw.
 * @param message The analyzed message.
 * @param port The port the message arrived on. XG part numbers of the effect blocks count from its group.
 * @internal
 */
function applyAnalyzed(
    this: SpessaSynthProcessor,
    message: AnalyzedMessage.SysEx,
    port: number
) {
    const system = this.systemParameters;
    switch (message.type) {
        // Logged with the whole message in applySysExInternal
        case "Other With Data": {
            return;
        }

        // A parameter without sound, nothing to do
        case "Ignored Param": {
            return;
        }

        case "Display Data": {
            this.callEvent("displayMessage", [...message.data]);
            return;
        }

        case "Global MIDI Param": {
            // The resets were applied before the analysis, the other mode values do nothing
            if (message.parameter === "system") return;
            this.setMIDIParameter(message.parameter, message.value);
            return;
        }

        case "Channel MIDI Param": {
            const ch = this.midiChannels[message.part];
            if (!ch) return;
            switch (message.parameter) {
                case "rxPort": {
                    if (!ch.setRxPort(message.value))
                        SpessaLog.info(
                            `Rx. Port of ${message.part} not set: the Rx. channel is locked.`
                        );
                    return;
                }

                case "rxChannel": {
                    // GS counts the channel on the port the part listens to
                    ch.setMIDIParameter(
                        "rxChannel",
                        rxChannelFromEntry(
                            message.value,
                            message.relative,
                            ch.rxPort
                        )
                    );
                    return;
                }

                case "drumMap": {
                    ch.setPartMode(message.value);
                    return;
                }

                case "modulationDepth": {
                    // The range is in 1/128 semitones, so the synth stores the nearest RPN step
                    // (5 cents become 4.6875), like an RPN of the same depth
                    ch.setModulationDepthRange(
                        Math.round(message.value * 1.28)
                    );
                    return;
                }

                case "efxAssign": {
                    ch.setMIDIParameter("efxAssign", message.value);
                    this.updateActiveGSEffects();
                    return;
                }

                default: {
                    ch.setMIDIParameter(message.parameter, message.value);
                    return;
                }
            }
        }

        case "Controller Change": {
            const ch = this.midiChannels[message.part];
            if (!ch) return;
            switch (message.controller) {
                // The bank is a direct parameter write that GM receives too (verified on hardware)
                case MIDIControllers.bankSelect:
                case MIDIControllers.bankSelectLSB: {
                    ch.controllerChange(
                        message.controller,
                        message.value,
                        true,
                        true
                    );
                    return;
                }

                // A part pan position turns the random pan off, 0 (random) is a Channel MIDI Param
                case MIDIControllers.pan: {
                    ch.setMIDIParameter("randomPan", false);
                    ch.controllerChange(message.controller, message.value);
                    return;
                }

                default: {
                    ch.controllerChange(message.controller, message.value);
                    return;
                }
            }
        }

        case "Program Change": {
            this.midiChannels[message.part]?.programChange(message.value);
            return;
        }

        case "Controller Matrix": {
            this.midiChannels[message.part]?.setMatrixCell(
                message.system,
                message.source,
                message.destination,
                message.value
            );
            return;
        }

        case "Scale Tuning": {
            this.midiChannels[message.part]?.setScaleTuning(
                message.note,
                message.value
            );
            return;
        }

        case "Octave Tuning": {
            const ch = this.midiChannels[message.part];
            if (!ch) return;
            for (let note = 0; note < 12; note++)
                ch.setScaleTuning(note, message.values[note]);
            return;
        }

        case "Key Tuning": {
            this.tunings[message.program * 128 + message.key] = message.value;
            return;
        }

        case "GS Reverb Param": {
            if (system.gsReverbLock) return;
            if (message.parameter === "macro") {
                // The macro sends its own events
                this.setGSMacro("gsReverb", message.value);
                return;
            }
            this.gsReverbProcessor[message.parameter] = message.value;
            this.callEvent("effectChange", {
                effect: "gsReverb",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "GS Chorus Param": {
            if (system.gsChorusLock) return;
            if (message.parameter === "macro") {
                this.setGSMacro("gsChorus", message.value);
                return;
            }
            this.gsChorusProcessor[message.parameter] = message.value;
            if (message.parameter === "sendLevelToDelay")
                this.updateActiveGSEffects();
            this.callEvent("effectChange", {
                effect: "gsChorus",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "GS Delay Param": {
            if (system.gsDelayLock) return;
            if (message.parameter === "macro") {
                this.setGSMacro("gsDelay", message.value);
                return;
            }
            this.gsDelayProcessor[message.parameter] = message.value;
            this.callEvent("effectChange", {
                effect: "gsDelay",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "GS Equalizer Param": {
            if (system.gsEqualizerLock) return;
            this.gsEqualizerProcessor[message.parameter] = message.value;
            this.callEvent("effectChange", {
                effect: "gsEqualizer",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "GS Insertion Param": {
            if (system.gsInsertionLock) return;
            const insertion = this.gsInsertionBlock;
            if (typeof message.parameter === "number") {
                insertion.setParameter(message.parameter, message.value);
            } else if (message.parameter === "type") {
                insertion.setType(message.value);
                // The type change resets the send to delay
                this.updateActiveGSEffects();
            } else if (message.parameter === "sendEQSwitch") {
                insertion.sendEQSwitch = message.value;
                this.callEvent("effectChange", {
                    effect: "gsInsertion",
                    parameter: "sendEQSwitch",
                    value: message.value
                });
                return;
            } else {
                insertion[message.parameter] = message.value;
                if (message.parameter === "sendLevelToDelay")
                    this.updateActiveGSEffects();
            }
            this.callEvent("effectChange", {
                effect: "gsInsertion",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "XG Reverb Param": {
            if (system.xgReverbLock) return;
            const block = this.xgReverbBlock;
            if (typeof message.parameter === "number")
                block.setParameter(message.parameter, message.value);
            else if (message.parameter === "type") block.setType(message.value);
            else block[message.parameter] = message.value;
            this.callEvent("effectChange", {
                effect: "xgReverb",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "XG Chorus Param": {
            if (system.xgChorusLock) return;
            const block = this.xgChorusBlock;
            if (typeof message.parameter === "number")
                block.setParameter(message.parameter, message.value);
            else if (message.parameter === "type") block.setType(message.value);
            else block[message.parameter] = message.value;
            this.callEvent("effectChange", {
                effect: "xgChorus",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "XG Variation Param": {
            if (system.xgVariationLock) return;
            const block = this.xgVariationBlock;
            if (typeof message.parameter === "number") {
                block.setParameter(message.parameter, message.value);
            } else if (message.parameter === "type") {
                block.setType(message.value);
            } else if (message.parameter === "connection") {
                block.insertionMode = message.value === "insertion";
                this.callEvent("effectChange", {
                    effect: "xgVariation",
                    parameter: "connection",
                    value: message.value
                });
                return;
            } else {
                block[message.parameter] = message.value;
                // The part it reaches counts from the sender's group, like the part numbers
                if (message.parameter === "partNumber")
                    this.xgVariationPartChannel = xgPartAddress(
                        message.value,
                        port
                    );
            }
            this.callEvent("effectChange", {
                effect: "xgVariation",
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "XG Insertion Param": {
            if (system.xgInsertionLock) return;
            const { insertionNumber } = message;
            const insertion = this.xgInsertionBlocks[insertionNumber];
            if (!insertion) return;
            if (typeof message.parameter === "number") {
                insertion.setParameter(message.parameter, message.value);
            } else if (message.parameter === "type") {
                insertion.setType(message.value);
            } else {
                insertion.partNumber = message.value;
                this.xgInsertionPartChannels[insertionNumber] = xgPartAddress(
                    message.value,
                    port
                );
            }
            this.callEvent("effectChange", {
                effect: "xgInsertion",
                insertionNumber,
                parameter: message.parameter,
                value: message.value
            });
            return;
        }

        case "Map Drum Setup": {
            if (system.drumLock) return;
            const { drumMap, key, parameter, value } = message;
            for (const ch of this.midiChannels) {
                if (!drumSetupReaches(ch.midiParameters.drumMap, drumMap))
                    continue;
                // The value is in steps. They are 50 cents in GS, except on the SC-55 map (bank LSB 1) with 100 cents
                ch.drumParams[key][parameter] = (
                    parameter === "pitchCoarse" &&
                    message.system === "gs" &&
                    ch.patch.bankLSB !== 1
                        ? value * 0.5
                        : value
                ) as never;
            }
            return;
        }

        case "User Drum Setup": {
            // The address allows sets 0 to 7, but the Sound Canvas only has two (programs 64 and 65)
            if (
                message.drumSet >= this.soundBankManager.userDrumSets.length ||
                system.userDrumLock
            )
                return;
            this.setUserDrumSetParam(
                message.drumSet,
                message.midiNote,
                message.parameter,
                message.value
            );
            return;
        }

        default: {
            // A new result type has to be handled above
            message satisfies never;
        }
    }
}
