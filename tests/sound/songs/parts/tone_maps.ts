import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Tone Maps");

// Program 82 has a sound of its own in every map
for (const [map, name] of ["no map", "SC-55", "SC-88", "SC-88Pro"].entries())
    test.text(`CC 32, ${name}`).programChange(0, map, 82).chord();
test.programChange(0, 0, 82);

const setToneMap0 = (map: number) => test.gs(0x40, 0x41, 0x01, [map]);
test.text("TONE MAP-0 is SC-88Pro, but no program change yet");
setToneMap0(3).chord();
test.text("After the program change").programChange(0, 0, 82).chord();
test.text("CC 32 comes first").programChange(0, 1, 82).chord();
test.programChange(0, 0, 82);
test.reset("gs").text("A reset keeps the map").programChangeOnly(82).chord();
test.text("TONE MAP-0 is SC-55");
setToneMap0(1).programChangeOnly(82).chord();
for (const variation of [1, 8]) test.programChange(variation, 0, 80).chord();
test.text("Variation 2 is not there").programChange(2, 0, 82).chord();
test.text("TONE MAP-0 is off");
setToneMap0(0).programChange(0, 0, 82).chord();

// The kits are the same, but in the SC-55 map a step of the drum pitch is twice as large
const playTom = () => test.note(45, 100, 240).note(45, 100, 240);
test.switchChannel(9);
for (const [map, name] of [
    [3, "SC-88Pro"],
    [1, "SC-55"]
] as const) {
    test.text(`${name} kit`).programChange(0, map, 0);
    playTom();
    test.text(`${name} kit, tom higher`).gs(0x41, 0x01, 45, [72]);
    playTom();
}

export const song = test.make();
