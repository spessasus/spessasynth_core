import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Two Ports");

const DRUMS = 9;
const PORTS = [0, 1];
const CHANNELS = Array.from({ length: 16 }, (_, i) => i);
const getKey = (channel: number) => (channel === DRUMS ? 38 : 48 + 2 * channel);

// The programs go up on the first port and down on the second, so a wrong channel can be heard
for (const port of PORTS) {
    test.switchPort(port);
    for (const channel of CHANNELS)
        test.switchChannel(channel)
            .programChangeOnly(
                channel === DRUMS
                    ? 16 * port
                    : 8 * (port === 0 ? channel : 15 - channel)
            )
            .cc(7, 80);
}
for (const port of PORTS) {
    test.text(`Port ${port + 1}, one channel after another`).switchPort(port);
    for (const channel of CHANNELS)
        test.switchChannel(channel).note(getKey(channel), 100, 180);
    test.wait(240);
}

const playOnBoth = (channels: number[]) => {
    for (const isOn of [true, false]) {
        for (const port of PORTS) {
            test.switchPort(port);
            for (const channel of channels) {
                const key = getKey(channel);
                test.switchChannel(channel);
                if (isOn) test.noteOn(key, 100);
                else test.noteOff(key);
            }
        }
        test.wait(isOn ? 720 : 240);
    }
};
test.text("All 32 channels at once");
playOnBoth(CHANNELS);

const playPart = (part: number) => playOnBoth([part - 1]);
test.text("Part 1");
playPart(1);
test.text("Part 1 of port 2 is quiet").switchPort(1);
test.gs(0x40, 0x11, 0x19, [10]);
playPart(1);
test.text("Part 3");
playPart(3);
test.text("Part 3 of port 2 is quiet, sent to block B of port 1").switchPort(0);
test.gs(0x50, 0x13, 0x19, [10]);
playPart(3);
// So nothing answers on port 1, and two parts on port 2
const playPort = (port: number) =>
    test.switchPort(port).switchChannel(4).note(56, 100, 360).wait(120);
test.text("Part 5 of both ports, one after the other");
playPort(0);
playPort(1);
test.text("Part 5 of port 1 listens to port 2").switchPort(0);
test.gs(0x00, 0x01, 0x05, [1]);
playPort(0);
playPort(1);
test.text("A reset on port 2").switchPort(1).gs(0x40, 0x00, 0x7f, [0]);
playPart(1);
playPort(0);
playPort(1);

export const song = test.switchPort(0).make();
