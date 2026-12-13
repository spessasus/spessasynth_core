import { SpessaLog } from "../../../utils/loggin";
import { readBinaryString } from "../../../utils/byte_functions/string";
import type { SpessaSynthProcessor } from "../../processor";
import type { MIDIChannel } from "../channel/midi_channel";
import type { SysExAcceptedArray } from "../../../midi/types";
import { hasDataBytes } from "../../../midi/midi_tools/sysex_data";

/**
 * Calculates frequency for MIDI Tuning Standard.
 * @param byte1 The first byte (midi note).
 * @param byte2 The second byte (most significant bits).
 * @param byte3 The third byte (the least significant bits).
 * @returns The MIDI note with the fraction added (in semitones), or -1 for no change.
 */
function getTuning(byte1: number, byte2: number, byte3: number): number {
    // No change
    if (byte1 === 0x7f && byte2 === 0x7f && byte3 === 0x7f) {
        return -1;
    }

    const midiNote = byte1;

    const fraction = (byte2 << 7) | byte3; // Combine byte2 and byte3 into a 14-bit number
    // The fraction is in 1/16384 semitone units (100/16384 cents)
    return midiNote + fraction / 16_384;
}

/**
 * Sets all 12 notes of the scale tuning of a channel, if the synth has it.
 * @param channel The channel.
 * @param tuning The cents of the 12 notes.
 */
function setOctaveTuning(channel: MIDIChannel | undefined, tuning: Int8Array) {
    if (!channel) return;
    for (let note = 0; note < 12; note++)
        channel.setScaleTuning(note, tuning[note]);
}

/**
 * Handles a Universal system exclusive (realtime/non-realtime)
 * @param syx The SysEx data, starting with 0x7E (non-realtime) or 0x7F (realtime).
 * @param port The MIDI port the message arrived on, its per-channel messages reach its channels.
 * -1 reaches no channel.
 */
