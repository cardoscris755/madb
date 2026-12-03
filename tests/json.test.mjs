// O JSON exportado precisa ser fiel: abrir de novo sem erro, sem perder nada, e gerar o mesmo SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const M = require('../madb-core.js');
const dir = path.dirname(fileURLToPath(import.meta.url));

function modeloRico() {
  const d = M.fromDDL(readFileSync(path.join(dir, 'ddl-exemplo.sql'), 'utf8'));
  const r = M.load(JSON.stringify(d.json));
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  const m = r.model;
  m.tables.forEach((t, i) => { t.x = -500 + i * 333; t.y = 1200 - i * 77; });
  m.shapes = [{ id: 'h1', kind: 'rect', x: -10, y: 20, w: 300, h: 200, text: 'Quadro', color: '#60a5fa' }, { id: 'h2', kind: 'text', x: 5, y: 6, w: 140, h: 24, text: 'Nota', color: '#e5e5e5' }];
  m.layouts = [{ name: 'L1', pos: { [m.tables[0].id]: { x: 1, y: 2 } } }];
  return m;
}

test('exportar e importar devolve exatamente o mesmo modelo', () => {
  const m = modeloRico();
  const json = M.exportJSON(m);
  const r = M.load(json);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(M.exportJSON(r.model), json, 'segunda exportação difere da primeira');
  assert.equal(M.toSQL(r.model), M.toSQL(m), 'o SQL mudou depois de exportar e importar');
  const o = JSON.parse(json);
  assert.equal(o.tables.length, m.tables.length);
  assert.deepEqual(o.tables.map((t) => [t.x, t.y]), m.tables.map((t) => [t.x, t.y]));
  assert.deepEqual(o.shapes, m.shapes);
  assert.deepEqual(o.layouts, m.layouts);
  for (const k of ['constraints', 'indexes', 'triggers', 'partition', 'partitions']) {
    assert.equal(o.tables.filter((t) => t[k]).length, m.tables.filter((t) => t[k] && (!Array.isArray(t[k]) || t[k].length)).length, k);
  }
});

test('enum fora do public sai com o schema no tipo da coluna, e todos os schemas entram na lista', () => {
  const m = M.loadObject({ version: 2, enums: [{ id: 'e1', schema: 'dominio', name: 'situacao', values: ['a', 'b'] }], tables: [
    { id: 't1', name: 'p', schema: 'cadastro', cols: [{ id: 't1c1', name: 'id', type: 'bigint', pk: true }, { id: 't1c2', name: 's', type: 'situacao' }, { id: 't1c3', name: 'ss', type: 'situacao[]' }] }] }).model;
  m.tables[0].cols[1].type = 'situacao'; m.tables[0].cols[2].type = 'situacao[]'; m.schemas = [];
  const o = JSON.parse(M.exportJSON(m));
  assert.equal(o.tables[0].cols[1].type, 'dominio.situacao');
  assert.equal(o.tables[0].cols[2].type, 'dominio.situacao[]');
  assert.deepEqual(o.schemas.map((s) => s.name).sort(), ['cadastro', 'dominio']);
  assert.equal(m.tables[0].cols[1].type, 'situacao', 'exportar não deve alterar o modelo em uso');
  assert.equal(M.load(JSON.stringify(o)).errors.length, 0);
});

test('identity em coluna que deixou de ser inteira não sai no JSON (senão o arquivo não abre)', () => {
  const m = M.loadObject({ version: 2, tables: [{ id: 't1', name: 'a', schema: 'public', cols: [{ id: 't1c1', name: 'id', type: 'bigint', pk: true, identity: 'ALWAYS' }] }] }).model;
  m.tables[0].cols[0].type = 'uuid';
  const json = M.exportJSON(m);
  assert.equal(JSON.parse(json).tables[0].cols[0].identity, undefined);
  assert.equal(M.load(json).errors.length, 0);
});

test('enum com o mesmo nome em dois schemas não é adivinhado', () => {
  const m = M.loadObject({ version: 2, enums: [{ id: 'e1', schema: 'a', name: 'st', values: ['x'] }, { id: 'e2', schema: 'b', name: 'st', values: ['y'] }], tables: [
    { id: 't1', name: 'p', schema: 'public', cols: [{ id: 't1c1', name: 'id', type: 'bigint', pk: true }, { id: 't1c2', name: 's', type: 'st' }] }] }).model;
  assert.equal(JSON.parse(M.exportJSON(m)).tables[0].cols[1].type, 'st');
});
