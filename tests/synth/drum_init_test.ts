import { expect, test } from "vitest";
import { SpessaSynthProcessor } from "../../src";

test("channel 10 of each port starts as a drum channel with map 1", () => {
    const synth = new SpessaSynthProcessor(48_000);
    // The second port
    for (let i = 0; i < 16; i++) synth.createMIDIChannel();

    expect(
        synth.midiChannels.map((c) => [
            c.channel,
            c.drumChannel,
            c.midiParameters.drumMap
        ])
    ).toEqual(
        Array.from({ length: 32 }, (_, i) =>
            i % 16 === 9 ? [i, true, 1] : [i, false, 0]
        )
    );
});
