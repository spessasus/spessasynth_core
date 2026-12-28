import type { MIDIPatchFull } from "../../midi_patch";
import type { CallableSoundBank } from "../../types";
import * as BankSelectHacks from "../../bank_select_hacks";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import { isNoteOn, MIDIMessage } from "../../midi_message";
import type { BasicMIDI } from "../../basic_midi";
import * as MIDIUtils from "../../midi_tools/midi_utils/midi_utils";
import {
    MIDIStateTracker,
    type MIDIStateTrackerOptions
} from "../../midi_tools/state_tracker/midi_state_tracker";
import { isSystemReset } from "../../midi_tools/state_tracker/system_rules";
import { BankCorrector } from "./bank_corrector";
import {
    selectingParts,
    selectionOf,
    splitBulkDump
} from "./selection_messages";

/**
 * A bulk dump that was split into its parameter changes.
 */
interface SplitDump {
    readonly trackNum: number;
    readonly dump: MIDIMessage;
    readonly messages: MIDIMessage[];
}

/**
 * Corrects the bank selects and programs for the embedded sound bank at the bank offset.
 * See https://github.com/spessasus/sf2-rmidi-specification#readme
 * Also fixes presets that don't exist, since MIDI Player 6 doesn't seem to fall back to bank 0.
 *
 * Two trackers follow the file (see {@link MIDIStateTracker}). One follows the source as it was written, which decides
 * the preset every part plays. The other follows the written stream in output order, which tells what the written file
 * selects (see `WrittenFile`). The source tracker processes each event before it is edited, the output tracker gets
 * each event after it is edited, inserted events included.
 *
 * A part's selection is corrected where the synthesizer selects a preset: a program change of the file is corrected
 * in place, and after a reset or a part mode change the corrected selection goes right after it.
 * Anything in between would be undone by the program change (drum parameters, the XG drum setup).
 * An inserted selection always goes on the track of the event it follows, the only place that comes right after
 * that event in the written stream (`BasicMIDI.iterate` plays one tick track by track).
 * The output tracker decides how, as it has the written stream up to that place: on a channel of the track's port
 * that only the part receives, as part System Exclusives from the track's port, or between two MIDI Port events for
 * another port the file names (the port of such a channel, otherwise a port whose part System Exclusives address
 * the part). When none of them works, the selection waits and goes right before the first later event that reaches
 * the part, decided the same way there.
 *
 * Both trackers follow Rx CHANNEL and RX PORT, so a channel message reaches the parts that receive it. Parts that
 * share a channel (layers) can need different banks for one program change. The program change then keeps the
 * file's bank and each part that needs another preset gets its own selection right after it.
 *
 * GM ignores channel bank selects and NRPN, so the embedded bank can't be reached in GM. With a bank offset above 0
 * every GM System On becomes a GS reset (at offset 0 only in a file that ends in GM or has a TONE MAP-0 NUMBER in GM).
 * The source tracker still follows the file in GM there, and every part gets the preset GM picked, selected with a
 * bank in the written file.
 * The bank selects GM ignored are read in the written file, so they are corrected like any other.
 * GS and XG System Exclusives are received in GM too, so they stay.
 *
 * Limits, where the right preset and the rest of the part's state can't both be kept:
 * - A selection that nothing can carry waits, and the part can play the wrong preset until an event that reaches it
 *   can carry it. The two cases (a track with notes and no MIDI Port event, a GS part on a device port no named
 *   port names) are described at `placeForPart`.
 * - The written file reads the NRPN data entries GM ignored in a span that becomes GS (a vibrato, a filter cutoff).
 *   They stay, because very few files have them.
 * - A part in a GM span that stays GM (a bank offset of 0 in a file that doesn't end in GM and has no tone map there)
 *   keeps the file's selection, GM ignores the bank selects a correction would need.
 * - A GS drum part on the SC-55 map (bank LSB 1) gets the sound bank's kit, usually on LSB 0, so its drum pitch
 *   edits move in half semitones instead of semitones.
 * - An XG melodic part on a drum kit bank (like the SFX kit bank 126) keeps that bank when the sound bank
 *   has no such kit, so it stays in its drum setup. A player's main bank will most likely play its own preset there.
 * @param mid The file, changed in place.
 * @param bankOffset The bank offset of the embedded sound bank.
 * @param soundBank The embedded sound bank.
 */
