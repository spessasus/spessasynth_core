import {
    canInsertOnPort,
    PortTracker,
    portEvent
} from "../midi_tools/port_tracker";
import { placeForPart, type PartPlacer } from "../midi_tools/place_for_part";
import { IndexedByteArray } from "../../utils/indexed_array";
import { RIFFChunk } from "../../utils/riff_chunk";
import { getStringBytes } from "../../utils/byte_functions/string";
import { isNoteOn, MIDIMessage } from "../midi_message";
import { ConsoleColors } from "../../utils/other";
import { writeLittleEndianIndexed } from "../../utils/byte_functions/little_endian";
import * as BankSelectHacks from "../../utils/bank_select_hacks";
import { MIDIControllers, MIDIMessageTypes } from "../enums";
import type { BasicSoundBank } from "../../soundbank/basic_soundbank/basic_soundbank";
import type { RMIDInfoData, RMIDInfoFourCC, RMIDIWriteOptions } from "../types";
import type { BasicMIDI } from "../basic_midi";
import type { MIDISystem } from "../../soundbank/types";
import type { MIDIPatch } from "../../soundbank/basic_soundbank/midi_patch";
import * as MIDIPatchTools from "../../soundbank/basic_soundbank/midi_patch_tools";
import type * as AnalyzedMessage from "../midi_tools/analyzed_message";
import * as MIDIUtils from "../midi_tools/midi_utils";
import { splitXGBulkDump } from "../midi_tools/xg_bulk_dump";
import {
    gsPacketDataEnd,
    splitGSBulkDump
} from "../midi_tools/roland_bulk_dump";
import {
    MIDIStateTracker,
    type TrackerResult
} from "../midi_tools/state_tracker/midi_state_tracker";
import * as PartRules from "../midi_tools/state_tracker/part_rules";
import type { TrackedPart } from "../midi_tools/state_tracker/tracked_part";
import { selectedParameter } from "../midi_tools/state_tracker/controller_rules";
import { SpessaLog } from "../../utils/loggin";

const DEFAULT_COPYRIGHT = "Created using SpessaSynth";

/**
 * A bank select in the written file: a channel bank select or the bank byte of a part System Exclusive.
 * It reaches the parts that receive its channel or the part its entry addresses.
 * Every part it reached shares it, so an edit reaches them all.
 */
interface BankSource {
    readonly event: MIDIMessage;
    /**
     * The index of the bank byte in the event's data.
     */
    readonly index: number;
    /**
     * A program change used it. It is never edited again, as that program change would change too.
     */
    used: boolean;
}

interface Selection {
    msb: number;
    lsb: number;
    program: number;
}

/**
 * Inserts a bank select right before a program change.
 */
type BankInserter = (
    controller:
        | typeof MIDIControllers.bankSelect
        | typeof MIDIControllers.bankSelectLSB,
    value: number
) => void;

// A selection every byte of which a MIDI message can hold
const isSelectionByte = (s: Selection) =>
    PartRules.isDataByte(s.msb) &&
    PartRules.isDataByte(s.lsb) &&
    PartRules.isDataByte(s.program);

const sameSelection = (a: Selection, b: Selection) =>
    Object.is(a.msb, b.msb) &&
    Object.is(a.lsb, b.lsb) &&
    Object.is(a.program, b.program);

/**
 * The data byte of a part System Exclusive that holds a bank select or a program:
 * the XG MULTI PART bank select MSB, LSB and program (08 nn 01, 02 and 03),
 * the GS TONE NUMBER (40 1x 00, the bank MSB then the program) and the GS TONE MAP NUMBER (40 4x 00, the bank LSB).
 * @param data The message data, without the F0 byte.
 * @param kind The controller number of the bank select, or -1 for the program.
 * @returns The index of the byte, or undefined if the message has none.
 */
function partSysExByte(data: Uint8Array, kind: number) {
    if (
        data[0] === 0x43 &&
        (data[1] & 0xf0) === 0x10 &&
        data[2] === 0x4c &&
        data[3] === 0x08
    ) {
        const address =
            kind === MIDIControllers.bankSelect
                ? 0x01
                : kind === MIDIControllers.bankSelectLSB
                  ? 0x02
                  : 0x03;
        return data[5] === address ? 6 : undefined;
    }
    if (
        data[0] === 0x41 &&
        data[2] === 0x42 &&
        data[3] === 0x12 &&
        (data[4] === 0x40 || data[4] === 0x50) &&
        data[6] === 0x00
    ) {
        const block = data[5] & 0xf0;
        if (block === 0x40)
            return kind === MIDIControllers.bankSelectLSB ? 7 : undefined;
        if (block !== 0x10) return undefined;
        if (kind === MIDIControllers.bankSelect) return 7;
        // The program is there when the message has two data bytes (the analyzer counts the F7 too)
        if (kind === -1 && data.length >= 11) return 8;
    }
    return undefined;
}

/**
 * Splits an XG bulk dump or a GS bulk dump packet into the parameter changes it stands for.
 * The parameter changes of a GS packet with a wrong checksum get checksums that are off by the same amount.
 * @param data The message, without F0.
 * @returns The parameter changes, or undefined if the message is not a dump that can be split.
 */
function splitBulkDump(data: Uint8Array) {
    if (data[0] === 0x43 && (data[1] & 0xf0) === 0x00 && data[2] === 0x4c)
        return splitXGBulkDump(data);
    if (data[0] !== 0x41 || data[2] !== 0x42 || data[3] !== 0x12)
        return undefined;
    const split = splitGSBulkDump(data);
    const checksum = gsPacketDataEnd(data);
    if (!split || checksum === undefined) return split;
    // A device drops a packet with a wrong checksum, and it must drop its parameter changes too.
    // The synth checks no checksum, so it plays them either way
    let error = 0;
    for (let i = 4; i <= checksum; i++) error += data[i];
    error &= 0x7f;
    if (error !== 0)
        for (const message of split)
            message[message.length - 2] =
                (message[message.length - 2] + error) & 0x7f;
    return split;
}

/**
 * If a data entry applies the selected NRPN on a tracked part (the shared NRPN data entry rule).
 * @param part The part of the source or the output tracker.
 * @param system The system of that tracker.
 */
function appliesNRPN(part: TrackedPart, system: MIDISystem) {
    return (
        !part.isRegistered &&
        PartRules.acceptsNRPNDataEntry(
            system,
            selectedParameter(part.controllers, false)
        )
    );
}

