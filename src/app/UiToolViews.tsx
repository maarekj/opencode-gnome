// Rendu natif des outils « ui » du plugin opencode-gnome-ui (#193, esprit MCP Apps) :
// ui_chart (barres, lignes, camembert, dessin Cairo) et ui_table (tableau), affichés dans la
// conversation à la place de la ligne d'outil générique. Entrée invalide : rendu générique.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type cairo from 'cairo';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import * as z from 'zod/mini';
import type { ToolCall } from '../shared/conversation.ts';
import { errorMessage } from '../shared/errors.ts';
import { esc } from '../shared/format.ts';
import { loadTexture, openPreview } from './Attachments.tsx';
import { createDiffView } from './DiffView.ts';
import { markdownTable } from './Markdown.tsx';
import { openUri } from './OpenFolder.ts';

const Serie = z.object({ name: z.optional(z.string()), values: z.array(z.number()), axis: z.optional(z.enum(['left', 'right'])) });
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
const Stat = z.object({
  label: z.string(),
  value: z.string(),
  trend: z.optional(z.enum(['up', 'down', 'flat'])),
  good: z.optional(z.boolean()),
  detail: z.optional(z.string()),
});
const Stats = z.object({ title: z.optional(z.string()), stats: z.array(Stat) });
const Step = z.object({
  label: z.string(),
  when: z.optional(z.string()),
  status: z.optional(z.enum(['done', 'current', 'todo', 'failed'])),
  detail: z.optional(z.string()),
});
const Timeline = z.object({ title: z.optional(z.string()), steps: z.array(Step) });
interface TreeNode {
  readonly label: string;
  readonly detail?: string;
  readonly children?: readonly TreeNode[];
}
/** Nœud d'arbre validé à la main (récursif), profondeur bornée. */
function parseNodes(v: unknown, depth = 0): TreeNode[] | null {
  if (!Array.isArray(v) || depth > 10) return null;
  const out: TreeNode[] = [];
  for (const raw of v) {
    if (typeof raw !== 'object' || raw === null) return null;
    const label: unknown = Reflect.get(raw, 'label');
    if (typeof label !== 'string' || label === '') return null;
    const detail: unknown = Reflect.get(raw, 'detail');
    const rawChildren: unknown = Reflect.get(raw, 'children');
    const children = rawChildren === undefined ? [] : (parseNodes(rawChildren, depth + 1) ?? []);
    out.push({ label, ...(typeof detail === 'string' && detail !== '' ? { detail } : {}), ...(children.length > 0 ? { children } : {}) });
  }
  return out;
}
const Diff = z.object({ title: z.optional(z.string()), path: z.optional(z.string()), diff: z.string() });
const Notify = z.object({ title: z.string(), body: z.optional(z.string()) });
const Preview = z.object({ title: z.optional(z.string()), html: z.string() });
const Progress = z.object({ label: z.optional(z.string()), value: z.number(), total: z.optional(z.number()) });
const ImageInput = z.object({ title: z.optional(z.string()), path: z.string() });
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
/** hauteur de la bande des étiquettes de l'axe X (barres, lignes) */
const XLABELS = 22;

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

/** Texte dessiné avec la police du widget (graduations, étiquettes de l'axe X). */
function drawText(widget: Gtk.Widget, cr: cairo.Context, text: string, x: number, y: number, align: 'right' | 'left' | 'center'): void {
  const layout = widget.create_pango_layout(text);
  const [w, h] = layout.get_pixel_size();
  const c = widget.get_color();
  cr.setSourceRGBA(c.red, c.green, c.blue, 0.65);
  cr.moveTo(align === 'right' ? x - w : align === 'center' ? x - w / 2 : x, y - h / 2);
  PangoCairo.show_layout(cr, layout);
}

interface Scale {
  readonly vmin: number;
  readonly vmax: number;
  readonly span: number;
}

/** Bornes (zéro inclus) et étendue des valeurs d'un groupe de séries. */
function boundsOf(series: readonly z.output<typeof Serie>[]): Scale {
  const values = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const vmax = Math.max(0, ...values);
  const vmin = Math.min(0, ...values);
  return { vmin, vmax, span: vmax - vmin || 1 };
}

/** Séries d'un axe (gauche par défaut) ; axe droit : échelle indépendante (#203). */
const sideSeries = (d: ChartData, side: 'left' | 'right'): z.output<typeof Serie>[] => d.series.filter((s) => (s.axis ?? 'left') === side);

