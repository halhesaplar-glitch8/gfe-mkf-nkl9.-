import { chmod, mkdir, readdir, rename, rm, stat } from "fs/promises";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { getDatabaseConnection } from "./database-connection.mjs";
import { encryptBackup, getBackupEncryptionKey } from "./backup-crypto.mjs";

dotenv.config();

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");
const backupDirectory = path.resolve(projectDirectory, process.env.BACKUP_DIR?.trim() || "backups/database");
const retention = Number(process.env.BACKUP_RETENTION || 7);
const publicDirectories = [path.join(projectDirectory, "dist"), path.join(projectDirectory, "public")];
const backupDirectoryIsPublic = publicDirectories.some(directory => backupDirectory === directory || backupDirectory.startsWith(`${directory}${path.sep}`));

const fail = message => {
  console.error(`Database backup failed: ${message}`);
  process.exitCode = 1;
};

const run = (command, argumentsList, environment) => new Promise((resolve, reject) => {
  const child = spawn(command, argumentsList, { env: environment, stdio: ["ignore", "inherit", "pipe"], windowsHide: true });
  let errorOutput = "";
  child.stderr.on("data", chunk => { errorOutput += chunk.toString(); });
  child.on("error", reject);
  child.on("close", code => code === 0 ? resolve() : reject(new Error(errorOutput.trim() || `Process exited with code ${code}.`)));
});

const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const backupPath = path.join(backupDirectory, `supabase-${timestamp}.dump.enc`);
const temporaryDumpPath = `${backupPath}.plain.part`;
const temporaryEncryptedPath = `${backupPath}.part`;

if (backupDirectoryIsPublic) {
  fail("BACKUP_DIR must be outside the public dist and public directories.");
} else if (!Number.isInteger(retention) || retention < 1 || retention > 365) {
  fail("BACKUP_RETENTION must be an integer between 1 and 365.");
} else {
  try {
    getBackupEncryptionKey();
    const database = getDatabaseConnection();
    await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    try { await chmod(backupDirectory, 0o700); } catch {}

    await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", temporaryDumpPath, ...database.arguments], database.environment);
    const dumpStats = await stat(temporaryDumpPath);
    if (dumpStats.size < 1) throw new Error("pg_dump produced an empty backup file.");
    await encryptBackup(temporaryDumpPath, temporaryEncryptedPath);
    const backupStats = await stat(temporaryEncryptedPath);
    if (backupStats.size < 1) throw new Error("Encrypted backup file is empty.");
    await rename(temporaryEncryptedPath, backupPath);
    await rm(temporaryDumpPath, { force: true });

    const backupFiles = (await readdir(backupDirectory))
      .filter(file => /^supabase-\d{8}T\d{6}Z\.dump\.enc$/.test(file))
      .sort()
      .reverse();
    for (const oldFile of backupFiles.slice(retention)) await rm(path.join(backupDirectory, oldFile), { force: true });

    console.log(`Database backup created: ${backupPath}`);
    console.log(`Retention: kept the newest ${retention} backup(s).`);
  } catch (error) {
    await rm(temporaryDumpPath, { force: true }).catch(() => {});
    await rm(temporaryEncryptedPath, { force: true }).catch(() => {});
    if (error.code === "ENOENT") fail("pg_dump was not found. Install PostgreSQL client tools and make pg_dump available on PATH.");
    else fail(error.message);
  }
}