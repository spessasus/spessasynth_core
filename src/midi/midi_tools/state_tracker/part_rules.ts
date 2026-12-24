import type { MIDISystem } from "../../../soundbank/types";
import type { MIDIPatch } from "../../../soundbank/basic_soundbank/midi_patch";
import { MIDI_DRUM_CHANNEL } from "../../../synthesizer/audio_engine/synth_constants";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import type { ChannelMIDIParameter } from "../../../synthesizer/audio_engine/channel/parameters/midi";
import type * as AnalyzedMessage from "../analyzed_message";
import {
    type MIDIController,
    MIDIControllers,
    NonRegisteredParameterTypesMSB
} from "../../enums";
import {
    DEFAULT_GS_DRUM_MAP,
    DEFAULT_XG_DRUM_MAP,
    MELODIC_MAP
} from "../sysex_data";

/**
 * {@link applySetDrums}: the part refuses (a protected XG drum part).
 * @internal
 */
export const SET_DRUMS_REFUSED = -1;
/**
 * {@link applySetDrums}: nothing changed.
 * @internal
 */
export const SET_DRUMS_UNCHANGED = 0;
/**
 * {@link applySetDrums}: a program change must follow to commit the change.
 * @internal
 */
export const SET_DRUMS_COMMIT = 1;
/**
 * {@link xgPartModeAction}: the part refuses (a protected XG drum part), the drum map stays.
 * @internal
 */
export const PART_MODE_REFUSED = -1;
/**
 * {@link xgPartModeAction}: switch the drums only.
 * @internal
 */
export const PART_MODE_SET_DRUMS = 0;
/**
 * {@link xgPartModeAction}: switch the drums, then select program 0.
 * @internal
 */
export const PART_MODE_SET_DRUMS_PROGRAM_0 = 1;

/**
 * Every 16th channel 10 is a drum part by default.
 * @param channel The absolute channel number.
 * @internal
 */
export function isDefaultDrumPart(channel: number) {
    return channel % 16 === MIDI_DRUM_CHANNEL;
}

/**
 * This emulates the XG "DRUM PART PROTECT MODE", which is not implemented yet,
 * so it is always on: part 10 only receives the drum banks and can never be melodic.
 * GM2 has no such rule, its channel 10 turns melodic with bank 121.
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @internal
 */
export function isProtectedDrumPart(system: MIDISystem, channel: number) {
    return system === "xg" && isDefaultDrumPart(channel);
}

/**
 * Decides if a bank select MSB (CC 0) is received.
 * GM ignores the channel message, GM2, GS and XG receive it.
 * A bank from a part SysEx (GS tone number, XG bank select MSB) is a direct parameter write that GM receives too
 * (verified on hardware).
 * A protected XG drum part only receives the drum banks 120, 126 and 127
 * (120 is the GM2 drum bank, SFe 4.0, section 11.2.2 accepts it too).
 * The per-part receive switches (GS Rx.BANK SELECT, XG Rcv BANK SELECT) are not modeled, GM System On turns
 * them off on the hardware and the other resets turn them on, which this rule follows.
 * The original SC-55 is not modeled either: versions 1.00 to 1.21 keep receiving bank selects in GM mode,
 * and so does 2.00.
 * Testcase: Dave-Rodgers-D-j-Vu-Anonymous-20200419154845-nonstop2k.com.mid
 * @param fromSysEx If the bank comes from a part SysEx, not a channel message.
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @param value The bank number.
 * @internal
 */
export function acceptsBankMSB(
    fromSysEx: boolean,
    system: MIDISystem,
    channel: number,
    value: number
) {
    return (
        (fromSysEx || system !== "gm") &&
        (!isProtectedDrumPart(system, channel) ||
            BankSelectHacks.selectsXGDrumKit(value))
    );
}

/**
 * Decides if a bank select LSB (CC 32) is received. GM ignores the channel message, like CC 0.
 * A bank from a part SysEx (GS tone map, XG bank select LSB) is a direct parameter write that GM receives too
 * (verified on hardware). The SC-55 ignoring CC 32 in every mode is not modeled.
 * @param fromSysEx If the bank comes from a part SysEx, not a channel message.
 * @param system The MIDI system.
 * @internal
 */
export function acceptsBankLSB(fromSysEx: boolean, system: MIDISystem) {
    return fromSysEx || system !== "gm";
}

/**
 * If a program change puts the part's received GS TONE MAP-0 NUMBER (`40 4x 01`) in effect: only a melodic part's does.
 * The value waits for that program change like CC 32, and drum parts ignore it (verified on 88emu).
 * @param patch The patch after the program change.
 * @internal
 */