/** Échelles des deux axes : sans série explicite, chaque axe reprend l'autre (une seule échelle). */
function scales(d: ChartData): { left: Scale; right: Scale; dual: boolean } {
  const l = sideSeries(d, 'left');
  const r = sideSeries(d, 'right');
  const dual = l.length > 0 && r.length > 0;
  const left = boundsOf(l.length > 0 ? l : r);
  const right = r.length > 0 ? boundsOf(r) : left;
  return { left, right, dual };
}

/** Largeur réservée aux graduations d'une échelle (plus large valeur formatée + marge). */
function axisWidth(widget: Gtk.Widget, scale: Scale): number {
  const widths = ticks(scale.vmin, scale.vmax).map((t) => widget.create_pango_layout(fmt(t)).get_pixel_size()[0]);
  return Math.max(0, ...widths) + 8;
}

/** Barres ou lignes : les points sont au centre de chaque groupe (alignés sur les étiquettes). */
function drawBarsOrLines(widget: Gtk.Widget, cr: cairo.Context, width: number, height: number, d: ChartData, left: number, right: number, hovered: number | null = null, labelMaxW = 0): void {
  const sc = scales(d);
  const w = width - left - right;
  const h = height - PAD.top - PAD.bottom - XLABELS;
  const n = Math.max(1, d.labels.length);
  const group = w / n;
  const yOn = (scale: Scale) => (v: number): number => PAD.top + h - ((v - scale.vmin) / scale.span) * h;
  const yLeft = yOn(sc.left);
  const yRight = yOn(sc.right);
  const yOfSerie = (s: z.output<typeof Serie>): ((v: number) => number) => ((s.axis ?? 'left') === 'right' ? yRight : yLeft);
  const fg = widget.get_color();
  // groupe survolé : bande en surbrillance
  if (hovered !== null) {
    cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.08);
    cr.rectangle(left + hovered * group, PAD.top, group, h);
    cr.fill();
  }
  // étiquettes de l'axe X : une sur N pour que ça tienne (toutes au survol via l'étiquette)
  const step = Math.max(1, Math.ceil(((labelMaxW + 12) * n) / Math.max(1, w)));
  d.labels.forEach((label, i) => {
    if (i % step !== 0) return;
    drawText(widget, cr, label, left + i * group + group / 2, height - PAD.bottom - XLABELS / 2 + 4, 'center');
  });
  // grille sur l'échelle de gauche ; graduations de droite en texte seul (double axe, #203)
  for (const t of ticks(sc.left.vmin, sc.left.vmax)) {
    cr.setSourceRGBA(fg.red, fg.green, fg.blue, t === 0 ? 0.3 : 0.1);
    cr.setLineWidth(1);
    cr.moveTo(left, yLeft(t) + 0.5);
    cr.lineTo(left + w, yLeft(t) + 0.5);
    cr.stroke();
    drawText(widget, cr, fmt(t), left - 5, yLeft(t), 'right');
  }
  if (sc.dual) for (const t of ticks(sc.right.vmin, sc.right.vmax)) drawText(widget, cr, fmt(t), left + w + 5, yRight(t), 'left');
  if (d.kind === 'bars') {
    const m = Math.max(1, d.series.length);
    const bar = Math.max(2, (group * 0.72) / m);
    d.series.forEach((s, si) => {
      const yOf = yOfSerie(s);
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
    const yOf = yOfSerie(s);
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

/** Dessin du graphique (survol compris) et légende ; `expand` : prend toute la place (modale). */
function chartBody(d: ChartData, expand = false): Gtk.Widget {
  const chart = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 });
  const area = new Gtk.DrawingArea({ hexpand: true, ...(expand ? { vexpand: true } : { heightRequest: HEIGHT }), accessibleRole: Gtk.AccessibleRole.IMG });
  area.update_property([Gtk.AccessibleProperty.LABEL], [chartSummary(d)]);
  // largeurs (graduations, plus longue étiquette X) : calculées au premier dessin (police du thème)
  let left = PAD.side;
  let labelMaxW = -1;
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
    const sc = scales(d);
    left = PAD.side + axisWidth(area, sc.left);
    const right = sc.dual ? PAD.side + axisWidth(area, sc.right) : PAD.side;
    if (labelMaxW < 0) labelMaxW = Math.max(0, ...d.labels.map((l) => area.create_pango_layout(l).get_pixel_size()[0]));
    const n = Math.max(1, d.labels.length);
    const w = width - left - right;
    const i = hover === null || hover.x < left || hover.x > left + w || w <= 0 ? null : Math.min(n - 1, Math.max(0, Math.floor(((hover.x - left) / w) * n)));
    drawBarsOrLines(area, cr, width, height, d, left, right, i, labelMaxW);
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
  const values = d.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
  const entries =
    d.kind === 'pie'
      ? d.labels.map((name, index) => {
          const v = values[index];
          const part = v !== undefined && Number.isFinite(v) && v > 0 ? v : 0;
          return { name: total > 0 ? `${name} · ${Math.round((part / total) * 100)} %` : name, index };
        })
      : d.series.flatMap((s, index) => {
          if (s.name === undefined || s.name === '') return [];
          const dual = scales(d).dual;
          return [{ name: dual && (s.axis ?? 'left') === 'right' ? `${s.name} (axe droit)` : s.name, index }];
        });
  if (entries.length > 0) chart.append(legend(entries));
  return chart;
}

/** Le graphique dans une fenêtre redimensionnable (bouton « Agrandir ») ; Échap ferme. */
function openChartDialog(parent: Gtk.Widget, d: ChartData): void {
  const root = parent.get_root();
  const app = root instanceof Gtk.Window ? root.application : null;
  const win = new Adw.Window({
    title: d.title === undefined || d.title === '' ? 'Graphique' : d.title,
    defaultWidth: 1100,
    defaultHeight: 700,
    ...(app === null ? {} : { application: app }),
  });
  const view = new Adw.ToolbarView();
  view.add_top_bar(new Adw.HeaderBar());
  const body = chartBody(d, true);
  body.marginStart = 12;
  body.marginEnd = 12;
  body.marginBottom = 12;
  // zoom à la molette (#203) : le dessin s'élargit, défilement horizontal pour parcourir
  const sw = new Gtk.ScrolledWindow({ child: body, vscrollbarPolicy: Gtk.PolicyType.NEVER, hscrollbarPolicy: Gtk.PolicyType.AUTOMATIC, vexpand: true });
  let zoom = 1;
  const wheel = new Gtk.EventControllerScroll({ flags: Gtk.EventControllerScrollFlags.VERTICAL });
  wheel.connect('scroll', (_c: Gtk.EventControllerScroll, _dx: number, dy: number) => {
    zoom = Math.min(10, Math.max(1, zoom * (dy < 0 ? 1.15 : 1 / 1.15)));
    body.widthRequest = zoom === 1 ? -1 : Math.round((sw.get_width() - 24) * zoom);
    return true;
  });
  sw.add_controller(wheel);
  win.title = `${win.title} — molette : zoom`;
  view.content = sw;
  win.content = view;
  const keys = new Gtk.EventControllerKey();
  keys.connect('key-pressed', (_c: Gtk.EventControllerKey, keyval: number) => {
    if (keyval !== Gdk.KEY_Escape) return false;
    win.close();
    return true;
  });
  win.add_controller(keys);
  win.present();
}

function chartWidget(d: ChartData): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, cssClasses: ['card', 'ui-chart'], marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], marginTop: 10 }));
  /** dessin (graphique, légende) ou texte copiable, au choix du bouton ; non homogène : la carte
   * suit la hauteur de la vue affichée (pas celle du grand rendu texte caché, #194) */
  const stack = new Gtk.Stack({ transitionType: Gtk.StackTransitionType.CROSSFADE, vhomogeneous: false });
  stack.add_named(chartBody(d), 'chart');
  stack.add_named(
    new Gtk.Label({ label: chartText(d), xalign: 0, selectable: true, wrap: true, wrapMode: Pango.WrapMode.WORD_CHAR, marginStart: 12, marginEnd: 12, cssClasses: ['monospace'] }),
    'text',
  );
  box.append(stack);
  const buttons = new Gtk.Box({ halign: Gtk.Align.END, spacing: 2, marginEnd: 6, marginBottom: 6 });
  // agrandir dans une modale
  const enlarge = new Gtk.Button({ iconName: 'view-fullscreen-symbolic', tooltipText: 'Agrandir le graphique', cssClasses: ['flat', 'circular', 'dim-label'] });
  enlarge.connect('clicked', () => openChartDialog(box, d));
  buttons.append(enlarge);
  // bascule dessin / texte (copier-coller des valeurs)
  const toggle = new Gtk.ToggleButton({
    iconName: 'text-x-generic-symbolic',
    tooltipText: 'Afficher les valeurs en texte (copiable)',
    cssClasses: ['flat', 'circular', 'dim-label'],
  });
  toggle.connect('toggled', () => {
    stack.visibleChildName = toggle.active ? 'text' : 'chart';
    enlarge.visible = !toggle.active;
  });
  buttons.append(toggle);
  box.append(buttons);
  return box;
}

