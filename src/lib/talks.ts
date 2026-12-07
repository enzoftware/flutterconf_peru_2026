/** Talk summaries: one popover per speaker with an abstract, opened from their card and from the agenda. */

/** Popover id for a speaker's talk ("Diego Velásquez" → "charla-diego-velasquez"). */
export const talkId = (speaker: string) =>
  'charla-' + speaker.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Abstract paragraphs, split on blank lines. */
export const paragraphs = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
