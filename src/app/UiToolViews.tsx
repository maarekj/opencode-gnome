// Rendu natif des outils « ui » du plugin opencode-gnome-ui (#193, esprit MCP Apps) :
// ui_chart (barres, lignes, camembert, dessin Cairo) et ui_table (tableau), affichés dans la
// conversation à la place de la ligne d'outil générique. Entrée invalide : rendu générique.
import type cairo from 'cairo';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import * as z from 'zod/mini';
import type { ToolCall } from '../shared/conversation.ts';
import { esc } from '../shared/format.ts';
import { markdownTable } from './Markdown.tsx';

const Serie = z.object({ name: z.optional(z.string()), values: z.array(z.number()) });
const Chart = z.object({
  kind: z.enum(['bars', 'lines', 'pie']),
  title: z.optional(z.string()),
  labels: z.array(z.string()),
  series: z.array(Serie),
});
const Table = z.object({
  title: z.optional(z.string()),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
});
type ChartData = z.output<typeof Chart>;

/** Palette GNOME (accent en tête), identique en clair et en sombre. */
const PALETTE = ['#3584e4', '#33d17a', '#f6d32d', '#ff7800', '#9141ac', '#e01b24', '#986a44', '#62a0ea'];

const color = (i: number): string => PALETTE[i % PALETTE.length] ?? '#3584e4';

function setSource(cr: cairo.Context, hex: string, alpha = 1): void {
  const v = (at: number): number => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  cr.setSourceRGBA(v(1), v(3), v(5), alpha);
}

/** « 1 200 », « 0,5 » : format des valeurs (axe, infobulles). */
const fmt = (v: number): string => v.toLocaleString('fr-FR', { maximumFractionDigits: 2 });

const HEIGHT = 200;
const PAD = { top: 8, bottom: 8, side: 10 };

/** Graduations « rondes » de l'axe des valeurs : pas en 1, 2 ou 5 × 10^k, zéro inclus. */
function ticks(vmin: number, vmax: number): number[] {
  const span = vmax - vmin || 1;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(vmin / step) * step; v <= vmax + step / 100; v += step) out.push(Math.abs(v) < step / 100 ? 0 : v);
  return out;
}

/** Texte dessiné avec la police du widget (graduations de l'axe). */
function drawText(widget: Gtk.Widget, cr: cairo.Context, text: string, x: number, y: number, align: 'right' | 'left'): void {
  const layout = widget.create_pango_layout(text);
  const [w, h] = layout.get_pixel_size();
  const c = widget.get_color();
  cr.setSourceRGBA(c.red, c.green, c.blue, 0.65);
  cr.moveTo(align === 'right' ? x - w : x, y - h / 2);
  PangoCairo.show_layout(cr, layout);
}

/** Bornes (zéro inclus) et étendue des valeurs. */
function bounds(d: ChartData): { vmin: number; vmax: number; span: number } {
  const values = d.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const vmax = Math.max(0, ...values);
  const vmin = Math.min(0, ...values);
  return { vmin, vmax, span: vmax - vmin || 1 };
}

/** Largeur réservée aux graduations (plus large valeur formatée + marge). */
function axisWidth(widget: Gtk.Widget, d: ChartData): number {
  const { vmin, vmax } = bounds(d);
  const widths = ticks(vmin, vmax).map((t) => widget.create_pango_layout(fmt(t)).get_pixel_size()[0]);
  return Math.max(0, ...widths) + 8;
}

