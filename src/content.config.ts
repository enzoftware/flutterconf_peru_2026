/**
 * Content collections: everything the organizing teams edit lives in src/content/*.json.
 * Each file is an array; `id` sets the display order (entries are sorted by id).
 * The schemas below validate every entry at build time, so a typo fails `npm run build`.
 */
import { defineCollection, type SchemaContext } from 'astro:content';
import { file, glob } from 'astro/loaders';
import { z } from 'astro/zod';

const link = z.string(); // absolute URL, "#anchor" or "" while it is not defined yet

/* Sponsor decks: one JSON file per sponsor in src/content/decks/. `slides` is an ordered list,
 * and `type` picks the layout (src/components/deck/). Titles are set in Monchila: "\n" breaks lines. */
const accentColor = z.enum(['yellow', 'green', 'red', 'sky', 'paper']);
const deckSlide = (image: SchemaContext['image']) => z.discriminatedUnion('type', [
  z.object({
    type: z.literal('cover'), kicker: z.string(), title: z.string(), subtitle: z.string(),
    ribbon: z.array(z.string()).min(1),
  }),
  z.object({
    type: z.literal('stats'), kicker: z.string(), title: z.string(), note: z.string().optional(),
    items: z.array(z.object({ value: z.string(), label: z.string(), color: accentColor })).min(1).max(3),
  }),
  z.object({
    type: z.literal('agenda'), kicker: z.string(), title: z.string(), note: z.string().optional(),
    slots: z.array(z.object({
      time: z.string().regex(/^\d{1,2}:\d{2}$/), label: z.string(), tag: z.string().optional(), highlight: z.boolean().default(false),
    })).min(2).max(7),
  }),
  z.object({
    type: z.literal('spotlight'), kicker: z.string(), title: z.string(), text: z.string(),
    badge: z.string().optional(), points: z.array(z.string()).min(1).max(4),
  }),
  z.object({
    type: z.literal('benefits'), kicker: z.string(), title: z.string(),
    items: z.array(z.string()).min(1).max(6),
    price: z.object({ label: z.string(), value: z.string(), note: z.string().optional() }).optional(),
  }),
  z.object({
    /* `photo` is a path relative to the deck JSON (e.g. "./images/bloom-tower.jpg"). Without it the slide shows a placeholder. */
    type: z.literal('venue'), kicker: z.string(), title: z.string(), address: z.array(z.string()).min(1).max(3),
    badge: z.string().optional(), photo: image().optional(), photoCredit: z.string().optional(),
  }),
  z.object({
    /* Shows everyone in the `organizers` collection. */
    type: z.literal('team'), kicker: z.string(), title: z.string(), text: z.string().optional(),
  }),
  z.object({
    type: z.literal('closing'), kicker: z.string(), title: z.string(), text: z.string(),
    contacts: z.array(z.object({ label: z.string(), value: z.string() })).max(3).default([]),
  }),
]);

