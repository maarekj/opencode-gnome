// Tests de bout en bout (e2e/test_*.py, pytest + dogtail) : l'application est construite puis
// pilotée par l'accessibilité sur un écran virtuel, avec un bus D-Bus et un bus d'accessibilité
// privés (rien ne touche la session de l'utilisateur). Seul opencode est simulé
// (scripts/fake-opencode.ts, un par test).
// Usage : node scripts/e2e.ts [arguments pytest, ex. -k permission]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, buildCli } from './build.ts';
import { testEnv } from './testenv.ts';
import { createRunDir, removeDir, surviveInterrupt } from './testtmp.ts';

const root = path.resolve(import.meta.dirname, '..');
await buildApp();
await buildCli();

// posé par devenv.nix (at-spi2-core)
const libexec = process.env['ATSPI_LIBEXEC'];
if (libexec === undefined) throw new Error('ATSPI_LIBEXEC absent : lance `pnpm e2e` dans le shell devenv');
const pytest = ['python3', '-B', '-m', 'pytest', '-p', 'no:cacheprovider', '-q', '-W', 'ignore::DeprecationWarning', '-W', 'ignore::gi.PyGIDeprecationWarning', path.join(root, 'e2e'), ...process.argv.slice(2)].map((a) => `'${a.replaceAll("'", String.raw`'\''`)}'`).join(' ');
const script = [
  // accessibilité activée (désactivée dans les autres tests), bac à sable
  'export GDK_BACKEND=x11 GSK_RENDERER=cairo GTK_A11Y=atspi GDK_DEBUG=no-portals GIO_USE_VFS=local OPENCODE_GNOME_SANDBOX=1 NO_AT_BRIDGE=0 GSETTINGS_BACKEND=memory',
  // bus d'accessibilité et registre AT-SPI lancés à la main (pas de systemd dans le bus privé)
  `'${libexec}/at-spi-bus-launcher' --launch-immediately & sleep 0.5`,
  `'${libexec}/at-spi2-registryd' --use-gnome-session=false & sleep 0.5`,
  // code de pytest conservé : les démons AT-SPI tués à la fin ne doivent pas le masquer
  `${pytest}; code=$?`,
  'kill $(jobs -p) 2>/dev/null; wait 2>/dev/null',
  'exit $code',
].join('\n');
surviveInterrupt();
// dossier du lancement, TMPDIR de pytest (#210)
const runDir = createRunDir('og-e2e-');
// dossier d'exécution privé, posé avant le bus D-Bus : aucun service qu'il active (gvfs, dconf…)
// ne touche /run/user de l'utilisateur
const runtime = path.join(runDir, 'run');
fs.mkdirSync(runtime, { mode: 0o700 });

/** Processus lancés pendant la suite : leur dossier d'exécution est le sien (variable héritée). */
function leftovers(): number[] {
  return fs.readdirSync('/proc').flatMap((pid) => {
    if (!/^\d+$/u.test(pid) || Number(pid) === process.pid) return [];
    try {
      return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`XDG_RUNTIME_DIR=${runtime}`) ? [Number(pid)] : [];
    } catch {
      // processus terminé, ou d'un autre utilisateur
      return [];
    }
  });
}

/** Arrête ce qui survit à la suite : sessions zellij et leurs commandes, même après un échec (#208). */
function stopLeftovers(): void {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    for (const pid of leftovers()) {
      try {
        process.kill(pid, signal);
      } catch {
        // terminé entre-temps
      }
    }
    for (let i = 0; i < 20 && leftovers().length > 0; i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

const res = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', 'dbus-run-session', '--', 'bash', '-c', script], { stdio: 'inherit', cwd: root, env: { ...testEnv(), XDG_RUNTIME_DIR: runtime, TMPDIR: runDir, GIO_USE_VFS: 'local', GSETTINGS_BACKEND: 'memory' } });
stopLeftovers();
removeDir(runtime);
// tests en échec (code 1 de pytest ; interruption : 2) : leurs dossiers (app.log, réglages) sont
// gardés à la place de ceux du précédent lancement en échec de ce dépôt
const kept = path.join(os.tmpdir(), `og-e2e-echec-${path.basename(root)}`);
if (res.status === 1 && fs.readdirSync(runDir).length > 0) {
  removeDir(kept);
  fs.renameSync(runDir, kept);
  console.log(`Dossiers des tests en échec (app.log, test.txt) : ${kept}`);
} else removeDir(runDir);
process.exit(res.status ?? 1);
