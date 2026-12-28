import type { BasicMIDI } from "../../basic_midi";
import type { MIDIPatch } from "../../midi_patch";
import type { MIDISystem } from "../../types";
import type { ChannelMIDIParameter } from "../../parameters/channel";
import type { GlobalMIDIParameter } from "../../parameters/global";
import type { MIDIController } from "../../enums";
import type { PortTracker } from "../port_tracker";
import type { MIDIStateTracker } from "../state_tracker/midi_state_tracker";
import type { EventCursor } from "./event_cursor";
import type { EditScan } from "./edit_scan";
import type { EditStep } from "./edit_steps";
import type { PartPlacer } from "../place_for_part";
import type { LockState, LockUnit, OpenUnit } from "./lock_units";
import type { DrumParameter, UserDrumSetParameter } from "../../types";
import type {
    GSChorusParameter,
    GSDelayParameter,
    GSEqualizerParameter,
    GSInsertionBlockSnapshot,
    GSReverbParameter
} from "../../parameters/gs_effects";
import type { XGSystemEffectBlockSnapshot } from "../../parameters/xg_effects";
import type { XGChorusBlockSnapshot } from "../../parameters/xg_effects";
import type { XGVariationBlockSnapshot } from "../../parameters/xg_effects";
import type { XGInsertionBlockSnapshot } from "../../parameters/xg_effects";

/**
 * Represents a value that means "clear this parameter" instead of "replace this parameter with".
 * Essentially:
 * - `undefined` - no change.
 * - `clear` - clear all changes of this parameter from the MIDI file.
 * - `T` - clear all changes of this parameter from the MIDI file and add `T` (replace this parameter with `T`).
 *
 * Both work from the tick of their {@link MIDIModification} on.
 *
 * @group MIDI.Editing
 */
export type ClearableParameter<T> = T | "clear";

/**
 * This represents modifications applied to a single MIDI channel when using {@link BasicMIDI.modify}.
 * The change goes to the part that the channel number names, following Rx CHANNEL and RX PORT like the synthesizer.
 * Parts that receive the same channel get the change on their own, where the file has a part message for it.
 *
 * @group MIDI.Editing
 * */
export interface ChannelModification {
    /**
     * All controllers that should be modified for this channel.
     * - Key: the MIDI controller number.
     * - value:
     *   - `"clear"` - all controller changes for this controller are removed.
     *   - `number` - clear + sets the new controller
     *     before the channel's first note-on, re-applying it after every system reset,
     *     effectively locking it to the set value.
     *
     * A bank select (0 and 32) can be locked, it forces the bank and keeps the file's own program changes.
     * It is heard from the next program change on. A reset and a part mode (drum map) message count as one,
     * since they select a program too.
     * Controllers that write parameters or are channel mode messages can't be locked or cleared,
     * the edit throws for them. Use the option that sets the same thing instead:
     * - 6, 38, 96, 97, 98, 99, 100 and 101 (data entry, data increment and decrement, NRPN and RPN select):
     *   `midiParams`, `fineTune`, `keyShift` and the other options of this channel.
     * - 120 to 125 (all sound off, reset all controllers, local control, all notes off, omni off and on):
     *   channel mode messages, they can't be locked.
     * - 126 and 127 (mono on and poly on): `midiParams.polyMode`. Clearing it also removes the file's 126 and 127.
     *
     * Some controllers mark the loop of a song, so a value that is set here can move it (see {@link BasicMIDI.loop}):
     * 111 with a value of 0, 116 to 119 with any value, and 2 or 4 with a value of 0 when the channel has no other
     * value for it.
     */
    controllers?: Map<MIDIController, ClearableParameter<number>>;

