// Plugin opencode installé par opencode-gnome (scripts/install.ts) : outils d'affichage « ui »
// (#193, esprit MCP Apps). L'agent peut montrer un graphique ou un tableau ; opencode-gnome
// reconnaît ces appels d'outils (ui_chart, ui_table) et les rend en widgets natifs dans la
// conversation. Dans le TUI ou un autre client, l'outil rend son résumé texte.
// OpenCode 2 uniquement (ctx.tool.transform).

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Résumé texte d'un graphique (fallback TUI) : une ligne par étiquette. */
function chartText(input) {
  const labels = Array.isArray(input.labels) ? input.labels : [];
  const series = Array.isArray(input.series) ? input.series : [];
  const lines = labels.map((label, i) => {
    const values = series.map((s) => {
      const v = num((Array.isArray(s.values) ? s.values : [])[i]);
      return s.name ? `${s.name}: ${v}` : String(v);
    });
    return `- ${label} — ${values.join(', ')}`;
  });
  return [input.title ? `${input.title} (${input.kind})` : `Graphique (${input.kind})`, ...lines].join('\n');
}

/** Résumé texte d'un tableau (fallback TUI). */
function tableText(input) {
  const columns = Array.isArray(input.columns) ? input.columns : [];
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const all = [columns, ...rows];
  const widths = columns.map((_c, x) => Math.max(...all.map((r) => String(r[x] ?? '').length)));
  const line = (r) => `| ${columns.map((_c, x) => String(r[x] ?? '').padEnd(widths[x])).join(' | ')} |`;
  return [input.title ?? '', line(columns), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)]
    .filter((l) => l !== '')
    .join('\n');
}

import { execFile } from 'node:child_process';

/** Attend la réponse (ou l'annulation) d'un formulaire ; annule le formulaire si l'agent est interrompu. */
async function waitForm(ctx, sessionID, formID, signal) {
  for (;;) {
    if (signal?.aborted) {
      await ctx.session.form.cancel({ sessionID, formID, message: 'Agent interrompu' }).catch(() => {});
      throw new Error('interrompu');
    }
    const detail = await ctx.session.form.get({ sessionID, formID });
    if (detail.state.status === 'answered') return detail.state.answer;
    if (detail.state.status === 'cancelled') return null;
    await new Promise((r) => setTimeout(r, 400));
  }
}