const TREND = { up: '↗', down: '↘', flat: '→' } as const;

/** Enveloppe un rendu avec la bascule « valeurs en texte » (copiable), comme le graphique. */
function withTextToggle(body: Gtk.Widget, text: string): Gtk.Box {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
  const stack = new Gtk.Stack({ transitionType: Gtk.StackTransitionType.CROSSFADE, vhomogeneous: false });
  stack.add_named(body, 'widget');
  stack.add_named(new Gtk.Label({ label: text, xalign: 0, selectable: true, wrap: true, wrapMode: Pango.WrapMode.WORD_CHAR, cssClasses: ['monospace'] }), 'text');
  box.append(stack);
  const toggle = new Gtk.ToggleButton({
    iconName: 'text-x-generic-symbolic',
    tooltipText: 'Afficher les valeurs en texte (copiable)',
    halign: Gtk.Align.END,
    cssClasses: ['flat', 'circular', 'dim-label'],
  });
  toggle.connect('toggled', () => {
    stack.visibleChildName = toggle.active ? 'text' : 'widget';
  });
  box.append(toggle);
  return box;
}

/** Rendu texte des tuiles (bascule « texte ») — même forme que le fallback du plugin. */
function statsText(d: z.output<typeof Stats>): string {
  const lines = d.stats.map((st) => `- ${st.label} : ${st.value}${st.trend === undefined ? '' : ` ${TREND[st.trend]}`}${st.detail === undefined || st.detail === '' ? '' : ` (${st.detail})`}`);
  return [d.title ?? '', ...lines].filter((l) => l !== '').join('\n');
}