    /**
     * The new program of this channel.
     * - `"clear"` - all program changes for this channel are removed.
     * - {@link MIDIPatch} - clear + sets the new patch according to the MIDI system
     *     before the channel's first note-on, re-applying it after every system reset,
     *     effectively locking it to the set value.
     *
     * > **Important**
     * >
     * > Program changes include bank selects.
     * > A {@link MIDIPatch} also replaces the file's drum mode changes
     * > (the `drumMap` MIDI parameter, like GS Use For Rhythm Part).
     * > A drum patch stays on the drum map that the file gives the channel.
     * > Set `midiParams.drumMap` to choose a specific one. The patch decides if the channel plays drums,
     * > so a `drumMap` that doesn't fit the patch (0 for drums, another one for a melodic patch) is ignored.
     */
    patch?: ClearableParameter<MIDIPatch>;

    /**
     * The {@link ChannelMIDIParameter} changes for this channel.
     * - Key: the MIDI parameter name.
     * - value:
     *   - `"clear"` - all changes for this parameter are removed.
     *   - `specific value` - clear + sets the new parameter
     *     before the channel's first note-on, re-applying it after every system reset,
     *     effectively locking it to the set value.
     */
    midiParams?: {
        [P in keyof ChannelMIDIParameter]?: ClearableParameter<
            ChannelMIDIParameter[P]
        >;
    };

    /**
     * The channel key shift in semitones.
     * Note on/off and poly pressure MIDI note numbers are shifted.
     *
     * This differs from the `keyShift` MIDI Parameter in that it shifts the actual note numbers,
     * and doesn't delete or overwrite existing shifts.
     *
     * When several parts receive the channel, its notes get the shift of the channel's own part
     * (or of the first part that plays them), and each other part gets the difference as its key shift parameter.
     *
     * Must be a whole number of semitones, the editor throws otherwise. Use `fineTune` for the rest.
     */
    keyShift?: number;

    /**
     * A `keyShift` that drum parts ignore, for the global key shift of a snapshot.
     * @internal
     */
    melodicKeyShift?: number;

    /**
     * The channel tuning in cents.
     * Tuned using RPN Fine Tune.
     *
     * > **Note**
     * >
     * > Values outside the RPN range [-100; 99.986] get added to the key shift,
     * > so e.g. 150 cents is applied as
     * > +1 semitone + 50 cents.
     * > Drum parts ignore their fine tune, so the semitones don't move their notes.
     *
     *
     * This differs from the `fineTune` MIDI Parameter
     * in that it is relative to the tuning applied in the MIDI file,
     * and it does not overwrite it.
     */
    fineTune?: number;

    /**
     * A `fineTune` that drum parts ignore, for the global fine tune of a snapshot.
     * @internal
     */
    melodicFineTune?: number;

    /**
     * The channel drum parameter changes, set via NRPN at the channel's first note on,
     * and again after every program change, which resets them.
     * - `"clear"` - all drum parameter changes for this channel are removed
     *   (both NRPN edits and any drum map SysEx edits affecting this channel).
     * - {@link ChannelDrumModification} - modifies the channel's drum notes.
     *
     * > **Warning**
     * >
     * > A drum map SysEx edit reaches every channel on that map. It is removed when all of them lock or clear the
     * > parameter, and also when a channel that locks it, past its first note, has no MIDI channel of its own (other
     * > channels receive the same one), because the lock wins over the file. Otherwise it stays: a channel that locks
     * > it gets its value back right after it, or right before its next event when the edit's track can't reach it,
     * > and a channel that clears it hears the file's edit.
     *
     * > **Note**
     * >
     * > `assignGroup`, `rxNoteOn` and `rxNoteOff` are SysEx-only:
     * > `"clear"` removes them from the file, but they can not be set
     * > and will throw an error if a value is provided.
     *
     * > **Note**
     * >
     * > A step of `pitchCoarse` counts as a semitone. The GS drum maps play half a semitone per step (except the SC-55
     * > map, bank LSB 1), so a value of 4 plays as 2 semitones there.
     */
    drumParams?: ClearableParameter<ChannelDrumModification>;
}

