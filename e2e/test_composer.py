"""Compositeur : envoi, choix d'agent / modèle / niveau, commandes, complétions, historique, pièces jointes."""

import base64
import subprocess
import time

from conftest import scenario, wait_until

DIR = '/tmp/opencode-fake/demo'
# PNG 1×1
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==')


def start(run_app, session='ses_a', **kw):
    data = kw.pop('data', None) or scenario('composer')
    fake, app = run_app(data, '--session', session, **kw)
    app.text_visible('La connexion' if session == 'ses_a' else 'Lance les tests')
    return fake, app


def prompt_body(fake) -> dict:
    return fake.wait_request('POST', '/api/session/ses_a/prompt')['body']


def test_ctrl_entree_envoie(run_app):
    fake, app = start(run_app)
    app.focus_composer()
    app.type('Bonjour')
    app.key('<Control>Return')
    assert prompt_body(fake)['text'] == 'Bonjour'
    wait_until(lambda: app.composer().text == '', 5, 'compositeur vidé')


def test_echec_d_envoi_conserve_le_texte(run_app):
    data = scenario('composer')
    data['failOnce'] = ['POST /api/session/ses_a/prompt']
    fake, app = start(run_app, data=data)
    app.type_in_composer('Texte précieux')
    fake.wait_request('POST', '/api/session/ses_a/prompt')
    assert app.text_visible('Envoi impossible')
    wait_until(lambda: app.composer().text == 'Texte précieux', 5, 'texte rendu au compositeur')


def test_choix_de_l_agent(run_app):
    fake, app = start(run_app)
    app.click('toggle button', 'build')
    app.choose('plan')
    app.find('toggle button', 'plan')
    app.type_in_composer('Planifie')
    # OpenCode 2 : agent réglé sur la session avant l'envoi
    assert fake.wait_request('POST', '/api/session/ses_a/agent')['body'] == {'agent': 'plan'}
    prompt_body(fake)


def test_choix_du_modele(run_app):
    fake, app = start(run_app)
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    app.find('toggle button', 'fake/other-model')
    app.type_in_composer('Autre')
    assert fake.wait_request('POST', '/api/session/ses_a/model')['body']['model'] == {'id': 'other-model', 'providerID': 'fake'}
    prompt_body(fake)


def test_niveau_de_raisonnement_et_ctrl_t(run_app):
    fake, app = start(run_app)
    app.click('toggle button', 'Par défaut')
    app.choose('high')
    app.find('toggle button', 'high')
    app.type_in_composer('Réfléchis')
    assert fake.wait_request('POST', '/api/session/ses_a/model')['body']['model']['variant'] == 'high'
    prompt_body(fake)
    # Ctrl+T : niveau suivant (retour au premier)
    app.focus_composer()
    app.key('<Control>t')
    wait_until(lambda: not app.has('toggle button', 'high'), 5, 'niveau changé')


def test_jauge_de_contexte_apres_une_reponse(run_app):
    _, app = start(run_app)
    app.type_in_composer('Question')
    app.text_visible('Réponse simulée : Question')
    app.find('label', contains=' %')


def test_interrompre(run_app):
    fake, app = start(run_app, session='ses_b')
    app.click('button', 'Interrompre')
    fake.wait_request('POST', '/api/session/ses_b/interrupt')


def test_completion_des_commandes(run_app):
    fake, app = start(run_app)
    app.focus_composer()
    app.type('/rev')
    app.find('label', '/review')
    app.find('label', 'Relire le code')
    app.key('Tab')
    wait_until(lambda: app.composer().text.startswith('/review '), 5, 'commande complétée')
    app.type('main')
    app.key('<Control>Return')
    req = fake.wait_request('POST', '/api/session/ses_a/command')
    assert req['body']['name'] == 'review'
    assert req['body']['text'] == 'main'


def test_completion_badges(run_app):
    _, app = start(run_app)
    app.focus_composer()
    app.type('/')
    app.find('label', '/pdf')
    # OpenCode 2 : plus de provenance des commandes (badge « skill ») ; commandes intégrées seules
    app.find('label', 'intégrée')
    app.key('Escape')
    wait_until(lambda: not app.has('label', '/pdf'), 5, 'complétion fermée')


def builtin(app, text: str) -> None:
    app.focus_composer()
    app.type(text)
    # complétion encore ouverte (commande sans argument) : fermée, sans toucher au texte
    if app.has('label', 'intégrée'):
        app.key('Escape')
    app.key('<Control>Return')


