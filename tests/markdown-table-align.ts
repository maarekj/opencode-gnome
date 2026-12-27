// #206 : alignement des colonnes (:---:, ---:) appliqué à l'en-tête et aux cellules, y compris
// quand la ligne de séparation arrive après l'en-tête (écriture en direct).
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createRoot } from 'gnim';
import { createMarkdownView } from '../src/app/Markdown.tsx';

Gtk.init();
const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
const win = new Gtk.Window({ defaultWidth: 500, defaultHeight: 600, child: new Gtk.ScrolledWindow({ child: box }) });
let update: ((t: string) => void) | null = null;
createRoot(() => {
  const v = createMarkdownView('| G | C | D |');
  box.append(v.widget);
  update = v.update;
});
win.present();
const long = 'un texte assez long pour passer sur plusieurs lignes dans sa colonne';
const labels = (w: Gtk.Widget | null): Gtk.Label[] => {
  const out: Gtk.Label[] = [];
  for (let c = w; c !== null; c = c.get_next_sibling()) out.push(...(c instanceof Gtk.Label ? [c] : labels(c.get_first_child())));
  return out;
};
/** marges à gauche et à droite du texte dans sa cellule */
const margins = (l: Gtk.Label): [number, number] => {
  const [x] = l.get_layout_offsets();
  const [, logical] = l.get_layout().get_pixel_extents();
  return [x + logical.x, l.get_width() - x - logical.x - logical.width];
};
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
  update?.(`| G | C | D |\n|---|:---:|---:|\n| 1 | 2 | 3 |\n| ${long} | ${long} | ${long} |`);
  return GLib.SOURCE_REMOVE;
});
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
  const all = labels(box.get_first_child());
  const errors: string[] = [];
  if (all.length !== 9) errors.push(`${all.length} cellules`);
  for (const [i, l] of all.entries()) {
    const [left, right] = margins(l);
    const ok = i % 3 === 0 ? left <= 1 : i % 3 === 1 ? Math.abs(left - right) <= 2 : right <= 1;
    if (!ok) errors.push(`cellule ${i} : ${left} / ${right}`);
    const justify = [Gtk.Justification.LEFT, Gtk.Justification.CENTER, Gtk.Justification.RIGHT][i % 3];
    if (l.justify !== justify) errors.push(`cellule ${i} : lignes repliées mal alignées`);
  }
  if ((all[8]?.get_layout().get_line_count() ?? 0) < 2) errors.push('cellule longue non repliée');
  print(errors.length === 0 ? 'TEST OK' : errors.join('\n'));
  win.destroy();
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
loop.run();