export function universalSystemExclusive(
    this: SpessaSynthProcessor,
    syx: SysExAcceptedArray,
    port: number
) {
    const isRealtime = syx[0] === 0x7f;
    switch (syx[2]) {
        // Device control (realtime only, non-realtime 04 is MIDI Time Code)
        case 0x04: {
            if (!isRealtime) {
                SpessaLog.gmFail("Universal System Exclusive", syx);
                break;
            }
            switch (syx[3]) {
                default: {
                    SpessaLog.gmFail("Device Control", syx);
                    break;
                }

                case 0x01: {
                    // Master volume
                    const vol = (syx[5] << 7) | syx[4];
                    this.setMIDIParameter("volume", vol / 16_383);
                    SpessaLog.gmInfo("Master Volume", vol);
                    break;
                }

                case 0x02: {
                    // Master balance
                    // Complete MIDI 1.0 Detailed Specification page 57
                    // This is not specified in GM2 spec for some reason
                    const balance = (syx[5] << 7) | syx[4];
                    const pan = (balance - 8192) / 8192;
                    this.setMIDIParameter("pan", pan);
                    SpessaLog.gmInfo("Master Balance", pan);
                    break;
                }

                case 0x03: {
                    // Fine-tuning
                    const tuningValue = ((syx[5] << 7) | syx[4]) - 8192;
                    const cents = tuningValue / 81.92; // [-100;+99] cents range
                    this.setMIDIParameter("fineTune", cents);
                    SpessaLog.gmInfo("Master Fine Tuning", cents, "cents");
                    break;
                }

                case 0x04: {
                    // Coarse tuning
                    // Lsb is ignored
                    const keyShift = syx[5] - 64;
                    this.setMIDIParameter("keyShift", keyShift);
                    SpessaLog.gmInfo("Master Coarse Tuning", keyShift, "keys");
                    break;
                }

                case 0x05: {
                    // Global Parameter control
                    if (
                        syx[4] !== 0x01 || // Slot Path Length
                        syx[5] !== 0x01 || // Parameter ID Width
                        syx[6] !== 0x01 || // Value Width
                        syx[7] !== 0x01 // Slot Path MSB
                    ) {
                        SpessaLog.gmFail("Global Parameter Control", syx);
                        break;
                    }
                    // Slot Path LSB
                    switch (syx[8]) {
                        default: {
                            SpessaLog.gmFail("Global Parameter Control", syx);
                            break;
                        }

                        case 0x01: {
                            // Reverb
                            const value = syx[10];
                            // Parameter
                            switch (syx[9]) {
                                default: {
                                    SpessaLog.gmFail(
                                        "Reverb Parameter Control",
                                        syx
                                    );
                                    break;
                                }

                                case 0x00: {
                                    // Reverb type
                                    // Match 8850 manual, page 231
                                    // All match except for plate which is 8 in GM and 5 in GS
                                    const macro = value === 0x08 ? 0x05 : value;
                                    this.setReverbMacro(macro);
                                    SpessaLog.gmInfo("Reverb Type", macro);
                                    break;
                                }

                                case 0x01: {
                                    // Reverb time
                                    this.gsReverbProcessor.time = value;
                                    SpessaLog.gmInfo("Reverb Time", value);
                                    this.callEvent("effectChange", {
                                        effect: "gsReverb",
                                        parameter: "time",
                                        value
                                    });
                                }
                            }
                            break;
                        }

                        case 0x02: {
                            // Chorus
                            const value = syx[10];
                            // Parameter
                            switch (syx[9]) {
                                default: {
                                    SpessaLog.gmFail(
                                        "Chorus Parameter Control",
                                        syx
                                    );
                                    break;
                                }

                                case 0x00: {
                                    // Chorus type
                                    // Match 8850 manual, page 231
                                    // All match
                                    this.setChorusMacro(value);
                                    SpessaLog.gmInfo("Chorus Type", value);
                                    break;
                                }

                                case 0x01: {
                                    // Mod rate
                                    this.gsChorusProcessor.rate = value;
                                    SpessaLog.gmInfo("Chorus Mod Rate", value);
                                    this.callEvent("effectChange", {
                                        effect: "gsChorus",
                                        parameter: "rate",
                                        value
                                    });
                                    break;
                                }

                                case 0x02: {
                                    // Mod depth
                                    this.gsChorusProcessor.depth = value;
                                    SpessaLog.gmInfo("Chorus Mod Depth", value);
                                    this.callEvent("effectChange", {
                                        effect: "gsChorus",
                                        parameter: "depth",
                                        value
                                    });
                                    break;
                                }

                                case 0x03: {
                                    // Mod feedback
                                    this.gsChorusProcessor.feedback = value;
                                    SpessaLog.gmInfo(
                                        "Chorus Mod Feedback",
                                        value
                                    );
                                    this.callEvent("effectChange", {
                                        effect: "gsChorus",
                                        parameter: "feedback",
                                        value
                                    });
                                    break;
                                }

                                case 0x04: {
                                    // Mod send to reverb
                                    this.gsChorusProcessor.sendLevelToReverb =
                                        value;
                                    SpessaLog.gmInfo(
                                        "Chorus Send to Reverb",
                                        value
                                    );
                                    this.callEvent("effectChange", {
                                        effect: "gsChorus",
                                        parameter: "sendLevelToReverb",
                                        value
                                    });
                                    break;
                                }
                            }
                        }
                    }
                }
            }
            break;
        }

        // General MIDI (non-realtime)
        case 0x09: {
            if (isRealtime) {
                SpessaLog.gmFail("Universal System Exclusive", syx);
                break;
            }
            // GM system on/off and GM2 system on are resets (shared system rules), nothing else is supported
            SpessaLog.gmFail("System Exclusive", syx);
            break;
        }

        // MIDI Tuning standard
        // https://midi.org/midi-tuning-updated-specification
        case 0x08: {
            let currentMessageIndex = 4;
            switch (syx[3]) {
                // Bulk tuning dump: all 128 notes (non-realtime)
                case 0x01: {
                    if (isRealtime) {
                        SpessaLog.gmFail("MIDI Tuning Standard", syx);
                        break;
                    }
                    // The program, the name and 3 bytes for each of the 128 notes
                    if (!hasDataBytes(syx, 4, 17 + 128 * 3, false)) {
                        SpessaLog.gmFail("Bulk Tuning Dump (cut off)", syx);
                        return;
                    }
                    const program = syx[currentMessageIndex++];
                    // Read the name
                    const tuningName = readBinaryString(
                        syx,
                        16,
                        currentMessageIndex
                    );
                    currentMessageIndex += 16;
                    // 128 frequencies follow
                    for (let midiNote = 0; midiNote < 128; midiNote++) {
                        // Set the given tuning to the program, "no change" keeps the key as it is
                        const tune = getTuning(
                            syx[currentMessageIndex++],
                            syx[currentMessageIndex++],
                            syx[currentMessageIndex++]
                        );
                        if (tune >= 0)
                            this.tunings[program * 128 + midiNote] = tune;
                    }
                    SpessaLog.gmInfo(
                        "Bulk Tuning Dump",
                        `${tuningName}, program ${program}`
                    );
                    break;
                }

                // Single note change
                // Single note change bank
                case 0x02:
                case 0x07: {
                    if (syx[3] === 0x02 && !isRealtime) {
                        // Non-realtime 02 is a bulk dump request
                        SpessaLog.gmFail("MIDI Tuning Standard", syx);
                        break;
                    }
                    if (syx[3] === 0x07) {
                        // Skip the bank
                        currentMessageIndex++;
                    }
                    // A short message would write NaN, so it is dropped whole
                    if (
                        !hasDataBytes(syx, currentMessageIndex, 2, false) ||
                        !hasDataBytes(
                            syx,
                            currentMessageIndex + 2,
                            syx[currentMessageIndex + 1] * 4,
                            false
                        )
                    ) {
                        SpessaLog.gmFail("Single Note Tuning (cut off)", syx);
                        return;
                    }
                    // Get program and number of changes
                    const tuningProgram = syx[currentMessageIndex++];
                    const numberOfChanges = syx[currentMessageIndex++];
                    for (let i = 0; i < numberOfChanges; i++) {
                        const midiNote = syx[currentMessageIndex++];
                        // Set the given tuning to the program, "no change" keeps the key as it is
                        const tune = getTuning(
                            syx[currentMessageIndex++],
                            syx[currentMessageIndex++],
                            syx[currentMessageIndex++]
                        );
                        if (tune >= 0)
                            this.tunings[tuningProgram * 128 + midiNote] = tune;
                    }
                    SpessaLog.gmInfo(
                        "Single Note Tuning",
                        `program: ${tuningProgram}. Keys affected: ${numberOfChanges}`
                    );
                    break;
                }

                // Octave tuning (1 byte)
                // And octave tuning (2 bytes)
                case 0x09:
                case 0x08: {
                    if (
                        !hasDataBytes(syx, 4, syx[3] === 0x08 ? 15 : 27, false)
                    ) {
                        SpessaLog.gmFail("Octave Scale Tuning (cut off)", syx);
                        return;
                    }
                    // Get tuning:
                    const newOctaveTuning = new Int8Array(12);
                    // Start from bit 7
                    if (syx[3] === 0x08) {
                        // 1 byte tuning: 0 is -64 cents, 64 is 0, 127 is +63
                        for (let i = 0; i < 12; i++) {
                            newOctaveTuning[i] = syx[7 + i] - 64;
                        }
                    } else {
                        // 2 byte tuning. Like fine tune: 0 is -100 cents, 8192 is 0 cents, 16,383 is +100 cents
                        for (let i = 0; i < 24; i += 2) {
                            const tuning =
                                ((syx[7 + i] << 7) | syx[8 + i]) - 8192;
                            newOctaveTuning[i / 2] = Math.floor(tuning / 81.92); // Map to [-100;+99] cents
                        }
                    }
                    // Apply to the channels of the port (ordered from 0), port -1 has none
                    if (port < 0) break;
                    const channelOffset = port * 16;
                    // Bit 1: 14 and 15
                    if ((syx[4] & 1) === 1) {
                        setOctaveTuning(
                            this.midiChannels[14 + channelOffset],
                            newOctaveTuning
                        );
                    }
                    if (((syx[4] >> 1) & 1) === 1) {
                        setOctaveTuning(
                            this.midiChannels[15 + channelOffset],
                            newOctaveTuning
                        );
                    }

                    // Bit 2: channels 7 to 13
                    for (let i = 0; i < 7; i++) {
                        const bit = (syx[5] >> i) & 1;
                        if (bit === 1) {
                            setOctaveTuning(
                                this.midiChannels[7 + i + channelOffset],
                                newOctaveTuning
                            );
                        }
                    }

                    // Bit 3: channels 0 to 6
                    for (let i = 0; i < 7; i++) {
                        const bit = (syx[6] >> i) & 1;
                        if (bit === 1) {
                            setOctaveTuning(
                                this.midiChannels[i + channelOffset],
                                newOctaveTuning
                            );
                        }
                    }

                    SpessaLog.gmInfo(
                        "Octave Scale Tuning",
                        newOctaveTuning.join(" ")
                    );
                    break;
                }

                default: {
                    SpessaLog.gmFail("MIDI Tuning Standard", syx);
                    break;
                }
            }
            break;
        }

        default: {
            SpessaLog.gmFail("Universal System Exclusive", syx);
        }
    }
}
