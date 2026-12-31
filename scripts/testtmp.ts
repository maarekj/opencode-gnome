// Dossier temporaire d'une suite de tests (#210) : un par lancement, passé en `TMPDIR` aux processus
// lancés (Python et GLib y créent leurs dossiers), supprimé à la fin. Seul ce dossier est touché :
// une autre suite peut tourner en parallèle.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Crée le dossier du lancement. Préfixe court : les chemins de sockets Unix sont limités à 108 caractères. */
export const createRunDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** Supprime un dossier ; nouveaux essais si un processus en train de s'arrêter y écrit encore. */
export const removeDir = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

let interrupted = false;
const note = (): void => {
  interrupted = true;
};

/**
 * Ctrl+C ou terminal fermé : les processus lancés reçoivent le signal et s'arrêtent, ce script
 * continue jusqu'à son nettoyage.
 */
export function surviveInterrupt(): void {
  process.on('SIGINT', note);
  process.on('SIGHUP', note);
}

/** Vrai si un signal est arrivé, y compris pendant un `spawnSync` (qui retarde les gestionnaires). */
export async function wasInterrupted(): Promise<boolean> {
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
  return interrupted;
}
