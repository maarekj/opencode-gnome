// Minimal Markdown parser: blocks + inline styles as Pango markup. Pure (no GTK, no Node).

import { mapUrls } from './links.ts';

/** Alignement d'une colonne de tableau. */
export type Align = 'left' | 'center' | 'right';

export type Block =
  | { kind: 'paragraph'; markup: string }
  | { kind: 'heading'; level: number; markup: string }
  | { kind: 'item'; depth: number; bullet: string; markup: string }
  | { kind: 'quote'; markup: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; header: string[]; rows: string[][]; align: Align[] }
  | { kind: 'rule' };

/** Escapes text for Pango markup. */
export const escapeMarkup = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/** Private-use character marking protected code spans (must not be a NUL: GLib strings stop there). */
const MARK = '\uE000';

/** Private-use character marking protected links. */
const LINK_MARK = '\uE001';

/** Styles inline (gras, italique, barré) sur du texte déjà échappé. */
const styles = (s: string): string =>
  s
    .replaceAll(/\*\*(.+?)\*\*/gu, '<b>$1</b>')
    .replaceAll(/__(.+?)__/gu, '<b>$1</b>')
    .replaceAll(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/gu, '$1<i>$2</i>')
    .replaceAll(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/gu, '$1<i>$2</i>')
    .replaceAll(/~~(.+?)~~/gu, '<s>$1</s>');

/**
 * Inline markdown -> Pango markup. Code spans and links are protected by markers before styles
 * are applied: no `<i>` inside an href, no nested `<a>`. Crossed emphasis (`**a *b** c*`) can
 * still produce invalid markup: renderers must validate (Pango.parse_markup) and fall back.
 */
