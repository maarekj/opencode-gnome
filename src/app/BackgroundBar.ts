// Bandeau des tâches de fond d'une session, au-dessus du compositeur (#197) : commandes lancées par
// l'agent en arrière-plan et sous-agents. Replié : une ligne ; déplié : une ligne par tâche, chaque
// commande dépliable avec la vue structurée de l'outil shell.
import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import { onCleanup, type Accessor } from 'gnim';
import { clipLines, commandSummary, endLabel, lastLines, shellPlace, subagentTitle } from '../shared/backgroundtasks.ts';
import type { Conversation, ToolCall } from '../shared/conversation.ts';
import { errorMessage } from '../shared/errors.ts';
import { fmtDuration } from '../shared/format.ts';
import { isWorking, type SessionView, type Store } from '../shared/store.ts';
import type { ShellInfo } from '../shared/v2/schemas.ts';
import { linkedLabel } from './Links.ts';
import { horizontalScroller, ShellCommand } from './ShellCommand.ts';
import { openShellOutput, outputFeed } from './ShellOutput.ts';

/** commande au premier plan (l'agent l'attend, elle est dans la conversation) : affichée si elle dure */
const FOREGROUND_MS = 10_000;
/** commande tout juste lancée : l'état de son appel d'outil n'est pas encore connu */
const GRACE_MS = 1000;
/** commande terminée dont l'appel d'outil n'est toujours pas clos : abandonnée après ce délai */
const UNDECIDED_MS = 60_000;
const TAIL_LINES = 10;
/** lignes plus longues coupées (la fenêtre de sortie montre tout) */
const MAX_LINE = 1000;
/** dernière lecture après la fin : essais avant d'abandonner */
const FINAL_TRIES = 5;

interface Row {
  readonly widget: Gtk.Widget;
  readonly tick: () => void;
}

interface Ended {
  readonly shell: ShellInfo;
  readonly ok: boolean;
  readonly label: string;
  readonly at: number;
}

const icon = (iconName: string, tooltipText: string, css: string): Gtk.Image => new Gtk.Image({ iconName, tooltipText, cssClasses: [css] });

function flatButton(iconName: string, tooltipText: string, clicked: (b: Gtk.Button) => void): Gtk.Button {
  const b = new Gtk.Button({ iconName, tooltipText, valign: Gtk.Align.START, cssClasses: ['flat', 'circular'] });
  b.connect('clicked', () => clicked(b));
  return b;
}

