// Замена src/resources.js для браузера: схема, SQL-запросы и тестовые данные вшиваются в бандл
// при сборке (esbuild, загрузчик 'text'), поэтому выполняются те же файлы, что и на сервере.
import schema from '../src/schema.sql';
import pnl from '../src/sql/pnl.sql';
import stock from '../src/sql/stock.sql';
import ledger from '../src/sql/ledger.sql';
import sales from '../src/sql/sales.sql';
import catalog from '../data/catalog.json';
import receipts from '../data/receipts.json';
import ozon from '../data/mock-api/ozon.json';
import wb from '../data/mock-api/wb.json';

const FILES = {
  'src/schema.sql': schema,
  'src/sql/pnl.sql': pnl,
  'src/sql/stock.sql': stock,
  'src/sql/ledger.sql': ledger,
  'src/sql/sales.sql': sales,
  'data/catalog.json': catalog,
  'data/receipts.json': receipts,
  'data/mock-api/ozon.json': ozon,
  'data/mock-api/wb.json': wb,
};

export function readResource(rel) {
  if (!(rel in FILES)) throw new Error(`Файл ${rel} не включён в браузерную сборку (web/resources.js)`);
  return FILES[rel];
}
