// #195 : un lien reste cliquable après le passage du ramasse-miettes (l'association
// étiquette -> URL se perdait avec l'objet JS de l'étiquette) : vrai survol du texte affiché.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';
import { createRoot } from 'gnim';
import { linkAt, MarkdownView } from '../src/app/Markdown.tsx';

Gtk.init();
const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
const win = new Gtk.Window({ defaultWidth: 800, defaultHeight: 600, child: box });
createRoot(() => {
  box.append(MarkdownView({ text: 'https://example.com' }));
});
win.present();
const find = (w: Gtk.Widget | null): Gtk.TextView | null => {
  for (let c = w; c !== null; c = c.get_next_sibling()) {
    if (c instanceof Gtk.TextView) return c;
    const inner = find(c.get_first_child());
    if (inner !== null) return inner;
  }
  return null;
};
const at = (): string | null => {
  const view = find(box.get_first_child());
  if (view === null) return 'vue absente';
  const r = view.get_iter_location(view.buffer.get_iter_at_offset(5));
  const [x, y] = view.buffer_to_window_coords(Gtk.TextWindowType.WIDGET, r.x + 2, r.y + 5);
  return linkAt(view, x, y);
};
const loop = new GLib.MainLoop(null, false);
let before: string | null = null;
let rounds = 0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
  if (rounds === 0) before = at();
  System.gc();
  rounds += 1;
  if (rounds < 5) return GLib.SOURCE_CONTINUE;
  const after = at();
  print(before === 'https://example.com' && after === before ? 'TEST OK' : `avant : ${before}, après : ${after}`);
  win.destroy();
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
loop.run();