export function correctBankOffsetInternal(
    mid: BasicMIDI,
    bankOffset: number,
    soundBank: CallableSoundBank<MIDIPatchFull>
) {
    if (mid.tracks.length === 0) return;
    const { endsInGM, hasGMOn, hasToneMapInGM, voiceBeforeReset, deviceIDs } =
        scanSystems(mid);
    // GM turns the bank select reception off, so the embedded bank can't be reached there.
    // A file that ends in GM without a GM System On gets a GS reset at the start, for the players that start in GM.
    // So does a file with voice messages before its first reset, when it ends in GM or has a bank offset
    if (
        (endsInGM && !hasGMOn) ||
        (voiceBeforeReset && (endsInGM || bankOffset > 0))
    ) {
        // The first event is the track name for detection, don't break that. A name after tick 0 can't stay first
        const first = mid.tracks[0].events[0] as MIDIMessage | undefined;
        mid.tracks[0].addEvents(
            first?.statusByte === MIDIMessageTypes.trackName &&
                first.ticks === 0
                ? 1
                : 0,
            MIDIUtils.reset(0, "gs")
        );
    }

    // The file's own bank offset is taken off first.
    // The XG drum banks (120, 126 and 127) never move, like in the sound bank manager
    const getPreset: MIDIStateTrackerOptions["getPreset"] = (
        patch,
        system,
        channel10
    ) =>
        soundBank.getPreset(
            {
                ...patch,
                bankMSB: BankSelectHacks.subtractBankOffset(
                    patch.bankMSB,
                    mid.bankOffset
                )
            },
            system,
            channel10
        );

    const dumps = splitSelectingDumps(mid);
    const corrector = new BankCorrector(mid, {
        bankOffset,
        getPreset,
        // The correction clears the tone maps, so a part on one needs a corrected selection, which GM ignores
        replaceGM: bankOffset > 0 || endsInGM || hasToneMapInGM,
        heard: findHeardSelections(mid, getPreset),
        splitMessages: new Set(dumps.flatMap((d) => d.messages)),
        deviceIDs
    });
    mid.iterate((e, track, indexes) => {
        corrector.correct(e, track, indexes);
    });
    joinUntouchedDumps(mid, dumps);
    mid.flush();
}

/**
 * Finds out what the resets of a file mean for the correction, and the device IDs it uses.
 */
function scanSystems(mid: BasicMIDI) {
    const tracker = new MIDIStateTracker(mid);
    // A file ends in GM with a GM System On after the last GS, XG or GM2 reset, or with no reset at all
    let endsInGM = true;
    let hasGMOn = false;
    let hasReset = false;
    let voiceBeforeReset = false;
    // If a TONE MAP-0 NUMBER is in effect in GM. A GM System On keeps the map
    let hasToneMapInGM = false;
    let gsDeviceID: number | undefined;
    let xgDeviceID: number | undefined;
    mid.iterate((e, track) => {
        if (e.statusByte === MIDIMessageTypes.systemExclusive) {
            const data = e.data;
            if (data[0] === 0x41 && data[2] === 0x42) gsDeviceID ??= data[1];
            else if (
                data[0] === 0x43 &&
                data[2] === 0x4c &&
                (data[1] & 0xf0) === 0x10
            )
                xgDeviceID ??= data[1];
        }
        const { kind, sysExAction } = tracker.process(e, track);
        if (kind === "voice" && !hasReset) voiceBeforeReset = true;
        hasToneMapInGM ||=
            kind === "sysex" &&
            tracker.system === "gm" &&
            tracker.parts.some((part) => part.toneMap0 !== 0);
        if (!isSystemReset(sysExAction)) return;
        endsInGM = sysExAction === "gm";
        hasGMOn ||= endsInGM;
        hasReset = true;
    });
    return {
        endsInGM,
        hasGMOn,
        hasToneMapInGM,
        voiceBeforeReset,
        // The first ones the file uses
        deviceIDs: { gs: gsDeviceID ?? 0x10, xg: xgDeviceID ?? 0x10 }
    };
}