def test_compact(run_app):
    fake, app = start(run_app)
    builtin(app, '/compact')
    fake.wait_request('POST', '/api/session/ses_a/compact')


def test_undo_puis_redo(run_app):
    fake, app = start(run_app)
    builtin(app, '/undo')
    req = fake.wait_request('POST', '/api/session/ses_a/revert/stage')
    assert req['body']['messageID'] == 'msg_001'
    # le prompt annulé revient dans le compositeur
    wait_until(lambda: 'La connexion échoue' in app.composer().text, 5, 'prompt rendu')
    app.composer().text = ''
    builtin(app, '/redo')
    fake.wait_request('DELETE', '/api/session/ses_a/revert')


def test_new(run_app):
    fake, app = start(run_app)
    builtin(app, '/new')
    req = fake.wait_request('POST', '/api/session')
    assert req['body']['location'] == {'directory': DIR}


def test_share_absent_d_opencode_2(run_app):
    _, app = start(run_app)
    builtin(app, '/share')
    # partage retiré d'OpenCode 2 (#172) : erreur explicite, aucune requête
    app.find(None, contains='n’existe plus dans OpenCode 2')


def test_rename(run_app):
    fake, app = start(run_app)
    builtin(app, '/rename Nouveau titre')
    req = fake.wait_request('PATCH', '/api/session/ses_a')
    assert req['body'] == {'title': 'Nouveau titre'}


def test_fork(run_app):
    fake, app = start(run_app)
    builtin(app, '/fork')
    fake.wait_request('POST', '/api/session/ses_a/fork')
    assert app.text_visible('Corriger le bug de connexion (fork #1)')


def test_mention_de_fichier(run_app):
    fake, app = start(run_app)
    app.focus_composer()
    app.type('Lis @app')
    # ligne de complétion : nom du fichier, dossier en dessous
    app.find('label', 'app.ts')
    app.key('Tab')
    wait_until(lambda: '@src/app.ts' in app.composer().text, 5, 'mention insérée')
    app.key('<Control>Return')
    files = prompt_body(fake)['files']
    assert files and files[0]['uri'] == f'file://{DIR}/src/app.ts'
    assert files[0]['mention']['text'] == '@src/app.ts'


def test_mention_d_un_dossier_puis_descente(run_app):
    _, app = start(run_app)
    app.focus_composer()
    app.type('@src/')
    # chemin terminé par « / » : le contenu du dossier est proposé
    app.find('label', 'util.ts')
    app.key('Tab')
    wait_until(lambda: app.composer().text.startswith('@src/'), 5, 'élément du dossier inséré')


def test_historique_haut_bas(run_app):
    _, app = start(run_app)
    app.focus_composer()
    app.key('Up')
    wait_until(lambda: app.composer().text == 'La connexion échoue après une mise en veille.', 5, 'dernier prompt rappelé')
    app.key('Escape')
    wait_until(lambda: app.composer().text == '', 5, 'historique quitté')


def test_coller_une_image_puis_la_retirer(run_app):
    fake, app = start(run_app)
    subprocess.run(['xclip', '-selection', 'clipboard', '-t', 'image/png', '-i'], input=PNG, check=True, timeout=5)
    app.focus_composer()
    app.key('<Control>v')
    app.find('button', 'Retirer')
    app.click('button', 'Retirer')
    wait_until(lambda: not app.has('button', 'Retirer'), 5, 'pièce jointe retirée')
    app.key('<Control>v')
    app.find('button', 'Retirer')
    app.type_in_composer('Voici une capture')
    images = prompt_body(fake)['files']
    assert images and images[0]['uri'].startswith('data:image/png;base64,')
    # #183 : l'image du message envoyé s'affiche aussitôt dans la conversation
    # (miniature : bouton nommé par son infobulle, le nom du fichier ; le compositeur est vidé à l'envoi)
    wait_until(lambda: not app.has('button', 'Retirer') and app.has('button', 'clipboard.png'), 5, 'image affichée')


def cold(**extra) -> dict:
    d = scenario('composer')
    d.update(extra)
    return d


def test_projet_lent_a_ouvrir_listes_completees(run_app):
    """Le serveur répond « 0 modèle, 0 agent » pendant qu'il ouvre le projet (#209)."""
    _, app = run_app(cold(coldMs=700, coldSilent=True), '--session', 'ses_a')
    # modèle de la session affiché tout de suite, jamais « (Aucun) »
    app.find('toggle button', 'fake/fake-model')
    time.sleep(2)
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    app.find('toggle button', 'fake/other-model')


