// Bandeau des tâches de fond : résumé d'une commande et sortie nettoyée.
import { cleanOutput, clipLines, commandSummary, endLabel, lastLines, shellPlace, subagentTitle, wrapLines } from '../src/shared/backgroundtasks.ts';

describe('tâches de fond', () => {
  it('résumé : partie utile de la commande', () => {
    expect(commandSummary('cd /a/b && devenv shell -- pnpm e2e -k "x or y" 2>&1 | grep -E "passed" | tail -3')).toBe('pnpm e2e -k "x or y"');
    expect(commandSummary('export A=1; B=2; pnpm check; echo fini')).toBe('pnpm check …');
    expect(commandSummary('# essai\nsleep 5')).toBe('sleep 5');
    expect(commandSummary('cd /a')).toBe('cd /a');
    expect(commandSummary('echo "ouvert\nsuite')).toBe('echo "ouvert');
  });

  it('sortie : séquences ANSI retirées, progression réduite à son dernier état', () => {
    expect(cleanOutput('\u001B[32mok\u001B[0m\r\n10 %\r50 %\r100 %\nfin\u0007')).toBe('ok\n100 %\nfin');
    expect(cleanOutput('\u001B]0;titre\u0007a\tb')).toBe('a\tb');
    expect(cleanOutput('en cours\r')).toBe('en cours');
    expect(lastLines('a\nb\nc\n\n', 2)).toBe('b\nc');
  });

  it('très longue ligne : pas de temps quadratique', () => {
    const line = 'x'.repeat(400_000);
    const start = Date.now();
    expect(cleanOutput(line).length).toBe(400_000);
    expect(cleanOutput(`a\r${line}\r`).length).toBe(400_000);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(clipLines('abcdef\nab', 3)).toBe('abc…\nab');
    expect(wrapLines('abcdefg\nab', 3)).toBe('abc\ndef\ng\nab');
  });

  it('premier plan ou arrière-plan, selon l’appel d’outil', () => {
    expect(shellPlace({ status: 'running', output: '' })).toBe('waited');
    expect(shellPlace({ status: 'completed', output: 'ok' })).toBe('foreground');
    expect(shellPlace({ status: 'completed', output: 'Command moved to the background (shell ID: x).' })).toBe('background');
    expect(shellPlace()).toBeNull();
  });

  it('libellés', () => {
    expect(endLabel('exited', 0)).toEqual({ ok: true, label: 'terminée' });
    expect(endLabel('exited', 3)).toEqual({ ok: false, label: 'échec (code 3)' });
    expect(endLabel('killed').label).toBe('arrêtée');
    expect(subagentTitle('Recherche (@general subagent)')).toBe('@general · Recherche');
    expect(subagentTitle('Autre')).toBe('Autre');
  });
});
