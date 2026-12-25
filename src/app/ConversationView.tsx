// Affichage d'une conversation : messages utilisateur, réponses (markdown), réflexion, appels d'outils.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import { createComputed, createRoot, createMemo, createState, onCleanup, With, type Accessor } from 'gnim';
import { requestCall, stripImageMarkers, type Block, type Conversation, type Item, type ToolCall, type TurnInfo } from '../shared/conversation.ts';
import type { Activity } from '../shared/store.ts';
import { AttachmentView } from './Attachments.tsx';
import { shellPlace } from '../shared/backgroundtasks.ts';
import { esc, fmtDuration, fmtFullDate, fmtRun, fmtStamp } from '../shared/format.ts';
import type { FormV2, PermissionV2 } from '../shared/v2/schemas.ts';
import { readInfo, type ReadInfo } from '../shared/toolread.ts';
import { createDiffView } from './DiffView.ts';
import { keyedBox } from './KeyedBox.ts';
import { paused } from './Paused.ts';
import { openFile } from './OpenFolder.ts';
import { ReadButton } from './Voice.ts';
import { horizontalScroller, ShellCommand } from './ShellCommand.ts';
import { linkedLabel } from './Links.ts';
import { createMarkdownView, MarkdownView } from './Markdown.tsx';
import { AnsweredQuestions, PermissionCard, QuestionCard, type RequestActions } from './Requests.tsx';
import { todosOfCall, TodoRows, todoSummary } from './TodoPanel.tsx';
import { isUiTool, uiToolWidget } from './UiToolViews.tsx';

/** Demande en attente d'une réponse de l'utilisateur. */
type Pending = { readonly kind: 'permission'; readonly request: PermissionV2 } | { readonly kind: 'question'; readonly request: FormV2 };

/** Cartes de demandes actuellement construites (id de la demande -> widget), pour la pastille. */
class CardRegistry {
  readonly #cards = new Map<string, Gtk.Widget>();
  readonly #listeners = new Set<() => void>();

  add(id: string, widget: Gtk.Widget): void {
    this.#cards.set(id, widget);
    this.#changed();
  }