/** Barres ou lignes : les points sont au centre de chaque groupe (alignés sur les étiquettes). */
function drawBarsOrLines(widget: Gtk.Widget, cr: cairo.Context, width: number, height: number, d: ChartData, left: number, hovered: number | null = null): void {
  const { vmin, vmax, span } = bounds(d);
  const w = width - left - PAD.side;
  const h = height - PAD.top - PAD.bottom;
  const n = Math.max(1, d.labels.length);
  const group = w / n;
  const yOf = (v: number): number => PAD.top + h - ((v - vmin) / span) * h;
  const fg = widget.get_color();
  // groupe survolé : bande en surbrillance
  if (hovered !== null) {
    cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.08);
    cr.rectangle(left + hovered * group, PAD.top, group, h);
    cr.fill();
  }
  // grille et graduations de l'axe des valeurs
  for (const t of ticks(vmin, vmax)) {
    cr.setSourceRGBA(fg.red, fg.green, fg.blue, t === 0 ? 0.3 : 0.1);
    cr.setLineWidth(1);
    cr.moveTo(left, yOf(t) + 0.5);
    cr.lineTo(left + w, yOf(t) + 0.5);
    cr.stroke();
    drawText(widget, cr, fmt(t), left - 5, yOf(t), 'right');
  }
  if (d.kind === 'bars') {
    const m = Math.max(1, d.series.length);
    const bar = Math.max(2, (group * 0.72) / m);
    d.series.forEach((s, si) => {
      setSource(cr, color(si));
      s.values.slice(0, n).forEach((v, i) => {
        if (!Number.isFinite(v)) return;
        const x = left + i * group + group * 0.14 + si * bar;
        const y0 = yOf(0);
        const y1 = yOf(v);
        cr.rectangle(x, Math.min(y0, y1), bar * 0.92, Math.max(1, Math.abs(y0 - y1)));
        cr.fill();
      });
    });
    return;
  }
  const xOf = (i: number): number => left + i * group + group / 2;
  d.series.forEach((s, si) => {
    setSource(cr, color(si));
    cr.setLineWidth(2);
    let started = false;
    s.values.slice(0, n).forEach((v, i) => {
      if (!Number.isFinite(v)) {
        started = false;
        return;
      }
      if (started) cr.lineTo(xOf(i), yOf(v));
      else cr.moveTo(xOf(i), yOf(v));
      started = true;
    });
    cr.stroke();
    s.values.slice(0, n).forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      cr.arc(xOf(i), yOf(v), 3, 0, 2 * Math.PI);
      cr.fill();
    });
  });
}

function drawPie(cr: cairo.Context, width: number, height: number, d: ChartData, hovered: number | null = null): void {
  const values = (d.series[0]?.values ?? []).map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return;
  const r = Math.min(width, height) / 2 - 8;
  const cx = width / 2;
  const cy = height / 2;
  let angle = -Math.PI / 2;
  values.forEach((v, i) => {
    const slice = (v / total) * 2 * Math.PI;
    setSource(cr, color(i), i === hovered ? 0.75 : 1);
    cr.moveTo(cx, cy);
    cr.arc(cx, cy, r, angle, angle + slice);
    cr.closePath();
    cr.fill();
    angle += slice;
  });
}

/** Lignes de l'étiquette de survol d'un groupe : « T2 », puis « 2025 : 12 » par série. */
function groupHoverLines(d: ChartData, i: number): string[] {
  const parts = d.series.map((s) => {
    const v = s.values[i];
    const value = v === undefined || !Number.isFinite(v) ? '—' : fmt(v);
    return s.name === undefined || s.name === '' ? value : `${s.name} : ${value}`;
  });
  return [d.labels[i] ?? '', ...parts].filter((l) => l !== '');
}

/** Part du camembert sous (x, y), ou null hors du disque. */
function sliceAt(d: ChartData, x: number, y: number, width: number, height: number): number | null {
  const values = (d.series[0]?.values ?? []).map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = values.reduce((a, b) => a + b, 0);
  const r = Math.min(width, height) / 2 - 8;
  const dx = x - width / 2;
  const dy = y - height / 2;
  if (total <= 0 || Math.hypot(dx, dy) > r) return null;
  // parts dessinées depuis -90° dans le sens horaire
  const angle = (Math.atan2(dy, dx) + Math.PI / 2 + 2 * Math.PI) % (2 * Math.PI);
  let acc = 0;
  for (const [i, v] of values.entries()) {
    acc += (v / total) * 2 * Math.PI;
    if (angle <= acc) return i;
  }
  return null;
}

/**
 * Étiquette dessinée près du curseur (affichage immédiat, sans le délai des infobulles GTK) :
 * fond sombre semi-opaque et texte clair, lisible dans les deux thèmes.
 */
