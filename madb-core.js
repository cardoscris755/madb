/*
 * MADB core — formato do modelo (v2), validação, geração de SQL PostgreSQL e Mermaid.
 * Sem DOM e sem dependências: o mesmo arquivo roda no site (<script>) e no MCP (require).
 *
 * Formato canônico (v2). Campos novos são opcionais; arquivos antigos continuam válidos.
 * Veja FORMATO.md para a documentação completa.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MADB = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FORMAT_VERSION = 2;
  var DEL_ACTIONS = ['NO ACTION', 'CASCADE', 'SET NULL', 'RESTRICT'];
  var TRIGGER_EVENTS = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];
  var TRIGGER_TIMING = ['BEFORE', 'AFTER', 'INSTEAD OF'];
  var PARTITION_METHODS = ['RANGE', 'LIST', 'HASH'];
  var INT_TYPES = ['smallint', 'integer', 'int', 'int2', 'int4', 'int8', 'bigint'];
  var RES = {};
  ('user order group table select column check default end from to limit offset primary references unique desc asc all analyse analyze both case cast create current_user distinct do else for grant having in into leading not null on only or placing some then trailing union using when where with')
    .split(' ').forEach(function (w) { RES[w] = 1; });

  /* ---------------- utilidades ---------------- */
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function str(v) { return v == null ? '' : String(v); }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function q(n) { return (/^[a-z_][a-z0-9_]*$/.test(n) && !RES[n]) ? n : '"' + String(n).replace(/"/g, '""') + '"'; }
  function qn(schema, name) { return (schema && schema !== 'public' ? q(schema) + '.' : '') + q(name); }
  function lit(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }
  function baseType(ty) {
    var l = String(ty).toLowerCase().trim();
    if (l === 'serial' || l === 'serial4') return 'integer';
    if (l === 'bigserial' || l === 'serial8') return 'bigint';
    if (l === 'smallserial' || l === 'serial2') return 'smallint';
    if (l === 'int' || l === 'int4') return 'integer';
    if (l === 'int8') return 'bigint';
    if (l === 'int2') return 'smallint';
    return l;
  }
  function stableStringify(v) {
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    if (isObj(v)) return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stableStringify(v[k]); }).join(',') + '}';
    return JSON.stringify(v);
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /* ---------------- JSON com localização de erro ---------------- */
  // Localiza o primeiro erro de sintaxe de um JSON (o JSON.parse nativo nem sempre informa a posição).
  function locateJSONError(text) {
    var i = 0, n = text.length;
    function fail(pos, msg) { throw { pos: pos, msg: msg }; }
    function ws() { while (i < n && ' \t\r\n'.indexOf(text[i]) >= 0) i++; }
    function string() {
      i++;
      while (i < n) {
        var c = text[i];
        if (c === '"') { i++; return; }
        if (c === '\\') { i += 2; continue; }
        if (c === '\n') fail(i, 'quebra de linha dentro de um texto entre aspas');
        i++;
      }
      fail(n, 'um texto entre aspas não foi fechado');
    }
    function number() {
      var re = /-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/y; re.lastIndex = i;
      var m = re.exec(text); if (!m) fail(i, 'número inválido'); i += m[0].length;
    }
    function value() {
      ws();
      if (i >= n) fail(i, 'o texto terminou antes do esperado; falta um valor');
      var c = text[i];
      if (c === '{') return obj();
      if (c === '[') return arr();
      if (c === '"') return string();
      if (c === '-' || (c >= '0' && c <= '9')) return number();
      var words = ['true', 'false', 'null'];
      for (var k = 0; k < words.length; k++) if (text.substr(i, words[k].length) === words[k]) { i += words[k].length; return; }
      fail(i, 'caractere inesperado "' + c + '"');
    }
    function obj() {
      i++; ws();
      if (text[i] === '}') { i++; return; }
      for (;;) {
        ws();
        if (text[i] === '}') fail(i, 'vírgula sobrando antes de "}"');
        if (text[i] !== '"') fail(i, 'esperava o nome de uma propriedade entre aspas');
        string(); ws();
        if (text[i] !== ':') fail(i, 'esperava ":" depois do nome da propriedade');
        i++; value(); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return; }
        fail(i, 'esperava "," ou "}" (talvez falte uma vírgula entre propriedades)');
      }
    }
    function arr() {
      i++; ws();
      if (text[i] === ']') { i++; return; }
      for (;;) {
        ws();
        if (text[i] === ']') fail(i, 'vírgula sobrando antes de "]"');
        value(); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return; }
        fail(i, 'esperava "," ou "]" (talvez falte uma vírgula entre itens)');
      }
    }
    try { value(); ws(); if (i < n) fail(i, 'há conteúdo depois do fim do JSON'); return null; }
    catch (e) { if (e && typeof e.pos === 'number') return e; throw e; }
  }
  function lineCol(text, pos) {
    var before = text.slice(0, pos);
    return { line: before.split('\n').length, column: pos - before.lastIndexOf('\n') };
  }
  function parseJSON(text) {
    text = String(text == null ? '' : text).replace(/^﻿/, '');
    if (!text.trim()) return { ok: false, error: { path: '(JSON)', message: 'O conteúdo está vazio.', line: 1, column: 1 } };
    try { return { ok: true, value: JSON.parse(text) }; }
    catch (e) {
      var loc = null; try { loc = locateJSONError(text); } catch (_) { loc = null; }
      if (loc) {
        var lc = lineCol(text, loc.pos);
        return { ok: false, error: { path: '(JSON)', message: 'JSON inválido na linha ' + lc.line + ', coluna ' + lc.column + ': ' + loc.msg + '.', line: lc.line, column: lc.column } };
      }
      return { ok: false, error: { path: '(JSON)', message: 'JSON inválido: ' + String(e && e.message || e), line: null, column: null } };
    }
  }

  /* ---------------- ids ---------------- */
  function maxSuffix(ids, re) {
    var max = 0;
    ids.forEach(function (id) { var m = String(id).match(re); if (m) max = Math.max(max, +m[1]); });
    return max;
  }
  // Gera um id novo e único. kind: table | col | constraint | index | trigger | partition | enum | function
  function newId(model, kind, table) {
    var P = { table: 't', enum: 'e', function: 'f' };
    var S = { col: 'c', constraint: 'k', index: 'i', trigger: 'g', partition: 'p' };
    var list, prefix, re;
    if (P[kind]) {
      prefix = P[kind];
      list = kind === 'table' ? model.tables : kind === 'enum' ? (model.enums || []) : (model.functions || []);
      re = new RegExp('^' + prefix + '(\\d+)$');
      return prefix + (maxSuffix(list.map(function (x) { return x.id; }), re) + 1);
    }
    var key = { col: 'cols', constraint: 'constraints', index: 'indexes', trigger: 'triggers', partition: 'partitions' }[kind];
    prefix = table.id + S[kind];
    re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)$');
    return prefix + (maxSuffix((table[key] || []).map(function (x) { return x.id; }), re) + 1);
  }

  /* ---------------- consulta ---------------- */
  function findTable(model, name, schema) {
    var hits = model.tables.filter(function (t) { return t.name === name && (!schema || t.schema === schema); });
    return hits.length === 1 || (hits.length > 1 && schema) ? hits[0] : (hits.length > 1 ? hits.filter(function (t) { return t.schema === 'public'; })[0] || hits[0] : null);
  }
  function tableById(model, id) { return model.tables.filter(function (t) { return t.id === id; })[0] || null; }
  function findCol(table, name) { return table ? table.cols.filter(function (c) { return c.name === name; })[0] || null : null; }
  function colById(table, id) { return table ? table.cols.filter(function (c) { return c.id === id; })[0] || null : null; }
  function tname(t) { return (t.schema && t.schema !== 'public' ? t.schema + '.' : '') + t.name; }

  /* ---------------- normalização / leitura ---------------- */
  var IDENT_RE = /\s+GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\s*$/i;

  function normalize(raw) {
    var errors = [], warnings = [], notes = [];
    function E(path, message) { errors.push({ path: path, message: message }); }
    function N(path, message) { notes.push({ path: path, message: message }); }
    if (!isObj(raw) || !Array.isArray(raw.tables)) {
      E('(raiz)', 'O JSON precisa ser um objeto com a chave "tables" (uma lista de tabelas).');
      return { model: null, errors: errors, warnings: warnings, notes: notes };
    }
    var legacy = false;
    var model = { version: FORMAT_VERSION, options: {}, schemas: [], enums: [], functions: [], tables: [] };

    /* opções */
    if (isObj(raw.options)) {
      if (raw.options.indexNaming != null) {
        if (raw.options.indexNaming === 'idx' || raw.options.indexNaming === 'ix') model.options.indexNaming = raw.options.indexNaming;
        else E('options.indexNaming', 'indexNaming deve ser "idx" ou "ix".');
      }
    }
    /* schemas */
    (Array.isArray(raw.schemas) ? raw.schemas : []).forEach(function (s, i) {
      var name = isObj(s) ? str(s.name) : str(s);
      if (!name) { E('schemas[' + i + ']', 'schema sem nome.'); return; }
      var o = { name: name }; if (isObj(s) && s.comment) o.comment = str(s.comment);
      model.schemas.push(o);
    });

    /* tabelas — passo 1: estrutura e ids */
    var used = {}, list = [];
    raw.tables.forEach(function (rt, i) {
      var p = 'tables[' + i + ']';
      if (!isObj(rt)) { E(p, 'cada tabela precisa ser um objeto.'); return; }
      var t = { id: null, name: str(rt.name), schema: str(rt.schema) || 'public', x: num(rt.x), y: num(rt.y), cols: [], _raw: rt, _i: i, _p: p };
      if (!t.name) E(p + '.name', 'a tabela na posição ' + i + ' não tem nome.');
      if (rt.comment) t.comment = str(rt.comment);
      if (typeof rt.id === 'string' && rt.id) {
        if (used[rt.id] != null) E(p + '.id', 'o id "' + rt.id + '" está duplicado (também em tables[' + used[rt.id] + ']).');
        else { used[rt.id] = i; t.id = rt.id; }
      }
      list.push(t);
    });
    var seq = 0;
    list.forEach(function (t) {
      if (!t.id) { do { seq++; } while (used['t' + seq] != null); t.id = 't' + seq; used[t.id] = t._i; legacy = legacy || !t._raw.id; }
    });

    /* tipos de MySQL (export legado) -> PostgreSQL; enum inline vira enum nomeado */
    var MYSQL_TYPES = { 'int unsigned': 'bigint', 'bigint unsigned': 'bigint', 'integer unsigned': 'bigint', 'int': 'integer', 'integer': 'integer',
      'mediumint': 'integer', 'mediumint unsigned': 'bigint', 'smallint unsigned': 'integer', 'tinyint unsigned': 'smallint', 'tinyint': 'smallint',
      'tinyint(1)': 'boolean', 'bool': 'boolean', 'boolean': 'boolean', 'datetime': 'timestamp', 'double': 'double precision', 'float': 'real',
      'longtext': 'text', 'mediumtext': 'text', 'tinytext': 'text', 'longblob': 'bytea', 'mediumblob': 'bytea', 'blob': 'bytea', 'tinyblob': 'bytea',
      'year': 'smallint' };
    var mysqlSeen = {};
    function mysqlType(raw, t, col, p) {
      var low = String(raw).trim().toLowerCase().replace(/\s+/g, ' ');
      var em = low.match(/^enum\s*\((.*)\)$/);
      if (em) {
        var vals = (String(raw).match(/'((?:[^']|'')*)'/g) || []).map(function (x) { return x.slice(1, -1).replace(/''/g, "'"); });
        var en = { id: null, schema: t.schema || 'public', name: t.name + '_' + col.name, values: vals };
        model.enums.push(en);
        if (!mysqlSeen.enum) N(p + '.type', 'Enum inline (MySQL) em ' + t.name + '.' + col.name + ' foi criado como enum "' + en.name + '" com os mesmos valores.');
        mysqlSeen.enum = 1;
        return en.schema === 'public' ? en.name : en.schema + '.' + en.name;
      }
      if (Object.prototype.hasOwnProperty.call(MYSQL_TYPES, low)) {
        if (!mysqlSeen[low] && MYSQL_TYPES[low] !== low) N(p + '.type', 'Tipo "' + raw + '" (MySQL) foi trocado por "' + MYSQL_TYPES[low] + '" (PostgreSQL). Vale para todas as colunas desse tipo.');
        mysqlSeen[low] = 1;
        return MYSQL_TYPES[low];
      }
      return String(raw).trim();
    }

    /* colunas */
    list.forEach(function (t) {
      var rc = Array.isArray(t._raw.cols) ? t._raw.cols : null;
      if (!rc) { E(t._p + '.cols', 'a tabela "' + t.name + '" precisa de uma lista "cols".'); return; }
      var usedC = {};
      rc.forEach(function (c, j) {
        var p = t._p + '.cols[' + j + ']';
        if (!isObj(c)) { E(p, 'cada coluna precisa ser um objeto.'); return; }
        var col = { id: null, name: str(c.name), type: str(c.type) || 'text', pk: !!c.pk, nn: !!c.nn || !!c.pk, uq: !!c.uq, def: c.def == null ? '' : str(c.def), ref: null, del: 'NO ACTION', _r: c.ref, _p: p };
        if (!col.name) E(p + '.name', 'coluna sem nome em "' + t.name + '" (posição ' + j + ').');
        if (c.del != null) {
          if (DEL_ACTIONS.indexOf(c.del) >= 0) col.del = c.del;
          else E(p + '.del', 'ON DELETE inválido "' + c.del + '" em ' + t.name + '.' + col.name + '. Use ' + DEL_ACTIONS.join(', ') + '.');
        }
        col.type = mysqlType(col.type, t, col, p);
        var identity = c.identity ? str(c.identity).toUpperCase().replace(/\s+/g, ' ') : null;
        var m = col.type.match(IDENT_RE);
        if (m) {
          col.type = col.type.replace(IDENT_RE, '').trim();
          identity = m[1].toUpperCase().replace(/\s+/g, ' ');
          N(p + '.type', 'A coluna ' + t.name + '.' + col.name + ' trazia "GENERATED … AS IDENTITY" dentro do tipo; movido para o campo "identity".');
        }
        if (identity) {
          if (identity === 'AUTO_INCREMENT' || identity === 'SERIAL') {
            N(p + '.identity', '"' + identity + '" (MySQL) em ' + t.name + '.' + col.name + ' foi tratado como identity BY DEFAULT (PostgreSQL).');
            identity = 'BY DEFAULT';
          }
          if (identity === 'ALWAYS' || identity === 'BY DEFAULT') col.identity = identity;
          else E(p + '.identity', 'identity inválido "' + identity + '" em ' + t.name + '.' + col.name + '. Use ALWAYS ou BY DEFAULT.');
        }
        if (c.generated) col.generated = str(c.generated);
        if (c.comment) col.comment = str(c.comment);
        if (typeof c.id === 'string' && c.id) {
          if (usedC[c.id]) E(p + '.id', 'o id de coluna "' + c.id + '" está duplicado na tabela "' + t.name + '".');
          else { usedC[c.id] = 1; col.id = c.id; }
        }
        t.cols.push(col);
      });
      var s = 0;
      t.cols.forEach(function (col) { if (!col.id) { do { s++; } while (usedC[t.id + 'c' + s]); col.id = t.id + 'c' + s; usedC[col.id] = 1; } });
    });

    /* resolvedores flexíveis (id, "schema.nome" ou nome) */
    var byId = {}, byKey = {}, byName = {};
    list.forEach(function (t) { byId[t.id] = t; byKey[t.schema + '.' + t.name] = t; (byName[t.name] = byName[t.name] || []).push(t); });
    function resolveTable(x) {
      if (x == null) return null;
      if (isObj(x)) { if (x.t != null) return resolveTable(x.t); if (x.table != null) return resolveTable(x.schema ? x.schema + '.' + x.table : x.table); return null; }
      x = str(x);
      if (byId[x]) return byId[x];
      if (byKey[x]) return byKey[x];
      if (byName[x] && byName[x].length === 1) return byName[x][0];
      if (byName[x]) { var pub = byName[x].filter(function (t) { return t.schema === 'public'; }); if (pub.length === 1) return pub[0]; }
      return null;
    }
    function resolveCol(t, x) {
      if (x == null || !t) return null;
      x = str(x);
      return t.cols.filter(function (c) { return c.id === x; })[0] || t.cols.filter(function (c) { return c.name === x; })[0] || null;
    }
    function resolveCols(t, arr, path, label) {
      var out = [];
      if (!Array.isArray(arr) || !arr.length) { E(path, label + ': informe a lista de colunas.'); return null; }
      for (var k = 0; k < arr.length; k++) {
        var c = resolveCol(t, isObj(arr[k]) ? (arr[k].c != null ? arr[k].c : arr[k].name) : arr[k]);
        if (!c) { E(path + '[' + k + ']', label + ': a coluna "' + str(isObj(arr[k]) ? arr[k].c : arr[k]) + '" não existe na tabela "' + t.name + '".'); return null; }
        out.push(c.id);
      }
      return out;
    }

    /* FK simples (coluna) */
    list.forEach(function (t) {
      t.cols.forEach(function (col) {
        var r = col._r; delete col._r;
        if (r == null) return;
        var p = col._p + '.ref';
        if (!isObj(r)) { E(p, 'ref de ' + t.name + '.' + col.name + ' precisa ser null ou um objeto {"t": id da tabela, "c": id da coluna}.'); return; }
        var legacyRef = r.t == null && r.table != null;
        if (legacyRef) legacy = true;
        var rt = resolveTable(r);
        if (!rt) {
          E(p, p + ' aponta para ' + (legacyRef ? 'a tabela "' + (r.schema ? r.schema + '.' : '') + r.table + '"' : 'a tabela "' + str(r.t) + '"') + ', que não existe (FK de ' + t.name + '.' + col.name + ').');
          return;
        }
        var rcol = resolveCol(rt, legacyRef ? r.col : r.c);
        if (!rcol) {
          E(p, p + ' aponta para ' + (legacyRef ? 'a coluna "' + str(r.col) + '"' : 'o id de coluna "' + str(r.c) + '"') + ', que não existe na tabela "' + rt.name + '" (FK de ' + t.name + '.' + col.name + ').');
          return;
        }
        col.ref = { t: rt.id, c: rcol.id };
      });
      delete t._p;
    });

    /* detalhes por tabela: constraints, índices, triggers, partição */
    list.forEach(function (t) {
      var raw = t._raw, p = 'tables[' + t._i + ']';
      var usedIds = {};
      function takeId(rawId, kind, path) {
        if (typeof rawId === 'string' && rawId) {
          if (usedIds[rawId]) { E(path + '.id', 'o id "' + rawId + '" está duplicado dentro da tabela "' + t.name + '".'); return null; }
          usedIds[rawId] = 1; return rawId;
        }
        return null;
      }
      function fill(arr, suffix) {
        var n = 0;
        arr.forEach(function (o) { if (!o.id) { do { n++; } while (usedIds[t.id + suffix + n]); o.id = t.id + suffix + n; usedIds[o.id] = 1; } });
      }
      t.cols.forEach(function (c) { usedIds[c.id] = 1; });

      /* constraints */
      var cons = [];
      (Array.isArray(raw.constraints) ? raw.constraints : []).forEach(function (rk, i) {
        var pp = p + '.constraints[' + i + ']';
        if (!isObj(rk)) { E(pp, 'a restrição precisa ser um objeto.'); return; }
        var kind = str(rk.kind).toLowerCase();
        var k = { id: takeId(rk.id, 'k', pp), name: str(rk.name), kind: kind };
        if (['check', 'unique', 'fk'].indexOf(kind) < 0) { E(pp + '.kind', 'tipo de restrição inválido "' + str(rk.kind) + '" em "' + t.name + '". Use check, unique ou fk.'); return; }
        if (kind === 'check') {
          if (!str(rk.expr).trim()) { E(pp + '.expr', 'CHECK' + (k.name ? ' "' + k.name + '"' : '') + ' em "' + t.name + '" está sem expressão.'); return; }
          k.expr = str(rk.expr);
        } else if (kind === 'unique') {
          var uc = resolveCols(t, rk.cols, pp + '.cols', 'UNIQUE' + (k.name ? ' "' + k.name + '"' : '') + ' em "' + t.name + '"'); if (!uc) return;
          k.cols = uc; if (rk.nullsNotDistinct) k.nullsNotDistinct = true;
        } else {
          var fc = resolveCols(t, rk.cols, pp + '.cols', 'FK' + (k.name ? ' "' + k.name + '"' : '') + ' em "' + t.name + '"'); if (!fc) return;
          var ref = rk.ref;
          if (!isObj(ref)) { E(pp + '.ref', 'FK composta em "' + t.name + '" precisa de "ref": {"t": id da tabela, "cols": [ids das colunas]}.'); return; }
          var rt = resolveTable(ref);
          if (!rt) { E(pp + '.ref.t', 'a FK "' + (k.name || fc.join(',')) + '" de "' + t.name + '" aponta para a tabela "' + str(ref.t != null ? ref.t : ref.table) + '", que não existe.'); return; }
          var rcs = resolveCols(rt, ref.cols, pp + '.ref.cols', 'FK "' + (k.name || fc.join(',')) + '" de "' + t.name + '" → "' + rt.name + '"'); if (!rcs) return;
          if (rcs.length !== fc.length) { E(pp, 'a FK de "' + t.name + '" tem ' + fc.length + ' coluna(s) locais e ' + rcs.length + ' referenciada(s); as quantidades precisam ser iguais.'); return; }
          k.cols = fc; k.ref = { t: rt.id, cols: rcs };
          if (rk.del != null) { if (DEL_ACTIONS.indexOf(rk.del) >= 0) k.del = rk.del; else { E(pp + '.del', 'ON DELETE inválido "' + rk.del + '" em "' + t.name + '".'); return; } }
          else k.del = 'NO ACTION';
        }
        cons.push(k);
      });
      fill(cons, 'k');
      if (cons.length) t.constraints = cons;

      /* índices */
      var idxs = [];
      (Array.isArray(raw.indexes) ? raw.indexes : []).forEach(function (ri, i) {
        var pp = p + '.indexes[' + i + ']';
        if (!isObj(ri)) { E(pp, 'o índice precisa ser um objeto.'); return; }
        var x = { id: takeId(ri.id, 'i', pp), name: str(ri.name), cols: [] };
        if (!x.name) { E(pp + '.name', 'índice sem nome em "' + t.name + '".'); return; }
        if (!Array.isArray(ri.cols) || !ri.cols.length) { E(pp + '.cols', 'o índice "' + x.name + '" não tem colunas.'); return; }
        var bad = false;
        ri.cols.forEach(function (ic, k) {
          if (bad) return;
          var item = isObj(ic) ? ic : { c: ic };
          var e = {};
          if (item.expr != null) { if (!str(item.expr).trim()) { E(pp + '.cols[' + k + ']', 'expressão vazia no índice "' + x.name + '".'); bad = true; return; } e.expr = str(item.expr); }
          else {
            var c = resolveCol(t, item.c != null ? item.c : item.name);
            if (!c) { E(pp + '.cols[' + k + ']', 'o índice "' + x.name + '" usa a coluna "' + str(item.c != null ? item.c : item.name) + '", que não existe na tabela "' + t.name + '".'); bad = true; return; }
            e.c = c.id;
          }
          if (item.order) { var o = str(item.order).toUpperCase(); if (o === 'ASC' || o === 'DESC') e.order = o; else { E(pp + '.cols[' + k + '].order', 'ordem inválida "' + item.order + '" (use ASC ou DESC).'); bad = true; return; } }
          if (item.nulls) { var nn = str(item.nulls).toUpperCase(); if (nn === 'FIRST' || nn === 'LAST') e.nulls = nn; else { E(pp + '.cols[' + k + '].nulls', 'NULLS inválido "' + item.nulls + '" (use FIRST ou LAST).'); bad = true; return; } }
          x.cols.push(e);
        });
        if (bad) return;
        if (ri.unique) x.unique = true;
        if (ri.where) x.where = str(ri.where);
        if (ri.nullsNotDistinct) x.nullsNotDistinct = true;
        if (ri.method) x.method = str(ri.method).toLowerCase();
        idxs.push(x);
      });
      fill(idxs, 'i');
      if (idxs.length) t.indexes = idxs;

      /* triggers */
      var trs = [];
      (Array.isArray(raw.triggers) ? raw.triggers : []).forEach(function (rt2, i) {
        var pp = p + '.triggers[' + i + ']';
        if (!isObj(rt2)) { E(pp, 'o trigger precisa ser um objeto.'); return; }
        var g = { id: takeId(rt2.id, 'g', pp), name: str(rt2.name), timing: str(rt2.timing).toUpperCase(), events: [], level: str(rt2.level || 'ROW').toUpperCase(), function: str(rt2.function) };
        if (!g.name) { E(pp + '.name', 'trigger sem nome em "' + t.name + '".'); return; }
        if (TRIGGER_TIMING.indexOf(g.timing) < 0) { E(pp + '.timing', 'momento inválido "' + str(rt2.timing) + '" no trigger "' + g.name + '". Use ' + TRIGGER_TIMING.join(', ') + '.'); return; }
        var evs = Array.isArray(rt2.events) ? rt2.events.map(function (e) { return str(e).toUpperCase(); }) : [];
        if (!evs.length || evs.some(function (e) { return TRIGGER_EVENTS.indexOf(e) < 0; })) { E(pp + '.events', 'eventos inválidos no trigger "' + g.name + '". Use ' + TRIGGER_EVENTS.join(', ') + '.'); return; }
        g.events = evs;
        if (g.level !== 'ROW' && g.level !== 'STATEMENT') { E(pp + '.level', 'level inválido "' + g.level + '" no trigger "' + g.name + '" (use ROW ou STATEMENT).'); return; }
        if (!g.function) { E(pp + '.function', 'o trigger "' + g.name + '" não informa a função.'); return; }
        if (rt2.when) g.when = str(rt2.when);
        trs.push(g);
      });
      fill(trs, 'g');
      if (trs.length) t.triggers = trs;

      /* partição */
      if (raw.partition != null) {
        var pp2 = p + '.partition', pr = raw.partition;
        if (!isObj(pr)) E(pp2, 'partition precisa ser um objeto {"by": "RANGE", "cols": [...]}.');
        else {
          var by = str(pr.by).toUpperCase();
          if (PARTITION_METHODS.indexOf(by) < 0) E(pp2 + '.by', 'método de partição inválido "' + str(pr.by) + '" em "' + t.name + '". Use ' + PARTITION_METHODS.join(', ') + '.');
          else { var pcs = resolveCols(t, pr.cols, pp2 + '.cols', 'partição de "' + t.name + '"'); if (pcs) t.partition = { by: by, cols: pcs }; }
        }
      }
      var parts = [];
      (Array.isArray(raw.partitions) ? raw.partitions : []).forEach(function (rp, i) {
        var pp = p + '.partitions[' + i + ']';
        if (!isObj(rp)) { E(pp, 'a partição precisa ser um objeto.'); return; }
        var o = { id: takeId(rp.id, 'p', pp), name: str(rp.name), bound: str(rp.bound) };
        if (rp.schema) o.schema = str(rp.schema);
        if (!o.name) { E(pp + '.name', 'partição sem nome em "' + t.name + '".'); return; }
        if (!o.bound.trim()) { E(pp + '.bound', 'a partição "' + o.name + '" não tem limite ("bound"), ex.: "FROM (\'2026-11-01\') TO (\'2026-12-01\')" ou "DEFAULT".'); return; }
        parts.push(o);
      });
      fill(parts, 'p');
      if (parts.length) t.partitions = parts;
      if (parts.length && !t.partition) E(p + '.partitions', 'a tabela "' + t.name + '" tem partições mas não define "partition" (método e colunas).');
    });

    /* formas (quadros e textos) do diagrama */
    model.shapes = (Array.isArray(raw.shapes) ? raw.shapes : []).filter(function (s) { return isObj(s) && (s.kind === 'rect' || s.kind === 'text') && isFinite(+s.x) && isFinite(+s.y); }).map(function (s, i) { return { id: typeof s.id === 'string' && s.id ? s.id : 'h' + (i + 1), kind: s.kind, x: +s.x, y: +s.y, w: +s.w || 240, h: +s.h || 160, text: String(s.text == null ? '' : s.text), color: String(s.color || '#facc15') }; });
    /* organizações salvas (posições das tabelas com nome) */
    model.layouts = (Array.isArray(raw.layouts) ? raw.layouts : []).filter(function (l) { return isObj(l) && typeof l.name === 'string' && isObj(l.pos); }).map(function (l) { return { name: String(l.name), pos: clone(l.pos) }; });
    /* enums */
    var usedE = {};
    (Array.isArray(raw.enums) ? raw.enums : []).forEach(function (re, i) {
      var p = 'enums[' + i + ']';
      if (!isObj(re)) { E(p, 'o enum precisa ser um objeto.'); return; }
      var e = { id: null, schema: str(re.schema) || 'public', name: str(re.name), values: Array.isArray(re.values) ? re.values.map(str) : [] };
      if (!e.name) { E(p + '.name', 'enum sem nome.'); return; }
      if (!e.values.length) { E(p + '.values', 'o enum "' + e.name + '" não tem valores.'); return; }
      if (re.comment) e.comment = str(re.comment);
      if (typeof re.id === 'string' && re.id) { if (usedE[re.id]) { E(p + '.id', 'o id de enum "' + re.id + '" está duplicado.'); return; } usedE[re.id] = 1; e.id = re.id; }
      model.enums.push(e);
    });
    var en = 0; model.enums.forEach(function (e) { if (!e.id) { do { en++; } while (usedE['e' + en]); e.id = 'e' + en; usedE[e.id] = 1; } });

    /* funções */
    var usedF = {};
    (Array.isArray(raw.functions) ? raw.functions : []).forEach(function (rf, i) {
      var p = 'functions[' + i + ']';
      if (!isObj(rf)) { E(p, 'a função precisa ser um objeto.'); return; }
      var f = { id: null, schema: str(rf.schema) || 'public', name: str(rf.name), sql: str(rf.sql) };
      if (!f.name) { E(p + '.name', 'função sem nome.'); return; }
      if (!f.sql.trim()) { E(p + '.sql', 'a função "' + f.name + '" está sem o campo "sql" (CREATE OR REPLACE FUNCTION …).'); return; }
      if (rf.comment) f.comment = str(rf.comment);
      if (typeof rf.id === 'string' && rf.id) { if (usedF[rf.id]) { E(p + '.id', 'o id de função "' + rf.id + '" está duplicado.'); return; } usedF[rf.id] = 1; f.id = rf.id; }
      model.functions.push(f);
    });
    var fn = 0; model.functions.forEach(function (f) { if (!f.id) { do { fn++; } while (usedF['f' + fn]); f.id = 'f' + fn; usedF[f.id] = 1; } });

    /* finalização */
    list.forEach(function (t) { delete t._raw; delete t._i; model.tables.push(t); });
    autoLayout(model, false);
    if (legacy) N('(raiz)', 'Formato antigo detectado (ids ou referências por nome). O modelo foi convertido para o formato v2.');
    repair(model).forEach(function (m) { N('(modelo)', 'Ajuste automático: ' + m + '.'); });
    return { model: model, errors: errors, warnings: warnings, notes: notes, legacy: legacy };
  }

  /* ---------------- layout ---------------- */
  function tableHeight(t) { return 34 + t.cols.length * 22 + 6; }
  function autoLayout(model, force) {
    var W = 230, gx = W + 90, y = 40, rowMax = 0, i = 0;
    model.tables.forEach(function (t) {
      var col = i % 3;
      if (force || t.x == null || t.y == null) { t.x = 40 + col * gx; t.y = y; }
      rowMax = Math.max(rowMax, tableHeight(t)); i++;
      if (col === 2) { y += rowMax + 50; rowMax = 0; }
    });
    return model;
  }

  /* ---------------- serialização canônica ---------------- */
  /* Conserta incoerências que deixariam o JSON ou o SQL errados. Devolve a lista do que mudou.
     - tipo de coluna que cita um enum sem o schema, quando o enum não está no public;
     - lista de schemas sem os schemas usados por tabelas, enums e funções;
     - (opts.identity) identity em coluna cujo tipo não é inteiro. */
  function repair(model, opts) {
    var msgs = [], enums = model.enums || [];
    (model.tables || []).forEach(function (t) {
      (t.cols || []).forEach(function (c) {
        var ty = String(c.type == null ? '' : c.type), arr = (ty.match(/(\[\])+$/) || [''])[0], base = ty.slice(0, ty.length - arr.length).trim();
        if (base && base.indexOf('.') < 0 && !enums.some(function (e) { return (e.schema || 'public') === 'public' && e.name === base; })) {
          var cand = enums.filter(function (e) { return e.name === base && (e.schema || 'public') !== 'public'; });
          if (cand.length === 1) { c.type = cand[0].schema + '.' + base + arr; msgs.push(t.name + '.' + c.name + ': tipo "' + ty + '" passou a "' + c.type + '" (o enum está no schema ' + cand[0].schema + ')'); }
        }
        if (opts && opts.identity && c.identity && INT_TYPES.indexOf(baseType(c.type)) < 0) {
          delete c.identity; msgs.push(t.name + '.' + c.name + ': identity removido, porque o tipo "' + c.type + '" não é inteiro');
        }
      });
    });
    var tem = {}; (model.schemas || []).forEach(function (x) { tem[x.name] = 1; });
    var falta = [];
    function usa(n) { n = n || 'public'; if (n !== 'public' && !tem[n]) { tem[n] = 1; falta.push(n); } }
    (model.tables || []).forEach(function (t) { usa(t.schema); });
    enums.forEach(function (e) { usa(e.schema); });
    (model.functions || []).forEach(function (x) { usa(x.schema); });
    if (falta.length) { model.schemas = (model.schemas || []).concat(falta.map(function (n) { return { name: n }; })); msgs.push('schemas acrescentados à lista: ' + falta.join(', ')); }
    return msgs;
  }
  function serialize(model) {
    var o = { version: FORMAT_VERSION };
    if (model.options && Object.keys(model.options).length) o.options = clone(model.options);
    if (model.schemas && model.schemas.length) o.schemas = clone(model.schemas);
    if (model.enums && model.enums.length) o.enums = clone(model.enums);
    if (model.functions && model.functions.length) o.functions = clone(model.functions);
    if (model.layouts && model.layouts.length) o.layouts = clone(model.layouts);
    if (model.shapes && model.shapes.length) o.shapes = clone(model.shapes);
    o.enums = o.enums || [];
    o.tables = model.tables.map(function (t) {
      var r = { id: t.id, name: t.name, schema: t.schema, x: t.x, y: t.y };
      if (t.comment) r.comment = t.comment;
      r.cols = t.cols.map(function (c) {
        var k = { id: c.id, name: c.name, type: c.type, pk: !!c.pk, nn: !!c.nn || !!c.pk, uq: !!c.uq, def: c.def || '', ref: c.ref ? { t: c.ref.t, c: c.ref.c } : null, del: c.del || 'NO ACTION' };
        if (c.identity) k.identity = c.identity;
        if (c.generated) k.generated = c.generated;
        if (c.comment) k.comment = c.comment;
        return k;
      });
      if (t.constraints && t.constraints.length) r.constraints = clone(t.constraints);
      if (t.indexes && t.indexes.length) r.indexes = clone(t.indexes);
      if (t.triggers && t.triggers.length) r.triggers = clone(t.triggers);
      if (t.partition) r.partition = clone(t.partition);
      if (t.partitions && t.partitions.length) r.partitions = clone(t.partitions);
      return r;
    });
    /* o que sai precisa abrir de novo sem erro e gerar SQL certo */
    var saida = { version: o.version };
    if (o.options) saida.options = o.options;
    repair(o, { identity: true });
    if (o.schemas && o.schemas.length) saida.schemas = o.schemas;
    if (o.enums.length) saida.enums = o.enums;
    if (o.functions) saida.functions = o.functions;
    if (o.layouts) saida.layouts = o.layouts;
    if (o.shapes) saida.shapes = o.shapes;
    saida.tables = o.tables;
    return saida;
  }
  function exportJSON(model) { return JSON.stringify(serialize(model), null, 2); }

  /* ---------------- validação semântica ---------------- */
  function hasUniqueOn(t, ids) {
    var key = ids.slice().sort().join('|');
    var pk = t.cols.filter(function (c) { return c.pk; }).map(function (c) { return c.id; });
    if (pk.length && pk.slice().sort().join('|') === key) return true;
    if (ids.length === 1) { var c = colById(t, ids[0]); if (c && c.uq) return true; }
    if ((t.constraints || []).some(function (k) { return k.kind === 'unique' && k.cols.slice().sort().join('|') === key; })) return true;
    return (t.indexes || []).some(function (x) {
      return x.unique && !x.where && x.cols.every(function (e) { return e.c; }) && x.cols.map(function (e) { return e.c; }).sort().join('|') === key;
    });
  }
  function fkList(model) {
    var out = [];
    model.tables.forEach(function (t) {
      t.cols.forEach(function (c) {
        if (!c.ref) return;
        var rt = tableById(model, c.ref.t), rc = colById(rt, c.ref.c);
        if (rt && rc) out.push({ table: t, cols: [c], refTable: rt, refCols: [rc], del: c.del, name: t.name + '_' + c.name + '_fkey', source: 'col' });
      });
      (t.constraints || []).forEach(function (k) {
        if (k.kind !== 'fk') return;
        var rt = tableById(model, k.ref.t); if (!rt) return;
        var lc = k.cols.map(function (id) { return colById(t, id); }), rcs = k.ref.cols.map(function (id) { return colById(rt, id); });
        if (lc.some(function (x) { return !x; }) || rcs.some(function (x) { return !x; })) return;
        out.push({ table: t, cols: lc, refTable: rt, refCols: rcs, del: k.del || 'NO ACTION', name: k.name || (t.name + '_' + lc.map(function (c) { return c.name; }).join('_') + '_fkey'), source: 'constraint', constraint: k });
      });
    });
    return out;
  }
  function validate(model) {
    var errors = [], warnings = [];
    function E(path, message) { errors.push({ path: path, message: message }); }
    function W(path, message) { warnings.push({ path: path, message: message }); }
    var keys = {}, enumKeys = {}, enumSet = {}, fnSet = {}, idxNames = {};
    model.enums.forEach(function (e, i) {
      var k = e.schema + '.' + e.name;
      if (enumKeys[k]) E('enums[' + i + ']', 'enum duplicado: ' + k + '.'); enumKeys[k] = 1;
      enumSet[k] = 1; if (e.schema === 'public') enumSet[e.name] = 1;
      var seen = {}; e.values.forEach(function (v) { if (seen[v]) E('enums[' + i + '].values', 'valor repetido "' + v + '" no enum ' + k + '.'); seen[v] = 1; if (!v.length) E('enums[' + i + '].values', 'valor vazio no enum ' + k + '.'); });
    });
    model.functions.forEach(function (f, i) {
      var k = f.schema + '.' + f.name; if (fnSet[k]) E('functions[' + i + ']', 'função duplicada: ' + k + '.'); fnSet[k] = 1; if (f.schema === 'public') fnSet[f.name] = 1;
    });
    model.tables.forEach(function (t, ti) {
      var p = 'tables[' + ti + ']', k = t.schema + '.' + t.name;
      if (keys[k]) E(p, 'tabela duplicada: ' + k + '.'); keys[k] = 1;
      if (!t.cols.length) W(p, 'a tabela "' + tname(t) + '" não tem colunas.');
      var pkCols = t.cols.filter(function (c) { return c.pk; });
      if (!pkCols.length) W(p, 'a tabela "' + tname(t) + '" não tem chave primária.');
      var cn = {};
      t.cols.forEach(function (c, ci) {
        var pc = p + '.cols[' + ci + ']', w = tname(t) + '.' + c.name;
        var lk = c.name.toLowerCase(); if (cn[lk]) E(pc, 'coluna duplicada "' + c.name + '" em "' + tname(t) + '".'); cn[lk] = 1;
        if (c.identity) {
          if (INT_TYPES.indexOf(baseType(c.type)) < 0) E(pc, w + ' usa identity, mas o tipo "' + c.type + '" não é inteiro (smallint, integer ou bigint).');
          if (c.def !== '') E(pc, w + ' tem identity e DEFAULT ao mesmo tempo; o PostgreSQL não permite.');
          if (c.generated) E(pc, w + ' tem identity e coluna gerada ao mesmo tempo.');
        }
        if (c.generated && c.def !== '') E(pc, w + ' é coluna gerada e tem DEFAULT; o PostgreSQL não permite.');
        if (c.ref && c.del === 'SET NULL' && (c.nn || c.pk)) W(pc, 'FK ' + w + ' usa ON DELETE SET NULL, mas a coluna é NOT NULL/PK.');
        if (/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/i.test(c.type) && !enumSet[c.type.toLowerCase()] && !enumSet[c.type]) W(pc, w + ' usa o tipo "' + c.type + '", que não está declarado em "enums". Se for um tipo existente no banco, ignore.');
      });
      /* constraints */
      var cnames = {};
      (t.constraints || []).forEach(function (kk, ki) {
        var pk2 = p + '.constraints[' + ki + ']';
        if (kk.name) { if (cnames[kk.name]) E(pk2, 'restrição duplicada "' + kk.name + '" na tabela "' + tname(t) + '".'); cnames[kk.name] = 1; }
        if (kk.kind === 'fk') {
          var rt = tableById(model, kk.ref.t);
          if (rt) {
            if (!hasUniqueOn(rt, kk.ref.cols)) W(pk2, 'a FK "' + (kk.name || '(sem nome)') + '" de "' + tname(t) + '" referencia (' + kk.ref.cols.map(function (id) { return colById(rt, id).name; }).join(', ') + ') em "' + tname(rt) + '", mas esse conjunto não é PRIMARY KEY nem UNIQUE; o PostgreSQL vai recusar.');
            kk.cols.forEach(function (id, n) {
              var a = colById(t, id), b = colById(rt, kk.ref.cols[n]);
              if (a && b && baseType(a.type) !== baseType(b.type)) W(pk2, 'FK composta ' + tname(t) + '.' + a.name + ' (' + a.type + ') difere do tipo de ' + tname(rt) + '.' + b.name + ' (' + b.type + ').');
            });
          }
        }
      });
      /* FK simples: destino precisa ser único */
      t.cols.forEach(function (c, ci) {
        if (!c.ref) return;
        var rt = tableById(model, c.ref.t), rc = colById(rt, c.ref.c); if (!rt || !rc) return;
        var pc = p + '.cols[' + ci + '].ref';
        if (!hasUniqueOn(rt, [rc.id])) W(pc, 'a FK ' + tname(t) + '.' + c.name + ' aponta para ' + tname(rt) + '.' + rc.name + ', que não é PRIMARY KEY nem UNIQUE; o PostgreSQL vai recusar este SQL (comum em banco legado MySQL).');
        if (baseType(rc.type) !== baseType(c.type)) W(pc, 'FK ' + tname(t) + '.' + c.name + ' (' + c.type + ') difere do tipo de ' + tname(rt) + '.' + rc.name + ' (' + rc.type + ').');
      });
      /* índices */
      (t.indexes || []).forEach(function (x, xi) {
        var px = p + '.indexes[' + xi + ']', ik = t.schema + '.' + x.name;
        if (idxNames[ik]) E(px, 'já existe outro índice chamado "' + x.name + '" no schema "' + t.schema + '" (nomes de índice são únicos por schema).'); idxNames[ik] = 1;
        if (x.nullsNotDistinct && !x.unique) E(px, 'o índice "' + x.name + '" usa NULLS NOT DISTINCT, que só vale para índices UNIQUE.');
        if (x.name.length > 63) W(px, 'o nome do índice "' + x.name + '" passa de 63 caracteres e será truncado pelo PostgreSQL.');
      });
      /* triggers */
      (t.triggers || []).forEach(function (g, gi) {
        var fk = g.function.replace(/\(.*$/, '');
        if (!fnSet[fk]) W(p + '.triggers[' + gi + ']', 'o trigger "' + g.name + '" chama ' + g.function + ', que não está em "functions". Se a função já existe no banco, ignore.');
        if (g.timing === 'INSTEAD OF' && g.level !== 'ROW') E(p + '.triggers[' + gi + ']', 'o trigger INSTEAD OF "' + g.name + '" precisa ser FOR EACH ROW.');
      });
      /* partição */
      if (t.partition) {
        var pcols = t.partition.cols;
        if (pkCols.length) {
          var miss = pcols.filter(function (id) { return !colById(t, id).pk; });
          if (miss.length) E(p + '.partition', 'a tabela particionada "' + tname(t) + '" tem PRIMARY KEY, e ela precisa incluir a coluna de partição (' + miss.map(function (id) { return colById(t, id).name; }).join(', ') + ').');
        }
        (t.constraints || []).forEach(function (kk) {
          if (kk.kind === 'unique') {
            var m2 = pcols.filter(function (id) { return kk.cols.indexOf(id) < 0; });
            if (m2.length) E(p + '.constraints', 'o UNIQUE "' + (kk.name || '') + '" da tabela particionada "' + tname(t) + '" precisa incluir a coluna de partição.');
          }
        });
      }
    });
    /* nomes de FK longos */
    fkList(model).forEach(function (f) { if (f.name.length > 63) W('tables', 'o nome gerado da FK "' + f.name + '" passa de 63 caracteres e será truncado pelo PostgreSQL. Dê um nome à restrição.'); });
    return { errors: errors, warnings: warnings };
  }

  /* ---------------- leitura completa a partir de texto ---------------- */
  function load(text) {
    var p = parseJSON(text);
    if (!p.ok) return { model: null, errors: [p.error], warnings: [], notes: [] };
    return loadObject(p.value);
  }
  function loadObject(obj) {
    var n = normalize(obj);
    if (!n.model) return n;
    var v = validate(n.model);
    return { model: n.model, errors: n.errors.concat(v.errors), warnings: n.warnings.concat(v.warnings), notes: n.notes, legacy: n.legacy };
  }

  /* ---------------- geração de SQL ---------------- */
  function indexNameFor(model, opts, t, cols) {
    var naming = (opts && opts.indexNaming) || (model.options && model.options.indexNaming) || 'idx';
    var names = cols.map(function (c) { return c.name; }).join('_');
    return naming === 'ix' ? 'ix_' + t.name + '__' + names : 'idx_' + t.name + '_' + names;
  }
  function boundSQL(b) {
    b = b.trim();
    if (/^default$/i.test(b)) return 'DEFAULT';
    if (/^for\s+values/i.test(b)) return b;
    return 'FOR VALUES ' + b;
  }
  function toSQL(model, opts) {
    opts = opts || {};
    var out = [];
    out.push('-- ' + (opts.header || 'Gerado por MADB'));
    out.push('-- PostgreSQL 15+', '');
    var schemas = [], seenS = {};
    function addSchema(s) { if (s && s !== 'public' && !seenS[s]) { seenS[s] = 1; schemas.push(s); } }
    (model.schemas || []).forEach(function (s) { addSchema(s.name); });
    model.enums.forEach(function (e) { addSchema(e.schema); });
    model.functions.forEach(function (f) { addSchema(f.schema); });
    model.tables.forEach(function (t) { addSchema(t.schema); (t.partitions || []).forEach(function (pp) { addSchema(pp.schema); }); });
    schemas.forEach(function (s) { out.push('CREATE SCHEMA IF NOT EXISTS ' + q(s) + ';'); });
    if (schemas.length) out.push('');
    if (model.enums.length) {
      out.push('-- Tipos (enums)');
      model.enums.forEach(function (e) { out.push('CREATE TYPE ' + qn(e.schema, e.name) + ' AS ENUM (' + e.values.map(lit).join(', ') + ');'); });
      out.push('');
    }
    if (model.functions.length) {
      out.push('-- Funções');
      model.functions.forEach(function (f) { var s = f.sql.trim(); out.push(/;\s*$/.test(s) ? s : s + ';'); out.push(''); });
    }
    /* tabelas */
    model.tables.forEach(function (t) {
      var pks = t.cols.filter(function (c) { return c.pk; });
      var lines = t.cols.map(function (c) {
        var l = '  ' + q(c.name) + ' ' + (c.type || 'text');
        if (c.identity) l += ' GENERATED ' + c.identity + ' AS IDENTITY';
        if (c.generated) l += ' GENERATED ALWAYS AS (' + c.generated + ') STORED';
        if (c.pk && pks.length === 1) l += ' PRIMARY KEY';
        else if (c.nn || c.pk) l += ' NOT NULL';
        if (c.uq && !(c.pk && pks.length === 1)) l += ' UNIQUE';
        if (c.def !== '' && !c.identity && !c.generated) l += ' DEFAULT ' + c.def;
        return l;
      });
      if (pks.length > 1) lines.push('  CONSTRAINT ' + q(t.name + '_pkey') + ' PRIMARY KEY (' + pks.map(function (c) { return q(c.name); }).join(', ') + ')');
      (t.constraints || []).forEach(function (k) {
        if (k.kind !== 'unique') return;
        lines.push('  ' + (k.name ? 'CONSTRAINT ' + q(k.name) + ' ' : '') + 'UNIQUE ' + (k.nullsNotDistinct ? 'NULLS NOT DISTINCT ' : '') + '(' + k.cols.map(function (id) { return q(colById(t, id).name); }).join(', ') + ')');
      });
      var head = 'CREATE TABLE ' + qn(t.schema, t.name) + ' (\n' + lines.join(',\n') + '\n)';
      if (t.partition) head += ' PARTITION BY ' + t.partition.by + ' (' + t.partition.cols.map(function (id) { return q(colById(t, id).name); }).join(', ') + ')';
      out.push(head + ';', '');
      (t.partitions || []).forEach(function (pp) {
        out.push('CREATE TABLE ' + qn(pp.schema || t.schema, pp.name) + ' PARTITION OF ' + qn(t.schema, t.name) + ' ' + boundSQL(pp.bound) + ';');
      });
      if ((t.partitions || []).length) out.push('');
    });
    /* FKs */
    var fks = fkList(model);
    if (fks.length) {
      out.push('-- Chaves estrangeiras');
      fks.forEach(function (f) {
        out.push('ALTER TABLE ' + qn(f.table.schema, f.table.name) + '\n  ADD CONSTRAINT ' + q(f.name) + ' FOREIGN KEY (' + f.cols.map(function (c) { return q(c.name); }).join(', ') + ')\n  REFERENCES ' + qn(f.refTable.schema, f.refTable.name) + ' (' + f.refCols.map(function (c) { return q(c.name); }).join(', ') + ')' + (f.del && f.del !== 'NO ACTION' ? ' ON DELETE ' + f.del : '') + ';', '');
      });
    }
    /* índices */
    var idx = [];
    model.tables.forEach(function (t) {
      (t.indexes || []).forEach(function (x) {
        var cols = x.cols.map(function (e) {
          var s = e.expr ? '(' + e.expr + ')' : q(colById(t, e.c).name);
          if (e.order) s += ' ' + e.order;
          if (e.nulls) s += ' NULLS ' + e.nulls;
          return s;
        }).join(', ');
        idx.push('CREATE ' + (x.unique ? 'UNIQUE ' : '') + 'INDEX ' + q(x.name) + ' ON ' + qn(t.schema, t.name) + (x.method && x.method !== 'btree' ? ' USING ' + x.method : '') + ' (' + cols + ')' + (x.nullsNotDistinct ? ' NULLS NOT DISTINCT' : '') + (x.where ? ' WHERE ' + x.where : '') + ';');
      });
    });
    if (opts.fkIndexes) {
      fks.forEach(function (f) {
        var ids = f.cols.map(function (c) { return c.id; });
        var covered = (f.table.indexes || []).some(function (x) { return x.cols.length >= ids.length && ids.every(function (id, n) { return x.cols[n] && x.cols[n].c === id; }); });
        if (!covered) idx.push('CREATE INDEX ' + q(indexNameFor(model, opts, f.table, f.cols)) + ' ON ' + qn(f.table.schema, f.table.name) + ' (' + f.cols.map(function (c) { return q(c.name); }).join(', ') + ');');
      });
    }
    if (idx.length) { out.push('-- Índices'); idx.forEach(function (s) { out.push(s); }); out.push(''); }
    /* checks */
    var chk = [];
    model.tables.forEach(function (t) {
      var n = 0;
      (t.constraints || []).forEach(function (k) {
        if (k.kind !== 'check') return; n++;
        chk.push('ALTER TABLE ' + qn(t.schema, t.name) + '\n  ADD CONSTRAINT ' + q(k.name || (t.name + '_check_' + n)) + ' CHECK (' + k.expr + ');');
      });
    });
    if (chk.length) { out.push('-- Restrições CHECK'); chk.forEach(function (s) { out.push(s, ''); }); }
    /* comentários */
    var com = [];
    (model.schemas || []).forEach(function (s) { if (s.comment) com.push('COMMENT ON SCHEMA ' + q(s.name) + ' IS ' + lit(s.comment) + ';'); });
    model.enums.forEach(function (e) { if (e.comment) com.push('COMMENT ON TYPE ' + qn(e.schema, e.name) + ' IS ' + lit(e.comment) + ';'); });
    model.tables.forEach(function (t) {
      if (t.comment) com.push('COMMENT ON TABLE ' + qn(t.schema, t.name) + ' IS ' + lit(t.comment) + ';');
      t.cols.forEach(function (c) { if (c.comment) com.push('COMMENT ON COLUMN ' + qn(t.schema, t.name) + '.' + q(c.name) + ' IS ' + lit(c.comment) + ';'); });
    });
    if (com.length) { out.push('-- Comentários'); com.forEach(function (s) { out.push(s); }); out.push(''); }
    /* triggers */
    var trg = [];
    model.tables.forEach(function (t) {
      (t.triggers || []).forEach(function (g) {
        trg.push('CREATE TRIGGER ' + q(g.name) + '\n  ' + g.timing + ' ' + g.events.join(' OR ') + ' ON ' + qn(t.schema, t.name) + '\n  FOR EACH ' + g.level + (g.when ? '\n  WHEN (' + g.when + ')' : '') + '\n  EXECUTE FUNCTION ' + (/\(/.test(g.function) ? g.function : g.function + '()') + ';');
      });
    });
    if (trg.length) { out.push('-- Triggers'); trg.forEach(function (s) { out.push(s, ''); }); }
    if (!model.tables.length) out.push('-- (nenhuma tabela definida)');
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }

  /* ---------------- Mermaid ---------------- */
  function toMermaid(model) {
    var nm = function (s) { return String(s).replace(/[^A-Za-z0-9_]/g, '_') || '_'; };
    var ty = function (s) { return String(s).replace(/\(.*?\)/g, '').replace(/\[\]/g, '_arr').replace(/\s+/g, '_') || 'text'; };
    var ent = function (t) { return nm(t.schema && t.schema !== 'public' ? t.schema + '_' + t.name : t.name); };
    var o = 'erDiagram\n';
    model.tables.forEach(function (t) {
      var fkCols = {};
      fkList(model).forEach(function (f) { if (f.table === t) f.cols.forEach(function (c) { fkCols[c.id] = 1; }); });
      o += '  ' + ent(t) + ' {\n';
      t.cols.forEach(function (c) {
        var k = [c.pk && 'PK', fkCols[c.id] && 'FK', c.uq && !c.pk && 'UK'].filter(Boolean).join(',');
        o += '    ' + ty(c.type) + ' ' + nm(c.name) + (k ? ' ' + k : '') + '\n';
      });
      o += '  }\n';
    });
    fkList(model).forEach(function (f) {
      var single = f.cols.length === 1;
      var notNull = f.cols.every(function (c) { return c.nn || c.pk; });
      var pks = f.table.cols.filter(function (c) { return c.pk; });
      var unique = single && (f.cols[0].uq || (f.cols[0].pk && pks.length === 1));
      o += '  ' + ent(f.refTable) + ' ' + (notNull ? '||' : '|o') + '--' + (unique ? 'o|' : 'o{') + ' ' + ent(f.table) + ' : "' + f.cols.map(function (c) { return c.name; }).join('_') + '"\n';
    });
    return o;
  }

  /* ---------------- resumo ---------------- */
  function summary(model) {
    var cols = 0, cons = 0, idx = 0, trg = 0, parts = 0;
    model.tables.forEach(function (t) { cols += t.cols.length; cons += (t.constraints || []).length; idx += (t.indexes || []).length; trg += (t.triggers || []).length; parts += (t.partitions || []).length; });
    return { tables: model.tables.length, cols: cols, fks: fkList(model).length, enums: model.enums.length, functions: model.functions.length, constraints: cons, indexes: idx, triggers: trg, partitions: parts };
  }

  // Remove referências que ficaram sem destino (após remover colunas/tabelas). Devolve a lista do que foi limpo.
  function prune(m) {
    var out = [];
    m.tables.forEach(function (t) {
      var has = function (id) { return !!colById(t, id); };
      t.cols.forEach(function (c) {
        if (!c.ref) return;
        var rt = tableById(m, c.ref.t);
        if (!rt || !colById(rt, c.ref.c)) { out.push('FK ' + t.name + '.' + c.name + ' removida (destino não existe mais)'); c.ref = null; }
      });
      if (t.constraints) {
        t.constraints = t.constraints.filter(function (k) {
          var ok = k.kind === 'check' || k.cols.every(has);
          if (ok && k.kind === 'fk') { var rt = tableById(m, k.ref.t); ok = !!rt && k.ref.cols.every(function (id) { return colById(rt, id); }); }
          if (!ok) out.push('restrição ' + (k.name || k.kind) + ' de ' + t.name + ' removida (coluna ou destino não existe mais)');
          return ok;
        });
        if (!t.constraints.length) delete t.constraints;
      }
      if (t.indexes) {
        t.indexes = t.indexes.filter(function (x) { var ok = x.cols.every(function (e) { return e.expr || has(e.c); }); if (!ok) out.push('índice ' + x.name + ' de ' + t.name + ' removido (coluna não existe mais)'); return ok; });
        if (!t.indexes.length) delete t.indexes;
      }
      if (t.partition && !t.partition.cols.every(has)) { out.push('partição de ' + t.name + ' removida (coluna de partição não existe mais)'); delete t.partition; delete t.partitions; }
    });
    return out;
  }
  /* ---------------- DDL (SQL do PostgreSQL) -> modelo ---------------- */
  var DDL_CONS_RE = /^(CONSTRAINT\b|PRIMARY\s+KEY\b|UNIQUE\b|FOREIGN\s+KEY\b|CHECK\s*\(|EXCLUDE\b)/i;
  var DDL_KW_RE = /^(NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|REFERENCES|CHECK|GENERATED|CONSTRAINT|COLLATE|DEFAULT)\b/i;

  /* remove comentários -- e /* *\/ fora de aspas; aspas simples, duplas e $$...$$ são preservadas */
  function ddlStrip(text) {
    var s = String(text), out = '', i = 0, n = s.length, q = null;
    while (i < n) {
      var ch = s[i];
      if (q) {
        if (q.length === 1 && ch === q && s[i + 1] === q) { out += ch + ch; i += 2; continue; }
        if (s.substr(i, q.length) === q) { out += q; i += q.length; q = null; continue; }
        out += ch; i++; continue;
      }
      if (ch === "'" || ch === '"') { q = ch; out += ch; i++; continue; }
      if (ch === '$') { var dm = /^\$([A-Za-z_]\w*)?\$/.exec(s.slice(i, i + 80)); if (dm) { q = dm[0]; out += q; i += q.length; continue; } }
      if (ch === '-' && s[i + 1] === '-') { while (i < n && s[i] !== '\n') i++; continue; }
      if (ch === '/' && s[i + 1] === '*') { i += 2; while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; out += ' '; continue; }
      out += ch; i++;
    }
    return out;
  }
  /* máscara: 'q' dentro de aspas/$$, 'c' no código */
  function ddlMask(s) {
    var m = '', i = 0, n = s.length, q = null;
    while (i < n) {
      var ch = s[i];
      if (q) {
        if (q.length === 1 && ch === q && s[i + 1] === q) { m += 'qq'; i += 2; continue; }
        if (s.substr(i, q.length) === q) { m += 'q'.repeat(q.length); i += q.length; q = null; continue; }
        m += 'q'; i++; continue;
      }
      if (ch === "'" || ch === '"') { q = ch; m += 'q'; i++; continue; }
      if (ch === '$') { var dm = /^\$([A-Za-z_]\w*)?\$/.exec(s.slice(i, i + 80)); if (dm) { q = dm[0]; m += 'q'.repeat(q.length); i += q.length; continue; } }
      m += 'c'; i++;
    }
    return m;
  }
  /* divide por sep fora de parênteses e aspas */
  function ddlSplit(s, sep) {
    var m = ddlMask(s), out = [], cur = '', d = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i], code = m[i] === 'c';
      if (code && ch === '(') d++;
      else if (code && ch === ')') d--;
      if (code && ch === sep && d === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  /* "(...)" no início de s: devolve o conteúdo e o resto */
  function takeParen(s) {
    var t = String(s).replace(/^\s+/, '');
    if (t[0] !== '(') return null;
    var m = ddlMask(t), d = 0;
    for (var i = 0; i < t.length; i++) {
      if (m[i] !== 'c') continue;
      if (t[i] === '(') d++;
      else if (t[i] === ')') { d--; if (d === 0) return { inner: t.slice(1, i), rest: t.slice(i + 1) }; }
    }
    return null;
  }
  function ddlUnq(x) { return String(x).trim().replace(/^"((?:[^"]|"")*)"$/, function (_, v) { return v.replace(/""/g, '"'); }); }
  function ddlName(x) {
    var p = ddlSplit(String(x).trim(), '.');
    return p.length >= 2 ? { schema: ddlUnq(p[p.length - 2]), name: ddlUnq(p[p.length - 1]) } : { schema: 'public', name: ddlUnq(p[0] || '') };
  }
  function ddlLiteral(x) {
    var t = String(x).trim();
    if (/^NULL$/i.test(t)) return null;
    var m = /^'([\s\S]*)'$/.exec(t);
    return m ? m[1].replace(/''/g, "'") : t;
  }
  function ddlColNames(inner) { return ddlSplit(inner, ',').map(ddlUnq); }
  /* posição do primeiro termo de palavra-chave no nível 0 */
  function ddlUntilKw(r) {
    var m = ddlMask(r), d = 0;
    for (var i = 0; i < r.length; i++) {
      if (m[i] !== 'c') continue;
      if (r[i] === '(') d++; else if (r[i] === ')') d--;
      else if (d === 0 && (i === 0 || !/\w/.test(r[i - 1])) && DDL_KW_RE.test(r.slice(i))) return i;
    }
    return r.length;
  }
  function ddlDel(x) {
    var v = String(x).toUpperCase().replace(/\s+/g, ' ');
    return DEL_ACTIONS.indexOf(v) >= 0 ? v : 'NO ACTION';
  }
  /* uma definição de coluna: nome, tipo e atributos */
  function ddlColumn(def) {
    var m = /^("(?:[^"]|"")+"|\S+)\s*([\s\S]*)$/.exec(def);
    if (!m) return null;
    var c = { name: ddlUnq(m[1]), type: '', pk: false, nn: false, uq: false, def: '', ref_: null, nnd: false, identity: null, generated: null, check: null, rest: '' };
    var r = m[2], k = ddlUntilKw(r);
    c.type = r.slice(0, k).trim(); r = r.slice(k);
    var x;
    while (r.trim()) {
      var lead = r.length - r.replace(/^\s+/, '').length, t = r.slice(lead), used = 0;
      if ((x = /^NOT\s+NULL\b/i.exec(t))) { c.nn = true; used = x[0].length; }
      else if ((x = /^NULL\b/i.exec(t))) { used = x[0].length; }
      else if ((x = /^PRIMARY\s+KEY\b/i.exec(t))) { c.pk = true; c.nn = true; used = x[0].length; }
      else if ((x = /^UNIQUE\b(\s+NULLS\s+NOT\s+DISTINCT)?/i.exec(t))) { c.uq = true; c.nnd = !!x[1]; used = x[0].length; }
      else if ((x = /^DEFAULT\s+/i.exec(t))) {
        var rd = t.slice(x[0].length), e = ddlUntilKw(rd);
        c.def = rd.slice(0, e).trim(); used = x[0].length + e;
      }
      else if ((x = /^REFERENCES\s+/i.exec(t))) {
        var rr = t.slice(x[0].length), pn = rr.indexOf('('), tgt = pn < 0 ? rr.trim().split(/\s+/)[0] : rr.slice(0, pn).trim();
        var tc = pn < 0 ? null : takeParen(rr.slice(pn));
        var rest2 = tc ? tc.rest : rr.slice(tgt.length);
        var dm = /^\s*ON\s+DELETE\s+(NO\s+ACTION|CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT)/i.exec(rest2);
        c.ref_ = { tgt: ddlName(tgt), cols: tc ? ddlColNames(tc.inner) : [], del: dm ? ddlDel(dm[1]) : 'NO ACTION' };
        used = t.length - rest2.length + (dm ? dm[0].length : 0);
      }
      else if ((x = /^CHECK\s*/i.exec(t))) { var ck = takeParen(t.slice(x[0].length)); if (!ck) break; c.check = ck.inner.trim(); used = t.length - ck.rest.length; }
      else if ((x = /^GENERATED\s+(ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY(\s*\([^)]*\))?/i.exec(t))) { c.identity = x[1].toUpperCase().replace(/\s+/g, ' '); used = x[0].length; }
      else if ((x = /^GENERATED\s+ALWAYS\s+AS\s*/i.exec(t))) {
        var gp = takeParen(t.slice(x[0].length)); if (!gp) break; c.generated = gp.inner.trim();
        var sm = /^\s*STORED\b/i.exec(gp.rest); used = t.length - gp.rest.length + (sm ? sm[0].length : 0);
      }
      else if ((x = /^CONSTRAINT\s+("(?:[^"]|"")+"|\S+)/i.exec(t))) { used = x[0].length; }
      else if ((x = /^COLLATE\s+\S+/i.exec(t))) { used = x[0].length; }
      else { c.rest = t.trim(); break; }
      r = t.slice(used);
    }
    return c;
  }
  /* restrição de tabela (CREATE TABLE ou ALTER TABLE ... ADD) */
  function ddlConstraint(item, warn) {
    var cname = null, m = /^CONSTRAINT\s+("(?:[^"]|"")+"|\S+)\s+([\s\S]*)$/i.exec(item);
    if (m) { cname = ddlUnq(m[1]); item = m[2].trim(); }
    item = item.replace(/\s+NOT\s+VALID\s*$/i, '');
    var x, tb;
    if ((x = /^PRIMARY\s+KEY\s*/i.exec(item))) { tb = takeParen(item.slice(x[0].length)); return tb ? { kind: 'pk', cols: ddlColNames(tb.inner) } : warn('PRIMARY KEY não entendida: ' + item); }
    if ((x = /^UNIQUE\s*(NULLS\s+NOT\s+DISTINCT\s*)?/i.exec(item))) { tb = takeParen(item.slice(x[0].length)); return tb ? { kind: 'unique', name: cname, cols: ddlColNames(tb.inner), nnd: !!x[1] } : warn('UNIQUE não entendida: ' + item); }
    if ((x = /^FOREIGN\s+KEY\s*/i.exec(item))) {
      var f = takeParen(item.slice(x[0].length)); if (!f) return warn('FOREIGN KEY não entendida: ' + item);
      var rm = /^\s*REFERENCES\s+/i.exec(f.rest); if (!rm) return warn('FOREIGN KEY sem REFERENCES: ' + item);
      var r2 = f.rest.slice(rm[0].length), pn = r2.indexOf('('), tgt = r2.slice(0, pn), tc = takeParen(r2.slice(pn));
      if (!tc) return warn('REFERENCES não entendida: ' + item);
      var dm = /ON\s+DELETE\s+(NO\s+ACTION|CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT)/i.exec(tc.rest);
      return { kind: 'fk', name: cname, cols: ddlColNames(f.inner), ref: { tgt: ddlName(tgt), cols: ddlColNames(tc.inner) }, del: dm ? ddlDel(dm[1]) : 'NO ACTION' };
    }
    if ((x = /^CHECK\s*/i.exec(item))) { tb = takeParen(item.slice(x[0].length)); return tb ? { kind: 'check', name: cname, expr: tb.inner.trim() } : warn('CHECK não entendida: ' + item); }
    return warn('restrição não suportada: ' + item.slice(0, 90));
  }

  /* ---------------- MySQL -> DDL que o leitor entende ----------------
     Dump do MySQL/MariaDB (mysqldump, phpMyAdmin, Workbench) é reescrito como DDL de PostgreSQL
     antes de passar pelo leitor: crases, tipos, AUTO_INCREMENT, KEY/UNIQUE KEY, COMMENT, opções da tabela. */
  function looksLikeMySQL(text) {
    var s = String(text);
    return /`/.test(s) || /\bENGINE\s*=\s*\w+/i.test(s) || /\bAUTO_INCREMENT\b/i.test(s) || /\bUNSIGNED\b/i.test(s);
  }
  /* separa os comandos respeitando textos ('..' com \' e ''), crases e comentários (--, #, / * * /) */
  function mySplit(text) {
    var s = String(text), out = [], cur = '', i = 0, n = s.length;
    while (i < n) {
      var ch = s[i], nx = s[i + 1];
      if (ch === '-' && nx === '-' && (i + 2 >= n || /\s/.test(s[i + 2]))) { while (i < n && s[i] !== '\n') i++; continue; }
      if (ch === '#') { while (i < n && s[i] !== '\n') i++; continue; }
      if (ch === '/' && nx === '*') { var e = s.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; cur += ' '; continue; }
      if (ch === "'" || ch === '"') {
        /* texto: vira literal no padrão do PostgreSQL */
        var q = ch, v = ''; i++;
        while (i < n) {
          if (s[i] === '\\' && i + 1 < n) { var c2 = s[i + 1]; v += c2 === 'n' ? '\n' : c2 === 't' ? '\t' : c2 === 'r' ? '\r' : c2 === '0' ? '' : c2; i += 2; continue; }
          if (s[i] === q) { if (s[i + 1] === q) { v += q; i += 2; continue; } i++; break; }
          v += s[i]; i++;
        }
        cur += "'" + v.replace(/'/g, "''") + "'"; continue;
      }
      if (ch === '`') {
        var id = ''; i++;
        while (i < n) { if (s[i] === '`') { if (s[i + 1] === '`') { id += '`'; i += 2; continue; } i++; break; } id += s[i]; i++; }
        cur += '"' + id.replace(/"/g, '""') + '"'; continue;
      }
      if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
      cur += ch; i++;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  /* troca os textos por marcadores, para as expressões regulares não olharem dentro deles */
  function myMask(s) {
    var arr = [];
    var m = s.replace(/'(?:[^']|'')*'/g, function (x) { arr.push(x); return '\u0001' + (arr.length - 1) + '\u0001'; });
    return { s: m, arr: arr };
  }
  function myUnmask(s, arr) { return s.replace(/\u0001(\d+)\u0001/g, function (_, k) { return arr[+k]; }); }
  function mySplitTop(s) {
    var out = [], cur = '', d = 0, inq = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '"') inq = !inq;
      if (!inq) { if (ch === '(') d++; else if (ch === ')') d--; else if (ch === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue; } }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function myCols(s) { return s.replace(/("[^"]*"|[A-Za-z_][\w$]*)\s*\(\s*\d+\s*\)/g, '$1'); }
  var MY_ID = '(?:"(?:[^"]|"")*"|[A-Za-z_][\\w$]*)';
  function myType(base, args, unsigned) {
    var b = base.toLowerCase(), a = args ? args.replace(/\s+/g, '') : '';
    if (b === 'tinyint' && a === '(1)') return 'boolean';
    if (b === 'bool' || b === 'boolean') return 'boolean';
    if (b === 'bit') return (!a || a === '(1)') ? 'boolean' : 'bit' + a;
    if (b === 'tinyint') return 'smallint';
    if (b === 'smallint') return unsigned ? 'integer' : 'smallint';
    if (b === 'mediumint') return 'integer';
    if (b === 'int' || b === 'integer') return unsigned ? 'bigint' : 'integer';
    if (b === 'bigint') return 'bigint';
    if (b === 'float') return 'real';
    if (b === 'double' || b === 'real') return 'double precision';
    if (b === 'decimal' || b === 'numeric' || b === 'dec' || b === 'fixed') return 'numeric' + a;
    if (b === 'datetime' || b === 'timestamp') return 'timestamp' + a;
    if (b === 'year') return 'smallint';
    if (b === 'tinytext' || b === 'mediumtext' || b === 'longtext' || b === 'text') return 'text';
    if (b === 'tinyblob' || b === 'blob' || b === 'mediumblob' || b === 'longblob' || b === 'binary' || b === 'varbinary') return 'bytea';
    if (b === 'set') return 'text';
    if (b === 'varchar' || b === 'char' || b === 'nvarchar' || b === 'nchar') return (b.charAt(0) === 'n' ? b.slice(1) : b) + a;
    return null; /* date, time, json, enum(...), geometry...: fica como está */
  }
  function mysqlToPg(text) {
    var stmts = mySplit(text), out = [], identities = [], ign = {}, extra = { fulltext: 0, zeroDate: 0, onUpdate: 0 }, idxSeen = {};
    function ignore(k) { ign[k] = (ign[k] || 0) + 1; }
    function idxName(tbl, nm) {
      var base = nm || '"' + tbl.replace(/"/g, '').replace(/\./g, '_') + '_idx"';
      var key = base.toLowerCase();
      if (idxSeen[key]) { base = '"' + (tbl.replace(/"/g, '').replace(/\./g, '_') + '_' + base.replace(/"/g, '')) + '"'; key = base.toLowerCase(); var k = 2; while (idxSeen[key]) { key = base.toLowerCase() + k; k++; } if (k > 2) base = base.slice(0, -1) + (k - 1) + '"'; }
      idxSeen[key] = 1; return base;
    }
    function fkClean(s) { return s.replace(/\s+ON\s+UPDATE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION|RESTRICT)/ig, ''); }
    stmts.forEach(function (raw) {
      var mk = myMask(raw), s = mk.s, m;
      if ((m = new RegExp('^CREATE\\s+(?:TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(' + MY_ID + '(?:\\s*\\.\\s*' + MY_ID + ')?)\\s*\\(', 'i').exec(s))) {
        var tbl = m[1].replace(/\s+/g, ''), start = m[0].length, d = 1, j = start, inq = false;
        for (; j < s.length && d > 0; j++) { var ch = s[j]; if (ch === '"') inq = !inq; if (!inq) { if (ch === '(') d++; else if (ch === ')') d--; } }
        var body = s.slice(start, j - 1), tail = s.slice(j), items = [], after = [];
        mySplitTop(body).forEach(function (it) {
          var x;
          if ((x = /^PRIMARY\s+KEY\s*(?:USING\s+\w+\s*)?\((.*)\)/i.exec(it))) { items.push('PRIMARY KEY (' + myCols(x[1]) + ')'); return; }
          if ((x = new RegExp('^UNIQUE(?:\\s+(?:KEY|INDEX))?\\s*(' + MY_ID + ')?\\s*(?:USING\\s+\\w+\\s*)?\\((.*)\\)', 'i').exec(it))) { items.push((x[1] ? 'CONSTRAINT ' + x[1] + ' ' : '') + 'UNIQUE (' + myCols(x[2]) + ')'); return; }
          if (/^(FULLTEXT|SPATIAL)\s+(KEY|INDEX)?/i.test(it)) { extra.fulltext++; return; }
          if ((x = new RegExp('^(?:KEY|INDEX)\\s*(' + MY_ID + ')?\\s*(?:USING\\s+\\w+\\s*)?\\((.*)\\)', 'i').exec(it))) { after.push('CREATE INDEX ' + idxName(tbl, x[1]) + ' ON ' + tbl + ' (' + myCols(x[2]) + ')'); return; }
          if (/^(CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY/i.test(it)) { items.push(fkClean(it.replace(new RegExp('(FOREIGN\\s+KEY)\\s*' + MY_ID + '\\s*\\(', 'i'), '$1 ('))); return; }
          if (/^(CONSTRAINT\s+\S+\s+)?CHECK\b/i.test(it)) { items.push(it); return; }
          /* coluna */
          x = new RegExp('^(' + MY_ID + ')\\s+([A-Za-z]+)(\\s*\\((?:[^()]|\\u0001)*\\))?((?:\\s+(?:UNSIGNED|SIGNED|ZEROFILL))*)(.*)$', 'i').exec(it);
          if (!x) { items.push(it); return; }
          var nome = x[1], base = x[2], args = x[3] || '', uns = /UNSIGNED/i.test(x[4] || ''), rest = x[5] || '';
          var ty = myType(base, args, uns) || (base.toLowerCase() + args);
          var cm = /\s+COMMENT\s+(\u0001\d+\u0001)/i.exec(rest);
          if (cm) { after.push('COMMENT ON COLUMN ' + tbl + '.' + nome + ' IS ' + cm[1]); rest = rest.replace(cm[0], ''); }
          rest = rest.replace(/\s+CHARACTER\s+SET\s+\w+/ig, '').replace(/\s+CHARSET\s+\w+/ig, '').replace(/\s+COLLATE\s+\w+/ig, '');
          if (/\s+ON\s+UPDATE\s+CURRENT_TIMESTAMP/i.test(rest)) { extra.onUpdate++; rest = rest.replace(/\s+ON\s+UPDATE\s+CURRENT_TIMESTAMP(\s*\(\s*\d*\s*\))?/ig, ''); }
          rest = rest.replace(/\s+(VISIBLE|INVISIBLE)\b/ig, '').replace(/\s+COLUMN_FORMAT\s+\w+/ig, '').replace(/\s+STORAGE\s+\w+/ig, '');
          if (/\bAUTO_INCREMENT\b/i.test(rest)) rest = rest.replace(/\s*\bAUTO_INCREMENT\b/ig, /^(smallint|integer|bigint)$/.test(ty) ? ' GENERATED BY DEFAULT AS IDENTITY' : '');
          var dv = /\s+DEFAULT\s+(b?\u0001(\d+)\u0001|\S+)/i.exec(rest);
          if (dv) {
            var lit = dv[2] != null ? mk.arr[+dv[2]].slice(1, -1) : dv[1];
            if (ty === 'boolean') { if (!/^null$/i.test(lit)) rest = rest.replace(dv[0], ' DEFAULT ' + (/^(1|true)$/i.test(lit) ? 'true' : 'false')); }
            else if (/^0000-00-00/.test(lit)) { extra.zeroDate++; rest = rest.replace(dv[0], ''); }
            else if (/^b$/i.test(dv[1].charAt(0)) && dv[2] != null) rest = rest.replace(dv[0], " DEFAULT B'" + lit + "'");
          }
          items.push(nome + ' ' + ty + rest);
        });
        out.push('CREATE TABLE ' + tbl + ' (\n  ' + items.join(',\n  ') + '\n)');
        var tc = /\bCOMMENT\s*=?\s*(\u0001\d+\u0001)/i.exec(tail);
        if (tc) out.push('COMMENT ON TABLE ' + tbl + ' IS ' + tc[1]);
        after.forEach(function (a) { out.push(a); });
        out = out.map(function (o) { return o.indexOf('\u0001') >= 0 ? myUnmask(o, mk.arr) : o; });
        return;
      }
      if ((m = new RegExp('^ALTER\\s+TABLE\\s+(' + MY_ID + '(?:\\s*\\.\\s*' + MY_ID + ')?)\\s+(.*)$', 'i').exec(s.replace(/\s+/g, ' ')))) {
        var t2 = m[1].replace(/\s+/g, ''), res = [];
        mySplitTop(m[2]).forEach(function (cl) {
          var y;
          if ((y = /^ADD\s+PRIMARY\s+KEY\s*(?:USING\s+\w+\s*)?\((.*)\)/i.exec(cl))) res.push('ALTER TABLE ' + t2 + ' ADD PRIMARY KEY (' + myCols(y[1]) + ')');
          else if ((y = new RegExp('^ADD\\s+UNIQUE(?:\\s+(?:KEY|INDEX))?\\s*(' + MY_ID + ')?\\s*(?:USING\\s+\\w+\\s*)?\\((.*)\\)', 'i').exec(cl))) res.push('ALTER TABLE ' + t2 + ' ADD ' + (y[1] ? 'CONSTRAINT ' + y[1] + ' ' : '') + 'UNIQUE (' + myCols(y[2]) + ')');
          else if (/^ADD\s+(FULLTEXT|SPATIAL)\b/i.test(cl)) extra.fulltext++;
          else if ((y = new RegExp('^ADD\\s+(?:KEY|INDEX)\\s*(' + MY_ID + ')?\\s*(?:USING\\s+\\w+\\s*)?\\((.*)\\)', 'i').exec(cl))) res.push('CREATE INDEX ' + idxName(t2, y[1]) + ' ON ' + t2 + ' (' + myCols(y[2]) + ')');
          else if (/^ADD\s+(CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY/i.test(cl)) res.push('ALTER TABLE ' + t2 + ' ' + fkClean(cl.replace(new RegExp('(FOREIGN\\s+KEY)\\s*' + MY_ID + '\\s*\\(', 'i'), '$1 (')));
          else if ((y = new RegExp('^(?:MODIFY|CHANGE)\\s+(?:COLUMN\\s+)?(' + MY_ID + ')\\s.*\\bAUTO_INCREMENT\\b', 'i').exec(cl))) identities.push({ t: t2, c: y[1] });
          else if (/^AUTO_INCREMENT\s*=/i.test(cl)) { /* contador: nada a fazer */ }
          else ignore('ALTER TABLE (outros)');
        });
        res.forEach(function (r) { out.push(myUnmask(r, mk.arr)); });
        return;
      }
      if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(s)) { out.push(myUnmask(myCols(s.replace(/\s+USING\s+\w+/ig, '')), mk.arr)); return; }
      if (/^COMMENT\s+ON\b/i.test(s) || /^CREATE\s+SCHEMA\b/i.test(s)) { out.push(raw); return; }
      var kw = (/^([A-Za-z]+(?:\s+(?:TABLE|TABLES|DATABASE|VIEW|TRIGGER|PROCEDURE|FUNCTION|INTO|TRANSACTION))?)/.exec(s) || ['', 'outro'])[1].toUpperCase().replace(/\s+/g, ' ');
      ignore(kw);
    });
    return { sql: out.join(';\n') + (out.length ? ';' : ''), identities: identities, ignored: ign, extra: extra };
  }
  function fromDDL(text) {
    if (!looksLikeMySQL(text)) return fromDDLpg(text);
    var pre = mysqlToPg(text);
    var d = fromDDLpg(pre.sql);
    var un = function (x) { return String(x).replace(/^"|"$/g, '').replace(/""/g, '"'); };
    pre.identities.forEach(function (it) {
      var parts = it.t.split('.'), tn = un(parts[parts.length - 1]), cn = un(it.c);
      ((d.json && d.json.tables) || []).forEach(function (t) { if (t.name === tn) (t.cols || []).forEach(function (c) { if (c.name === cn && !c.identity) c.identity = 'BY DEFAULT'; }); });
    });
    var notes = [{ path: '(SQL)', message: 'Arquivo reconhecido como MySQL/MariaDB e convertido para PostgreSQL (tipos, AUTO_INCREMENT, índices e comentários).' }];
    var ig = Object.keys(pre.ignored);
    if (ig.length) notes.push({ path: '(SQL)', message: 'Comandos que não descrevem estrutura foram ignorados: ' + ig.map(function (k) { return k + ' (' + pre.ignored[k] + ')'; }).join(', ') + '.' });
    if (pre.extra.fulltext) notes.push({ path: '(SQL)', message: pre.extra.fulltext + ' índice(s) FULLTEXT/SPATIAL não têm equivalente direto e ficaram de fora.' });
    if (pre.extra.onUpdate) notes.push({ path: '(SQL)', message: pre.extra.onUpdate + ' coluna(s) tinham "ON UPDATE CURRENT_TIMESTAMP"; no PostgreSQL isso se faz com trigger, então a cláusula foi retirada.' });
    if (pre.extra.zeroDate) notes.push({ path: '(SQL)', message: pre.extra.zeroDate + ' DEFAULT de data zerada (0000-00-00) foram retirados; o PostgreSQL não aceita essa data.' });
    d.notes = notes.concat(d.notes || []);
    return d;
  }
  function fromDDLpg(text) {
    var notes = [], warnings = [], ignored = 0;
    function warn(msg) { warnings.push({ path: '(SQL)', message: msg }); return null; }
    var tabs = [], enums = [], schemas = [], idxs = [], parts = [], coms = [], trgs = [], funcs = [];
    function findTab(nm) { return tabs.find(function (t) { return t.schema === nm.schema && t.name === nm.name; }) || null; }
    var stmts = ddlSplit(ddlStrip(String(text)), ';');
    stmts.forEach(function (raw) {
      var s = raw.replace(/^\s+/, ''), x, tb;
      if ((x = /^CREATE\s+SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s;]+)/i.exec(s))) { schemas.push(ddlUnq(x[1])); return; }
      if ((x = /^CREATE\s+TYPE\s+(\S+)\s+AS\s+ENUM\s*/i.exec(s))) {
        tb = takeParen(s.slice(x[0].length)); if (!tb) return void warn('ENUM não entendido: ' + s.slice(0, 80));
        var nm = ddlName(x[1]); enums.push({ schema: nm.schema, name: nm.name, values: ddlSplit(tb.inner, ',').map(ddlLiteral) }); return;
      }
      if ((x = /^CREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+|GLOBAL\s+|LOCAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\S+?)\s*(?=\(|PARTITION\s+OF\b)/i.exec(s))) {
        var tn = ddlName(x[1]), rest = s.slice(x[0].length);
        var pm = /^PARTITION\s+OF\s+(\S+)\s+([\s\S]*)$/i.exec(rest.replace(/^\s+/, ''));
        if (pm) { parts.push({ parent: ddlName(pm[1]), name: tn.name, bound: pm[2].replace(/^FOR\s+VALUES\s+/i, '').trim() }); return; }
        tb = takeParen(rest); if (!tb) return void warn('CREATE TABLE não entendido: ' + s.slice(0, 80));
        var t = { schema: tn.schema, name: tn.name, cols: [], cons: [], part: null, comment: null };
        tabs.push(t);
        var items = ddlSplit(tb.inner, ',');
        items.forEach(function (it) {
          if (DDL_CONS_RE.test(it)) return;
          var c = ddlColumn(it); if (c) t.cols.push(c);
        });
        items.forEach(function (it) {
          if (!DDL_CONS_RE.test(it)) return;
          var k = ddlConstraint(it, warn); if (k) t.cons.push(k);
        });
        var pb = /PARTITION\s+BY\s+(RANGE|LIST|HASH)\s*/i.exec(tb.rest);
        if (pb) { var pp = takeParen(tb.rest.slice(pb.index + pb[0].length)); if (pp) t.part = { by: pb[1].toUpperCase(), cols: ddlColNames(pp.inner) }; }
        return;
      }
      if ((x = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(\S+)\s+ON\s+(?:ONLY\s+)?(\S+?)\s*(?:USING\s+(\w+)\s*)?(?=\()/i.exec(s))) {
        var ib = takeParen(s.slice(x[0].length)); if (!ib) return void warn('CREATE INDEX não entendido: ' + s.slice(0, 80));
        var wm = /^\s*WHERE\s+([\s\S]*)$/i.exec(ib.rest);
        idxs.push({ name: ddlUnq(x[2]), unique: !!x[1], tbl: ddlName(x[3]), method: x[4] ? x[4].toLowerCase() : null, items: ddlSplit(ib.inner, ','), where: wm ? wm[1].trim() : null });
        return;
      }
      if ((x = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(\S+)\s+ADD\s+([\s\S]*)$/i.exec(s))) {
        var at = findTab(ddlName(x[1])), add = x[2].trim();
        if (!at) return void warn('ALTER TABLE em tabela não encontrada: ' + x[1]);
        if (/^COLUMN\s+/i.test(add)) { var ac = ddlColumn(add.replace(/^COLUMN\s+/i, '')); if (ac) at.cols.push(ac); return; }
        if (DDL_CONS_RE.test(add)) { var kk = ddlConstraint(add, warn); if (kk) at.cons.push(kk); return; }
        return void warn('ALTER TABLE não suportado: ' + s.slice(0, 90));
      }
      if ((x = /^COMMENT\s+ON\s+TABLE\s+(\S+)\s+IS\s+([\s\S]+)$/i.exec(s))) { coms.push({ tbl: ddlName(x[1]), col: null, text: ddlLiteral(x[2]) }); return; }
      if ((x = /^COMMENT\s+ON\s+COLUMN\s+(\S+)\s+IS\s+([\s\S]+)$/i.exec(s))) {
        var cp = ddlSplit(x[1], '.'), cn = ddlUnq(cp[cp.length - 1]);
        coms.push({ tbl: ddlName(cp.slice(0, -1).join('.')), col: cn, text: ddlLiteral(x[2]) }); return;
      }
      if ((x = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(\S+)\s+(BEFORE|AFTER|INSTEAD\s+OF)\s+([\s\S]+?)\s+ON\s+(\S+)\s+(?:FOR\s+(?:EACH\s+)?(ROW|STATEMENT)\s*)?(?:WHEN\s*\(([\s\S]*?)\)\s*)?EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+(\S+?)\s*\(/i.exec(s))) {
        trgs.push({ name: ddlUnq(x[1]), timing: x[2].toUpperCase().replace(/\s+/g, ' '), events: x[3].toUpperCase().split(/\s+OR\s+/).map(function (e) { return e.trim(); }),
          tbl: ddlName(x[4]), level: x[5] ? x[5].toUpperCase() : 'STATEMENT', when: x[6] ? x[6].trim() : null, fn: ddlName(x[7]) });
        return;
      }
      if ((x = /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(\S+?)\s*\(/i.exec(s))) {
        var fn = ddlName(x[1]); funcs.push({ schema: fn.schema, name: fn.name, sql: s.replace(/^CREATE\s+(?:OR\s+REPLACE\s+)?/i, 'CREATE OR REPLACE ').trim() }); return;
      }
      if (/^(SET\b|SELECT\b|GRANT\b|REVOKE\b|CREATE\s+EXTENSION|CREATE\s+SEQUENCE|ALTER\s+SEQUENCE|ALTER\s+(TABLE|SCHEMA|TYPE|SEQUENCE)\b[\s\S]*\bOWNER\s+TO|COMMENT\s+ON\s+(SCHEMA|EXTENSION|SEQUENCE)|SELECT\s+pg_catalog)/i.test(s)) { ignored++; return; }
      if (s.trim()) warn('Não importado (sem suporte ainda): ' + s.replace(/\s+/g, ' ').slice(0, 90) + (s.length > 90 ? '…' : ''));
    });

    /* montagem com ids do modelo */
    var model = { version: FORMAT_VERSION, options: {}, enums: [], tables: [] };
    if (funcs.length) model.functions = funcs.map(function (f, i) { return { id: 'f' + (i + 1), schema: f.schema, name: f.name, sql: f.sql }; });
    if (schemas.length) model.schemas = schemas.map(function (n) { return { name: n }; });
    var ti = 0;
    tabs.forEach(function (t) { t.id = 't' + (++ti); t.out = { id: t.id, name: t.name, schema: t.schema, cols: [] }; });
    var ei = 0;
    enums.forEach(function (e) { model.enums.push({ id: 'e' + (++ei), schema: e.schema, name: e.name, values: e.values }); });
    tabs.forEach(function (t) {
      t.cols.forEach(function (c, j) { c.id = t.id + 'c' + (j + 1); t.out.cols.push({ id: c.id, name: c.name, type: c.type || 'text', pk: c.pk, nn: c.nn || c.pk, uq: c.uq, def: c.def, ref: null, del: 'NO ACTION' }); });
    });
    function colOf(t, name) { return t.cols.find(function (c) { return c.name === name; }) || null; }
    function tabOf(ref) { var t = findTab(ref); if (!t) warn('tabela de destino não encontrada: ' + ref.schema + '.' + ref.name); return t; }
    tabs.forEach(function (t) {
      var ok = t.out;
      t.cols.forEach(function (c, j) {
        if (c.ref_) {
          var rt = tabOf(c.ref_.tgt), rc = rt && c.ref_.cols.length === 1 ? colOf(rt, c.ref_.cols[0]) : null;
          if (rt && rc) { ok.cols[j].ref = { t: rt.id, c: rc.id }; ok.cols[j].del = c.ref_.del; }
          else if (rt) warn('REFERENCES sem coluna única em ' + t.name + '.' + c.name + ' (chave composta vira restrição FK)');
        }
        if (c.identity) ok.cols[j].identity = c.identity;
        if (c.generated) ok.cols[j].generated = c.generated;
      });
      var cons = [];
      t.cols.forEach(function (c) { if (c.check) cons.push({ kind: 'check', name: null, expr: c.check }); });
      t.cons.forEach(function (k) {
        if (k.kind === 'pk') { k.cols.forEach(function (n) { var c = colOf(t, n); if (c) { var oc = ok.cols[t.cols.indexOf(c)]; oc.pk = true; oc.nn = true; } }); return; }
        if (k.kind === 'unique' && k.cols.length === 1) { var uc = colOf(t, k.cols[0]); if (uc) { ok.cols[t.cols.indexOf(uc)].uq = true; return; } }
        cons.push(k);
      });
      var outCons = [], ki = 0;
      cons.forEach(function (k) {
        var id = t.id + 'k' + (++ki), cols = [];
        if (k.kind === 'check') return void outCons.push({ id: id, name: k.name || (t.name + '_check' + ki), kind: 'check', expr: k.expr });
        var ids = (k.cols || []).map(function (n) { var c = colOf(t, n); return c ? c.id : null; });
        if (ids.indexOf(null) >= 0) return void warn('restrição com coluna inexistente em ' + t.name);
        if (k.kind === 'unique') { var u = { id: id, name: k.name || (t.name + '_' + k.cols.join('_') + '_key'), kind: 'unique', cols: ids }; if (k.nnd) u.nullsNotDistinct = true; return void outCons.push(u); }
        if (k.kind === 'fk') {
          var rt2 = tabOf(k.ref.tgt); if (!rt2) return;
          var rids = k.ref.cols.map(function (n) { var c = colOf(rt2, n); return c ? c.id : null; });
          if (rids.indexOf(null) >= 0) return void warn('FK com coluna de destino inexistente em ' + t.name);
          if (ids.length !== rids.length) return void warn('FK em ' + t.name + ' tem ' + ids.length + ' coluna(s) mas referencia ' + rids.length + ' coluna(s)');
          if (ids.length === 1) { var fc = ok.cols[t.cols.indexOf(colOf(t, k.cols[0]))]; fc.ref = { t: rt2.id, c: rids[0] }; fc.del = k.del; return; }
          return void outCons.push({ id: id, name: k.name || (t.name + '_' + k.cols.join('_') + '_fkey'), kind: 'fk', cols: ids, ref: { t: rt2.id, cols: rids }, del: k.del });
        }
      });
      if (outCons.length) ok.constraints = outCons;
      if (t.part) {
        var pcols = t.part.cols.map(function (n) { var c = colOf(t, n); return c ? c.id : null; }).filter(Boolean);
        if (pcols.length) ok.partition = { by: t.part.by, cols: pcols };
      }
      if (t.comment) ok.comment = t.comment;
      model.tables.push(ok);
    });
    /* índices */
    idxs.forEach(function (x) {
      var t = findTab(x.tbl);
      if (!t) return void warn('índice ' + x.name + ': tabela não encontrada');
      var list = [];
      x.items.forEach(function (it) {
        var mm = /^(.+?)(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(FIRST|LAST))?$/i.exec(it);
        if (/^\(/.test(it)) { list.push({ expr: it.replace(/^\((.*)\)$/, '$1') }); return; }
        var cc = mm && colOf(t, ddlUnq(mm[1]));
        if (!cc) { list.push({ expr: it }); return; }
        var e = { c: cc.id }; if (mm[2]) e.order = mm[2].toUpperCase(); if (mm[3]) e.nulls = mm[3].toUpperCase(); list.push(e);
      });
      var mo = model.tables.find(function (o) { return o.id === t.id; });
      mo.indexes = mo.indexes || [];
      var ii = mo.indexes.length + 1, idx = { id: t.id + 'i' + ii, name: x.name, cols: list };
      if (x.unique) idx.unique = true; if (x.method && x.method !== 'btree') idx.method = x.method; if (x.where) idx.where = x.where;
      mo.indexes.push(idx);
    });
    /* partições filhas */
    parts.forEach(function (p) {
      var pt = findTab(p.parent), mo = pt && model.tables.find(function (o) { return o.id === pt.id; });
      if (!mo || !mo.partition) return void warn('PARTITION OF ' + p.name + ': tabela mãe não é particionada');
      mo.partitions = mo.partitions || [];
      mo.partitions.push({ id: mo.id + 'p' + (mo.partitions.length + 1), name: p.name, bound: p.bound });
    });
    /* comentários */
    coms.forEach(function (c) {
      var t = findTab(c.tbl), mo = t && model.tables.find(function (o) { return o.id === t.id; });
      if (!mo) return;
      if (!c.col) { if (c.text) mo.comment = c.text; return; }
      var col = mo.cols.find(function (oc) { return oc.name === c.col; });
      if (col && c.text) col.comment = c.text;
    });
    /* gatilhos */
    trgs.forEach(function (g) {
      var t = findTab(g.tbl), mo = t && model.tables.find(function (o) { return o.id === t.id; });
      if (!mo) return void warn('trigger ' + g.name + ': tabela não encontrada');
      mo.triggers = mo.triggers || [];
      var ev = g.events.filter(function (e) { return TRIGGER_EVENTS.indexOf(e) >= 0; });
      mo.triggers.push({ id: mo.id + 'g' + (mo.triggers.length + 1), name: g.name, timing: g.timing, events: ev.length ? ev : ['UPDATE'], level: g.level, function: g.fn.schema + '.' + g.fn.name, when: g.when || undefined });
    });
    if (ignored) notes.push({ path: '(SQL)', message: ignored + ' comando(s) de configuração ignorado(s) (SET, GRANT, OWNER, SEQUENCE…).' });
    notes.unshift({ path: '(SQL)', message: 'DDL convertido: ' + model.tables.length + ' tabela(s), ' + model.enums.length + ' enum(s), ' + idxs.length + ' índice(s).' });
    return { json: model, warnings: warnings, notes: notes };
  }
  function looksLikeDDL(text) { return !/^\s*[\[{]/.test(String(text)) && /\bCREATE\s+(TABLE|TYPE|SCHEMA|INDEX|UNIQUE\s+INDEX|TRIGGER)\b|\bALTER\s+TABLE\b/i.test(String(text)); }
  /* ---------------- comparação de versões, migração e dicionário ---------------- */
  function chaveTab(t) { return (t.schema || 'public') + '.' + t.name; }
  function refTxt(m, c) {
    if (!c.ref) return null;
    var o = m.tables.find(function (x) { return x.id === c.ref.t; });
    var r = o && o.cols.find(function (x) { return x.id === c.ref.c; });
    return o && r ? chaveTab(o) + '.' + r.name + '|' + (c.del || 'NO ACTION') : '?';
  }
  function diffModels(a, b) {
    var A = {}, B = {};
    a.tables.forEach(function (t) { A[chaveTab(t)] = t; });
    b.tables.forEach(function (t) { B[chaveTab(t)] = t; });
    var out = { tabelasNovas: [], tabelasRemovidas: [], alteradas: [] };
    Object.keys(B).forEach(function (k) { if (!A[k]) out.tabelasNovas.push(B[k]); });
    Object.keys(A).forEach(function (k) { if (!B[k]) out.tabelasRemovidas.push(A[k]); });
    Object.keys(B).forEach(function (k) {
      if (!A[k]) return;
      var ta = A[k], tb = B[k], d = { tabela: tb, tabelaAnt: ta, colNovas: [], colRemovidas: [], colAlteradas: [] };
      var ca = {}, cb = {};
      ta.cols.forEach(function (c) { ca[c.name] = c; });
      tb.cols.forEach(function (c) { cb[c.name] = c; });
      tb.cols.forEach(function (c) {
        if (!ca[c.name]) { d.colNovas.push(c); return; }
        var o = ca[c.name], mud = [];
        if (o.type !== c.type) mud.push('tipo');
        if (!!o.nn !== !!(c.nn || c.pk)) mud.push('nn');
        if ((o.def || '') !== (c.def || '')) mud.push('default');
        if (!!o.uq !== !!c.uq) mud.push('uq');
        if (refTxt(a, o) !== refTxt(b, c)) mud.push('fk');
        if (mud.length) d.colAlteradas.push({ ant: o, novo: c, mud: mud });
      });
      ta.cols.forEach(function (c) { if (!cb[c.name]) d.colRemovidas.push(c); });
      if (d.colNovas.length || d.colRemovidas.length || d.colAlteradas.length) out.alteradas.push(d);
    });
    return out;
  }
  function resumoDiff(d) {
    return d.tabelasNovas.length + ' tabela(s) nova(s), ' + d.tabelasRemovidas.length + ' removida(s), ' + d.alteradas.length + ' alterada(s)';
  }
  function fkStmt(tb, c, m) {
    var o = m.tables.find(function (x) { return x.id === c.ref.t; });
    var rc = o && o.cols.find(function (x) { return x.id === c.ref.c; });
    if (!o || !rc) return '-- FK de ' + c.name + ' sem destino válido';
    return 'ALTER TABLE ' + qn(tb.schema || 'public', tb.name) + ' ADD CONSTRAINT ' + q(tb.name + '_' + c.name + '_fkey') +
      ' FOREIGN KEY (' + q(c.name) + ') REFERENCES ' + qn(o.schema || 'public', o.name) + ' (' + q(rc.name) + ')' +
      (c.del && c.del !== 'NO ACTION' ? ' ON DELETE ' + c.del : '') + ';';
  }
  /* SQL que leva o banco da versão "a" para o modelo "b" */
  function migrationSQL(a, b) {
    var d = diffModels(a, b), L = [];
    L.push('-- Migração gerada pelo MADB: de uma versão anterior para o modelo atual');
    L.push('-- Revise antes de executar. Linhas marcadas com CUIDADO apagam dados e vêm comentadas.');
    var schA = {};
    a.tables.forEach(function (t) { schA[t.schema || 'public'] = 1; });
    (a.schemas || []).forEach(function (s) { schA[s.name] = 1; });
    var novos = {};
    (b.schemas || []).forEach(function (s) { novos[s.name] = 1; });
    b.tables.forEach(function (t) { novos[t.schema || 'public'] = 1; });
    b.enums.forEach(function (e) { novos[e.schema || 'public'] = 1; });
    Object.keys(novos).forEach(function (s) { if (!schA[s] && s !== 'public') L.push('CREATE SCHEMA IF NOT EXISTS ' + q(s) + ';'); });
    var enA = {};
    a.enums.forEach(function (e) { enA[(e.schema || 'public') + '.' + e.name] = e; });
    b.enums.forEach(function (e) {
      var k = (e.schema || 'public') + '.' + e.name, o = enA[k];
      if (!o) { L.push('CREATE TYPE ' + qn(e.schema || 'public', e.name) + ' AS ENUM (' + e.values.map(function (v) { return lit(v); }).join(', ') + ');'); return; }
      e.values.forEach(function (v) { if (o.values.indexOf(v) < 0) L.push('ALTER TYPE ' + qn(e.schema || 'public', e.name) + ' ADD VALUE IF NOT EXISTS ' + lit(v) + ';'); });
      o.values.forEach(function (v) { if (e.values.indexOf(v) < 0) L.push('-- CUIDADO: o valor ' + lit(v) + ' saiu do enum ' + k + '; o PostgreSQL não remove valor de enum sem recriar o tipo.'); });
    });
    a.enums.forEach(function (e) {
      var k = (e.schema || 'public') + '.' + e.name;
      if (!b.enums.some(function (x) { return (x.schema || 'public') + '.' + x.name === k; })) L.push('-- CUIDADO: enum ' + k + ' saiu do modelo.\n-- DROP TYPE ' + qn(e.schema || 'public', e.name) + ';');
    });
    if (d.tabelasNovas.length) {
      var ids = {};
      d.tabelasNovas.forEach(function (t) { ids[t.id] = 1; });
      var sub = JSON.parse(JSON.stringify(b));
      sub.enums = []; sub.schemas = []; sub.functions = b.functions || [];
      sub.tables = b.tables.filter(function (t) { return ids[t.id]; }).map(function (t) {
        var x = JSON.parse(JSON.stringify(t));
        x.cols.forEach(function (c) { if (c.ref && !ids[c.ref.t]) c.ref = null; });
        x.constraints = (x.constraints || []).filter(function (k) { return k.kind !== 'fk' || ids[k.ref.t]; });
        if (!x.constraints.length) delete x.constraints;
        return x;
      });
      var sql = toSQL(sub, {}).split('\n').filter(function (l) { return !/^-- Gerado por/.test(l); }).join('\n');
      L.push(sql);
      d.tabelasNovas.forEach(function (t) {
        t.cols.forEach(function (c) { if (c.ref && !ids[c.ref.t]) L.push(fkStmt(t, c, b)); });
      });
    }
    d.tabelasRemovidas.forEach(function (t) {
      L.push('-- CUIDADO: tabela ' + chaveTab(t) + ' saiu do modelo. Apaga dados.\n-- DROP TABLE ' + qn(t.schema || 'public', t.name) + ';');
    });
    d.alteradas.forEach(function (x) {
      var tb = x.tabela, nome = qn(tb.schema || 'public', tb.name);
      x.colNovas.forEach(function (c) {
        var s = 'ALTER TABLE ' + nome + ' ADD COLUMN ' + q(c.name) + ' ' + c.type + (c.nn || c.pk ? ' NOT NULL' : '') + (c.def ? ' DEFAULT ' + c.def : '') + ';';
        if (c.nn && !c.def && !c.pk) s += ' -- atenção: NOT NULL sem DEFAULT falha se a tabela já tiver linhas';
        L.push(s);
        if (c.ref) L.push(fkStmt(tb, c, b));
      });
      x.colRemovidas.forEach(function (c) {
        L.push('-- CUIDADO: coluna ' + c.name + ' saiu de ' + chaveTab(tb) + '. Apaga dados.\n-- ALTER TABLE ' + nome + ' DROP COLUMN ' + q(c.name) + ';');
      });
      x.colAlteradas.forEach(function (r) {
        var ant = r.ant, novo = r.novo, mud = r.mud;
        if (mud.indexOf('tipo') >= 0) L.push('ALTER TABLE ' + nome + ' ALTER COLUMN ' + q(novo.name) + ' TYPE ' + novo.type + ' USING ' + q(novo.name) + '::' + novo.type + ';');
        if (mud.indexOf('nn') >= 0) L.push('ALTER TABLE ' + nome + ' ALTER COLUMN ' + q(novo.name) + (novo.nn || novo.pk ? ' SET' : ' DROP') + ' NOT NULL;');
        if (mud.indexOf('default') >= 0) L.push('ALTER TABLE ' + nome + ' ALTER COLUMN ' + q(novo.name) + (novo.def ? ' SET DEFAULT ' + novo.def : ' DROP DEFAULT') + ';');
        if (mud.indexOf('fk') >= 0) {
          if (ant.ref) L.push('ALTER TABLE ' + nome + ' DROP CONSTRAINT IF EXISTS ' + q(tb.name + '_' + ant.name + '_fkey') + ';');
          if (novo.ref) L.push(fkStmt(tb, novo, b));
        }
        if (mud.indexOf('uq') >= 0) L.push(novo.uq ? 'ALTER TABLE ' + nome + ' ADD UNIQUE (' + q(novo.name) + ');' : '-- UNIQUE de ' + novo.name + ' removido: localize o nome da restrição no banco e use DROP CONSTRAINT.');
      });
    });
    return L.join('\n') + '\n';
  }
  /* dicionário de dados em HTML (pode ser impresso como PDF) */
  function dicionarioHTML(m) {
    var e = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var tb = function (id) { return m.tables.find(function (x) { return x.id === id; }); };
    var cn = function (t, id) { var c = t.cols.find(function (x) { return x.id === id; }); return c ? c.name : '?'; };
    var h = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dicionário de dados</title><style>' +
      'body{font:14px system-ui,sans-serif;margin:24px;color:#1c2330}h1{font-size:22px}h2{margin:28px 0 6px;font-size:16px}table{border-collapse:collapse;width:100%;margin-bottom:8px}' +
      'th,td{border:1px solid #d9dde3;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f0f2f5}code{font:13px ui-monospace,Consolas,monospace}.muted{color:#667085}' +
      '@media print{h2{break-after:avoid}table{break-inside:auto}tr{break-inside:avoid}}</style></head><body>';
    h += '<h1>Dicionário de dados</h1><p class="muted">Gerado pelo MADB em ' + e(new Date().toLocaleString('pt-BR')) + ' · ' + m.tables.length + ' tabela(s)</p>';
    m.tables.forEach(function (t) {
      h += '<h2><code>' + e(chaveTab(t)) + '</code></h2>' + (t.comment ? '<p>' + e(t.comment) + '</p>' : '');
      h += '<table><tr><th>Coluna</th><th>Tipo</th><th>Chave</th><th>Obrigatório</th><th>Padrão</th><th>Referência</th><th>Comentário</th></tr>';
      t.cols.forEach(function (c) {
        var ref = '';
        if (c.ref) { var o = tb(c.ref.t); ref = o ? e(chaveTab(o) + '.' + cn(o, c.ref.c)) + ' (' + e(c.del || 'NO ACTION') + ')' : '?'; }
        var chave = [c.pk ? 'PK' : '', c.uq ? 'UNIQUE' : ''].filter(Boolean).join(' ');
        h += '<tr><td><code>' + e(c.name) + '</code></td><td>' + e(c.type) + '</td><td>' + e(chave) + '</td><td>' + (c.nn || c.pk ? 'sim' : 'não') + '</td><td>' + e(c.def || '') + '</td><td>' + ref + '</td><td>' + e(c.comment || '') + '</td></tr>';
      });
      h += '</table>';
      if (t.constraints && t.constraints.length) h += '<p><b>Restrições:</b> ' + t.constraints.map(function (k) { return e(k.name || k.kind) + ' (' + e(k.kind) + ')'; }).join(', ') + '</p>';
      if (t.indexes && t.indexes.length) h += '<p><b>Índices:</b> ' + t.indexes.map(function (x) { return e(x.name); }).join(', ') + '</p>';
    });
    if (m.enums && m.enums.length) {
      h += '<h2>Enums</h2>';
      m.enums.forEach(function (en) { h += '<p><code>' + e((en.schema || 'public') + '.' + en.name) + '</code>: ' + en.values.map(function (v) { return e(v); }).join(', ') + '</p>'; });
    }
    return h + '</body></html>';
  }
  function emptyModel() { return { version: FORMAT_VERSION, options: {}, schemas: [], enums: [], functions: [], tables: [] }; }

  return {
    FORMAT_VERSION: FORMAT_VERSION, DEL_ACTIONS: DEL_ACTIONS, TRIGGER_EVENTS: TRIGGER_EVENTS, TRIGGER_TIMING: TRIGGER_TIMING, PARTITION_METHODS: PARTITION_METHODS,
    parseJSON: parseJSON, normalize: normalize, validate: validate, load: load, loadObject: loadObject,
    serialize: serialize, repair: repair, exportJSON: exportJSON, toSQL: toSQL, toMermaid: toMermaid, autoLayout: autoLayout, tableHeight: tableHeight,
    newId: newId, findTable: findTable, findCol: findCol, tableById: tableById, colById: colById, fkList: fkList, summary: summary, emptyModel: emptyModel,
    fromDDL: fromDDL, looksLikeDDL: looksLikeDDL, diffModels: diffModels, resumoDiff: resumoDiff, migrationSQL: migrationSQL, dicionarioHTML: dicionarioHTML,
    stableStringify: stableStringify, clone: clone, baseType: baseType, q: q, qn: qn, tname: tname, hasUniqueOn: hasUniqueOn, prune: prune
  };
});
