import { createReadStream, createWriteStream } from "fs";
import { appendFile, open } from "fs/promises";
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { pipeline } from "stream/promises";

const MAGIC = Buffer.from("CFDBACKUP1");
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + IV_LENGTH;

export const getBackupEncryptionKey = () => {
  const encodedKey = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!encodedKey || !/^[0-9a-f]{64}$/i.test(encodedKey)) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be a 64-character hexadecimal key stored in the production secret manager.");
  }
  return Buffer.from(encodedKey, "hex");
};

export const encryptBackup = async (sourcePath, destinationPath) => {
  const key = getBackupEncryptionKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const output = createWriteStream(destinationPath, { mode: 0o600 });
  output.write(MAGIC);
  output.write(iv);
  await pipeline(createReadStream(sourcePath), cipher, output);
  await appendFile(destinationPath, cipher.getAuthTag());
};

export const decryptBackup = async (sourcePath, destinationPath) => {
  const key = getBackupEncryptionKey();
  const handle = await open(sourcePath, "r");
  try {
    const { size } = await handle.stat();
    if (size <= HEADER_LENGTH + TAG_LENGTH) throw new Error("Backup file is incomplete.");
    const header = Buffer.alloc(HEADER_LENGTH);
    const tag = Buffer.alloc(TAG_LENGTH);
    await handle.read(header, 0, HEADER_LENGTH, 0);
    await handle.read(tag, 0, TAG_LENGTH, size - TAG_LENGTH);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Backup file format is invalid.");

    const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(MAGIC.length));
    decipher.setAuthTag(tag);
    await pipeline(
      createReadStream(sourcePath, { start: HEADER_LENGTH, end: size - TAG_LENGTH - 1 }),
      decipher,
      createWriteStream(destinationPath, { mode: 0o600 })
    );
  } finally {
    await handle.close();
  }
};