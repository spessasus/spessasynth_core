import type { MIDIStateTracker } from "./midi_state_tracker";
import type { SysExAcceptedArray } from "../../types";
import type * as AnalyzedMessage from "../analyzed_message";
import { analyzeSysEx, gsRxAddress } from "../midi_utils";
import { sysExAction } from "./system_rules";
import { channelParameterId } from "./part_parameters";
import { drumSetupReaches } from "./part_rules";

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
        switch (entry.type) {
            case "Global MIDI Param": {
                if (entry.parameter === "keyShift")
                    this.masterKeyShift = entry.value;
                break;
            }

            // The XG part number of an insertion or the variation (and the variation's connection) picks
            // Which part feeds the effect, like the GS EFX assign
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

            // A drum setup reaches every part that uses its map
            case "Map Drum Setup": {
                for (const part of this.parts)
                    if (
                        drumSetupReaches(part.drumMap, entry.drumMap) &&
                        !reached.includes(part.channel)
                    )
                        reached.push(part.channel);
                break;
            }

            case "Controller Change": {
                const part = this.partAt(entry.channel);
                if (!part) break;
                if (!reached.includes(part.channel)) reached.push(part.channel);
                // The synthesizer sends it to the addressed part through its controller handler
                this.controllerChange(
                    part,
                    entry.controller,
                    entry.value,
                    true
                );
                break;
            }

            case "Program Change": {
                const part = this.partAt(entry.channel);
                if (!part) break;
                if (!reached.includes(part.channel)) reached.push(part.channel);
                this.programChange(part, entry.value);
                break;
            }

            case "Channel MIDI Param": {
                const parameter = entry.parameter;
                if (
                    parameter === "rxChannel" ||
                    parameter === "rxPort" ||
                    parameter === "drumMap" ||
                    parameter === "efxAssign"
                )
                    result.routingChanged = true;
                const part = this.partAt(entry.channel);
                if (!part) break;
                if (!reached.includes(part.channel)) reached.push(part.channel);
                this.wrote(part, channelParameterId(parameter));
                switch (parameter) {
                    case "rxChannel": {
                        // The analyzer gives the GS value as a channel on the port the part listens to
                        // And the XG value as an absolute channel
                        const rx =
                            syx[0] === 0x41 && entry.value >= 0
                                ? gsRxAddress(entry.value, part.rxPort)
                                : entry.value;
                        // The synthesizer rebuilds its receive table only when the channel changes
                        if (rx !== part.rxChannel) this.receiversDirty = true;
                        part.rxChannel = rx;
                        break;
                    }

                    case "rxPort": {
                        this.setRxPort(part, entry.value);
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

                    case "polyMode": {
                        part.setPolyMode(entry.value);
                        break;
                    }

                    case "rxBankSelect": {
                        part.rxBankSelect = entry.value;
                        break;
                    }

                    case "rxNRPN": {
                        part.rxNRPN = entry.value;
                        break;
                    }
                }
                break;
            }
        }
    }
}
