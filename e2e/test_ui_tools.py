"""Outils d'affichage du plugin ui (#193, #196) : graphique, tableau, stats, diff, image."""

import base64
import pathlib

from conftest import wait_until

DIR = '/tmp/opencode-fake/ui'

# PNG 1×1 rouge
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')

CHART = {
    'kind': 'bars',
    'title': 'Ventes trimestrielles',
    'labels': ['T1', 'T2', 'T3'],
    'series': [{'name': '2025', 'values': [10, 12, 9]}, {'name': '2026', 'values': [11, 15, 13]}],
}
TABLE = {
    'title': 'Comparatif des offres',
    'columns': ['Offre', 'Prix'],
    'rows': [['Libre', '0 €'], ['Pro', '9 €']],
}


def tool(call_id: str, name: str, inp: dict, output: str) -> dict:
    return {
        'type': 'tool', 'id': call_id, 'name': name,
        'state': {'status': 'completed', 'input': inp, 'metadata': {}, 'content': [{'type': 'text', 'text': output}]},
        'time': {'created': 1792900001000, 'completed': 1792900002000},
    }


def ui_scenario() -> dict:
    return {
        'projects': [{'id': 'prj_ui', 'canonical': DIR, 'name': 'ui', 'vcs': 'git', 'time': {'created': 1, 'updated': 2}}],
        'sessions': [{
            'id': 'ses_ui', 'projectID': 'prj_ui', 'location': {'directory': DIR}, 'title': 'Outils ui',
            'cost': 0, 'tokens': {'input': 0, 'output': 0, 'reasoning': 0, 'cache': {'read': 0, 'write': 0}},
            'time': {'created': 1792900000000, 'updated': 1792900002000},
        }],
        'messages': {'ses_ui': [
            {'type': 'user', 'id': 'm1', 'time': {'created': 1792900000000}, 'text': 'Montre les ventes.'},
            {
                'type': 'assistant', 'id': 'm2', 'time': {'created': 1792900001000, 'completed': 1792900002000},
                'agent': 'build', 'model': {'id': 'fake-model', 'providerID': 'fake'},
                'content': [
                    tool('call_chart', 'ui_chart', CHART, 'Ventes trimestrielles (bars)'),
                    tool('call_table', 'ui_table', TABLE, '| Offre | Prix |'),
                    tool('call_bad', 'ui_chart', {'kind': 'bars'}, 'entrée invalide'),
                    {'type': 'text', 'text': 'Voici les ventes.'},
                ],
            },
            {'type': 'idle', 'id': 'm3', 'time': {'created': 1792900002000}, 'outcome': 'succeeded'},
        ]},
    }


STATS = {'title': 'Synthèse des tests', 'stats': [
    {'label': 'tests passés', 'value': '226', 'trend': 'up', 'good': True, 'detail': 'vs 223 hier'},
    {'label': 'p95', 'value': '180 ms', 'trend': 'down', 'good': True},
]}
DIFF = {'title': 'Correctif proposé', 'path': 'src/mod.ts', 'diff': '@@ -1,2 +1,2 @@\n-const port = 8080;\n+const port = 9090;\n context;'}


def ui196_scenario() -> dict:
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'][2:2] = [
        tool('call_stats', 'ui_stats', STATS, 'stats'),
        tool('call_diff', 'ui_diff', DIFF, 'diff'),
        tool('call_img', 'ui_image', {'title': 'Capture', 'path': f'{DIR}/img.png'}, 'image'),
    ]
    return sc


def test_stats_diff_et_image(run_app):
    """#196 : tuiles de stats, diff coloré et image locale rendus nativement."""
    pathlib.Path(DIR).mkdir(parents=True, exist_ok=True)
    (pathlib.Path(DIR) / 'img.png').write_bytes(PNG)
    _, app = run_app(ui196_scenario(), '--session', 'ses_ui')
    # stats : titre, valeur en grand, tendance et détail
    app.find('label', 'Synthèse des tests')
    app.find('label', '226')
    app.find('label', 'vs 223 hier')
    # diff : en-tête et contenu coloré (vieux / nouveau port visibles)
    app.find('label', 'Correctif proposé')
    assert app.text_visible('const port = 9090;')
    # image : titre et dessin accessible
    app.find('label', 'Capture')
    app.find(None, contains='Image : Capture')
    # bascule texte des stats (#196) ; avant elle : graphique [0] et tableau [1]
    app.all('toggle button', 'Afficher les valeurs en texte (copiable)')[2].doActionNamed('click')
    assert app.text_visible('- tests passés : 226 ↗ (vs 223 hier)')


def test_clic_image_ouvre_apercu(run_app):
    pathlib.Path(DIR).mkdir(parents=True, exist_ok=True)
    (pathlib.Path(DIR) / 'img.png').write_bytes(PNG)
    _, app = run_app(ui196_scenario(), '--session', 'ses_ui')
    app.click(None, contains='Image : Capture')
    # l'aperçu est ouvert (bouton d'ouverture de son en-tête), pas seulement le libellé de repli
    app.find('button', "Ouvrir avec l'application par défaut")


