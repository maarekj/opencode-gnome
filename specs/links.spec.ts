// Détection des URL dans un texte brut.
import { findUrls } from '../src/shared/links.ts';

const urls = (text: string, bare = false): string[] => findUrls(text, { bare }).map((u) => u.url);

describe('findUrls', () => {
  it('ponctuation, parenthèses et guillemets autour', () => {
    expect(urls('(https://a.b/x), https://a.b/y. "https://a.b/z" \'https://a.b/t\'; [https://a.b/u]')).toEqual(['https://a.b/x', 'https://a.b/y', 'https://a.b/z', 'https://a.b/t', 'https://a.b/u']);
    expect(urls('https://fr.wikipedia.org/wiki/Port_(info)')).toEqual(['https://fr.wikipedia.org/wiki/Port_(info)']);
    expect(urls('{"url":"https://a.b/x\\n"}')).toEqual(['https://a.b/x']);
  });

  it('séquences ANSI, IPv6 et positions', () => {
    expect(urls('\u001B[36mhttps://a.b/x\u001B[0m http://[::1]:80/a')).toEqual(['https://a.b/x', 'http://[::1]:80/a']);
    expect(findUrls('é https://a.b !')).toEqual([{ start: 2, end: 13, url: 'https://a.b' }]);
  });

  it('variables du shell et schéma seul : pas de lien', () => {
    expect(urls('curl http://$HOTE/x http://localhost:${PORT}/ http://localhost:$PORT/x https://')).toEqual([]);
    expect(urls('localhost:3000$X', true)).toEqual([]);
    expect(urls('https://a.b/x?$filter=1')).toEqual(['https://a.b/x?$filter=1']);
  });

  it('`**` : gras en markdown, motif ailleurs', () => {
    expect(urls('https://a.b/**/x https://a.b/*')).toEqual(['https://a.b/**/x', 'https://a.b/*']);
    expect(findUrls('**https://a.b/x**', { markdown: true }).map((u) => u.url)).toEqual(['https://a.b/x']);
  });

  it('sans schéma : localhost, 127.0.0.1 et www seulement, sur demande', () => {
    const text = 'localhost:3000, 127.0.0.1:80/a www.example.com main.ts exemple.com localhost:abc www.x a@www.b.c';
    expect(urls(text)).toEqual([]);
    expect(urls(text, true)).toEqual(['http://localhost:3000', 'http://127.0.0.1:80/a', 'http://www.example.com']);
  });
});