  remove(id: string, widget: Gtk.Widget): void {
    if (this.#cards.get(id) === widget) this.#cards.delete(id);
    this.#changed();
  }

  get(id: string): Gtk.Widget | undefined {
    return this.#cards.get(id);
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  #changed(): void {
    for (const fn of this.#listeners) fn();
  }
}

/** Accès aux sessions des sous-agents (outil `task`). */
export interface SubagentContext {
  /** activité d'une session (travail, permission ou question en attente) ; `changed` change avec elle */
  readonly activity: (sessionID: string) => Activity;
  readonly changed: Accessor<unknown>;
  /** suit la session du sous-agent en direct ; libérée avec `dispose()` */
  readonly track: (sessionID: string) => Conversation;
  /** ouvre la conversation du sous-agent */
  readonly open: (sessionID: string) => void;
}

interface FlowContext {
  readonly conversation: Conversation;
  readonly actions: RequestActions;
  readonly cards: CardRegistry;
  /** afficher les appels d'outils (bascule globale) */
  readonly showTools: Accessor<boolean>;
  readonly subagents: SubagentContext | undefined;
  /** fork de la session à partir d'un message de l'utilisateur */
  readonly fork: ((messageID: string, text: string) => void) | undefined;
  /** annotation d'un message de l'agent (fenêtre dédiée, #200) */
  readonly annotate: ((text: string) => void) | undefined;
  /** page affichée : sinon le markdown en cours d'écriture n'est pas redessiné (#158) */
  readonly active: Accessor<boolean>;
}

/**
 * Appel d'outil toujours affiché, même quand les outils sont masqués : erreur, question
 * (dialogue avec l'utilisateur plutôt qu'outillage), ou affichage demandé par l'agent (ui_*, #193).
 */
const alwaysShown = (t: ToolCall): boolean => t.status === 'error' || t.name === 'question' || isUiTool(t.name);

const pendingList = (c: Conversation): Pending[] => [
  ...c.permissions().map((request): Pending => ({ kind: 'permission', request })),
  ...c.questions().map((request): Pending => ({ kind: 'question', request })),
];

/** Carte d'une demande, enregistrée pour la pastille tant qu'elle existe. */
/**
 * Commande de l'appel d'outil `callID` (bash) : la demande de permission n'en porte que les
 * motifs, découpés par opencode.
 */
function toolCommand(conversation: Conversation, callID: string | undefined): string | undefined {
  if (callID === undefined) return undefined;
  for (const b of conversation.blocks.peek()) {
    const item = b.item.peek();
    if (item.kind === 'tool' && item.tool.callID === callID) return field(item.tool.input, 'command');
  }
  return undefined;
}

function RequestCard({ pending, ctx }: { pending: Pending; ctx: FlowContext }): Gtk.Widget {
  const widget =
    pending.kind === 'permission' ? (
      <PermissionCard request={pending.request} actions={ctx.actions} command={toolCommand(ctx.conversation, requestCall(pending.request))} />
    ) : (
      <QuestionCard request={pending.request} actions={ctx.actions} />
    );
  if (!(widget instanceof Gtk.Widget)) throw new TypeError('widget attendu');
  ctx.cards.add(pending.request.id, widget);
  onCleanup(() => ctx.cards.remove(pending.request.id, widget));
  return widget;
}

const MAX_OUTPUT = 8000;

const truncate = (s: string, max = MAX_OUTPUT): string => (s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} caractères de plus)` : s);

const asText = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  return JSON.stringify(v, null, 2);
};

const field = (v: unknown, key: string): string | undefined => {
  if (typeof v !== 'object' || v === null || !(key in v)) return undefined;
  const value: unknown = Reflect.get(v, key);
  return typeof value === 'string' ? value : undefined;
};

/** Résumé d'un appel d'outil sur une ligne. */
function toolSummary(t: ToolCall): string {
  const input = t.input;
  const fromInput = field(input, 'command') ?? field(input, 'path') ?? field(input, 'pattern') ?? field(input, 'url') ?? field(input, 'query') ?? field(input, 'description');
  const full = t.title ?? fromInput ?? t.name;
  const lines = full.trim().split('\n');
  return lines.length > 1 ? `${lines[0] ?? ''} …` : full;
}

function Code({ text, css = [] }: { text: string; css?: string[] }): Gtk.Widget {
  return linkedLabel(text, { wrap: true, wrapMode: Pango.WrapMode.CHAR, cssClasses: ['monospace', 'tool-output', ...css] });
}

const isShell = (name: string): boolean => name === 'shell' || name === 'bash';

const runTooltip = (start: number | undefined, end: number | undefined): string =>
  [start === undefined || start <= 0 ? '' : `Début : ${fmtFullDate(start)}`, end === undefined ? '' : `Fin : ${fmtFullDate(end)}`].filter((x) => x !== '').join('\n');

/**
 * À droite de la ligne d'un outil : heure de début (date si ce n'est pas aujourd'hui) ; commande
 * shell : durée en plus, en direct tant qu'elle tourne (#201).
 */
function ToolTime(t: ToolCall, conversation: Conversation): Gtk.Label {
  const { end } = t.time;
  const label = new Gtk.Label({ valign: Gtk.Align.CENTER, cssClasses: ['dim-label', 'caption', 'numeric', 'tool-time'] });
  // passée en arrière-plan : l'outil rend la main aussitôt, sa durée n'est pas celle de la commande
  const background = isShell(t.name) && shellPlace(t) === 'background';
  const live = isShell(t.name) && t.status === 'running';
  const update = (): void => {
    // relu : la commande démarre après l'appel (permission attendue)
    const start = conversation.startOf(t);
    const took = !isShell(t.name) || background ? undefined : live ? Date.now() - start : end === undefined ? undefined : end - start;
    label.label = fmtRun(start, took) + (background ? ' · arrière-plan' : '');
    label.visible = start > 0;
    label.tooltipText = runTooltip(start, background ? undefined : end);
  };
  update();
  if (live) {
    // la ligne est reconstruite à la fin de l'appel : la minuterie s'arrête avec l'ancienne
    let timer = 0;
    label.connect('map', () => {
      update();
      if (timer === 0) {
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
          update();
          return GLib.SOURCE_CONTINUE;
        });
      }
    });
    label.connect('unmap', () => {
      if (timer !== 0) GLib.source_remove(timer);
      timer = 0;
    });
  }
  return label;
}

function StatusIcon({ status }: { status: string }): JSX.Element {
  switch (status) {
    case 'streaming':
    case 'running':
      return <Adw.Spinner />;
    case 'error':
      return <Gtk.Image iconName="dialog-error-symbolic" cssClasses={['error']} />;
    default:
      return <Gtk.Image iconName="object-select-symbolic" cssClasses={['dim-label']} />;
  }
}

/**
 * Sortie d'une commande (outil bash) : lignes telles quelles, sans retour à la ligne automatique,
 * dans un défilement horizontal (même présentation que la commande structurée).
 */
function ScrolledOutput(text: string, css: string[]): Gtk.Widget {
  const label = linkedLabel(text, { cssClasses: ['monospace', 'tool-output-text', ...css] });
  const box = new Gtk.Box({ cssClasses: ['tool-output'] });
  box.append(horizontalScroller(label));
  return box;
}

/** Commande shell lancée en arrière-plan (v2) : l'outil rend la main aussitôt (#182). */
const backgroundShell = (t: ToolCall): boolean => t.input['background'] === true && t.output.startsWith('Command moved to the background');

function ToolDetails({ tool }: { tool: ToolCall }): JSX.Element {
  const input = tool.input;
  const command = field(input, 'command');
  // arrière-plan : pas le message technique d'OpenCode ; la sortie arrive à la fin de la commande
  const output = backgroundShell(tool) ? "Lancée en arrière-plan : suivie dans « tâches de fond » (au-dessus de la saisie), résultat à la fin de la commande." : tool.output;
  const error = tool.error ?? '';
  return (
    <Gtk.Box orientation={Gtk.Orientation.VERTICAL} spacing={6} marginTop={6} marginStart={28}>
      {command === undefined ? (
        <Code text={truncate(asText(input), 3000)} css={['dim-label']} />
      ) : (
        // enchaînements, pipes, arguments longs : vue structurée (#143)
        (ShellCommand(command) ?? <Code text={`$ ${command}`} />)
      )}
      {output === '' ? null : command === undefined ? <Code text={truncate(output)} /> : ScrolledOutput(truncate(output), [])}
      {error === '' ? null : command === undefined ? <Code text={truncate(error)} css={['error']} /> : ScrolledOutput(truncate(error), ['error'])}
    </Gtk.Box>
  );
}

/** Appel `todowrite` / `todoread` : une ligne « Liste de tâches mise à jour · 3/7 », les tâches en détail. */
function TodoToolLine({ tool: p, open, conversation }: { tool: ToolCall; open: Unfold; conversation: Conversation }): JSX.Element {
  const todos = todosOfCall(p.input, p.metadata);
  if (todos === null || p.status === 'error') return <ToolLine tool={p} open={open} conversation={conversation} generic />;
  const label = p.name === 'todoread' ? 'Liste de tâches consultée' : 'Liste de tâches mise à jour';
  return (
    <Gtk.Expander
      expanded={open.value}
      onNotifyExpanded={(self: Gtk.Expander) => {
        open.value = self.expanded;
      }}
    >
      <Gtk.Box $type="label" spacing={8}>
        <StatusIcon status={p.status} />
        <Gtk.Label label={label} cssClasses={['heading']} />
        <Gtk.Label label={todoSummary(todos)} ellipsize={Pango.EllipsizeMode.END} xalign={0} hexpand cssClasses={['dim-label']} />
        {ToolTime(p, conversation)}
      </Gtk.Box>
      <Gtk.Box marginTop={6} marginStart={28}>
        <TodoRows todos={todos} />
      </Gtk.Box>
    </Gtk.Expander>
  );
}

const prefix = (sign: string, s: string): string[] => (s === '' ? [] : s.replace(/\n$/u, '').split('\n').map((l) => sign + l));

/** Diff d'un appel `edit` / `write` : celui calculé par opencode, sinon reconstitué depuis l'entrée. */
function editPatch(p: ToolCall): string | null {
  const input = p.input;
  const diff = field(p.metadata, 'diff');
  if (diff !== undefined && diff.includes('@@')) return diff;
  if (p.name === 'write') {
    const lines = prefix('+', field(input, 'content') ?? '');
    return lines.length === 0 ? null : [`@@ -0,0 +1,${lines.length} @@`, ...lines].join('\n');
  }
  const before = field(input, 'oldString');
  const after = field(input, 'newString');
  if (before === undefined || after === undefined) return null;
  return ['@@ @@', ...prefix('-', before), ...prefix('+', after)].join('\n');
}

/** « +3 », « −1 » d'un diff (vides si aucune ligne). */
function diffStat(patch: string): { add: string; del: string } {
  let add = 0;
  let del = 0;
  for (const l of patch.split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) add++;
    else if (l.startsWith('-') && !l.startsWith('---')) del++;
  }
  return { add: add > 0 ? `+${add}` : '', del: del > 0 ? `−${del}` : '' };
}

/**
 * Appel `edit` / `write` : chemin, décompte des lignes ajoutées / retirées et bouton pour ouvrir le
 * fichier ; déplié, le diff coloré (comme la fenêtre des fichiers modifiés), construit à la demande.
 */
function EditToolLine({ tool: p, patch, open, conversation }: { tool: ToolCall; patch: string; open: Unfold; conversation: Conversation }): JSX.Element {
  const filePath = field(p.input, 'path') ?? field(p.input, 'filePath') ?? '';
  const stat = diffStat(patch);
  const body = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, marginTop: 6, marginStart: 28, cssClasses: ['diff-frame'], overflow: Gtk.Overflow.HIDDEN });
  let built = false;
  const build = (): void => {
    if (built) return;
    built = true;
    const diff = createDiffView({ inline: true });
    body.append(diff.widget);
    diff.show(filePath, patch);
  };
  // ligne reconstruite déjà dépliée : diff construit d'emblée
  if (open.value) build();
  return (
    <Gtk.Expander
      expanded={open.value}
      onNotifyExpanded={(self: Gtk.Expander) => {
        open.value = self.expanded;
        if (self.expanded) build();
      }}
    >
      <Gtk.Box $type="label" spacing={8}>
        <StatusIcon status={p.status} />
        <Gtk.Label label={p.name} cssClasses={['heading']} />
        <Gtk.Label label={toolSummary(p)} ellipsize={Pango.EllipsizeMode.MIDDLE} xalign={0} cssClasses={['dim-label', 'monospace']} />
        <Gtk.Label label={stat.add} visible={stat.add !== ''} cssClasses={['caption', 'diff-stat', 'success']} />
        <Gtk.Label label={stat.del} visible={stat.del !== ''} cssClasses={['caption', 'diff-stat', 'error']} />
        <Gtk.Box hexpand />
        {ToolTime(p, conversation)}
        <Gtk.Button
          iconName="document-open-symbolic"
          tooltipText="Ouvrir le fichier"
          visible={filePath !== ''}
          valign={Gtk.Align.CENTER}
          cssClasses={['flat', 'circular', 'open-file']}
          onClicked={(self: Gtk.Button) => openFile(self, filePath)}
        />
      </Gtk.Box>
      {body}
    </Gtk.Expander>
  );
}

/**
 * Appel `read` : chemin, plage lue et bouton pour ouvrir le fichier ; déplié, le contenu lu avec
 * ses numéros de ligne, construit à la demande.
 */
function ReadToolLine({ tool: p, info, open, conversation }: { tool: ToolCall; info: ReadInfo; open: Unfold; conversation: Conversation }): JSX.Element {
  const body = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, marginTop: 6, marginStart: 28 });
  let built = false;
  const build = (): void => {
    if (built) return;
    built = true;
    const text = info.text === '' ? p.output : info.text;
    body.append(Code({ text: truncate(text) }));
  };
  if (open.value) build();
  return (
    <Gtk.Expander
      expanded={open.value}
      onNotifyExpanded={(self: Gtk.Expander) => {
        open.value = self.expanded;
        if (self.expanded) build();
      }}
    >
      <Gtk.Box $type="label" spacing={8}>
        <StatusIcon status={p.status} />
        <Gtk.Label label="read" cssClasses={['heading']} />
        <Gtk.Label label={toolSummary(p)} ellipsize={Pango.EllipsizeMode.MIDDLE} xalign={0} cssClasses={['dim-label', 'monospace']} />
        <Gtk.Label label={info.range} visible={info.range !== ''} cssClasses={['caption', 'dim-label']} />
        <Gtk.Box hexpand />
        {ToolTime(p, conversation)}
        <Gtk.Button
          iconName={info.directory ? 'folder-open-symbolic' : 'document-open-symbolic'}
          tooltipText={info.directory ? 'Ouvrir le dossier' : 'Ouvrir le fichier'}
          valign={Gtk.Align.CENTER}
          cssClasses={['flat', 'circular', 'open-file']}
          onClicked={(self: Gtk.Button) => openFile(self, info.path)}
        />
      </Gtk.Box>
      {body}
    </Gtk.Expander>
  );
}

/**
 * État déplié d'un appel d'outil, gardé par le bloc : la ligne est reconstruite à chaque mise à
 * jour de l'appel (statut, sortie en direct) sans se replier (#73).
 */
interface Unfold {
  value: boolean;
}

function ToolLine({ tool: p, open, conversation, generic = false }: { tool: ToolCall; open: Unfold; conversation: Conversation; generic?: boolean }): JSX.Element {
  // outils d'affichage du plugin ui (#193) : widget natif (graphique, tableau) à la place de la ligne
  if (!generic && isUiTool(p.name) && p.status === 'completed') {
    const widget = uiToolWidget(p);
    if (widget !== null) {
      const time = ToolTime(p, conversation);
      time.halign = Gtk.Align.END;
      const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
      box.append(widget);
      box.append(time);
      return box;
    }
  }
  if (!generic && (p.name === 'todowrite' || p.name === 'todoread')) return <TodoToolLine tool={p} open={open} conversation={conversation} />;
  if (!generic && (p.name === 'edit' || p.name === 'write') && p.status !== 'error') {
    const patch = editPatch(p);
    if (patch !== null) return <EditToolLine tool={p} patch={patch} open={open} conversation={conversation} />;
  }
  if (!generic && p.name === 'read' && p.status !== 'error') {
    const info = readInfo(p);
    if (info !== null) return <ReadToolLine tool={p} info={info} open={open} conversation={conversation} />;
  }
  const waiting = p.name === 'question' && (p.status === 'running' || p.status === 'streaming');
  // détails (entrée, commande, sortie) construits au dépliage : la plupart des outils restent
  // repliés, et leur sortie peut être longue (#158)
  const body = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  let built = false;
  const build = (): void => {
    if (built) return;
    built = true;
    const details = ToolDetails({ tool: p });
    if (details instanceof Gtk.Widget) body.append(details);
  };
  if (open.value) build();
  return (
    <Gtk.Expander
      expanded={open.value}
      onNotifyExpanded={(self: Gtk.Expander) => {
        open.value = self.expanded;
        if (self.expanded) build();
      }}
    >
      <Gtk.Box $type="label" spacing={8}>
        <StatusIcon status={p.status} />
        <Gtk.Label label={waiting ? 'question' : p.name === '' ? 'outil' : p.name} cssClasses={['heading']} />
        <Gtk.Label
          label={waiting ? 'en attente de réponse…' : toolSummary(p)}
          ellipsize={Pango.EllipsizeMode.END}
          xalign={0}
          hexpand
          cssClasses={['dim-label', 'monospace']}
        />
        {ToolTime(p, conversation)}
      </Gtk.Box>
      {body}
    </Gtk.Expander>
  );
}

/**
 * Sous-agent lancé en arrière-plan (v2) : l'outil se termine aussitôt, sous-agent encore en cours
 * (`metadata.status`), son résultat arrive plus tard dans une entrée à part (#179).
 */
const isBackground = (t: ToolCall): boolean => field(t.metadata, 'status') === 'running' || t.output.startsWith('The subagent is working in the background');

/** Rapport final d'un sous-agent, sans l'enveloppe `<task …><task_result>` (v1). */
const taskReport = (output: string): string => {
  const m = /<task_result>\n?([\s\S]*?)\n?<\/task_result>/u.exec(output);
  return (m?.[1] ?? output).trim();
};

/** Délégation à un sous-agent : outil `subagent` (v2), `task` (v1). */
const isSubagent = (name: string): boolean => name === 'subagent' || name === 'task';

/** Session du sous-agent d'un appel (métadonnées de l'appel, ou session reprise donnée en entrée). */
const childSession = (t: ToolCall): string | null => field(t.metadata, 'sessionID') ?? field(t.metadata, 'sessionId') ?? field(t.input, 'sessionID') ?? null;

const SUBAGENT_WAITING: Partial<Record<Activity, string>> = { permission: 'Permission demandée', question: 'Question en attente' };

const running = (st: ToolCall['status']): boolean => st === 'streaming' || st === 'running';

/**
 * Délégation à un sous-agent : carte toujours visible, avec l'avancement en direct (outils
 * appelés, outil en cours), les demandes en attente du sous-agent et son rapport final. Un clic
 * ouvre la conversation du sous-agent.
 */
function SubagentCard({ tool, ctx }: { tool: Accessor<ToolCall>; ctx: FlowContext }): JSX.Element {
  const childID = tool(childSession);
  const status = tool((t) => t.status);
  const busy = status(running);
  // suivi en direct de la session du sous-agent, dès qu'il travaille et tant que la carte existe
  // (les sous-agents déjà terminés au chargement ne sont pas suivis : pas de décompte d'outils)
  const [tracker, setTracker] = createState<Conversation | null>(null);
  const follow = (): void => {
    const id = childID.peek();
    if (tracker.peek() !== null || id === null || ctx.subagents === undefined || !busy.peek()) return;
    setTracker(ctx.subagents.track(id));
  };
  follow();
  const unsubscribe = [childID.subscribe(follow), busy.subscribe(follow)];
  onCleanup(() => {
    for (const u of unsubscribe) u();
    tracker.peek()?.dispose();
  });
  const activity = createComputed((): Activity => {
    const id = childID();
    if (id === null || ctx.subagents === undefined) return 'idle';
    ctx.subagents.changed();
    return ctx.subagents.activity(id);
  });
  const progress = createComputed((): string => {
    const t = tool();
    const c = tracker();
    const tools = c === null ? [] : c.blocks().flatMap((b) => {
      const i = b.item();
      return i.kind === 'tool' ? [i.tool] : [];
    });
    const count = tools.length === 0 ? '' : `${tools.length} outil${tools.length > 1 ? 's' : ''}`;
    if (running(t.status)) {
      const current = tools.findLast((x) => running(x.status));
      const now = current === undefined ? 'en cours…' : `${current.name} · ${toolSummary(current)}`;
      return count === '' ? now : `${count} · ${now}`;
    }
    const took = t.time.end === undefined ? '' : fmtDuration(t.time.end - t.time.start);
    if (t.status === 'completed' && isBackground(t)) return count === '' ? 'Lancé en arrière-plan' : `Lancé en arrière-plan · ${count}`;
    const verdict = t.status === 'error' ? 'Échec' : 'Terminé';
    return [took === '' ? verdict : `${verdict} en ${took}`, count].filter((x) => x !== '').join(' · ');
  });
  const report = tool((t) => (t.status === 'completed' && !isBackground(t) ? taskReport(t.output) : ''));
  const error = tool((t) => (t.status === 'error' ? (t.error ?? '') : ''));
  const t0 = tool.peek();
  const agent = field(t0.input, 'agent') ?? field(t0.input, 'subagent_type') ?? 'sous-agent';
  return (
    <Gtk.Box orientation={Gtk.Orientation.VERTICAL} cssClasses={['card', 'subagent-card']}>
      <Gtk.Button
        cssClasses={['flat', 'subagent-head']}
        sensitive={childID((id) => id !== null && ctx.subagents !== undefined)}
        tooltipText="Ouvrir la conversation du sous-agent"
        onClicked={() => {
          const id = childID.peek();
          if (id !== null) ctx.subagents?.open(id);
        }}
      >
        <Gtk.Box spacing={10}>
          <Gtk.Stack visibleChildName={status((st) => (running(st) ? 'run' : st === 'error' ? 'error' : 'done'))} valign={Gtk.Align.CENTER}>
            <Adw.Spinner $type="named" name="run" />
            <Gtk.Image $type="named" name="error" iconName="dialog-error-symbolic" cssClasses={['error']} />
            <Gtk.Image $type="named" name="done" iconName="object-select-symbolic" cssClasses={['dim-label']} />
          </Gtk.Stack>
          <Gtk.Box orientation={Gtk.Orientation.VERTICAL} hexpand spacing={2}>
            <Gtk.Box spacing={8}>
              <Gtk.Label label={`@${agent}`} cssClasses={['heading', 'accent']} />
              <Gtk.Label label={tool((t) => field(t.input, 'description') ?? '')} ellipsize={Pango.EllipsizeMode.END} xalign={0} hexpand cssClasses={['heading']} />
            </Gtk.Box>
            <Gtk.Label label={progress} ellipsize={Pango.EllipsizeMode.END} xalign={0} cssClasses={['dim-label', 'caption']} />
          </Gtk.Box>
          <Gtk.Label
            label={activity((a) => SUBAGENT_WAITING[a] ?? '')}
            visible={activity((a) => SUBAGENT_WAITING[a] !== undefined)}
            valign={Gtk.Align.CENTER}
            cssClasses={['waiting-badge']}
          />
          <Gtk.Label
            // résultat d'un sous-agent en arrière-plan (entrée à part) : heure de fin. Pas d'infobulle :
            // elle remplacerait celle de la carte
            label={tool((t) => (t.callID.startsWith('synthetic:') ? `fin ${fmtStamp(t.time.start)}` : fmtRun(t.time.start)))}
            valign={Gtk.Align.CENTER}
            cssClasses={['dim-label', 'caption', 'numeric', 'tool-time']}
          />
          <Gtk.Image iconName="go-next-symbolic" valign={Gtk.Align.CENTER} cssClasses={['dim-label']} />
        </Gtk.Box>
      </Gtk.Button>
      <Gtk.Expander label="Rapport" visible={report((r) => r !== '')} cssClasses={['subagent-report']}>
        <Gtk.Box orientation={Gtk.Orientation.VERTICAL} marginTop={6}>
          <With value={report}>{(r: string) => MarkdownView({ text: r })}</With>
        </Gtk.Box>
      </Gtk.Expander>
      <Gtk.Label label={error} visible={error((e) => e !== '')} xalign={0} wrap selectable cssClasses={['error', 'subagent-report']} />
    </Gtk.Box>
  );
}

/**
 * Appel d'outil. Si une permission ou une question attend une réponse pour cet appel, la carte
 * correspondante est affichée à sa place, dans le flux. Une question répondue devient un rappel replié.
 */
function ToolBlock({ tool, ctx }: { tool: Accessor<ToolCall>; ctx: FlowContext }): JSX.Element {
  const pending = createMemo(
    (): Pending | null => {
      const callID = tool().callID;
      return pendingList(ctx.conversation).find((p) => requestCall(p.request) === callID) ?? null;
    },
    // la carte n'est reconstruite que si la demande change (conserve les choix en cours)
    { equals: (a, b) => a?.request.id === b?.request.id },
  );
  // sous-agent : carte dédiée, toujours visible ; une permission demandée pour l'appel lui-même
  // s'affiche au-dessus
  if (isSubagent(tool.peek().name)) {
    return (
      <Gtk.Box orientation={Gtk.Orientation.VERTICAL} spacing={8}>
        <Gtk.Box orientation={Gtk.Orientation.VERTICAL}>
          <With value={pending}>{(pd: Pending | null) => (pd === null ? <Gtk.Box /> : RequestCard({ pending: pd, ctx }))}</With>
        </Gtk.Box>
        <SubagentCard tool={tool} ctx={ctx} />
      </Gtk.Box>
    );
  }
  const open: Unfold = { value: false };
  // masqué par la bascule, sauf demande en attente, erreur ou question
  const visible = createComputed(() => ctx.showTools() || pending() !== null || alwaysShown(tool()));
  return (
    <Gtk.Box orientation={Gtk.Orientation.VERTICAL} cssClasses={['tool-call']} visible={visible}>
      <With value={pending}>
        {(pd: Pending | null) =>
          pd === null ? (
            // Box intermédiaire : gnim ne gère pas les Fragments imbriqués (With dans With)
            <Gtk.Box orientation={Gtk.Orientation.VERTICAL}>
              <With value={tool}>{(t: ToolCall) => (t.name === 'question' && (t.status === 'completed' || t.status === 'error') ? <AnsweredQuestions tool={t} time={ToolTime(t, ctx.conversation)} /> : <ToolLine tool={t} open={open} conversation={ctx.conversation} />)}</With>
            </Gtk.Box>
          ) : (
            RequestCard({ pending: pd, ctx })
          )
        }
      </With>
    </Gtk.Box>
  );
}

/** Texte d'un bloc (texte, réflexion, message, erreur). */
const text = (item: Accessor<Item>): Accessor<string> => item((i) => ('text' in i ? i.text : ''));

/** « Réflexion · 5,5 s », « Réflexion… » pendant la génération. */
const reasoningLabel = (i: Item): string => {
  if (i.kind !== 'reasoning') return 'Réflexion';
  const { start, end } = i.time;
  if (start === undefined) return 'Réflexion';
  if (end === undefined) return 'Réflexion…';
  // réflexion instantanée (résumé vide) : pas de « 0,0 s »
  return end - start < 100 ? 'Réflexion' : `Réflexion · ${fmtDuration(end - start)}`;
};

/** Heure d'un message, date complète en infobulle. */
function Stamp({ ms }: { ms: number }): JSX.Element {
  return <Gtk.Label label={fmtStamp(ms)} tooltipText={fmtFullDate(ms)} halign={Gtk.Align.END} cssClasses={['dim-label', 'caption', 'stamp']} />;
}

const turnLabel = (t: TurnInfo): string => (t.completed === undefined ? '' : `${fmtStamp(t.completed)} · répondu en ${fmtDuration(t.completed - t.created)}`);
const turnTooltip = (t: TurnInfo): string => (t.completed === undefined ? '' : `Terminé le ${fmtFullDate(t.completed)}`);

/** Pied de tour de l'agent : heure de fin et durée totale du tour (rien tant qu'il est en cours). */
function TurnFooter({ turn }: { turn: Accessor<TurnInfo> | undefined }): JSX.Element {
  if (turn === undefined) return <Gtk.Box />;
  return (
    <Gtk.Label
      label={turn(turnLabel)}
      tooltipText={turn(turnTooltip)}
      visible={turn((t) => t.completed !== undefined)}
      halign={Gtk.Align.START}
      cssClasses={['dim-label', 'caption', 'stamp']}
    />
  );
}

/** Copie du texte dans le presse-papier. */
function copyText(widget: Gtk.Widget, value: string): void {
  widget.get_clipboard().set_content(Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', new GLib.Bytes(new TextEncoder().encode(value))));
}

/**
 * Texte en cours de génération : le rendu markdown complet est refait à chaque mise à jour, donc
 * espacé selon la longueur (≈ 1 ms par 10 caractères, de 80 ms à 1 s) ; la dernière valeur est
 * toujours affichée (#75).
 */
function throttled(source: Accessor<string>, active: Accessor<boolean>): Accessor<string> {
  const [shown, setShown] = createState(source.peek());
  let timer = 0;
  let last = 0;
  const apply = (): void => {
    timer = 0;
    last = GLib.get_monotonic_time() / 1000;
    setShown(source.peek());
  };
  // page cachée : rattrapage au retour (dernière valeur seulement)
  const unsubscribeActive = active.subscribe(() => {
    if (active.peek() && timer === 0 && shown.peek() !== source.peek()) apply();
  });
  const unsubscribe = source.subscribe(() => {
    if (timer !== 0 || !active.peek()) return;
    const delay = Math.min(1000, Math.max(80, source.peek().length / 10));
    const wait = Math.max(0, last + delay - GLib.get_monotonic_time() / 1000);
    if (wait === 0) apply();
    else
      timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait), () => {
        apply();
        return GLib.SOURCE_REMOVE;
      });
  });
  onCleanup(() => {
    unsubscribe();
    unsubscribeActive();
    if (timer !== 0) GLib.source_remove(timer);
  });
  return shown;
}

/**
 * Message en markdown, sélectionnable d'un bloc (un seul TextView), avec un bouton « Copier »
 * (markdown source) qui apparaît au survol.
 */
function Copyable({ text: source, css, active, onFork, onAnnotate, readable = false }: { text: Accessor<string>; css: string; active: Accessor<boolean>; onFork?: (() => void) | undefined; onAnnotate?: ((text: string) => void) | undefined; readable?: boolean }): JSX.Element {
  return (
    <Gtk.Overlay cssClasses={['copyable', css]}>
      {readable ? (
        <Gtk.Box $type="overlay" halign={Gtk.Align.END} valign={Gtk.Align.START} marginEnd={36}>
          {ReadButton(() => source.peek(), 'Lire à voix haute', ['flat', 'circular', 'copy-button'])}
        </Gtk.Box>
      ) : null}
      {onAnnotate === undefined ? null : (
        <Gtk.Button
          $type="overlay"
          iconName="document-edit-symbolic"
          tooltipText="Annoter ce message : commenter des passages, puis envoyer à l'agent"
          halign={Gtk.Align.END}
          valign={Gtk.Align.START}
          marginEnd={72}
          cssClasses={['flat', 'circular', 'copy-button']}
          onClicked={() => onAnnotate(source.peek())}
        />
      )}
      {onFork === undefined ? null : (
        <Gtk.Button
          $type="overlay"
          iconName="og-fork-symbolic"
          tooltipText="Forker à partir de ce message : nouvelle session avec la conversation jusqu'ici, ce message prêt à être renvoyé ou modifié"
          halign={Gtk.Align.END}
          valign={Gtk.Align.START}
          marginEnd={36}
          cssClasses={['flat', 'circular', 'copy-button']}
          onClicked={onFork}
        />
      )}
      <Gtk.Box
        orientation={Gtk.Orientation.VERTICAL}
        $={(self: Gtk.Box) => {
          // mise à jour en place : reconstruire le message entier à chaque rafraîchissement du
          // streaming a un coût superlinéaire avec sa taille (#192)
          const shown = throttled(source, active);
          const view = createMarkdownView(shown.peek());
          self.append(view.widget);
          onCleanup(shown.subscribe(() => view.update(shown.peek())));
        }}
      />
      <Gtk.Button
        $type="overlay"
        iconName="edit-copy-symbolic"
        tooltipText="Copier le message (markdown)"
        halign={Gtk.Align.END}
        valign={Gtk.Align.START}
        cssClasses={['flat', 'circular', 'copy-button']}
        onClicked={(self: Gtk.Button) => {
          copyText(self, source.peek());
          self.iconName = 'object-select-symbolic';
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            self.iconName = 'edit-copy-symbolic';
            return GLib.SOURCE_REMOVE;
          });
        }}
      />
    </Gtk.Overlay>
  );
}

/** Outil d'un bloc `tool` (accessor dérivé). */
const toolOf = (item: Accessor<Item>): Accessor<ToolCall> =>
  item((i) => (i.kind === 'tool' ? i.tool : { callID: '', name: '', status: 'completed', input: {}, output: '', metadata: {}, time: { start: 0 } }));

/** Titre d'un bloc de compaction. */
function compactionLabel(i: Item): string {
  if (i.kind !== 'compaction') return '';
  if (i.status === 'running') return 'Compaction de la conversation…';
  return i.status === 'failed' ? 'Compaction échouée' : 'Conversation compactée';
}

/** Commande shell lancée par l'utilisateur (`!commande`) et sa sortie. */
function ShellBlock({ item, conversation }: { item: Accessor<Item>; conversation: Conversation }): JSX.Element {
  const shell = item((i) => (i.kind === 'shell' ? i : null));
  const s0 = shell.peek();
  const command = s0?.command ?? '';
  // résultat d'une commande en arrière-plan : début lu sur l'appel d'outil qui l'a lancée (s'il est chargé)
  const span = createComputed((): { start: number | undefined; end: number | undefined } => {
    const s = shell();
    if (s === null || s.time.start !== undefined || s.shellID === undefined) return { start: s?.time.start, end: s?.time.end };
    const launch = conversation.blocks().map((b) => b.item.peek()).find((i) => i.kind === 'tool' && i.tool.metadata['shellID'] === s.shellID);
    return { start: launch?.kind === 'tool' ? conversation.startOf(launch.tool) : undefined, end: s.time.end };
  });
  return (
    <Gtk.Box orientation={Gtk.Orientation.VERTICAL} spacing={6} cssClasses={['tool-call']}>
      {ShellCommand(command) ?? <Code text={`$ ${command}`} />}
      <With value={shell}>
        {(sh: Extract<Item, { kind: 'shell' }> | null) =>
          sh === null || sh.output === '' ? <Gtk.Box /> : ScrolledOutput(truncate(sh.output), sh.exit === undefined || sh.exit === 0 ? [] : ['error'])
        }
      </With>
      <Gtk.Label
        label={span(({ start, end }) => (start === undefined && end !== undefined ? `fin ${fmtStamp(end)}` : fmtRun(start, start === undefined || end === undefined ? undefined : end - start)))}
        tooltipText={span(({ start, end }) => runTooltip(start, end))}
        halign={Gtk.Align.END}
        cssClasses={['dim-label', 'caption', 'numeric', 'tool-time']}
      />
    </Gtk.Box>
  );
}

function BlockView({ block, ctx }: { block: Block; ctx: FlowContext }): Gtk.Widget {
  let widget: JSX.Element;
  switch (block.kind) {
    case 'user':
      widget = (
        <Gtk.Box orientation={Gtk.Orientation.VERTICAL} spacing={4}>
          {block.first === true ? <Stamp ms={block.created} /> : null}
          <Copyable
            active={ctx.active}
            text={block.item((i) => stripImageMarkers('text' in i ? i.text : ''))}
            css="user-message"
            onFork={
              ctx.fork === undefined
                ? undefined
                : () => {
                    const i = block.item.peek();
                    ctx.fork?.(i.messageID, stripImageMarkers('text' in i ? i.text : ''));
                  }
            }
          />
        </Gtk.Box>
      );
      break;
    case 'turn':
      widget = <TurnFooter turn={block.turn} />;
      break;
    case 'text':
      widget = <Copyable text={text(block.item)} css="assistant-message" active={ctx.active} readable onAnnotate={ctx.annotate} />;
      break;
    case 'reasoning':
      widget = (
        <Gtk.Overlay cssClasses={['copyable']}>
          <Gtk.Expander label={block.item(reasoningLabel)} cssClasses={['reasoning']}>
            <Gtk.Box
              cssClasses={['dim-label']}
              marginTop={6}
              marginStart={18}
              $={(self: Gtk.Box) => {
                const shown = throttled(text(block.item), ctx.active);
                const view = createMarkdownView(shown.peek());
                self.append(view.widget);
                onCleanup(shown.subscribe(() => view.update(shown.peek())));
              }}
            />
          </Gtk.Expander>
          <Gtk.Box $type="overlay" halign={Gtk.Align.END} valign={Gtk.Align.START}>
            {ReadButton(() => text(block.item).peek(), 'Lire la réflexion à voix haute', ['flat', 'circular', 'copy-button'])}
          </Gtk.Box>
        </Gtk.Overlay>
      );
      break;
    case 'tool':
      // sortie en direct, état, cartes : suspendus quand la page est cachée (#161)
      widget = <ToolBlock tool={toolOf(paused(block.item, ctx.active))} ctx={ctx} />;
      break;
    case 'file': {
      // contenu figé : une pièce jointe ne change pas une fois envoyée
      const i = block.item.peek();
      widget =
        i.kind === 'file' ? (
          <Gtk.Box halign={Gtk.Align.START} cssClasses={['message-attachment']}>
            <AttachmentView mime={i.mime} filename={i.filename} url={i.url} />
          </Gtk.Box>
        ) : (
          <Gtk.Box />
        );
      break;
    }
    case 'error':
      widget = <Gtk.Label label={text(block.item)} xalign={0} wrap selectable cssClasses={['error']} />;
      break;
    case 'shell':
      widget = <ShellBlock item={block.item} conversation={ctx.conversation} />;
      break;
    case 'compaction':
      widget = (
        <Gtk.Expander
          label={block.item(compactionLabel)}
          cssClasses={['reasoning']}
        >
          <Gtk.Box cssClasses={['dim-label']} marginTop={6} marginStart={18}>
            <With value={block.item((i) => (i.kind === 'compaction' ? i.summary : ''))}>{(t: string) => MarkdownView({ text: t })}</With>
          </Gtk.Box>
        </Gtk.Expander>
      );
      break;
    case 'notice':
      widget = <Gtk.Label label={text(block.item)} xalign={0} wrap cssClasses={['dim-label', 'caption']} />;
      break;
    default:
      widget = <Gtk.Label label="" />;
  }
  if (!(widget instanceof Gtk.Widget)) throw new TypeError('widget attendu');
  return widget;
}

/**
 * Garde la vue collée en bas (dernier message) pendant le chargement et le streaming,
 * sauf si l'utilisateur est remonté dans l'historique.
 */
/** Colle la vue en bas ; renvoie une fonction qui la décolle (ex. pour afficher un message). */
function stickToBottom(scrolled: Gtk.ScrolledWindow): { unstick: () => void; stick: () => void } {
  const adj = scrolled.get_vadjustment();
  // OPENCODE_GNOME_TEST_SCROLL=top : reste en haut (tests de la pastille sur captures)
  let stick = GLib.getenv('OPENCODE_GNOME_TEST_SCROLL') !== 'top';
  let lastUpper = adj.upper;
  let lastPage = adj.pageSize;
  let queued = false;
  // différé : une valeur posée pendant l'allocation (notify::upper) est écrasée par GTK
  const toBottom = (): void => {
    if (queued) return;
    queued = true;
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      queued = false;
      // décollée entre-temps (message affiché par la recherche) : rien à faire
      if (!stick) return GLib.SOURCE_REMOVE;
      adj.value = adj.upper - adj.pageSize;
      lastUpper = adj.upper;
      lastPage = adj.pageSize;
      return GLib.SOURCE_REMOVE;
    });
  };
  adj.connect('value-changed', () => {
    // les changements de taille (contenu, fenêtre) ne sont pas des défilements de l'utilisateur
    if (adj.upper !== lastUpper || adj.pageSize !== lastPage) return;
    stick = adj.value + adj.pageSize >= adj.upper - 40;
  });
  const onResize = (): void => {
    lastUpper = adj.upper;
    lastPage = adj.pageSize;
    if (stick) toBottom();
  };
  adj.connect('notify::upper', onResize);
  adj.connect('notify::page-size', onResize);
  return {
    unstick: () => {
      stick = false;
    },
    stick: () => {
      stick = true;
      toBottom();
    },
  };
}

/**
 * Garde la position de lecture quand les outils sont masqués / affichés : le premier bloc
 * visible en haut de l'écran (hors outils) reste au même endroit après la bascule.
 */
function keepReadingPosition(blocks: Gtk.Box, showTools: Accessor<boolean>): void {
  const unsubscribe = showTools.subscribe(() => {
    const scrolled = blocks.get_ancestor(Gtk.ScrolledWindow.$gtype);
    if (!(scrolled instanceof Gtk.ScrolledWindow)) return;
    const adj = scrolled.get_vadjustment();
    // collé en bas : stickToBottom s'en charge
    if (adj.value + adj.pageSize >= adj.upper - 40) return;
    // ancre : premier message (pas un outil) dont le bas est sous le haut de l'écran
    let anchor: Gtk.Widget | null = null;
    let before = 0;
    for (let w = blocks.get_first_child(); w !== null; w = w.get_next_sibling()) {
      if (w.has_css_class('tool-call') || !w.get_visible()) continue;
      const [ok, rect] = w.compute_bounds(scrolled);
      if (ok && rect.get_y() + rect.get_height() > 0) {
        anchor = w;
        before = rect.get_y();
        break;
      }
    }
    if (anchor === null) return;
    const target = anchor;
    // après la nouvelle mise en page, recaler l'ancre au même endroit
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      const [ok, rect] = target.compute_bounds(scrolled);
      if (ok) adj.value += rect.get_y() - before;
      return GLib.SOURCE_REMOVE;
    });
  });
  onCleanup(unsubscribe);
}

/**
 * Pastille « demande en attente » : visible quand une demande attend une réponse et qu'aucune
 * de ses cartes n'est à l'écran. Un clic fait défiler jusqu'à la première carte.
 */
const MIN_VISIBLE = 48;

function Pastille({ ctx, scrolled }: { ctx: FlowContext; scrolled: Gtk.ScrolledWindow }): JSX.Element {
  const [visible, setVisible] = createState(false);
  const [label, setLabel] = createState('');
  const adj = scrolled.get_vadjustment();

  /** Position verticale de la carte dans la zone visible (null si elle n'est pas construite). */
  const offset = (id: string): { top: number; bottom: number } | null => {
    const card = ctx.cards.get(id);
    if (card === undefined || !card.get_mapped()) return null;
    const [ok, rect] = card.compute_bounds(scrolled);
    return ok ? { top: rect.get_y(), bottom: rect.get_y() + rect.get_height() } : null;
  };

  const update = (): void => {
    const pending = pendingList(ctx.conversation);
    const height = scrolled.get_height();
    const onScreen = pending.some((p) => {
      const o = offset(p.request.id);
      // visible = au moins MIN_VISIBLE px de la carte à l'écran
      return o !== null && o.top < height - MIN_VISIBLE && o.bottom > MIN_VISIBLE;
    });
    setVisible(pending.length > 0 && !onScreen);
    const questions = pending.filter((p) => p.kind === 'question').length;
    const permissions = pending.length - questions;
    setLabel(
      permissions === 0
        ? `${questions} question${questions > 1 ? 's' : ''} en attente`
        : questions === 0
          ? `${permissions} permission${permissions > 1 ? 's' : ''} demandée${permissions > 1 ? 's' : ''}`
          : `${pending.length} demandes en attente`,
    );
  };

  // recalcul différé : les positions ne sont à jour qu'après la mise en page de la frame suivante
  let queued = false;
  const schedule = (): void => {
    if (queued) return;
    queued = true;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 100, () => {
      queued = false;
      update();
      return GLib.SOURCE_REMOVE;
    });
  };
  const handlers = [adj.connect('value-changed', schedule), adj.connect('notify::upper', schedule), adj.connect('notify::page-size', schedule)];
  const unsubscribe = [ctx.cards.subscribe(schedule), ctx.conversation.permissions.subscribe(schedule), ctx.conversation.questions.subscribe(schedule)];
  onCleanup(() => {
    for (const h of handlers) adj.disconnect(h);
    for (const u of unsubscribe) u();
  });

  const jump = (): void => {
    for (const p of pendingList(ctx.conversation)) {
      const o = offset(p.request.id);
      if (o !== null) {
        adj.value += o.top - 24;
        return;
      }
    }
  };

  return (
    <Gtk.Revealer
      revealChild={visible}
      transitionType={Gtk.RevealerTransitionType.CROSSFADE}
      halign={Gtk.Align.CENTER}
      valign={Gtk.Align.END}
      marginBottom={12}
      canTarget={visible}
    >
      <Gtk.Button cssClasses={['pill', 'suggested-action', 'pending-pill']} onClicked={jump}>
        <Gtk.Box spacing={8}>
          <Gtk.Image iconName="go-down-symbolic" />
          <Gtk.Label label={label} />
        </Gtk.Box>
      </Gtk.Button>
    </Gtk.Revealer>
  );
}

export function ConversationView({
  conversation,
  revealed,
  actions,
  showTools,
  maxWidth,
  subagents,
  fork,
  annotate,
  emptyClick,
  revealer,
  active,
  working,
}: {
  /** l'agent travaille : spinner centré après le dernier message (#180) */
  working?: Accessor<boolean> | undefined;
  /** page affichée (markdown en direct suspendu sinon) */
  active?: Accessor<boolean> | undefined;
  conversation: Conversation;
  revealed: Accessor<boolean>;
  actions: RequestActions;
  showTools: Accessor<boolean>;
  /** largeur maximale (px, 0 = toute la largeur) */
  maxWidth: Accessor<number>;
  subagents?: SubagentContext;
  fork?: ((messageID: string, text: string) => void) | undefined;
  /** annotation d'un message de l'agent (fenêtre dédiée, #200) */
  annotate?: ((text: string) => void) | undefined;
  /** clic dans l'espace vide de part et d'autre de la conversation (focus du compositeur) */
  emptyClick?: (() => void) | undefined;
  /** reçoit la fonction qui affiche et met en évidence un message (résultats de recherche) */
  revealer?: ((reveal: (messageID: string, partID?: string) => void) => void) | undefined;
}): JSX.Element {
  // spinner tant que l'animation d'entrée n'est pas finie ou que rien n'est chargé
  const showLoading = createComputed(() => !revealed() || (conversation.loading() && conversation.blocks().length === 0));
  const ctx: FlowContext = { conversation, actions, cards: new CardRegistry(), showTools, subagents, fork, annotate, active: active ?? createState(true)[0] };

  // demandes non rattachées à un appel d'outil affiché : en fin de conversation
  const orphans = createComputed((): Pending[] => {
    const callIDs = new Set(
      conversation.blocks().flatMap((b) => {
        const i = b.item();
        return i.kind === 'tool' ? [i.tool.callID] : [];
      }),
    );
    return pendingList(conversation).filter((p) => {
      const call = requestCall(p.request);
      return call === undefined || !callIDs.has(call);
    });
  });

  /** Construit le contenu d'une boîte une fois la page affichée (pas pendant l'animation). */
  const whenRevealed = (build: () => () => void): void => {
    let stop: (() => void) | null = null;
    const start = (): void => {
      if (stop !== null || !revealed.peek()) return;
      // racine propre : construit plus tard (révélation), hors de la portée du composant ; ses
      // abonnements (paused…) sont libérés avec elle
      stop = createRoot((dispose) => {
        const inner = build();
        return () => {
          inner();
          dispose();
        };
      });
    };
    start();
    const unsubscribe = revealed.subscribe(start);
    onCleanup(() => {
      unsubscribe();
      stop?.();
    });
  };

  /** colonne des messages (le reste de la zone défilante est de l'espace vide) */
  let column: Gtk.Box | null = null;

  /**
   * Charge les messages précédents en gardant la position de lecture : ils s'ajoutent au-dessus,
   * la distance au bas du contenu est conservée pendant que la mise en page change.
   */
  const loadOlder = (): void => {
    if (!conversation.hasOlder.peek() || conversation.loadingOlder.peek()) return;
    const sw = scrolledRef;
    const box = blocksRef;
    if (sw === null || box === null) return;
    const adj = sw.get_vadjustment();
    // ancre : premier bloc visible, gardé au même endroit pendant que les messages précédents
    // s'ajoutent au-dessus ; du contenu arrivant en bas ne déplace pas la vue (#89)
    let anchor: Gtk.Widget | null = null;
    let before = 0;
    for (let w = box.get_first_child(); w !== null; w = w.get_next_sibling()) {
      const [ok, rect] = w.compute_bounds(sw);
      if (ok && w.get_visible() && rect.get_y() + rect.get_height() > 0) {
        anchor = w;
        before = rect.get_y();
        break;
      }
    }
    void (async () => {
      await conversation.loadOlder();
      if (anchor === null || disposed) return;
      const target = anchor;
      // les blocs sont construits au prochain tour de boucle : recalage à chaque croissance du
      // contenu, jusqu'à 400 ms sans changement
      let quiet = 0;
      const recalc = (): void => {
        const [ok, rect] = target.compute_bounds(sw);
        if (ok) adj.value += rect.get_y() - before;
        if (quiet !== 0) GLib.source_remove(quiet);
        quiet = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
          quiet = 0;
          adj.disconnect(handler);
          stopAnchoring = null;
          return GLib.SOURCE_REMOVE;
        });
      };
      const handler = adj.connect('notify::upper', recalc);
      stopAnchoring = () => {
        if (quiet !== 0) GLib.source_remove(quiet);
        adj.disconnect(handler);
      };
      recalc();
    })();
  };
  let disposed = false;
  let stopAnchoring: (() => void) | null = null;
  onCleanup(() => {
    disposed = true;
    stopAnchoring?.();
  });
  /** boîte des blocs de la conversation */
  let blocksRef: Gtk.Box | null = null;
  /** décolle la vue du bas (cf. stickToBottom) */
  let unstick: (() => void) | null = null;
  /** recolle la vue en bas (après « Actualiser ») */
  let stick: (() => void) | null = null;

  /**
   * Affiche le message `messageID` (sa partie `partID` si connue) : messages précédents chargés
   * au besoin, défilement jusqu'au bloc, mis en évidence quelques secondes (#126).
   */
  const reveal = async (messageID: string, partID?: string): Promise<void> => {
    const findBlock = (): Block | undefined => {
      const blocks = conversation.blocks.peek();
      return blocks.find((b) => b.id === partID) ?? blocks.find((b) => b.kind !== 'turn' && b.item.peek().messageID === messageID);
    };
    // historique chargé (premier chargement, puis pages précédentes) jusqu'à trouver le message
    for (let i = 0; i < 200; i += 1) {
      if (disposed || findBlock() !== undefined) break;
      if (conversation.loading.peek()) {
        // oxlint-disable-next-line no-await-in-loop -- attente du premier chargement
        await new Promise((r) => {
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            r(null);
            return GLib.SOURCE_REMOVE;
          });
        });
        continue;
      }
      if (!conversation.hasOlder.peek()) break;
      // oxlint-disable-next-line no-await-in-loop -- pages précédentes, une à une
      await conversation.loadOlder();
    }
    const block = findBlock();
    if (block === undefined) return;
    // le widget existe une fois la page affichée et la liste construite : quelques essais
    let tries = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
      tries += 1;
      const sw = scrolledRef;
      const box = blocksRef;
      if (disposed || sw === null || box === null) return GLib.SOURCE_REMOVE;
      let widget: Gtk.Widget | null = null;
      for (let w = box.get_first_child(); w !== null; w = w.get_next_sibling()) {
        if (w.name === `block:${block.id}`) {
          widget = w;
          break;
        }
      }
      const [ok, rect] = widget === null ? [false, null] : widget.compute_bounds(box);
      if (widget === null || !ok || rect === null || box.get_height() <= 0) return tries < 50 ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
      const adj = sw.get_vadjustment();
      // la mise en page des blocs continue (hauteurs calculées après coup) : position recalée
      // sur le bloc tant que le contenu change, pendant 2 s
      unstick?.();
      const target0 = widget;
      const place = (): void => {
        const [okp, r] = target0.compute_bounds(box);
        if (okp) adj.value = Math.max(0, Math.min(adj.upper - adj.pageSize, r.get_y() - 60));
      };
      place();
      const handler = adj.connect('notify::upper', place);
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
        adj.disconnect(handler);
        return GLib.SOURCE_REMOVE;
      });
      widget.add_css_class('search-hit');
      const target = widget;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
        target.remove_css_class('search-hit');
        return GLib.SOURCE_REMOVE;
      });
      return GLib.SOURCE_REMOVE;
    });
  };
  revealer?.((messageID, partID) => void reveal(messageID, partID));
  let scrolledRef: Gtk.ScrolledWindow | null = null;
  /** distance au haut (px) en deçà de laquelle les messages précédents sont chargés */
  const NEAR_TOP = 600;

  const scrolled = (
    <Gtk.ScrolledWindow
      // EXTERNAL : pas de barre horizontale, mais pas de largeur minimale héritée du contenu
      // (les tableaux se recalent sur la nouvelle largeur, cf. MarkdownView)
      hscrollbarPolicy={Gtk.PolicyType.EXTERNAL}
      $={(self: Gtk.ScrolledWindow) => {
        const sticky = stickToBottom(self);
        unstick = sticky.unstick;
        stick = sticky.stick;
        // clic hors de la colonne des messages (marges du Clamp) : sans effet sur les messages eux-mêmes
        const click = new Gtk.GestureClick({ button: Gdk.BUTTON_PRIMARY });
        click.connect('released', (_g: Gtk.GestureClick, n: number, x: number, y: number) => {
          if (n !== 1 || emptyClick === undefined || column === null) return;
          const target = self.pick(x, y, Gtk.PickFlags.DEFAULT);
          if (target !== null && (target === column || target.is_ancestor(column))) return;
          emptyClick();
        });
        self.add_controller(click);

        // l'utilisateur approche du haut : messages précédents chargés automatiquement (les
        // changements de taille du contenu, chargement compris, ne sont pas des défilements)
        const adj = self.get_vadjustment();
        let upper = adj.upper;
        let page = adj.pageSize;
        adj.connect('value-changed', () => {
          const user = adj.upper === upper && adj.pageSize === page;
          upper = adj.upper;
          page = adj.pageSize;
          if (user && adj.value < NEAR_TOP && revealed.peek() && !conversation.loading.peek()) loadOlder();
        });
      }}
    >
      <Adw.Clamp
        cssClasses={['conversation']}
        maximumSize={maxWidth((w) => (w <= 0 ? 100_000 : w))}
        tighteningThreshold={maxWidth((w) => (w <= 0 ? 100_000 : Math.round(w * 0.7)))}
      >
        <Gtk.Box
          $={(self: Gtk.Box) => {
            column = self;
          }}
          orientation={Gtk.Orientation.VERTICAL}
          spacing={14}
          marginTop={18}
          marginBottom={24}
          marginStart={18}
          marginEnd={18}
        >
          <Adw.Banner
            revealed={conversation.error((e) => e !== null)}
            title={conversation.error((e) => esc(e ?? ''))}
            buttonLabel="Réessayer"
            onButtonClicked={() => void conversation.reload()}
          />
          <Gtk.Stack
            visible={conversation.hasOlder}
            halign={Gtk.Align.CENTER}
            visibleChildName={conversation.loadingOlder((l) => (l ? 'loading' : 'button'))}
          >
            <Gtk.Button
              $type="named"
              name="button"
              label="Charger les messages précédents"
              tooltipText="Les messages plus anciens de la session (aussi chargés en remontant tout en haut)"
              cssClasses={['pill']}
              onClicked={() => loadOlder()}
            />
            <Adw.Spinner $type="named" name="loading" widthRequest={24} heightRequest={24} />
          </Gtk.Stack>
          <Gtk.Box
            orientation={Gtk.Orientation.VERTICAL}
            spacing={14}
            $={(self: Gtk.Box) => {
              blocksRef = self;
              keepReadingPosition(self, showTools);
              whenRevealed(() => {
                const t0 = Date.now();
                // type dans la clé : un bloc qui change de type (même id) est reconstruit (#88)
                // page cachée : nouveaux blocs créés seulement au retour à l'écran (#161)
                const stop = keyedBox(self, paused(conversation.blocks, ctx.active), (b) => `${b.id}:${b.kind}`, (b) => {
                  const w = BlockView({ block: b, ctx });
                  // retrouvé par reveal() (résultat de recherche)
                  w.name = `block:${b.id}`;
                  return w;
                });
                if (GLib.getenv('OPENCODE_GNOME_TIMING') !== null) console.log(`TIMING blocs=${conversation.blocks.peek().length} ${Date.now() - t0} ms`);
                return stop;
              });
            }}
          />
          <Gtk.Box
            orientation={Gtk.Orientation.VERTICAL}
            spacing={14}
            $={(self: Gtk.Box) => {
              whenRevealed(() => keyedBox(self, paused(orphans, ctx.active), (p) => p.request.id, (p) => RequestCard({ pending: p, ctx })));
            }}
          />
          <Adw.Spinner
            visible={working ?? false}
            halign={Gtk.Align.CENTER}
            widthRequest={24}
            heightRequest={24}
            tooltipText="L'agent travaille…"
            cssClasses={['working-spinner']}
            $={(self: Adw.Spinner) => self.update_property([Gtk.AccessibleProperty.LABEL], ["L'agent travaille…"])}
          />
        </Gtk.Box>
      </Adw.Clamp>
    </Gtk.ScrolledWindow>
  );
  if (!(scrolled instanceof Gtk.ScrolledWindow)) throw new TypeError('ScrolledWindow attendue');
  scrolledRef = scrolled;

  return (
    <Gtk.Stack
      vexpand
      transitionType={Gtk.StackTransitionType.CROSSFADE}
      visibleChildName={showLoading((l) => (l ? 'loading' : 'messages'))}
    >
      <Adw.Spinner name="loading" $type="named" halign={Gtk.Align.CENTER} valign={Gtk.Align.CENTER} widthRequest={32} heightRequest={32} />
      <Gtk.Overlay name="messages" $type="named" child={scrolled}>
        <Pastille $type="overlay" ctx={ctx} scrolled={scrolled} />
        <Gtk.Button
          $type="overlay"
          iconName="view-refresh-symbolic"
          tooltipText="Actualiser la conversation (relue comme à son ouverture)"
          halign={Gtk.Align.END}
          valign={Gtk.Align.START}
          marginTop={8}
          marginEnd={12}
          cssClasses={['circular', 'osd', 'refresh-conversation']}
          sensitive={conversation.loading((l) => !l)}
          onClicked={() => {
            stopAnchoring?.();
            stick?.();
            void conversation.refresh();
          }}
        />
      </Gtk.Overlay>
    </Gtk.Stack>
  );
}