/** Tuiles de chiffres clés : valeur en grand, libellé, tendance colorée, détail. */
function statsWidget(d: z.output<typeof Stats>): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], xalign: 0 }));
  const flow = new Gtk.FlowBox({ selectionMode: Gtk.SelectionMode.NONE, columnSpacing: 10, rowSpacing: 10, maxChildrenPerLine: 5, homogeneous: true, halign: Gtk.Align.START });
  for (const st of d.stats) {
    const tile = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, cssClasses: ['card'], marginTop: 2, widthRequest: 150 });
    tile.update_property([Gtk.AccessibleProperty.LABEL], [`${st.label} : ${st.value}${st.trend === undefined ? '' : ` ${TREND[st.trend]}`}`]);
    const value = new Gtk.Box({ spacing: 6, halign: Gtk.Align.CENTER, marginTop: 10 });
    value.append(new Gtk.Label({ label: st.value, cssClasses: ['title-2'] }));
    if (st.trend !== undefined) {
      const css = st.good === undefined ? ['dim-label'] : st.good ? ['success'] : ['error'];
      value.append(new Gtk.Label({ label: TREND[st.trend], cssClasses: ['title-3', ...css], valign: Gtk.Align.CENTER }));
    }
    tile.append(value);
    tile.append(new Gtk.Label({ label: st.label, halign: Gtk.Align.CENTER, ellipsize: Pango.EllipsizeMode.END, maxWidthChars: 24, tooltipText: st.label, cssClasses: ['dim-label', 'caption'] }));
    const detail = st.detail ?? '';
    tile.append(new Gtk.Label({ label: detail, visible: detail !== '', halign: Gtk.Align.CENTER, ellipsize: Pango.EllipsizeMode.END, maxWidthChars: 26, tooltipText: detail, cssClasses: ['dim-label', 'caption'], marginBottom: 10 }));
    flow.append(tile);
  }
  box.append(flow);
  return withTextToggle(box, statsText(d));
}

/** Diff proposé par l'agent : coloré comme la fenêtre git, construit au dépliage (déplié d'office). */
function diffWidget(d: z.output<typeof Diff>): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  const head = d.title ?? (d.path === undefined ? '' : `Diff proposé — ${d.path}`);
  if (head !== '') box.append(new Gtk.Label({ label: head, cssClasses: ['heading'], xalign: 0, ellipsize: Pango.EllipsizeMode.MIDDLE, tooltipText: head }));
  const frame = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, cssClasses: ['diff-frame'], overflow: Gtk.Overflow.HIDDEN });
  const view = createDiffView({ inline: true });
  frame.append(view.widget);
  view.show(d.path ?? '', d.diff);
  box.append(frame);
  return withTextToggle(box, [d.title ?? '', d.path ?? '', d.diff].filter((l) => l !== '').join('\n'));
}