function drawHoverLabel(widget: Gtk.Widget, cr: cairo.Context, lines: string[], x: number, y: number, width: number): void {
  const layout = widget.create_pango_layout(lines.join('\n'));
  const [tw, th] = layout.get_pixel_size();
  const margin = 8;
  const bx = Math.max(2, Math.min(x + 14, width - tw - margin * 2 - 2));
  const by = Math.max(2, y - th - margin * 2 - 10);
  cr.setSourceRGBA(0.1, 0.1, 0.1, 0.85);
  cr.rectangle(bx, by, tw + margin * 2, th + margin * 2);
  cr.fill();
  cr.setSourceRGBA(1, 1, 1, 0.95);
  cr.moveTo(bx + margin, by + margin);
  PangoCairo.show_layout(cr, layout);
}

/** Légende : pastille de couleur + nom (séries nommées, ou parts du camembert avec pourcentage). */
function legend(entries: readonly { name: string; index: number }[]): Gtk.Widget {
  const box = new Gtk.FlowBox({ selectionMode: Gtk.SelectionMode.NONE, columnSpacing: 12, rowSpacing: 2, maxChildrenPerLine: 6, halign: Gtk.Align.CENTER });
  for (const e of entries) {
    const row = new Gtk.Box({ spacing: 6 });
    const dot = new Gtk.DrawingArea({ widthRequest: 10, heightRequest: 10, valign: Gtk.Align.CENTER });
    const hex = color(e.index);
    dot.set_draw_func((_a, cr, w, h) => {
      setSource(cr, hex);
      cr.arc(w / 2, h / 2, Math.min(w, h) / 2, 0, 2 * Math.PI);
      cr.fill();
    });
    row.append(dot);
    row.append(new Gtk.Label({ label: e.name, ellipsize: Pango.EllipsizeMode.END, maxWidthChars: 40, cssClasses: ['caption', 'dim-label'] }));
    box.append(row);
  }
  return box;
}

/** « Ventes — T1 : 10 / 12, T2 : … » (accessibilité du dessin). */
function chartSummary(d: ChartData): string {
  const lines = d.labels.map((label, i) => `${label} : ${d.series.map((s) => s.values[i] ?? 0).join(' / ')}`);
  return [d.title === undefined || d.title === '' ? 'Graphique' : d.title, ...lines].join(' — ');
}

/** Rendu texte du graphique (bouton « texte » : copiable) — même forme que le fallback du plugin. */
function chartText(d: ChartData): string {
  const lines = d.labels.map((label, i) => {
    const values = d.series.map((s) => {
      const v = s.values[i];
      const value = v === undefined || !Number.isFinite(v) ? '—' : fmt(v);
      return s.name === undefined || s.name === '' ? value : `${s.name} : ${value}`;
    });
    return `- ${label} — ${values.join(', ')}`;
  });
  return [d.title === undefined || d.title === '' ? `Graphique (${d.kind})` : d.title, ...lines].join('\n');
}

