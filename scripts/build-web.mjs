// Сборка версии, работающей целиком в браузере (без сервера) — для статического хостинга.
// Бизнес-логика, SQL-запросы и интерфейс — те же файлы, что у серверной версии;
// подменяются только платформенные модули: node:sqlite → sql.js (WebAssembly),
// node:crypto → быстрый хеш, чтение файлов → содержимое, вшитое в бандл.
//
// Запуск: npm install && npm run build:web  →  папка dist/ (плоская, можно загрузить на любой хостинг)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const DIST = root('dist');

const SHIMS = {
  'node:sqlite': root('web/sqlite.js'),
  'node:crypto': root('web/crypto.js'),
};

const browserShims = {
  name: 'browser-shims',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => {
      if (SHIMS[args.path]) return { path: SHIMS[args.path] };
      return { errors: [{ text: `Модуль ${args.path} недоступен в браузерной сборке` }] };
    });
    // src/resources.js читает файлы с диска — в браузере его заменяет web/resources.js
    b.onResolve({ filter: /(^|\/)resources\.js$/ }, () => ({ path: root('web/resources.js') }));
  },
};

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

await build({
  entryPoints: [root('web/entry.js')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  loader: { '.sql': 'text', '.json': 'text' },
  plugins: [browserShims],
  outfile: `${DIST}/app.js`,
  logLevel: 'warning',
});

copyFileSync(root('node_modules/sql.js/dist/sql-wasm.js'), `${DIST}/sql-wasm.js`);
copyFileSync(root('node_modules/sql.js/dist/sql-wasm.wasm'), `${DIST}/sql-wasm.wasm`);
copyFileSync(root('public/styles.css'), `${DIST}/styles.css`);

const BANNER = `<div class="demo-banner">Демо-версия без сервера: та же бизнес-логика и те же SQL-запросы,
  что и в серверной версии, но SQLite работает прямо в браузере (WebAssembly). Изменения сохраняются
  только в этом браузере, «Интеграции → Сбросить к тестовым данным» возвращает исходные данные.</div>`;

let html = readFileSync(root('public/index.html'), 'utf8');
const replace = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html: не найден фрагмент ${from}`);
  html = html.replace(from, to);
};
replace('<link rel="stylesheet" href="/styles.css">', '<link rel="stylesheet" href="styles.css">');
replace('<script type="module" src="/app.js"></script>', '<script src="sql-wasm.js"></script>\n  <script src="app.js"></script>');
replace('<body>', `<body>\n  ${BANNER}`);
writeFileSync(`${DIST}/index.html`, html);

console.log('Готово: dist/ (index.html, app.js, styles.css, sql-wasm.js, sql-wasm.wasm)');
