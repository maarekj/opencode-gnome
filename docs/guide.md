# Guide d'utilisation

opencode-gnome affiche et pilote, en direct, les mêmes projets et sessions qu'opencode (OpenCode 2) en console. L'application et la console parlent au même **serveur partagé** (service `opencode-gnome-server`, port 4096, protégé par un mot de passe) : une session lancée d'un côté se suit et se poursuit de l'autre.

## Démarrer

- Dans un terminal, utiliser **`oc`** à la place de `opencode` : la console s'attache au serveur
  partagé, dans le dossier courant. Une session lancée avec `opencode` seul tourne sur son propre
  serveur : son historique est visible, mais pas son activité en direct.
- L'application s'ouvre depuis GNOME (« opencode »). Si le serveur est injoignable, un bandeau le
  signale et la connexion est retentée automatiquement.
- Menu principal → **Serveur opencode** : état du service, démarrer / arrêter / redémarrer,
  journal, accès depuis le réseau (mot de passe, adresses avec QR code).

## Projets et sessions

- La **barre latérale** liste les projets, avec leurs sessions ouvertes dessous. Le mode
  **Favoris** garde un ordre fixe, réordonnable par glisser-déposer.
- **Ctrl+K** recherche un projet ; **Ctrl+F**, sur la page d'un projet, recherche une session.
- L'état de chaque session est indiqué : en cours, question en attente, permission demandée,
  réponse non lue (point et texte en gras jusqu'à l'ouverture).
- Clic droit sur une session : renommer, forker, supprimer, ouvrir dans le terminal
  (`opencode --server`), ouvrir le dossier.
- **Ctrl+W** ferme la session affichée (elle reste disponible dans le projet).

## Conversation

- Les réponses arrivent en direct, rendues en markdown (titres, listes, tableaux, code, liens
  cliquables). La sélection de texte s'étend librement sur tout un message.
- La réflexion et les appels d'outils sont repliables ; **Ctrl+Maj+O** les masque ou les
  affiche tous d'un coup.
