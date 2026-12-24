// Installation locale (développement) :
//  - unité systemd utilisateur `opencode-gnome-server` (opencode serve partagé, port 4096)
//  - ~/.local/bin/oc : opencode console attaché au serveur partagé, dans le répertoire courant
//  - ~/.local/bin/opencode-gnome + fichier .desktop : lance l'application
// À lancer depuis le shell devenv (gjs et ses typelibs sont capturés depuis l'environnement courant).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, buildCli } from './build.ts';

const BASE_ID = 'io.github.maarekj.OpencodeGnome';
const UNIT = 'opencode-gnome-server.service';
const PORT = 4096;

const root = path.resolve(import.meta.dirname, '..');

/**
 * Variante d'installation, déduite du dossier : `opencode-gnome` = principale ; un worktree
 * (`opencode-gnome-2`) = variante « 2 », installée à côté (lanceur, .desktop et identifiant
 * d'application distincts, pour que les deux apparaissent et tournent en même temps).
 */
const variant = path.basename(root).replace(/^opencode-gnome-?/u, '');
const suffix = variant === '' ? '' : `-${variant}`;
const APP_ID = variant === '' ? BASE_ID : `${BASE_ID}.Dev${variant.replaceAll(/[^A-Za-z0-9]/gu, '')}`;
const LAUNCHER = `opencode-gnome${suffix}`;
const home = os.homedir();
const binDir = path.join(home, '.local', 'bin');
const unitDir = path.join(home, '.config', 'systemd', 'user');
const appsDir = path.join(home, '.local', 'share', 'applications');
const dbusDir = path.join(home, '.local', 'share', 'dbus-1', 'services');

const which = (bin: string): string => {
  const found = (process.env['PATH'] ?? '').split(':').map((d) => path.join(d, bin)).find((p) => fs.existsSync(p));
  if (found === undefined) throw new Error(`${bin} introuvable dans le PATH (lance ce script depuis le shell devenv)`);
  return fs.realpathSync(found);
};
/** Dossiers des outils de la voix (paquets Nix du shell devenv) : le lanceur ne reprend pas le PATH. */
const voiceTools = [...new Set(['whisper-cli', 'piper', 'pw-record'].map((b) => path.dirname(which(b))))].join(':');
/**
 * Schémas GSettings des paquets Nix du shell devenv (GTK 4…) : sans eux, le sélecteur d'émojis
 * (Ctrl+; dans une zone de texte) ne trouve pas son schéma et GLib tue l'application (#185).
 */
const schemaDirs = [
  ...new Set(
    (process.env['XDG_DATA_DIRS'] ?? '')
      .split(':')
      .filter((d) => d.startsWith('/nix/store/'))
      .flatMap((d) => {
        // soit l'entrée pointe déjà dans gsettings-schemas, soit c'est un `share` qui en contient
        const nested = path.join(d, 'gsettings-schemas');
        const sub = fs.existsSync(nested) ? fs.readdirSync(nested).map((n) => path.join(nested, n)) : [];
        return [d, ...sub].map((b) => path.join(b, 'glib-2.0', 'schemas'));
      })
      .filter((d) => fs.existsSync(path.join(d, 'gschemas.compiled'))),
  ),
].join(':');
/** Valeur d'unité systemd entre guillemets, `%` littéral. */
const unitQuote = (s: string): string => `"${s.replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const shq = (s: string): string => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const write = (file: string, content: string, mode = 0o644): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
  fs.chmodSync(file, mode);
  console.log(`  ${file.replace(home, '~')}`);
};

// PATH utilisateur hors devenv : celui de la session, sans les entrées /nix/store du shell devenv.
const userPath = (process.env['PATH'] ?? '')
  .split(':')
  .filter((d) => d !== '' && !d.startsWith('/nix/store/') && !d.includes('/.devenv/'))
  .filter((d, i, all) => all.indexOf(d) === i)
  .join(':');

console.log('build…');
await buildApp();
await buildCli();

console.log('fichiers :');
// serveur partagé et `oc` : installés par l'installation principale uniquement
if (variant === '') write(
  path.join(unitDir, UNIT),
  `[Unit]
