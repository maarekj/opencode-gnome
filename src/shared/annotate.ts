// Prompt d'annotation d'un message de l'agent (#200) : passages cités et commentés.

export interface Annotation {
  readonly excerpt: string;
  readonly text: string;
}

/** Prompt envoyé à l'agent : chaque passage cité avec son commentaire, puis le commentaire général. */
export function annotatePrompt(annotations: readonly Annotation[], global: string): string {
  const parts: string[] = [];
  if (annotations.length > 0) {
    parts.push(`Annotations sur ton dernier message (${annotations.length} passage${annotations.length > 1 ? 's' : ''} commenté${annotations.length > 1 ? 's' : ''}) :`);
    annotations.forEach((a, i) => {
      const quoted = a.excerpt
        .trim()
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
      parts.push(`${i + 1}.\n${quoted}\n\n${a.text}`);
    });
  }
  if (global.trim() !== '') parts.push(annotations.length > 0 ? `Commentaire général : ${global.trim()}` : global.trim());
  parts.push('Prends en compte chaque annotation (modifie ton plan ou le code si besoin), puis réponds point par point.');
  return parts.join('\n\n');
}
