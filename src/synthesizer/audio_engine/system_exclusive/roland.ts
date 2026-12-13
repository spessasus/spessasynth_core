import {
    acceptsRxPort,
    drumSetupReaches,
    rxPortFromSender
} from "../../../midi/midi_tools/state_tracker/part_rules";
import { SpessaLog } from "../../../utils/loggin";
import {
    type MatrixDestination,
    type MatrixSource,
    type MIDIController,
    MIDIControllers
} from "../../../midi/enums";
import { readBinaryString } from "../../../utils/byte_functions/string";
import type { SpessaSynthProcessor } from "../../processor";
import * as MIDIUtils from "../../../midi/midi_tools/midi_utils";
import type { SysExAcceptedArray } from "../../../midi/types";
import { ConsoleColors } from "../../../utils/other";
import {
    DEFAULT_GS_DRUM_MAP,
    hasDataBytes,
    isWholeParameterMessage,
    MELODIC_MAP
} from "../../../midi/midi_tools/sysex_data";

function handleUserDrum(
    this: SpessaSynthProcessor,
    a2: number,
    a3: number,
    data: number,
    syx: SysExAcceptedArray
) {
    const drumSet = a2 >> 4;
    // The address allows sets 0 to 7, but the Sound Canvas only has two (programs 65 and 66)
    if (drumSet >= this.soundBankManager.userDrumSets.length) {
        SpessaLog.gsFail("User Drum set", syx, `Invalid set ${drumSet}`);
        return;
    }
    const midiNote = a3;
    const command = a2 & 0xf;
    // The name is only shown on the display, which the lock doesn't cover
    if (this.systemParameters.userDrumLock && command !== 0) return;
    switch (command) {
        default: {
            SpessaLog.gsFail("User Drum set", syx);
            return;
        }

        // User drum set name
        case 0: {
            const newName = readBinaryString(syx, 12, 7).trim();
            SpessaLog.gsInfo(`User Drum Set ${drumSet} Name`, newName);
            this.callEvent("displayMessage", [...syx]);
            return;
        }

        case 0x1: {
            // Here it's relative to 60, not 64 like NRPN. For some reason...
            const pitch = data - 60;

            // Use the full 100 cents here as we choose the correct pitch (50 or 100 cents) when committing changes
            this.setUserDrumSetParam(drumSet, midiNote, "pitchCoarse", pitch);
            return;
        }

        case 0x2: {
            // Drum Level
            this.setUserDrumSetParam(drumSet, midiNote, "level", data);
            return;
        }

        case 0x3: {
            // Drum Assign Group (exclusive class)
            this.setUserDrumSetParam(drumSet, midiNote, "assignGroup", data);
            return;
        }

        case 0x4: {
            // Pan
            this.setUserDrumSetParam(drumSet, midiNote, "pan", data);
            return;
        }

        case 0x5: {
            // Reverb
            this.setUserDrumSetParam(drumSet, midiNote, "reverbSend", data);
            return;
        }

        case 0x6: {
            // Chorus
            this.setUserDrumSetParam(drumSet, midiNote, "chorusSend", data);
            return;
        }

        case 0x7: {
            // Receive Note Off
            this.setUserDrumSetParam(
                drumSet,
                midiNote,
                "rxNoteOff",
                data === 1
            );
            return;
        }

        case 0x8: {
            // Receive Note On
            this.setUserDrumSetParam(drumSet, midiNote, "rxNoteOn", data === 1);
            return;
        }

        case 0x9: {
            // Delay
            this.setUserDrumSetParam(drumSet, midiNote, "variationSend", data);
            return;
        }

        // Source drum set
        case 0xa: {
            this.setUserDrumSetParam(drumSet, midiNote, "sourceDrumSet", data);
            return;
        }

        // Program number
        case 0xb: {
            this.setUserDrumSetParam(drumSet, midiNote, "program", data);
            return;
        }

        // Source note number
        case 0xc: {
            this.setUserDrumSetParam(
                drumSet,
                midiNote,
                "sourceNoteNumber",
                data
            );
            return;
        }
    }
}

/**
 * Handles a Roland GS system exclusive
 * https://www.bandtrax.com.au/sysex.htm
 * https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf
 * @param syx The SysEx data, starting with 0x41.
 * @param port The MIDI port the message arrived on, the part addresses resolve from it per group of 4 ports.
 * -1 reaches no part.
 */