Description=Serveur opencode partagé (opencode-gnome)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h
Environment=${unitQuote(`PATH=${userPath}`)}
# accès réseau et mot de passe (fenêtre « Serveur opencode » de l'app) ; local par défaut
Environment=OPENCODE_GNOME_HOST=127.0.0.1
EnvironmentFile=-%h/.config/opencode-gnome/server.env
ExecStart=${unitQuote(which('opencode'))} serve --hostname \${OPENCODE_GNOME_HOST} --port ${PORT}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`,
);

/** Version majeure d'opencode installée (OpenCode 2 : `opencode v2.2.7`). */
const opencodeMajor = (() => {
  try {
    const v = execFileSync(which('opencode'), ['--version'], { encoding: 'utf8' });
    return Number(/(\d+)\./u.exec(v)?.[1] ?? '1');
  } catch {
    return 1;
  }
})();

// mot de passe du serveur : OpenCode 2 en exige toujours un (sinon il en génère un à chaque
// démarrage, inconnu des clients) ; généré une fois, gardé dans server.env (lu par l'unité,
// l'application, `oc` et `ocg`)
const serverEnv = path.join(home, '.config', 'opencode-gnome', 'server.env');
if (variant === '') {
  const env = fs.existsSync(serverEnv) ? fs.readFileSync(serverEnv, 'utf8') : '';
  if (!/^OPENCODE_SERVER_PASSWORD=/mu.test(env)) {
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const pw = Array.from({ length: 24 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    const base = env === '' ? '# Généré par opencode-gnome : lu par opencode-gnome-server.service\nOPENCODE_GNOME_HOST=127.0.0.1\n' : env.endsWith('\n') ? env : `${env}\n`;
    write(serverEnv, `${base}OPENCODE_SERVER_PASSWORD="${pw}"\n`, 0o600);
  }
}

// plugin opencode : environnement direnv du projet dans les commandes shell des sessions
// (lu au démarrage du serveur : redémarrer le serveur partagé pour le prendre en compte).
// Même source pour les deux versions (#174) : OpenCode 1 lit plugins/<nom>.js, OpenCode 2 un
// dossier plugins/<nom>/index.js ; OpenCode 2 chargerait aussi le fichier (deux fois le plugin) :
// seule la forme de la version installée est gardée.
const pluginSource = fs.readFileSync(path.join(root, 'data', 'opencode-plugin', 'direnv.js'), 'utf8');
const pluginsDir = path.join(home, '.config', 'opencode', 'plugins');
const [pluginFile, pluginOther] = opencodeMajor >= 2 ? [path.join(pluginsDir, 'opencode-gnome-direnv', 'index.js'), path.join(pluginsDir, 'opencode-gnome-direnv.js')] : [path.join(pluginsDir, 'opencode-gnome-direnv.js'), path.join(pluginsDir, 'opencode-gnome-direnv')];
const pluginChanged = variant === '' && (!fs.existsSync(pluginFile) || fs.readFileSync(pluginFile, 'utf8') !== pluginSource || fs.existsSync(pluginOther));
if (variant === '') {
  write(pluginFile, pluginSource);
  fs.rmSync(pluginOther, { recursive: true, force: true });
}

// plugin opencode « ui » (#193) : outils d'affichage (ui_chart, ui_table) rendus nativement par
// l'app ; OpenCode 2 uniquement (ctx.tool.transform).
const uiPluginSource = fs.readFileSync(path.join(root, 'data', 'opencode-plugin', 'ui.js'), 'utf8');
const uiPluginFile = path.join(pluginsDir, 'opencode-gnome-ui', 'index.js');
const uiPluginChanged = variant === '' && opencodeMajor >= 2 && (!fs.existsSync(uiPluginFile) || fs.readFileSync(uiPluginFile, 'utf8') !== uiPluginSource);
if (variant === '') {
  if (opencodeMajor >= 2) write(uiPluginFile, uiPluginSource);
  // retour à OpenCode 1 : le plugin ui (API v2 seulement) ne doit pas être chargé
  else fs.rmSync(path.dirname(uiPluginFile), { recursive: true, force: true });
}

if (variant === '') write(
  path.join(binDir, 'oc'),
  `#!/usr/bin/env bash