- Les messages plus anciens se chargent en remontant dans la conversation.
- Au survol d'un message, un bouton permet de **forker** la session à partir de ce message.
- **Question annexe** (**Ctrl+Maj+A** ou le bouton du panneau droit dans l'en-tête) : un
  panneau à droite pour poser une question secondaire sur la session (« pourquoi ce choix
  d'architecture ? ») avec exactement le même contexte, même pendant que l'agent travaille, sans
  l'interrompre ni toucher à la conversation. C'est un fork caché de la session, gardé jusqu'à
  sa suppression ; on peut le **supprimer**, **actualiser le contexte** (repartir de l'état
  actuel de la session) ou le **garder comme session** normale. L'agent est celui de la session
  (ce qui réutilise le cache du fournisseur) ; choisir `plan` pour une lecture seule.
- Les **questions** et **permissions** de l'agent s'affichent sous forme de cartes dans la
  conversation : y répondre directement.

## Affichages riches (outils `ui_*`)

L'application installe un plugin opencode qui donne aux agents des **outils d'affichage**,
rendus nativement dans la conversation (ailleurs — TUI… — l'affichage se replie en texte).
Demander simplement à l'agent de « montrer », « afficher » ou « présenter » quelque chose, ou
citer un outil par son nom :

- `ui_chart` — graphique en **barres, lignes ou camembert** : axe gradué, survol pour les
  valeurs, légende, double axe (`axis: right`), bascule « valeurs en texte » copiable,
  **Agrandir** (fenêtre redimensionnable, zoom à la molette). *« Trace l'évolution des temps de
  réponse en lignes »* ;
- `ui_table` — tableau natif, cellules sélectionnables ;
- `ui_stats` — tuiles de chiffres clés avec tendances ↗/↘/→ colorées. *« Fais-moi une synthèse
  chiffrée des tests »* ;
- `ui_diff` — un diff **proposé** (coloré comme la fenêtre git), sans l'appliquer ;
- `ui_timeline` — frise d'étapes (fait / en cours / à venir / échec). *« Montre le plan de
  migration en frise »* ;
- `ui_tree` — arborescence repliable (structure de fichiers, hiérarchie) ;
- `ui_image` — image locale ; clic : aperçu en grand, puis ouverture externe ;
- `ui_preview` — **HTML rendu** (maquettes, SVG) dans un cadre confiné : JavaScript et réseau
  coupés ; le bouton **« Activer le JS »** recharge l'aperçu complet (décision de l'utilisateur) ; les
  liens s'ouvrent dans le navigateur. *« Fais une maquette de la page d'accueil et montre-la »* ;
- `ui_notify` — notification de bureau (utile fenêtre fermée) ; `ui_progress` — barre
  d'avancement ;
- `ui_file` — l'agent demande un **fichier ou dossier** : carte avec champ et
  « Parcourir… » (sélecteur natif) ;
- `ui_annotate` — l'agent **soumet son plan à annotation** et attend les retours
  (voir ci-dessous). *« Propose un plan et soumets-le-moi avec ui_annotate »*.

### Annoter un message de l'agent

Au survol d'un message de l'agent, le bouton **Annoter** (ou la commande `/annotate`, qui prend
le dernier message) ouvre une fenêtre : sélectionner un passage, **« Commenter la sélection »**,
ajouter autant d'annotations qu'il faut (plus un commentaire général), puis **Envoyer** — l'agent
reçoit les retours passage par passage. Idéal pour réviser un plan avant de lancer les travaux.

## Écrire un prompt

- **Ctrl+Entrée** envoie le prompt.
- Choisir l'agent, le modèle et le niveau de raisonnement sous la zone de saisie ; **Ctrl+T**
  passe au niveau de raisonnement suivant.
- `/` propose les commandes, `@` les fichiers et agents à mentionner (Tab ou Entrée pour
  compléter, Échap pour fermer).
- **Haut** / **Bas** parcourent l'historique des prompts envoyés.
- Pièces jointes : bouton trombone, collage (Ctrl+V d'une image ou de fichiers) ou
  glisser-déposer.

## Fichiers modifiés et git

Le bouton git de l'en-tête ouvre une fenêtre séparée : fichiers modifiés (diff), journal, branches, comparaison, et onglet **Issues** (GitHub, via `gh`). **F5** recharge, **Échap** ferme.

## Terminaux

- **Barre du projet**, sous l'en-tête : terminaux persistants et liens épinglés, mélangés dans
  l'ordre choisi par glisser-déposer, et **dossiers** (ex. un par worktree, « utilitaires »). Le
  bouton **+** ajoute un terminal, un lien ou un dossier.
- **Terminaux persistants** par projet (zellij) : `devenv up`, `pnpm dev`… tournent en
  arrière-plan ; leurs pastilles permettent de les rouvrir, redémarrer ou arrêter.
- **Dossiers** : un clic ouvre la liste de leurs terminaux et liens ; un dossier contenant un
  terminal en cours est coloré et affiche leur nombre. Glisser une pastille au milieu d'un dossier
  l'y range ; clic droit → « Déplacer dans… » / « Sortir du dossier » ; clic droit sur un dossier :
  renommer, supprimer (son contenu reste dans la barre).
- **Terminal intégré** : **Ctrl+Maj+J** ouvre ou ferme le panneau à onglets du projet (shell,
  terminaux persistants, sessions opencode). Copier / coller : **Ctrl+Maj+C** / **Ctrl+Maj+V** ;
  zoom : **Ctrl+plus**, **Ctrl+moins**, **Ctrl+0**.
- **Liens épinglés** par projet : adresses web, avec les variables `$VAR` du direnv du projet ;
  le navigateur du projet se choisit à droite de la barre.
- **devenv** : un élément de la barre (bouton **+** → « Nouveau devenv ») suit le process manager de
  `devenv up` d'un dossier. Sa pastille résume l'état des services (prêts, en échec, arrêté) ; un
  clic ouvre la liste des services : démarrer, arrêter, redémarrer, logs (fenêtre dédiée), et
  « Tout démarrer » (`devenv up --detach`) / « Tout arrêter ».
- En ligne de commande : `ocg terminal`, `ocg link`, `ocg devenv` (option `--folder`) et `ocg folder`.
- Le projet s'ouvre aussi dans un **IDE** (en-tête ou menu du projet).

## Tâches planifiées

Menu principal → **Tâches planifiées** : un prompt lancé à heure fixe (ou à la main) dans un projet, par un timer systemd utilisateur. L'historique des runs signale les échecs (pastille sur le menu principal). Les mêmes tâches se gèrent en ligne de commande avec `ocg task` (`ocg help task`). `ocg terminal` et `ocg link` gèrent de même les terminaux persistants et les liens épinglés (`ocg help all`).

## MCP, skills et plugins

Menu principal → **MCP, skills et plugins (global)** : serveurs MCP configurés, leurs outils (« Voir les outils »), skills et plugins d'opencode.

## Notifications

Une notification de bureau, avec son, signale une session terminée, une question, une permission ou une erreur ; un clic ramène sur la session. Une permission peut être accordée directement depuis la notification. Les notifications ne fonctionnent que quand l'application est ouverte.

## Préférences

**Ctrl+,** : terminal externe, modèle par défaut, thème de l'application et du terminal intégré, rendu des messages (police, taille, largeur, interligne, couleurs), notifications.

## Aide

- **F1** : ce guide.
- **Ctrl+?** : la liste des raccourcis clavier.
- Menu principal → **À propos** : versions de l'application et d'opencode, dépôt du projet.
- En ligne de commande : `ocg help guide` affiche ce guide.

## Limites connues

- Les commandes de l'agent s'exécutent dans l'environnement du service systemd ; les variables
  direnv du projet sont toutefois chargées par le plugin opencode installé.
- OpenCode 2 n'a plus de partage de session (`/share`) ni de liste de tâches des agents par défaut.
- Compte Claude (forfait) : intégration « Claude Agent » d'OpenCode 2
  (`opencode auth login claude-agent --method claude-login`), qui s'appuie sur la connexion de
  Claude Code.
- GNOME interdit à une application de ramener au premier plan la fenêtre d'une autre : un
  terminal déjà ouvert n'est pas refocalisé.