TIMELINE = {'title': 'Plan de migration', 'steps': [
    {'label': 'Sauvegarde', 'when': '10 h', 'status': 'done'},
    {'label': 'Migration du schéma', 'when': '11 h', 'status': 'current', 'detail': 'en cours sur la réplique'},
    {'label': 'Bascule', 'status': 'todo'},
]}
TREE = {'title': 'Structure du module', 'nodes': [
    {'label': 'src/', 'children': [
        {'label': 'app/', 'children': [{'label': 'main.tsx', 'detail': 'entrée'}]},
        {'label': 'shared/', 'children': [{'label': 'store.ts'}]},
    ]},
    {'label': 'README.md'},
]}


def test_chart_double_axe(run_app):
    """#203 : série sur l'axe droit (légende marquée, échelle indépendante)."""
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'][0] = tool('call_chart', 'ui_chart', {
        'kind': 'lines', 'title': 'Volume et taux', 'labels': ['T1', 'T2', 'T3'],
        'series': [
            {'name': 'volume', 'values': [1200, 1500, 1100]},
            {'name': 'taux', 'values': [3.2, 4.1, 3.8], 'axis': 'right'},
        ],
    }, 'double axe')
    _, app = run_app(sc, '--session', 'ses_ui')
    app.find('label', 'Volume et taux')
    app.find('label', 'taux (axe droit)')


def test_timeline_et_arbre(run_app):
    """#198 : frise d'étapes et arborescence repliable rendues nativement."""
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'][2:2] = [
        tool('call_tl', 'ui_timeline', TIMELINE, 'frise'),
        tool('call_tree', 'ui_tree', TREE, 'arbre'),
    ]
    _, app = run_app(sc, '--session', 'ses_ui')
    # frise : titre, étape courante en évidence, moment et détail
    app.find('label', 'Plan de migration')
    app.find('label', 'Migration du schéma')
    app.find('label', 'en cours sur la réplique')
    app.find('label', '10 h')
    # arbre : déplié sur 2 niveaux (feuilles visibles), replié au clic
    app.find('label', 'Structure du module')
    app.find('label', 'main.tsx')
    app.find('label', 'entrée')
    # l'expander est l'ancêtre « button » du label (activation par l'accessibilité)
    exp = app.find('label', 'app/')
    while exp is not None and exp.roleName != 'button':
        exp = exp.parent
    assert exp is not None, 'expander de app/ introuvable'
    exp.doActionNamed('activate')
    wait_until(lambda: not app.has('label', 'main.tsx'), 5, 'branche repliée')


def test_graphique_et_tableau_natifs(run_app):
    _, app = run_app(ui_scenario(), '--session', 'ses_ui')
    # graphique : titre, dessin accessible (résumé des valeurs), légende des séries
    app.find('label', 'Ventes trimestrielles')
    app.find('image', contains='T1 : 10 / 11')
    app.find('label', '2026')
    # tableau : titre et cellules
    app.find('label', 'Comparatif des offres')
    app.find('label', 'Libre')
    app.find('label', '9 €')
    # entrée invalide : ligne d'outil générique (pas de plantage)
    app.find('label', 'ui_chart')
    # bascule texte : les valeurs copiables remplacent le dessin
    app.all('toggle button', 'Afficher les valeurs en texte (copiable)')[0].doActionNamed('click')
    assert app.text_visible('T1 — 2025 : 10, 2026 : 11')


def test_outils_ui_visibles_meme_outils_masques(run_app):
    """Les affichages demandés par l'agent restent visibles quand les appels d'outils sont masqués."""
    _, app = run_app(ui_scenario(), '--session', 'ses_ui', settings={'showTools': False})
    app.find('label', 'Ventes trimestrielles')
    app.find('label', 'Libre')


def test_agrandir_le_graphique(run_app):
    """#194 : le bouton « Agrandir » ouvre le graphique dans une modale ; la carte reste compacte."""
    _, app = run_app(ui_scenario(), '--session', 'ses_ui')
    app.find('label', 'Ventes trimestrielles')
    app.all('button', 'Agrandir le graphique')[0].doActionNamed('click')
    # la modale contient son propre dessin accessible (2 au total avec celui de la carte)
    wait_until(lambda: len(app.all('image', contains='T1 : 10 / 11')) >= 2, 5, 'graphique agrandi')
    app.key('Escape')
    wait_until(lambda: len(app.all('image', contains='T1 : 10 / 11')) == 1, 5, 'modale fermée')


def test_notify_progress_et_preview(run_app):
    """#199 : rappel de notification, barre d'avancement et aperçu HTML (source en bascule)."""
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'][2:2] = [
        tool('call_n', 'ui_notify', {'title': 'Build terminé', 'body': 'Tous les tests passent.'}, 'notif'),
        tool('call_p', 'ui_progress', {'label': 'Migration des fichiers', 'value': 62, 'total': 100}, 'progression'),
        tool('call_w', 'ui_preview', {'title': 'Maquette', 'html': '<html><body><h1>Bonjour</h1></body></html>'}, 'aperçu'),
    ]
    _, app = run_app(sc, '--session', 'ses_ui')
    app.find('label', 'Notification : Build terminé')
    app.find('label', 'Migration des fichiers')
    app.find('progress bar', contains='Migration des fichiers')
    app.find('label', 'Maquette')
    app.find('button', 'Activer le JS')
    # source HTML via la bascule texte (après celles du graphique et du tableau)
    app.all('toggle button', 'Afficher les valeurs en texte (copiable)')[2].doActionNamed('click')
    assert app.text_visible('<h1>Bonjour</h1>')