# opencode console attaché au serveur partagé d'opencode-gnome, dans le répertoire courant.
# Exemples : oc   |   oc --continue   |   oc --session ses_xxx
set -euo pipefail
url="\${OPENCODE_GNOME_URL:-http://127.0.0.1:${PORT}}"
# mot de passe du serveur (accès réseau protégé) : lu par opencode attach (OPENCODE_SERVER_PASSWORD)
env_file="\${XDG_CONFIG_HOME:-$HOME/.config}/opencode-gnome/server.env"
if [ -z "\${OPENCODE_SERVER_PASSWORD:-}" ] && [ -r "$env_file" ]; then
  pw=$(sed -n 's/^OPENCODE_SERVER_PASSWORD="\\(.*\\)"$/\\1/p' "$env_file")
  [ -n "$pw" ] && export OPENCODE_SERVER_PASSWORD="$pw"
fi
auth=()
[ -n "\${OPENCODE_SERVER_PASSWORD:-}" ] && auth=(-u "opencode:$OPENCODE_SERVER_PASSWORD")
if ! curl -sf "\${auth[@]}" "$url${opencodeMajor >= 2 ? '/api/info' : '/global/health'}" >/dev/null 2>&1; then
  systemctl --user start ${UNIT}
  for _ in $(seq 50); do curl -sf "\${auth[@]}" "$url${opencodeMajor >= 2 ? '/api/info' : '/global/health'}" >/dev/null 2>&1 && break; sleep 0.1; done
fi
${
  opencodeMajor >= 2
    ? `# OpenCode 2 : client attaché par --server (mot de passe : OPENCODE_PASSWORD)
export OPENCODE_PASSWORD="\${OPENCODE_SERVER_PASSWORD:-}"
exec opencode --server "$url" "$@" "$PWD"`
    : 'exec opencode attach "$url" --dir "$PWD" "$@"'
}
`,
  0o755,
);

write(
  path.join(binDir, LAUNCHER),
  `#!/usr/bin/env bash
# Lance opencode-gnome (version de développement : ${root}).
export OPENCODE_GNOME_APP_ID=${APP_ID}
# tâches planifiées : unités générées vers la CLI ocg de la même version
export OCG_BIN=${shq(path.join(binDir, `ocg${suffix}`))}
export OCG_NAMESPACE=${shq(variant)}
export GI_TYPELIB_PATH=${shq(process.env['GI_TYPELIB_PATH'] ?? '')}\${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}
# voix : whisper-cli, piper, pw-record / pw-play des paquets Nix de l'app (dictée, lecture)
export OPENCODE_GNOME_TOOLS_PATH=${shq(voiceTools)}
# schémas GSettings du GTK 4 de l'app (sélecteur d'émojis… ; schéma manquant = abandon du processus)
export GSETTINGS_SCHEMA_DIR=${shq(schemaDirs)}\${GSETTINGS_SCHEMA_DIR:+:$GSETTINGS_SCHEMA_DIR}
exec ${shq(which('gjs'))} -m ${shq(path.join(root, 'dist', 'app', 'main.js'))} "$@"
`,
  0o755,
);

// CLI `ocg` : terminaux, liens, tâches (worktree : `ocg-2`, tâches et unités séparées de la version
// principale ; terminaux et liens partagés, comme dans l'application)
const OCG = `ocg${suffix}`;
write(
  path.join(binDir, OCG),
  `#!/usr/bin/env bash
# CLI d'opencode-gnome : terminaux, liens, tâches planifiées (version : ${root}).
export OCG_BIN=${shq(path.join(binDir, OCG))}
export OCG_NAMESPACE=${shq(variant)}
export OPENCODE_GNOME_APP_ID=${APP_ID}
export GI_TYPELIB_PATH=${shq(process.env['GI_TYPELIB_PATH'] ?? '')}\${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}
exec ${shq(which('gjs'))} -m ${shq(path.join(root, 'dist', 'cli', 'ocg.js'))} "$@"
`,
  0o755,
);
// ancienne CLI `ogt` (remplacée par `ocg task`) : retirée
fs.rmSync(path.join(binDir, `ogt${suffix}`), { force: true });
// unités des tâches existantes : régénérées vers le lanceur à jour (`ocg task exec`)
execFileSync(path.join(binDir, OCG), ['task', 'sync'], { stdio: 'inherit' });

// jeton du compte Claude (#167) : `ocg claude refresh` chaque minute (lit l'expiration, ne lance
// claude qu'à son approche) ; installation principale uniquement
const REFRESH = 'opencode-gnome-claude-refresh';
if (variant === '') {
  write(
    path.join(unitDir, `${REFRESH}.service`),
    `[Unit]
