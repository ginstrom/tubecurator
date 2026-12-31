// The dashboard and background both buffer a complete snapshot.
export const backupBytes = 32 * 1024 * 1024;
export function fitsBackup(json: string) {
  return json.length <= backupBytes && new Blob([json]).size <= backupBytes;
}