/** Image locale : affichée si le fichier existe, sinon rendu générique. */
function imageWidget(d: z.output<typeof ImageInput>): Gtk.Widget | null {
  if (!GLib.file_test(d.path, GLib.FileTest.IS_REGULAR)) return null;
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], xalign: 0 }));
  const url = Gio.File.new_for_path(d.path).get_uri();
  const name = GLib.path_get_basename(d.path);
  // clé de cache avec la date du fichier : une image régénérée au même chemin n'affiche pas
  // l'ancienne version (revue #196)
  let mtime = 0;
  try {
    mtime = Gio.File.new_for_path(d.path).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint64('time::modified');
  } catch {
    // fichier illisible : clé sans mtime
  }
  const cacheKey = `${url}@${mtime}`;
  // un bouton plat : clic fiable (et action d'accessibilité) -> aperçu en modale, avec son
  // bouton « ouvrir avec l'application par défaut »
  const button = new Gtk.Button({ halign: Gtk.Align.START, cssClasses: ['flat', 'message-attachment'], tooltipText: `${d.path}\nClic : aperçu` });
  button.update_property([Gtk.AccessibleProperty.LABEL], [`Image : ${d.title ?? name}`]);
  button.connect('clicked', () => openPreview(button, { filename: name, url }, cacheKey));
  button.child = new Gtk.Label({ label: name, cssClasses: ['dim-label'] });
  // texture chargée en asynchrone, taille exacte au ratio (bornée 360 de haut, 560 de large)
  void loadTexture(url, cacheKey).then((texture) => {
    if (texture === null) return null;
    const ratio = texture.get_width() / Math.max(1, texture.get_height());
    let height = Math.min(360, Math.max(24, texture.get_height()));
    let width = Math.round(height * ratio);
    if (width > 560) {
      width = 560;
      height = Math.round(width / ratio);
    }
    button.child = new Gtk.Picture({ paintable: texture, contentFit: Gtk.ContentFit.CONTAIN, canShrink: true, widthRequest: width, heightRequest: height });
    return null;
  });
  box.append(button);
  return box;
}

/** Texte aligné d'un tableau (bascule « texte ») — même forme que le fallback du plugin. */
function tableText(d: z.output<typeof Table>): string {
  const all = [d.columns, ...d.rows];
  const widths = d.columns.map((_c, x) => Math.max(...all.map((r) => (r[x] ?? '').length)));
  const line = (r: readonly string[]): string => `| ${d.columns.map((_c, x) => (r[x] ?? '').padEnd(widths[x] ?? 0)).join(' | ')} |`;
  return [d.title ?? '', line(d.columns), line(widths.map((w) => '-'.repeat(w))), ...d.rows.map(line)].filter((l) => l !== '').join('\n');
}

/** Texte d'une frise (bascule « texte »). */
function timelineText(d: z.output<typeof Timeline>): string {
  const lines = d.steps.map((st) => `${STEP_MARK[st.status ?? 'todo'] ?? '○'} ${st.when === undefined || st.when === '' ? '' : `${st.when} — `}${st.label}${st.detail === undefined || st.detail === '' ? '' : ` (${st.detail})`}`);
  return [d.title ?? '', ...lines].filter((l) => l !== '').join('\n');
}

