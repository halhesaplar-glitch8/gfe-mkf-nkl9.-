import { access, rm } from "fs/promises";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { getDatabaseConnection } from "./database-connection.mjs";
import { decryptBackup } from "./backup-crypto.mjs";

dotenv.config();

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");
const backupDirectory = path.resolve(projectDirectory, process.env.BACKUP_DIR?.trim() || "backups/database");
const backupArgument = process.argv[2];
const backupPath = path.resolve(projectDirectory, backupArgument || "");
const publicDirectories = [path.join(projectDirectory, "dist"), path.join(projectDirectory, "public")];
const backupDirectoryIsPublic = publicDirectories.some(directory => backupDirectory === directory || backupDirectory.startsWith(`${directory}${path.sep}`));
const temporaryDumpPath = path.join(backupDirectory, `.restore-${process.pid}-${Date.now()}.dump`);

const fail = message => {
  console.error(`Database restore failed: ${message}`);
  process.exitCode = 1;
};

const run = (command, argumentsList, environment) => new Promise((resolve, reject) => {
  const child = spawn(command, argumentsList, { env: environment, stdio: "inherit", windowsHide: true });
  child.on("error", reject);
  child.on("close", code => code === 0 ? resolve() : reject(new Error(`Process exited with code ${code}.`)));
});

if (backupDirectoryIsPublic) {
  fail("BACKUP_DIR must be outside the public dist and public directories.");
} else if (process.env.CONFIRM_RESTORE !== "YES") {
  fail("Restore is destructive. Set CONFIRM_RESTORE=YES and run the command again.");
} else if (!backupArgument || !backupPath.startsWith(backupDirectory + path.sep) || !backupPath.endsWith(".dump.enc")) {
  fail("Provide a .dump.enc backup path inside the configured backup directory.");
} else {
  try {
    const database = getDatabaseConnection();
    await access(backupPath);
    await decryptBackup(backupPath, temporaryDumpPath);
    await run("pg_restore", ["--clean", "--if-exists", "--exit-on-error", "--no-owner", "--no-privileges", ...database.arguments, temporaryDumpPath], database.environment);
    console.log(`Database restore completed from: ${backupPath}`);
  } catch (error) {
    if (error.code === "ENOENT") fail("The backup file or pg_restore was not found. Install PostgreSQL client tools and verify the backup path.");
    else fail(error.message);
  } finally {
    await rm(temporaryDumpPath, { force: true }).catch(() => {});
  }
}