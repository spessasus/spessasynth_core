// An instrument or a region of a DLS file can have several lists of articulators (DLS 2.2, section 2.6.1)
import { expect, test } from "vitest";
import { GeneratorTypes } from "../../src";
import { BasicZone } from "../../src/soundbank/basic_soundbank/basic_zone";
import { DownloadableSoundsArticulation } from "../../src/soundbank/downloadable_sounds/articulation";
import { ConnectionBlock } from "../../src/soundbank/downloadable_sounds/connection_block";
import {
    type DLSDestination,
    DLSDestinations
} from "../../src/soundbank/downloadable_sounds/enums";
import { IndexedByteArray } from "../../src/utils/indexed_array";
import { RIFFChunk } from "../../src/utils/riff_chunk";

const { pan, pitch } = DLSDestinations;

/**
 * Makes a list as it is in a file, `lart` for "dls1" and `lar2` for "dls2".
 */
function list(
    mode: "dls1" | "dls2",
    ...values: [destination: DLSDestination, value: number][]
) {
    const articulation = new DownloadableSoundsArticulation();
    articulation.mode = mode;
    for (const [destination, value] of values)
        articulation.connectionBlocks.push(
            new ConnectionBlock(
                undefined,
                undefined,
                destination,
                0,
                value << 16
            )
        );
    const bytes = articulation.write().flatMap((part) => [...part]);
    return RIFFChunk.read(IndexedByteArray.from(bytes) as IndexedByteArray);
}

function read(...lists: RIFFChunk[]) {
    const articulation = new DownloadableSoundsArticulation();
    articulation.read(lists);
    const zone = new BasicZone();
    articulation.toSFZone(zone);
    return {
        mode: articulation.mode,
        pan: zone.getGenerator(GeneratorTypes.pan, 0),
        tune: zone.getGenerator(GeneratorTypes.fineTune, 0)
    };
}

// Testcase: CrysDLS v1.23.dls, which has its tuning in lar2
test("lart and lar2 are both read", () => {
    expect(read(list("dls1", [pan, 100]), list("dls2", [pitch, -43]))).toEqual({
        mode: "dls1",
        pan: 100,
        tune: -43
    });
});

test("two lists of the same type are both read", () => {
    expect(read(list("dls2", [pan, 100]), list("dls2", [pitch, -43]))).toEqual({
        mode: "dls2",
        pan: 100,
        tune: -43
    });
});

// The specification leaves this open (section 1.6.3)
// Testcase: DLS_Harp.dls
test("a connection that is in both lists has the value of the first one", () => {
    expect(
        read(list("dls1", [pan, 100]), list("dls2", [pan, -200], [pitch, -43]))
    ).toEqual({ mode: "dls1", pan: 100, tune: -43 });
});