/**
 * Writes a bank, program or tone map byte. A Roland message with a valid checksum gets it updated.
 * @param event The event.
 * @param index The index of the byte in the data.
 * @param value The new value.
 */
function writeByte(event: MIDIMessage, index: number, value: number) {
    const data = event.data;
    // Nothing changes, so the message stays as the file has it (also a wrong checksum)
    if (data[index] === value) return;
    const isRoland =
        event.statusByte === MIDIMessageTypes.systemExclusive &&
        data[0] === 0x41;
    // The checksum is the byte before the first F7 after the data (a file can end with more than one F7),
    // It covers the address and the data
    let end = data.indexOf(0xf7, index + 1);
    if (end === -1) end = data.length;
    let valid = false;
    if (isRoland) {
        let sum = 0;
        for (let i = 4; i < end - 1; i++) sum += data[i];
        valid = data[end - 1] === ((128 - (sum % 128)) & 0x7f);
    }
    data[index] = value;
    // A message whose checksum was wrong stays wrong, the device ignores it
    if (!valid) return;
    let sum = 0;
    for (let i = 4; i < end - 1; i++) sum += data[i];
    data[end - 1] = (128 - (sum % 128)) & 0x7f;
}

/**
 * The part System Exclusives that select a patch on one part, addressed from a device port like the file's own:
 * the XG bank select MSB, LSB and program (XG and GM2), or the GS tone map number (the bank LSB)
 * and tone number (the bank MSB and program).
 * @param system The MIDI system.
 * @param part The part.
 * @param port The device port the messages are sent on.
 * @param ticks The tick time.
 * @param target The selection.
 * @param withLSB If the bank LSB has to be set too.
 * @param deviceID The device ID of the messages, the one the file uses for that system.
 * @returns The messages, or undefined if the part can't be addressed from the port.
 */
function partSelectionSysEx(
    system: MIDISystem,
    part: number,
    port: number,
    ticks: number,
    target: Selection,
    withLSB: boolean,
    deviceID: number
) {
    const events = new Array<MIDIMessage>();
    if (BankSelectHacks.isSystemXG(system)) {
        const number = part - PartRules.xgGroupBase(port);
        if (port < 0 || number < 0 || number > 0x3f) return undefined;
        const message = (address: number, value: number) => {
            const event = MIDIUtils.xgMessage(
                ticks,
                0x08,
                number,
                address,
                [value],
                deviceID
            );
            events.push(event);
        };
        message(0x01, target.msb);
        if (withLSB) message(0x02, target.lsb);
        message(0x03, target.program);
        return events;
    }
    const block = MIDIUtils.gsBlockFor(part, port);
    if (block === -1) return undefined;
    const gsPart = MIDIUtils.channelToGSPart(part);
    if (withLSB) {
        const event = MIDIUtils.gsMessage(
            ticks,
            block,
            0x40 | gsPart,
            0x00,
            [target.lsb],
            deviceID
        );
        events.push(event);
    }
    const event = MIDIUtils.gsMessage(
        ticks,
        block,
        0x10 | gsPart,
        0x00,
        [target.msb, target.program],
        deviceID
    );
    events.push(event);
    return events;
}

/**
 * The parts an event makes select a preset, and if it is a reset (every part) or a part mode change.
 * A program change is corrected in place, the others are selection points: the synthesizer selects
 * the preset there, so the corrected selection can follow right after.
 * @param e The event.
 * @param result What the tracker found out about it.
 */
function selectionOf(e: MIDIMessage, result: TrackerResult) {
    if (
        result.kind === "sysex" &&
        result.sysExAction !== "apply" &&
        result.sysExAction !== "ignore"
    )
        return "reset";
    if (result.partModeParts.length > 0) return "partMode";
    if (
        (result.kind === "voice" &&
            (e.statusByte & 0xf0) === MIDIMessageTypes.programChange) ||
        result.analyzed.some((entry) => entry.type === "Program Change")
    )
        return "program";
    return undefined;
}

/**
 * Corrects the bank selects and programs for the embedded sound bank at the bank offset.
 * See https://github.com/spessasus/sf2-rmidi-specification#readme
 * Also fixes presets that don't exist, since MIDI Player 6 doesn't seem to fall back to bank 0.
 *
 * Two trackers follow the file (see {@link MIDIStateTracker}): one over the source as it was written, which decides
 * the preset every part plays, and one over the written stream in output order, which tells what the written file
 * selects. The source tracker processes each event before it is edited, the output tracker gets each event
 * after it is edited, inserted events included.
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
 * every GM System On becomes a GS reset (at offset 0 only in a file that ends in GM). The source tracker still
 * follows the file in GM there, and every part gets the preset GM picked, selected with a bank in the written file.
 * The bank selects GM ignored are read in the written file, so they are corrected like any other.
 * An NRPN data entry that GM ignored in the source but the written file would read is removed.
 * GS and XG System Exclusives are received in GM too, so they stay.
 *
 * Limits, where the right preset and the rest of the part's state can't both be kept:
 * - A selection that nothing can carry waits, and the part can play the wrong preset until an event that reaches it
 *   can carry it. The two cases (a track with notes and no MIDI Port event, a GS part on a device port no named
 *   port names) are described at `placeForPart`.
 * - A layer in a GM span that becomes GS can't keep both parts right when one part needs a data entry as an RPN
 *   and another would read it as an NRPN only in the written file. The data entry stays and the second part reads
 *   it as an NRPN, as no channel message reaches only one part of a layer.
 * - A part in a GM span that stays GM (a bank offset of 0 in a file that doesn't end in GM) keeps the file's
 *   selection, GM ignores the bank selects a correction would need.
 * - A GS drum part on the SC-55 map (bank LSB 1) gets the sound bank's kit, usually on LSB 0, so its drum pitch
 *   edits move in half semitones instead of semitones.
 * - An XG melodic part on a drum kit bank (like the SFX kit bank 126) keeps that bank when the sound bank
 *   has no such kit, so it stays in its drum setup. A player's main bank will most likely play its own preset there.
 * @param mid The file, changed in place.
 * @param bankOffset The bank offset of the embedded sound bank.
 * @param soundBank The embedded sound bank.
 */
