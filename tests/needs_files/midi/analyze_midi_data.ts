import {
    MIDIControllers,
    MIDIMessageTypes,
    MIDIUtils,
    SongLoader,
    SpessaLog
} from "../../../src";
import fs from "node:fs/promises";
import { MIDIStateTracker } from "../../../src/midi/midi_tools/state_tracker/midi_state_tracker";
import { selectedParameter } from "../../../src/midi/midi_tools/state_tracker/controller_rules";
import { arrayToHexString } from "../../../src/utils/other";

// A test for analyzing MIDI file NRPN and system exclusive data

const args = process.argv.slice(2);
if (args.length !== 1) {
    console.info("Usage: tsx index.ts <midi path>");
    process.exit();
}

const midPath: string = args[0];
SpessaLog.setLogLevel(true, true, true);
console.time("Parsed MIDI file in");
const midFile = await fs.readFile(midPath);
const mid = SongLoader.fromArrayBuffer(midFile.buffer);
console.timeEnd("Parsed MIDI file in");

console.group("\n\n\n--- MIDI File Analysis ---");

// The tracker follows the file like the synthesizer: the ports, Rx CHANNEL and RX PORT and the parameter selections
const tracker = new MIDIStateTracker(mid);
const startedParts = new Set<number>();

let recognized = 0;
let unrecognized = 0;
const { timeline, tracks } = mid;
for (const { tr: trackNum, ev } of timeline) {
    const e = tracks[trackNum].events[ev];
    // Part addresses depend on the port the message is sent on
    const syxs =
        e.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(e.data, tracker.devicePort(trackNum))
            : undefined;
    // A voice message has no receivers when nothing plays it
    const { receivers } = tracker.process(e, trackNum, syxs);
    switch (e.statusByte & 0xf0) {
        case MIDIMessageTypes.noteOn: {
            if (e.data[1] === 0) break;
            for (const part of receivers) {
                if (startedParts.has(part)) continue;
                startedParts.add(part);
                console.info(
                    `[PART ${part.toString().padStart(2, " ")}] First Note On at tick ${e.ticks}. Track ${trackNum}`
                );
            }
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            switch (e.data[0]) {
                case MIDIControllers.dataEntryMSB:
                case MIDIControllers.dataEntryLSB: {
                    // Every part that receives the channel reads its own selection
                    for (const part of receivers) {
                        const { controllers, isRegistered } =
                            tracker.parts[part];
                        const selected = selectedParameter(
                            controllers,
                            isRegistered
                        );
                        const analyzed = (
                            isRegistered
                                ? MIDIUtils.analyzeRPN
                                : MIDIUtils.analyzeNRPN
                        )(
                            part,
                            selected,
                            controllers[MIDIControllers.dataEntryMSB]
                        );
                        recognized++;
                        switch (analyzed.type) {
                            case "Channel Drum Setup": {
                                console.info(
                                    `[PART ${analyzed.channel?.toString()?.padStart(2, " ")}] N/RPN Drum Setup: key ${analyzed.key}, ${
                                        analyzed.parameter
                                    } = ${analyzed.value}`
                                );
                                break;
                            }

                            case "Channel MIDI Param": {
                                console.info(
                                    `[PART ${analyzed.channel.toString().padStart(2, " ")}] N/RPN Param change: ${
                                        analyzed.parameter
                                    } = ${
                                        typeof analyzed.value === "number"
                                            ? Math.round(analyzed.value)
                                            : analyzed.value
                                    }`
                                );
                                break;
                            }

                            case "Other": {
                                recognized--;
                                unrecognized++;
                                console.info(
                                    `[UNREC] ${isRegistered ? "RPN" : "NRPN"}: param ${(selected >> 7).toString(16)} ${(selected & 0x7f).toString(16)}`
                                );
                                break;
                            }

                            case "Controller Change": {
                                console.info(
                                    `[PART ${analyzed.channel.toString().padStart(2, " ")}] N/RPN Controller change: ${Object.keys(
                                        MIDIControllers
                                    ).find(
                                        (k) =>
                                            MIDIControllers[
                                                k as keyof typeof MIDIControllers
                                            ] === analyzed.controller
                                    )} = ${analyzed.value}`
                                );
                                break;
                            }
                        }
                    }
                    break;
                }
            }
            break;
        }

        case MIDIMessageTypes.systemExclusive: {
            // A SysEx escape comes here too, it isn't analyzed
            if (!syxs) break;
            for (const analyzed of syxs) {
                recognized++;
                switch (analyzed.type) {
                    default: {
                        // Log without type
                        const { type, ...values } = analyzed;
                        if (Object.keys(values).length === 0) {
                            console.info(`[OTHER] ${analyzed.type} SysEx.`);
                            break;
                        }
                        console.info(`[OTHER] ${analyzed.type} SysEx:`, values);
                        void type;
                        break;
                    }

                    case "Other With Data": {
                        recognized--;
                        unrecognized++;
                        console.info(
                            "[UNREC] SysEx:",
                            arrayToHexString(analyzed.data)
                        );
                        break;
                    }

                    case "GS Reverb Param":
                    case "GS Chorus Param":
                    case "GS Delay Param":
                    case "GS Insertion Param": {
                        console.info(
                            `[GLOBL] ${analyzed.type} Change SysEx: ${
                                analyzed.parameter
                            } = ${analyzed.value}`
                        );
                        break;
                    }

                    case "Global MIDI Param": {
                        console.info(
                            `[GLOBL] MIDI Param change: ${
                                analyzed.parameter
                            } = ${
                                typeof analyzed.value === "number"
                                    ? Math.round(analyzed.value * 100) / 100
                                    : analyzed.value
                            }`
                        );
                        break;
                    }

                    case "Channel MIDI Param": {
                        console.info(
                            `[PART ${analyzed.part.toString().padStart(2, " ")}] MIDI Param Change SysEx: ${
                                analyzed.parameter
                            } = ${
                                typeof analyzed.value === "number"
                                    ? Math.round(analyzed.value * 100) / 100
                                    : analyzed.value
                            }`
                        );
                        break;
                    }

                    case "Program Change": {
                        console.info(
                            `[PART ${analyzed.part.toString().padStart(2, " ")}] Program Change SysEx: ${analyzed.value}`
                        );
                        break;
                    }

                    case "Controller Change": {
                        console.info(
                            `[PART ${analyzed.part.toString().padStart(2, " ")}] Controller Change SysEx: ${Object.keys(
                                MIDIControllers
                            ).find(
                                (k) =>
                                    MIDIControllers[
                                        k as keyof typeof MIDIControllers
                                    ] === analyzed.controller
                            )} = ${analyzed.value}`
                        );
                        break;
                    }

                    case "Map Drum Setup": {
                        console.info(
                            `[MAP ${analyzed.drumMap}] Drum Setup SysEx: key ${analyzed.key} ${
                                analyzed.parameter
                            } = ${analyzed.value}`
                        );
                        break;
                    }
                }
            }
        }
    }
}

console.groupEnd();
console.info("--- End Of Analysis ---\n");
console.info(
    `Total recognized: ${recognized}, unrecognized: ${unrecognized}.\nRecognized ${Math.round((recognized / (recognized + unrecognized)) * 100)}% of all messages.`
);