export function inline(src: string): string {
  const codes: string[] = [];
  const links: string[] = [];
  const protect = (html: string): string => {
    links.push(html);
    return `${LINK_MARK}${links.length - 1}${LINK_MARK}`;
  };
  /** Code protégé rendu tel qu'écrit, accents graves compris (adresse d'un lien). */
  const rawCode = (t: string): string => t.replaceAll(new RegExp(`${MARK}(\\d+)${MARK}`, 'gu'), (_m, i: string) => `\`${codes[Number(i)] ?? ''}\``);
  const anchor = (url: string, html: string): string => `<a href="${escapeMarkup(rawCode(url))}">${html}</a>`;
  /** Rétablit le code protégé ; `linked` : ses URL deviennent des liens. */
  const restoreCode = (html: string, linked: boolean): string =>
    html.replaceAll(new RegExp(`${MARK}(\\d+)${MARK}`, 'gu'), (_m, i: string) => {
      const code = codes[Number(i)] ?? '';
      return `<tt>${linked ? mapUrls(code, { bare: true }, escapeMarkup, (t, url) => anchor(url, escapeMarkup(t))) : escapeMarkup(code)}</tt>`;
    });
  let s = src.replaceAll(/`([^`]+)`/gu, (_m, code: string) => {
    codes.push(code);
    return `${MARK}${codes.length - 1}${MARK}`;
  });
  // texte du lien : styles et code autorisés, mais pas de lien automatique à l'intérieur
  s = s.replaceAll(/\[([^\]]+)\]\(([^)\s]+)\)/gu, (_m, text: string, url: string) => protect(anchor(url, restoreCode(styles(escapeMarkup(text)), false))));
  // <https://…> : les chevrons ne sont pas affichés
  s = s.replaceAll(/<(https?:\/\/[^\s<>]+)>/gu, (_m, url: string) => protect(anchor(url, escapeMarkup(rawCode(url)))));
  s = mapUrls(s, { bare: true, markdown: true }, (t) => t, (t, url) => protect(anchor(url, escapeMarkup(t))));
  s = styles(escapeMarkup(s));
  s = restoreCode(s, true);
  return s.replaceAll(new RegExp(`${LINK_MARK}(\\d+)${LINK_MARK}`, 'gu'), (_m, i: string) => links[Number(i)] ?? '');
}

/** Markup without tags, entities decoded (plain-text fallback). */
export const stripMarkup = (markup: string): string =>
  markup
    .replaceAll(/<[^>]+>/gu, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/u;
const LIST_START = /^\s*(?:[-*+]|\d+[.)])\s/u;

const rawCells = (row: string): string[] =>
  row.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((c) => c.trim());
const cells = (row: string): string[] => rawCells(row).map((c) => inline(c));

/**
 * Ligne de tirets (`|---|:-:|`). Sous l'en-tête : un tiret suffit, cellules vides tolérées
 * (`|---|---||`) ; ailleurs, au moins deux tirets partout (`| - |` est une donnée).
 */
function isSeparator(row: string, index: number): boolean {
  const all = rawCells(row);
  if (index !== 1) return all.every((c) => /^:?-{2,}:?$/u.test(c));
  return all.some((c) => c !== '') && all.every((c) => c === '' || /^:?-+:?$/u.test(c));
}

/** Alignement indiqué par une cellule de séparation : `:--` ou `--` gauche, `:-:` centre, `--:` droite. */
const alignOf = (cell: string): Align => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'left');

export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) blocks.push({ kind: 'paragraph', markup: inline(para.join('\n')) });
    para = [];
  };
  const at = (i: number): string => lines[i] ?? '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = at(i);
    let m: RegExpExecArray | null;
    if ((m = /^\s*(```|~~~)/u.exec(line)) !== null) {
      flush();
      const fence = m[1] ?? '```';
      const code: string[] = [];
      while (i + 1 < lines.length && !at(i + 1).trim().startsWith(fence)) {
        i += 1;
        code.push(at(i));
      }
      i += 1; // closing fence
      blocks.push({ kind: 'code', text: code.join('\n') });
    } else if (TABLE_ROW.test(line)) {
      flush();
      const rows = [line];
      while (i + 1 < lines.length && TABLE_ROW.test(at(i + 1))) {
        i += 1;
        rows.push(at(i));
      }
      const separator = rows.find((r, n) => isSeparator(r, n));
      const [header = [], ...body] = rows.filter((r, n) => !isSeparator(r, n)).map((r) => cells(r));
      blocks.push({ kind: 'table', header, rows: body, align: separator === undefined ? [] : rawCells(separator).map((c) => alignOf(c)) });
    } else if ((m = /^(#{1,6})\s+(.*)$/u.exec(line)) !== null) {
      flush();
      blocks.push({ kind: 'heading', level: (m[1] ?? '#').length, markup: inline((m[2] ?? '').replace(/\s#+\s*$/u, '')) });
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
    } else if ((m = LIST_ITEM.exec(line)) !== null) {
      flush();
      const depth = Math.floor((m[1] ?? '').replaceAll('\t', '  ').length / 2);
      const marker = m[2] ?? '-';
      const check = m[3];
      let bullet = /\d/u.test(marker) ? marker : depth > 0 ? '◦' : '•';
      if (check !== undefined) bullet = /x/iu.test(check) ? '☑' : '☐';
      let content = m[4] ?? '';
      // continuation lines of the same item
      while (i + 1 < lines.length && /^\s{2,}\S/u.test(at(i + 1)) && !LIST_START.test(at(i + 1))) {
        i += 1;
        content += ` ${at(i).trim()}`;
      }
      blocks.push({ kind: 'item', depth, bullet, markup: inline(content) });
    } else if ((m = /^\s*>\s?(.*)$/u.exec(line)) !== null) {
      flush();
      const quote = [m[1] ?? ''];
      while (i + 1 < lines.length && /^\s*>/u.test(at(i + 1))) {
        i += 1;
        quote.push(at(i).replace(/^\s*>\s?/u, ''));
      }
      blocks.push({ kind: 'quote', markup: inline(quote.join(' ')) });
    } else if (line.trim() === '') {
      flush();
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}
