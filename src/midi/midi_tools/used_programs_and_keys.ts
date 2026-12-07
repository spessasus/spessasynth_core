import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";
import {
    GS_USER_DRUM_1,
    GS_USER_DRUM_2,
    MIDI_DRUM_CHANNEL
} from "../../synthesizer/audio_engine/synth_constants";
import { MIDIUtils } from "./midi_utils";
import type { BasicMIDI } from "../basic_midi";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../enums";
import { BankSelectHacks } from "../../utils/midi_hacks";
import type { MIDISystem } from "../../soundbank/types";
import { ParameterTracker } from "./parameter_tracker";
import type { MIDIPatchFull } from "../../soundbank/basic_soundbank/midi_patch";
import type { CallableSoundBank, UserDrumSetParameter } from "../types";
import { DrumParameterUtils } from "../drum_parameters";

interface InternalChannelType<T extends MIDIPatchFull> {
    preset?: T;
    bankMSB: number;
    bankLSB: number;
    param: ParameterTracker;
    isDrum: boolean;
    keyShift: number;
    // -1 = none, 0 - set 1, 1 - set 2
    userDrumSetActive: number;
}

interface UserDrumSetState {
    // Currently active params
    activeParams: Map<number, UserDrumSetParameter>;
    // In memory, will be active on program change
    memoryParams: Map<number, UserDrumSetParameter>;
}

/**
 * Gets the used programs and keys for this MIDI file with a given sound bank.
 * The search runs in a log group, which closes even if the search fails.
 * @param mid The MIDI file to analyze.
 * @param soundBank the sound bank/sound bank manager. Anything that implements the `getPreset` method of `BasicSoundBank`.
 * @returns  Map<patch, Map<midiNote, Set<velocity>>>
 */
export function getUsedProgramsAndKeys<T extends MIDIPatchFull>(
    mid: BasicMIDI,
    soundBank: CallableSoundBank<T>
) {
    SpessaLog.groupCollapsed(
        "%cSearching for all used programs and keys...",
        ConsoleColors.info
    );
    try {
        return findUsedProgramsAndKeys(mid, soundBank);
    } finally {
        SpessaLog.groupEnd();
    }
}