export function takesToneMap(patch: MIDIPatch) {
    return !patch.isGMGSDrum;
}

/**
 * The patch a part looks its preset up with. In GS and GM, bank LSB 0 on a melodic part selects the map of the
 * TONE MAP-0 NUMBER in effect, so it plays like CC 32 = that map (verified on 88emu, GM included).
 * The patch itself keeps the bank LSB the song set. Drum parts never use the map, CC 32 does change their kit there.
 * A locked CC 32 keeps the part on its bank. A map of 0 is the synthesizer's own default map.
 * @param system The MIDI system.
 * @param patch The requested patch.
 * @param toneMap The TONE MAP-0 NUMBER in effect.
 * @param bankLSBLocked If CC 32 is locked on the part.
 * @returns The patch itself, or a copy with the map as the bank LSB.
 * @internal
 */
export function toneMapPatch(
    system: MIDISystem,
    patch: MIDIPatch,
    toneMap: number,
    bankLSBLocked: boolean
) {
    return toneMap === 0 ||
        patch.bankLSB !== 0 ||
        patch.isGMGSDrum ||
        bankLSBLocked ||
        (system !== "gs" && system !== "gm")
        ? patch
        : { ...patch, bankLSB: toneMap };
}

/**
 * Applies a program change to the patch.
 * XG and GM2 choose drums by the bank alone, a set drum flag becomes the drum bank.
 * XG: a part in normal mode switched to a drum kit uses Drum Setup 2, a melodic voice brings it back to normal.
 * Part 10 keeps Drum Setup 1, a part in the plain drum mode (no setup) is left alone.
 * It switches with the bank alone, so it does not depend on the sound bank having the kit. Verified on syxg50.
 * @param patch The patch, changed in place.
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @param drumMap The part's drum map (part mode).
 * @param program The program number.
 * @returns The part's drum map after the program change.
 * @internal
 */
export function applyProgramChange(
    patch: MIDIPatch,
    system: MIDISystem,
    channel: number,
    drumMap: number,
    program: number
) {
    if (patch.isGMGSDrum && BankSelectHacks.isSystemXG(system)) {
        patch.isGMGSDrum = false;
        patch.bankLSB = 0;
        patch.bankMSB = BankSelectHacks.getDrumBank(system);
    }
    let map = drumMap;
    if (system === "xg" && !isDefaultDrumPart(channel)) {
        const isDrumKit = BankSelectHacks.selectsXGDrumKit(patch.bankMSB);
        const drumSetup2 = DEFAULT_XG_DRUM_MAP + 1;
        if (drumMap === MELODIC_MAP && isDrumKit) map = drumSetup2;
        else if (drumMap === drumSetup2 && !isDrumKit) map = MELODIC_MAP;
    }
    patch.program = program;
    return map;
}

/**
 * Decides if a GS drum selection picks a user drum set instead of the sound bank's preset.
 * The GS user drum sets exist in every map except the SC-55 map (bank LSB 1),
 * and drum parts ignore the bank MSB (measured on the SC-88 and SC-88Pro).
 * A kit of the sound banks at the same program hides them.
 * @param patch The requested patch.
 * @param system The MIDI system.
 * @param bankPreset The preset the sound banks select for the patch.
 * @internal
 */
export function selectsUserDrumSet(
    patch: MIDIPatch,
    system: MIDISystem,
    bankPreset: MIDIPatch | undefined
) {
    return !(
        BankSelectHacks.isSystemXG(system) ||
        !patch.isGMGSDrum ||
        patch.bankLSB === 1 ||
        (bankPreset?.isGMGSDrum && bankPreset.program === patch.program)
    );
}

/**
 * Switches the part between drums and melodic, keeping the program number.
 * XG and GM2 choose drums by the bank alone, a leftover drum flag would force drums on whatever bank comes next,
 * so the flag is cleared first.
 * @param patch The patch, changed in place.
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @param isDrum If the part should play drums.
 * @returns One of the SET_DRUMS constants.
 * @internal
 */
export function applySetDrums(
    patch: MIDIPatch,
    system: MIDISystem,
    channel: number,
    isDrum: boolean
) {
    if (BankSelectHacks.isSystemXG(system)) {
        patch.isGMGSDrum = false;
        if (isDrum) {
            if (BankSelectHacks.isXGDrum(patch.bankMSB))
                return SET_DRUMS_UNCHANGED;
            patch.bankMSB = BankSelectHacks.getDrumBank(system);
        } else {
            if (isProtectedDrumPart(system, channel)) return SET_DRUMS_REFUSED;
            patch.bankMSB = BankSelectHacks.getDefaultBank(system);
        }
        return SET_DRUMS_COMMIT;
    }
    if (isDrum === patch.isGMGSDrum) return SET_DRUMS_UNCHANGED;
    patch.isGMGSDrum = isDrum;
    return SET_DRUMS_COMMIT;
}

