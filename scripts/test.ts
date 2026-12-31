// Tests GJS sous Xvfb, bundlés par esbuild :
// 1. specs unitaires jasmine-gjs (specs/*.spec.ts, describe / it / expect) ;
// 2. tests GTK (tests/*.ts) : échec sur avertissement GTK, délai dépassé (boucle infinie) ou
//    absence de « TEST OK ».
// `pnpm test specs/git.spec.ts` : une seule spec (les tests GTK ne sont alors pas lancés).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { testEnv } from './testenv.ts';
import { createRunDir, removeDir, surviveInterrupt, wasInterrupted } from './testtmp.ts';

const root = path.resolve(import.meta.dirname, '..');
const ENV = ['GDK_BACKEND=x11', 'GSK_RENDERER=cairo', 'GTK_A11Y=none', 'OPENCODE_GNOME_SANDBOX=1'];

/** Lance les tests dans l'environnement `env` ; renvoie le code de sortie. */
async function suite(env: NodeJS.ProcessEnv): Promise<number> {
  // ---------------------------------------------------------------- specs jasmine-gjs
  const only = process.argv.slice(2).filter((a) => a.endsWith('.spec.ts'));
  const specsOut = path.join(root, 'dist', 'specs');
  fs.rmSync(specsOut, { recursive: true, force: true });
  const specs =
    only.length > 0
      ? only.map((s) => path.resolve(s))
      : fs
          .readdirSync(path.join(root, 'specs'))
          .filter((f) => f.endsWith('.spec.ts'))
          .map((f) => path.join(root, 'specs', f));
  await build({ entryPoints: specs, outdir: specsOut, bundle: true, format: 'esm', target: 'es2022', external: ['gi://*', 'system', 'cairo'], logLevel: 'warning' });
  const jasmine = spawnSync('xvfb-run', ['-a', 'env', ...ENV, 'jasmine', '--module', '--no-config', specsOut], { stdio: 'inherit', env });
  if (await wasInterrupted()) return 130;
  if (jasmine.status !== 0) {
    console.log('ÉCHEC specs jasmine');
    return 1;
  }
  if (only.length > 0) return 0;

  // ---------------------------------------------------------------- tests GTK
  const out = path.join(root, 'dist', 'tests');
  const tests = fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.ts'));
  const file = (t: string): string => path.join(out, t.replace(/\.ts$/u, '.js'));
  await Promise.all(
    tests.map((t) => build({ entryPoints: [path.join(root, 'tests', t)], outfile: file(t), bundle: true, format: 'esm', target: 'es2022', external: ['gi://*', 'system', 'gettext', 'cairo'], tsconfigRaw: { compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'gnim/gtk4', experimentalDecorators: false } }, logLevel: 'warning' })),
  );
  let failed = 0;
  for (const t of tests) {
    // --foreground : gjs reçoit aussi Ctrl+C
    const res = spawnSync('xvfb-run', ['-a', 'env', ...ENV, 'timeout', '--foreground', '10', 'gjs', '-m', file(t)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
    // oxlint-disable-next-line no-await-in-loop -- tests lancés l'un après l'autre
    if (await wasInterrupted()) return 130;
    const output = `${res.stdout}${res.stderr}`;
    const warnings = output.split('\n').filter((l) => /Gtk-(WARNING|CRITICAL)/u.test(l));
    const ok = res.status === 0 && output.includes('TEST OK') && warnings.length === 0;
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'ÉCHEC'} ${t}${ok ? '' : ` (code ${res.status ?? 'délai'}, ${warnings.length} avertissement(s))\n${warnings.slice(0, 3).join('\n')}`}`);
  }
  return failed > 0 ? 1 : 0;
}

surviveInterrupt();
// dossier du lancement, TMPDIR des tests : supprimé quelle que soit la sortie (#210)
const runDir = createRunDir('og-test-');
let code = 1;
try {
  code = await suite({ ...testEnv(), TMPDIR: runDir });
} finally {
  removeDir(runDir);
}
process.exit(code);