function findUsedProgramsAndKeys<T extends MIDIPatchFull>(
    mid: BasicMIDI,
    soundBank: CallableSoundBank<T>
) {
    // Find every used preset and every key:velocity for each.
    // Make sure to care about ports and drums.
    const channelsAmount = 16 + Math.max(...mid.portChannelOffsetMap);

    const userDrumSets: UserDrumSetState[] = [
        {
            memoryParams: new Map(),
            activeParams: new Map()
        },
        {
            memoryParams: new Map(),
            activeParams: new Map()
        }
    ];

    // Track channels and systems
    const channels: InternalChannelType<T>[] = [];
    let system: MIDISystem = "gs";
    let masterKeyShift = 0;
    const reset = (sys: MIDISystem) => {
        system = sys;
        masterKeyShift = 0;
        for (let i = 0; i < channelsAmount; i++) {
            const ch = channels[i];
            ch.isDrum = i % 16 === MIDI_DRUM_CHANNEL;
            ch.bankMSB = BankSelectHacks.getDefaultBank(sys);
            ch.bankLSB = 0;
            ch.keyShift = 0;
            ch.param.reset();
            ch.userDrumSetActive = -1;
        }
        for (const set of userDrumSets) {
            set.memoryParams.clear();
            set.activeParams.clear();
        }
    };

    for (let i = 0; i < channelsAmount; i++) {
        const isDrum = i % 16 === MIDI_DRUM_CHANNEL;
        channels.push({
            preset: soundBank.getPreset(
                {
                    bankLSB: 0,
                    bankMSB: 0,
                    isGMGSDrum: isDrum,
                    program: 0
                },
                system
            ),
            bankMSB: 0,
            bankLSB: 0,
            param: new ParameterTracker(i),
            isDrum,
            keyShift: 0,
            userDrumSetActive: -1
        });
    }

    /**
     * Find all programs used and key-velocity combos in them
     * bank:program each has a map of midiNote -> set of velocities.
     */
    const usedProgramsAndKeys = new Map<T, Map<number, Set<number>>>();

    const ports = mid.tracks.map((t) => t.port);

    const offsetMap = mid.portChannelOffsetMap;
    const { timeline, tracks } = mid;
    for (const t of timeline) {
        const trackNum = t.tr;
        const event = t.ev;
        const e = tracks[trackNum].events[event];

        // Do not assign ports to empty tracks
        // Testcase Cueshe - Bakit 1.mid
        if (
            e.statusByte === MIDIMessageTypes.midiPort &&
            mid.tracks[trackNum].channels.size > 0
        ) {
            let port = e.data[0];
            if (offsetMap[port] === undefined) {
                SpessaLog.warn(
                    `Invalid port ${port} on track ${trackNum}. (No offset found in the MIDI map.`
                );
                port = 0;
            }
            ports[trackNum] = port;
            continue;
        }
        const status = e.statusByte < 0xf0 ? e.statusByte & 0xf0 : e.statusByte;
        if (
            status !== MIDIMessageTypes.noteOn &&
            status !== MIDIMessageTypes.controllerChange &&
            status !== MIDIMessageTypes.programChange &&
            status !== MIDIMessageTypes.systemExclusive
        ) {
            continue;
        }

        const channelOffset = offsetMap[ports[trackNum]] ?? 0;
        switch (status) {
            case MIDIMessageTypes.programChange: {
                const channel = (e.statusByte & 0xf) + channelOffset;
                const ch = channels[channel];
                const target = {
                    bankMSB: ch.bankMSB,
                    bankLSB: ch.bankLSB,
                    program: e.data[0],
                    isGMGSDrum: ch.isDrum
                };
                if (
                    target.isGMGSDrum &&
                    (target.program === GS_USER_DRUM_1 ||
                        target.program === GS_USER_DRUM_2)
                ) {
                    // Commit changes made to user drums
                    SpessaLog.info(
                        `%cGS User Drum Set detected on ${channel}!`,
                        ConsoleColors.recognized
                    );
                    ch.userDrumSetActive = target.program - GS_USER_DRUM_1;
                    const set = userDrumSets[ch.userDrumSetActive];
                    // A copy, since a later change is heard only from the next program change, like in the synth
                    for (const [key, value] of set.memoryParams) {
                        set.activeParams.set(key, { ...value });
                    }
                } else {
                    ch.userDrumSetActive = -1;
                    ch.preset = soundBank.getPreset(target, system);
                }
                break;
            }

            case MIDIMessageTypes.controllerChange: {
                const channel = (e.statusByte & 0xf) + channelOffset;
                const ch = channels[channel];

                const cc = e.data[0] as MIDIController;
                const value = e.data[1];
                switch (cc) {
                    // Registered param tracking
                    case MIDIControllers.registeredParameterMSB:
                    case MIDIControllers.registeredParameterLSB:
                    case MIDIControllers.nonRegisteredParameterLSB:
                    case MIDIControllers.nonRegisteredParameterMSB: {
                        ch.param.controllerChange(cc, value, trackNum, event);
                        break;
                    }

                    case MIDIControllers.dataEntryMSB:
                    case MIDIControllers.dataEntryLSB: {
                        const analyzed = ch.param.controllerChange(
                            cc,
                            value,
                            trackNum,
                            event
                        );
                        // RPN#02 Coarse Tune is key-shift according to GM2 section 3.4.3
                        // GM ignores NRPN
                        if (
                            ((system as MIDISystem) !== "gm" ||
                                ch.param.isRegistered) &&
                            analyzed?.type === "Channel MIDI Param" &&
                            analyzed.parameter === "keyShift"
                        )
                            // Drum channels ignore key shift
                            // Testcase: th07_19_user_gm.mid
                            ch.keyShift = ch.isDrum ? 0 : analyzed.value;
                        break;
                    }

                    case MIDIControllers.resetAllControllers: {
                        ch.param.reset();
                        break;
                    }

                    case MIDIControllers.bankSelect: {
                        // GM ignores bank selects
                        if ((system as MIDISystem) !== "gm") ch.bankMSB = value;
                        break;
                    }

                    case MIDIControllers.bankSelectLSB: {
                        if ((system as MIDISystem) !== "gm") ch.bankLSB = value;
                        break;
                    }
                }
                break;
            }

            case MIDIMessageTypes.noteOn: {
                const channel = (e.statusByte & 0xf) + channelOffset;
                const ch = channels[channel];
                // That's a note off
                if (e.data[1] === 0) continue;

                let midiNote =
                    e.data[0] + (ch.isDrum ? 0 : masterKeyShift) + ch.keyShift;
                let preset = ch.preset;

                // User drum set
                if (ch.userDrumSetActive !== -1) {
                    const set = userDrumSets[ch.userDrumSetActive];
                    const key = set.activeParams.get(midiNote);
                    if (key) {
                        preset = soundBank.getPreset(
                            {
                                program: key.program,
                                bankLSB: key.sourceDrumSet,
                                bankMSB: 0,
                                isGMGSDrum: true
                            },
                            system
                        );
                        midiNote = key.sourceNoteNumber;
                    } else {
                        // No binding, default to any gs drum
                        preset = soundBank.getPreset(
                            {
                                program: 0,
                                bankLSB: 0,
                                bankMSB: 0,
                                isGMGSDrum: true
                            },
                            system
                        );
                    }
                }

                // If there's no preset, ignore
                if (!preset) continue;

                // Add the preset to the used list if it does not exist
                let keysForPreset = usedProgramsAndKeys.get(preset);
                if (!keysForPreset) {
                    keysForPreset = new Map<number, Set<number>>();
                    usedProgramsAndKeys.set(preset, keysForPreset);
                }

                let velocities = keysForPreset.get(midiNote);
                // Add the key with an empty list of velocities to the preset
                if (!velocities) {
                    velocities = new Set<number>();
                    keysForPreset.set(midiNote, velocities);
                }
                velocities.add(e.data[1]);
                break;
            }

            case MIDIMessageTypes.systemExclusive: {
                // Check for drum sysex

                const syxs = MIDIUtils.analyzeSysEx(e.data);
                // GM only receives the mode messages of GS and XG (0x41 and 0x43), as the synthesizer does
                const isGMIgnored =
                    (system as MIDISystem) === "gm" &&
                    (e.data[0] === 0x41 || e.data[0] === 0x43);
                for (const syx of syxs) {
                    if (
                        isGMIgnored &&
                        !(
                            syx.type === "Global MIDI Param" &&
                            syx.parameter === "system"
                        )
                    )
                        continue;
                    switch (syx.type) {
                        default: {
                            break;
                        }

                        case "Global MIDI Param": {
                            if (syx.parameter === "keyShift") {
                                masterKeyShift = syx.value;
                                SpessaLog.info(
                                    `%cMaster Key-Shift of %c${syx.value}%c on detected!`,
                                    ConsoleColors.recognized,
                                    ConsoleColors.value,
                                    ConsoleColors.recognized
                                );
                            } else if (syx.parameter === "system") {
                                reset(syx.value);
                                SpessaLog.info(
                                    `%c${syx.value.toUpperCase()} on detected!`,
                                    ConsoleColors.recognized
                                );
                            }
                            break;
                        }

                        case "Channel MIDI Param": {
                            if (syx.parameter === "keyShift") {
                                const ch =
                                    channels[syx.channel + channelOffset];
                                // Channel may be above 15
                                if (!ch) break;
                                // Drum channels ignore key shift
                                // Testcase: th07_19_user_gm.mid
                                ch.keyShift = ch.isDrum ? 0 : syx.value;
                            } else if (syx.parameter === "drumMap") {
                                const sysexChannel =
                                    syx.channel + channelOffset;
                                // Channel may be above 15
                                if (!channels[sysexChannel]) break;
                                channels[sysexChannel].isDrum = syx.value > 0;
                            }
                            break;
                        }

                        case "Program Change": {
                            const sysexChannel = syx.channel + channelOffset;
                            const ch = channels[sysexChannel];
                            // Channel may be above 15
                            if (!ch) break;
                            ch.preset = soundBank.getPreset(
                                {
                                    bankMSB: ch.bankMSB,
                                    bankLSB: ch.bankLSB,
                                    program: syx.value,
                                    isGMGSDrum: ch.isDrum
                                },
                                system
                            );
                            break;
                        }

                        case "Controller Change": {
                            const sysexChannel = syx.channel + channelOffset;
                            const ch = channels[sysexChannel];
                            // Channel may be above 15
                            if (!ch) break;
                            if (
                                syx.controller === MIDIControllers.bankSelectLSB
                            )
                                ch.bankLSB = syx.value;
                            else if (
                                syx.controller === MIDIControllers.bankSelect
                            )
                                ch.bankMSB = syx.value;
                            break;
                        }

                        case "User Drum Setup": {
                            const set = userDrumSets[syx.drumSet];
                            let param = set.memoryParams.get(syx.midiNote);
                            if (!param) {
                                param = {
                                    ...DrumParameterUtils.DEFAULT_USER_DATA[
                                        syx.midiNote
                                    ]
                                };
                                set.memoryParams.set(syx.midiNote, param);
                            }
                            param[syx.parameter] = syx.value as never;
                        }
                    }
                }
            }
        }
    }

    for (const [preset, keysForPreset] of usedProgramsAndKeys.entries()) {
        if (keysForPreset.size === 0) {
            SpessaLog.info(
                `%cDetected change but no keys for %c${preset.name}`,
                ConsoleColors.info,
                ConsoleColors.value
            );
            usedProgramsAndKeys.delete(preset);
        }
    }

    return usedProgramsAndKeys;
}
