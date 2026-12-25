// Bandeau des tâches de fond (#197), partie pure : résumé d'une commande, sortie nettoyée.
import { abbreviate, isLong, parseShell, type Step } from './shell.ts';

/** Étapes de préparation : jamais ce que l'on attend. */
const SETUP = new Set(['cd', 'pushd', 'export', 'set', 'source', '.', 'unset']);

const stepText = (s: Step): string => s.words.filter((w) => w.kind !== 'redirect').map((w) => (isLong(w) ? abbreviate(w) : w.text)).join(' ');

/** Étape sans intérêt pour le résumé (`cd …`, affectation seule, commentaire). */
function isSetup(s: Step): boolean {
  const main = s.words.find((w) => w.kind === 'command' || w.kind === 'group');
  return main === undefined || SETUP.has(main.text);
}

/**
 * Partie utile d'une commande, sur une ligne : première étape qui n'est pas de la préparation, sans
 * ses filtres (`| grep …`), ses redirections ni `devenv shell --` ; « … » s'il y a d'autres étapes.
 */
export function commandSummary(command: string): string {
  const flat = command.trim().split('\n')[0] ?? '';
  let steps: Step[];
  try {
    steps = parseShell(command);
  } catch {
    return flat;
  }
  const own = steps.filter((s) => s.op !== '|' && s.op !== '|&');
  const useful = own.filter((s) => !isSetup(s));
  const first = useful[0];
  if (first === undefined) return flat;
  const text = stepText(first).replace(/^devenv shell -- /u, '').replaceAll(/\s+/gu, ' ');
  return useful.length > 1 ? `${text} …` : text;
}

// CSI (couleurs, curseur), OSC (titre, liens) et échappements courts
// eslint-disable-next-line no-control-regex
const ANSI = /\u001B(?:\[[\d;?<=>]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[()][A-Z0-9]|[=>A-Z78])/gu;

/** Ligne réécrite par des `\r` (progression) : dernier état. Pas d'expression rationnelle : quadratique sur une longue ligne. */
function lastState(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === '\r') end -= 1;
  return line.slice(line.lastIndexOf('\r', end - 1) + 1, end);
}

/** Sortie lisible : sans séquences d'échappement ni caractères de contrôle, progressions réduites. */
export const cleanOutput = (raw: string): string =>
  raw
    .replaceAll(ANSI, '')
    .split('\n')
    .map((l) => (l.includes('\r') ? lastState(l) : l))
    .join('\n')
    // caractères de contrôle restants (sauf tabulation et saut de ligne)
    .replaceAll(/[^\P{Cc}\t\n]/gu, '');

/** Lignes coupées à `max` caractères (« … ») : mettre en page une ligne démesurée fige GTK (#192). */
export const clipLines = (text: string, max: number): string =>
  text
    .split('\n')
    .map((l) => (l.length > max ? `${l.slice(0, max)}…` : l))
    .join('\n');

/** Lignes démesurées passées à la ligne tous les `max` caractères (rien n'est perdu). */
export const wrapLines = (text: string, max: number): string =>
  text
    .split('\n')
    .map((l) => (l.length > max ? (l.match(new RegExp(`.{1,${max}}`, 'gsu')) ?? []).join('\n') : l))
    .join('\n');

/** Appel d'outil d'une commande : l'agent l'attend, ou elle a été passée en arrière-plan ; null : appel inconnu. */
export function shellPlace(tool?: { readonly status: string; readonly output: string }): 'waited' | 'foreground' | 'background' | null {
  if (tool === undefined) return null;
  if (tool.status === 'running' || tool.status === 'streaming') return 'waited';
  return tool.output.startsWith('Command moved to the background') ? 'background' : 'foreground';
}

/** Les `n` dernières lignes non vides en fin de texte. */
export const lastLines = (text: string, n: number): string => text.trimEnd().split('\n').slice(-n).join('\n');

/** « @explore · Description » à partir de « Description (@explore subagent) » ; le titre sinon. */
export function subagentTitle(title: string): string {
  const m = /^(.*) \(@(\S+) subagent\)$/u.exec(title);
  return m === null ? title : `@${m[2] ?? ''} · ${m[1] ?? ''}`;
}

/** Commande terminée : libellé (« terminée », « échec (code 3) », « délai dépassé », « arrêtée »). */
export function endLabel(status: string, exit?: number): { ok: boolean; label: string } {
  if (status === 'timeout') return { ok: false, label: 'délai dépassé' };
  if (status === 'killed') return { ok: false, label: 'arrêtée' };
  if ((exit ?? 0) !== 0) return { ok: false, label: `échec (code ${String(exit)})` };
  return { ok: true, label: 'terminée' };
}