export default {
  id: 'opencode-gnome.ui',
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: 'ui',
        description:
          "Affichage riche pour l'utilisateur : dans opencode-gnome, ces outils rendent un widget natif dans la conversation (ailleurs, leur résumé texte). À utiliser pour présenter des données, pas pour en calculer.",
      });
      editor.add({
        name: 'chart',
        description:
          "Affiche un graphique à l'utilisateur (barres, lignes ou camembert). `labels` : une étiquette par point ; `series` : une ou plusieurs séries de valeurs alignées sur les étiquettes (camembert : première série seulement).",
        input: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['bars', 'lines', 'pie'], description: 'type de graphique' },
            title: { type: 'string', description: 'titre affiché au-dessus' },
            labels: { type: 'array', items: { type: 'string' }, description: 'étiquettes des points (axe X, ou parts du camembert)' },
            series: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'nom de la série (légende)' },
                  values: { type: 'array', items: { type: 'number' }, description: 'une valeur par étiquette' },
                  axis: { type: 'string', enum: ['left', 'right'], description: 'axe des valeurs (droite : échelle indépendante, ex. % face à des volumes)' },
                },
                required: ['values'],
                additionalProperties: false,
              },
              minItems: 1,
            },
          },
          required: ['kind', 'labels', 'series'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => ({ content: chartText(input) }),
      });
      editor.add({
        name: 'stats',
        description:
          "Affiche des chiffres clés à l'utilisateur, en tuiles : valeur mise en avant, libellé, tendance optionnelle (up / down / flat) et détail. Pour des indicateurs (KPI, résultats de tests, mesures), pas pour des séries (ui_chart).",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            stats: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'libellé sous la valeur' },
                  value: { type: 'string', description: 'valeur affichée en grand (ex. « 42 », « 180 ms », « 98 % »)' },
                  trend: { type: 'string', enum: ['up', 'down', 'flat'], description: 'tendance (flèche)' },
                  good: { type: 'boolean', description: 'la tendance est une bonne nouvelle (vert) ou non (rouge) ; absent : neutre' },
                  detail: { type: 'string', description: 'précision discrète (ex. « vs 52 hier »)' },
                },
                required: ['label', 'value'],
                additionalProperties: false,
              },
            },
          },
          required: ['stats'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => {
          const arrow = { up: '↗', down: '↘', flat: '→' };
          const lines = (Array.isArray(input.stats) ? input.stats : []).map((s) => `- ${s.label} : ${s.value}${s.trend ? ` ${arrow[s.trend] ?? ''}` : ''}${s.detail ? ` (${s.detail})` : ''}`);
          return { content: [input.title ?? '', ...lines].filter((l) => l !== '').join('\n') };
        },
      });
      editor.add({
        name: 'diff',
        description:
          "Montre un diff unifié à l'utilisateur (coloré, comme la fenêtre git) SANS l'appliquer : pour proposer un changement, illustrer un correctif. `path` : fichier concerné ; `diff` : le diff unifié (lignes @@, + et -).",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            path: { type: 'string', description: 'chemin du fichier concerné' },
            diff: { type: 'string', description: 'diff unifié (@@, +, -)' },
          },
          required: ['diff'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => ({ content: [input.title ?? '', input.path ?? '', input.diff].filter((l) => l !== '').join('\n') }),
      });
      editor.add({
        name: 'image',
        description:
          "Affiche une image locale à l'utilisateur dans la conversation (capture, schéma, image générée). `path` : chemin absolu d'un fichier image existant.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            path: { type: 'string', description: "chemin absolu de l'image" },
          },
          required: ['path'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => ({ content: `[image : ${input.path}]${input.title ? ` — ${input.title}` : ''}` }),
      });
      editor.add({
        name: 'timeline',
        description:
          "Affiche une frise d'étapes à l'utilisateur (planning, jalons, déroulé d'un incident) : chaque étape a un libellé, et en option un moment (`when`), un état (done / current / todo / failed) et un détail.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            steps: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  when: { type: 'string', description: 'moment (« 10 h 30 », « S12 », « mars »…) ' },
                  status: { type: 'string', enum: ['done', 'current', 'todo', 'failed'], description: 'état de l\'étape (défaut : todo)' },
                  detail: { type: 'string', description: 'précision sous le libellé' },
                },
                required: ['label'],
                additionalProperties: false,
              },
            },
          },
          required: ['steps'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => {
          const mark = { done: '✓', current: '▶', todo: '○', failed: '✗' };
          const lines = (Array.isArray(input.steps) ? input.steps : []).map((st) => `${mark[st.status] ?? '○'} ${st.when ? `${st.when} — ` : ''}${st.label}${st.detail ? ` (${st.detail})` : ''}`);
          return { content: [input.title ?? '', ...lines].filter((l) => l !== '').join('\n') };
        },
      });
      editor.add({
        name: 'tree',
        description:
          "Affiche une arborescence repliable à l'utilisateur (structure de fichiers, hiérarchie, plan). Chaque nœud : `label`, et en option `detail` et `children` (liste de nœuds de la même forme, profondeur libre).",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            nodes: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                description: 'nœud : { label, detail?, children?: [nœuds de la même forme] }',
                properties: {
                  label: { type: 'string' },
                  detail: { type: 'string' },
                  children: { type: 'array', items: { type: 'object', additionalProperties: true } },
                },
                required: ['label'],
                additionalProperties: false,
              },
            },
          },
          required: ['nodes'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => {
          const lines = [];
          const walk = (nodes, depth) => {
            if (depth > 10 || !Array.isArray(nodes)) return;
            for (const n of nodes) {
              if (typeof n?.label !== 'string') continue;
              lines.push(`${'  '.repeat(depth)}- ${n.label}${typeof n.detail === 'string' && n.detail !== '' ? ` — ${n.detail}` : ''}`);
              walk(n.children, depth + 1);
            }
          };
          walk(input.nodes, 0);
          return { content: [input.title ?? '', ...lines].filter((l) => l !== '').join('\n') };
        },
      });
      editor.add({
        name: 'notify',
        description:
          "Envoie une notification de bureau GNOME à l'utilisateur (visible même si la fenêtre est fermée) : fin d'une tâche longue, événement important. À utiliser avec parcimonie.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            body: { type: 'string', description: 'texte sous le titre' },
          },
          required: ['title'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => {
          const title = String(input.title);
          const body = String(input.body ?? '');
          // gdbus (glib, toujours présent sur GNOME) ; notify-send en repli
          const run = (cmd, args) => new Promise((resolve) => {
            execFile(cmd, args, (err) => resolve(err ?? null));
          });
          const viaGdbus = await run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.Notify', '--', 'opencode', '0', '', title, body, '[]', '{}', '8000']);
          if (viaGdbus === null) return { content: `Notification envoyée : ${title}` };
          const viaNotifySend = await run('notify-send', ['--app-name=opencode', '--', title, body]);
          if (viaNotifySend === null) return { content: `Notification envoyée : ${title}` };
          return { content: `Notification impossible : ${viaGdbus.message} ; ${viaNotifySend.message}` };
        },
      });
      editor.add({
        name: 'progress',
        description:
          "Affiche une barre d'avancement à l'utilisateur : `value` (et `total`, sinon value est un pourcentage 0-100). Rappeler l'outil avec de nouvelles valeurs ajoute une barre à jour.",
        input: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'ce qui avance (« Migration des fichiers »)' },
            value: { type: 'number' },
            total: { type: 'number', description: 'si présent : avancement = value / total' },
          },
          required: ['value'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => {
          const pct = typeof input.total === 'number' && input.total > 0 ? Math.round((input.value / input.total) * 100) : Math.round(input.value);
          return { content: `${input.label ?? 'Avancement'} : ${Math.max(0, Math.min(100, pct))} %${typeof input.total === 'number' ? ` (${input.value}/${input.total})` : ''}` };
        },
      });
      editor.add({
        name: 'annotate',
        description:
          "Soumet un texte (plan, proposition, brouillon) à l'annotation de l'utilisateur et ATTEND ses retours : dans opencode-gnome il commente des passages dans une fenêtre dédiée ; ailleurs il répond en texte libre. Renvoie ses annotations. À utiliser avant d'exécuter un plan important.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'ce qui est soumis (« Plan de migration »)' },
            text: { type: 'string', description: 'le texte à annoter (markdown bienvenu)' },
          },
          required: ['text'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input, context) => {
          const form = await ctx.session.form.create({
            sessionID: context.sessionID,
            title: input.title ?? 'Annoter la proposition',
            metadata: { tool: { id: context.id }, kind: 'opencode-gnome.annotate', text: input.text },
            fields: [{ key: 'annotations', type: 'string', title: input.title ?? 'Annoter la proposition', description: 'Tes retours sur le texte proposé', required: true }],
          });
          const answer = await waitForm(ctx, context.sessionID, form.id, context.signal);
          if (answer === null) return { content: "L'utilisateur a annulé l'annotation." };
          return { content: String(answer['annotations']) };
        },
      });
      editor.add({
        name: 'file',
        description:
          "Demande un fichier ou un dossier à l'utilisateur (sélecteur natif dans opencode-gnome, chemin tapé ailleurs) et ATTEND sa réponse. Renvoie le chemin choisi.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'ce qui est demandé (« Choisis le fichier de config »)' },
            kind: { type: 'string', enum: ['file', 'folder'], description: 'fichier (défaut) ou dossier' },
          },
          required: ['title'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input, context) => {
          const form = await ctx.session.form.create({
            sessionID: context.sessionID,
            title: input.title,
            metadata: { tool: { id: context.id }, kind: 'opencode-gnome.file', select: input.kind ?? 'file' },
            fields: [{ key: 'path', type: 'string', title: input.title, description: 'Chemin absolu', required: true }],
          });
          const answer = await waitForm(ctx, context.sessionID, form.id, context.signal);
          if (answer === null) return { content: "L'utilisateur a annulé la sélection." };
          return { content: `Chemin choisi : ${String(answer['path'])}` };
        },
      });
      editor.add({
        name: 'preview',
        description:
          "Affiche un aperçu HTML rendu (maquette, page, SVG, composant) à l'utilisateur, dans un cadre confiné : JavaScript désactivé, pas d'accès réseau (styles inline bienvenus, pas de ressources distantes). Hors opencode-gnome, seul le source est montré.",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            html: { type: 'string', description: 'le HTML à rendre' },
          },
          required: ['html'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => ({ content: `Aperçu HTML (${String(input.html).length} caractères)${input.title ? ` — ${input.title}` : ''}` }),
      });
      editor.add({
        name: 'table',
        description:
          "Affiche un tableau de données à l'utilisateur. `columns` : les en-têtes ; `rows` : les lignes (cellules texte, alignées sur les colonnes).",
        input: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'titre affiché au-dessus' },
            columns: { type: 'array', items: { type: 'string' }, minItems: 1 },
            rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          },
          required: ['columns', 'rows'],
          additionalProperties: false,
        },
        options: { namespace: 'ui', codemode: false },
        execute: async (input) => ({ content: tableText(input) }),
      });
    });
  },
};
