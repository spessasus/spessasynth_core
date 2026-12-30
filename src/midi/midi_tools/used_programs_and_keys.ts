import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";
import * as BankSelectHacks from "../bank_select_hacks";
import { GS_USER_DRUM_SET_PROGRAMS } from "../midi_constants";
import type { BasicMIDI } from "../basic_midi";
import { MIDIMessageTypes } from "../enums";
import { isNoteOn } from "../midi_message";
import type { MIDISystem, PresetsWithKeyCombinations } from "../types";
import type { MIDIPatch, MIDIPatchFull } from "../midi_patch";
import type { CallableSoundBank, UserDrumSetParameter } from "../types";
import * as DrumParameterUtils from "../drum_parameter_utils";
import { MIDIStateTracker } from "./state_tracker/midi_state_tracker";
import {
    partMIDIKeyShift,
    partVelocity,
    selectsUserDrumSet
} from "./state_tracker/part_rules";
import { isSystemReset } from "./state_tracker/system_rules";

interface UserDrumSetState {
    // The bindings the notes play, committed by a program change
    activeParams: Map<number, UserDrumSetParameter>;
    // The bindings the System Exclusives set, active after the next commit
    memoryParams: Map<number, UserDrumSetParameter>;
}

/**
 * Gets the used programs and keys for this MIDI file with a given sound bank.
 * The file is followed like the synthesizer plays it (see {@link MIDIStateTracker}): every note on counts
 * for each part that receives it (Rx and RX PORT included), with the part's preset and key shift.
 * The search runs in a log group, which closes even if the search fails.
 * @param mid The MIDI file to analyze.
 * @param soundBank the sound bank/sound bank manager. Anything that implements the `getPreset` method of `BasicSoundBank`.
 * @param bankOffset the offset that the song adds to the banks of the sound bank.
 * @returns  Map<patch, Map<midiNote, Set<velocity>>>
 */
export function getUsedProgramsAndKeys<T extends MIDIPatchFull>(
    mid: BasicMIDI,
    soundBank: CallableSoundBank<T>,
    bankOffset: number
): PresetsWithKeyCombinations<T> {
    SpessaLog.groupCollapsed(
        "%cSearching for all used programs and keys...",
        ConsoleColors.info
    );
    try {
        return findUsedProgramsAndKeys(mid, soundBank, bankOffset);
    } finally {
        SpessaLog.groupEnd();
    }
}

