import {
    rxChannelAfterRxPort,
    rxChannelFromEntry
} from "../../rules/receive_rules";
import type { MIDIStateTracker } from "./midi_state_tracker";
import type { SysExAcceptedArray } from "../../../utils/types";
import type * as AnalyzedMessage from "../../messages/analyzed_message";
import { analyzeSysEx } from "../../messages/midi_utils";
import { sysExAction } from "../../messages/system_rules";
import { channelParameterId } from "./part_parameters";

/**
 * Decides a System Exclusive like the synthesizer (systemExclusive in processor.ts) and applies the analyzer's
 * entries to the parts they reach. The message arrives from the track's device port, like in the sequencer.
 * @param syx The message without the F0 byte.
 * @param track The index of its track.
 * @param given The message already analyzed from the track's device port, analyzed here when not given.
 */
export function systemExclusive(
    this: MIDIStateTracker,
    syx: SysExAcceptedArray,
    track: number,
    given?: readonly AnalyzedMessage.SysEx[]
) {
    const result = this.result;
    const port = this.ports.devicePort(track);
    const action = sysExAction(syx, port, this.options.deviceID);
    result.sysExAction = action;
    if (action === "ignore") return;
    const analyzed = given ?? analyzeSysEx(syx, port);
    result.analyzed = analyzed;
    if (action !== "apply") {
        this.resetSystem(this.replace(action));
        return;
    }
    const reached = this.reachedParts;
    for (const entry of analyzed) {
        this.addReachedParts(entry, reached);
        switch (entry.type) {
            case "Global MIDI Param": {
                if (entry.parameter === "keyShift")
                    this.masterKeyShift = entry.value;
                break;
            }

            // The XG part number of an insertion or the variation picks the part that feeds it, like the EFX assign.
            // So does the variation's connection
            case "XG Insertion Param": {
                if (entry.parameter === "partNumber")
                    result.routingChanged = true;
                break;
            }

            case "XG Variation Param": {
                if (
                    entry.parameter === "partNumber" ||
                    entry.parameter === "connection"
                )
                    result.routingChanged = true;
                break;
            }

            case "GS Insertion Param": {
                if (
                    entry.parameter === "type" ||
                    entry.parameter === "controlSource1" ||
                    entry.parameter === "controlSource2"
                )
                    result.routingChanged = true;
                break;
            }

            case "Controller Change": {
                const part = this.partAt(entry.part);
                if (!part) break;
                // The synthesizer sends it to the addressed part through its controller handler.
                // A bank select from a SysEx is received in GM too
                this.controllerChange(
                    part,
                    entry.controller,
                    entry.value,
                    true
                );
                break;
            }

            case "Program Change": {
                const part = this.partAt(entry.part);
                if (!part) break;
                this.programChange(part, entry.value);
                break;
            }

            case "Channel MIDI Param": {
                const parameter = entry.parameter;
                const part = this.partAt(entry.part);
                // A locked receive channel ignores Rx CHANNEL and RX PORT, the part keeps its port too.
                // The synthesizer refuses them (setMIDIParameter, MIDIChannel.setRxPort), nothing changes
                if (
                    part &&
                    (parameter === "rxChannel" || parameter === "rxPort") &&
                    this.isRxLocked(part)
                )
                    break;
                if (
                    parameter === "rxChannel" ||
                    parameter === "rxPort" ||
                    parameter === "drumMap" ||
                    parameter === "efxAssign"
                )
                    result.routingChanged = true;
                if (!part) break;
                this.wrote(part, channelParameterId(parameter));
                switch (parameter) {
                    case "rxChannel": {
                        this.setRxChannel(
                            part,
                            rxChannelFromEntry(
                                entry.value,
                                entry.relative,
                                part.rxPort
                            )
                        );
                        break;
                    }

                    case "rxPort": {
                        // Mirrors MIDIChannel.setRxPort: the same channel number on the new port
                        part.rxPort = entry.value;
                        this.setRxChannel(
                            part,
                            rxChannelAfterRxPort(part.rxChannel, entry.value)
                        );
                        break;
                    }

                    case "drumMap": {
                        if (this.setPartMode(part, entry.value))
                            this.partModeParts.push(part.channel);
                        break;
                    }

                    case "keyShift": {
                        part.keyShift = entry.value;
                        break;
                    }

                    case "fineTune": {
                        part.fineTune = entry.value;
                        break;
                    }

                    case "velocitySenseDepth": {
                        part.velocitySenseDepth = entry.value;
                        break;
                    }

                    case "velocitySenseOffset": {
                        part.velocitySenseOffset = entry.value;
                        break;
                    }

                    case "polyMode": {
                        part.setPolyMode(entry.value);
                        break;
                    }

                    case "toneMap0": {
                        part.toneMap0 = entry.value;
                        break;
                    }

                    case "pitchOffsetFine": {
                        part.pitchOffsetFine = entry.value;
                        break;
                    }
                }
                break;
            }

            // These change nothing the tracker follows. A drum setup reaches every part that uses its map
            case "Map Drum Setup":
            case "GS Reverb Param":
            case "GS Chorus Param":
            case "GS Delay Param":
            case "GS Equalizer Param":
            case "XG Reverb Param":
            case "XG Chorus Param":
            case "User Drum Setup":
            case "Display Data":
            case "Controller Matrix":
            case "Scale Tuning":
            case "Octave Tuning":
            case "Key Tuning":
            case "Unsupported Param":
            case "Other With Data": {
                break;
            }

            default: {
                // A new result type has to be handled above
                entry satisfies never;
            }
        }
    }
}
