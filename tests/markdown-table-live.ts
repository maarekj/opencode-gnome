// Tableau reçu en direct, dans une vue déjà affichée : colonnes alignées sans quitter la conversation.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createRoot } from 'gnim';
import { createMarkdownView } from '../src/app/Markdown.tsx';

Gtk.init();
const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
const win = new Gtk.Window({ defaultWidth: 800, defaultHeight: 600, child: new Gtk.ScrolledWindow({ child: box }) });
let update: ((t: string) => void) | null = null;
createRoot(() => {
  const v = createMarkdownView('Voici :');
  box.append(v.widget);
  update = v.update;
});
win.present();

const tables = (w: Gtk.Widget | null): Gtk.Widget[] => {
  const out: Gtk.Widget[] = [];
  for (let c = w; c !== null; c = c.get_next_sibling()) {
    if (c.has_css_class('md-table')) out.push(c);
    else out.push(...tables(c.get_first_child()));
  }
  return out;
};
/** abscisse de la 2e cellule de chaque ligne */
const columns = (table: Gtk.Widget): number[] => {
  const out: number[] = [];
  for (let line = table.get_first_child(); line !== null; line = line.get_next_sibling()) {
    const cell = line.get_first_child()?.get_next_sibling() ?? null;
    if (cell !== null) out.push(Math.round(cell.compute_bounds(table)[1].get_x()));
  }
  return out;
};
const loop = new GLib.MainLoop(null, false);
const after = (ms: number, fn: () => void): void => {
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    fn();
    return GLib.SOURCE_REMOVE;
  });
};
const head = 'Voici :\n\n| Nom | Rôle |\n|---|---|\n| a | court |\n';
after(400, () => update?.(head));
/** colonnes à chaque image qui suit la mise à jour : jamais d'état non aligné (clignotement) */
const frames: number[][] = [];
after(700, () => {
  update?.(`${head}| un nom nettement plus long | autre |\n`);
  const clock = win.get_frame_clock();
  const id = clock?.connect('after-paint', () => {
    const [table] = tables(box.get_first_child());
    if (table !== undefined) frames.push(columns(table));
    if (frames.length >= 5 && id !== undefined) clock?.disconnect(id);
  });
  box.queue_draw();
});
after(1300, () => {
  const [table, ...others] = tables(box.get_first_child());
  const xs = table === undefined ? [] : columns(table);
  const jumps = frames.filter((f) => new Set(f).size !== 1);
  print(frames.length > 0 && jumps.length === 0 && others.length === 0 && xs.length === 3 && new Set(xs).size === 1 ? 'TEST OK' : `colonnes : ${JSON.stringify(xs)}, tableaux : ${others.length + 1}, images : ${JSON.stringify(frames)}`);
  win.destroy();
  loop.quit();
});
loop.run();
