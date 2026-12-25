"""Bandeau des tâches de fond (#182, #197) : commandes de l'agent, sous-agents, sortie, arrêt, fin."""

import time

from conftest import scenario, wait_until

DIR = '/tmp/opencode-fake/demo'
E2E = 'cd /tmp && devenv shell -- pnpm e2e -k "a or b" 2>&1 | grep passed'


def shell(id_: str, command: str, output: str = '', age: int = 65, **metadata) -> dict:
    return {'id': id_, 'status': 'running', 'command': command, 'cwd': DIR, 'shell': '/bin/sh', 'file': f'/tmp/{id_}.out',
            'metadata': {'sessionID': 'ses_a', **metadata}, 'time': {'started': int(time.time() * 1000) - age * 1000}, 'output': output}


def with_shells(*shells) -> dict:
    data = scenario('demo')
    data['shells'] = list(shells)
    return data


def bar(app, text: str):
    return app.find('toggle button', contains=text)


def shown(app) -> bool:
    return app.has('toggle button', contains='de fond')


def test_bandeau_replie_puis_deplie(run_app):
    _, app = run_app(with_shells(shell('sh_1', 'pnpm dev', 'lancement\n\x1b[32mserveur prêt sur le port 5173\x1b[0m\n'), shell('sh_2', E2E, age=20)), '--session', 'ses_a')
    head = bar(app, '2 tâches de fond')
    # replié : partie utile de la commande la plus récente
    app.find('label', contains='pnpm e2e -k "a or b"')
    head.doActionNamed('click')
    # dernière ligne de la sortie, sans codes couleur
    app.find('label', 'serveur prêt sur le port 5173')


def test_commande_depliee_comme_l_outil_shell(run_app):
    _, app = run_app(with_shells(shell('sh_2', E2E, 'un\ndeux\n')), '--session', 'ses_a')
    bar(app, '1 tâche de fond').doActionNamed('click')
    app.click('label', contains='pnpm e2e -k')
    # vue structurée : une étape par ligne, commande brute et copie
    app.find('label', 'cd /tmp')
    app.find('label', 'grep passed')
    app.find('toggle button', 'Commande brute')
    app.find('button', 'Copier la commande')
    app.find('label', 'un\ndeux')


def test_fenetre_de_sortie(run_app):
    _, app = run_app(with_shells(shell('sh_1', 'pnpm dev', 'serveur prêt sur le port 5173\n')), '--session', 'ses_a')
    bar(app, '1 tâche de fond').doActionNamed('click')
    app.click('button', 'Ouvrir la sortie dans une fenêtre')
    app.find('button', 'Copier la sortie').doActionNamed('click')
    wait_until(lambda: app.clipboard() == 'serveur prêt sur le port 5173\n', 5, 'sortie copiée')


def test_ligne_demesuree_sans_gel(run_app):
    _, app = run_app(with_shells(shell('sh_1', 'pnpm build', 'x' * 300_000)), '--session', 'ses_a')
    start = time.time()
    bar(app, '1 tâche de fond').doActionNamed('click')
    app.click('label', contains='pnpm build')
    app.click('button', 'Ouvrir la sortie dans une fenêtre')
    app.find('button', 'Copier la sortie')
    time.sleep(1.5)
    app.find('button', 'Copier la sortie')
    # réactivité, pas la copie : xclip ne lit pas un aussi gros presse-papier sous Xvfb
    assert time.time() - start < 6


def test_arret(run_app):
    fake, app = run_app(with_shells(shell('sh_1', 'pnpm dev')), '--session', 'ses_a')
    bar(app, '1 tâche de fond').doActionNamed('click')
    app.click('button', 'Arrêter la commande')
    fake.wait_request('DELETE', '/api/shell/sh_1')
    wait_until(lambda: not shown(app), 5, 'bandeau masqué')


def test_fin_gardee_jusqu_a_fermeture(run_app):
    _, app = run_app(with_shells(shell('sh_1', 'pnpm test')), '--session', 'ses_a')
    bar(app, '1 tâche de fond')
    app.emit('shell.exited', {'id': 'sh_1', 'status': 'exited', 'exit': 1})
    bar(app, '1 tâche de fond terminée').doActionNamed('click')
    app.find('label', contains='échec (code 1)')
    app.click('button', 'Retirer de la liste')
    wait_until(lambda: not shown(app), 5, 'bandeau masqué')


def test_fin_gardee_au_rechargement_puis_effacee_au_message_suivant(run_app):
    data = with_shells(shell('sh_1', 'pnpm test'))
    # historique plus long que la première page : le rechargement ajoute d'anciens messages
    old = [{'type': 'user', 'id': f'msg_000_{i:02}', 'time': {'created': 1792800000000 + i}, 'text': f'Ancien {i}'} for i in range(40)]
    data['messages']['ses_a'] = old + data['messages']['ses_a']
    fake, app = run_app(data, '--session', 'ses_a')
    bar(app, '1 tâche de fond')
    app.emit('shell.exited', {'id': 'sh_1', 'status': 'exited', 'exit': 1})
    bar(app, '1 tâche de fond terminée')
    before = len(fake.requests('GET', '/api/session/ses_a/message'))
    app.emit('session.synthetic', {'sessionID': 'ses_a'})
    wait_until(lambda: len(fake.requests('GET', '/api/session/ses_a/message')) > before, 5, 'historique relu')
    time.sleep(1)
    assert shown(app)
    app.focus_composer()
    app.type('Suite')
    app.key('<Control>Return')
    wait_until(lambda: not shown(app), 5, 'bandeau masqué au message suivant')


