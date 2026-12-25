// Annotation d'un message de l'agent (#200) : fenêtre avec le texte du message, sélection d'un
// passage → commentaire (comme la revue commentée de la fenêtre git), commentaire général, puis
// envoi à l'agent sous forme d'un prompt structuré.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import { annotatePrompt, type Annotation } from '../shared/annotate.ts';
import { askComment } from './ReviewPanel.tsx';

export interface AnnotateSource {
  /** titre de la fenêtre (titre de la session) */
  readonly title: string;
  /** texte (markdown source) du message à annoter */
  readonly text: string;
  readonly send: (prompt: string) => Promise<void>;
  readonly toast?: (message: string) => void;
}

/** Ouvre la fenêtre d'annotation sur un message. */
export function openAnnotateWindow(parent: Gtk.Widget, source: AnnotateSource): void {
  const root = parent.get_root();
  const app = root instanceof Gtk.Window ? root.application : null;
  const win = new Adw.Window({ title: `Annoter — ${source.title}`, defaultWidth: 1150, defaultHeight: 760, ...(app === null ? {} : { application: app }) });

  const annotations: Annotation[] = [];

  // texte du message, sélectionnable ; les passages annotés sont surlignés
  const buffer = new Gtk.TextBuffer({ text: source.text });
  const mark = new Gtk.TextTag({ background: '#f6d32d55' });
  buffer.get_tag_table().add(mark);
  const view = new Gtk.TextView({
    buffer,
    editable: false,
    cursorVisible: true,
    wrapMode: Gtk.WrapMode.WORD_CHAR,
    topMargin: 16,
    bottomMargin: 16,
    leftMargin: 18,
    rightMargin: 18,
  });

  // panneau latéral : annotations, commentaire général, envoi
  const list = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 10, marginStart: 12, marginEnd: 12, marginTop: 12 });
  const empty = new Gtk.Label({
    label: 'Sélectionne un passage du message, puis « Commenter la sélection ».',
    wrap: true,
    cssClasses: ['dim-label'],
    marginTop: 12,
    marginStart: 12,
    marginEnd: 12,
  });
  const sendBtn = new Gtk.Button({ cssClasses: ['suggested-action', 'pill'], halign: Gtk.Align.CENTER, marginTop: 6, marginBottom: 12 });
  const refresh = (): void => {
    for (let w = list.get_first_child(); w !== null; ) {
      const next = w.get_next_sibling();
      list.remove(w);
      w = next;
    }
    empty.visible = annotations.length === 0;
    annotations.forEach((a, i) => {
      const card = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, cssClasses: ['card'], marginTop: 2 });
      const head = new Gtk.Box({ spacing: 6, marginTop: 8, marginStart: 10, marginEnd: 6 });
      const excerptLine = a.excerpt.trim().split('\n')[0] ?? '';
      head.append(new Gtk.Label({ label: `« ${excerptLine}${a.excerpt.trim().includes('\n') ? ' …' : ''} »`, xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, tooltipText: a.excerpt, cssClasses: ['dim-label', 'caption'] }));
      const remove = new Gtk.Button({ iconName: 'user-trash-symbolic', tooltipText: 'Retirer cette annotation', cssClasses: ['flat', 'circular'], valign: Gtk.Align.CENTER });
      remove.connect('clicked', () => {
        annotations.splice(i, 1);
        refresh();
      });
      head.append(remove);
      card.append(head);
      card.append(new Gtk.Label({ label: a.text, xalign: 0, wrap: true, marginStart: 10, marginEnd: 10, marginBottom: 10 }));
      list.append(card);
    });
    sendBtn.label = annotations.length === 0 ? 'Envoyer' : `Envoyer (${annotations.length})`;
    sendBtn.sensitive = annotations.length > 0 || global.buffer.text.trim() !== '';
  };

  const global = new Gtk.TextView({ wrapMode: Gtk.WrapMode.WORD_CHAR, topMargin: 8, bottomMargin: 8, leftMargin: 10, rightMargin: 10, acceptsTab: false });
  global.update_property([Gtk.AccessibleProperty.LABEL], ['Commentaire général']);
  global.buffer.connect('changed', () => refresh());

  const comment = new Gtk.Button({ label: 'Commenter la sélection', sensitive: false });
  comment.connect('clicked', () => {
    const [has, start, end] = buffer.get_selection_bounds();
    if (!has) return;
    const excerpt = buffer.get_text(start, end, false);
    askComment(win, 'Annoter le passage', excerpt, '', (text) => {
      annotations.push({ excerpt, text });
      buffer.apply_tag(mark, start, end);
      refresh();
    });
  });
  buffer.connect('notify::has-selection', () => {
    comment.sensitive = buffer.hasSelection;
  });

  sendBtn.connect('clicked', () => {
    const prompt = annotatePrompt(annotations, global.buffer.text);
    sendBtn.sensitive = false;
    source
      .send(prompt)
      .then(() => {
        source.toast?.(`Annotations envoyées (${annotations.length})`);
        win.close();
        return null;
      })
      .catch((e: unknown) => {
        sendBtn.sensitive = true;
        source.toast?.(`Envoi impossible : ${e instanceof Error ? e.message : String(e)}`);
      });
  });

  const side = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  side.append(new Gtk.Label({ label: 'Annotations', cssClasses: ['heading'], marginTop: 12 }));
  side.append(empty);
  const scroll = new Gtk.ScrolledWindow({ child: list, vexpand: true, hscrollbarPolicy: Gtk.PolicyType.NEVER });
  side.append(scroll);
  side.append(new Gtk.Label({ label: 'Commentaire général', xalign: 0, cssClasses: ['heading', 'dim-label'], marginStart: 12, marginTop: 6 }));
  side.append(new Gtk.ScrolledWindow({ child: global, minContentHeight: 70, maxContentHeight: 160, propagateNaturalHeight: true, cssClasses: ['card'], marginStart: 12, marginEnd: 12, marginTop: 4 }));
  side.append(sendBtn);

  const header = new Adw.HeaderBar({ titleWidget: new Adw.WindowTitle({ title: 'Annoter le message', subtitle: source.title }) });
  header.pack_start(comment);
  const split = new Adw.OverlaySplitView({
    content: new Gtk.ScrolledWindow({ child: view, vexpand: true }),
    sidebar: side,
    sidebarPosition: Gtk.PackType.END,
    showSidebar: true,
    minSidebarWidth: 320,
    maxSidebarWidth: 420,
  });
  const toolbar = new Adw.ToolbarView({ content: split });
  toolbar.add_top_bar(header);
  win.content = toolbar;

  const keys = new Gtk.EventControllerKey();
  keys.connect('key-pressed', (_c: Gtk.EventControllerKey, keyval: number) => {
    if (keyval !== Gdk.KEY_Escape) return false;
    win.close();
    return true;
  });
  win.add_controller(keys);
  refresh();
  win.present();
}
