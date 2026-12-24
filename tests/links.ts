// #195 : URL cliquables dans un bloc de code (vrai emplacement du texte, emoji compris), du code
// en ligne, une sortie d'outil et une commande ; le texte reste intact.
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createRoot } from 'gnim';
import { linkedLabel, testLinks } from '../src/app/Links.ts';
import { MarkdownView } from '../src/app/Markdown.tsx';
import { ShellCommand } from '../src/app/ShellCommand.ts';

Gtk.init();
GLib.setenv('OPENCODE_GNOME_TEST_LINKS', '1', true);
const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
const win = new Gtk.Window({ defaultWidth: 800, defaultHeight: 600, child: box });
createRoot(() => {
  box.append(MarkdownView({ text: 'voir `http://localhost:4096`\n\n```\n🚀 é curl https://a.b/code -v\n```' }));
});
const output = 'créée : https://a.b/sortie?x=1&y=2\nfin <ok>';
const label = linkedLabel(output, {});
box.append(label);
const shell = ShellCommand('cd /tmp && curl https://a.b/commande');
if (shell !== null) box.append(shell);
win.present();

const errors: string[] = [];
const all = (w: Gtk.Widget | null): Gtk.Widget[] => {
  const out: Gtk.Widget[] = [];
  for (let c = w; c !== null; c = c.get_next_sibling()) out.push(c, ...all(c.get_first_child()));
  return out;
};
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
  const widgets = all(box.get_first_child());
  const view = widgets.find((w) => w instanceof Gtk.TextView);
  if (view instanceof Gtk.TextView) {
    // texte souligné = liens posés
    const linked: string[] = [];
    let run = '';
    for (const it = view.buffer.get_start_iter(); ; it.forward_char()) {
      const on = !it.is_end() && it.get_tags().some((t) => t.underlineSet);
      if (on) run += it.get_slice(((): Gtk.TextIter => { const n = it.copy(); n.forward_char(); return n; })());
      else if (run !== '') {
        linked.push(run);
        run = '';
      }
      if (it.is_end()) break;
    }
    if (linked.join(' ') !== 'http://localhost:4096 https://a.b/code') errors.push(`liens du texte : ${linked.join(' ')}`);
  } else errors.push('vue absente');
  if (label.get_text() !== output) errors.push(`texte modifié : ${label.get_text()}`);
  label.emit('activate-link', 'https://a.b/sortie?x=1&y=2');
  const step = widgets.find((w) => w instanceof Gtk.Label && w.label.includes('<a href="https://a.b/commande">'));
  if (step === undefined) errors.push('lien absent de la commande');
  else step.emit('activate-link', 'https://a.b/commande');
  if (testLinks.join(' ') !== 'https://a.b/sortie?x=1&y=2 https://a.b/commande') errors.push(`ouverts : ${testLinks.join(' ')}`);
  print(errors.length === 0 ? 'TEST OK' : errors.join('\n'));
  win.destroy();
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
loop.run();