export function backgroundBar(opts: {
  store: Store;
  sessionID: string;
  conversation: Conversation;
  directory: () => string;
  toast: (m: string) => void;
  /** page affichée : sinon rien n'est relu */
  active: Accessor<boolean>;
  openSubagent: (sessionID: string) => void;
}): Gtk.Widget {
  const { store, sessionID, conversation, directory, toast } = opts;

  // ---------------------------------------------------------------- tâches affichées
  /** commandes de la session vues en cours, pas encore classées comme terminées */
  const seen = new Map<string, ShellInfo>();
  const ended = new Map<string, Ended>();
  /** arrêtées d'ici : retirées sans laisser de ligne */
  const stopped = new Set<string>();

  /** Appels d'outils de la conversation : par callID, et sessions des sous-agents que l'agent attend. */
  const calls = (): { tools: Map<string, ToolCall>; sessions: Set<string> } => {
    const tools = new Map<string, ToolCall>();
    const sessions = new Set<string>();
    for (const b of conversation.blocks.peek()) {
      const item = b.item.peek();
      if (item.kind !== 'tool') continue;
      tools.set(item.tool.callID, item.tool);
      const child = item.tool.metadata['sessionID'];
      if (typeof child === 'string' && shellPlace(item.tool) === 'waited') sessions.add(child);
    }
    return { tools, sessions };
  };

  const tasks = (): { shells: ShellInfo[]; subagents: SessionView[]; pending: boolean } => {
    const { tools, sessions } = calls();
    const loading = conversation.loading.peek();
    const now = Date.now();
    const placeOf = (s: ShellInfo): ReturnType<typeof shellPlace> => {
      const call = s.metadata['callID'];
      return typeof call === 'string' ? shellPlace(tools.get(call)) : 'background';
    };
    const own = store.shells.peek().filter((s) => s.metadata['sessionID'] === sessionID && !stopped.has(s.id));
    const shells = own.filter((s) => {
      seen.set(s.id, s);
      const age = now - s.time.started;
      const place = placeOf(s);
      if (place === 'background') return true;
      // appel inconnu : historique pas encore lu, ou commande plus ancienne que lui
      if (place === null) return !loading && age > GRACE_MS;
      return age > FOREGROUND_MS;
    });
    const children = [...store.children.peek().values()].filter((v) => v.session.parentID === sessionID && (isWorking(v.activity) || v.activity === 'question' || v.activity === 'permission'));
    const subagents = children.filter((v) => !sessions.has(v.session.id));
    // disparues : terminées. Classées dès que leur appel d'outil est connu, même page masquée
    let undecided = false;
    for (const s of seen.values()) {
      if (own.some((x) => x.id === s.id)) continue;
      const end = store.shellEnd(s.id);
      const place = placeOf(s);
      if (end !== undefined && !stopped.has(s.id) && (place === 'waited' || (place === null && loading)) && now - end.at < UNDECIDED_MS) {
        undecided = true;
        continue;
      }
      seen.delete(s.id);
      if (end === undefined || stopped.has(s.id)) continue;
      if (place === 'background' || (place === null && end.at - s.time.started > GRACE_MS)) ended.set(s.id, { shell: s, ...endLabel(end.status, end.exit), at: end.at });
    }
    return { shells, subagents, pending: undecided || own.length > shells.length || children.length > subagents.length };
  };

  // ---------------------------------------------------------------- lignes
  const detailsOpen = new Set<string>();

  const shellRow = (s: ShellInfo, end?: Ended): Row => {
    const feed = outputFeed(store, s.id, directory());
    const row = new Gtk.Box({ spacing: 4, cssClasses: ['background-row'] });
    const main = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, hexpand: true });
    const head = new Gtk.Box({ spacing: 8 });
    head.append(end === undefined ? new Adw.Spinner() : icon(end.ok ? 'object-select-symbolic' : 'dialog-error-symbolic', end.label, end.ok ? 'success' : 'error'));
    head.append(new Gtk.Label({ label: commandSummary(s.command), xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, tooltipText: s.command, cssClasses: ['monospace'] }));
    const state = new Gtk.Label({ cssClasses: ['dim-label', 'caption', 'numeric'] });
    head.append(state);
    // comme la carte de l'outil shell : commande structurée puis sortie, construites au dépliage
    const details = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, marginTop: 6, marginBottom: 4 });
    const last = new Gtk.Label({ xalign: 0, marginStart: 40, ellipsize: Pango.EllipsizeMode.END, visible: false, cssClasses: ['dim-label', 'monospace', 'caption'] });
    const tail = new Gtk.Label({ xalign: 0, selectable: true, cssClasses: ['monospace', 'tool-output-text'] });
    const expander = new Gtk.Expander({ labelWidget: head, child: details, hexpand: true });
    let built = false;
    const show = (): void => {
      const text = feed.text().trimEnd();
      last.label = clipLines(lastLines(text, 1), 300);
      last.visible = text !== '' && !expander.expanded;
      const lines = clipLines(lastLines(text, TAIL_LINES), MAX_LINE);
      if (expander.expanded && tail.label !== lines) tail.label = text === '' ? '(aucune sortie pour l’instant)' : lines;
    };
    const toggled = (): void => {
      if (expander.expanded) detailsOpen.add(s.id);
      else detailsOpen.delete(s.id);
      if (expander.expanded && !built) {
        built = true;
        details.append(ShellCommand(s.command) ?? linkedLabel(`$ ${s.command}`, { wrap: true, wrapMode: Pango.WrapMode.CHAR, cssClasses: ['monospace', 'tool-output'] }));
        const box = new Gtk.Box({ cssClasses: ['tool-output'] });
        box.append(horizontalScroller(tail));
        details.append(box);
      }
      show();
    };
    expander.connect('notify::expanded', toggled);
    // ligne reconstruite (commande terminée) : dépliage gardé
    expander.expanded = detailsOpen.has(s.id);
    main.append(expander);
    main.append(last);
    row.append(main);
    row.append(flatButton('text-x-generic-symbolic', 'Ouvrir la sortie dans une fenêtre', (b) => openShellOutput(b, store, s, directory())));
    row.append(
      end === undefined
        ? flatButton('media-playback-stop-symbolic', 'Arrêter la commande', (b) => {
            b.sensitive = false;
            stopped.add(s.id);
            store.client.v2
              .removeShell(s.id, directory())
              .then(() => {
                store.forgetShell(s.id);
                return null;
              })
              .catch((e: unknown) => {
                stopped.delete(s.id);
                b.sensitive = true;
                toast(`Arrêt impossible : ${errorMessage(e)}`);
              });
          })
        : flatButton('window-close-symbolic', 'Retirer de la liste', () => {
            ended.delete(s.id);
            update();
          }),
    );
    // terminée : lue jusqu'à une lecture réussie
    let finalRead = false;
    let tries = 0;
    const tick = (): void => {
      state.label = end === undefined ? fmtDuration(Date.now() - s.time.started) : `${end.label} · ${fmtDuration(end.at - s.time.started)}`;
      if (finalRead) return;
      tries += 1;
      void feed.read().then((ok) => {
        show();
        if (end === undefined) return null;
        finalRead = ok || tries >= FINAL_TRIES;
        // la minuterie du bandeau ne tourne pas quand tout est terminé
        if (!finalRead) {
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            tick();
            return GLib.SOURCE_REMOVE;
          });
        }
        return null;
      });
    };
    return { widget: row, tick };
  };

  const subagentRow = (v: SessionView): Row => {
    const asks = v.activity === 'question' || v.activity === 'permission';
    // aligné sur les commandes, qui ont une flèche de dépliage
    const row = new Gtk.Box({ spacing: 8, marginStart: 16, cssClasses: ['background-row'] });
    row.append(asks ? icon('dialog-warning-symbolic', 'Réponse attendue', 'warning') : new Adw.Spinner());
    row.append(new Gtk.Label({ label: subagentTitle(v.session.title) || 'Sous-agent', xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END }));
    const state = new Gtk.Label({ cssClasses: ['dim-label', 'caption', 'numeric'] });
    row.append(state);
    row.append(flatButton('go-next-symbolic', 'Ouvrir la conversation du sous-agent', () => opts.openSubagent(v.session.id)));
    return {
      widget: row,
      tick: () => {
        state.label = asks ? 'réponse attendue' : `sous-agent · ${fmtDuration(Date.now() - v.session.time.created)}`;
      },
    };
  };

  // ---------------------------------------------------------------- bandeau
  const spinner = new Adw.Spinner();
  const doneIcon = new Gtk.Image({ cssClasses: ['dim-label'] });
  const title = new Gtk.Label({ cssClasses: ['heading'] });
  const summary = new Gtk.Label({ xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, cssClasses: ['dim-label'] });
  const failures = new Gtk.Label({ visible: false, cssClasses: ['error', 'caption'] });
  const arrow = new Gtk.Image({ iconName: 'pan-up-symbolic' });
  const headBox = new Gtk.Box({ spacing: 8 });
  for (const w of [spinner, doneIcon, title, summary, failures, arrow]) headBox.append(w);
  const toggle = new Gtk.ToggleButton({ child: headBox, cssClasses: ['flat', 'background-head'] });
  const list = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 });
  const scrolled = new Gtk.ScrolledWindow({ child: list, hscrollbarPolicy: Gtk.PolicyType.NEVER, propagateNaturalHeight: true, maxContentHeight: 340, visible: false, cssClasses: ['background-list'] });
  const bar = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, marginStart: 18, marginEnd: 18, marginBottom: 8, visible: false, cssClasses: ['card', 'background-bar'] });
  bar.append(toggle);
  bar.append(scrolled);

  let rows: { readonly key: string; readonly row: Row }[] = [];
  let timer = 0;
  const update = (): void => {
    const { shells, subagents, pending } = tasks();
    const running = shells.length + subagents.length;
    const total = running + ended.size;
    bar.visible = total > 0;
    // minuterie seulement s'il y a quelque chose à suivre
    const follow = opts.active.peek() && (running > 0 || pending);
    if (follow && timer === 0) {
      timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        update();
        return GLib.SOURCE_CONTINUE;
      });
    } else if (!follow && timer !== 0) {
      GLib.source_remove(timer);
      timer = 0;
    }
    if (total === 0) toggle.active = false;

    spinner.visible = running > 0;
    const failed = [...ended.values()].filter((e) => !e.ok).length;
    doneIcon.visible = running === 0;
    doneIcon.iconName = failed > 0 ? 'dialog-error-symbolic' : 'object-select-symbolic';
    const n = running === 0 ? ended.size : running;
    title.label = `${n} tâche${n > 1 ? 's' : ''} de fond${running > 0 ? '' : n > 1 ? ' terminées' : ' terminée'}`;
    // replié : la tâche la plus récente
    const newest = shells.toSorted((a, b) => b.time.started - a.time.started)[0];
    const child = subagents[0];
    const over = [...ended.values()].at(-1);
    const latest = (): string => {
      if (newest !== undefined) return `${commandSummary(newest.command)} · ${fmtDuration(Date.now() - newest.time.started)}`;
      if (child !== undefined) return subagentTitle(child.session.title);
      return over === undefined ? '' : `${commandSummary(over.shell.command)} · ${over.label}`;
    };
    // un échec se voit sans déplier, même si d'autres tâches continuent
    failures.visible = !toggle.active && running > 0 && failed > 0;
    failures.label = `${failed} en échec`;
    summary.label = toggle.active ? '' : latest();
    toggle.tooltipText = toggle.active ? 'Replier les tâches de fond' : 'Afficher les tâches de fond';
    toggle.update_property([Gtk.AccessibleProperty.LABEL], [title.label]);

    // replié : ni lignes ni lecture des sorties
    const wanted = toggle.active
      ? [
          ...shells.map((s) => ({ key: s.id, make: () => shellRow(s) })),
          ...subagents.map((v) => ({ key: `${v.session.id}|${v.activity}|${v.session.title}`, make: () => subagentRow(v) })),
          ...[...ended.values()].map((e) => ({ key: `${e.shell.id}|fin`, make: () => shellRow(e.shell, e) })),
        ]
      : [];
    for (const r of rows) if (!wanted.some((w) => w.key === r.key)) list.remove(r.row.widget);
    const old = new Map(rows.map((r) => [r.key, r.row]));
    let after: Gtk.Widget | null = null;
    rows = wanted.map((w) => {
      const kept = old.get(w.key);
      const row = kept ?? w.make();
      if (kept === undefined) list.insert_child_after(row.widget, after);
      else list.reorder_child_after(row.widget, after);
      after = row.widget;
      return { key: w.key, row };
    });
    for (const r of rows) r.row.tick();
  };
  toggle.connect('toggled', () => {
    scrolled.visible = toggle.active;
    arrow.iconName = toggle.active ? 'pan-down-symbolic' : 'pan-up-symbolic';
    update();
  });

  // nouveau message de l'utilisateur : les tâches terminées ont été vues. Dernier message comparé,
  // pas leur nombre : il augmente aussi quand d'anciens messages sont chargés
  let lastMessage = conversation.userMessages().at(-1)?.id;
  onCleanup(
    conversation.blocks.subscribe(() => {
      const all = conversation.userMessages();
      const id = all.at(-1)?.id;
      if (id === lastMessage) return;
      // le précédent est toujours là, avant le nouveau (sinon : premier chargement ou message annulé)
      const added = lastMessage !== undefined && all.some((m) => m.id === lastMessage);
      lastMessage = id;
      if (added && ended.size > 0) {
        ended.clear();
        update();
      }
    }),
  );
  onCleanup(store.shells.subscribe(update));
  onCleanup(store.children.subscribe(update));
  onCleanup(opts.active.subscribe(update));
  onCleanup(conversation.loading.subscribe(update));
  onCleanup(() => {
    if (timer !== 0) GLib.source_remove(timer);
    timer = 0;
  });
  update();
  store.loadShells(directory()).catch((e: unknown) => console.error(`commandes en cours : ${errorMessage(e)}`));
  return bar;
}
