// Détection des URL dans un texte brut (messages, blocs de code, sorties d'outils). Pur (ni GTK ni GLib).

export interface FoundUrl {
  /** position dans le texte (unités UTF-16, comme `slice`) */
  readonly start: number;
  readonly end: number;
  /** adresse à ouvrir (schéma ajouté si besoin) */
  readonly url: string;
}

// ni espace, ni contrôle (séquences ANSI), ni guillemet, chevron, accent grave, barre (oblique
// inverse ou verticale), ni caractère privé (repères du rendu markdown)
const CHAR = String.raw`[^\s\p{Cc}\p{Co}<>"«»“”\x60\\|]`;
// précédée d'une lettre : pas une adresse, sauf la fin d'une séquence de couleur (`ESC[36m`)
const FULL = String.raw`(?:(?<![\p{L}\p{N}])|(?<=\x1B\[[\d;]*m))https?://[\p{L}\p{N}\[]${CHAR}*`;
// sans schéma : formes sans ambiguïté seulement (« main.ts » n'est pas une adresse)
const REST = String.raw`(?:[/?#]${CHAR}*)?`;
const LOCAL = String.raw`(?<![\p{L}\p{N}_./:@-])(?:localhost|127\.0\.0\.1):\d{2,5}(?![\p{L}\p{N}_$])${REST}`;
const WWW = String.raw`(?<![\p{L}\p{N}_./:@-])www(?:\.[\p{L}\p{N}-]+){2,}(?::\d{2,5})?${REST}`;

export interface UrlOptions {
  /** aussi `localhost:port`, `127.0.0.1:port` et `www.…` sans schéma */
  readonly bare?: boolean;
  /** texte markdown : `**` ferme du gras (ailleurs, il fait partie de l'adresse : `https://a.b/**`) */
  readonly markdown?: boolean;
}

const PAIRS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };
const count = (s: string, c: string): number => s.split(c).length - 1;

/** Retire de la fin ce qui appartient à la phrase ou au markdown (point, parenthèse fermante, `**`…). */
function trimEnd(raw: string, before: string, markdown: boolean): string {
  let s = raw;
  const bold = markdown ? s.indexOf('**') : -1;
  if (bold !== -1) s = s.slice(0, bold);
  // 'https://…' : l'apostrophe ouvrante ferme l'adresse ; ailleurs elle peut en faire partie
  const quote = before === "'" ? s.indexOf("'") : -1;
  if (quote !== -1) s = s.slice(0, quote);
  for (;;) {
    const last = s.at(-1) ?? '';
    const open = PAIRS[last];
    const drop = open === undefined ? /[.,;:!?…'’]/u.test(last) || (markdown && last === '*') || (/[_~]/u.test(last) && before === last) : count(s, last) > count(s, open);
    if (last === '' || !drop) return s;
    s = s.slice(0, -1);
  }
}

/** URL d'un texte brut. */
export function findUrls(text: string, { bare = false, markdown = false }: UrlOptions = {}): FoundUrl[] {
  const out: FoundUrl[] = [];
  for (const m of text.matchAll(new RegExp(bare ? `${FULL}|${LOCAL}|${WWW}` : FULL, 'giu'))) {
    // adresse à compléter par le shell (`http://localhost:$PORT`, `https://a.b/${ID}`) : pas un lien ;
    // un `$` simple reste permis après l'hôte (`?$filter=…`)
    if (m[0].includes('${') || /^(?:https?:\/\/)?[^/?#]*\$/iu.test(m[0])) continue;
    const found = trimEnd(m[0], text[m.index - 1] ?? '', markdown);
    out.push({ start: m.index, end: m.index + found.length, url: /^https?:/iu.test(found) ? found : `http://${found}` });
  }
  return out;
}

/** Texte -> markup : `link` pour chaque URL, `plain` pour le reste (l'un et l'autre échappent). */
export function mapUrls(text: string, options: UrlOptions, plain: (s: string) => string, link: (text: string, url: string) => string): string {
  let out = '';
  let at = 0;
  for (const u of findUrls(text, options)) {
    out += plain(text.slice(at, u.start)) + link(text.slice(u.start, u.end), u.url);
    at = u.end;
  }
  return out + plain(text.slice(at));
}