/** Texte indenté d'un arbre (bascule « texte »). */
function treeText(title: string | undefined, nodes: readonly TreeNode[]): string {
  const lines: string[] = [];
  const walk = (list: readonly TreeNode[], depth: number): void => {
    for (const n of list) {
      lines.push(`${'  '.repeat(depth)}- ${n.label}${n.detail === undefined ? '' : ` — ${n.detail}`}`);
      if (n.children !== undefined) walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return [title ?? '', ...lines].filter((l) => l !== '').join('\n');
}

const STEP_COLOR: Readonly<Record<string, string>> = { done: '#33d17a', current: '#3584e4', failed: '#e01b24' };
const STEP_MARK: Readonly<Record<string, string>> = { done: '✓', current: '▶', todo: '○', failed: '✗' };

/** Frise d'étapes : rail (pastille colorée reliée), libellé, moment, détail. */
function timelineWidget(d: z.output<typeof Timeline>): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], xalign: 0 }));
  const list = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  d.steps.forEach((st, i) => {
    const row = new Gtk.Box({ spacing: 10 });
    const status = st.status ?? 'todo';
    row.update_property([Gtk.AccessibleProperty.LABEL], [`${STEP_MARK[status] ?? '○'} ${st.when === undefined ? '' : `${st.when} — `}${st.label}`]);
    const rail = new Gtk.DrawingArea({ widthRequest: 18 });
    const first = i === 0;
    const last = i === d.steps.length - 1;
    rail.set_draw_func((_a, cr, w, h) => {
      const fg = rail.get_color();
      const cx = w / 2;
      const cy = 11;
      cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.2);
      cr.setLineWidth(2);
      if (!first) {
        cr.moveTo(cx, 0);
        cr.lineTo(cx, cy - 6);
        cr.stroke();
      }
      if (!last) {
        cr.moveTo(cx, cy + 6);
        cr.lineTo(cx, h);
        cr.stroke();
      }
      const hex = STEP_COLOR[status];
      if (hex === undefined) {
        cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.4);
        cr.arc(cx, cy, 4, 0, 2 * Math.PI);
        cr.stroke();
      } else {
        setSource(cr, hex);
        cr.arc(cx, cy, status === 'current' ? 5.5 : 4.5, 0, 2 * Math.PI);
        cr.fill();
      }
    });
    row.append(rail);
    const texts = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, marginTop: 2, marginBottom: 8, hexpand: true });
    const head = new Gtk.Box({ spacing: 8 });
    const when = st.when ?? '';
    head.append(new Gtk.Label({ label: when, visible: when !== '', cssClasses: ['dim-label', 'caption', 'numeric'], valign: Gtk.Align.BASELINE_FILL }));
    head.append(new Gtk.Label({ label: st.label, xalign: 0, wrap: true, hexpand: true, valign: Gtk.Align.BASELINE_FILL, cssClasses: status === 'current' ? ['heading'] : [] }));
    texts.append(head);
    const detail = st.detail ?? '';
    texts.append(new Gtk.Label({ label: detail, visible: detail !== '', xalign: 0, wrap: true, cssClasses: ['dim-label', 'caption'] }));
    row.append(texts);
    list.append(row);
  });
  box.append(list);
  return withTextToggle(box, timelineText(d));
}

/** Arborescence repliable : expanders imbriqués (dépliée sur 2 niveaux). */
function treeWidget(title: string | undefined, nodes: readonly TreeNode[]): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  if (title !== undefined && title !== '') box.append(new Gtk.Label({ label: title, cssClasses: ['heading'], xalign: 0 }));
  const build = (list: readonly TreeNode[], depth: number): Gtk.Widget => {
    const col = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, marginStart: depth === 0 ? 0 : 16 });
    for (const n of list) {
      const line = new Gtk.Box({ spacing: 8 });
      line.append(new Gtk.Label({ label: n.label, xalign: 0, wrap: true }));
      if (n.detail !== undefined) line.append(new Gtk.Label({ label: n.detail, xalign: 0, ellipsize: Pango.EllipsizeMode.END, tooltipText: n.detail, cssClasses: ['dim-label', 'caption'], valign: Gtk.Align.BASELINE_FILL }));
      if (n.children === undefined) {
        line.marginStart = 14;
        col.append(line);
      } else {
        const exp = new Gtk.Expander({ expanded: depth < 2, child: build(n.children, depth + 1) });
        exp.labelWidget = line;
        col.append(exp);
      }
    }
    return col;
  };
  box.append(build(nodes, 0));
  return withTextToggle(box, treeText(title, nodes));
}

/** Notification envoyée : rappel discret dans la conversation. */
function notifyWidget(d: z.output<typeof Notify>): Gtk.Widget {
  const row = new Gtk.Box({ spacing: 8, marginTop: 4, cssClasses: ['dim-label'] });
  row.append(new Gtk.Image({ iconName: 'preferences-system-notifications-symbolic', valign: Gtk.Align.START, marginTop: 2 }));
  const texts = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  texts.append(new Gtk.Label({ label: `Notification : ${d.title}`, xalign: 0, wrap: true }));
  const body = d.body ?? '';
  texts.append(new Gtk.Label({ label: body, visible: body !== '', xalign: 0, wrap: true, cssClasses: ['caption'] }));
  row.append(texts);
  return row;
}

