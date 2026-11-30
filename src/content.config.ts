import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const projects = defineCollection({
  loader: glob({ pattern: '**/*.mdx', base: './src/content/projects' }),
  schema: z.object({
    type: z.enum(['build', 'research', 'field']),
    title: z.string(),
    indexTitle: z.string(),
    homeTileTitle: z.string().optional(),
    index: z.string(),
    accentColor: z.string(),
    typeLabel: z.string(),
    homeSubtitle: z.string(),
    byline: z.string().optional(),
    heroTile: z.object({
      size: z.enum(['large', 'medium', 'small']),
    }),
    specBar: z
      .array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      )
      .default([]),
    // false keeps the project page live but leaves it off the home tiles and the Projects list.
    listed: z.boolean().default(true),
    // true widens the page to the home page's width (for tile grids)
    wide: z.boolean().default(false),
    footerLine: z.string().optional(),
    externalLink: z
      .object({
        label: z.string(),
        href: z.string(),
      })
      .optional(),
  }),
});

export const collections = { projects };
