// Prompt d'annotation d'un message (#200).
import { annotatePrompt } from '../src/shared/annotate.ts';

describe('annotatePrompt', () => {
  it('cite chaque passage et numérote les annotations', () => {
    const p = annotatePrompt(
      [
        { excerpt: 'ligne un\nligne deux', text: 'à revoir' },
        { excerpt: 'autre passage', text: 'ok mais détaille' },
      ],
      '',
    );
    expect(p).toContain('2 passages commentés');
    expect(p).toContain('1.\n> ligne un\n> ligne deux\n\nà revoir');
    expect(p).toContain('2.\n> autre passage\n\nok mais détaille');
    expect(p).toContain('réponds point par point');
  });

  it('commentaire général seul : envoyé tel quel, sans en-tête d\'annotations', () => {
    const p = annotatePrompt([], 'juste une remarque globale');
    expect(p).not.toContain('Annotations sur ton dernier message');
    expect(p).toContain('juste une remarque globale');
  });

  it('commentaire général en plus des annotations : préfixé', () => {
    const p = annotatePrompt([{ excerpt: 'x', text: 'y' }], 'vue d\'ensemble');
    expect(p).toContain('Commentaire général : vue d\'ensemble');
  });
});
