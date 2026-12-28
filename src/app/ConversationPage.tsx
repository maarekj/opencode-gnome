// Page « conversation » d'une session, poussée dans le NavigationView du panneau principal.
import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createComputed, createMemo, createRoot, createState } from 'gnim';
import { Conversation } from '../shared/conversation.ts';
import type { Settings } from '../shared/settings.ts';
import { backgroundBar } from './BackgroundBar.ts';
import { subagentTitle } from '../shared/backgroundtasks.ts';
import { isWorking, prettyPath, type Activity, type Store } from '../shared/store.ts';
import { errorMessage } from '../shared/errors.ts';
import { gitStatus, type GitStatus } from '../shared/git.ts';
import type { Session } from '../shared/schemas.ts';
import { builtinCommands } from './Builtins.ts';
import { AsidePanel } from './AsidePanel.tsx';
import { Composer, type Choice, type ComposerProps } from './Composer.tsx';
import { IdeButton } from './Ide.ts';
import { ProjectBar } from './ProjectBar.tsx';
import { reviewTarget } from './SessionsPage.tsx';
import { openExtensions } from './ExtensionsDialog.ts';
import { openFolder } from './OpenFolder.ts';
import type { SessionActions } from './SessionMenu.ts';
import { openAnnotateWindow } from './AnnotateWindow.tsx';
import { ConversationView } from './ConversationView.tsx';
import { openGitWindow } from './GitWindow.tsx';
import type { RequestActions } from './Requests.tsx';
import { type TerminalContext } from './TerminalBar.tsx';
import { integratedAvailable } from './TerminalPanel.tsx';

const ACTIVITY_LABEL: Readonly<Record<Activity, string>> = {
  idle: '',
  busy: 'En cours…',
  retry: 'Nouvel essai…',
  question: 'Question en attente',
  permission: 'Permission demandée',
  background: 'En attente des tâches de fond…',
};

/**
 * Délai entre l'affichage de la page et la construction de la conversation : laisse le temps de
 * dessiner le spinner (pas d'animation de navigation, cf. MainWindow).
 */
const REVEAL_DELAY_MS = 30;

/** Exécute une action serveur, affiche l'erreur éventuelle. */
async function attempt(toast: (m: string) => void, what: string, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    toast(`${what} : ${errorMessage(e)}`);
    return false;
  }
}

/** « ⎇ agent-3 (worktree) · ↑2 ↓1 · 3 modifiés » */
export function gitSummary(g: GitStatus): string {
  const head = g.branch === null ? `⎇ ${g.commit} (détachée)` : `⎇ ${g.branch}`;
  const sync = [g.ahead > 0 ? `↑${g.ahead}` : '', g.behind > 0 ? `↓${g.behind}` : ''].filter((x) => x !== '').join(' ');
  return [
    g.mainWorktree === null ? head : `${head} (worktree)`,
    sync,
    g.changes === 0 ? '' : `${g.changes} modifié${g.changes > 1 ? 's' : ''}`,
  ]
    .filter((x) => x !== '')
    .join('  ·  ');
}

/** Détail de l'état git (infobulle du titre). */
export function gitTooltip(g: GitStatus): string {
  const lines = [
    g.branch === null ? `HEAD détachée sur ${g.commit}` : `Branche ${g.branch} (${g.commit})`,
    g.upstream === null ? 'Pas de branche amont' : `Amont ${g.upstream} : ${g.ahead} en avance, ${g.behind} en retard`,
    g.mainWorktree === null ? `Dépôt ${prettyPath(g.toplevel)}` : `Worktree ${prettyPath(g.toplevel)}\nDépôt principal ${prettyPath(g.mainWorktree)}`,
    g.changes === 0 ? 'Aucune modification' : `${g.changes} fichier${g.changes > 1 ? 's' : ''} modifié${g.changes > 1 ? 's' : ''} ou non suivi${g.changes > 1 ? 's' : ''}`,
    'Cliquer pour ouvrir la fenêtre git',
  ];
  return lines.join('\n');
}

