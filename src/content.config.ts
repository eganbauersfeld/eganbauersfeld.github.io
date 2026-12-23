import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const projects = defineCollection({
  loader: glob({ pattern: '**/*.mdx', base: './src/content/projects' }),
  schema: z.object({
    type: z.enum(['build', 'research', 'field']),
    title: z.string(),
    indexTitle: z.string(),
    // Projects with a homeDescription get a card on the home page.
    homeTitle: z.string().optional(),
    homeDescription: z.string().optional(),
    // Sort position in the lists. Not shown on the site.
    order: z.number(),
    accentColor: z.string(),
    typeLabel: z.string(),
    byline: z.string().optional(),
    specBar: z
      .array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      )
      .default([]),
    // false keeps the project page live but leaves it off the Projects list.
    listed: z.boolean().default(true),
    // true widens the page to the home page's width (for tile grids)
    wide: z.boolean().default(false),
    externalLink: z
      .object({
        label: z.string(),
        href: z.string(),
      })
      .optional(),
  }),
});

export const collections = { projects };
