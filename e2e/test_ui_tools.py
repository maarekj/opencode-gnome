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
    # bascule texte des stats (#196) ; [0] est celle du graphique
    app.all('toggle button', 'Afficher les valeurs en texte (copiable)')[1].doActionNamed('click')
    assert app.text_visible('- tests passés : 226 ↗ (vs 223 hier)')


def test_clic_image_ouvre_apercu(run_app):
    pathlib.Path(DIR).mkdir(parents=True, exist_ok=True)
    (pathlib.Path(DIR) / 'img.png').write_bytes(PNG)
    _, app = run_app(ui196_scenario(), '--session', 'ses_ui')
    app.click(None, contains='Image : Capture')
    # l'aperçu est ouvert (bouton d'ouverture de son en-tête), pas seulement le libellé de repli
    app.find('button', "Ouvrir avec l'application par défaut")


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
