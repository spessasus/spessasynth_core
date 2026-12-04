// The creation dates of sound banks (SFe 4.0, section 5.6)
import { BasicSoundBank, SoundBankLoader } from "../../src";
import { formatBankDate, parseSFeDate } from "../../src/utils/date";
import { check, finish } from "../synth/sfe/sfe_test_utils";

const time = (text: string) => parseSFeDate(text)?.getTime();
check(
    time("2026-12-03") === Date.UTC(2026, 11, 3),
    "YYYY-MM-DD is read as UTC"
);
check(
    time("2026-12-03T14:05:06Z") === Date.UTC(2026, 11, 3, 14, 5, 6),
    "YYYY-MM-DDThh:mm:ssZ is read"
);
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
    check(time(text) === undefined, `"${text}" is an unknown date`);
}
check(
    formatBankDate(new Date(Date.UTC(2026, 11, 3, 14, 5, 6, 789))) ===
        "2026-12-03T14:05:06Z",
    "a date is written without milliseconds"
);
check(
    formatBankDate(undefined) === undefined &&
        formatBankDate(new Date(Number.NaN)) === undefined &&
        formatBankDate(new Date(Date.UTC(12_026, 0, 1))) === undefined,
    "a missing, invalid or five-digit date is not written"
);

// A DLS file without a date has no date after loading, and a broken one does not get today's date
{
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    const readDLS = (date?: Date) => {
        bank.soundBankInfo.creationDate = date;
        return SoundBankLoader.fromArrayBuffer(bank.writeDLS()).soundBankInfo
            .creationDate;
    };
    check(readDLS() === undefined, "a DLS file without a date has none");
    const date = new Date(Date.UTC(2001, 1, 3, 4, 5, 6));
    check(
        readDLS(date)?.getTime() === date.getTime(),
        "a DLS file keeps its date"
    );

    const broken = new Uint8Array(bank.writeDLS());
    const icrd = Buffer.from(broken).indexOf("ICRD");
    broken.fill(0x3f, icrd + 8, icrd + 8 + 20);
    check(
        SoundBankLoader.fromArrayBuffer(broken.buffer).soundBankInfo
            .creationDate === undefined,
        "a DLS file with an unreadable date has none"
    );
}

// A missing date is not written
{
    const bank = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    bank.soundBankInfo.creationDate = undefined;
    for (const [name, file] of [
        ["SF2", bank.writeSF2()],
        ["SFe", bank.writeSFe()]
    ] as const) {
        check(
            !Buffer.from(file).includes("ICRD") &&
                SoundBankLoader.fromArrayBuffer(file).soundBankInfo
                    .creationDate === undefined,
            `an unknown date is not written to ${name}`
        );
    }
}

finish("bank_date_test");