def test_projet_tres_lent_liste_relue_sur_evenement(run_app):
    # plus long que les relectures : l'événement du serveur complète la liste
    _, app = run_app(cold(coldMs=6000), '--session', 'ses_a')
    app.find('toggle button', 'fake/fake-model')
    time.sleep(7)
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    app.find('toggle button', 'fake/other-model')


def test_modele_de_la_session_absent_de_la_liste_conserve(run_app):
    d = scenario('composer')
    next(s for s in d['sessions'] if s['id'] == 'ses_a')['model'] = {'id': 'retire', 'providerID': 'fake', 'variant': 'high'}
    fake, app = run_app(d, '--session', 'ses_a')
    app.find('toggle button', 'fake/retire')
    app.find('toggle button', 'high')
    time.sleep(1)
    app.type_in_composer('Bonjour')
    prompt_body(fake)
    # rien n'est changé en silence
    assert not fake.requests('POST', '/api/session/ses_a/model')


def test_choix_de_l_utilisateur_garde_quand_la_liste_change(run_app):
    fake, app = run_app(scenario('composer'), '--session', 'ses_a')
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    before = len(fake.requests('GET', '/api/model'))
    app.emit('model.updated', {})
    wait_until(lambda: len(fake.requests('GET', '/api/model')) > before, 5, 'liste relue')
    time.sleep(0.5)
    app.find('toggle button', 'fake/other-model')


def test_session_modifiee_ailleurs_suivie(run_app):
    fake, app = run_app(scenario('composer'), '--session', 'ses_a')
    app.find('toggle button', 'fake/fake-model')
    fake.post('/api/session/ses_a/model', {'model': {'id': 'other-model', 'providerID': 'fake'}})
    app.find('toggle button', 'fake/other-model')


def test_modele_choisi_envoye_puis_change_ailleurs(run_app):
    """Après un envoi, un changement fait dans la console est suivi, pas annulé par l'ancien choix."""
    fake, app = run_app(scenario('composer'), '--session', 'ses_a')
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    app.type_in_composer('Un')
    prompt_body(fake)
    app.text_visible('Réponse simulée : Un')
    app.find('toggle button', 'fake/other-model')
    fake.post('/api/session/ses_a/model', {'model': {'id': 'fake-model', 'providerID': 'fake'}})
    app.find('toggle button', 'fake/fake-model')


def test_choix_non_envoye_garde_quand_la_session_change_d_etat(run_app):
    fake, app = run_app(scenario('composer'), '--session', 'ses_a')
    app.click('toggle button', 'fake/fake-model')
    app.choose('fake/other-model')
    # l'agent travaille puis finit ; la session est renommée ; son agent change dans la console
    app.emit('session.execution.started', {'sessionID': 'ses_a'})
    time.sleep(0.6)
    app.emit('session.execution.succeeded', {'sessionID': 'ses_a'})
    time.sleep(0.6)
    app.emit('session.renamed', {'sessionID': 'ses_a', 'title': 'Autre titre'})
    fake.post('/api/session/ses_a/agent', {'agent': 'plan'})
    app.find('toggle button', 'plan')
    time.sleep(0.5)
    app.find('toggle button', 'fake/other-model')


def test_niveau_par_defaut_garde_apres_l_envoi(run_app):
    """Agent configuré en « high » : « Par défaut » choisi pour la session n'est pas remplacé."""
    d = scenario('composer')
    d['agents'] = [{'id': 'build', 'name': 'build', 'mode': 'primary', 'hidden': False, 'permissions': [], 'request': {}, 'model': {'id': 'fake-model', 'providerID': 'fake', 'variant': 'high'}}]
    next(s for s in d['sessions'] if s['id'] == 'ses_a')['model'] = {'id': 'fake-model', 'providerID': 'fake', 'variant': 'high'}
    fake, app = run_app(d, '--session', 'ses_a')
    app.find('toggle button', 'high')
    time.sleep(1)
    app.click('toggle button', 'high')
    app.choose('Par défaut')
    app.type_in_composer('Un')
    prompt_body(fake)
    app.text_visible('Réponse simulée : Un')
    time.sleep(1)
    app.find('toggle button', 'Par défaut')
    assert not app.has('toggle button', 'high')