def test_file_carte_a_la_place_de_l_appel(run_app):
    """#199 : ui_file en attente = carte (avec Parcourir) à la place de l'appel d'outil ; réponse tapée."""
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'].append({
        'type': 'tool', 'id': 'call_file', 'name': 'ui_file',
        'state': {'status': 'running', 'input': {'title': 'Choisis le fichier de config'}, 'metadata': {}},
        'time': {'created': 1792900001500},
    })
    sc['forms'] = [{
        'id': 'frm_file', 'sessionID': 'ses_ui', 'title': 'Choisis le fichier de config',
        'metadata': {'tool': {'id': 'call_file'}, 'kind': 'opencode-gnome.file', 'select': 'file'},
        'fields': [{'key': 'path', 'type': 'string', 'required': True, 'description': 'Chemin absolu'}],
    }]
    fake, app = run_app(sc, '--session', 'ses_ui')
    app.find('label', 'Choisis le fichier de config')
    app.find('button', contains='Parcourir')
    # l'entrée du chemin : la zone de texte de la même ligne que « Parcourir » (le sélecteur
    # natif n'est pas pilotable sur le bus privé : chemin tapé à la main)
    row = app.find('label', 'Chemin absolu').parent
    entry = row.findChild(lambda n: n.roleName == 'text', retry=False)
    app._point(entry, 'b1c')
    app.type('/tmp/config.json')
    app.click('button', 'Répondre')
    req = fake.wait_request('POST', '/api/session/ses_ui/form/frm_file/reply')
    assert req['body']['answer'] == {'path': '/tmp/config.json'}


def test_file_bouton_parcourir(run_app):
    """#199 : formulaire fichier du plugin ui : bouton « Parcourir… » à côté du champ."""
    sc = ui_scenario()
    sc['forms'] = [{
        'id': 'frm_f', 'sessionID': 'ses_ui', 'title': 'Choisis le fichier de config',
        'metadata': {'tool': {'id': 'call_zzz'}, 'kind': 'opencode-gnome.file', 'select': 'file'},
        'fields': [{'key': 'path', 'type': 'string', 'required': True, 'description': 'Chemin absolu'}],
    }]
    _, app = run_app(sc, '--session', 'ses_ui')
    app.find('label', 'Choisis le fichier de config')
    app.find('button', contains='Parcourir')


def test_annoter_un_message(run_app):
    """#200 : « Annoter ce message » ouvre la fenêtre d'annotation ; Échap la ferme."""
    _, app = run_app(ui_scenario(), '--session', 'ses_ui')
    app.text_visible('Voici les ventes.')
    app.click('button', contains='Annoter ce message')
    app.find('label', 'Annotations')
    app.find('label', 'Commentaire général')
    app.key('Escape')
    wait_until(lambda: not app.has('label', 'Commentaire général'), 5, 'fenêtre fermée')


def test_annotation_demandee_par_l_agent(run_app):
    """#202 : ui_annotate = carte dédiée → fenêtre d'annotation → réponse au formulaire."""
    sc = ui_scenario()
    sc['messages']['ses_ui'][1]['content'].append({
        'type': 'tool', 'id': 'call_ann', 'name': 'ui_annotate',
        'state': {'status': 'running', 'input': {'title': 'Plan de refonte', 'text': 'Étape 1 : extraire le module.\nÉtape 2 : migrer les tests.'}, 'metadata': {}},
        'time': {'created': 1792900001500},
    })
    sc['forms'] = [{
        'id': 'frm_ann', 'sessionID': 'ses_ui', 'title': 'Plan de refonte',
        'metadata': {'tool': {'id': 'call_ann'}, 'kind': 'opencode-gnome.annotate', 'text': 'Étape 1 : extraire le module.\nÉtape 2 : migrer les tests.'},
        'fields': [{'key': 'annotations', 'type': 'string', 'required': True}],
    }]
    fake, app = run_app(sc, '--session', 'ses_ui')
    # carte dédiée à la place de l'appel d'outil
    app.find('label', "L'agent attend tes annotations sur ce texte avant de continuer.")
    app.click('button', 'Annoter…')
    # fenêtre d'annotation : commentaire général tapé puis envoyé
    app.find('label', 'Annotations')
    general = app.find('label', 'Commentaire général').parent.findChild(lambda n: n.roleName == 'text', retry=False)
    general.text = 'Inverse les deux étapes.'
    send = app.find('button', 'Envoyer')
    wait_until(lambda: send.sensitive, 5, 'bouton Envoyer actif')
    send.doActionNamed('click')
    req = fake.wait_request('POST', '/api/session/ses_ui/form/frm_ann/reply')
    assert 'Inverse les deux étapes.' in req['body']['answer']['annotations']
