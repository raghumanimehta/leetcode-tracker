import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localApiPlugin } from './server/apiPlugin';

export default defineConfig({
  plugins: [react(), localApiPlugin()],
});
