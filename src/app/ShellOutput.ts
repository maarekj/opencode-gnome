// Sortie d'une commande shell du serveur : lecture au fil de l'eau et fenêtre de suivi (#197).
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { cleanOutput, commandSummary, endLabel, wrapLines } from '../shared/backgroundtasks.ts';
import { fmtDuration } from '../shared/format.ts';
import type { Store } from '../shared/store.ts';
import type { ShellInfo } from '../shared/v2/schemas.ts';

/** fin de sortie lue au plus (octets côté serveur, caractères gardés ici) */
const MAX_OUTPUT = 400_000;
/** une ligne plus longue est coupée à l'affichage (mise en page GTK superlinéaire, #192) */
const MAX_LINE = 4000;
/** dernière lecture après la fin : essais avant d'abandonner (commande retirée du serveur) */
const FINAL_TRIES = 5;
/** lectures enchaînées au plus à chaque appel (rattrapage d'une longue sortie) */
const MAX_READS = 20;

export interface OutputFeed {
  /** sortie nettoyée lue jusqu'ici */
  readonly text: () => string;
  /** lit la suite ; false si la lecture a échoué (à retenter) */
  readonly read: () => Promise<boolean>;
}

export function outputFeed(store: Store, id: string, directory: string): OutputFeed {
  let raw = '';
  let clean = '';
  let cursor: number | undefined;
  let running: Promise<boolean> | null = null;
  const pull = async (): Promise<boolean> => {
    let changed = false;
    for (let i = 0; i < MAX_READS; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- chaque lecture part du curseur de la précédente
      const o = await store.client.v2.shellOutput(id, directory, cursor);
      // très longue sortie : seulement la fin
      if (o.size - o.cursor > MAX_OUTPUT) {
        cursor = o.size - MAX_OUTPUT;
        raw = '';
        continue;
      }
      const stuck = o.cursor === cursor;
      cursor = o.cursor;
      if (o.output !== '') {
        raw = (raw + o.output).slice(-MAX_OUTPUT);
        changed = true;
      }
      if (stuck || o.cursor >= o.size) break;
    }
    if (changed) clean = cleanOutput(raw);
    return true;
  };
  return {
    text: () => clean,
    read: () => {
      running ??= pull()
        .catch(() => false)
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}

const windows = new Map<string, Adw.Window>();

/** Fenêtre de la sortie d'une commande : en direct, suit la fin tant qu'on y est ; Échap ferme. */
export function openShellOutput(parent: Gtk.Widget, store: Store, s: ShellInfo, directory: string): void {
  const open = windows.get(s.id);
  if (open !== undefined) {
    open.present();
    return;
  }
  const root = parent.get_root();
  const app = root instanceof Gtk.Window ? root.application : null;
  const name = commandSummary(s.command);
  const win = new Adw.Window({ title: `Sortie — ${name}`, defaultWidth: 900, defaultHeight: 600, ...(app === null ? {} : { application: app }) });
  windows.set(s.id, win);
  const title = new Adw.WindowTitle({ title: name, tooltipText: s.command });
  const header = new Adw.HeaderBar({ titleWidget: title });
  const copy = new Gtk.Button({ iconName: 'edit-copy-symbolic', tooltipText: 'Copier la sortie' });
  header.pack_end(copy);
  const buffer = new Gtk.TextBuffer({ text: '(aucune sortie pour l’instant)' });
  const view = new Gtk.TextView({ buffer, editable: false, cursorVisible: false, monospace: true, wrapMode: Gtk.WrapMode.WORD_CHAR, topMargin: 8, bottomMargin: 8, leftMargin: 10, rightMargin: 10 });
  const scrolled = new Gtk.ScrolledWindow({ child: view, vexpand: true });
  const toolbar = new Adw.ToolbarView({ content: scrolled });
  toolbar.add_top_bar(header);
  win.content = toolbar;

  const feed = outputFeed(store, s.id, directory);
  copy.connect('clicked', () => copy.get_clipboard().set(feed.text()));
  // position suivie au défilement : la hauteur du texte est validée en différé, la comparer au
  // moment d'ajouter du texte ferait croire qu'on a quitté la fin
  const adj = scrolled.get_vadjustment();
  let follow = true;
  let upper = 0;
  adj.connect('value-changed', () => {
    follow = adj.value + adj.pageSize >= adj.upper - 20;
  });
  adj.connect('changed', () => {
    if (follow && adj.upper !== upper) adj.value = adj.upper - adj.pageSize;
    upper = adj.upper;
  });

  let shown = '';
  let closed = false;
  let timer = 0;
  const show = (): void => {
    const text = wrapLines(feed.text(), MAX_LINE);
    if (closed || text === shown) return;
    // ajout à la fin : sélection et position gardées
    if (shown !== '' && text.startsWith(shown)) buffer.insert(buffer.get_end_iter(), text.slice(shown.length), -1);
    else buffer.text = text;
    shown = text;
  };
  let tries = 0;
  const tick = async (): Promise<void> => {
    // état lu avant la sortie : après la fin, une dernière lecture la complète
    const running = store.shells.peek().some((x) => x.id === s.id);
    const end = store.shellEnd(s.id);
    title.subtitle = running
      ? `en cours depuis ${fmtDuration(Date.now() - s.time.started)}`
      : end === undefined
        ? 'terminée'
        : `${endLabel(end.status, end.exit).label} · ${fmtDuration(end.at - s.time.started)}`;
    const ok = await feed.read();
    show();
    if (!running) tries += 1;
    if (!running && (ok || tries >= FINAL_TRIES) && timer !== 0) {
      GLib.source_remove(timer);
      timer = 0;
    }
  };
  timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    void tick();
    return GLib.SOURCE_CONTINUE;
  });
  void tick();
  const keys = new Gtk.EventControllerKey();
  keys.connect('key-pressed', (_c: Gtk.EventControllerKey, keyval: number) => {
    if (keyval !== Gdk.KEY_Escape) return false;
    win.close();
    return true;
  });
  win.add_controller(keys);
  win.connect('close-request', () => {
    closed = true;
    if (timer !== 0) GLib.source_remove(timer);
    timer = 0;
    windows.delete(s.id);
    return false;
  });
  win.present();
}