export const sessionTag = (sessionID: string): string => `session:${sessionID}`;
export const subagentTag = (sessionID: string): string => `subagent:${sessionID}`;

const noDraft = (): string => '';

/**
 * Crée la page d'une session. Elle n'est pas détruite en quittant l'écran : son état (prompt en
 * cours, défilement, choix de modèle) est retrouvé au retour. Libérée par `dispose()` (session
 * fermée, ou déchargée au-delà du plafond de pages : #165, brouillon seul conservé).
 */
export function createConversationPage(opts: {
  store: Store;
  settings: Settings;
  sessionID: string;
  attach: (directory: string, sessionID?: string) => void;
  toast: (message: string) => void;
  newSession: (directory: string) => void;
  sessionActions: (session: Session) => SessionActions;
  terminals: TerminalContext;
  /** affiche une session (revue envoyée depuis la fenêtre git) */
  openSession: (sessionID: string) => void;
  /** ouvre la conversation d'un sous-agent (au-dessus de cette page) */
  openSubagent: (sessionID: string) => void;
  /** session d'un sous-agent : lecture seule (pas de compositeur ni de terminaux) */
  child?: boolean;
  /** texte pré-rempli dans le compositeur */
  draft?: string;
  /** session d'origine d'un fork : son agent et son modèle sont présélectionnés */
  draftFrom?: Session;
  /** nouvelle session copiée jusqu'à ce message (exclu), le message pré-rempli dans son compositeur */
  forkFrom: (sessionID: string, directory: string, messageID: string, text: string) => void;
}): ConversationPageHandle {
  const { store, settings, sessionID, attach, toast, terminals } = opts;
  const child = opts.child === true;
  return createRoot((dispose) => {
    const conversation = new Conversation(store, sessionID);
    // chargement réseau immédiat (non bloquant) ; widgets construits après l'animation d'entrée
    void conversation.start();
    const [revealed, setRevealed] = createState(false);
    /** page affichée à l'écran (sinon pas de rendu du markdown en direct : #158) */
    const [active, setActive] = createState(true);

    if (child) store.loadChild(sessionID).catch((e: unknown) => toast(`Sous-agent introuvable : ${errorMessage(e)}`));
    // vue de la session : objet réutilisé par le store tant qu'il ne change pas, donc pas de
    // recalcul en aval à chaque publication (#157)
    const view = createMemo(() => {
      const sub = store.children().get(sessionID);
      if (sub !== undefined) return sub;
      store.projects();
      return store.sessionView(sessionID) ?? null;
    });
    /** racine du projet de la session (terminaux persistants) */
    const projectPath = createMemo(() => {
      store.projects();
      return store.projectPathOf(sessionID) ?? null;
    });
    const title = view((v) => {
      if (v === null || v.session.title === '') return child ? 'Sous-agent' : 'Session';
      return subagentTitle(v.session.title);
    });
    // état git du dossier de la session, relu à chaque modification de fichiers, fin de tour ou retour sur la fenêtre
    const [gitState, setGitState] = createState<GitStatus | null>(null);
    let gitLoading = false;
    let gitAgain = false;
    const refreshGit = (): void => {
      const d = conversation.directory ?? view.peek()?.session.directory;
      if (d === undefined) return;
      if (gitLoading) {
        gitAgain = true;
        return;
      }
      gitLoading = true;
      gitStatus(d)
        .then(setGitState)
        .catch((e: unknown) => console.error(e))
        .finally(() => {
          gitLoading = false;
          if (gitAgain) {
            gitAgain = false;
            refreshGit();
          }
        });
    };
    const subtitle = createComputed(() => {
      const g = gitState();
      const git = g === null ? '' : gitSummary(g);
      if (conversation.questions().length > 0) return ACTIVITY_LABEL.question;
      if (conversation.permissions().length > 0) return ACTIVITY_LABEL.permission;
      const v = view();
      if (v === null) return '';
      const base = (v.activity === 'background' && v.background !== undefined ? `En attente : ${v.background}` : ACTIVITY_LABEL[v.activity]) || (child ? `Sous-agent · ${prettyPath(v.session.directory)}` : prettyPath(v.session.directory));
      return git === '' ? base : `${base}  ·  ${git}`;
    });
    // tâches de fond seules : l'agent ne travaille pas lui-même (rien à interrompre, #184)
    const busy = view((v) => v !== null && v.activity !== 'idle' && v.activity !== 'background');
    /** l'agent travaille (ni réponse ni tâches de fond attendues : bandeau, #197) : spinner en fin de conversation (#180) */
    const working = view((v) => v !== null && v.activity !== 'background' && isWorking(v.activity));
    // messages annulés par /undo (ici ou dans la TUI) : masqués jusqu'au prochain prompt
    const revert = view((v) => v?.session.revert?.messageID ?? null);
    conversation.setRevert(revert.peek());
    // subscribe() de gnim n'est pas lié au scope : désabonné explicitement au dispose (#58)
    const unsubscribeRevert = revert.subscribe(() => conversation.setRevert(revert.peek()));
    const client = store.client;
    const dir = (): string => conversation.directory ?? view.peek()?.session.directory ?? GLib.get_home_dir();


    const initial = (): Choice => {
            const own = view.peek()?.session;
            const s = own?.model === undefined && opts.draftFrom !== undefined ? { ...opts.draftFrom, ...(own?.agent === undefined ? {} : { agent: own.agent }) } : own;
            // variante : celle du modèle de la session (absente : par défaut) ; sans modèle, celle du dernier tour
            const variant = s?.model === undefined ? conversation.context.peek()?.variant : s.model.variant;
            return {
              ...(s?.agent === undefined ? {} : { agent: s.agent }),
              ...(s?.model === undefined ? {} : { model: { providerID: s.model.providerID, modelID: s.model.id } }),
              ...(variant === undefined ? {} : { variant }),
            };
          };
    const loadChoices: ComposerProps['loadChoices'] = async () => {
            // partagés par les pages du même dossier (#158)
            const { agents, providers, config } = await client.cachedChoices(dir());
            const { defaultModel, defaultVariant } = settings.data.peek();
            // modèle d'une session sans modèle : préférence de l'app > config opencode > défaut des fournisseurs
            const defaults = [defaultModel, config?.model ?? undefined].filter((m): m is string => m !== undefined && m !== '');
            return { agents, providers, defaults, ...(defaultModel === undefined || defaultVariant === undefined ? {} : { defaultVariant }) };
          };
    const findFiles: ComposerProps['findFiles'] = async (query, cancellable) => {
            // fichiers et dossiers : les dossiers permettent de descendre dans l'arborescence
            const [files, dirs] = await Promise.all([
              client.findFiles(dir(), query, { limit: 20, cancellable }),
              client.findFiles(dir(), query, { type: 'directory', limit: 5, cancellable }),
            ]);
            return query.endsWith('/') ? [...dirs, ...files] : [...files.slice(0, 15), ...dirs, ...files.slice(15)];
          };

    /** dossier, agent et modèle de la session : ils peuvent n'être connus qu'après l'ouverture de la page */
    // createMemo : prévient seulement si la valeur change (pas à chaque changement d'activité)
    const sessionChoice = createMemo(() => {
      const v = view();
      return v === null ? '' : JSON.stringify([v.session.directory, v.session.agent, v.session.model]);
    });
    const onChoicesChanged: ComposerProps['onChoicesChanged'] = (fn) => {
      const off = [
        store.onCatalog((d) => {
          if (d === null || d === dir()) fn(false);
        }),
        sessionChoice.subscribe(() => fn(true)),
      ];
      return () => {
        for (const u of off) u();
      };
    };

    let readDraft: () => string = noDraft;
    // sous-agent : lecture seule, pas de compositeur (ni chargement des modèles et commandes : #86)
    const composer = child
      ? null
      : Composer({
          busy,
          ...(opts.draft === undefined ? {} : { initialText: opts.draft }),
          exposeText: (read) => {
            readDraft = read;
          },
          initial,
          loadChoices,
          onChoicesChanged,
          send: (text, choice, payload) => attempt(toast, 'Envoi impossible', () => client.prompt(sessionID, dir(), text, { ...payload, ...choice })),
          loadCommands: () => client.cachedCommands(dir()),
          runCommand: (name, args, choice, payload) => attempt(toast, `/${name}`, () => client.command(sessionID, dir(), name, args, { ...payload, ...choice })),
          builtins: builtinCommands({
            client,
            sessionID,
            dir,
            annotate: () => annotate(lastAssistantText()),
            session: () => store.session(sessionID) ?? view.peek()?.session,
            userMessages: () => conversation.userMessages(),
            toast,
            newSession: opts.newSession,
            sessionActions: opts.sessionActions,
            attach,
            parent: () => {
              if (!(page instanceof Gtk.Widget)) throw new TypeError('widget attendu');
              return page;
            },
          }),
          findFiles,
          history: () => conversation.userMessages().map((m) => m.text),
          toast,
          context: conversation.context,
          abort: () => void attempt(toast, 'Interruption impossible', () => client.abort(sessionID, dir())),
        });

    /** réponse envoyée, puis demandes relues ; false si l'envoi a échoué */
    const answer = async (send: () => Promise<void>): Promise<boolean> => {
      const ok = await attempt(toast, 'Réponse impossible', send);
      void conversation.reloadRequests();
      return ok;
    };
    const requestActions: RequestActions = {
      replyPermission: (id, reply) => answer(() => client.replyPermission(conversation.sessionID, id, reply)),
      replyQuestion: (id, value) => answer(() => client.replyQuestion(conversation.sessionID, id, value)),
      rejectQuestion: (id) => answer(() => client.rejectQuestion(conversation.sessionID, id)),
    };

    const showTools = settings.data((d) => d.showTools);
    // question annexe (#153) : panneau à droite, fork caché de la session
    const aside = child
      ? null
      : AsidePanel({
          store,
          settings,
          parentID: sessionID,
          parent: view((v) => v?.session ?? null),
          dir,
          toast,
          initial,
          loadChoices,
          onChoicesChanged,
          findFiles,
          showTools,
          openSession: opts.openSession,
        });
    const openDiff = (self: Gtk.Button): void =>
      openGitWindow(self, {
        directory: dir(),
        title: GLib.path_get_basename(dir()),
        load: () => client.gitDiff(dir()),
        changed: conversation.diffVersion,
        review: reviewTarget(store, projectPath.peek() ?? dir(), sessionID, opts.openSession),
        settings,
      });

    /** ouvre la fenêtre d'annotation sur `text` (bouton d'un message, /annotate) */
    const annotate = (text: string): void => {
      if (text.trim() === '') {
        toast('Rien à annoter');
        return;
      }
      if (!(page instanceof Gtk.Widget)) return;
      openAnnotateWindow(page, {
        title: view.peek()?.session.title ?? 'Session',
        text,
        send: (prompt) => client.prompt(sessionID, dir(), prompt),
        toast,
      });
    };
    /** texte du dernier message de l'agent (builtin /annotate) */
    const lastAssistantText = (): string => {
      const blocks = conversation.blocks.peek();
      for (let i = blocks.length - 1; i >= 0; i -= 1) {
        const b = blocks[i];
        if (b === undefined || b.kind !== 'text') continue;
        const item = b.item.peek();
        return 'text' in item ? item.text : '';
      }
      return '';
    };
    /** affiche un message de la conversation (fourni par la vue) */
    let revealMessage: ((messageID: string, partID?: string) => void) | null = null;
    const page = (
      <Adw.NavigationPage title={title} tag={child ? subagentTag(sessionID) : sessionTag(sessionID)}>
        <Adw.ToolbarView>
          <Adw.HeaderBar $type="top">
            <Gtk.Button
              $type="title"
              cssClasses={['flat', 'title-button']}
              tooltipText={gitState((g) => (g === null ? '' : gitTooltip(g)))}
              hasTooltip={gitState((g) => g !== null)}
              sensitive={gitState((g) => g !== null)}
              onClicked={openDiff}
            >
              <Adw.WindowTitle title={title} subtitle={subtitle} />
            </Gtk.Button>
            <Gtk.ToggleButton
              $type="end"
              iconName="applications-engineering-symbolic"
              active={showTools}
              tooltipText={showTools((v) => (v ? "Masquer les appels d'outils (Ctrl+Maj+O)" : "Afficher les appels d'outils (Ctrl+Maj+O)"))}
              onToggled={(self: Gtk.ToggleButton) => settings.setShowTools(self.active)}
            />
            <Gtk.Button
              $type="end"
              iconName="og-git-symbolic"
              tooltipText="Git : modifications, journal, branches"
              onClicked={openDiff}
            />
            <Gtk.Button
              $type="end"
              iconName="application-x-addon-symbolic"
              tooltipText="MCP, skills et plugins du projet"
              onClicked={(self: Gtk.Button) => openExtensions(self, store.client, projectPath.peek() ?? dir())}
            />
            {aside === null ? null : (
              <Gtk.ToggleButton
                $type="end"
                iconName="sidebar-show-right-symbolic"
                tooltipText="Question annexe (Ctrl+Maj+A) : poser une question sur cette session sans l'interrompre"
                active={aside.shown}
                onToggled={(self: Gtk.ToggleButton) => {
                  if (self.active !== aside.shown.peek()) aside.toggle();
                }}
              />
            )}
            <Gtk.Box $type="end" visible={!child}>
              {terminals.dock.toggleButton()}
            </Gtk.Box>
            <Gtk.Button
              $type="end"
              iconName="utilities-terminal-symbolic"
              tooltipText={settings.data((d) => (integratedAvailable() && d.terminalIntegrated ? 'Ouvrir la session dans un terminal (opencode --server)' : 'Ouvrir la session dans le terminal externe (opencode --server)'))}
              onClicked={() => {
                const v = view.peek();
                if (v !== null) attach(v.session.directory, sessionID);
              }}
            />
            <Gtk.Button
              $type="end"
              iconName="folder-open-symbolic"
              tooltipText="Ouvrir le dossier"
              onClicked={(self: Gtk.Button) => openFolder(self, dir(), toast)}
            />
            <Gtk.Box $type="end">{IdeButton({ project: projectPath, settings, toast, directory: dir })}</Gtk.Box>
          </Adw.HeaderBar>
          <Gtk.Box $type="top" visible={!child}>
            <ProjectBar project={projectPath} ctx={terminals} directory={dir} />
          </Gtk.Box>
          <Gtk.Paned
            orientation={Gtk.Orientation.HORIZONTAL}
            shrinkEndChild={false}
            resizeEndChild={false}
            shrinkStartChild={false}
            $={(self: Gtk.Paned) => {
              if (aside === null) return;
              self.endChild = aside.widget;
              aside.widget.visible = aside.shown.peek();
              // largeur initiale du panneau : 420 px (ou 40 % d'une fenêtre étroite)
              aside.shown.subscribe(() => {
                aside.widget.visible = aside.shown.peek();
                if (aside.shown.peek()) self.position = Math.max(self.get_width() - Math.min(420, Math.round(self.get_width() * 0.4)), 0);
              });
            }}
          >
          <Gtk.Box $type="start" orientation={Gtk.Orientation.VERTICAL}>
          <ConversationView
            conversation={conversation}
            revealed={revealed}
            active={active}
            working={working}
            actions={requestActions}
            showTools={showTools}
            maxWidth={settings.data((d) => d.maxWidth)}
            fork={child ? undefined : (messageID: string, text: string) => opts.forkFrom(sessionID, dir(), messageID, text)}
            annotate={child ? undefined : annotate}
            subagents={{
              activity: (id) => store.activity(id),
              // republié à chaque changement de statut / demande (toutes sessions)
              changed: store.children,
              track: (id) => {
                const c = new Conversation(store, id);
                void c.start();
                return c;
              },
              open: opts.openSubagent,
            }}
            revealer={(fn) => {
              revealMessage = fn;
            }}
            emptyClick={() => {
              // zone de saisie du compositeur (premier TextView)
              const find = (w: Gtk.Widget | null): Gtk.TextView | null => {
                for (let c = w; c !== null; c = c.get_next_sibling()) {
                  if (c instanceof Gtk.TextView) return c;
                  const inner = find(c.get_first_child());
                  if (inner !== null) return inner;
                }
                return null;
              };
              if (composer instanceof Gtk.Widget) find(composer.get_first_child())?.grab_focus();
            }}
          />
          <Gtk.Box orientation={Gtk.Orientation.VERTICAL}>
            {backgroundBar({ store, sessionID, conversation, directory: dir, toast, active, openSubagent: opts.openSubagent })}
            {composer}
          </Gtk.Box>
          </Gtk.Box>
          </Gtk.Paned>
        </Adw.ToolbarView>
      </Adw.NavigationPage>
    );
    if (!(page instanceof Adw.NavigationPage)) throw new TypeError('NavigationPage attendue');

    // construction de la conversation au premier affichage seulement (la page est ensuite conservée)
    refreshGit();
    const unsubscribeGit = [conversation.diffVersion.subscribe(refreshGit), busy.subscribe(refreshGit)];
    // retour sur la fenêtre : un commit ou un changement de branche a pu avoir lieu ailleurs
    let activeHandler = 0;
    let activeWindow: Gtk.Window | null = null;
    page.connect('realize', () => {
      const root = page.get_root();
      if (!(root instanceof Gtk.Window) || activeWindow !== null) return;
      activeWindow = root;
      activeHandler = root.connect('notify::is-active', () => {
        if (root.isActive && page.get_mapped()) refreshGit();
      });
    });
    page.connect('hidden', () => setActive(false));
    let gitShownAt = 0;
    page.connect('shown', () => {
      setActive(true);
      // retour sur la page : relu au plus toutes les 5 s (fin de tour et modifications de fichiers
      // le relisent déjà)
      if (Date.now() - gitShownAt > 5000) {
        gitShownAt = Date.now();
        refreshGit();
      }
      if (revealed.peek()) return;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, REVEAL_DELAY_MS, () => {
        setRevealed(true);
        return GLib.SOURCE_REMOVE;
      });
    });
    return {
      page,
      reveal: (messageID, partID) => revealMessage?.(messageID, partID),
      toggleAside: () => aside?.toggle(),
      draft: () => readDraft(),
      dispose: () => {
        aside?.dispose();
        for (const u of unsubscribeGit) u();
        unsubscribeRevert();
        if (activeWindow !== null) activeWindow.disconnect(activeHandler);
        conversation.dispose();
        dispose();
      },
    };
  });
}

/** Page d'une session ouverte, conservée en mémoire tant que la session est ouverte. */
export interface ConversationPageHandle {
  readonly page: Adw.NavigationPage;
  /** défile jusqu'au message et le met en évidence (résultat de recherche) */
  readonly reveal: (messageID: string, partID?: string) => void;
  /** ouvre / ferme le panneau de la question annexe (Ctrl+Maj+A) */
  readonly toggleAside: () => void;
  /** texte en cours du prompt */
  readonly draft: () => string;
  /** libère la page (session fermée ou supprimée) */
  readonly dispose: () => void;
}