function findUsedProgramsAndKeys<T extends MIDIPatchFull>(
    mid: BasicMIDI,
    soundBank: CallableSoundBank<T>,
    bankOffset: number
) {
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

    // The synthesizer commits the user drum set memory in the program change that selects a preset
    // On a user drum set program (the user drum set itself, or a kit of the sound banks hiding it).
    // The tracker asks for the preset in every program change, so the commit happens here
    const tracker = new MIDIStateTracker(mid, {
        getPreset: (patch, system, channel10) => {
            const bankMSB = BankSelectHacks.subtractBankOffset(
                patch.bankMSB,
                bankOffset
            );
            const preset = soundBank.getPreset(
                { ...patch, bankMSB },
                system,
                channel10
            );
            if (!preset) return undefined;
            const program =
                GS_USER_DRUM_SET_PROGRAMS.includes(patch.program) &&
                selectsUserDrumSet(patch, system, preset)
                    ? patch.program
                    : preset.isGMGSDrum
                      ? preset.program
                      : -1;
            const index = GS_USER_DRUM_SET_PROGRAMS.indexOf(program);
            if (index !== -1) {
                SpessaLog.info(
                    `%cGS User Drum Set ${index + 1} committed!`,
                    ConsoleColors.recognized
                );
                // Copies, so a later System Exclusive changes only the memory
                const set = userDrumSets[index];
                for (const [key, value] of set.memoryParams)
                    set.activeParams.set(key, { ...value });
            }
            return preset;
        }
    });

    // The preset a user drum set key plays, like UserDrumSet.getVoiceParameters:
    // A binding to a user drum set or to nothing falls back to the standard kit
    const bindingPatch: MIDIPatch = {
        bankMSB: 0,
        bankLSB: 0,
        program: 0,
        isGMGSDrum: true
    };
    const sourcePreset = (system: MIDISystem) => {
        const preset = soundBank.getPreset(bindingPatch, system);
        return preset &&
            !(
                GS_USER_DRUM_SET_PROGRAMS.includes(bindingPatch.program) &&
                selectsUserDrumSet(bindingPatch, system, preset)
            )
            ? preset
            : undefined;
    };

    /**
     * Find all programs used and key-velocity combos in them
     * bank:program each has a map of midiNote -> set of velocities.
     */
    const usedProgramsAndKeys = new Map<T, Map<number, Set<number>>>();
    const addKey = (preset: T, midiNote: number, velocity: number) => {
        let keysForPreset = usedProgramsAndKeys.get(preset);
        if (!keysForPreset) {
            keysForPreset = new Map<number, Set<number>>();
            usedProgramsAndKeys.set(preset, keysForPreset);
        }
        let velocities = keysForPreset.get(midiNote);
        if (!velocities) {
            velocities = new Set<number>();
            keysForPreset.set(midiNote, velocities);
        }
        velocities.add(velocity);
    };

    const { timeline, tracks } = mid;
    for (const { tr, ev } of timeline) {
        const e = tracks[tr].events[ev];
        const result = tracker.process(e, tr);
        // A reset clears the user drum sets (the synthesizer's user drum lock is off by default)
        if (isSystemReset(result.sysExAction)) {
            for (const set of userDrumSets) {
                set.memoryParams.clear();
                set.activeParams.clear();
            }
            continue;
        }

        if (result.kind === "sysex") {
            for (const syx of result.analyzed) {
                if (syx.type !== "User Drum Setup") continue;
                const set = userDrumSets[syx.drumSet];
                let param = set.memoryParams.get(syx.midiNote);
                if (!param) {
                    param = {
                        ...DrumParameterUtils.DEFAULT_USER_DATA[syx.midiNote]
                    };
                    set.memoryParams.set(syx.midiNote, param);
                }
                param[syx.parameter] = syx.value as never;
            }
            continue;
        }

        const status = e.statusByte & 0xf0;
        if (
            status !== MIDIMessageTypes.noteOn &&
            status !== MIDIMessageTypes.noteOff
        )
            continue;
        const noteOn = isNoteOn(e);
        for (const p of result.receivers) {
            const part = tracker.parts[p];
            // A part without a preset plays nothing
            if (!part.preset) continue;
            // A note off in mono mode can bring a held key back, with the velocity of the last note.
            // In poly mode the last mono note is -1
            const midiNote = noteOn ? e.data[0] : part.lastMonoNote;
            if (!part.playingNotes[midiNote]) continue;
            // The key the synthesizer takes from the preset, drum parts ignore the key shift
            const key =
                midiNote +
                Math.trunc(
                    partMIDIKeyShift(
                        part.drumFlag,
                        tracker.masterKeyShift,
                        part.keyShift
                    )
                );
            if (key > 127 || key < 0) continue;
            const velocity = partVelocity(
                noteOn ? e.data[1] : part.lastMonoVelocity,
                part.velocitySenseDepth,
                part.velocitySenseOffset
            );
            if (part.userDrumSet < 0) {
                addKey(part.preset as T, key, velocity);
                continue;
            }

            const binding =
                userDrumSets[part.userDrumSet].activeParams.get(key) ??
                DrumParameterUtils.DEFAULT_USER_DATA[key];
            bindingPatch.bankLSB = binding.sourceDrumSet;
            bindingPatch.program = binding.program;
            let preset = sourcePreset(tracker.system);
            if (!preset) {
                bindingPatch.bankLSB = 0;
                bindingPatch.program = 0;
                preset = sourcePreset(tracker.system);
            }
            if (preset) addKey(preset, binding.sourceNoteNumber, velocity);
        }
    }

    return usedProgramsAndKeys;
}
