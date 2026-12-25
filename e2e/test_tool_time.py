"""Heure de début des outils et durée des commandes shell (#201)."""

import re
import time

from conftest import scenario, wait_until

NOW = int(time.time() * 1000)
HM = r'(hier )?\d\d:\d\d'


def tool(id_: str, name: str, status: str, input_: dict, start: int, end: int | None = None, text: str = 'ok', metadata: dict | None = None) -> dict:
    state = {'status': status, 'input': input_, 'metadata': metadata or {}}
    if status == 'completed':
        state['content'] = [{'type': 'text', 'text': text}]
    return {'type': 'tool', 'id': id_, 'name': name, 'state': state, 'time': {'created': start, 'ran': start, **({} if end is None else {'completed': end})}}


def data() -> dict:
    d = scenario('demo')
    d['messages']['ses_a'] += [
        {'type': 'assistant', 'id': 'msg_800', 'time': {'created': NOW - 400_000}, 'agent': 'build', 'model': {'id': 'fake-model', 'providerID': 'fake'}, 'content': [
            tool('c1', 'shell', 'completed', {'command': 'pnpm vieux'}, 1792900000000, 1792900065000),
            tool('c2', 'shell', 'completed', {'command': 'pnpm check'}, NOW - 300_000, NOW - 287_000),
            tool('c3', 'read', 'completed', {'path': '/tmp/opencode-fake/demo/a.ts'}, NOW - 200_000, NOW - 199_000),
            tool('c4', 'grep', 'completed', {'pattern': 'motif'}, NOW - 200_000, NOW - 198_000),
            tool('c5', 'shell', 'completed', {'command': 'pnpm dev'}, NOW - 150_000, NOW - 149_990, 'Command moved to the background (shell ID: sh_1).', {'shellID': 'sh_1', 'status': 'running'}),
            tool('c6', 'shell', 'running', {'command': 'pnpm long'}, NOW - 100_000),
        ]},
        {'type': 'synthetic', 'id': 'msg_801', 'time': {'created': NOW - 60_000}, 'metadata': {'source': 'shell', 'shellID': 'sh_1', 'state': 'completed', 'exit': 0},
         'text': '<shell id="sh_1" state="completed" command="pnpm dev">\nserveur\n</shell>'},
    ]
    return d


def times(app) -> list[str]:
    app.text_visible('serveur')
    return [n.name for n in app.all('label') if re.match(rf'^({HM}|\d+ \S+( \d{{4}})? \d\d:\d\d)( ·|$)', n.name)]


def row_time(app, name: str) -> str:
    """Heure affichée sur la ligne de l'outil dont le résumé est `name`."""
    row = app.find('label', name).parent
    return next((n.name for n in row.children if re.match(rf'({HM}|\d+ \S+)', n.name or '')), '')


def test_heures_et_durees(run_app):
    _, app = run_app(data(), '--session', 'ses_a')
    app.find('label', 'pnpm check')
    shown = times(app)
    # autre jour : avec la date
    assert any(re.fullmatch(r'\d+ \S+( \d{4})? \d\d:\d\d · 1 min 05 s', x) for x in shown), shown
    assert any(re.fullmatch(rf'{HM} · 13 s', x) for x in shown), shown
    # autres outils : heure seule
    for name in ('a.ts', 'motif'):
        assert re.fullmatch(HM, row_time(app, name)), name
    # arrière-plan : pas la durée (nulle) de l'appel ; la vraie avec le résultat
    assert any(re.fullmatch(rf'{HM} · arrière-plan', x) for x in shown), shown
    assert any(re.fullmatch(rf'{HM} · 1 min 30 s', x) for x in shown), shown


def test_duree_en_direct(run_app):
    _, app = run_app(data(), '--session', 'ses_a')
    app.find('label', 'pnpm long')

    def live() -> str:
        # la seule durée qui change : commande lancée il y a au moins 1 min 40
        return next(n.name for n in app.all('label') if re.search(r'· [1-9] min', n.name) and '1 min 05' not in n.name and '1 min 30' not in n.name)

    first = live()
    time.sleep(2.2)
    assert live() != first


def test_attente_de_permission_non_comptee(run_app):
    d = data()
    # appel il y a 100 s, commande vraiment lancée il y a 20 s (permission accordée entre-temps)
    d['shells'] = [{'id': 'sh_9', 'status': 'running', 'command': 'pnpm long', 'cwd': '/tmp/opencode-fake/demo', 'shell': '/bin/sh', 'file': '/tmp/x.out',
                    'metadata': {'sessionID': 'ses_a', 'callID': 'c6'}, 'time': {'started': int(time.time() * 1000) - 20_000}, 'output': ''}]
    _, app = run_app(d, '--session', 'ses_a')
    wait_until(lambda: re.fullmatch(rf'{HM} · \d\d s', row_time(app, 'pnpm long')), 8, 'durée depuis le démarrage réel')