export const collections = {
  /** Venue photo cards on the launch landing (`/`). `photo` is a path relative to this JSON file
   * (e.g. "./venue/terraza.jpg", put the file in src/content/venue/). Without it the card shows a placeholder. */
  venue: defineCollection({
    loader: file('src/content/venue.json'),
    schema: ({ image }) => z.object({ caption: z.string(), alt: z.string(), photo: image().optional() }),
  }),
  /** Big numbers under the hero (counted up when they appear). */
  stats: defineCollection({
    loader: file('src/content/stats.json'),
    schema: z.object({ value: z.number(), suffix: z.string(), label: z.string() }),
  }),
  /** "¿Qué vas a aprender?" cards. Team: Speakers. */
  topics: defineCollection({
    loader: file('src/content/topics.json'),
    schema: z.object({ title: z.string(), text: z.string() }),
  }),
  /** Confirmed speakers. Team: Speakers. Only add people who authorized the use of their name, photo and bio.
   * `photo` is a path relative to this JSON file (put it in src/content/speakers/); without it the card shows Dash.
   * `focus` is the CSS object-position of the face in the photo. `company` is optional for independent speakers.
   * `talk` is the title of the talk in src/content/agenda.json, or null while it is not announced.
   * `abstract` is the talk summary shown in its popover; blank lines split paragraphs. */
  speakers: defineCollection({
    loader: file('src/content/speakers.json'),
    schema: ({ image }) => z.object({
      name: z.string(), role: z.string(), company: z.string().optional(), badge: z.string().optional(),
      bio: z.string(), link: z.url(), photo: image().optional(), focus: z.string().optional(), talk: z.string().nullable(), abstract: z.string().optional(),
    }),
  }),
  /** Agenda slots, 9:00–15:00. `plenary` marks slots for everyone (no parallel rooms). Team: Speakers.
   * `speaker` is the exact `name` in speakers.json; the slot then opens that talk's summary. */
  agenda: defineCollection({
    loader: file('src/content/agenda.json'),
    schema: z.object({
      time: z.string().regex(/^\d{1,2}:\d{2}$/),
      items: z.array(z.object({ title: z.string(), meta: z.string(), speaker: z.string().optional() })).min(1),
      plenary: z.boolean(),
    }),
  }),
  /** Ticket types (prices in soles). Team: Logística y Sponsors. Only one should be `featured`. */
  tickets: defineCollection({
    loader: file('src/content/tickets.json'),
    schema: z.object({
      name: z.string(), price: z.number(), note: z.string(), includes: z.array(z.string()),
      featured: z.boolean(), badge: z.string().nullable(), url: link,
    }),
  }),
  /** In-page instructions for banks paid by service code instead of QR. */
  paymentInstructions: defineCollection({
    loader: file('src/content/paymentInstructions.json'),
    schema: z.object({
      title: z.string(),
      steps: z.array(z.object({ title: z.string(), text: z.string(), showAmount: z.boolean().default(false) })).min(3).max(7),
      sources: z.array(z.url()).min(1),
    }),
  }),
  /** Customer-facing copy after a confirmed payment. */
  paymentConfirmation: defineCollection({
    loader: file('src/content/paymentConfirmation.json'),
    schema: z.object({ title: z.string(), message: z.string(), note: z.string() }),
  }),
  /** Social networks. Team: Comunicaciones. */
  social: defineCollection({
    loader: file('src/content/social.json'),
    schema: z.object({ short: z.string().max(3), network: z.string(), handle: z.string(), description: z.string(), url: link }),
  }),
  /** Sample posts shown as polaroids. Team: Comunicaciones. */
  posts: defineCollection({
    loader: file('src/content/posts.json'),
    schema: z.object({ kicker: z.string(), text: z.string() }),
  }),
  /** Sponsor tiers. Empty `sponsors` shows "Tu logo aquí" placeholders. Team: Logística y Sponsors. */
  sponsorTiers: defineCollection({
    loader: file('src/content/sponsorTiers.json'),
    schema: z.object({
      name: z.string(), slots: z.number().int().min(1), logoHeight: z.number(),
      sponsors: z.array(z.object({ name: z.string(), logo: z.string(), url: link })),
    }),
  }),
  /**
   * Sponsor decks, one file per sponsor (the file name is the URL slug: /decks/<slug>/).
   * `publish: false` keeps a deck out of the production build; `npm run dev` always shows it.
   * Team: Logística y Sponsors.
   */
  decks: defineCollection({
    loader: glob({ pattern: '*.json', base: './src/content/decks' }),
    schema: ({ image }) => z.object({
      sponsor: z.object({ name: z.string(), logo: z.string().optional() }),
      title: z.string(),
      publish: z.boolean().default(false),
      /** Title look: "neon" (gradient + ink outline + orange ring) or "classic" (flat yellow, red shadow). */
      lettering: z.enum(['neon', 'classic']).default('neon'),
      slides: z.array(deckSlide(image)).min(1),
    }),
  }),
  /** Organizing team, shown on the deck "team" slide. `photo` is relative to this file (src/assets/organizers/). */
  organizers: defineCollection({
    loader: file('src/content/organizers.json'),
    schema: ({ image }) => z.object({ name: z.string(), role: z.string().optional(), photo: image() }),
  }),
  /** Frequently asked questions. Team: Logística y Sponsors. */
  faq: defineCollection({
    loader: file('src/content/faq.json'),
    schema: z.object({ question: z.string(), answer: z.string() }),
  }),
};