/**
 * Decides what an XG or GM2 part mode message does.
 * Set drums switches the bank and keeps the program, but a part mode switch to drums re-initializes the kit
 * to program 0, unless the part already plays drums. Verified with s-yxg50.
 * Testcases: xg part_mode_drum, 15. U.N. Owen was her (yoimutu).mid
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @param value The part mode, 0 is melodic.
 * @param wasDrumPart If the part plays drums before the message.
 * @returns One of the PART_MODE constants.
 * @internal
 */
export function xgPartModeAction(
    system: MIDISystem,
    channel: number,
    value: number,
    wasDrumPart: boolean
) {
    const isDrum = value !== MELODIC_MAP;
    if (!isDrum && isProtectedDrumPart(system, channel))
        return PART_MODE_REFUSED;
    return isDrum && !wasDrumPart
        ? PART_MODE_SET_DRUMS_PROGRAM_0
        : PART_MODE_SET_DRUMS;
}

/**
 * Applies a GS part mode (USE FOR RHYTHM PART) to the patch. Program 0 must follow every one of them,
 * also the one the part already has. The bank LSB (tone map) stays.
 * Verified on 88emu (SC-88, SC-88Pro and SC-8850). The SC-55 ignores a drum map that the part already has.
 * @param patch The patch, changed in place.
 * @param value The drum map, 0 is melodic.
 * @internal
 */
export function applyGSPartMode(patch: MIDIPatch, value: number) {
    patch.bankMSB = 0;
    patch.isGMGSDrum = value !== MELODIC_MAP;
}

/**
 * Without a selected preset (none in the sound banks), the drum request decides if the part plays drums.
 * That holds for GS and GM, where the drum flag selects drums. XG and GM2 choose by the bank alone.
 * @param system The MIDI system.
 * @internal
 */
export function drumFlagFollowsRequest(system: MIDISystem) {
    return !BankSelectHacks.isSystemXG(system);
}

/**
 * The drum map a part starts with: drum part 10 uses the default drum map of its system.
 * @param system The MIDI system.
 * @param channel The absolute channel number.
 * @internal
 */
export function defaultDrumMap(system: MIDISystem, channel: number) {
    if (!isDefaultDrumPart(channel)) return MELODIC_MAP;
    return system === "xg" ? DEFAULT_XG_DRUM_MAP : DEFAULT_GS_DRUM_MAP;
}

/**
 * The portamento start note after a reset.
 * For XG, control is set to 60. For others, it's set to nothing (no portamento on first note-on).
 * @param system The MIDI system.
 * @internal
 */
export function defaultPortamentoNote(system: MIDISystem) {
    return system === "xg" ? 60 : -1;
}

/**
 * The port a part listens to after a reset: the port of its own channel.
 * GS Rx picks a channel on this port.
 * @param channel The absolute channel number.
 * @internal
 */
export function defaultRxPort(channel: number) {
    return channel >> 4;
}

/**
 * Decides if a GS CHANNEL MSG RX PORT value is received: 0-3 pick a port of the group, other values are ignored
 * (the part keeps its port).
 * @param value The RX PORT value.
 * @internal
 */
export function acceptsRxPort(value: number) {
    return value >= 0 && value <= 3;
}

/**
 * The receive channel of a part after RX PORT moved it: the same channel number on the new port, OFF stays OFF.
 * @param rxChannel The part's absolute receive channel, -1 is OFF.
 * @param rxPort The new port the part listens to.
 * @internal
 */
export function rxChannelAfterRxPort(rxChannel: number, rxPort: number) {
    return rxChannel === -1 ? -1 : rxPort * 16 + (rxChannel % 16);
}

/**
 * The absolute receive channel an Rx CHANNEL message sets.
 * GS counts the channel on the port the part listens to, XG gives it absolute, OFF (-1) stays OFF.
 * @param value The value of the analyzed entry (absolute, -1 is OFF) or the GS channel number.
 * @param relative If the value counts on the port the part listens to (GS).
 * @param rxPort The port the part listens to.
 * @internal
 */
export function rxChannelFromEntry(
    value: number,
    relative: boolean,
    rxPort: number
) {
    return relative && value >= 0 ? rxPort * 16 + value : value;
}

/**
 * The receive channel a part starts with: its own channel.
 * @param channel The absolute channel number.
 * @internal
 */
export function defaultRxChannel(channel: number) {
    return channel;
}