/**
 * All modifications for this User Drum Set.
 * - Key: the MIDI note number for the note to modify.
 * - value:
 *   - `"clear"` - all modifications for this note are removed.
 *   - `object` - partial parameter changes for this note:
 *     - Key: User Drum Set parameter name.
 *     - value:
 *       - `"clear"` - all changes for this parameter are removed.
 *       - `specific value` - clear + insert a message setting this after a reset.
 *
 * @group MIDI.Editing
 */
export type UserDrumModification = Map<
    number,
    ClearableParameter<{
        [P in keyof UserDrumSetParameter]?: ClearableParameter<
            UserDrumSetParameter[P]
        >;
    }>
>;

/**
 * All drum note modifications for a single channel.
 * - Key: the MIDI drum key/note number to modify.
 * - value:
 *   - `"clear"` - all drum parameter changes for this note are removed.
 *   - `object` - partial parameter changes for this note:
 *     - Key: drum parameter name.
 *     - value:
 *       - `"clear"` - all changes for this parameter are removed.
 *       - `specific value` - clear + insert a message setting this at the channel's first note on.
 *
 *
 * > **Note**
 * >
 * > `assignGroup`, `rxNoteOn` and `rxNoteOff` are SysEx-only:
 * > `"clear"` removes them from the file, but they can not be set
 * > and will throw an error if a value is provided.
 *
 * @group MIDI.Editing
 */
export type ChannelDrumModification = Map<
    number,
    ClearableParameter<{
        [P in keyof DrumParameter]?: ClearableParameter<DrumParameter[P]>;
    }>
>;

/**
 * Options editing a MIDI sequence using {@link BasicMIDI.modify}.
 *
 * @group MIDI.Editing
 */
export interface ModifyMIDIOptions {
    /**
     * The channel changes.
     * - Key: the MIDI channel number.
     * - value:
     *   - `"clear"` - all MIDI messages for this channel, such as Note On are removed.
     *   - {@link ChannelModification} - modifies the channel.
     */
    channels?: Map<number, ClearableParameter<ChannelModification>>;

    /**
     * The User Drum Set changes.
     * - Key: the User Drum Set number, 0 based.
     * 0 is the User Drum Set 1 located at MIDI program 64, and 1 is User Drum Set 2 located at MIDI program 65.
     * - value:
     *   - `"clear"` - all existing changes for this drum set are removed.
     *   - {@link UserDrumModification} - modifies the drum set.
     *
     * > **Note**
     * >
     * > Like on a Sound Canvas, the changes are heard from the next program change that selects the set.
     * > They are written after every system reset, so a song that selects the set after its reset hears them.
     * > With the `system` MIDI parameter set to `"clear"`, they are written before the first note on,
     * > which can come after the song's program change, so the set then plays without them.
     */
    userDrumParams?: Map<number, ClearableParameter<UserDrumModification>>;
    /**
     * The {@link GlobalMIDIParameter} changes.
     * - Key: the MIDI parameter name.
     * - value:
     *   - `"clear"` - all changes for this parameter are removed.
     *   - `specific value` - clear + sets the new parameter,
     *      re-applying it after every system reset,
     *      effectively locking it to the set value.
     *
     * For the `system` parameter specifically:
     * - `"clear"` - deletes every system reset. Setup is inserted
     *   before the first note on without any reset.
     *   Without a reset, the synth stays in GS, so the setup and the locked patches are written for GS.
     *   XG setups are not written.
     * - `specific value` - replaces every system reset with the desired one. GM can't be requested.
     *
     * > **Note**
     * >
     * > A meaningful GM reset (one with notes after it, or the last reset of a file without notes)
     * > is **always** replaced with a GS reset (or `fallbackReset`, if set, or XG if only XG setups are requested).
     * > GM ignores bank selects and NRPN,
     * > so the locked patches and drum setups would not work in GM mode.
     */
    midiParams?: {
        [
            P in Exclude<keyof GlobalMIDIParameter, "system">
        ]?: ClearableParameter<GlobalMIDIParameter[P]>;
    } & {
        system?: ClearableParameter<Exclude<MIDISystem, "gm">>;
    };
    /**
     * The desired GS reverb parameters.
     * - `"clear"` - all existing parameter change MIDI messages are removed.
     * - {@link GSReverbParameter} - clear + the new parameters are set via System Exclusive messages.
     */
    gsReverbParams?: ClearableParameter<GSReverbParameter>;
    /**
     * The GS chorus parameters.
     * - `"clear"` - all existing parameter change MIDI messages are cleared.
     * - {@link GSChorusParameter} - clear + the new parameters are set via System Exclusive messages.
     */
    gsChorusParams?: ClearableParameter<GSChorusParameter>;
    /**
     * The GS delay parameters.
     * - `"clear"` - all existing parameter change MIDI messages are cleared.
     * - {@link GSDelayParameter} - clear + the new parameters are set via System Exclusive messages.
     */
    gsDelayParams?: ClearableParameter<GSDelayParameter>;
    /**
     * The GS equalizer parameters.
     * - `"clear"` - all existing parameter change MIDI messages are cleared.
     * - {@link GSEqualizerParameter} - clear + the new parameters are set via System Exclusive messages.
     */
    gsEqualizerParams?: ClearableParameter<GSEqualizerParameter>;
    /**
     * The GS Insertion Effect parameters.
     * - `"clear"` - all existing parameter change MIDI messages are cleared.
     * - {@link GSInsertionBlockSnapshot} - clear + the new parameters are set via System Exclusive messages.
     * The controller values of the EFX control sources are not part of it, they come from the controllers.
     */
    gsInsertionParams?: ClearableParameter<
        Omit<GSInsertionBlockSnapshot, "controlValues">
    >;