export function rolandSystemExclusive(
    this: SpessaSynthProcessor,
    syx: SysExAcceptedArray,
    port: number
) {
    // 0x12: DT1 (Device Transmit)
    if (syx[3] === 0x12) {
        // A cut off message would set F7 or nothing as its value, or read keys past the 128 there are
        if (!isWholeParameterMessage(syx, 4)) {
            SpessaLog.gsFail("System Exclusive", syx, "Cut off.");
            return;
        }
        // Model ID
        switch (syx[2]) {
            // GS
            case 0x42: {
                // This is a GS sysex
                const a1 = syx[4];
                const a2 = syx[5];
                const a3 = syx[6];

                const data = syx[7];

                // The mode sets (00 00 7F and 40/50 00 7F) and the ignored ports are decided in system_rules

                // CHANNEL MSG RX PORT (measured on hardware): the part bb of the sender's group
                // Listens to port vv of the group. Only the group of the arrival port counts, not its position
                if (a1 === 0x00 && a2 === 0x01) {
                    const channel = MIDIUtils.gsRxPortAddress(a3, port);
                    const ch = this.midiChannels[channel];
                    if (!ch || !acceptsRxPort(data)) {
                        SpessaLog.gsFail("Channel Msg Rx Port", syx);
                        return;
                    }
                    const rxPort = rxPortFromSender(port, data);
                    if (ch.setRxPort(rxPort))
                        SpessaLog.gsInfo(`Rx. Port on ${channel}`, rxPort);
                    else
                        SpessaLog.gsFail(
                            "Channel Msg Rx Port",
                            syx,
                            "The Rx. channel is locked."
                        );
                    return;
                }

                // Patch Parameter
                if (a1 === 0x40 || a1 === 0x50) {
                    // 50 means BLOCK B, resolved with the part number below
                    // Testcase: 95043-2.KYC.mid
                    // System Parameter
                    if (a2 === 0x00) {
                        switch (a3) {
                            case 0x00: {
                                // Roland GS master tune, four nibbles
                                if (!hasDataBytes(syx, 7, 4, true)) {
                                    SpessaLog.gsFail(
                                        "Master Tune",
                                        syx,
                                        "Cut off."
                                    );
                                    return;
                                }
                                const tune =
                                    (data << 12) |
                                    (syx[8] << 8) |
                                    (syx[9] << 4) |
                                    syx[10];
                                const cents = (tune - 1024) / 10;
                                this.setMIDIParameter("fineTune", cents);
                                SpessaLog.gsInfo("Master Tune", cents, "cents");
                                break;
                            }

                            case 0x04: {
                                // Roland GS master volume
                                SpessaLog.gsInfo("Master Volume", data);
                                this.setMIDIParameter("volume", data / 127);
                                break;
                            }

                            case 0x05: {
                                // Roland master key shift
                                const transpose = data - 64;
                                SpessaLog.gsInfo(
                                    "Master Key-Shift",
                                    transpose,
                                    "keys"
                                );
                                this.setMIDIParameter("keyShift", transpose);
                                break;
                            }

                            case 0x06: {
                                // Roland master pan
                                // 63, it ranges from 1 to 127, NOT 0 to 127!
                                const pan = Math.max(-1, (data - 64) / 63);

                                SpessaLog.gsInfo("Master Pan", pan);
                                this.setMIDIParameter("pan", pan);
                                break;
                            }

                            case 0x7f: {
                                // Mode set: 00 and 7F are resets (shared system rules), other values do nothing
                                break;
                            }

                            default: {
                                SpessaLog.gsFail("System Parameter", syx);
                                break;
                            }
                        }
                        return;
                    }

                    // Part Parameter, Patch Common (Effects)
                    if (a2 === 0x01) {
                        const isReverb = a3 >= 0x30 && a3 <= 0x37;
                        // Disable effect editing if locked
                        if (isReverb && this.systemParameters.gsReverbLock)
                            return;
                        const isChorus = a3 >= 0x38 && a3 <= 0x40;
                        if (isChorus && this.systemParameters.gsChorusLock)
                            return;
                        const isDelay = a3 >= 0x50 && a3 <= 0x5a;
                        if (isDelay && this.systemParameters.gsDelayLock)
                            return;

                        switch (a3) {
                            default: {
                                SpessaLog.gsFail("Patch Common Parameter", [
                                    a3
                                ]);
                                break;
                            }

                            case 0x00: {
                                // Patch name
                                const patchName = readBinaryString(syx, 16, 7);
                                SpessaLog.gsInfo("Patch name", patchName);
                                this.callEvent("displayMessage", [...syx]);
                                break;
                            }
                            // Reverb
                            case 0x30: {
                                // Reverb macro
                                this.setReverbMacro(data);
                                SpessaLog.gsInfo("Reverb Macro", data);
                                // Event called in setMacro
                                break;
                            }
                            case 0x31: {
                                // Reverb character
                                this.gsReverbProcessor.character = data;
                                SpessaLog.gsInfo("Reverb Character", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "character",
                                    value: data
                                });
                                break;
                            }
                            case 0x32: {
                                // Reverb pre-PLF
                                this.gsReverbProcessor.preLowpass = data;
                                SpessaLog.gsInfo("Reverb Pre-LPF", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "preLowpass",
                                    value: data
                                });
                                break;
                            }
                            case 0x33: {
                                // Reverb level
                                this.gsReverbProcessor.level = data;
                                SpessaLog.gsInfo("Reverb Level", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "level",
                                    value: data
                                });
                                break;
                            }
                            case 0x34: {
                                // Reverb time
                                this.gsReverbProcessor.time = data;
                                SpessaLog.gsInfo("Reverb Time", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "time",
                                    value: data
                                });
                                break;
                            }
                            case 0x35: {
                                // Reverb delay feedback
                                this.gsReverbProcessor.delayFeedback = data;
                                SpessaLog.gsInfo("Reverb Delay Feedback", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "delayFeedback",
                                    value: data
                                });
                                break;
                            }

                            case 0x36: {
                                // Reverb send to chorus, legacy SC-55 that's recognized by later models and unsupported.
                                break;
                            }

                            case 0x37: {
                                // Reverb predelay time
                                this.gsReverbProcessor.preDelayTime = data;
                                SpessaLog.gsInfo("Reverb Predelay Time", data);
                                this.callEvent("effectChange", {
                                    effect: "gsReverb",
                                    parameter: "preDelayTime",
                                    value: data
                                });
                                break;
                            }

                            // Chorus
                            case 0x38: {
                                // Chorus macro
                                this.setChorusMacro(data);
                                SpessaLog.gsInfo("Chorus Macro", data);
                                // Event called in setMacro
                                break;
                            }
                            case 0x39: {
                                // Chorus pre-LPF
                                this.gsChorusProcessor.preLowpass = data;
                                SpessaLog.gsInfo("Chorus Pre-LPF", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "preLowpass",
                                    value: data
                                });
                                break;
                            }
                            case 0x3a: {
                                // Chorus level
                                this.gsChorusProcessor.level = data;
                                SpessaLog.gsInfo("Chorus Level", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "level",
                                    value: data
                                });
                                break;
                            }
                            case 0x3b: {
                                // Chorus feedback
                                this.gsChorusProcessor.feedback = data;
                                SpessaLog.gsInfo("Chorus Feedback", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "feedback",
                                    value: data
                                });
                                break;
                            }
                            case 0x3c: {
                                // Chorus delay
                                this.gsChorusProcessor.delay = data;
                                SpessaLog.gsInfo("Chorus Delay", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "delay",
                                    value: data
                                });
                                break;
                            }
                            case 0x3d: {
                                // Chorus rate
                                this.gsChorusProcessor.rate = data;
                                SpessaLog.gsInfo("Chorus Rate", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "rate",
                                    value: data
                                });
                                break;
                            }
                            case 0x3e: {
                                // Chorus depth
                                this.gsChorusProcessor.depth = data;
                                SpessaLog.gsInfo("Chorus Depth", data);
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "depth",
                                    value: data
                                });
                                break;
                            }
                            case 0x3f: {
                                // Chorus send level to reverb
                                this.gsChorusProcessor.sendLevelToReverb = data;
                                SpessaLog.gsInfo(
                                    "Chorus Send Level To Reverb",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "sendLevelToReverb",
                                    value: data
                                });
                                break;
                            }
                            case 0x40: {
                                // Chorus send level to delay
                                this.gsChorusProcessor.sendLevelToDelay = data;
                                this.updateActiveGSEffects();
                                SpessaLog.gsInfo(
                                    "Chorus Send Level To Delay",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsChorus",
                                    parameter: "sendLevelToDelay",
                                    value: data
                                });
                                break;
                            }

                            // Delay
                            case 0x50: {
                                // Delay macro
                                this.setDelayMacro(data);
                                SpessaLog.gsInfo("Delay Macro", data);
                                // Event called in setMacro
                                break;
                            }
                            case 0x51: {
                                // Delay pre-PLF
                                this.gsDelayProcessor.preLowpass = data;
                                SpessaLog.gsInfo("Delay Pre-LPF", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "preLowpass",
                                    value: data
                                });
                                break;
                            }
                            case 0x52: {
                                // Delay time center
                                this.gsDelayProcessor.timeCenter = data;
                                SpessaLog.gsInfo("Delay Time Center", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "timeCenter",
                                    value: data
                                });
                                break;
                            }
                            case 0x53: {
                                // Delay time ratio left
                                this.gsDelayProcessor.timeRatioLeft = data;
                                SpessaLog.gsInfo("Delay Time Ratio Left", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "timeRatioLeft",
                                    value: data
                                });
                                break;
                            }
                            case 0x54: {
                                // Delay time ratio right
                                this.gsDelayProcessor.timeRatioRight = data;
                                SpessaLog.gsInfo(
                                    "Delay Time Ratio Right",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "timeRatioRight",
                                    value: data
                                });
                                break;
                            }
                            case 0x55: {
                                // Delay level center
                                this.gsDelayProcessor.levelCenter = data;
                                SpessaLog.gsInfo("Delay Level Center", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "levelCenter",
                                    value: data
                                });
                                break;
                            }
                            case 0x56: {
                                // Delay level left
                                this.gsDelayProcessor.levelLeft = data;
                                SpessaLog.gsInfo("Delay Level Left", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "levelLeft",
                                    value: data
                                });
                                break;
                            }
                            case 0x57: {
                                // Delay level right
                                this.gsDelayProcessor.levelRight = data;
                                SpessaLog.gsInfo("Delay Level Right", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "levelRight",
                                    value: data
                                });
                                break;
                            }
                            case 0x58: {
                                // Delay level
                                this.gsDelayProcessor.level = data;
                                SpessaLog.gsInfo("Delay Level", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "level",
                                    value: data
                                });
                                break;
                            }
                            case 0x59: {
                                // Delay feedback
                                this.gsDelayProcessor.feedback = data;
                                SpessaLog.gsInfo("Delay Feedback", data);
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "feedback",
                                    value: data
                                });
                                break;
                            }
                            case 0x5a: {
                                // Delay send level to reverb
                                this.gsDelayProcessor.sendLevelToReverb = data;
                                SpessaLog.gsInfo(
                                    "Delay Send Level To Reverb",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsDelay",
                                    parameter: "sendLevelToReverb",
                                    value: data
                                });
                                break;
                            }
                        }
                        break;
                    }

                    // Equalizer
                    if (a2 === 0x02) {
                        if (this.systemParameters.gsEqualizerLock) return;
                        const parameter = (
                            [
                                "lowFrequency",
                                "lowGain",
                                "highFrequency",
                                "highGain"
                            ] as const
                        )[a3];
                        if (parameter === undefined) {
                            SpessaLog.gsFail("Equalizer", [a3]);
                            return;
                        }
                        this.gsEqualizerProcessor[parameter] = data;
                        SpessaLog.gsInfo(`EQ ${parameter}`, data);
                        this.callEvent("effectChange", {
                            effect: "gsEqualizer",
                            parameter,
                            value: data
                        });
                        return;
                    }

                    // EFX Parameter
                    if (a2 === 0x03) {
                        if (this.systemParameters.gsInsertionLock) return;
                        const insertion = this.gsInsertionBlock;

                        if (a3 >= 0x03 && a3 <= 0x16) {
                            insertion.setParameter(a3 - 0x03, data);
                            SpessaLog.gsInfo(`EFX Parameter ${a3 - 2}`, data);
                            this.callEvent("effectChange", {
                                effect: "gsInsertion",
                                parameter: a3 - 0x03,
                                value: data
                            });
                            return;
                        }
                        switch (a3) {
                            default: {
                                SpessaLog.gsFail("Insertion Effect", [a3]);
                                return;
                            }

                            case 0x00: {
                                // EFX Type
                                if (!hasDataBytes(syx, 7, 2, true)) {
                                    SpessaLog.gsFail(
                                        "EFX Type",
                                        syx,
                                        "Cut off."
                                    );
                                    return;
                                }
                                const type = (data << 8) | syx[8];
                                SpessaLog.gsInfo("EFX Type", type.toString(16));
                                insertion.setType(type);
                                // The type change resets the send to delay
                                this.updateActiveGSEffects();
                                // Special case: 16-bit value
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter: "type",
                                    value: type
                                });
                                return;
                            }

                            case 0x17: {
                                // To reverb
                                insertion.sendLevelToReverb = data;
                                SpessaLog.gsInfo(
                                    "EFX Send Level to Reverb",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter: "sendLevelToReverb",
                                    value: data
                                });
                                return;
                            }

                            case 0x18: {
                                // To chorus
                                insertion.sendLevelToChorus = data;
                                SpessaLog.gsInfo(
                                    "EFX Send Level to Chorus",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter: "sendLevelToChorus",
                                    value: data
                                });
                                return;
                            }

                            case 0x19: {
                                // To delay
                                insertion.sendLevelToDelay = data;
                                this.updateActiveGSEffects();
                                SpessaLog.gsInfo(
                                    "EFX Send Level to Delay",
                                    data
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter: "sendLevelToDelay",
                                    value: data
                                });
                                return;
                            }

                            case 0x1b:
                            case 0x1c:
                            case 0x1d:
                            case 0x1e: {
                                // EFX control source and depth 1, 2
                                const parameter = (
                                    [
                                        "controlSource1",
                                        "controlDepth1",
                                        "controlSource2",
                                        "controlDepth2"
                                    ] as const
                                )[a3 - 0x1b];
                                insertion[parameter] = data;
                                SpessaLog.gsInfo(`EFX ${parameter}`, data);
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter,
                                    value: data
                                });
                                return;
                            }

                            case 0x1f: {
                                // Send EQ switch, 0 is off and anything else is on
                                const on = data !== 0;
                                insertion.sendEQSwitch = on;
                                SpessaLog.gsInfo(
                                    "EFX Send EQ Switch",
                                    on ? "ON" : "OFF"
                                );
                                this.callEvent("effectChange", {
                                    effect: "gsInsertion",
                                    parameter: "sendEQSwitch",
                                    value: on
                                });
                                return;
                            }
                        }
                    }

                    // Patch Parameters
                    if (a2 >> 4 === 1) {
                        // This is an individual part (channel) parameter
                        // Determine the channel
                        // Note that: 0 means channel 9 (drums), and only then 1 means channel 0, 2 channel 1, etc.
                        // SC-8850 manual, page 237
                        const channel = MIDIUtils.gsPartAddress(
                            a1,
                            a2 & 0x0f,
                            port
                        );
                        // For example, 0x1A means A = 10, which corresponds to channel 11 (counting from 1)
                        const ch = this.midiChannels[channel];
                        if (!ch) {
                            // Testcase: Sarah Geronimo - Maybe This Time
                            SpessaLog.gsFail(
                                `Patch Parameter for ${channel}`,
                                syx,
                                "Invalid part number."
                            );
                            return;
                        }
                        switch (a3) {
                            default: {
                                // This is some other GS sysex...
                                // Rx. Program Change (05), Rx. NRPN (0A), Rx. Bank Select (23)
                                // And Rx. Bank Select LSB (24) land here too.
                                // The synth always receives program changes, and bank selects and NRPN everywhere
                                // But GM, so a file that turns them off for a part plays its later messages anyway.
                                // Hardware would ignore them, but these switches are rare and spessasynth is the target.
                                SpessaLog.gsFail(
                                    `Patch Part Parameter for ${channel}`,
                                    [a3]
                                );
                                return;
                            }

                            case 0x00: {
                                // Tone number (program change).
                                // The bank is a direct parameter write that GM receives too (verified on hardware)
                                ch.controllerChange(
                                    MIDIControllers.bankSelect,
                                    data,
                                    true,
                                    true
                                );
                                // With a single data byte, syx[8] is the checksum and only the bank is set
                                if (hasDataBytes(syx, 7, 2, true))
                                    ch.programChange(syx[8]);
                                break;
                            }

                            case 0x02: {
                                // Rx. channel, on the port the part listens to.
                                // 0x10 is OFF, and so is anything above it (verified on hardware)
                                const rxChannel = MIDIUtils.gsRxAddress(
                                    data,
                                    ch.rxPort
                                );
                                ch.setMIDIParameter("rxChannel", rxChannel);
                                SpessaLog.gsInfo(
                                    `Rx. Channel on ${channel}`,
                                    rxChannel
                                );
                                break;
                            }

                            case 0x13: {
                                // Mono/poly
                                ch.setMIDIParameter("polyMode", data === 1);
                                SpessaLog.gsInfo(
                                    `Mono/poly on ${channel}`,
                                    ch.midiParameters.polyMode ? "POLY" : "MONO"
                                );
                                break;
                            }

                            case 0x14: {
                                ch.setMIDIParameter("assignMode", data);
                                SpessaLog.gsInfo(
                                    `Assign mode on ${channel}`,
                                    data
                                );
                                break;
                            }

                            case 0x15: {
                                // This is the Use for Rhythm Part sysex (multiple drums)
                                ch.setPartMode(data);
                                SpessaLog.gsInfo(
                                    `Drums on ${channel}`,
                                    (data > MELODIC_MAP).toString()
                                );
                                return;
                            }

                            case 0x16: {
                                // This is the pitch key shift sysex
                                const keyShift = data - 64;
                                ch.setMIDIParameter("keyShift", keyShift);
                                SpessaLog.gsInfo(
                                    `Key Shift for ${channel}`,
                                    keyShift
                                );
                                return;
                            }

                            // Pitch offset fine in Hz is not supported so far

                            case 0x19: {
                                // Part level (cc#7)
                                ch.controllerChange(
                                    MIDIControllers.mainVolume,
                                    data
                                );
                                return;
                            }

                            case 0x1a: {
                                // Velocity Sense Depth
                                ch.setMIDIParameter("velocitySenseDepth", data);
                                SpessaLog.gsInfo(
                                    `Velocity Sense Depth for ${channel}`,
                                    data
                                );
                                return;
                            }

                            case 0x1b: {
                                // Velocity Sense Offset
                                ch.setMIDIParameter(
                                    "velocitySenseOffset",
                                    data
                                );
                                SpessaLog.gsInfo(
                                    `Velocity Sense Offset for ${channel}`,
                                    data
                                );
                                return;
                            }

                            // Pan position
                            case 0x1c: {
                                // 0 is random
                                const panPosition = data;
                                const randomPan = panPosition === 0;
                                ch.setMIDIParameter("randomPan", randomPan);
                                if (randomPan)
                                    SpessaLog.gsInfo(
                                        `Random pan on ${channel}`,
                                        "ON"
                                    );
                                else
                                    ch.controllerChange(
                                        MIDIControllers.pan,
                                        panPosition
                                    );

                                break;
                            }

                            case 0x1f: {
                                // CC1 controller number
                                ch.setMIDIParameter(
                                    "cc1",
                                    data as MIDIController
                                );
                                SpessaLog.gsInfo(
                                    `CC1 Controller Number for ${channel}`,
                                    data
                                );
                                break;
                            }

                            case 0x20: {
                                // CC2 controller number
                                ch.setMIDIParameter(
                                    "cc2",
                                    data as MIDIController
                                );
                                SpessaLog.gsInfo(
                                    `CC2 Controller Number for ${channel}`,
                                    data
                                );
                                break;
                            }

                            // Chorus send
                            case 0x21: {
                                ch.controllerChange(
                                    MIDIControllers.chorusDepth,
                                    data
                                );
                                break;
                            }

                            // Reverb send
                            case 0x22: {
                                ch.controllerChange(
                                    MIDIControllers.reverbDepth,
                                    data
                                );
                                break;
                            }

                            case 0x2a: {
                                // Fine tune
                                // 0-16384
                                if (!hasDataBytes(syx, 7, 2, true)) {
                                    SpessaLog.gsFail(
                                        `Fine tuning for ${channel}`,
                                        syx,
                                        "Cut off."
                                    );
                                    return;
                                }
                                const tune = (data << 7) | syx[8];
                                const cents = (tune - 8192) / 81.92;
                                ch.setMIDIParameter("fineTune", cents);
                                SpessaLog.gsInfo(
                                    `Fine tuning for ${channel}`,
                                    Math.round(cents),
                                    "cents"
                                );
                                break;
                            }

                            // Delay send
                            case 0x2c: {
                                ch.controllerChange(
                                    MIDIControllers.variationDepth,
                                    data
                                );
                                break;
                            }

                            case 0x30: {
                                // Vibrato rate
                                ch.controllerChange(
                                    MIDIControllers.vibratoRate,
                                    data
                                );
                                break;
                            }

                            case 0x31: {
                                // Vibrato depth
                                ch.controllerChange(
                                    MIDIControllers.vibratoDepth,
                                    data
                                );
                                break;
                            }

                            case 0x32: {
                                // Filter cutoff
                                // It's so out of order, Roland...
                                ch.controllerChange(
                                    MIDIControllers.brightness,
                                    data
                                );
                                break;
                            }

                            case 0x33: {
                                // Filter resonance
                                ch.controllerChange(
                                    MIDIControllers.filterResonance,
                                    data
                                );
                                break;
                            }

                            case 0x34: {
                                // Attack time
                                ch.controllerChange(
                                    MIDIControllers.attackTime,
                                    data
                                );
                                break;
                            }

                            case 0x35: {
                                // Decay time
                                ch.controllerChange(
                                    MIDIControllers.decayTime,
                                    data
                                );
                                break;
                            }

                            case 0x36: {
                                // Release time
                                ch.controllerChange(
                                    MIDIControllers.releaseTime,
                                    data
                                );
                                break;
                            }

                            case 0x37: {
                                // Vibrato delay
                                // It seems that they forgot about it and put it last...
                                ch.controllerChange(
                                    MIDIControllers.vibratoDelay,
                                    data
                                );
                                break;
                            }

                            // Scale tuning C to B, one byte per note (SC-88 manual).
                            // A message with more data bytes sets the next notes too
                            case 0x40:
                            case 0x41:
                            case 0x42:
                            case 0x43:
                            case 0x44:
                            case 0x45:
                            case 0x46:
                            case 0x47:
                            case 0x48:
                            case 0x49:
                            case 0x4a:
                            case 0x4b: {
                                // The data ends before the checksum and F7
                                const count = Math.max(
                                    1,
                                    Math.min(0x4c - a3, syx.length - 9)
                                );
                                const cents = new Array<number>();
                                for (let i = 0; i < count; i++) {
                                    if (syx[7 + i] > 0x7f) {
                                        SpessaLog.gsFail(
                                            `Scale Tuning for ${channel}`,
                                            syx
                                        );
                                        return;
                                    }
                                    cents.push(syx[7 + i] - 64);
                                }
                                for (let i = 0; i < count; i++)
                                    ch.setScaleTuning(a3 - 0x40 + i, cents[i]);
                                SpessaLog.gsInfo(
                                    `Scale Tuning for ${channel} from note ${a3 - 0x40}`,
                                    cents.join(", ")
                                );
                                break;
                            }
                        }
                        return;
                    }

                    // Patch Parameter controllers
                    if (a2 >> 4 === 2) {
                        // This is an individual part (channel) parameter
                        // Determine the channel
                        // Note that: 0 means channel 9 (drums), and only then 1 means channel 0, 2 channel 1, etc.
                        // SC-8850 manual, page 237
                        const channel = MIDIUtils.gsPartAddress(
                            a1,
                            a2 & 0x0f,
                            port
                        );
                        // For example, 0x1A means A = 10, which corresponds to channel 11 (counting from 1)
                        const ch = this.midiChannels[channel];
                        if (!ch) {
                            SpessaLog.gsFail(
                                `Patch Parameter Controller for ${channel}`,
                                syx,
                                "Invalid part number."
                            );
                            return;
                        }
                        const source = a3 >> 4;
                        const destination = a3 & 0x0f;
                        if (source > 5 || destination > 0x0a) {
                            // This is some other GS sysex...
                            SpessaLog.gsFail(
                                `Patch Parameter Controller for ${channel}`,
                                [a3]
                            );
                            return;
                        }
                        if (source === 0 && destination === 0x04) {
                            // LFO1 Pitch depth
                            // Special case:
                            // If the source is a mod wheel, it's a strange way of setting the modulation depth (RPN 5)
                            // Testcase: J-Cycle.mid (it affects gm.dls which uses LFO1 for modulation)
                            // The data is in 5 cent steps, 6.4 is 128 / 20
                            const cents = ch.setModulationDepthRange(
                                Math.round(6.4 * data)
                            );
                            SpessaLog.gsInfo(
                                `Modulation wheel depth for ${channel}`,
                                cents,
                                "cents"
                            );
                            return;
                        }
                        if (source === 1 && destination === 0x00) {
                            // See https://github.com/spessasus/SpessaSynth/issues/154
                            // BEND Pitch control
                            // Special case:
                            // If the source is a pitch wheel, it's a strange way of setting the pitch wheel range
                            // Testcase: th07_03.mid
                            // A control below the center gives no bend at all
                            // SC-55 does it but SC-88Pro doesn't
                            // And let's be real: Why would one want reverse pitch bend?
                            const range = Math.max(0, Math.min(24, data - 64));
                            ch.setMIDIParameter("pitchWheelRange", range);
                            SpessaLog.gsInfo(
                                `Pitch Wheel Range for ${channel}`,
                                range,
                                "semitones"
                            );
                            return;
                        }
                        ch.setMatrixCell(
                            "gs",
                            source as MatrixSource,
                            destination as MatrixDestination,
                            data
                        );
                        SpessaLog.gsInfo(
                            `Controller matrix for ${channel}, source ${source} destination ${destination}`,
                            data
                        );
                        return;
                    }

                    // Patch Parameter Tone Map
                    if (a2 >> 4 === 4) {
                        // This is an individual part (channel) parameter
                        // Determine the channel
                        // Note that: 0 means channel 9 (drums), and only then 1 means channel 0, 2 channel 1, etc.
                        // SC-8850 manual, page 237
                        const channel = MIDIUtils.gsPartAddress(
                            a1,
                            a2 & 0x0f,
                            port
                        );
                        // For example, 0x1A means A = 10, which corresponds to channel 11 (counting from 1)
                        const ch = this.midiChannels[channel];
                        if (!ch) {
                            SpessaLog.gsFail(
                                `Patch Parameter Tone Map for ${channel}`,
                                syx,
                                "Invalid part number."
                            );
                            return;
                        }

                        switch (a3) {
                            default: {
                                // This is some other GS sysex...
                                SpessaLog.gsFail("Patch Part Parameter", [a3]);
                                break;
                            }

                            case 0x01: {
                                // TONE MAP-0 NUMBER is not handled
                                // But known
                                break;
                            }

                            case 0x00: {
                                // Tone map number (cc#32), a direct write like the tone number's bank
                                ch.controllerChange(
                                    MIDIControllers.bankSelectLSB,
                                    data,
                                    true,
                                    true
                                );
                                break;
                            }

                            case 0x20: {
                                // EQ on/off
                                const eq = data === 1;
                                ch.setMIDIParameter("eqEnabled", eq);
                                SpessaLog.gsInfo(
                                    `EQ for ${channel}`,
                                    eq ? "ON" : "OFF"
                                );
                                break;
                            }

                            case 0x22: {
                                // EFX assign
                                const efx = data === 1;
                                ch.setMIDIParameter("efxAssign", efx);
                                SpessaLog.gsInfo(
                                    `EFX assign for ${channel}`,
                                    efx ? "EFX" : "BYPASS"
                                );
                                this.updateActiveGSEffects();
                            }
                        }
                        return;
                    }
                    SpessaLog.gsFail("Patch Parameter", syx);
                    return;
                }
                // Drum Setup
                if (a1 === 0x41 || a1 === 0x51) {
                    // 51 means BLOCK B (+16 channels)
                    // Testcase: 95043-2.KYC.mid
                    // In gs, the map is offset by the default (e.g. 1)
                    // So 0 means drum map 1, 1 means drum map 2, etc.
                    const map = (a2 >> 4) + DEFAULT_GS_DRUM_MAP;
                    const drumKey = a3;
                    const param = a2 & 0xf;
                    // The name is only shown on the display, which the lock doesn't cover
                    if (this.systemParameters.drumLock && param !== 0) return;
                    switch (param) {
                        default: {
                            SpessaLog.gsFail("Drum Setup", [param]);
                            return;
                        }

                        case 0x0: {
                            // Drum map name
                            const patchName = readBinaryString(syx, 12, 7);
                            SpessaLog.gsInfo(
                                `Drum Map Name for MAP${map}`,
                                patchName
                            );
                            this.callEvent("displayMessage", [...syx]);
                            break;
                        }

                        case 0x1: {
                            // Here it's relative to 60, not 64 like NRPN. For some reason...

                            const pitch = data - 60;
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                // Apply same thing: SC-55 uses 100 cents, SC-88 and above is 50
                                ch.drumParams[drumKey].pitchCoarse =
                                    pitch * (ch.patch.bankLSB === 1 ? 1 : 0.5);
                            }
                            SpessaLog.gsInfo(
                                `Drum Pitch for MAP${map}, key ${drumKey}`,
                                pitch
                            );
                            break;
                        }

                        case 0x2: {
                            // Drum Level
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].level = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Level for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }

                        case 0x3: {
                            // Drum Assign Group (exclusive class)
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].assignGroup = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Assign Group for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }

                        case 0x4: {
                            // Pan
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].pan = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Pan for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }

                        case 0x5: {
                            // Reverb
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].reverbSend = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Reverb for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }

                        case 0x6: {
                            // Chorus
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].chorusSend = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Chorus for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }

                        case 0x7: {
                            // Receive Note Off
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].rxNoteOff = data === 1;
                            }
                            SpessaLog.gsInfo(
                                `Drum Note Off for MAP${map}, key ${drumKey}`,
                                data === 1 ? "ON" : "OFF"
                            );
                            break;
                        }

                        case 0x8: {
                            // Receive Note On
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].rxNoteOn = data === 1;
                            }
                            SpessaLog.gsInfo(
                                `Drum Note On for MAP${map}, key ${drumKey}`,
                                data === 1 ? "ON" : "OFF"
                            );
                            break;
                        }

                        case 0x9: {
                            // Delay
                            for (const ch of this.midiChannels) {
                                if (
                                    !drumSetupReaches(
                                        ch.midiParameters.drumMap,
                                        map
                                    )
                                )
                                    continue;
                                ch.drumParams[drumKey].variationSend = data;
                            }
                            SpessaLog.gsInfo(
                                `Drum Delay for MAP${map}, key ${drumKey}`,
                                data
                            );
                            break;
                        }
                    }
                    return;
                }

                // User Drum Set
                if (a1 === 0x21) {
                    handleUserDrum.call(this, a2, a3, data, syx);
                    return;
                }

                // User Drum Set Bulk Dump (SC-88 and up)
                // Each packet carries one raw byte per key, starting at key a3 (real units always send 0).
                // Guessed by analyzing 95043-2.KYC.mid
                // Verified on hardware
                if (a1 === 0x29) {
                    // One byte for each key
                    const dataLength = Math.min(128, syx.length - 9);
                    SpessaLog.info(
                        `%cUser Drum Set Bulk Dump detected! Keys: %c${dataLength}`,
                        ConsoleColors.recognized,
                        ConsoleColors.value
                    );
                    // Checked once here, the loop below would warn for every key
                    if (a2 >> 4 >= this.soundBankManager.userDrumSets.length) {
                        SpessaLog.gsFail(
                            "User Drum Bulk Dump",
                            syx,
                            `Invalid set ${a2 >> 4}`
                        );
                        return;
                    }
                    const packet = a2 & 0x0f;
                    // Packet B is the 12 character name (plus 4 zero bytes), handled once
                    if (packet === 0xb) {
                        handleUserDrum.call(this, a2 & 0xf0, 0, 0, syx);
                        return;
                    }
                    // Packets 0 to A match the real time parameters, packet 6 holds both Rx flags
                    const actualDrumParam = [
                        1, 2, 3, 4, 5, 6, -1, 9, 0xa, 0xb, 0xc
                    ][packet];
                    if (actualDrumParam === undefined) {
                        SpessaLog.gsFail(
                            "User Drum Bulk Dump System Exclusive",
                            syx
                        );
                        return;
                    }
                    for (let i = 0; i < dataLength && a3 + i < 128; i++) {
                        const value = syx[i + 7];
                        const midiNote = a3 + i;
                        if (actualDrumParam === -1) {
                            // Bit 0 is Rx NOTE OFF and bit 4 Rx NOTE ON, bit 3 is internal
                            handleUserDrum.call(
                                this,
                                (a2 & 0xf0) | 7,
                                midiNote,
                                value & 1,
                                syx
                            );
                            handleUserDrum.call(
                                this,
                                (a2 & 0xf0) | 8,
                                midiNote,
                                (value >> 4) & 1,
                                syx
                            );
                            continue;
                        }
                        handleUserDrum.call(
                            this,
                            (a2 & 0xf0) | actualDrumParam,
                            midiNote,
                            value,
                            syx
                        );
                    }
                    return;
                }

                // This is some other GS sysex...
                SpessaLog.gsFail("System Exclusive", syx);
                return;
            }

            // GS Display
            case 0x45: {
                // 0x45: GS Display Data
                // Check for embedded copyright
                // (Roland SC display sysex) https://www.bandtrax.com.au/sysex.htm
                // 0x10: Sound Canvas Display
                // 0x20: SC-8850 160x64 display
                // Thanks to midi-movie-player for details on this message
                // Every display message is passed on, the app decides which it shows
                this.callEvent("displayMessage", [...syx]);
                return;
            }

            // Some Roland
            // This sysEx gets emitted by Falcosoft MIDI Player
            case 0x16: {
                // MT-32 master volume (10 00 16, 0-100)
                if (syx[4] === 0x10 && syx[5] === 0x00 && syx[6] === 0x16) {
                    // This is a roland master volume message
                    this.setMIDIParameter("volume", syx[7] / 100);
                    SpessaLog.coolInfo("Roland Master Volume Control", syx[7]);
                    return;
                }
                SpessaLog.unsupported("Roland", syx);
            }
        }
    } else {
        // This is something else...
        SpessaLog.unsupported("Roland", syx);
        return;
    }
}
