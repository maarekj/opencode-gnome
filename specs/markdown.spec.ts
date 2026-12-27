// Analyse markdown → blocs et balisage Pango.
import { escapeMarkup, inline, parseMarkdown } from '../src/shared/markdown.ts';

const a = (url: string, text = url): string => `<a href="${url}">${text}</a>`;

const table = (text: string): unknown => parseMarkdown(text)[0];

describe('markdown', () => {
  it('échappe le balisage Pango', () => {
    expect(escapeMarkup('a < b & "c"')).toBe('a &lt; b &amp; &quot;c&quot;');
  });

  it('styles en ligne', () => {
    expect(inline('**gras** et *italique*')).toContain('<b>gras</b>');
    expect(inline('**gras** et *italique*')).toContain('<i>italique</i>');
  });

  it('URL cliquables : nue, gras, guillemets, chevrons, code, sans schéma', () => {
    expect(inline('voir https://a.b/x.')).toBe(`voir ${a('https://a.b/x')}.`);
    expect(inline('**https://a.b/x**')).toBe(`<b>${a('https://a.b/x')}</b>`);
    expect(inline('"https://a.b/x"')).toBe(`&quot;${a('https://a.b/x')}&quot;`);
    expect(inline('<https://a.b/x>')).toBe(a('https://a.b/x'));
    expect(inline('`https://a.b/x?a=1&b=2`')).toBe(`<tt>${a('https://a.b/x?a=1&amp;b=2')}</tt>`);
    expect(inline('`curl localhost:3000/x`')).toBe(`<tt>curl ${a('http://localhost:3000/x', 'localhost:3000/x')}</tt>`);
    expect(inline('https://x.com/__tests__/_a_ et _fin_')).toBe(`${a('https://x.com/__tests__/_a_')} et <i>fin</i>`);
  });

  it("accents graves dans l'adresse d'un lien", () => {
    expect(inline('[a](https://x/`c`)')).toBe(a('https://x/`c`', 'a'));
    expect(inline('<https://x/`c`>')).toBe(a('https://x/`c`'));
    expect(inline('`https://a.b/**/x`')).toBe(`<tt>${a('https://a.b/**/x')}</tt>`);
  });

  it('pas de lien dans un lien', () => {
    expect(inline('[`https://a.b`](https://c.d)')).toBe('<a href="https://c.d"><tt>https://a.b</tt></a>');
    expect(inline('[voir https://a.b](https://c.d)')).toBe('<a href="https://c.d">voir https://a.b</a>');
  });

  it('tableau : alignement des colonnes', () => {
    expect(table('| a | b | c | d |\n|:---|:---:|---:|---|\n| 1 | 2 | 3 | 4 |')).toEqual({ kind: 'table', header: ['a', 'b', 'c', 'd'], rows: [['1', '2', '3', '4']], align: ['left', 'center', 'right', 'left'] });
    // un seul tiret, espaces, moins de colonnes que l'en-tête
    expect(table('| a | b | c |\n| :-: | -: |\n| 1 | 2 | 3 |')).toEqual({ kind: 'table', header: ['a', 'b', 'c'], rows: [['1', '2', '3']], align: ['center', 'right'] });
    // séparation mal formée (barre en trop, cellule vide) : tolérée ; ligne vide : donnée
    expect(table('| a | b |\n|---|--:||\n| 1 | 2 |')).toEqual({ kind: 'table', header: ['a', 'b'], rows: [['1', '2']], align: ['left', 'right', 'left'] });
    expect(table('| a | b |\n| | |')).toEqual({ kind: 'table', header: ['a', 'b'], rows: [['', '']], align: [] });
    // sans séparation (tableau en cours d'écriture) ; tirets dans les données gardés
    expect(table('| a | b |')).toEqual({ kind: 'table', header: ['a', 'b'], rows: [], align: [] });
    expect(table('| a | b |\n|---|---|\n| - | - |\n| --x | y |')).toEqual({ kind: 'table', header: ['a', 'b'], rows: [['-', '-'], ['--x', 'y']], align: ['left', 'left'] });
  });

  it('découpe en blocs : titre, liste, code', () => {
    const blocks = parseMarkdown('# Titre\n\n- un\n- deux\n\n```\ncode\n```');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'item', 'item', 'code']);
    expect(blocks[3]).toEqual({ kind: 'code', text: 'code' });
  });
});
