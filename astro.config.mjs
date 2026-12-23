// @ts-check
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';

// https://astro.build/config
export default defineConfig({
  site: 'https://eganbauersfeld.github.io',
  integrations: [mdx()],
  // Media is now a section of About
  redirects: { '/media': '/about/#media' },
});
