// Leitura de dump do MySQL/MariaDB. Rode com: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../madb-core.js');

const dump = fs.readFileSync(path.join(__dirname, 'mysql-exemplo.sql'), 'utf8');
const abrir = () => { const d = M.fromDDL(dump); return { d, r: M.loadObject(d.json) }; };
const tab = (r, n) => r.model.tables.find((t) => t.name === n);
const col = (t, n) => t.cols.find((c) => c.name === n);

test('MySQL: dump abre sem erros, com as 4 tabelas e nomes sem crase', () => {
  const { d, r } = abrir();
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.model.tables.map((t) => t.name), ['admins', 'negociacao_contempladas', 'links', 'sem_pk']);
  assert.ok(d.notes.some((n) => /reconhecido como MySQL/.test(n.message)));
  assert.ok(!JSON.stringify(r.model).includes('`'));
});

test('MySQL: tipos, AUTO_INCREMENT, enum e defaults são convertidos', () => {
  const { r } = abrir();
  const a = tab(r, 'admins'), n = tab(r, 'negociacao_contempladas');
  assert.equal(col(a, 'id').type, 'integer');
  assert.ok(col(a, 'id').pk && col(a, 'id').identity);
  assert.equal(col(a, 'ativo').type, 'boolean');
  assert.equal(col(a, 'ativo').def, 'true');
  assert.equal(col(a, 'updated_at').type, 'timestamp');
  assert.deepEqual(r.model.enums[0].values, ['admin', 'vendedor', 'gestor']);
  assert.equal(col(n, 'id').type, 'bigint');
  assert.equal(col(n, 'taxa').type, 'double precision');
  assert.equal(col(n, 'flag').type, 'boolean');
  assert.equal(col(n, 'flag').def, 'false');
  assert.equal(col(n, 'valor').type, 'numeric(14,2)');
});

test('MySQL: KEY vira índice, UNIQUE KEY vira único e comentário da tabela é lido', () => {
  const { r } = abrir();
  const a = tab(r, 'admins');
  assert.ok((a.indexes || []).some((i) => i.name === 'idx_nome'));
  assert.equal(a.cols.filter((c) => /^(KEY|UNIQUE|FULLTEXT)$/i.test(c.name)).length, 0);
  assert.equal(a.comment, 'Usuários do sistema');
});

test('MySQL legado: FK para coluna sem PK/UNIQUE e tabela sem PK são só avisos', () => {
  const { r } = abrir();
  assert.ok(col(tab(r, 'links'), 'codigo_juncao').ref, 'a relação lógica é mantida');
  assert.ok(r.warnings.some((w) => /não é PRIMARY KEY nem UNIQUE/.test(w.message)));
  assert.ok(r.warnings.some((w) => /sem_pk.*não tem chave primária/.test(w.message)));
});

test('PostgreSQL continua sendo lido pelo caminho antigo', () => {
  const d = M.fromDDL('CREATE TABLE public.a (id bigint PRIMARY KEY, nome text NOT NULL);');
  assert.ok(!d.notes.some((n) => /MySQL/.test(n.message)));
  assert.equal(M.loadObject(d.json).model.tables[0].cols.length, 2);
});