/**
 * Splits the bulk dumps (XG, or a GS packet) that select a bank, a program or a tone map into their parameter changes,
 * as only the bytes of those can be corrected.
 */
function splitSelectingDumps(mid: BasicMIDI) {
    const dumps = new Array<SplitDump>();
    for (const [trackNum, track] of mid.tracks.entries()) {
        for (let i = 0; i < track.events.length; i++) {
            const dump = track.events[i];
            if (dump.statusByte !== MIDIMessageTypes.systemExclusive) continue;
            const split = splitBulkDump(dump.data);
            if (!split) continue;
            const selects = MIDIUtils.analyzeSysEx(dump.data).some(
                (entry) =>
                    entry.type === "Program Change" ||
                    (entry.type === "Controller Change" &&
                        (entry.controller === MIDIControllers.bankSelect ||
                            entry.controller ===
                                MIDIControllers.bankSelectLSB)) ||
                    // The correction clears the tone map
                    (entry.type === "Channel MIDI Param" &&
                        entry.parameter === "toneMap0" &&
                        entry.value !== 0)
            );
            if (!selects) continue;
            const messages = split.map((m) =>
                MIDIMessage.systemExclusive(dump.ticks, m)
            );
            track.events[i] = messages[0];
            track.addEvents(i + 1, ...messages.slice(1));
            i += messages.length - 1;
            dumps.push({ trackNum, dump, messages });
        }
    }
    return dumps;
}

/**
 * Puts each split bulk dump back in one piece if its parameter changes are still together and none of them was edited.
 */
function joinUntouchedDumps(mid: BasicMIDI, dumps: readonly SplitDump[]) {
    for (const { trackNum, dump, messages } of dumps) {
        const track = mid.tracks[trackNum];
        const start = track.events.indexOf(messages[0]);
        const split = splitBulkDump(dump.data);
        const untouched =
            start !== -1 &&
            split !== undefined &&
            messages.every(
                (m, i) =>
                    track.events[start + i] === m &&
                    m.data.length === split[i].length &&
                    split[i].every((b, j) => m.data[j] === b)
            );
        if (!untouched) continue;
        for (let i = messages.length - 1; i > 0; i--)
            track.deleteEvent(start + i);
        track.events[start] = dump;
    }
}

/**
 * Finds the selections that a note plays, as only those get corrected.
 * @param mid The file.
 * @param getPreset The preset lookup, as the XG part mode depends on the drum flag the preset sets.
 * @returns Per part, which of its selections a note plays, counted from 1. The notes before the first one have 0.
 */
function findHeardSelections(
    mid: BasicMIDI,
    getPreset: MIDIStateTrackerOptions["getPreset"]
) {
    const partCount = mid.midiChannelCount;
    const heard = Array.from({ length: partCount }, () => new Set<number>());
    const selectionCounts = new Int32Array(partCount);
    const tracker = new MIDIStateTracker(mid, { getPreset });
    mid.iterate((e, track) => {
        const result = tracker.process(e, track);
        const selection = selectionOf(e, result);
        const selecting = selectingParts(selection, result, partCount);
        for (const p of selecting) selectionCounts[p]++;
        if (result.kind === "voice" && isNoteOn(e))
            for (const p of result.receivers) heard[p].add(selectionCounts[p]);
    });
    return heard;
}