    /**
     * The desired XG reverb parameters.
     * - `"clear"` - all existing parameter change MIDI messages are removed.
     * - {@link XGSystemEffectBlockSnapshot} - clear + the new parameters are set via System Exclusive messages.
     */
    xgReverbParams?: ClearableParameter<XGSystemEffectBlockSnapshot>;
    /**
     * The desired XG chorus parameters.
     * - `"clear"` - all existing parameter change MIDI messages are removed.
     * - {@link XGChorusBlockSnapshot} - clear + the new parameters are set via System Exclusive messages.
     */
    xgChorusParams?: ClearableParameter<XGChorusBlockSnapshot>;
    /**
     * The desired XG variation parameters.
     * - `"clear"` - all existing parameter change MIDI messages are removed.
     * - {@link XGVariationBlockSnapshot} - clear + the new parameters are set via System Exclusive messages.
     */
    xgVariationParams?: ClearableParameter<XGVariationBlockSnapshot>;

    /**
     * The desired XG insertion parameters.
     * Key is the insertion effect number.
     *
     * Value is:
     * - `"clear"` - all existing parameter change MIDI messages are removed.
     * - {@link XGInsertionBlockSnapshot} - clear + the new parameters are set via System Exclusive messages.
     */
    xgInsertionParams?: Map<
        number,
        ClearableParameter<XGInsertionBlockSnapshot>
    >;
    /**
     * The channel each XG insertion block's part number reaches, from the synthesizer snapshot.
     * A part number for another group of 4 ports is written on that group's port.
     * @internal
     */
    xgInsertionPartChannels?: number[];
    /**
     * The channel the XG variation block's part number reaches, from the synthesizer snapshot.
     * @internal
     */
    xgVariationPartChannel?: number;

    /**
     * The system reset to add when the file has no reset followed by notes
     * (a file without notes keeps its last reset instead).
     * Unlike `midiParams.system`, existing resets are left untouched.
     * Ignored when `midiParams.system` is set (it takes precedence).
     * When `midiParams.system` is `"clear"`, no reset is added and this is ignored.
     * When unset, the added reset defaults to `"xg"`
     * if only XG setups are requested, otherwise to `"gs"`.
     *
     * If GM resets are replaced, they use this system if provided,
     * otherwise `"xg"` if only XG setups are requested, otherwise `"gs"`.
     * GM can't be used, a GM reset is the one that gets replaced.
     */
    fallbackReset?: Exclude<MIDISystem, "gm">;
    /**
     * Called at the end of the edit with the editor's output tracker, so tests can compare it with the output.
     * Its parts follow the channel count from before the edit, an edit that clears a whole port has fewer channels after it.
     * @internal
     */
    reportTracker?: (tracker: MIDIStateTracker) => unknown;
}