/** Barre d'avancement (statique : chaque appel de l'agent en pose une à jour). */
function progressWidget(d: z.output<typeof Progress>): Gtk.Widget {
  const fraction = Math.max(0, Math.min(1, d.total !== undefined && d.total > 0 ? d.value / d.total : d.value / 100));
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4, marginTop: 6 });
  const head = new Gtk.Box({ spacing: 8 });
  head.append(new Gtk.Label({ label: d.label ?? 'Avancement', xalign: 0, hexpand: true, wrap: true }));
  head.append(new Gtk.Label({ label: d.total === undefined ? `${Math.round(fraction * 100)} %` : `${fmt(d.value)}/${fmt(d.total)} · ${Math.round(fraction * 100)} %`, cssClasses: ['dim-label', 'caption', 'numeric'] }));
  box.append(head);
  const bar = new Gtk.ProgressBar({ fraction, hexpand: true });
  bar.update_property([Gtk.AccessibleProperty.LABEL], [`${d.label ?? 'Avancement'} : ${Math.round(fraction * 100)} %`]);
  box.append(bar);
  return box;
}

/**
 * Vue WebKit d'un HTML. Confinée par défaut : JavaScript désactivé, réseau bloqué (session
 * éphémère derrière un proxy inaccessible) — l'agent ne peut ni exécuter du code ni faire sortir
 * de données. `live` (bouton « Activer le JS », décision de l'utilisateur) : JS et réseau actifs.
 * Import paresseux : WebKit absent (ancienne installation) = repli, pas un échec au démarrage.
 */
async function webView(html: string, live: boolean): Promise<Gtk.Widget | null> {
  try {
    const { default: WebKit } = await import('gi://WebKit?version=6.0');
    const session = WebKit.NetworkSession.new_ephemeral();
    if (!live) session.set_proxy_settings(WebKit.NetworkProxyMode.CUSTOM, WebKit.NetworkProxySettings.new('http://127.0.0.1:1', null));
    const view = new WebKit.WebView({ networkSession: session, settings: new WebKit.Settings({ enableJavascript: live }) });
    // pas de menu contextuel WebKit : « Recharger » sur un HTML injecté donne une page blanche
    view.connect('context-menu', () => true);
    // un lien cliqué s'ouvre dans le navigateur ; jamais de navigation dans l'aperçu (#203)
    view.connect('decide-policy', (_v: unknown, decision: unknown, type: unknown) => {
      // NEW_WINDOW_ACTION : target=_blank (sinon le clic serait perdu en silence)
      if ((type !== WebKit.PolicyDecisionType.NAVIGATION_ACTION && type !== WebKit.PolicyDecisionType.NEW_WINDOW_ACTION) || !(decision instanceof WebKit.NavigationPolicyDecision)) return false;
      const uri = decision.get_navigation_action().get_request().get_uri();
      if (!/^https?:/u.test(uri)) return false;
      decision.ignore();
      openUri(view, uri);
      return true;
    });
    view.load_html(html, null);
    return view;
  } catch (e) {
    console.warn(`ui_preview : WebKit indisponible (${errorMessage(e)})`);
    return null;
  }
}

/** (Re)pose la vue WebKit dans `host` une fois chargée ; à défaut, un mot d'explication. */
function fillWebView(host: Gtk.Box, html: string, expand: boolean, live = false): void {
  for (let w = host.get_first_child(); w !== null; ) {
    const next = w.get_next_sibling();
    host.remove(w);
    w = next;
  }
  host.append(new Adw.Spinner({ widthRequest: 24, heightRequest: 24, marginTop: 24, marginBottom: 24 }));
  void webView(html, live).then((view) => {
    const spinner = host.get_first_child();
    if (spinner !== null) host.remove(spinner);
    if (view === null) host.append(new Gtk.Label({ label: 'WebKit indisponible : source via le bouton « texte ».', cssClasses: ['dim-label'], marginTop: 12, marginBottom: 12 }));
    else {
      if (expand) view.vexpand = true;
      else view.heightRequest = 380;
      view.hexpand = true;
      host.append(view);
    }
    return null;
  });
}