function chartWidget(d: ChartData): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, cssClasses: ['card', 'ui-chart'], marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], marginTop: 10 }));
  /** dessin (graphique, axe, légende) ou texte copiable, au choix du bouton */
  const stack = new Gtk.Stack({ transitionType: Gtk.StackTransitionType.CROSSFADE });
  const chart = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 });
  const area = new Gtk.DrawingArea({ hexpand: true, heightRequest: HEIGHT, accessibleRole: Gtk.AccessibleRole.IMG });
  area.update_property([Gtk.AccessibleProperty.LABEL], [chartSummary(d)]);
  // largeur des graduations : calculée au premier dessin (police du thème connue)
  let left = PAD.side;
  /** position du curseur dans le dessin (null : pas de survol) */
  let hover: { x: number; y: number } | null = null;
  area.set_draw_func((_a, cr, width, height) => {
    if (d.kind === 'pie') {
      const slice = hover === null ? null : sliceAt(d, hover.x, hover.y, width, height);
      drawPie(cr, width, height, d, slice);
      if (hover !== null && slice !== null) {
        const values = d.series[0]?.values ?? [];
        const total = values.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
        const v = values[slice] ?? 0;
        drawHoverLabel(area, cr, [`${d.labels[slice] ?? ''} — ${fmt(v)} (${total > 0 ? Math.round((v / total) * 100) : 0} %)`], hover.x, hover.y, width);
      }
      return;
    }
    left = PAD.side + axisWidth(area, d);
    axis.marginStart = left;
    const n = Math.max(1, d.labels.length);
    const w = width - left - PAD.side;
    const i = hover === null || hover.x < left || hover.x > left + w || w <= 0 ? null : Math.min(n - 1, Math.max(0, Math.floor(((hover.x - left) / w) * n)));
    drawBarsOrLines(area, cr, width, height, d, left, i);
    if (hover !== null && i !== null) drawHoverLabel(area, cr, groupHoverLines(d, i), hover.x, hover.y, width);
  });
  // survol : étiquette immédiate (pas le délai des infobulles GTK) et groupe mis en évidence
  const motion = new Gtk.EventControllerMotion();
  motion.connect('motion', (_c: Gtk.EventControllerMotion, x: number, y: number) => {
    hover = { x, y };
    area.queue_draw();
  });
  motion.connect('leave', () => {
    hover = null;
    area.queue_draw();
  });
  area.add_controller(motion);
  chart.append(area);
  // étiquettes de l'axe : de vrais labels, homogènes comme les groupes du dessin
  const axis = new Gtk.Box({ homogeneous: true, marginStart: PAD.side, marginEnd: PAD.side });
  if (d.kind !== 'pie' && d.labels.length > 0) {
    for (const label of d.labels) axis.append(new Gtk.Label({ label, ellipsize: Pango.EllipsizeMode.END, tooltipText: label, cssClasses: ['caption', 'dim-label'] }));
    chart.append(axis);
  }
  const values = d.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
  const entries =
    d.kind === 'pie'
      ? d.labels.map((name, index) => {
          const v = values[index];
          const part = v !== undefined && Number.isFinite(v) && v > 0 ? v : 0;
          return { name: total > 0 ? `${name} · ${Math.round((part / total) * 100)} %` : name, index };
        })
      : d.series.flatMap((s, index) => (s.name === undefined || s.name === '' ? [] : [{ name: s.name, index }]));
  if (entries.length > 0) chart.append(legend(entries));
  stack.add_named(chart, 'chart');
  stack.add_named(
    new Gtk.Label({ label: chartText(d), xalign: 0, selectable: true, wrap: true, wrapMode: Pango.WrapMode.WORD_CHAR, marginStart: 12, marginEnd: 12, cssClasses: ['monospace'] }),
    'text',
  );
  box.append(stack);
  // bascule dessin / texte (copier-coller des valeurs)
  const toggle = new Gtk.ToggleButton({
    iconName: 'text-x-generic-symbolic',
    tooltipText: 'Afficher les valeurs en texte (copiable)',
    halign: Gtk.Align.END,
    marginEnd: 6,
    marginBottom: 6,
    cssClasses: ['flat', 'circular', 'dim-label'],
  });
  toggle.connect('toggled', () => {
    stack.visibleChildName = toggle.active ? 'text' : 'chart';
  });
  box.append(toggle);
  return box;
}

/** Widget natif d'un appel d'outil `ui_*` terminé ; null si l'entrée est invalide (rendu générique). */
export function uiToolWidget(tool: ToolCall): Gtk.Widget | null {
  if (tool.name === 'ui_chart') {
    const r = Chart.safeParse(tool.input);
    return r.success ? chartWidget(r.data) : null;
  }
  if (tool.name === 'ui_table') {
    const r = Table.safeParse(tool.input);
    if (!r.success) return null;
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
    if (r.data.title !== undefined && r.data.title !== '') box.append(new Gtk.Label({ label: r.data.title, cssClasses: ['heading'], xalign: 0 }));
    box.append(markdownTable(r.data.columns.map((c) => esc(c)), r.data.rows.map((row) => row.map((c) => esc(c)))));
    return box;
  }
  return null;
}

/** Appel d'outil d'affichage du plugin ui (rendu natif, toujours visible). */
export const isUiTool = (name: string): boolean => name === 'ui_chart' || name === 'ui_table';