/**
 * A change to a MIDI sequence from a tick on, for {@link BasicMIDI.modify}.
 * - A value replaces the file's messages for that option from the tick on, until a later change sets another one.
 * Nothing gives the option back to the file.
 * - `"clear"` removes the file's messages for that option from the whole song, so it only works at tick 0.
 *
 * @group MIDI.Editing
 */
export interface MIDIModification {
    /**
     * The absolute MIDI tick the change starts at. The song plays as written before the first change to an option.
     * A note that is already playing keeps its key.
     *
     * > **Warning**
     * >
     * > The system reset is the exception. Global options need one, so a file without a reset gets it at the start,
     * > and a GM reset is replaced. If the only effects are XG ones, that is an XG reset, and the whole song plays in XG.
     * > Set `fallbackReset` at tick 0 to choose it.
     */
    ticks: number;
    /**
     * The options that change. The ones left out stay as the changes before this one set them.
     *
     * > **Warning**
     * >
     * > These only work at tick 0 and throw later, as the editor decides them once for the whole song:
     * > every `"clear"`, a channel's relative `keyShift` and `fineTune`, a channel's `rxChannel`, the `system` and
     * > `fallbackReset`. A channel's `midiParams.fineTune` can change by cents later, but not to another whole
     * > semitone (from 50 to 150 cents, for example). Use `midiParams.keyShift` for the semitones. With a relative
     * > `fineTune` on the channel, it needs a value or `"clear"` at tick 0 to change later.
     */
    change: ModifyMIDIOptions;
}

/**
 * The edit state of a part, indexed like the parts (the channel with the port offset).
 * @internal
 */
export interface PartStatus {
    /**
     * True while the part has not yet had its first note on after a reset. Its lock units are all written right before
     * that note (see startPart), only a locked drum kit can go in earlier (see writeDrumKits).
     */
    isFirstNoteOn: boolean;

    /**
     * The lock units that could not be placed yet, in the order they opened. Each one is tried again right before
     * the next event that reaches the part in the output, or right after one that writes it (see tryUnit),
     * worked out again from the options and the file then. A reset empties it.
     */
    readonly openUnits: Map<LockUnit, OpenUnit>;

    /**
     * If the part's fine tune unit went in since its first note. Its whole semitones go into the notes only then.
     */
    fineTuneWritten: boolean;

    /**
     * If the part's locked patch went in since the last reset, and since the last edit of the User Drum Set it plays.
     * Up to the first note it goes in once although the part may have that patch, after that only when the part doesn't
     * have it anymore.
     */
    patchWritten: boolean;

    /**
     * If a User Drum Set change waits for the part's next program change (see writeStep). A locked patch goes in for it
     * although the part has that patch. Any program change in the output ends it.
     */
    rewritesPatch: boolean;

    /**
     * If the part has a program without its locked bank select in the output. The start of the file, a reset and a part
     * mode select a bank of their own with it. The synthesizer keeps the locked bank there, so the edit writes that
     * program again (see writeProgramAgain). A program change that plays the locked bank ends it.
     */
    needsLockedBank: boolean;
}

/**
 * The options that don't belong to a channel.
 * @internal
 */
export type GlobalOptions = Omit<ModifyMIDIOptions, "channels">;

/**
 * The modify options, parsed once for the whole edit.
 * @internal
 */
