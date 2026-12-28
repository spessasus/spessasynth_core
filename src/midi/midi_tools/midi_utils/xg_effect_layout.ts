import type { SysExAcceptedArray } from "../../../utils/types";
import { hasDataBytes, type XGEffectLayout } from "../sysex_data";
import { xg } from "./messages";

/**
 * Reads an XG effect parameter by its address in the block's layout.
 * Returns undefined if the address isn't in the layout, or the message is cut off before the second data byte
 * of a parameter that takes two.
 * @param layout The block's layout.
 * @param syx The message, without F0.
 * @param a3 The third address byte.
 * @param value The first data byte.
 */
export function readXGEffect<Named extends string>(
    layout: XGEffectLayout<Named>,
    syx: SysExAcceptedArray,
    a3: number,
    value: number
): { parameter: Named | "type" | number; value: number } | undefined {
    if (a3 === layout.type) {
        return hasDataBytes(syx, 6, 2, false)
            ? { parameter: "type", value: (value << 8) | syx[7] }
            : undefined;
    }
    for (const parameter in layout.named)
        if (layout.named[parameter] === a3) return { parameter, value };
    if (layout.first !== undefined) {
        const index = a3 - layout.first;
        if (index >= 0 && index < 10) return { parameter: index, value };
    }
    if (layout.wide !== undefined) {
        const offset = a3 - layout.wide;
        if (offset >= 0 && offset < 20 && offset % 2 === 0) {
            // 14-bit! Not 16-bit!
            return hasDataBytes(syx, 6, 2, false)
                ? { parameter: offset >> 1, value: (value << 7) | syx[7] }
                : undefined;
        }
    }
    const extra = a3 - layout.extra;
    return extra >= 0 && extra < 6
        ? { parameter: extra + 10, value }
        : undefined;
}

/**
 * Writes an XG effect parameter at its address in the block's layout.
 * @param layout The block's layout.
 * @param a1 The first address byte of the block.
 * @param a2 The second address byte of the block.
 * @param effect The block's name, for errors.
 * @param parameter The parameter: "type", a named one or 0-15.
 * @param value The value.
 */
export function writeXGEffect<Named extends string>(
    layout: XGEffectLayout<Named>,
    a1: number,
    a2: number,
    effect: string,
    parameter: Named | "type" | number,
    value: number
) {
    if (parameter === "type")
        return xg(a1, a2, layout.type, [value >> 8, value & 0xff]);
    // A caller without types may pass any name
    if (typeof parameter === "string" && Object.hasOwn(layout.named, parameter))
        return xg(a1, a2, layout.named[parameter], [value]);
    if (
        typeof parameter !== "number" ||
        !Number.isSafeInteger(parameter) ||
        parameter < 0 ||
        parameter > 15
    ) {
        throw new Error(`Invalid XG ${effect} parameter: ${parameter}`);
    }
    if (parameter >= 10)
        return xg(a1, a2, layout.extra + parameter - 10, [value]);
    if (layout.wide === undefined)
        return xg(a1, a2, layout.first + parameter, [value]);
    // Both forms: the LSB alone when the value fits
    if (layout.first !== undefined && value >> 7 === 0)
        return xg(a1, a2, layout.first + parameter, [value]);
    return xg(a1, a2, layout.wide + parameter * 2, [value >> 7, value & 0x7f]);
}