/**
 * The first channel of a port's group of 4 ports, where XG part numbers start counting.
 * @param port The port.
 * @internal
 */
export function xgGroupBase(port: number) {
    return (port >> 2) * 64;
}

/**
 * The drum flag after a program change selected a preset: the preset decides, no preset keeps the flag
 * (the request decides later where the synthesizer allows it).
 * @param current The current drum flag.
 * @param presetIsDrum If the selected preset is a drum preset, undefined when there is none.
 * @internal
 */
export function drumFlagAfterPreset(current: boolean, presetIsDrum = current) {
    return presetIsDrum;
}

/**
 * Decides if a part entry of a System Exclusive does exactly what a channel message does on a channel
 * that reaches only its part, so the one can replace the other.
 * A controller change and a program change can: the synthesizer runs both through the same part handlers
 * as the channel messages, and their channel messages carry the same 7-bit values.
 * The data entry (6, 38, 96 and 97), parameter selection (98-101) and channel mode (120-127) controllers can't,
 * a channel message there acts on the selected parameter or the playing keys.
 * The pan entry relies on the controller handler turning random pan off on CC 10, as the SysEx path does,
 * so the two must stay in sync.
 * A bank select has a channel form only outside GM: GM ignores the channel message, not the SysEx.
 * Everything else can't either, even with a channel form: poly/mono mode (CC 126 and 127 also release the keys),
 * the RPN forms of the tuning, pitch wheel range and modulation depth (they change the parameter selection)
 * and random pan (its channel form, a centered pan, also moves the pan).
 * @param entry The analyzed entry.
 * @param system The MIDI system.
 * @internal
 */
export function hasEquivalentChannelForm(
    entry: AnalyzedMessage.SysEx,
    system: MIDISystem
): entry is Extract<
    AnalyzedMessage.ControllerChange | AnalyzedMessage.ProgramChange,
    AnalyzedMessage.PartAddress
> {
    switch (entry.type) {
        case "Controller Change": {
            const controller = entry.controller;
            return (
                isDataByte(controller) &&
                (system !== "gm" ||
                    (controller !== MIDIControllers.bankSelect &&
                        controller !== MIDIControllers.bankSelectLSB)) &&
                isDataByte(entry.value) &&
                controller !== MIDIControllers.dataEntryMSB &&
                controller !== MIDIControllers.dataEntryLSB &&
                (controller < MIDIControllers.dataIncrement ||
                    controller > MIDIControllers.registeredParameterMSB) &&
                controller < MIDIControllers.allSoundOff
            );
        }

        case "Program Change": {
            return isDataByte(entry.value);
        }

        default: {
            return false;
        }
    }
}

/**
 * A value a MIDI message can hold in a data byte (0-127).
 * @param value The value.
 * @internal
 */
export function isDataByte(value: number) {
    return Number.isSafeInteger(value) && value >= 0 && value <= 127;
}

/**
 * Decides if a drum setup message for a drum map (GS map or XG drum setup) reaches a part:
 * every part that uses the map, on any port.
 * @param partDrumMap The part's drum map.
 * @param setupMap The drum map of the message.
 * @internal
 */
export function drumSetupReaches(partDrumMap: number, setupMap: number) {
    return partDrumMap === setupMap;
}

/**
 * Decides if the data entry LSB (CC 38) applies an NRPN like the MSB does. Only the AWE32 NRPNs work like that.
 * The Sound Canvas ignores the LSB for every NRPN, and SF2 uses the last one when the MSB arrives (section 9.6.3).
 * @param nrpn The 14-bit NRPN number.
 * @internal
 */
export function lsbAppliesNRPN(nrpn: number) {
    return nrpn >> 7 === NonRegisteredParameterTypesMSB.awe32;
}

/**
 * Decides if a data entry applies the selected NRPN. GM ignores NRPNs, GM2, GS and XG receive them.
 * The NRPN NULL (7F 7F) never applies, so it doesn't reach the AWE32 NRPN handling.
 * The per-part receive switches (GS Rx.NRPN, XG Rcv NRPN) are not modeled, GM System On turns them off
 * on the hardware and the other resets turn them on, which this rule follows.
 * The original SC-55 1.00 to 1.21 keeps receiving NRPN in GM mode, which is not modeled.
 * @param system The MIDI system.
 * @param nrpn The selected 14-bit NRPN number.
 * @param controller The data entry controller, CC 6 or CC 38.
 * @internal
 */
export function acceptsNRPNDataEntry(
    system: MIDISystem,
    nrpn: number,
    controller: MIDIController
) {
    return (
        system !== "gm" &&
        nrpn !== 0x3f_ff &&
        (controller === MIDIControllers.dataEntryMSB || lsbAppliesNRPN(nrpn))
    );
}

