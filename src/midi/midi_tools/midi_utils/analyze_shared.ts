import type { MIDIController } from "../../enums";
import type { SysExAcceptedArray } from "../../../utils/types";
import type * as AnalyzedMessage from "../analyzed_message";
import type { PlainPartParameter } from "../sysex_data";

// The analysis result of a message the analyzer does not recognize
export const unrecognized = (
    syx: SysExAcceptedArray
): AnalyzedMessage.SysEx[] => [{ type: "Other With Data", data: syx }];

/**
 * Reads a part parameter found in the shared address tables.
 * Returns undefined if neither table has the address.
 * @param part The part.
 * @param controller The controller at the address.
 * @param parameter The channel MIDI parameter at the address.
 * @param value The data byte.
 */
export function readPartTables(
    part: number,
    controller: MIDIController | undefined,
    parameter: PlainPartParameter | undefined,
    value: number
): AnalyzedMessage.SysEx[] | undefined {
    if (controller !== undefined)
        return [{ type: "Controller Change", part, controller, value }];
    if (parameter !== undefined)
        return [
            {
                type: "Channel MIDI Param",
                part,
                parameter,
                value
            } as AnalyzedMessage.SysEx
        ];
    return undefined;
}
