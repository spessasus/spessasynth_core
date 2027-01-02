// Plays the songs with the code of another commit and with the current code, and compares the sound.
// Usage: npm run test:sound -- [commit] [--group <name>] [--exact]
// Without a commit it takes the last one, which shows what the uncommitted changes do.
// With --exact a song also counts as changed when only its samples did and not its loudness.
// The changed songs are in the output folder afterwards, one WAV file for each version.
// Both versions use the installed dependencies
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
    appendFileSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync
} from "node:fs";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { AudioFiles, SpessaLog } from "../../src";
import { SOUND_GROUPS, type SoundGroup } from "./groups";
import { loadSongs } from "./load_songs";
import { compareLoudness, describeChanges, measureLoudness } from "./loudness";
import { SAMPLE_RATE } from "./render_song";
import { makeTestBank } from "./test_bank";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUTPUT = path.join(import.meta.dirname, "output");
const TEMP = path.join(OUTPUT, "temp");
const INPUT = path.join(TEMP, "input");
const RENDER_FILES = [
    "tests/sound/render_files.ts",
    "tests/sound/render_song.ts"
];

const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });

function stop(message: string): never {
    console.error(message);
    process.exit(1);
}

/**
 * Unpacks the code of a commit into a folder.
 */
function unpack(commit: string, folder: string) {
    const hasRenderFiles = RENDER_FILES.every(
        (file) => git("cat-file", "-e", `${commit}:${file}`).status === 0
    );
    const files = hasRenderFiles ? ["src", ...RENDER_FILES] : ["src"];
    mkdirSync(path.join(folder, "tests/sound"), { recursive: true });
    const archive = path.join(folder, "commit.tar");
    git("archive", `--output=${archive}`, commit, ...files);
    spawnSync("tar", ["-xf", "commit.tar"], { cwd: folder });
    // An older commit doesn't have them yet
    if (!hasRenderFiles) {
        for (const file of RENDER_FILES)
            copyFileSync(path.join(ROOT, file), path.join(folder, file));
    }
}

/**
 * Plays the songs in the input folder with one version of the code.
 * @returns A function that reads the sound of a song, or the error if it could not be played.
 */
async function play(version: "old" | "new", code: string) {
    const output = path.join(TEMP, version);
    mkdirSync(output);
    const renderFiles = path.join(code, "tests/sound/render_files.ts");
    const child = spawn(
        process.execPath,
        [...process.execArgv, renderFiles, INPUT, output],
        { stdio: ["ignore", "ignore", "inherit"] }
    );
    const [exitCode, signal] = (await once(child, "close")) as [
        number | null,
        NodeJS.Signals | null
    ];
    return (song: string) => {
        const error = path.join(output, `${song}_error.txt`);
        if (existsSync(error))
            return `${version} version: ${readFileSync(error, "utf8")}`;
        const file = path.join(output, `${song}.f32`);
        if (!existsSync(file))
            return `${version} version: ended before this song was done (${signal ?? `exit code ${exitCode}`})`;
        const data = readFileSync(file);
        const sound = new Float32Array(
            data.buffer,
            data.byteOffset,
            data.length / Float32Array.BYTES_PER_ELEMENT
        );
        const length = sound.length / 2;
        return [sound.subarray(0, length), sound.subarray(length)];
    };
}

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { group: { type: "string" }, exact: { type: "boolean" } }
});
const [commitName = "HEAD"] = positionals;
const commit = git("rev-parse", "--verify", `${commitName}^0`).stdout.trim();
if (!commit) stop(`There is no commit called ${commitName}`);
const allGroups = Object.keys(SOUND_GROUPS) as SoundGroup[];
const groups = allGroups.filter((g) => g === (values.group ?? g));
if (groups.length === 0)
    stop(`There is no group ${values.group}, only ${allGroups.join(", ")}`);

SpessaLog.setLogLevel(false, false, false);
rmSync(OUTPUT, { force: true, recursive: true });
process.on("exit", () => rmSync(TEMP, { force: true, recursive: true }));
const oldCode = path.join(TEMP, "code");
mkdirSync(TEMP, { recursive: true });
unpack(commit, oldCode);
const bank = await makeTestBank();
const bankFile = new Uint8Array(bank.writeSFe());

const title = git("log", "-1", "--format=%h (%s)", commit).stdout.trim();
let hasChanges = false;
for (const group of groups) {
    const songs = await loadSongs(group);
    mkdirSync(INPUT);
    writeFileSync(path.join(INPUT, "bank.sfe"), bankFile);
    for (const { name, song } of songs) {
        const midi = new Uint8Array(song.writeMIDI());
        writeFileSync(path.join(INPUT, `${name}.mid`), midi);
    }
    const settings = songs.map((song) => [song.name, song.settings]);
    writeFileSync(
        path.join(INPUT, "settings.json"),
        JSON.stringify(Object.fromEntries(settings))
    );
    const [readOld, readNew] = await Promise.all([
        play("old", oldCode),
        play("new", ROOT)
    ]);

    const table = ["| Song | Loudness | Samples |", "| --- | --- | --- |"];
    const details = new Array<string>();
    for (const { name, cues } of songs) {
        const before = readOld(name);
        const after = readNew(name);
        if (typeof before === "string" || typeof after === "string") {
            const errors = [before, after]
                .filter((x) => typeof x === "string")
                .join(", ")
                // A row is one line, and a | would start the next column
                .replaceAll(/\s+/g, " ")
                .replaceAll("|", String.raw`\|`);
            table.push(`| ${name} | ${errors} | |`);
            process.exitCode = 1;
            continue;
        }
        const isSame = isDeepStrictEqual(before, after);
        const changes = isSame
            ? []
            : compareLoudness(
                  measureLoudness(after, SAMPLE_RATE),
                  measureLoudness(before, SAMPLE_RATE)
              );
        const most = Math.max(...changes.map((c) => Math.abs(c.difference)));
        const loudness =
            changes.length > 0 ? `up to ${most.toFixed(1)} dB` : "the same";
        const samples = isSame ? "the same" : "changed";
        table.push(`| ${name} | ${loudness} | ${samples} |`);
        if (changes.length === 0 && (isSame || !values.exact)) continue;
        process.exitCode = 1;
        hasChanges = true;
        details.push(...describeChanges(name, changes, cues));
        for (const [version, audio] of [
            ["old", before],
            ["new", after]
        ] as const) {
            const wav = AudioFiles.writeWAV(audio, SAMPLE_RATE, {
                normalizeAudio: false
            });
            writeFileSync(
                path.join(OUTPUT, `${group}_${name}_${version}.wav`),
                new Uint8Array(wav)
            );
        }
    }
    const report = [
        `### ${group}, compared with ${title}`,
        "",
        ...table,
        "",
        ...details.map((line) => `- ${line}`),
        ""
    ].join("\n");
    console.info(report);
    if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
    for (const folder of ["input", "old", "new"])
        rmSync(path.join(TEMP, folder), { recursive: true });
}
if (hasChanges) console.info(`Listen to the changed songs in ${OUTPUT}`);