/**
 * The port a GS CHANNEL MSG RX PORT value picks: the value is a port of the sender's group of 4 ports.
 * @param senderPort The port the message came from.
 * @param value The RX PORT value (0-3, see acceptsRxPort).
 * @internal
 */
export function rxPortFromSender(senderPort: number, value: number) {
    return xgGroupBase(senderPort) / 16 + value;
}

/**
 * The bank MSB a part reset selects: the system's default bank.
 * @param system The MIDI system after the reset.
 * @internal
 */
export function resetBankMSB(system: MIDISystem) {
    return BankSelectHacks.getDefaultBank(system);
}

/**
 * The channel MIDI parameters a part reset restores to their defaults, in the order the synthesizer resets them.
 * The port a part listens to is restored with the receive channel (see defaultRxPort).
 * @internal
 */
export const PART_RESET_PARAMETERS: readonly (keyof ChannelMIDIParameter)[] = [
    "pressure",
    "pitchWheel",
    "pitchWheelRange",
    "modulationDepth",
    "rxChannel",
    "efxAssign",
    "eqEnabled",
    "polyMode",
    "keyShift",
    "fineTune",
    "assignMode",
    "randomPan",
    "cc1",
    "cc2",
    "drumMap",
    "velocitySenseOffset",
    "velocitySenseDepth",
    "dryLevel",
    "pitchOffsetFine"
];

/**
 * The key shift a part plays its notes with from MIDI: the master key shift plus the part's own.
 * Drum parts ignore both, a shift would play other drum sounds (XG turns the part's shift into a pitch change).
 * Testcase: th07_19_user_gm.mid
 * @param isDrum If the part plays drums.
 * @param masterKeyShift The master key shift in semitones.
 * @param keyShift The part's key shift in semitones.
 * @internal
 */
export function partMIDIKeyShift(
    isDrum: boolean,
    masterKeyShift: number,
    keyShift: number
) {
    return isDrum ? 0 : masterKeyShift + keyShift;
}

/**
 * The velocity a part plays a note with: the velocity sense applied to the received one.
 * @param velocity The received velocity.
 * @param depth The part's velocity sense depth.
 * @param offset The part's velocity sense offset.
 * @internal
 */
export function partVelocity(velocity: number, depth: number, offset: number) {
    return Math.max(
        0,
        Math.min(127, Math.floor(velocity * (depth / 64) + (offset - 64) * 2))
    );
}

/**
 * Mono mode plays one note at a time on melodic parts. A drum part ignores it, like on the Sound Canvas
 * (SC-88Pro and SC-8850 manuals).
 * @param polyMode The part's poly mode (false is MONO ON).
 * @param isDrum If the part plays drums.
 * @internal
 */
export function isMonoPart(polyMode: boolean, isDrum: boolean) {
    return !polyMode && !isDrum;
}

/**
 * The note a mono part plays again when a key is released: the highest key still held,
 * but only when the released key is the sounding one.
 * For example: on 50, 60, 70, off 50 plays 70 again, then off 60 changes nothing.
 * With no key held the part stays silent, the next note of another key takes the voice over.
 * @param playingNotes The keys held, by note number.
 * @param lastMonoNote The note the part plays, -1 is none.
 * @param releasedNote The released key.
 * @returns The note to play again, or -1 for none.
 * @internal
 */
export function monoRestoreNote(
    playingNotes: readonly boolean[],
    lastMonoNote: number,
    releasedNote: number
) {
    const highest = playingNotes.lastIndexOf(true);
    return highest !== -1 && lastMonoNote === releasedNote ? highest : -1;
}

/**
 * If a note glides from the last note (portamento): portamento is on (CC 65 or a pending CC 84),
 * the part plays melodic sounds, there is a different last note and the portamento time isn't 0.
 * A note that glides uses up a pending CC 84 (MIDI 1.0 specification, page 16).
 * @param force If a CC 84 is pending.
 * @param portamentoOnOff The 14-bit CC 65 value.
 * @param portamentoTime The 7-bit CC 5 value.
 * @param isDrum If the part plays drums.
 * @param previousNote The last note, -1 for none.
 * @param note The new note.
 * @internal
 */
export function portamentoGlides(
    force: boolean,
    portamentoOnOff: number,
    portamentoTime: number,
    isDrum: boolean,
    previousNote: number,
    note: number
) {
    return (
        (force || portamentoOnOff >= 8192) &&
        !isDrum &&
        previousNote >= 0 &&
        previousNote !== note &&
        portamentoTime > 0
    );
}
