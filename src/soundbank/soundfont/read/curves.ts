import { readLittleEndianIndexed } from "../../../utils/byte_functions/little_endian";
import type { RIFFChunk } from "../../../utils/riff_chunk";
import { CustomCurve } from "../../basic_soundbank/custom_curve";
import { SpessaLog } from "../../../utils/loggin";
import { readBinaryStringIndexed } from "../../../utils/byte_functions/string";
import { decodeName } from "../element_names";

// The name and the point count
const CURVE_HEADER_SIZE = 42;

/**
 * Reads the SFe custom curves.
 * @param curveChunk the CURV chunk
 * @returns the curves, an invalid curve is undefined
 * @throws Error if the chunk's size does not match its counts (spec 5.4), such as the drafts with a WORD count
 */
export function readCurves(curveChunk: RIFFChunk) {
    const data = curveChunk.data;
    if (data.length < 4) throw new Error("The CURV chunk is too short.");
    const curves = new Array<CustomCurve | undefined>();
    const count = readLittleEndianIndexed(data, 4);
    for (let c = 0; c < count; c++) {
        if (data.currentIndex + CURVE_HEADER_SIZE > data.length) {
            throw new Error(`The CURV chunk is truncated at curve ${c}.`);
        }
        const name = decodeName(readBinaryStringIndexed(data, 40), true);
        const pointCount = readLittleEndianIndexed(data, 2);
        if (data.currentIndex + pointCount * 4 > data.length) {
            throw new Error(`The CURV chunk is truncated at curve ${c}.`);
        }
        const recordEnd = data.currentIndex + pointCount * 4;
        // The points are read straight into the curve, which validates them
        try {
            curves.push(CustomCurve.read(data, pointCount, name));
        } catch (error) {
            SpessaLog.warn(
                `Custom curve ${c} "${name}" is invalid, ignoring: ${(error as Error).message}`
            );
            curves.push(undefined);
        }
        // An invalid curve stops reading at its first bad point
        data.currentIndex = recordEnd;
    }
    if (data.currentIndex !== data.length) {
        throw new Error(
            `The CURV chunk has ${data.length - data.currentIndex} bytes after its last curve.`
        );
    }
    return curves;
}
