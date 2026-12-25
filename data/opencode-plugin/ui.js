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
