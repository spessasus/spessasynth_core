import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("AWE32 NRPN");

// This sound has a filter with an envelope and both LFOs. Channel 2 plays it without any changes
test.switchChannel(1).init(0, 0, 56).switchChannel(0).init(0, 0, 56);

const set = (parameter: number, value: number) =>
    test.nrpnOffset((127 << 7) | parameter, value);

test.text("Unchanged").playPair(48);
// The last number is what it goes back to, about the same as in the sound bank.
// LFO1 to volume, the sustain and the release of envelope 2 stay for a while,
// Because the ones after them are hard to hear without
for (const [parameter, name, value, next] of [
    [20, "LFO1 to volume", 100, 100],
    [0, "Delay of LFO1", 200, 0],
    [1, "Frequency of LFO1", 12, 36],
    [20, "LFO1 to volume", 0, 21],
    [2, "Delay of LFO2", 0, 50],
    [3, "Frequency of LFO2", 24, 65],
    [4, "Delay of envelope 1", 100, 0],
    [5, "Attack of envelope 1", 2000, 100],
    [6, "Hold of envelope 1", 400, 0],
    [7, "Decay of envelope 1", 600, 125],
    [8, "Sustain of envelope 1", 20, 80],
    [10, "Delay of envelope 2", 100, 0],
    [11, "Attack of envelope 2", 2000, 0],
    [14, "Sustain of envelope 2", 50, 50],
    [12, "Hold of envelope 2", 500, 0],
    [13, "Decay of envelope 2", 400, 0],
    [14, "Sustain of envelope 2", 0, 0],
    [15, "Release of envelope 2", 500, 500],
    [9, "Release of envelope 1", 1000, 75],
    [15, "Release of envelope 2", 20, 75],
    [16, "Fine tuning", 12, 0],
    [17, "LFO1 to pitch", 8, 0],
    [18, "LFO2 to pitch", 20, 3],
    [19, "Envelope 1 to pitch", 10, 0],
    [21, "Filter cutoff", 80, 47],
    [22, "Filter resonance", 127, 59],
    [23, "LFO1 to filter", 40, 0],
    [24, "Envelope 1 to filter", 0, 63]
] as const) {
    test.text(`${name} ${value}`);
    set(parameter, value).playPair(48);
    set(parameter, next);
}

test.text("Filter cutoff under a held note").noteOn(48, 100);
for (let value = 0; value < 128; value += 4) set(21, value).wait(30);
test.noteOff(48).wait(240);

set(21, 0);
test.reset("gs").init(0, 0, 56).note(48, 100, 840);

export const song = test.make();