export interface EditOptions extends GlobalOptions {
    /**
     * The modified channels, without the cleared ones.
     */
    readonly channelChanges: Map<number, ChannelModification>;
    /**
     * The cleared channels, all their messages get deleted.
     */
    readonly clearedChannels: Set<number>;
    /**
     * If new GS effect settings are requested.
     */
    readonly hasGSEffects: boolean;
    /**
     * If new XG effect settings are requested.
     */
    readonly hasXGEffects: boolean;
    /**
     * The system replacing meaningful GM resets.
     */
    readonly gmReplacement: Exclude<MIDISystem, "gm">;
    /**
     * If every part gets a fine tune and a key shift unit, so a part that shares a channel keeps its own tuning
     * (see unitsOf): a part has a relative key shift or fine tune, or a locked fine tune of a semitone or more
     * (its whole semitones go into the note shifts).
     */
    readonly tuningUnits: boolean;
}

/**
 * Everything the event handlers work with, passed to each of them.
 * @internal
 */
export interface EditContext {
    /**
     * The file being edited.
     */
    readonly midi: BasicMIDI;
    /**
     * The position in the file, with the inserts and deletes.
     */
    readonly cursor: EventCursor;
    /**
     * The options of the current step (see {@link stepIndex}).
     */
    options: EditOptions;
    /**
     * The steps of the edit, sorted by tick. The first one is at tick 0.
     */
    readonly steps: readonly EditStep[];
    /**
     * The step the walk is in, the last one that starts at or before the current event (see startSteps).
     */
    stepIndex: number;
    /**
     * The current step while its changes are not written yet, undefined once they are (see startSteps).
     */
    pendingStep: EditStep | undefined;
    /**
     * The track of the last System Exclusive at the tick of {@link pendingStep}, -1 for none.
     */
    pendingSysExTrack: number;
    /**
     * If the setup went in after the last reset, or notes play before the first reset, where no setup goes in.
     * The global options of a step are written on their own only then, the setup has them otherwise.
     */
    setupWritten: boolean;
    /**
     * The edit state of every part, indexed by the part (the channel with the port offset).
     */
    readonly parts: PartStatus[];
    /**
     * The key shift of each key's last note, by the channel (with the port offset) and the file's key number.
     * The current shift may change while a note is held (like relative fine tune crossing 100 cents),
     * So note offs and poly pressure must use the shift that the note on had.
     * Testcase: midi_editor_rpn_fine_tuning_test.ts (Tuning change while a note is held)
     * A key without a note so far has none.
     */
    readonly noteShifts: Map<number, number>[];
    /**
     * The keys of the warnings the edit gave, each one goes out once (see warnOnce).
     */
    readonly warnings: Set<string>;
    /**
     * Follows the MIDI port of each track, like the sequencer. The source tracker owns it and updates it.
     */
    readonly ports: PortTracker;
    /**
     * Puts the messages for one part into the current track around the current event (see `findPlaceForPart`
     * and `putForPart`), with the output tracker and its port tracker.
     */
    readonly placer: PartPlacer;
    /**
     * What opens the lock units and the units the current event opened.
     */
    readonly locks: LockState;
    /**
     * Follows the file before the edit, event by event, like the synth plays it.
     * It gets every event of the file before the editor handles it, the events the editor inserts are not in it.
     * A requested system replaces the file's resets and a GM reset counts as its replacement, like {@link system}.
     * A cleared system deletes every reset, so the tracker does not see them.
     * The N/RPN selections and data entries the editor reads come from it.
     */
    readonly source: MIDIStateTracker;
    /**
     * Follows the edited file in output order, event by event: what the walk left in the file so far,
     * the events it inserted included. The inserts before the current event pass at once.
     * The event and its inserts after it pass when the step is over (see {@link EventCursor.finishStep}),
     * so a handler sees everything before its own event and nothing of it.
     * A GM reset that stays in the file is GM here (see `outputSystem` in `edit_rules.ts` for the system to write for).
     * The parts' drum maps the editor reads come from it (what a part has from its kit, the drum setups of a map),
     * since the options can delete the file's program changes, bank selects and drum map messages of a part.
     */
    readonly output: MIDIStateTracker;
    /**
     * The facts about the edit that need the future, found before the walk.
     */
    readonly scan: EditScan;
}
