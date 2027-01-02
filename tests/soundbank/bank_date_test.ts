// The creation dates of sound banks (SFe 4.0, section 5.6)
import { expect, test } from "vitest";
import { BasicSoundBank, SoundBankLoader } from "../../src";
import { formatBankDate, parseSFeDate } from "../../src/utils/date";

const time = (text: string) => parseSFeDate(text)?.getTime();

test("YYYY-MM-DD is read as UTC", () => {
    expect(time("2026-12-03")).toBe(Date.UTC(2026, 11, 3));
});

test("YYYY-MM-DDThh:mm:ssZ is read", () => {
    expect(time("2026-12-03T14:05:06Z")).toBe(Date.UTC(2026, 11, 3, 14, 5, 6));
});

for (const text of [
    "2024-02-30",
    "2026-13-01",
    "2026-12-03T24:00:00Z",
    "2026-12-03T14:05:06",
    "2026-12-03 14:05:06",
    "1.1.2024",
    "December 3, 2026",
    ""
]) {
    test(`"${text}" is an unknown date`, () => {
        expect(time(text)).toBeUndefined();
    });
}

test("a date is written without milliseconds", () => {
    expect(formatBankDate(new Date(Date.UTC(2026, 11, 3, 14, 5, 6, 789)))).toBe(
        "2026-12-03T14:05:06Z"
    );
});

test("a missing, invalid or five-digit date is not written", () => {
    expect(formatBankDate(undefined)).toBeUndefined();
    expect(formatBankDate(new Date(NaN))).toBeUndefined();
    expect(formatBankDate(new Date(Date.UTC(12_026, 0, 1)))).toBeUndefined();
});

test("a DLS file keeps its date, and a missing or broken one stays missing", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    const readDLS = (date?: Date) => {
        bank.soundBankInfo.creationDate = date;
        return SoundBankLoader.fromArrayBuffer(bank.writeDLS()).soundBankInfo
            .creationDate;
    };
    expect(readDLS(), "a DLS file without a date has none").toBeUndefined();
    const date = new Date(Date.UTC(2001, 1, 3, 4, 5, 6));
    expect(readDLS(date)?.getTime(), "a DLS file keeps its date").toBe(
        date.getTime()
    );

    const broken = new Uint8Array(bank.writeDLS());
    const icrd = Buffer.from(broken).indexOf("ICRD");
    broken.fill(0x3f, icrd + 8, icrd + 8 + 20);
    expect(
        SoundBankLoader.fromArrayBuffer(broken.buffer).soundBankInfo
            .creationDate,
        "a DLS file with an unreadable date has none"
    ).toBeUndefined();
});

test("a missing date is not written", () => {
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    bank.soundBankInfo.creationDate = undefined;
    for (const [name, file] of [
        ["SF2", bank.writeSF2()],
        ["SFe", bank.writeSFe()]
    ] as const) {
        const text = `an unknown date is not written to ${name}`;
        expect(Buffer.from(file).includes("ICRD"), text).toBe(false);
        expect(
            SoundBankLoader.fromArrayBuffer(file).soundBankInfo.creationDate,
            text
        ).toBeUndefined();
    }
});