Description=Renouvellement du jeton Claude des agents opencode (opencode-gnome)

[Service]
Type=oneshot
Environment=${unitQuote(`PATH=${userPath}`)}
ExecStart=${unitQuote(path.join(binDir, OCG))} claude refresh --quiet
`,
  );
  write(
    path.join(unitDir, `${REFRESH}.timer`),
    `[Unit]
Description=Renouvellement du jeton Claude des agents opencode (chaque minute)

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
`,
  );
}

// Icône (data/icons) installée sous l'identifiant de l'application ; worktree : pastille numérotée.
const iconsDir = path.join(home, '.local', 'share', 'icons', 'hicolor');
const badge =
  variant === ''
    ? ''
    : `  <circle cx="106" cy="106" r="16" fill="#deddda" stroke="#241f31" stroke-width="3"/>
  <text x="106" y="106" dy="0.35em" text-anchor="middle" font-family="Cantarell, sans-serif" font-weight="bold" font-size="${variant.length > 1 ? 13 : 20}" fill="#3d3846">${variant}</text>
`;
const icon = fs.readFileSync(path.join(root, 'data', 'icons', 'app.svg'), 'utf8').replace('</svg>', `${badge}</svg>`);
write(path.join(iconsDir, 'scalable', 'apps', `${APP_ID}.svg`), icon);
write(path.join(iconsDir, 'symbolic', 'apps', `${APP_ID}-symbolic.svg`), fs.readFileSync(path.join(root, 'data', 'icons', 'app-symbolic.svg'), 'utf8'));
try {
  // le thème hicolor n'est relu qu'à la mise à jour de son horodatage
  fs.utimesSync(iconsDir, new Date(), new Date());
} catch {
  // dossier absent : rien à rafraîchir
}

write(
  path.join(appsDir, `${APP_ID}.desktop`),
  `[Desktop Entry]
Type=Application
Name=${variant === '' ? 'opencode' : `opencode (${variant})`}
Comment=Sessions opencode${variant === '' ? '' : ` — worktree ${path.basename(root)}`}
Exec=${path.join(binDir, LAUNCHER)}
Icon=${APP_ID}
Terminal=false
Categories=Development;
StartupNotify=true
DBusActivatable=true
`,
);

// Activation D-Bus : GNOME Shell active les actions des notifications (clic, boutons) via
// org.freedesktop.Application sur le nom de bus de l'application (DBusActivatable=true).
write(
  path.join(dbusDir, `${APP_ID}.service`),
  `[D-BUS Service]
Name=${APP_ID}
Exec=${path.join(binDir, LAUNCHER)} --gapplication-service
`,
);

if (variant === '') {
  console.log('systemd…');
  execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
  execFileSync('systemctl', ['--user', 'enable', '--now', UNIT], { stdio: 'inherit' });
  execFileSync('systemctl', ['--user', 'enable', '--now', `${REFRESH}.timer`], { stdio: 'inherit' });
  // pas de redémarrage : il couperait les sessions en cours des agents
  if (pluginChanged || uiPluginChanged) console.log(`plugin ${[pluginChanged ? "direnv" : "", uiPluginChanged ? "ui" : ""].filter((x) => x !== "").join(" et ")} installé ou mis à jour : redémarrer le serveur partagé quand aucune session ne tourne (systemctl --user restart ${UNIT})`);
  console.log(`ok — serveur : http://127.0.0.1:${PORT}  ·  console : oc  ·  app : ${LAUNCHER}`);
} else {
  console.log(`ok — app : ${LAUNCHER} (« opencode (${variant}) » dans GNOME), même serveur partagé`);
}
