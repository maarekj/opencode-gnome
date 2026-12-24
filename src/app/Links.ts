// Liens des textes affichés : ouverture dans le navigateur, URL cliquables dans un Gtk.Label.
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import { esc } from '../shared/format.ts';
import { mapUrls } from '../shared/links.ts';
import { intercepted } from '../shared/sandbox.ts';

/** Liens « ouverts » en bac à sable (captures et tests). */
export const testLinks: string[] = [];

/** Ouvre une URL ; en test, elle est journalisée au lieu d'ouvrir le navigateur. */
export function openUrl(from: Gtk.Widget, url: string): void {
  if (intercepted('LIEN', url)) {
    testLinks.push(url);
    return;
  }
  const root = from.get_root();
  new Gtk.UriLauncher({ uri: url }).launch(root instanceof Gtk.Window ? root : null, null, null);
}

/** Texte brut -> markup où les URL complètes sont des liens (code, commandes, sorties d'outils). */
export const linkedMarkup = (text: string): string => mapUrls(text, {}, esc, (t, url) => `<a href="${esc(url)}">${esc(t)}</a>`);

/** Label de texte brut dont les URL sont cliquables (toujours sélectionnable et copiable tel quel). */
export function linkedLabel(text: string, props: Partial<Gtk.Label.ConstructorProps>): Gtk.Label {
  const label = new Gtk.Label({ selectable: true, xalign: 0, ...props, label: text });
  const markup = linkedMarkup(text);
  if (!markup.includes('<a ')) return label;
  try {
    // markup refusé (caractères de contrôle d'une sortie…) : le texte brut reste affiché
    Pango.parse_markup(markup.replaceAll(/<a [^>]*>/gu, '<span>').replaceAll('</a>', '</span>'), -1, '');
  } catch {
    return label;
  }
  label.set_markup(markup);
  label.connect('activate-link', (_l: Gtk.Label, url: string) => {
    openUrl(label, url);
    return true;
  });
  return label;
}
