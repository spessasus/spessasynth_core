import { MIDIMessage } from "../../midi_message";
import * as BankSelectHacks from "../../../utils/bank_select_hacks";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import type { MIDISystem } from "../../../soundbank/types";
import * as MIDIUtils from "../../midi_tools/midi_utils";
import { rolandChecksum } from "../../midi_tools/sysex_data";
import { splitXGBulkDump } from "../../midi_tools/xg_bulk_dump";
import { splitGSBulkDump } from "../../midi_tools/roland_bulk_dump";
import type { TrackerResult } from "../../midi_tools/state_tracker/midi_state_tracker";
import * as PartRules from "../../midi_tools/state_tracker/part_rules";
import { isSystemReset } from "../../midi_tools/state_tracker/system_rules";

/**
 * What a part selects its preset with.
 */
export interface Selection {
    msb: number;
    lsb: number;
    program: number;
}

/**
 * The bank selects of a {@link Selection}.
 */
export type BankKey = "msb" | "lsb";

/**
 * The controller of each bank select.
 */
export const BANK_CONTROLLERS = {
    msb: MIDIControllers.bankSelect,
    lsb: MIDIControllers.bankSelectLSB
} as const;

// A selection every byte of which a MIDI message can hold
export const isSelectionByte = (s: Selection) =>
    PartRules.isDataByte(s.msb) &&
    PartRules.isDataByte(s.lsb) &&
    PartRules.isDataByte(s.program);

export const sameSelection = (a: Selection, b: Selection) =>
    Object.is(a.msb, b.msb) &&
    Object.is(a.lsb, b.lsb) &&
    Object.is(a.program, b.program);

/**
 * Finds out which bank select of a part a controller change sets.
 * @param fromSysEx If it comes from a part System Exclusive, not a channel message.
 * @param system The MIDI system.
 * @param part The part.
 * @param controller The controller number.
 * @param value The controller value.
 * @returns The bank select, or undefined if it is another controller or the part refuses the bank.
 */
export function bankKeyOf(
    fromSysEx: boolean,
    system: MIDISystem,
    part: number,
    controller: number,
    value: number
): BankKey | undefined {
    if (controller === MIDIControllers.bankSelect)
        return PartRules.acceptsBankMSB(fromSysEx, system, part, value)
            ? "msb"
            : undefined;
    return controller === MIDIControllers.bankSelectLSB &&
        PartRules.acceptsBankLSB(fromSysEx, system)
        ? "lsb"
        : undefined;
}

/**
 * The data byte of a part System Exclusive that holds a bank select or a program:
 * the XG MULTI PART bank select MSB, LSB and program (08 nn 01, 02 and 03),
 * the GS TONE NUMBER (40 1x 00, the bank MSB then the program) and the GS TONE MAP NUMBER (40 4x 00, the bank LSB).
 * @param data The message data, without the F0 byte.
 * @param key The bank select or the program.
 * @returns The index of the byte, or undefined if the message has none.
 */
export function partSysExByte(data: Uint8Array, key: keyof Selection) {
    if (
        data[0] === 0x43 &&
        (data[1] & 0xf0) === 0x10 &&
        data[2] === 0x4c &&
        data[3] === 0x08
    ) {
        const address = { msb: 0x01, lsb: 0x02, program: 0x03 }[key];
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
        if (block === 0x40) return key === "lsb" ? 7 : undefined;
        if (block !== 0x10) return undefined;
        if (key === "msb") return 7;
        // The program is there when the message has two data bytes (the analyzer counts the F7 too)
        if (key === "program" && data.length >= 11) return 8;
    }
    return undefined;
}

/**
 * Splits an XG bulk dump or a GS bulk dump packet into the parameter changes it stands for.
 * The parameter changes get their own checksums. A device drops a GS packet with a wrong checksum, so it hears the
 * parameter changes of such a packet only in the written file. That is fine, because almost no file has one.
 * @param data The message, without F0.
 * @returns The parameter changes, or undefined if the message is not a dump that can be split.
 */
export function splitBulkDump(data: Uint8Array) {
    if (data[0] === 0x43 && (data[1] & 0xf0) === 0x00 && data[2] === 0x4c)
        return splitXGBulkDump(data);
    if (data[0] !== 0x41 || data[2] !== 0x42 || data[3] !== 0x12)
        return undefined;
    return splitGSBulkDump(data);
}

/**
 * Writes a bank, program or tone map byte. A Roland message with a valid checksum gets it updated.
 * @param event The event.
 * @param index The index of the byte in the data.
 * @param value The new value.
 */
export function writeByte(event: MIDIMessage, index: number, value: number) {
    const data = event.data;
    // Nothing changes, so the message stays as the file has it (also a wrong checksum)
    if (data[index] === value) return;
    const isRoland =
        event.statusByte === MIDIMessageTypes.systemExclusive &&
        data[0] === 0x41;
    // The checksum is the byte before the first F7 after the data. A file can end with more than one F7.
    // It covers the address and the data
    let end = data.indexOf(0xf7, index + 1);
    if (end === -1) end = data.length;
    const valid =
        isRoland && data[end - 1] === rolandChecksum(data, 4, end - 1);
    data[index] = value;
    // A message whose checksum was wrong stays wrong, the device ignores it
    if (valid) data[end - 1] = rolandChecksum(data, 4, end - 1);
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
export function partSelectionSysEx(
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
 * The same part message as a program change, with a bank select in place of the program:
 * the XG bank select MSB or LSB, the GS tone number with one data byte (the bank MSB) or the tone map number (the LSB).
 * @param e The message that has the program.
 * @param key The bank select.
 * @param value The bank.
 */
export function bankSysEx(e: MIDIMessage, key: BankKey, value: number) {
    const { data, ticks } = e;
    const isMSB = key === "msb";
    return MIDIMessage.systemExclusive(
        ticks,
        data[0] === 0x43
            ? MIDIUtils.xg(0x08, data[4], isMSB ? 0x01 : 0x02, [value], data[1])
            : MIDIUtils.gs(
                  data[4],
                  (isMSB ? 0x10 : 0x40) | (data[5] & 0x0f),
                  0x00,
                  [value],
                  data[1]
              )
    );
}

/**
 * Finds out how an event makes parts select a preset.
 * A program change is corrected in place. After a reset (every part) or a part mode change the synthesizer selects
 * the preset by itself, so the corrected selection can follow right after it.
 * @param e The event.
 * @param result What the tracker found out about it.
 * @returns Undefined if no part selects a preset.
 */
export function selectionOf(e: MIDIMessage, result: TrackerResult) {
    if (isSystemReset(result.sysExAction)) return "reset";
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
 * The parts that select a preset at an event.
 * @param selection How they select it (see {@link selectionOf}).
 * @param result What the tracker found out about the event.
 * @param partCount The number of parts.
 */
export function selectingParts(
    selection: ReturnType<typeof selectionOf>,
    result: TrackerResult,
    partCount: number
): readonly number[] {
    switch (selection) {
        case "reset": {
            return Array.from({ length: partCount }, (_, p) => p);
        }
        case "partMode": {
            return result.partModeParts;
        }
        case "program": {
            return result.kind === "voice"
                ? result.receivers
                : result.analyzed
                      .filter((entry) => entry.type === "Program Change")
                      .map((entry) => entry.part)
                      .filter((p) => p >= 0 && p < partCount);
        }
        default: {
            return [];
        }
    }
}
