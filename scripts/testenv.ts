// Environnement des tests et des captures : les variables héritées de l'application installée
// (terminal intégré, terminal zellij, shell d'un agent) n'y passent pas.

/**
 * Lanceurs installés (`OCG_*`, `OPENCODE_GNOME_*` : cf. scripts/install.ts) et zellij parent. Une
 * `OCG_NAMESPACE` héritée, même vide, ferait appeler le vrai `systemctl` (#207).
 */
const INHERITED = /^(?:OCG_|OPENCODE_GNOME_|ZELLIJ)/u;

/** Suite de tests : aucune de ces variables, chaque test pose les siennes. */
export const testEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.test(k)));

/**
 * Captures : `OPENCODE_GNOME_URL`, `OPENCODE_GNOME_TEST_*`… sont choisies en ligne de commande, donc
 * gardées ; celles du lanceur sont retirées, sauf l'espace de noms `test`, demandé exprès.
 */
export function screenshotEnv(): NodeJS.ProcessEnv {
  if (process.env['OCG_NAMESPACE'] === 'test') return process.env;
  const launcher = new Set(['OCG_NAMESPACE', 'OCG_BIN', 'OPENCODE_GNOME_APP_ID']);
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !launcher.has(k)));
}