function correctBankOffsetInternal(
    mid: BasicMIDI,
    bankOffset: number,
    soundBank: BasicSoundBank
) {
    if (mid.tracks.length === 0) return;
    // GM turns the bank select reception off, so the embedded bank can't be reached there. In a file that ends in GM
    // (a GM System On after the last GS, XG or GM2 reset, or no reset at all), and in every file with a bank offset,
    // Each GM System On becomes a GS reset. A file that ends in GM without a GM System On gets a GS reset at the start
    // Too, for the players that start in GM, and so does a file with voice messages before its first reset when it
    // Ends in GM (at any offset) or has a bank offset
    const scan = new MIDIStateTracker(mid);
    let endsInGM = true;
    let hasGMOn = false;
    let hasReset = false;
    let voiceBeforeReset = false;
    // The device IDs of the part messages that go in: the first ones the file uses, 0x10 otherwise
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
        const { kind, sysExAction: action } = scan.process(e, track);
        if (kind === "voice" && !hasReset) voiceBeforeReset = true;
        if (action === undefined || action === "apply" || action === "ignore")
            return;
        endsInGM = action === "gm";
        hasGMOn ||= endsInGM;
        hasReset = true;
    });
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
    const replaceGM = bankOffset > 0 || endsInGM;
    const partCount = mid.midiChannelCount;

    // The file's own bank offset is taken off first. The XG drum banks (120 and 127) never move,
    // Like in the sound bank manager
    const getPreset = (
        patch: Readonly<MIDIPatch>,
        system: MIDISystem,
        channel10: boolean
    ) =>
        soundBank.getPreset(
            {
                ...patch,
                bankMSB: BankSelectHacks.subtractBankOffset(
                    patch.bankMSB,
                    mid.bankOffset,
                    true
                )
            },
            system,
            channel10
        );

    // The parts a program change event selects for
    const programPartsOf = (result: TrackerResult) => {
        if (result.kind === "voice") return result.receivers;
        const parts = new Array<number>();
        for (const entry of result.analyzed)
            if (
                entry.type === "Program Change" &&
                entry.part >= 0 &&
                entry.part < partCount
            )
                parts.push(entry.part);
        return parts;
    };

    // The writer corrects bytes in the XG parameter change and GS data set layouts only.
    // Before both walks, a dump (XG, or a GS packet) that selects a bank, a program or a tone map becomes its
    // Parameter changes.
    // Both walks then count the same selections. A dump the walk didn't touch goes back in one piece after it.
    // Its parameter changes never become channel messages, only a bank or program correction changes them
    const splitMessages = new Set<MIDIMessage>();
    const splitDumps = new Array<{
        trackNum: number;
        dump: MIDIMessage;
        messages: MIDIMessage[];
    }>();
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
                    // The writer clears the tone map (see below)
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
            splitDumps.push({ trackNum, dump, messages });
            for (const m of messages) splitMessages.add(m);
        }
    }

    // Which selections a note plays: every selection raises the part's selection count, a note on records it.
    // Only a selection a note plays gets corrected
    const heard = new Set<number>();
    {
        const selectionCounts = new Int32Array(partCount);
        // The same preset lookup as the main walk: the XG part mode depends on the drum flag the preset sets
        const notes = new MIDIStateTracker(mid, { getPreset });
        mid.iterate((e, track) => {
            const result = notes.process(e, track);
            const selection = selectionOf(e, result);
            switch (selection) {
                case "reset": {
                    for (let p = 0; p < partCount; p++) selectionCounts[p]++;
                    break;
                }
                case "partMode": {
                    for (const p of result.partModeParts) selectionCounts[p]++;
                    break;
                }
                case "program": {
                    for (const p of programPartsOf(result))
                        selectionCounts[p]++;
                    break;
                }
                // No default
            }
            if (result.kind === "voice" && isNoteOn(e))
                for (const p of result.receivers)
                    heard.add(selectionCounts[p] * partCount + p);
        });
    }
    // The main walk raises the selection counts the same way
    const selectionCounts = new Int32Array(partCount);

    // The source as written
    const tracker = new MIDIStateTracker(mid, { getPreset });
    // The written stream, every event in output order. It selects nothing itself, the sources are its bank bytes
    const outputPorts = new PortTracker(mid);
    const output = new MIDIStateTracker(mid, { ports: outputPorts });
    // The events that set each part's bank MSB and LSB in the written stream, undefined when the rules set them
    const msbSources = new Array<BankSource | undefined>(partCount);
    const lsbSources = new Array<BankSource | undefined>(partCount);
    // The corrected selection of a part, waiting for a place
    const pending = new Array<Selection | undefined>(partCount);

    // The system the written file is in
    const outputSystem = () =>
        replaceGM && tracker.system === "gm" ? "gs" : tracker.system;

    // Each preset (or part) is warned about once per kind of warning
    const warned = new Map<unknown, Set<string>>();
    const warnOnce = (key: unknown, kind: string, message: string) => {
        let kinds = warned.get(key);
        if (!kinds) {
            kinds = new Set<string>();
            warned.set(key, kinds);
        }
        if (kinds.has(kind)) return;
        kinds.add(kind);
        SpessaLog.warn(message);
    };

    /**
     * Feeds an event of the written stream to the output tracker and follows its bank selects.
     * @param event The event as written.
     * @param track Its track.
     */
    const feed = (event: MIDIMessage, track: number) => {
        const result = output.process(event, track);
        if (selectionOf(event, result) === "reset") {
            msbSources.fill(undefined);
            lsbSources.fill(undefined);
            return;
        }
        const system = output.system;
        // A part mode sets the bank by the rules, the XG part mode keeps the LSB
        for (const p of result.partModeParts) {
            msbSources[p] = undefined;
            if (!BankSelectHacks.isSystemXG(system)) lsbSources[p] = undefined;
        }
        if (
            result.kind === "voice" &&
            (event.statusByte & 0xf0) === MIDIMessageTypes.controllerChange
        ) {
            const [controller, value] = event.data;
            let source: BankSource | undefined;
            for (const p of result.receivers) {
                // A bank select the part refuses changes nothing
                if (
                    controller === MIDIControllers.bankSelect &&
                    PartRules.acceptsBankMSB(false, system, p, value)
                ) {
                    source ??= { event, index: 1, used: false };
                    msbSources[p] = source;
                } else if (
                    controller === MIDIControllers.bankSelectLSB &&
                    PartRules.acceptsBankLSB(false, system)
                ) {
                    source ??= { event, index: 1, used: false };
                    lsbSources[p] = source;
                }
            }
            return;
        }
        if (result.kind !== "sysex" || result.sysExAction !== "apply") return;
        for (const entry of result.analyzed) {
            if (
                entry.type !== "Controller Change" ||
                entry.part < 0 ||
                entry.part >= partCount
            )
                continue;
            const p = entry.part;
            const isMSB = entry.controller === MIDIControllers.bankSelect;
            if (
                isMSB
                    ? !PartRules.acceptsBankMSB(true, system, p, entry.value)
                    : entry.controller !== MIDIControllers.bankSelectLSB ||
                      !PartRules.acceptsBankLSB(true, system)
            )
                continue;
            const sources = isMSB ? msbSources : lsbSources;
            const byte = partSysExByte(event.data, entry.controller);
            // The same byte keeps its handle (a program change of the same message may have used it)
            const current = sources[p];
            sources[p] =
                byte === undefined
                    ? undefined
                    : current?.event === event && current.index === byte
                      ? current
                      : { event, index: byte, used: false };
        }
    };

    // The bank select the written file holds for a part
    const registerOf = (p: number, key: "msb" | "lsb") =>
        key === "msb"
            ? output.parts[p].patch.bankMSB
            : output.parts[p].patch.bankLSB;

    /**
     * What the written file should select on a part: the preset the source tracker picked, at the bank offset.
     * The presets are shifted like the sound bank manager does it, XG drum banks (120 and 127) stay.
     * In a GM span that becomes GS it is the preset GM picked, which the GS file then selects with a bank.
     * @param part The part.
     * @param keepMSB The bank MSB to keep when the bank stays.
     * @param keepLSB The bank LSB to keep when the bank stays.
     * @returns The selection, or undefined when the file's selection stays.
     */
    const targetOf = (part: number, keepMSB: number, keepLSB: number) => {
        const { preset, userDrumSet, patch } = tracker.parts[part];
        // A GM span that stays GM in the written file ignores channel bank selects, so the selection stays
        // (see the limits), a user drum set is not in the sound bank, and without a preset nothing plays
        if (output.system === "gm" || !preset || userDrumSet >= 0)
            return undefined;
        const system = outputSystem();
        // XG drums that fell back to a GM/GS kit: the drum bank stays, so the part still asks for drums
        if (preset.isGMGSDrum && BankSelectHacks.isSystemXG(system)) {
            warnOnce(
                preset,
                "drum fallback",
                `An XG or GM2 drum request falls back to the GM/GS kit ${MIDIPatchTools.toMIDIString(preset)}. ` +
                    "The request stays, so the player's main bank kit will most likely play instead of the embedded one."
            );
            const target = {
                msb: keepMSB,
                lsb: keepLSB,
                program: preset.program
            };
            return isSelectionByte(target) ? target : undefined;
        }
        const msb = BankSelectHacks.addBankOffset(
            preset.bankMSB,
            bankOffset,
            true
        );
        // The protected XG drum part refuses a melodic bank, the file's selection stays
        if (!PartRules.acceptsBankMSB(false, system, part, msb))
            return undefined;
        // XG chooses the drum setup by the bank alone: a bank of another kind would move the part
        // Into or out of its drum setup
        if (
            BankSelectHacks.isSystemXG(system) &&
            BankSelectHacks.selectsXGDrumKit(msb) !==
                BankSelectHacks.selectsXGDrumKit(patch.bankMSB)
        ) {
            warnOnce(
                preset,
                "drum setup",
                `The preset ${MIDIPatchTools.toMIDIString(preset)} needs bank ${msb} at offset ${bankOffset}, ` +
                    `which changes the XG drum setup of bank ${patch.bankMSB}. The file's bank stays, it may not play.`
            );
            return undefined;
        }
        // The sound bank manager leaves such a preset out, or a player reads the bank as a drum bank
        if (
            !preset.isGMGSDrum &&
            bankOffset > 0 &&
            !BankSelectHacks.isXGDrum(preset.bankMSB) &&
            (preset.bankMSB + bankOffset > 127 ||
                msb === 120 ||
                msb === 126 ||
                msb === 127)
        )
            warnOnce(
                preset,
                "drum bank",
                `The melodic preset ${MIDIPatchTools.toMIDIString(preset)} lands on bank ${msb} at offset ${bankOffset}` +
                    `${preset.bankMSB + bankOffset > 127 ? " (clamped)" : ", a drum bank"}, it may not play.`
            );
        const target = { msb, lsb: preset.bankLSB, program: preset.program };
        if (!isSelectionByte(target)) {
            warnOnce(
                preset,
                "data byte",
                `The preset ${MIDIPatchTools.toMIDIString(preset)} can't be selected with MIDI messages, it stays as the file has it.`
            );
            return undefined;
        }
        return target;
    };

    /**
     * The messages that select a patch on the parts a channel reaches:
     * a bank select MSB and LSB where the parts need them, then a program change.
     * @param parts The parts the channel reaches.
     * @param target The selection.
     * @param channel The channel (0-15).
     * @param ticks The tick time.
     */
    const channelSelection = (
        parts: readonly number[],
        target: Selection,
        channel: number,
        ticks: number
    ) => {
        const events = new Array<MIDIMessage>();
        if (parts.some((p) => registerOf(p, "msb") !== target.msb))
            events.push(
                MIDIMessage.controllerChange(
                    ticks,
                    channel,
                    MIDIControllers.bankSelect,
                    target.msb
                )
            );
        if (parts.some((p) => registerOf(p, "lsb") !== target.lsb))
            events.push(
                MIDIMessage.controllerChange(
                    ticks,
                    channel,
                    MIDIControllers.bankSelectLSB,
                    target.lsb
                )
            );
        events.push(MIDIMessage.programChange(ticks, channel, target.program));
        return events;
    };

    // Logs a selection that went in
    const logSelection = (parts: readonly number[], target: Selection) => {
        SpessaLog.info(
            `%cAdded a selection for parts ${parts.join(", ")}: ${target.msb}:${target.lsb}:${target.program}`,
            ConsoleColors.info
        );
    };

    /**
     * The part System Exclusives that select a patch on a part (see {@link partSelectionSysEx}).
     * @param part The part.
     * @param target The selection.
     * @param ticks The tick time.
     * @param port The device port of the track the messages go on.
     * @returns The messages, or undefined if the part can't be addressed from the port.
     */
    const sysExSelection = (
        part: number,
        target: Selection,
        ticks: number,
        port: number
    ) => {
        const isXG = BankSelectHacks.isSystemXG(outputSystem());
        return partSelectionSysEx(
            outputSystem(),
            part,
            port,
            ticks,
            target,
            registerOf(part, "lsb") !== target.lsb,
            isXG ? (xgDeviceID ?? 0x10) : (gsDeviceID ?? 0x10)
        );
    };

    /**
     * Corrects a program change for the parts it reaches, after the source tracker processed it
     * and before the output tracker gets it.
     * When the parts need different selections, the file's bank and program stay and each part that then plays
     * the wrong preset gets its own selection right after the program change.
     * @param parts The parts.
     * @param fileProgram The program the file selects.
     * @param program The program byte, undefined if it can't change.
     * @param registers The bank selects of the parts when the program change applies them.
     * @param insertBank Puts a bank select right before the program change.
     * @param layered Gets the selections of the layered parts. They go in right after the program change,
     * once the output tracker has it. Undefined for the program change of a System Exclusive.
     */
    const programChange = (
        parts: readonly number[],
        fileProgram: number,
        program: { event: MIDIMessage; index: number } | undefined,
        registers: (p: number, key: "msb" | "lsb") => number,
        insertBank: BankInserter,
        layered?: { part: number; target: Selection }[]
    ) => {
        const targets = new Array<Selection>();
        let agree = true;
        for (const p of parts) {
            const msb = registers(p, "msb");
            const lsb = registers(p, "lsb");
            const t = targetOf(p, msb, lsb) ?? {
                msb,
                lsb,
                program: fileProgram
            };
            if (targets.length > 0 && !sameSelection(targets[0], t))
                agree = false;
            targets.push(t);
        }
        const target = targets.at(0);
        if (!target) return;
        if (agree && !program && target.program !== fileProgram) agree = false;
        if (agree && !isSelectionByte(target)) agree = false;
        if (agree) {
            if (program)
                writeByte(program.event, program.index, target.program);
            for (const key of ["msb", "lsb"] as const) {
                const value = target[key];
                if (parts.every((p) => registers(p, key) === value)) continue;
                const sources = parts.map((p) =>
                    key === "msb" ? msbSources[p] : lsbSources[p]
                );
                const first = sources[0];
                // The bank select can take the value when no program change used it yet
                // And it is the bank select of these parts and of no other part, which would change with it
                const holders = (key === "msb" ? msbSources : lsbSources)
                    .map((s, p) => (s === first ? p : -1))
                    .filter((p) => p >= 0);
                if (
                    first &&
                    !first.used &&
                    sources.every((s) => s === first) &&
                    holders.every((p) => parts.includes(p))
                ) {
                    // The output tracker got it with the old value, which no program change used yet,
                    // So only the bank registers of the parts that have it change
                    writeByte(first.event, first.index, value);
                    for (let p = 0; p < partCount; p++) {
                        if (
                            (key === "msb" ? msbSources : lsbSources)[p] !==
                            first
                        )
                            continue;
                        if (key === "msb")
                            output.parts[p].patch.bankMSB = value;
                        else output.parts[p].patch.bankLSB = value;
                    }
                    continue;
                }
                insertBank(
                    key === "msb"
                        ? MIDIControllers.bankSelect
                        : MIDIControllers.bankSelectLSB,
                    value
                );
            }
        }
        // The program change uses the bank selects, they are never edited again
        useSources(parts);
        if (agree) return;
        if (!layered) {
            SpessaLog.warn(
                `The program change of parts ${parts.join(", ")} can't be corrected, it stays as it is.`
            );
            return;
        }
        SpessaLog.info(
            `%cThe parts ${parts.join(", ")} need different banks for one program change, each gets its own selection after it.`,
            ConsoleColors.info
        );
        for (const [i, p] of parts.entries()) {
            const t = targets[i];
            const plays = {
                msb: registers(p, "msb"),
                lsb: registers(p, "lsb"),
                program: fileProgram
            };
            if (sameSelection(t, plays) || !isSelectionByte(t)) continue;
            layered.push({ part: p, target: t });
        }
    };

    // The walk's event indexes of the current event's callback, the placer moves them with each insert
    let walkIndexes: number[] = [];

    /**
     * Inserts events into the walk's current track, around its current event, and feeds them to the output tracker.
     * The walk's index of the track moves past each one, so the walk skips them: it stays on the current event
     * for an insert before it, or moves to the last event put in after it.
     * The index is where the first event goes: the index of the current event (right before it),
     * or the next one (right after it and after what went in after it already).
     * @param trackNum The current track.
     * @param index Where the first event goes.
     * @param events The events.
     * @param port The port the events are for when they are wrapped in MIDI Port events.
     */
    const insertAt = (
        trackNum: number,
        index: number,
        events: MIDIMessage[],
        port?: number
    ) => {
        for (const event of events) {
            // A joined wrap goes in place of its old restore, which the output tracker already has,
            // So the track goes back to the wrapped port there. A port event changes nothing else
            if (port !== undefined && outputPorts.port(trackNum) !== port)
                feed(portEvent(event.ticks, port), trackNum);
            mid.tracks[trackNum].addEvents(index++, event);
            walkIndexes[trackNum]++;
            feed(event, trackNum);
        }
    };

    // The placement of a part's messages, shared with the MIDI editor. It also keeps the last wrap of MIDI Port
    // Events the walk put in, so the next one for the same port can join it
    const placer: PartPlacer = {
        midi: mid,
        output,
        ports: outputPorts,
        insert: insertAt,
        remove: (trackNum, index) => {
            // Only the restore of the last wrap, right before the insert, which the walk has passed
            mid.tracks[trackNum].deleteEvent(index);
            walkIndexes[trackNum]--;
        },
        lastWrap: undefined,
        canWrap: (trackNum) => canInsertOnPort(mid.tracks[trackNum].events)
    };

    /**
     * Puts a part's selection into the walk's current track, right before or right after the current event.
     * See {@link placeForPart} for how and for the limits.
     * @param part The part.
     * @param target The selection.
     * @param trackNum The current track.
     * @param ticks The tick time of the current event.
     * @param after If the selection goes right after the current event, which the output tracker has then.
     * @returns False if nothing can carry the selection there, it has to wait for a later event.
     */
    const placeSelection = (
        part: number,
        target: Selection,
        trackNum: number,
        ticks: number,
        after: boolean
    ) => {
        const placed = placeForPart(
            placer,
            part,
            {
                channel: (channel, t) =>
                    channelSelection([part], target, channel, t),
                sysEx: (devicePort, t) =>
                    sysExSelection(part, target, t, devicePort)
            },
            trackNum,
            walkIndexes[trackNum] + (after ? 1 : 0),
            ticks
        );
        if (placed) logSelection([part], target);
        return placed;
    };

    // Marks the bank selects the parts' program changes rely on as used
    const useSources = (parts: readonly number[]) => {
        for (const p of parts) {
            const msb = msbSources[p];
            const lsb = lsbSources[p];
            if (msb) msb.used = true;
            if (lsb) lsb.used = true;
        }
    };

    mid.iterate((e, trackNum, eventIndexes) => {
        walkIndexes = eventIndexes;
        const track = mid.tracks[trackNum];
        const devicePort = tracker.devicePort(trackNum);
        // Puts events right before the current one in the written stream, which then stays the current one
        const insertBefore = (events: MIDIMessage[]) => {
            insertAt(trackNum, eventIndexes[trackNum], events);
        };

        const result = tracker.process(e, trackNum);
        // In a GM span that becomes GS the written file reads the NRPN data entries GM ignored.
        // The source tracker already processed the data entry, which changes nothing there, and the output tracker
        // Gets it later. A data entry that the receiving parts ignore in the source and one of them would read as an
        // NRPN only in the written file goes, so the file sounds the same. A data entry a part needs as an RPN stays,
        // And the other parts then read it as an NRPN (see the limits).
        // The bank selects GM ignored are corrected below instead
        if (
            result.kind === "voice" &&
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
            (e.data[0] === MIDIControllers.dataEntryMSB ||
                e.data[0] === MIDIControllers.dataEntryLSB) &&
            result.receivers.some(
                (p) =>
                    appliesNRPN(output.parts[p], output.system) &&
                    !appliesNRPN(tracker.parts[p], tracker.system)
            ) &&
            result.receivers.every((p) => {
                const part = tracker.parts[p];
                // The null RPN is the default selection, a part with it ignores a data entry
                const needsRPN =
                    part.isRegistered &&
                    selectedParameter(part.controllers, true) !== 0x3f_ff;
                return !needsRPN && !appliesNRPN(part, tracker.system);
            })
        ) {
            // The deleted data entry MSB also stays out of the written file's controller table, so a later lone
            // CC 38 under an RPN (after a GS reset) combines with another MSB than in the source.
            // We keep it that way because that sequence is rare
            track.deleteEvent(eventIndexes[trackNum]);
            eventIndexes[trackNum]--;
            SpessaLog.info(
                "%cRemoved an NRPN data entry GM ignored in a GM span that becomes GS.",
                ConsoleColors.info
            );
            return;
        }

        const selection = selectionOf(e, result);
        // The parts this event selects for, a pending selection of theirs is replaced
        const reselected =
            selection === "reset"
                ? undefined
                : selection === "partMode"
                  ? result.partModeParts
                  : selection === "program"
                    ? programPartsOf(result)
                    : [];
        if (selection === "reset") pending.fill(undefined);
        const cleared = reselected ?? [];
        for (const p of cleared) pending[p] = undefined;

        // A pending selection goes right before the first event that reaches its part:
        // By channel when the event's channel reaches only pending parts that need the same selection,
        // Otherwise each part on its own like at the selection point
        const reached =
            result.kind === "voice" ? result.receivers : result.parts;
        const waiting = reached.filter((p) => pending[p] !== undefined);
        if (waiting.length > 0) {
            const first = pending[waiting[0]]!;
            if (
                result.kind === "voice" &&
                waiting.length === reached.length &&
                waiting.every((p) => sameSelection(pending[p]!, first))
            ) {
                insertBefore(
                    channelSelection(
                        waiting,
                        first,
                        e.statusByte & 0x0f,
                        e.ticks
                    )
                );
                logSelection(waiting, first);
                useSources(waiting);
                for (const p of waiting) pending[p] = undefined;
            } else {
                for (const p of waiting) {
                    // The output tracker doesn't have the event yet, so a System Exclusive that moves the part
                    // With Rx is not applied there. A part nothing can carry here keeps waiting for another event
                    if (
                        placeSelection(p, pending[p]!, trackNum, e.ticks, false)
                    ) {
                        useSources([p]);
                        pending[p] = undefined;
                    } else
                        warnOnce(
                            p,
                            "late selection",
                            `Part ${p} can't get its selection before an event from port ${devicePort} that reaches it, ` +
                                "it waits for another event, and the part may play the wrong preset until then."
                        );
                }
            }
        }

        // The selections of the parts a layered program change can't select right, they go in right after it
        const layered = new Array<{ part: number; target: Selection }>();
        if (result.kind === "voice" && selection === "program") {
            const channel = e.statusByte & 0x0f;
            programChange(
                result.receivers,
                e.data[0],
                { event: e, index: 0 },
                registerOf,
                (controller, value) => {
                    const event = MIDIMessage.controllerChange(
                        e.ticks,
                        channel,
                        controller,
                        value
                    );
                    insertBefore([event]);
                },
                layered
            );
        } else if (
            result.kind === "sysex" &&
            result.sysExAction === "gm" &&
            replaceGM
        ) {
            track.events[eventIndexes[trackNum]] = MIDIUtils.reset(
                e.ticks,
                "gs"
            );
            SpessaLog.info(
                "%cReplaced a GM System On with a GS reset.",
                ConsoleColors.info
            );
        } else if (
            result.kind === "sysex" &&
            result.sysExAction === "apply" &&
            sysExEntries(e, trackNum, eventIndexes, result.analyzed)
        ) {
            if (selection === "program")
                for (const p of programPartsOf(result)) selectionCounts[p]++;
            return;
        }

        feed(track.events[eventIndexes[trackNum]], trackNum);
        // A part nothing can carry here waits for an event that reaches it
        for (const { part, target } of layered)
            if (!placeSelection(part, target, trackNum, e.ticks, true))
                pending[part] = target;
        // The program change of the selection point already ran, so a corrected selection right after it
        // Changes nothing but the preset
        if (selection === "reset" || selection === "partMode") {
            const parts =
                selection === "reset"
                    ? tracker.parts.map((_, p) => p)
                    : result.partModeParts;
            // The reset kept the TONE MAP-0 NUMBER of a GM section, which would pick another map for bank LSB 0
            const hadToneMap = new Set<number>();
            if (selection === "reset") {
                for (let p = 0; p < partCount; p++) {
                    selectionCounts[p]++;
                    if (
                        output.system !== "gs" ||
                        output.parts[p].activeToneMap === 0
                    )
                        continue;
                    hadToneMap.add(p);
                    const clearMap = (port: number, ticks: number) =>
                        MIDIUtils.gsBlockFor(p, port) === -1
                            ? undefined
                            : MIDIUtils.fromAnalyzedMessage(
                                  {
                                      type: "Channel MIDI Param",
                                      part: p,
                                      parameter: "toneMap0",
                                      value: 0
                                  },
                                  {
                                      ticks,
                                      preferredSystem: "gs",
                                      port,
                                      deviceID: gsDeviceID
                                  }
                              );
                    if (
                        !placeForPart(
                            placer,
                            p,
                            { sysEx: clearMap },
                            trackNum,
                            walkIndexes[trackNum] + 1,
                            e.ticks
                        )
                    )
                        warnOnce(
                            p,
                            "tone map",
                            `Part ${p} keeps the tone map of the GM section, it may play the wrong preset.`
                        );
                }
            }
            for (const p of parts) {
                if (selection === "partMode") selectionCounts[p]++;
                if (!heard.has(selectionCounts[p] * partCount + p)) continue;
                // What the written file plays on the part, right after it selected a preset
                const { bankMSB, bankLSB, program } = output.parts[p].patch;
                const selected = { msb: bankMSB, lsb: bankLSB, program };
                const target = targetOf(p, selected.msb, selected.lsb);
                // The program of the reset plays the old map until the next program change
                if (
                    !target ||
                    (sameSelection(target, selected) && !hadToneMap.has(p))
                )
                    continue;
                // Otherwise the selection waits for the first event that reaches the part
                if (!placeSelection(p, target, trackNum, e.ticks, true))
                    pending[p] = target;
            }
        } else if (selection === "program") {
            for (const p of programPartsOf(result)) selectionCounts[p]++;
        }
        // The selections that went in after the event are used by their program changes:
        // The selections of the layered parts after a program change, and the selections after a selection point
        if (selection === "program") useSources(programPartsOf(result));
        else if (selection === "reset" || selection === "partMode")
            useSources(
                selection === "reset"
                    ? tracker.parts.map((_, p) => p)
                    : result.partModeParts
            );
    });

    // A dump whose parameter changes are still together, none of them edited, goes back in one piece
    for (const { trackNum, dump, messages } of splitDumps) {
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

    mid.flush();

    /**
     * Handles an applied System Exclusive: replaced by channel messages, or kept with its bank, program and tone map
     * bytes corrected.
     * @returns True if it was replaced (and the walk goes on after the channel messages).
     */
    function sysExEntries(
        e: MIDIMessage,
        trackNum: number,
        eventIndexes: number[],
        analyzed: readonly AnalyzedMessage.SysEx[]
    ) {
        const track = mid.tracks[trackNum];
        // The message becomes channel messages when every entry has an equivalent one on a channel of this track's
        // Port that reaches only the entry's part. Otherwise it stays, its bank and program bytes corrected.
        // The analyzer gives several part entries only for the GS TONE NUMBER, which has both on one part
        const offset = outputPorts.offset(trackNum);
        const replaced = new Array<
            Extract<
                | AnalyzedMessage.ControllerChange
                | AnalyzedMessage.ProgramChange,
                AnalyzedMessage.PartAddress
            >
        >();
        const channels = new Array<number>();
        for (const entry of analyzed) {
            if (
                offset === undefined ||
                splitMessages.has(e) ||
                // A bank select becomes a channel message only outside GM, which ignores the channel message
                !PartRules.hasEquivalentChannelForm(entry, outputSystem())
            )
                break;
            // The output tracker doesn't have the message yet, which has no Rx (Rx has no channel form)
            const sole = output.soleChannelOf(entry.part);
            if (sole === undefined || sole < offset || sole >= offset + 16)
                break;
            replaced.push(entry);
            channels.push(sole - offset);
        }

        if (analyzed.length > 0 && replaced.length === analyzed.length) {
            let at = eventIndexes[trackNum];
            const put = (event: MIDIMessage, first: boolean) => {
                if (first) track.events[at] = event;
                else track.addEvents(++at, event);
                feed(event, trackNum);
            };
            let first = true;
            for (const [i, entry] of replaced.entries()) {
                const channel = channels[i];
                if (entry.type === "Program Change") {
                    const event = MIDIMessage.programChange(
                        e.ticks,
                        channel,
                        entry.value
                    );
                    programChange(
                        [entry.part],
                        entry.value,
                        { event, index: 0 },
                        registerOf,
                        (controller, value) => {
                            put(
                                MIDIMessage.controllerChange(
                                    e.ticks,
                                    channel,
                                    controller,
                                    value
                                ),
                                first
                            );
                            first = false;
                        }
                    );
                    put(event, first);
                    first = false;
                    continue;
                }
                put(
                    MIDIMessage.controllerChange(
                        e.ticks,
                        channel,
                        entry.controller,
                        entry.value
                    ),
                    first
                );
                first = false;
            }
            eventIndexes[trackNum] = at;
            SpessaLog.info(
                "%cReplaced a System Exclusive with channel messages.",
                ConsoleColors.info
            );
            return true;
        }

        // Kept: the bank, program and tone map bytes are corrected in place.
        // The entries before a program entry set the bank it applies (the GS tone number)
        const local = new Map<number, { msb?: number; lsb?: number }>();
        const registers = (p: number, key: "msb" | "lsb") =>
            local.get(p)?.[key] ?? registerOf(p, key);
        for (const entry of analyzed) {
            if (!("part" in entry) || entry.part < 0 || entry.part >= partCount)
                continue;
            // Every corrected selection has the bank LSB of its preset. With a TONE MAP-0 NUMBER in effect,
            // Bank LSB 0 would play that map instead, so the message (40 4x 01) selects map 0 in the written file
            if (
                entry.type === "Channel MIDI Param" &&
                entry.parameter === "toneMap0"
            ) {
                // A GM section that stays GM gets no corrected selections (see targetOf), so it keeps its map.
                // The reset after it clears the map
                if (output.system !== "gm") writeByte(e, 7, 0);
                continue;
            }
            const part = entry.part;
            if (entry.type === "Controller Change") {
                const controller = entry.controller;
                const isMSB = controller === MIDIControllers.bankSelect;
                const system = outputSystem();
                if (
                    isMSB
                        ? !PartRules.acceptsBankMSB(
                              true,
                              system,
                              part,
                              entry.value
                          )
                        : controller !== MIDIControllers.bankSelectLSB ||
                          !PartRules.acceptsBankLSB(true, system)
                )
                    continue;
                const byte = partSysExByte(e.data, controller);
                const sources = isMSB ? msbSources : lsbSources;
                sources[part] =
                    byte === undefined
                        ? undefined
                        : { event: e, index: byte, used: false };
                local.set(part, {
                    ...local.get(part),
                    [isMSB ? "msb" : "lsb"]: entry.value
                });
                continue;
            }
            if (entry.type !== "Program Change") continue;
            const byte = partSysExByte(e.data, -1);
            programChange(
                [part],
                entry.value,
                byte === undefined ? undefined : { event: e, index: byte },
                (p, key) => {
                    // An edited byte of this message counts with its new value
                    const source =
                        key === "msb" ? msbSources[p] : lsbSources[p];
                    return source?.event === e
                        ? source.event.data[source.index]
                        : registers(p, key);
                },
                (controller, value) => {
                    // The same part message with the bank select's address: the XG bank select MSB or LSB,
                    // The GS tone number with one data byte (the bank MSB) or the tone map number (the LSB)
                    const data = e.data;
                    const isMSB = controller === MIDIControllers.bankSelect;
                    const bank =
                        data[0] === 0x43
                            ? MIDIUtils.xg(
                                  0x08,
                                  data[4],
                                  isMSB ? 0x01 : 0x02,
                                  [value],
                                  data[1]
                              )
                            : MIDIUtils.gs(
                                  data[4],
                                  (isMSB ? 0x10 : 0x40) | (data[5] & 0x0f),
                                  0x00,
                                  [value],
                                  data[1]
                              );
                    const event = MIDIMessage.systemExclusive(e.ticks, bank);
                    track.addEvents(eventIndexes[trackNum], event);
                    eventIndexes[trackNum]++;
                    feed(event, trackNum);
                }
            );
        }
        return false;
    }
}