def test_nouvelle_commande_par_evenement(run_app):
    _, app = run_app(scenario('demo'), '--session', 'ses_a')
    app.text_visible('La connexion échoue')
    assert not shown(app)
    info = shell('sh_2', 'pnpm test', age=0)
    info.pop('output')
    app.emit('shell.created', {'info': info})
    bar(app, '1 tâche de fond')


def test_commande_au_premier_plan_seulement_si_elle_dure(run_app):
    data = with_shells(shell('sh_1', 'pnpm check', age=4, callID='call_fg'))
    data['messages']['ses_a'].append({
        'type': 'assistant', 'id': 'msg_fg', 'time': {'created': int(time.time() * 1000)}, 'agent': 'build', 'model': {'id': 'fake-model', 'providerID': 'fake'},
        'content': [{'type': 'tool', 'id': 'call_fg', 'name': 'shell', 'state': {'status': 'running', 'input': {'command': 'pnpm check'}, 'metadata': {}}, 'time': {'created': 1}}]})
    _, app = run_app(data, '--session', 'ses_a')
    app.find('label', 'pnpm check')
    time.sleep(1)
    assert not shown(app)
    app.find('toggle button', contains='1 tâche de fond', timeout=15)
    # premier plan : pas gardée une fois terminée (elle est dans la conversation)
    app.emit('shell.exited', {'id': 'sh_1', 'status': 'exited', 'exit': 0})
    wait_until(lambda: not shown(app), 5, 'bandeau masqué')


def tool_message(status: dict) -> dict:
    return {'type': 'assistant', 'id': 'msg_fg', 'time': {'created': int(time.time() * 1000)}, 'agent': 'build', 'model': {'id': 'fake-model', 'providerID': 'fake'},
            'content': [{'type': 'tool', 'id': 'call_x', 'name': 'shell', 'state': {'input': {'command': 'pnpm check'}, 'metadata': {}, **status}, 'time': {'created': 1}}]}


def test_premier_plan_termine_non_garde(run_app):
    """Commande attendue par l'agent, déjà connue à l'ouverture : jamais « terminée » dans le bandeau."""
    data = with_shells(shell('sh_1', 'pnpm check', age=3, callID='call_x'))
    data['messages']['ses_a'].append(tool_message({'status': 'completed', 'content': [{'type': 'text', 'text': 'ok'}]}))
    _, app = run_app(data, '--session', 'ses_a')
    app.find('label', 'pnpm check')
    app.emit('shell.exited', {'id': 'sh_1', 'status': 'exited', 'exit': 0})
    time.sleep(2)
    assert not shown(app)


def test_tache_lancee_et_finie_page_masquee(run_app):
    data = scenario('demo')
    data['messages']['ses_a'].append(tool_message({'status': 'completed', 'content': [{'type': 'text', 'text': 'Command moved to the background (shell ID: sh_5).'}]}))
    _, app = run_app(data, '--session', 'ses_a', settings={'openSessions': ['ses_a', 'ses_b']})
    app.find('label', 'pnpm check')
    app.click('list item', 'Permission en attente')
    wait_until(lambda: not app.has('label', 'pnpm check'), 5, 'autre session affichée')
    time.sleep(1)
    info = shell('sh_5', 'pnpm check', age=0, callID='call_x')
    info.pop('output')
    app.emit('shell.created', {'info': info})
    app.emit('shell.exited', {'id': 'sh_5', 'status': 'exited', 'exit': 2})
    time.sleep(0.5)
    app.click('list item', 'Corriger le bug de connexion')
    bar(app, '1 tâche de fond terminée').doActionNamed('click')
    app.find('label', contains='échec (code 2)')


def test_sous_agent(run_app):
    data = scenario('demo')
    data['sessions'].append(dict(data['sessions'][0], id='ses_sub', parentID='ses_a', title='Recherche (@general subagent)'))
    data['messages']['ses_sub'] = []
    _, app = run_app(data, '--session', 'ses_a')
    app.text_visible('La connexion échoue')
    app.emit('session.execution.started', {'sessionID': 'ses_sub'})
    bar(app, '1 tâche de fond').doActionNamed('click')
    app.find('label', '@general · Recherche')
    app.emit('session.execution.succeeded', {'sessionID': 'ses_sub'})
    wait_until(lambda: not shown(app), 5, 'bandeau masqué')


def test_commande_d_une_autre_session_non_comptee(run_app):
    other = shell('sh_3', 'sleep 100')
    other['metadata'] = {'sessionID': 'ses_b'}
    fake, app = run_app(with_shells(other), '--session', 'ses_a')
    app.text_visible('La connexion échoue')
    fake.wait_request('GET', '/api/shell')
    time.sleep(1.5)
    assert not shown(app)
