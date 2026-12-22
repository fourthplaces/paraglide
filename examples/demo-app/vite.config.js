import { defineConfig } from 'vite';
import { paraglideVite } from '@fourthplaces/paraglide/vite';

export default defineConfig({
  plugins: [
    // Transparent local loop: just run `npm run dev` — Paraglide auto-spawns
    // `paraglide dev` behind the scenes and dispatches incoming captures to your agent!
    paraglideVite({
      agent: 'node ./demo-agent.mjs',
    }),
  ],
});