/** Aperçu HTML : WebView bornée, bascule « source », agrandissement dans une fenêtre. */
function previewWidget(d: z.output<typeof Preview>): Gtk.Widget | null {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
  if (d.title !== undefined && d.title !== '') box.append(new Gtk.Label({ label: d.title, cssClasses: ['heading'], xalign: 0 }));
  const frame = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, cssClasses: ['card'], overflow: Gtk.Overflow.HIDDEN });
  fillWebView(frame, d.html, false);
  /** JS et réseau activés par l'utilisateur (suivi par la fenêtre agrandie) */
  let live = false;
  const body = withTextToggle(frame, d.html);
  // bouton « Agrandir » glissé à côté de la bascule texte
  const buttons = body.get_last_child();
  if (buttons instanceof Gtk.ToggleButton) {
    const line = new Gtk.Box({ halign: Gtk.Align.END, spacing: 2 });
    body.remove(buttons);
    // confiné par défaut ; l'utilisateur peut activer le JS et le réseau (rechargement)
    const activate = new Gtk.Button({
      label: 'Activer le JS',
      tooltipText: "Recharger l'aperçu avec le JavaScript et les ressources distantes activés (l'aperçu est confiné par défaut)",
      cssClasses: ['flat', 'caption', 'dim-label'],
      valign: Gtk.Align.CENTER,
    });
    activate.connect('clicked', () => {
      live = true;
      activate.visible = false;
      fillWebView(frame, d.html, false, true);
    });
    line.append(activate);
    const enlarge = new Gtk.Button({ iconName: 'view-fullscreen-symbolic', tooltipText: "Agrandir l'aperçu", cssClasses: ['flat', 'circular', 'dim-label'] });
    enlarge.connect('clicked', () => {
      const root = box.get_root();
      const app = root instanceof Gtk.Window ? root.application : null;
      const win = new Adw.Window({ title: d.title === undefined || d.title === '' ? 'Aperçu' : d.title, defaultWidth: 1100, defaultHeight: 760, ...(app === null ? {} : { application: app }) });
      const big = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      fillWebView(big, d.html, true, live);
      const toolbar = new Adw.ToolbarView({ content: big });
      toolbar.add_top_bar(new Adw.HeaderBar());
      win.content = toolbar;
      const keys = new Gtk.EventControllerKey();
      keys.connect('key-pressed', (_c: Gtk.EventControllerKey, keyval: number) => {
        if (keyval !== Gdk.KEY_Escape) return false;
        win.close();
        return true;
      });
      win.add_controller(keys);
      win.present();
    });
    line.append(enlarge);
    line.append(buttons);
    body.append(line);
  }
  box.append(body);
  return box;
}

/** Widget natif d'un appel d'outil `ui_*` terminé ; null si l'entrée est invalide (rendu générique). */
export function uiToolWidget(tool: ToolCall): Gtk.Widget | null {
  if (tool.name === 'ui_chart') {
    const r = Chart.safeParse(tool.input);
    return r.success ? chartWidget(r.data) : null;
  }
  if (tool.name === 'ui_stats') {
    const r = Stats.safeParse(tool.input);
    return r.success && r.data.stats.length > 0 ? statsWidget(r.data) : null;
  }
  if (tool.name === 'ui_diff') {
    const r = Diff.safeParse(tool.input);
    return r.success && r.data.diff.trim() !== '' ? diffWidget(r.data) : null;
  }
  if (tool.name === 'ui_image') {
    const r = ImageInput.safeParse(tool.input);
    return r.success ? imageWidget(r.data) : null;
  }
  if (tool.name === 'ui_timeline') {
    const r = Timeline.safeParse(tool.input);
    return r.success && r.data.steps.length > 0 ? timelineWidget(r.data) : null;
  }
  if (tool.name === 'ui_tree') {
    if (typeof tool.input !== 'object' || !('nodes' in tool.input)) return null;
    const nodes = parseNodes(tool.input['nodes']);
    const title: unknown = tool.input['title'];
    return nodes !== null && nodes.length > 0 ? treeWidget(typeof title === 'string' ? title : undefined, nodes) : null;
  }
  if (tool.name === 'ui_notify') {
    const r = Notify.safeParse(tool.input);
    return r.success ? notifyWidget(r.data) : null;
  }
  if (tool.name === 'ui_progress') {
    const r = Progress.safeParse(tool.input);
    return r.success && Number.isFinite(r.data.value) ? progressWidget(r.data) : null;
  }
  if (tool.name === 'ui_preview') {
    const r = Preview.safeParse(tool.input);
    return r.success && r.data.html.trim() !== '' ? previewWidget(r.data) : null;
  }
  if (tool.name === 'ui_table') {
    const r = Table.safeParse(tool.input);
    if (!r.success) return null;
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6 });
    if (r.data.title !== undefined && r.data.title !== '') box.append(new Gtk.Label({ label: r.data.title, cssClasses: ['heading'], xalign: 0 }));
    box.append(markdownTable(r.data.columns.map((c) => esc(c)), r.data.rows.map((row) => row.map((c) => esc(c)))));
    return withTextToggle(box, tableText(r.data));
  }
  return null;
}

/** Appel d'outil d'affichage du plugin ui (rendu natif, toujours visible). */
export const isUiTool = (name: string): boolean => ['ui_chart', 'ui_table', 'ui_stats', 'ui_diff', 'ui_image', 'ui_timeline', 'ui_tree', 'ui_notify', 'ui_progress', 'ui_preview'].includes(name);
