/* =============================================================
 * mapio.js —— 地图存档的读写与版本兼容
 *
 * 存档格式（当前 v3）：
 *   {
 *     "format": "bingqi-map",
 *     "version": 3,
 *     "mode": "attack" | "contest",
 *     "cols": 12, "rows": 9,
 *     "terrains": ["plain", "road", ...],   // 写文件时地形表的顺序
 *     "cells": [0, 0, 3, ...],              // 行优先，数字是 terrains 里的下标
 *     "rules": { "city": { move, moveMech, protect, blocksSight, urban, riverReset, chaos } },
 *     "grid":  { "move": [...], "moveMech": [...], "protect": [...] },  // 逐格属性，与 cells 同序
 *     "deploy": {
 *       "spawn": [c,r], "hqA": [c,r], "hqD": [c,r], "zone": [[c,r], ...],
 *       "spawnD": [c,r],                                // 防守方出生点（增援进场）
 *       "airA": [[c,r], ...], "airD": [[c,r], ...],     // 双方飞机进场点（只能在地图边缘）
 *       "buildings": [[c,r,"hqA"], ...]                 // 建筑（可破坏），一格一个；hqA/hqD 同时写进老字段
 *     },
 *     "phases": { "a": 1, "b": 4, "c": 9, "d": null, ... "g": null },  // 阶段开始的大回合（A~G）；null = 没有该阶段
 *     "reinforce": { "b": { "infantry": 1, "armor": 0 }, "c": { "infantry": 0, "armor": 2 } },  // 每阶段可增援的师数量
 *     "corps": { "a": { "round": 12, "type": "armor" }, "d": null },  // 每方最多投入一个军（第 12 回合到的装甲军）
 *     "facing": 0,                            // 默认朝向 0–5（东/东北/西北/西/西南/东南）
 *     "roundLimit": 10,                       // 回合上限：打到第 10 回合结束就收场；null / 缺省 = 不限
 *     "holes": [37, 38]                       // 不存在的格子下标（行优先）；没有挖空时不写这个字段
 *   }
 *
 * 形状规则：地图永远是 cols×rows 的矩形网格，`holes` 里的下标表示"这一格不存在"，
 *   用来做非矩形（L 形、斜角、挖洞）地图。读取方应把 holes 当成空格：
 *   不能放单位、不算地形、不能作为移动/视线的通路。没有 holes 字段就是完整矩形。
 *
 * 阶段规则：第 1 大回合固定是 A 阶段；B、C 的开始回合由每张地图单独设置。
 *   b 必须 ≥ 2，c 必须 > b；不合法会被纠正（见 normalizePhases）。
 *   这是可选字段，老地图没有 phases 时按「只有 A 阶段」处理。
 *
 * 朝向规则：单位放上地图后的初始朝向，0–5 依次是 东、东北、西北、西、西南、东南，
 *   与 HexGrid 的 DIRS 下标一致（按默认视角「列向右、行向上」看到的方位）。
 *   可选字段，缺省为 0（东）。
 *
 * 坐标约定（地图编辑器、小程序、线上对战都必须一致）：
 *   [列, 行] 都从 0 开始；列 0 在最左，行 0 在最下 —— 也就是**左下角为原点**，
 *   列号向右增大、行号向上增大。默认视角就是按这个方向摆的，
 *   所以 [0, 4] 会出现在左下角，[cols-1, rows-1] 出现在右上角。
 *
 * 兼容原则（以后改版请遵守）：
 *   1. 只新增字段，不改名/不删除 cols、rows、cells、terrains。旧程序读到多余字段会忽略。
 *   2. cells 里的数字一律先经「文件自带的 terrains 列表」翻译成 id，再映射到当前版本。
 *      —— 这样即使以后往地形表中间插一条、或调整顺序，旧地图也不会错位。
 *   3. 地形被删掉时，在 ALIASES 里写一条「旧 id → 新 id」，老地图照旧打开；
 *      没有别名且当前版本也没有该 id 时，退回平原并给出提示，不会报错。
 *   4. 新增地形请追加到 terrain.js 末尾，不要插在中间（有第 2 条兜底，但追加最省事）。
 * ============================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MapIO = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FORMAT = 'bingqi-map';
  const VERSION = 3;              // v3 起有 rules / grid 格子属性（v1、v2 文件照常读）
  const MAX_DIM = 400;            // 单边格数上限（宽松，避免以后放大尺寸读不进来）

  /* 旧地形 id → 新 id。目前没有删改过地形，留空即可。
   * 例：以后把「铁路」并入「道路」时写 { rail: 'road' }。 */
  const ALIASES = {};

  function resolveId(id, tIndex) {
    let cur = String(id);
    for (let i = 0; i < 8 && ALIASES[cur]; i++) cur = ALIASES[cur];
    if (tIndex[cur] != null) return { index: tIndex[cur], missing: false };
    return { index: null, missing: true };
  }

  function clampDim(v) {
    const n = Math.floor(Number(v));
    if (!isFinite(n) || n < 1) return 0;
    return Math.min(MAX_DIM, n);
  }

  /* ---------- 部署标记 ---------- */

  const MODE_IDS = { attack: 1, contest: 1 };

  function point(v, cols, rows) {
    if (!Array.isArray(v) || v.length < 2) return null;
    const c = Math.floor(Number(v[0])), r = Math.floor(Number(v[1]));
    if (!isFinite(c) || !isFinite(r) || c < 0 || r < 0 || c >= cols || r >= rows) return null;
    return { c: c, r: r };
  }

  function serializeDeploy(d, cols) {
    if (!d) return null;
    const out = {
      spawns: (d.spawns && d.spawns.length ? d.spawns : (d.spawn ? [d.spawn] : []))
        .map(function (p) { return [p.c, p.r]; }),
      spawnsD: (d.spawnsD && d.spawnsD.length ? d.spawnsD : (d.spawnD ? [d.spawnD] : []))
        .map(function (p) { return [p.c, p.r]; }),
      hqA: d.hqA ? [d.hqA.c, d.hqA.r] : null,
      hqD: d.hqD ? [d.hqD.c, d.hqD.r] : null,
      hqs: (d.hqs && d.hqs.length ? d.hqs : (d.hqA ? [d.hqA] : []))
        .map(function (p) { return [p.c, p.r]; }),
      hqsD: (d.hqsD && d.hqsD.length ? d.hqsD : (d.hqD ? [d.hqD] : []))
        .map(function (p) { return [p.c, p.r]; }),
      zone: [],
    };
    if (d.zone && d.zone.size) {
      const pts = [];
      d.zone.forEach(function (idx) { pts.push([idx % cols, Math.floor(idx / cols)]); });
      pts.sort(function (a, b) { return a[1] - b[1] || a[0] - b[0]; });
      out.zone = pts;
    }
    // 飞机进场点（双方各自可以多个）
    if (d.airA && d.airA.length) out.airA = d.airA.map(function (p) { return [p.c, p.r]; });
    if (d.airD && d.airD.length) out.airD = d.airD.map(function (p) { return [p.c, p.r]; });
    // 建筑：攻略上建筑才是权威，但老字段 hqA/hqD 还要写，线上对战那边在读
    if (d.buildings && d.buildings.length) {
      out.buildings = d.buildings.map(function (b) { return [b.c, b.r, b.t]; });
      ['hqA', 'hqD'].forEach(function (t) {
        const b = d.buildings.filter(function (x) { return x.t === t; })[0];
        if (b) out[t] = [b.c, b.r];
        else if (out[t]) out[t] = null;      // 建筑里没有就别再保留旧的
      });
    }
    return out;
  }

  function parseDeploy(raw, cols, rows, warnings) {
    const d = { spawn: null, spawnD: null, spawns: [], spawnsD: [], hqA: null, hqD: null, hqs: [], hqsD: [], zone: new Set(), airA: [], airD: [], buildings: [] };
    if (!raw || typeof raw !== 'object') return d;

    function spawnList(primary, listKey) {
      const out = [];
      const seen = {};
      const add = function (v) {
        const p = point(v, cols, rows);
        if (!p) return;
        const k = p.r * cols + p.c;
        if (seen[k]) return;
        seen[k] = true;
        out.push(p);
      };
      if (Array.isArray(raw[listKey])) raw[listKey].forEach(add);
      if (Array.isArray(primary) && primary.length && Array.isArray(primary[0])) {
        primary.forEach(add);
      } else if (primary) {
        add(primary);
      }
      return out;
    }
    d.spawns = spawnList(raw.spawn, 'spawns');
    d.spawnsD = spawnList(raw.spawnD, 'spawnsD');
    d.spawn = d.spawns[0] || null;
    d.spawnD = d.spawnsD[0] || null;
    d.hqs = spawnList(raw.hqA, 'hqs');
    d.hqsD = spawnList(raw.hqD, 'hqsD');
    d.hqA = d.hqs[0] || null;
    d.hqD = d.hqsD[0] || null;

    let dropped = 0;
    if (Array.isArray(raw.zone)) {
      raw.zone.forEach(function (v) {
        const p = point(v, cols, rows);
        if (p) d.zone.add(p.r * cols + p.c); else dropped++;
      });
    }
    if (dropped) warnings.push('部署区有 ' + dropped + ' 格超出地图范围，已忽略');

    let airDropped = 0;
    ['airA', 'airD'].forEach(function (key) {
      if (!Array.isArray(raw[key])) return;
      const seen = {};
      raw[key].forEach(function (v) {
        const p = point(v, cols, rows);
        if (!p) { airDropped++; return; }
        const k = p.r * cols + p.c;
        if (seen[k]) return;
        seen[k] = 1;
        d[key].push(p);
      });
    });
    if (airDropped) warnings.push('飞机进场点有 ' + airDropped + ' 个超出地图范围，已忽略');

    /* 建筑：[[c,r,type], ...] */
    let bDropped = 0;
    if (Array.isArray(raw.buildings)) {
      const seen = {};
      raw.buildings.forEach(function (v) {
        if (!Array.isArray(v) || v.length < 3) { bDropped++; return; }
        const p = point([v[0], v[1]], cols, rows);
        const t = String(v[2] || '');
        if (!p || !t) { bDropped++; return; }
        const k = p.r * cols + p.c;
        const exist = d.buildings.filter(function (b) { return b.c === p.c && b.r === p.r; })[0];
        if (exist) { exist.t = t; return; }        // 同一格后来的覆盖前面的
        d.buildings.push({ c: p.c, r: p.r, t: t });
      });
    }
    if (bDropped) warnings.push('建筑有 ' + bDropped + ' 条格式不对，已忽略');

    /* 老地图：指挥部写在 deploy.hqA / hqD 里，迁移成建筑 */
    if (!d.buildings.length) {
      if (d.hqA) d.buildings.push({ c: d.hqA.c, r: d.hqA.r, t: 'hqA' });
      if (d.hqD) d.buildings.push({ c: d.hqD.c, r: d.hqD.r, t: 'hqD' });
    }
    // 保持一致：老字段跟着建筑走
    ['hqA', 'hqD'].forEach(function (t) {
      const b = d.buildings.filter(function (x) { return x.t === t; })[0];
      d[t] = b ? { c: b.c, r: b.r } : null;
    });
    const dupCell = {};
    d.buildings.forEach(function (b) { dupCell[b.r * cols + b.c] = 1; });
    return d;
  }

  /* ---------- 格子属性 ---------- */

  function ruleOf(t) {
    const r = t.rule || {};
    return {
      move: typeof r.move === 'number' ? r.move : 1,
      moveMech: typeof r.moveMech === 'number' ? r.moveMech : (typeof r.move === 'number' ? r.move : 1),
      protect: typeof r.protect === 'number' ? r.protect : 0,
      blocksSight: !!r.blocksSight,
      urban: !!r.urban,
      riverReset: !!r.riverReset,
      chaos: typeof r.chaos === 'number' ? r.chaos : 0,
    };
  }

  /* 地形 → 属性表（写进文件，方便别的程序读懂，也方便人肉查看） */
  function ruleTable(terrains) {
    const out = {};
    terrains.forEach(function (t) { out[t.id] = ruleOf(t); });
    return out;
  }

  /* 逐格解析属性：和 cells 同序、行优先 */
  function cellGrid(cells, terrains) {
    const n = cells.length;
    const move = new Array(n);
    const moveMech = new Array(n);
    const protect = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = ruleOf(terrains[cells[i]] || terrains[0]);
      move[i] = r.move;
      moveMech[i] = r.moveMech;
      protect[i] = r.protect;
    }
    return { move: move, moveMech: moveMech, protect: protect };
  }

  function sameGrid(a, b) {
    if (!b || !Array.isArray(b.move) || !Array.isArray(b.protect)) return false;
    const n = a.move.length;
    if (b.move.length !== n || b.protect.length !== n) return false;
    for (let i = 0; i < n; i++) {
      if (a.move[i] !== b.move[i]) return false;
      if (a.protect[i] !== b.protect[i]) return false;
      if (Array.isArray(b.moveMech) && b.moveMech.length === n && a.moveMech[i] !== b.moveMech[i]) return false;
    }
    return true;
  }

  /* ---------- 写出 ---------- */
  /* ---------- 阶段（A / B / C） ----------
   * 规则：第 1 大回合固定是 A 阶段开始；B、C 的开始回合由地图单独设置。
   * 数据结构：{ a: 1, b: 4|null, c: 9|null }，null = 这张图没有该阶段。
   * 这是可选字段：老地图没有 phases 时按 {a:1,b:null,c:null} 处理。 */

  const DEFAULT_PHASES = { a: 1, b: null, c: null };
  const MAX_ROUND = 99;

  function toRound(v, min) {
    const n = Math.floor(Number(v));
    if (!isFinite(n)) return null;
    if (n < min || n > MAX_ROUND) return null;
    return n;
  }

  /* ---------- 默认朝向 ----------
   * 单位放上地图后的初始朝向，0–5 对应六条边，和 HexGrid 的 DIRS 下标一致：
   *   0 东 · 1 东北 · 2 西北 · 3 西 · 4 西南 · 5 东南   （按画面上看到的方位，
   *   因为地图默认视角列向右、行向上，和 DIRS 的下标正好一一对应）
   * 这是可选字段，老地图没有 facing 时为 0。 */

  const DEFAULT_FACING = 0;
  const FACING_NAMES = ['东', '东北', '西北', '西', '西南', '东南'];

  function normalizeFacing(v) {
    const n = Math.floor(Number(v));
    if (!isFinite(n)) return DEFAULT_FACING;
    return ((n % 6) + 6) % 6;
  }

  function facingName(v) {
    return FACING_NAMES[normalizeFacing(v)];
  }

  /* ---------- 地图形状（挖空 / 补格）----------
   * 地图永远是 cols×rows 的矩形网格，能被删掉的格子记在可选字段 `holes` 里（下标数组，行优先）。
   * 好处：cols/rows/cells/下标算法全都不用变，老程序和别的模块读到的仍是一张完整矩形图，
   * 只是某些下标"不存在"。运行时用 absent 掩码（Uint8Array，1 = 不存在）方便 O(1) 判断。 */

  function absentToHoles(absent) {
    if (!absent) return [];
    const out = [];
    for (let i = 0; i < absent.length; i++) if (absent[i]) out.push(i);
    return out;
  }

  function holesToAbsent(holes, cols, rows, warnings) {
    const n = cols * rows;
    const absent = new Uint8Array(n);
    if (!Array.isArray(holes) || !holes.length) return absent;
    let bad = 0, dup = 0;
    holes.forEach(function (v) {
      const i = Math.floor(Number(v));
      if (!isFinite(i) || i < 0 || i >= n) { bad++; return; }
      if (absent[i]) { dup++; return; }
      absent[i] = 1;
    });
    if (bad) warnings.push('有 ' + bad + ' 个挖空下标超出地图范围，已忽略');
    if (dup) warnings.push('有 ' + dup + ' 个重复的挖空下标，已去重');
    return absent;
  }

  /* 矩形地图的"边界格"：至少有一个相邻格是不存在的或出界 */
  function isEdgeCell(absent, cols, rows, c, r, neighbors) {
    if (!neighbors) return c === 0 || r === 0 || c === cols - 1 || r === rows - 1;
    const nb = neighbors(c, r);
    for (let i = 0; i < nb.length; i++) {
      // HexGrid.neighbors 返回的是 [c, r] 数组，这里两种形状都兼容
      const n = nb[i];
      const nc = Array.isArray(n) ? n[0] : n.c;
      const nr = Array.isArray(n) ? n[1] : n.r;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) return true;
      if (absent && absent[nr * cols + nc]) return true;
    }
    return false;
  }

  /* ---------- 回合上限 ----------
   * roundLimit：打到第几大回合结束时游戏结束。null = 不限。
   * 可选字段，老地图没有就当"不限"。 */

  const MAX_ROUND_LIMIT = 999;

  function normalizeRoundLimit(v) {
    if (v == null || v === '') return null;
    const n = Math.floor(Number(v));
    if (!isFinite(n) || n < 1) return null;
    return Math.min(n, MAX_ROUND_LIMIT);
  }

  /* 语义（明确下来，避免各方理解不一致）：
   *   roundLimit = N 表示「第 N 大回合打完之后收场」，也就是说 1..N 这些回合都完整打。
   *   传入的 round 是「刚刚打完的那个大回合」，不是「即将开始的回合」。
   *   例：limit 12 → 打完第 11 回合返回 false；打完第 12 回合返回 true。
   * 胜负怎么判（占点 / 积分 / 存活）不在地图里定，由对战逻辑决定；地图只负责给出这个事实。 */
  function isGameOver(p, roundLimit, roundJustFinished) {
    const lim = normalizeRoundLimit(roundLimit);
    if (lim == null) return false;
    return Math.floor(Number(roundJustFinished) || 1) >= lim;
  }

  /* 还剩几个大回合（已打完 round 时）；不限时返回 null */
  function roundsLeft(roundLimit, round) {
    const lim = normalizeRoundLimit(roundLimit);
    if (lim == null) return null;
    return Math.max(0, lim - Math.floor(Number(round) || 0));
  }

  /* 规整成合法配置：A 恒为 1；B ≥ 2；C ≥ B+1；C 存在时 B 必须存在 */
  /* 阶段 A~G：A 固定第 1 回合起；B 之后每个都要比前一个晚，且必须按顺序填（中间不能空） */
  const PHASE_IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

  function normalizePhases(p) {
    const out = { a: 1, b: null, c: null, d: null, e: null, f: null, g: null };
    if (!p || typeof p !== 'object') return out;
    let prev = 1;
    for (let i = 1; i < PHASE_IDS.length; i++) {
      const id = PHASE_IDS[i];
      const v = toRound(p[id], prev + 1);
      if (v == null) break;              // 中间断了，后面的阶段都不成立
      out[id] = v;
      prev = v;
    }
    return out;
  }

  /* 第 round 大回合属于哪个阶段；返回 'a' ~ 'g' */
  function phaseOfRound(p, round) {
    const ph = normalizePhases(p);
    const n = Math.max(1, Math.floor(Number(round) || 1));
    let cur = 'a';
    for (let i = 1; i < PHASE_IDS.length; i++) {
      const id = PHASE_IDS[i];
      if (ph[id] != null && n >= ph[id]) cur = id;
    }
    return cur;
  }

  /* ---------- 每阶段的增援配置 ----------
   * reinforce: { b: { infantry: 1, armor: 0 }, c: { infantry: 0, armor: 2 } }
   * 只对「存在的阶段」有意义；数量 0–9，超了截断。
   * 含义：进入这个阶段时可以额外带来的师数量（步兵师 / 装甲师）。 */
  const MAX_REINFORCE = 9;

  function toCount(v) {
    const n = Math.floor(Number(v));
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(n, MAX_REINFORCE);
  }

  function normalizeReinforce(rf, phases) {
    const out = {};
    if (!rf || typeof rf !== 'object') return out;
    Object.keys(rf).forEach(function (key) {
      const src = rf[key];
      if (!src || typeof src !== 'object') return;
      const inf = toCount(src.infantry);
      const arm = toCount(src.armor);
      if (inf || arm) out[key] = { infantry: inf, armor: arm };
    });
    return out;
  }

  /* ---------- 「军」的投入 ----------
   * corps: { a: { round: 12, type: 'armor' }, d: { round: 9, type: 'infantry' } }
   * 每方最多一个军；round = 第几大回合开始时到场；type = 'infantry' | 'armor'
   * 没填的一方为 null。 */
  const CORPS_TYPES = ['infantry', 'armor'];

  function normalizeOneCorps(v, cols) {
    if (!v || typeof v !== 'object') return null;
    const round = Math.floor(Number(v.round));
    if (!isFinite(round) || round < 1) return null;
    const type = CORPS_TYPES.indexOf(v.type) >= 0 ? v.type : 'infantry';
    return { round: Math.min(round, 999), type: type };
  }

  function normalizeCorps(raw) {
    const out = { a: null, d: null };
    if (!raw || typeof raw !== 'object') return out;
    out.a = normalizeOneCorps(raw.a);
    out.d = normalizeOneCorps(raw.d);
    return out;
  }

  function serializeCorps(raw) {
    const c = normalizeCorps(raw);
    if (!c.a && !c.d) return null;
    const out = {};
    if (c.a) out.a = { round: c.a.round, type: c.a.type };
    if (c.d) out.d = { round: c.d.round, type: c.d.type };
    return out;
  }


  function serializePhases(p) {
    const ph = normalizePhases(p);
    const out = {};
    PHASE_IDS.forEach(function (id) { out[id] = ph[id]; });
    return out;
  }

  function serializeReinforce(rf, phases) {
    const r = normalizeReinforce(rf, phases);
    return Object.keys(r).length ? r : null;
  }

  /* ---------- 写出 ---------- */
  function serialize(map, terrains) {
    const mode = MODE_IDS[map.mode] ? map.mode : 'attack';
    const out = {
      format: FORMAT,
      version: VERSION,
      app: 'bingqi-map-editor',
      savedAt: new Date().toISOString(),
      cols: map.cols,
      rows: map.rows,
      mode: mode,
      terrains: terrains.map(function (t) { return t.id; }),
      cells: Array.from(map.cells),
      rules: ruleTable(terrains),
      grid: cellGrid(map.cells, terrains),
      phases: serializePhases(map.phases),
      reinforce: serializeReinforce(map.reinforce, map.phases),
      corps: serializeCorps(map.corps),
      facing: normalizeFacing(map.facing),
      roundLimit: normalizeRoundLimit(map.roundLimit),
    };
    const holes = absentToHoles(map.absent);
    if (holes.length) out.holes = holes;
    // 标记（出生点 / 指挥部 / 部署区 / 飞机进场点）两种模式都写：飞机进场点与模式无关
    const dep = serializeDeploy(map.deploy, map.cols);
    if (dep) out.deploy = dep;
    return out;
  }

  /* ---------- 读入 ----------
   * 返回 { cols, rows, cells: Uint8Array, warnings: string[] }
   * 只有真正无法处理的情况才抛错（结构损坏、格子数量对不上）。
   */
  function parse(raw, terrains, tIndex) {
    const warnings = [];
    if (!raw || typeof raw !== 'object') throw new Error('文件内容不是有效的 JSON 对象');

    if (raw.format == null) {
      warnings.push('文件缺少 format 标记，按地图文件处理');
    } else if (raw.format !== FORMAT) {
      throw new Error('这不是兵棋地图文件（format = ' + raw.format + '）');
    }

    const ver = Number(raw.version) || 1;
    if (ver > VERSION) {
      warnings.push('文件是 v' + ver + '（本程序 v' + VERSION + '），新增的内容可能读不到');
    }

    const cols = clampDim(raw.cols);
    const rows = clampDim(raw.rows);
    if (!cols || !rows) throw new Error('缺少或非法的地图尺寸（cols / rows）');
    if (!Array.isArray(raw.cells)) throw new Error('缺少 cells 格子数据');
    if (raw.cells.length !== cols * rows) {
      throw new Error('格子数量与尺寸不匹配：' + raw.cells.length + ' 个格子，但 ' +
        cols + ' × ' + rows + ' = ' + (cols * rows));
    }

    // 文件自带的地形顺序；没有就退回「按当前顺序解释」
    const fileTerrains = Array.isArray(raw.terrains)
      ? raw.terrains.map(function (x) { return String(x); })
      : null;
    if (!fileTerrains) warnings.push('文件未记录地形表，按当前顺序解释数字');

    const plainIndex = tIndex.plain != null ? tIndex.plain : 0;
    const cells = new Uint8Array(cols * rows);
    const missing = Object.create(null);
    let missingCount = 0;

    for (let i = 0; i < cells.length; i++) {
      const v = raw.cells[i];
      let id = null;

      if (typeof v === 'number') {
        if (!isFinite(v) || v < 0 || Math.floor(v) !== v) { id = null; }
        else if (fileTerrains) { id = fileTerrains[v] != null ? fileTerrains[v] : null; }
        else { id = terrains[v] ? terrains[v].id : null; }
      } else if (typeof v === 'string') {
        id = v;
      }

      if (id == null) {
        cells[i] = plainIndex;
        missingCount++;
        missing['(空)'] = (missing['(空)'] || 0) + 1;
        continue;
      }

      const r = resolveId(id, tIndex);
      if (r.missing) {
        cells[i] = plainIndex;
        missingCount++;
        missing[id] = (missing[id] || 0) + 1;
      } else {
        cells[i] = r.index;
      }
    }

    if (missingCount) {
      const detail = Object.keys(missing).map(function (id) {
        const t = terrains.filter(function (x) { return x.id === id; })[0];
        return (t ? t.name : '「' + id + '」') + ' × ' + missing[id];
      }).join('、');
      warnings.push('有 ' + missingCount + ' 格的地形在当前版本不存在，已按平原打开：' + detail);
    }

    const mode = raw.mode === 'contest' ? 'contest' : 'attack';
    if (raw.mode != null && mode !== raw.mode) {
      warnings.push('文件里的模式「' + raw.mode + '」不认识，按攻防战打开');
    }
    const deploy = parseDeploy(raw.deploy, cols, rows, warnings);

    /* 阶段：缺省 = A 从第 1 回合开始，没有 B/C */
    const phases = normalizePhases(raw.phases);
    if (raw.phases && typeof raw.phases === 'object') {
      const wantB = raw.phases.b, wantC = raw.phases.c;
      if ((wantB != null && phases.b !== wantB) || (wantC != null && phases.c !== wantC)) {
        warnings.push('阶段起始回合不合法，已按 A=1 / B≥2 / C>B 修正');
      }
    }

    /* 格子属性：始终以 cells 里的地形为准重算。
     * 文件自带的 grid 只做校验——手改过 cells 却没重算属性时，这里会提示。 */
    const grid = cellGrid(cells, terrains);
    if (raw.grid && !sameGrid(grid, raw.grid)) {
      warnings.push('文件里的格子属性与地形对不上，已按地形重新计算');
    }

    /* 每阶段增援配置（可选） */
    const reinforce = normalizeReinforce(raw.reinforce, phases);
    /* 「军」的投入（可选，每方最多一个） */
    const corps = normalizeCorps(raw.corps);

    /* 回合上限：非法值当"不限"，给个提示 */
    const roundLimit = normalizeRoundLimit(raw.roundLimit);
    if (raw.roundLimit != null && raw.roundLimit !== '' && roundLimit == null) {
      warnings.push('回合上限不合法，已按「不限」处理');
    }

    /* 地图形状：holes 里的下标表示"这格不存在"，其余都是正常格 */
    const absent = holesToAbsent(raw.holes, cols, rows, warnings);

    return {
      cols: cols, rows: rows, cells: cells, mode: mode, deploy: deploy,
      phases: phases, reinforce: reinforce, corps: corps, facing: normalizeFacing(raw.facing),
      roundLimit: roundLimit,
      absent: absent,
      grid: grid, rules: ruleTable(terrains), warnings: warnings,
    };
  }

  /* ---------- 浏览器本地存档 ---------- */
  const SAVE_KEY = 'bingqi-map-editor:v1';

  function saveLocal(map, terrains) {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(serialize(map, terrains)));
      return true;
    } catch (e) {
      return false;   // 隐私模式 / 配额满
    }
  }

  function readLocal() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function clearLocal() {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
  }

  return {
    FORMAT: FORMAT,
    VERSION: VERSION,
    MAX_DIM: MAX_DIM,
    SAVE_KEY: SAVE_KEY,
    serialize: serialize,
    parse: parse,
    DEFAULT_PHASES: DEFAULT_PHASES,
    PHASE_IDS: PHASE_IDS,
    normalizePhases: normalizePhases,
    normalizeReinforce: normalizeReinforce,
    normalizeCorps: normalizeCorps,
    CORPS_TYPES: CORPS_TYPES,
    normalizeRoundLimit: normalizeRoundLimit,
    isGameOver: isGameOver,
    roundsLeft: roundsLeft,
    MAX_ROUND_LIMIT: MAX_ROUND_LIMIT,
    phaseOfRound: phaseOfRound,
    DEFAULT_FACING: DEFAULT_FACING,
    FACING_NAMES: FACING_NAMES,
    normalizeFacing: normalizeFacing,
    facingName: facingName,
    absentToHoles: absentToHoles,
    holesToAbsent: holesToAbsent,
    isEdgeCell: isEdgeCell,
    ruleTable: ruleTable,
    cellGrid: cellGrid,
    ruleOf: ruleOf,
    saveLocal: saveLocal,
    readLocal: readLocal,
    clearLocal: clearLocal,
  };
});