export const DEFAULT_RMIDI_WRITE_OPTIONS: RMIDIWriteOptions = {
    bankOffset: 0,
    metadata: {},
    correctBankOffset: true,
    soundBank: undefined
};

/**
 * Writes an RMIDI file. Note that this method modifies the MIDI file in-place.
 * @param mid MIDI to modify.
 * @param soundBankBinary The binary sound bank to embed into the file.
 * @param options Extra options for writing the file.
 * @returns the binary data
 */
export function writeRMIDIInternal(
    mid: BasicMIDI,
    soundBankBinary: ArrayBuffer,
    options: RMIDIWriteOptions
) {
    const offset = options.bankOffset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 127) {
        throw new Error(
            `Invalid bank offset: ${offset}. It must be an integer between 0 and 127.`
        );
    }
    // Copy to avoid modifying the defaults or the caller's object
    const metadata = { ...options.metadata };
    SpessaLog.group("%cWriting the RMIDI File...", ConsoleColors.info);
    SpessaLog.info("metadata", metadata);
    SpessaLog.info("Initial bank offset", mid.bankOffset);
    if (options.correctBankOffset) {
        if (options.soundBank) {
            correctBankOffsetInternal(
                mid,
                options.bankOffset,
                options.soundBank
            );
            // The file now selects the embedded bank at this offset, a later write starts from it
            mid.bankOffset = options.bankOffset;
        } else {
            SpessaLog.warn(
                "No sound bank provided, skipping the bank offset correction."
            );
        }
    }
    const newMid = new IndexedByteArray(mid.writeMIDI());

    // Apply metadata
    metadata.name ??= mid.getName();
    metadata.creationDate ??= new Date();
    metadata.copyright ??= DEFAULT_COPYRIGHT;
    metadata.software ??= "SpessaSynth";

    for (const [key, value] of Object.entries(metadata) as [
        keyof RMIDInfoData,
        RMIDInfoData[keyof RMIDInfoData]
    ][]) {
        if (value) mid.setRMIDInfo(key, value);
    }

    // Info data for RMID
    const infoContent: Uint8Array[] = [];
    const writeInfo = (type: RMIDInfoFourCC, data: Uint8Array) => {
        infoContent.push(RIFFChunk.write(type, data));
    };

    for (const v of Object.entries(mid.rmidiInfo)) {
        const type = v[0] as keyof RMIDInfoData;
        const data = v[1];
        // Empty chunks are illegal!
        if (data.length === 0) continue;

        switch (type) {
            case "album": {
                // Note that there are two album chunks: IPRD and IALB
                // Spessasynth uses IPRD, but writes both
                writeInfo("IALB", data);
                writeInfo("IPRD", data);
                break;
            }

            case "software": {
                writeInfo("ISFT", data);
                break;
            }

            case "infoEncoding": {
                writeInfo("IENC", data);
                break;
            }

            case "creationDate": {
                writeInfo("ICRD", data);
                break;
            }

            case "picture": {
                writeInfo("IPIC", data);
                break;
            }

            case "name": {
                writeInfo("INAM", data);
                break;
            }

            case "artist": {
                writeInfo("IART", data);
                break;
            }

            case "genre": {
                writeInfo("IGNR", data);
                break;
            }

            case "copyright": {
                writeInfo("ICOP", data);
                break;
            }

            case "comment": {
                writeInfo("ICMT", data);
                break;
            }

            case "engineer": {
                writeInfo("IENG", data);
                break;
            }

            case "subject": {
                writeInfo("ISBJ", data);
                break;
            }

            case "midiEncoding": {
                writeInfo("MENC", data);
                break;
            }
        }
    }

    // Bank offset
    const DBNK = new IndexedByteArray(2);
    writeLittleEndianIndexed(DBNK, offset, 2);
    infoContent.push(
        RIFFChunk.write("DBNK", DBNK),
        // Preserve unknown
        ...mid.rmidiExtraChunks.info
    );

    // Combine and write out
    SpessaLog.info("%cFinished!", ConsoleColors.info);
    SpessaLog.groupEnd();
    return RIFFChunk.writeParts("RIFF", [
        getStringBytes("RMID"),
        RIFFChunk.write("data", newMid),
        RIFFChunk.writeParts("INFO", infoContent, false, true),
        new IndexedByteArray(soundBankBinary),
        ...mid.rmidiExtraChunks.file
    ]).buffer;
}
