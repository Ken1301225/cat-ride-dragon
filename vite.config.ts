import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'node:path';

const CORE_KATEX_FONTS = new Set([
  'KaTeX_Main-Regular',
  'KaTeX_Main-Bold',
  'KaTeX_Main-Italic',
  'KaTeX_Math-Italic',
  'KaTeX_AMS-Regular',
  'KaTeX_Size1-Regular',
  'KaTeX_Size2-Regular',
]);

/**
 * Strip legacy .woff/.ttf fallbacks and rare decorative KaTeX fonts (Fraktur, Script,
 * Caligraphic, SansSerif, Typewriter, BoldItalic, Size3/4) so the single-file UI stays
 * fast to transfer and decode while preserving crisp math typography.
 */
function katexCoreFontsOnly(): Plugin {
  return {
    name: 'katex-core-fonts-only',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('katex') || !id.endsWith('.css')) return null;
      const strippedFaces = code.replace(/@font-face\{[^}]+\}/g, (block) => {
        const match = block.match(/url\(fonts\/([^.)]+)\.woff2\)/);
        if (!match?.[1] || !CORE_KATEX_FONTS.has(match[1])) {
          return '';
        }
        return block.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '');
      });
      return strippedFaces;
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/ui'),
  plugins: [katexCoreFontsOnly(), react(), viteSingleFile()],
  build: {
    target: 'es2022',
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'src/ui/app.html'),
    },
  },
});
