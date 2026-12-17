/* ============================================================
 * 乡育心桥 · RuralBridge — 班主任工作台
 * 关注点：班上现在什么情况 · 我明天能做什么
 * 视图：dash / classai / students / collect / actions / report
 * 原则：只输出管理动作，不输出心理学机制与诊断术语
 * ============================================================ */
(function () {
  'use strict';
  const RB = window.RB;
  const U = RB.ui;
  const { $, $$, esc, LV, metric, kv, notice, empty, steps, bulletList, pill, aiBlock, loading, ts } = U;

  const TODO_KEY = 'rb_actions';

  /* 等级单元格：入库等级 + （若与当前规则不一致）复核标记
     早期引擎写入的历史数据可能与现规则不符（实测出现过
     「q9 命中高危、重算应为红色，库里存黄色」），所以不能只显示存储值。 */
  function levelCell(s) {
    if (!s || !s.levelDrift) return pill(s.level);
    const now = s.levelNow || s.level;
    return pill(s.level) +
      `<div class="lv-drift" title="按当前规则重算为「${esc(LV[now] ? LV[now].txt : now)}」，与入库时不一致，建议复核">` +
      `复核→${esc(LV[now] ? LV[now].short : now)}</div>`;
  }

  /* ---------------- 行动台账 ---------------- */
  /* 唯一 id：原先用 'a' + Date.now()，AI 研判批量加入时同一毫秒生成多条，
     造成 id 重复 → 「完成」只改到第一条，其余行看起来「点完又回来」。 */
  let idSeq = 0;
  function uid() {
    idSeq = (idSeq + 1) % 1296;                       // 36^2，一轮内不撞
    return 'a' + Date.now().toString(36) + idSeq.toString(36).padStart(2, '0')
           + Math.random().toString(36).slice(2, 6);
  }

  function acts() {
    const list = U.lsGet(TODO_KEY, []);
    /* 修复历史脏数据：重复 id 就地重编；无 priority 的老数据补判级 */
    const seen = Object.create(null);
    let dirty = false;
    list.forEach(a => {
      if (!a || typeof a !== 'object') return;
      if (!a.id || seen[a.id]) { a.id = uid(); dirty = true; }
      seen[a.id] = 1;
      if (!a.priority) {
        a.priority = autoGrade(a);
        dirty = true;
      }
    });
    if (dirty) saveActs(list);
    return list;
  }
  /* 台账任何写入都走这里，角标在每次变动后自动刷新，
     不依赖“刚好进过某个页面”。 */
  function saveActs(a) {
    U.lsSet(TODO_KEY, a);
    if (U.renderNavBadge) U.renderNavBadge();
  }

  /* 优先级：P1 紧急 / P2 重要 / P3 常规 */
  const PRI = {
    P1: { txt:'P1 紧急', cls:'p1', rank:0, hint:'48 小时内必须完成' },
    P2: { txt:'P2 重要', cls:'p2', rank:1, hint:'本周内应完成' },
    P3: { txt:'P3 常规', cls:'p3', rank:2, hint:'可排期' }
  };
  function priOf(a) { return PRI[a.priority] || PRI.P2; }
  function priRank(a) { return priOf(a).rank; }

  /* 老数据/手工兜底判级：调本地引擎规则，服务端不可达也能定级 */
  function autoGrade(a) {
    const eng = RB.engine;
    if (!eng || !eng.gradeAction) return 'P2';
    const d = RB.state.data || {};
    const st = d.stats || {};
    const lv = (st.red > 0) ? 'red' : (st.yellow > 0 ? 'yellow' : 'green');
    return eng.gradeAction(
      { t: a.text || a.t, d: a.d || '', dim: a.dim, target: a.target },
      lv, { redCount: st.red || 0, total: st.total || 0 }
    );
  }

  /* 动作来源：决定这条台账是 AI 给的、系统提醒的，还是老师手写的。
     答辩时可据此统计「AI 建议被执行了多少」。 */
  const SRC = {
    ai_class:   { txt:'AI · 班级研判', cls:'ai'   },
    ai_student: { txt:'AI · 个案研判', cls:'ai'   },
    ai_dash:    { txt:'AI · 今日建议', cls:'ai'   },
    collect:    { txt:'系统 · 数据提醒', cls:'sys' },
    manual:     { txt:'教师 · 手工录入', cls:'man' }
  };
  function srcOf(a) { return SRC[a.source] || SRC.manual; }

  function addAct(text, dim, target, due, source, priority) {
    const a = acts();
    const item = {
      id: uid(),
      text: text,
      dim: dim || '作业',
      target: target || '全班',
      due: due || '',
      source: SRC[source] ? source : 'manual',
      priority: PRI[priority] ? priority : '',
      createdAt: Date.now(),
      done: false,
      doneAt: 0
    };
    /* 未给定等级时用本地规则判级，保证台账里每条都有级 */
    if (!item.priority) item.priority = autoGrade(item);
    a.unshift(item);
    saveActs(a);
    return item;
  }

  /* 切换完成状态：按 id 精确命中单条，并记录完成时间 */
  function toggleAct(id) {
    const list = acts();
    const t = list.find(x => x.id === id);
    if (!t) return false;
    t.done = !t.done;
    t.doneAt = t.done ? Date.now() : 0;
    if (!t.done) { delete t.cleared; delete t.clearedAt; }
    saveActs(list);
    return true;
  }

  /* 清空已完成栏：只打归档标记，不删数据。
     原因：下方「优先级分布」和「来源执行率」的分母/分子都来自已完成条目，
     真删会让执行率统计一起归零，等于把「动作真的被执行了」的证据抹掉。
     归档后列表隐藏，统计照常计入，且可一键恢复。 */
  function clearDone() {
    const list = acts();
    const targets = list.filter(x => x.done && !x.cleared);
    if (!targets.length) return 0;
    const ok = window.confirm(
      '确定清空已完成栏的 ' + targets.length + ' 条任务吗？\n\n' +
      '这些任务会从列表隐藏，但仍计入下方的优先级分布与来源执行率统计。\n' +
      '清空后可以点「恢复」找回。');
    if (!ok) return 0;
    const now = Date.now();
    targets.forEach(x => { x.cleared = true; x.clearedAt = now; });
    saveActs(list);
    return targets.length;
  }

  /* 恢复被归档的已完成任务 */
  function restoreDone() {
    const list = acts();
    let n = 0;
    list.forEach(x => {
      if (x.cleared) { delete x.cleared; delete x.clearedAt; n++; }
    });
    if (n) saveActs(list);
    return n;
  }

  function actItem(a, opts) {
    const overdue = !a.done && a.due && new Date(a.due) < new Date(new Date().toDateString());
    const s = srcOf(a);
    const p = priOf(a);
    return `<div class="act-item ${a.done ? 'done' : ''} ${overdue ? 'overdue' : ''} p-${p.cls}" data-id="${a.id}" data-pri="${a.priority || 'P2'}">
      <div class="pri-flag ${p.cls}" title="${esc(p.hint)}">${esc(a.priority || 'P2')}</div>
      <div class="act-body">
        <div class="act-t">${esc(a.text)}</div>
        <div class="act-m">
          <span class="pri-tag ${p.cls}">${esc(p.txt)}</span>
          <span class="dim-tag ${esc(a.dim)}">${esc(a.dim)}</span>
          <span class="src-tag ${s.cls}">${esc(s.txt)}</span>
          <span>对象：${esc(a.target)}</span>
          ${a.due ? `<span>截止：${esc(a.due)}${overdue ? ' · 已逾期' : ''}</span>` : ''}
          ${a.done && a.doneAt ? `<span>完成：${esc(ts(a.doneAt))}</span>` : ''}
        </div>
      </div>
      <div class="act-ops">
        ${opts && opts.checkable
          ? `<button class="btn ghost sm" data-act-done="${a.id}">${a.done ? '撤销' : '完成'}</button>`
          : ''}
      </div>
    </div>`;
  }

  /* ---------------- 班级概览 ---------------- */
  function renderDash() {
    const d = RB.state.data || { students:[], stats:{ red:0, yellow:0, green:0, submissions:0 } };
    const S = d.students || [];
    const cnt = { green:0, yellow:0, red:0 };
    S.forEach(s => { if (cnt[s.level] != null) cnt[s.level]++; });

    if (d.ok === false) {
      $('#metrics').innerHTML = '';
      $('#distBar').innerHTML = notice('warning', '数据读取失败', d.error || '未知错误');
      $('#distLegend').innerHTML = '';
      $('#classMeta').innerHTML = '';
      $('#recent').innerHTML = '';
      return;
    }

    $('#metrics').innerHTML = [
      metric('red', cnt.red, '红色 · 需干预'),
      metric('yellow', cnt.yellow, '黄色 · 需关注'),
      metric('green', cnt.green, '绿色 · 状态良好'),
      metric('', d.stats.submissions, '累计提交次数')
    ].join('');

    const total = S.length;
    if (!total) {
      $('#distBar').innerHTML = empty('暂无数据 · 等待学生填写问卷');
      $('#distLegend').innerHTML = '';
    } else {
      const seg = k => `<div class="bar-seg ${k[0]}" style="width:${(cnt[k] / total * 100).toFixed(1)}%"></div>`;
      $('#distBar').innerHTML = `<div class="bar-track">${seg('green')}${seg('yellow')}${seg('red')}</div>`;
      /* 人数已在上方指标卡显示，此处只补百分比，不重复报数 */
      $('#distLegend').innerHTML =
        `<span class="pct g">绿 ${(cnt.green/total*100).toFixed(0)}%</span>` +
        `<span class="pct y">黄 ${(cnt.yellow/total*100).toFixed(0)}%</span>` +
        `<span class="pct r">红 ${(cnt.red/total*100).toFixed(0)}%</span>`;
    }

    $('#classMeta').innerHTML =
      kv('班级', RB.state.user.klass) + kv('学校', '示范乡镇中学') +
      kv('已提交学生', total + ' 人') + kv('累计提交', d.stats.submissions + ' 条') +
      kv('数据更新', ts(d.updatedAt));

    const recent = (d.submissions || []).slice(0, 6);
    $('#recent').innerHTML = recent.length ? recent.map(s => `
      <div class="journal-entry" role="listitem">
        <div class="entry-text">
          <b>${esc(s.name)} · ${s.type === 'questionnaire' ? '心理问卷' : '日常记录'}</b>
          <div>${esc(s.riskType || '—')} · ${ts(s.createdAt)}</div>
        </div>
        <span class="annotation ${esc(s.level)}">${LV[s.level].txt}</span>
      </div>`).join('') : empty('暂无提交记录');

    /* 底部两个跳转按钮已删除（与标签栏重复）。
       待办计数改到标签栏「行动台账」角标上，刷新一次保证进页面时就是最新。 */
    if (U.renderNavBadge) U.renderNavBadge();
  }

  /* ---------------- AI 班级研判 ---------------- */
  function renderClassAI() {
    const body = $('#classAIBody');
    body.innerHTML = `<div class="sub">仅使用聚合数据，不含学生姓名</div>
      <div style="margin-top:12px"><button class="btn" id="btnClassAI">生成班级研判</button></div>`;
    $('#btnClassAI').onclick = runClassAI;
  }

  async function runClassAI() {
    const d = RB.state.data || {};
    const S = d.students || [];
    const body = $('#classAIBody');
    if (!S.length) {
      body.innerHTML = `<div class="sub">暂无学生数据，无法生成班级研判。</div>
        <div style="margin-top:12px"><button class="btn" id="btnClassAI">重新生成</button></div>`;
      $('#btnClassAI').onclick = runClassAI;
      return;
    }

    body.innerHTML = loading('大模型正在归纳班级整体状态（约 5~15 秒）…');
    let r = null;
    try {
      const res = await fetch('/api/ai/class', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        body: JSON.stringify({
          klass: RB.state.user.klass,
          stats: d.stats,
          students: S,
          submissions: (d.submissions || []).slice(0, 20)
        })
      });
      const data = await res.json();
      if (data && data.ok) r = data;
    } catch (e) { /* 降级 */ }

    if (!r) r = RB.engine.classAnalyze(d);
    if (!r) {
      body.innerHTML = `<div class="sub">研判失败：服务端与本地引擎均不可用。</div>`;
      return;
    }

    const CL = { steady:'平稳', watch:'需关注', alert:'需干预' };
    body.innerHTML = `
      <div class="result-head">
        <div><div class="lv" style="color:var(--${r.climateLevel === 'alert' ? 'red' : (r.climateLevel === 'watch' ? 'yellow' : 'green')})">
          ${esc(CL[r.climateLevel] || r.climateLevel)}</div>
          <div class="kv"><span>班级：</span><b>${esc(RB.state.user.klass)}</b></div></div>
        <div style="margin-left:auto;text-align:right">
          <div class="kv"><span>数据来源：</span><b>${S.length} 名学生</b></div>
          <div class="kv"><span>引擎：</span><b>${esc(r.model || '—')}</b></div>
        </div>
      </div>
      ${aiBlock('班级整体气候', r.climate)}
      ${r.narrative ? `<div class="section-title">数据说明了什么</div><div style="font-size:13.5px;line-height:1.75;color:var(--muted)">${esc(r.narrative)}</div>` : ''}
      ${r.causes && r.causes.length ? `<div class="section-title">共性诱因</div>${steps(r.causes)}` : ''}
      ${r.workload && r.workload.length ? `<div class="section-title">作业量与考试节奏</div>${steps(r.workload)}` : ''}
      ${r.activity && r.activity.length ? `<div class="section-title">课外活动与班级氛围</div>${steps(r.activity)}` : ''}
      ${r.classroom && r.classroom.length ? `<div class="section-title">课堂模式调整</div>${steps(r.classroom)}` : ''}
      ${r.home && r.home.length ? `<div class="section-title">家校协同</div>${steps(r.home)}` : ''}
      ${r.focusGroups && r.focusGroups.length ? `<div class="section-title">需要重点关注的群体</div>${bulletList(r.focusGroups)}` : ''}
      ${r.watchSignals && r.watchSignals.length ? `<div class="section-title">未来一周留意</div>${bulletList(r.watchSignals)}` : ''}
      <div style="margin-top:18px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" id="btnPushActs">全部动作加入台账</button>
        <button class="btn ghost" id="btnReClassAI">重新生成</button>
      </div>
      <div class="notice info" style="margin-top:14px"><div>AI 建议仅供参考，不替代专业心理判断。涉及红色风险学生时须交由心理教师与专业人员处理。</div></div>`;

    $('#btnReClassAI').onclick = runClassAI;
    $('#btnPushActs').onclick = () => {
      const dims = [['作业','workload'], ['活动','activity'], ['课堂','classroom'], ['家校','home']];
      let n = 0;
      dims.forEach(([dim, key]) => {
        (r[key] || []).forEach(x => { addAct(x.t + '：' + x.d, dim, '全班', '', 'ai_class', x.p); n++; });
      });
      alert('已加入 ' + n + ' 条动作到行动台账。');
      RB.route('actions');
    };
  }

  /* ---------------- 学生名单（班主任视角） ---------------- */
  function renderStudents() {
    const S = ((RB.state.data && RB.state.data.students) || []).slice();
    const tbody = $('#stuBody');
    if (!S.length) {
      tbody.innerHTML = `<tr><td colspan="7">${empty('暂无学生提交数据')}</td></tr>`;
      return;
    }
    tbody.innerHTML = S.map(s => `
      <tr>
        <td><b>${esc(s.name)}</b><div class="stu-uid">${esc(s.user)}</div></td>
        <td>${levelCell(s)}</td>
        <td>${s.score}</td>
        <td>${(s.tags || []).map(t => '<span class="rule-tag">' + esc(t) + '</span>').join('') || '—'}</td>
        <td>${esc(s.last)}</td>
        <td>${RB.handover.isOn(s.user) ? '<span class="pill green">已接手</span>' : '<span class="sub" style="margin:0">—</span>'}</td>
        <td class="acts"><button class="btn ghost sm" data-plan="${esc(s.user)}">支持动作</button></td>
      </tr>`).join('');
    $$('#stuBody [data-plan]').forEach(b => b.onclick = () => openTeacherPlan(b.dataset.plan));
  }

  /* 班主任视角：生成支持动作 */
  async function openTeacherPlan(user) {
    const d = RB.state.data || {};
    const stu = (d.students || []).find(x => x.user === user);
    const sub = (d.submissions || []).find(x => x.user === user);
    RB.route('students');
    if (!stu || !sub) { alert('该学生暂无提交记录'); return; }

    const panel = $('#stuBody').closest('.view');
    let host = $('#teacherPlanHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'teacherPlanHost';
      panel.appendChild(host);
    }
    host.innerHTML = `<div class="card" style="margin-top:16px">${loading('正在按班主任视角生成支持动作…')}</div>`;

    let r = null;
    try {
      r = await RB.engine.assessAsync({
        text: sub.text || '',
        answers: sub.answers || {},
        studentName: stu.name
      }, 'teacher');
    } catch (e) { /* 降级在 assessAsync 内处理 */ }
    if (!r) { host.innerHTML = `<div class="card" style="margin-top:16px">${empty('生成失败')}</div>`; return; }

    const t = r.teacher || {};
    host.innerHTML = `
      <div class="card" style="margin-top:16px">
        <div class="result-head">
          <div><div class="lv" style="color:var(--${r.level})">${LV[r.level].txt}</div>
            <div class="kv"><span>学生：</span><b>${esc(stu.name)}（${esc(stu.user)}）</b></div></div>
          <div style="margin-left:auto;text-align:right">
            <div class="kv"><span>风险类型：</span><b>${esc(r.riskType || '—')}</b></div>
            <div class="kv"><span>引擎：</span><b>${esc(r.model || '—')}</b></div>
          </div>
        </div>
        ${t.studentSummary ? aiBlock('该生当前状态', t.studentSummary) : ''}
        ${r.evidence && r.evidence.length ? `<div class="section-title">判定依据</div><ul class="ev">${r.evidence.map(e => '<li>' + esc(e) + '</li>').join('')}</ul>` : ''}
        ${t.immediate && t.immediate.length ? `<div class="section-title">本周内可做的事</div>${steps(t.immediate)}` : ''}
        ${t.classroomAdjust && t.classroomAdjust.length ? `<div class="section-title">课堂与班级层面调整</div>${steps(t.classroomAdjust)}` : ''}
        ${t.homeContact ? `<div class="section-title">家校沟通要点</div><div class="ai-block">${esc(t.homeContact)}</div>` : ''}
        ${t.watchFor && t.watchFor.length ? `<div class="section-title">需要留意的观察指标</div>${bulletList(t.watchFor)}` : ''}
        ${t.talk && t.talk.length ? `<div class="section-title">可直接使用的话术</div>${t.talk.map(x => `<div class="theory"><div class="ts">${esc(x)}</div></div>`).join('')}` : ''}
        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn" id="btnToActs">把动作加入台账</button>
          <button class="btn ghost" id="btnClosePlan">收起</button>
        </div>
        <div class="notice info" style="margin-top:14px"><div>本页为班主任视角：只给可执行的管理动作，不含心理教师的专业研判内容。</div></div>
      </div>`;

    $('#btnClosePlan').onclick = () => host.innerHTML = '';
    $('#btnToActs').onclick = () => {
      let n = 0;
      (t.immediate || []).forEach(x => { addAct(x.t + '：' + x.d, '个体', stu.name, '', 'ai_student', x.p); n++; });
      (t.classroomAdjust || []).forEach(x => { addAct(x.t + '：' + x.d, '课堂', '全班', '', 'ai_student', x.p); n++; });
      alert('已加入 ' + n + ' 条动作到行动台账。');
      RB.route('actions');
    };
  }

  /* ---------------- 数据收集 ---------------- */
  function renderCollect() {
    const d = RB.state.data || {};
    const S = d.students || [];
    const subs = d.submissions || [];
    const all = RB.ACCOUNTS.filter(a => a.role === 'student');
    const submitted = {};
    S.forEach(s => { submitted[s.user] = true; });

    const missing = all.filter(a => !submitted[a.user]);
    $('#collectMetrics').innerHTML = [
      metric('', all.length, '应提交人数'),
      metric('green', all.length - missing.length, '已提交'),
      metric('yellow', missing.length, '未提交'),
      metric('', subs.length, '累计提交条数')
    ].join('');

    $('#collectMissing').innerHTML = missing.length ? missing.map(a =>
      `<div class="act-item"><div class="act-body">
        <div class="act-t">${esc(a.name)}（${esc(a.user)}）</div>
        <div class="act-m"><span>尚未提交任何问卷或记录</span></div>
      </div><div class="act-ops"><button class="btn ghost sm" data-remind="${esc(a.name)}">加入待办</button></div></div>`
    ).join('') : empty('全部学生均已提交，数据完整');

    $$('#collectMissing [data-remind]').forEach(b => b.onclick = () => {
      addAct('提醒 ' + b.dataset.remind + ' 完成问卷提交', '个体', b.dataset.remind, '', 'collect');
      alert('已加入行动台账');
    });

    /* 数据质量：四类信号（只做提示，不改判等级，教师确认后再决定是否采信）
       1) 仅提交 1 次       —— 样本量不足
       2) 直线作答           —— 单次问卷所有题选同一选项
       3) 连续问卷完全一致   —— 相邻两次问卷逐题相同
       4) 问卷与记录矛盾     —— 问卷显示无风险，但日常记录报了风险 */
    const q = [];
    const qSeen = Object.create(null);
    const pushQ = (n, t, d, sev) => {
      const key = n + '\u0000' + t;
      if (qSeen[key]) return;            /* 同一学生同一类信号只报一次 */
      qSeen[key] = 1;
      q.push({ n, t, d, sev: sev || 'info' });
    };
    const eng = RB.engine || {};
    /* 按作答时的版本计分：旧作答套新题表会全部取不到值 */
    const scoreOf = (ans, ver) => (eng.scoreQuestionnaire ? eng.scoreQuestionnaire(ans, ver).score : 0);
    const optLabel = v => {
      const o = (RB.QUESTIONNAIRE.options || []).find(x => x.v === v);
      return o ? o.label : String(v);
    };

    const byUser = Object.create(null);
    subs.forEach(s => {
      const k = s.user || s.name;
      if (!byUser[k]) byUser[k] = [];
      byUser[k].push(s);
    });

    Object.keys(byUser).forEach(k => {
      const list = byUser[k];                       // 已按时间倒序
      const name = (list[0] && list[0].name) || k;
      /* 只取真正有作答的问卷，跳过 answers 为空的日常记录 */
      const qs = list.filter(x => x.type === 'questionnaire' &&
        x.answers && Object.keys(x.answers).length > 0);

      /* 1) 仅提交 1 次 */
      if (list.length === 1) {
        pushQ(name, '仅提交 1 次', '样本量偏少，建议再收集一次以确认趋势。');
      }

      /* 2) 直线作答：单次问卷所有题选同一选项（同一学生多次直线也只报一次） */
      const straight = qs.find(x => {
        const vals = Object.values(x.answers);
        return vals.length >= 3 && new Set(vals).size === 1;
      });
      if (straight) {
        const vals = Object.values(straight.answers);
        const v = vals[0], lb = optLabel(v);
        if (v >= 3) {
          pushQ(name, '问卷全部选「' + lb + '」',
            '全部 ' + vals.length + ' 题同选最高频选项（含高危题），几乎不可能是真实作答，建议当面核实。', 'warn');
        } else if (v === 0) {
          pushQ(name, '问卷全部选「' + lb + '」',
            '全部 ' + vals.length + ' 题同选「' + lb + '」。若学生确实状态平稳可忽略；若与日常表现不符，建议当面确认。');
        } else {
          pushQ(name, '问卷全部选「' + lb + '」',
            '全部 ' + vals.length + ' 题同选同一选项，疑似未逐题阅读，建议当面确认。', 'warn');
        }
      }

      /* 3) 相邻两次问卷逐题比对（旧逻辑只比前两条，遇日常记录就永远不触发） */
      for (let i = 0; i + 1 < qs.length; i++) {
        const a = qs[i].answers, b = qs[i + 1].answers;
        const ka = Object.keys(a), kb = Object.keys(b);
        if (!ka.length || ka.length !== kb.length) continue;
        if (ka.every(x => a[x] === b[x])) {
          pushQ(name, '连续两次问卷答案完全一致',
            '两次提交逐题相同，疑似凭记忆重复提交，建议当面确认。', 'warn');
          break;
        }
      }

      /* 4) 问卷与日常记录矛盾：问卷几乎无风险，但记录报了风险
         口径：记录被判为黄/红，或命中规则关键词。
         不限定必须命中关键词——学生原话「睡眠不好」并不含规则词「睡不着」，
         但和问卷全选「完全没有」明显矛盾，正是最该提醒老师的情况。 */
      const riskyRec = list.filter(x => x.type === 'record' && (
        x.level === 'red' || x.level === 'yellow' ||
        (eng.ruleScan && eng.ruleScan(x.text || '').length > 0)
      ));
      if (qs.length && riskyRec.length) {
        /* 只比较同一版本内的分数：v1 满分与 v2 满分不同，跨版本比分无意义 */
        const lowQ = qs.filter(x => scoreOf(x.answers, x.qVersion) <= 10);
        if (lowQ.length) {
          const r0 = riskyRec[0];
          const detail = String(r0.text || '').trim().slice(0, 30) || r0.riskType || '风险信号';
          pushQ(name, '问卷与日常记录不一致',
            '问卷综合分仅 ' + scoreOf(lowQ[0].answers, lowQ[0].qVersion) + '/100，但日常记录出现「' + detail +
            '」。建议当面确认哪一方更接近真实状态。', 'warn');
        }
      }
      /* 5) 历史提交低估风险：入库等级比当前规则重算的轻（仅低估方向）
         典型：问卷 q9「我想过伤害自己」命中，却存成了黄色。
         学生名单只展示最近一次，更早的漏判在那里看不到，所以放到这里。 */
      const under = list.filter(x => x.levelDrift);
      if (under.length) {
        const u0 = under[0];
        const to = LV[u0.levelNow] ? LV[u0.levelNow].short : u0.levelNow;
        const from = LV[u0.level] ? LV[u0.level].short : u0.level;
        pushQ(name, '历史提交等级偏低',
          '有 ' + under.length + ' 条提交按当前规则重算应为「' + to + '」，入库时为「' + from +
          '」。可能为旧版引擎判定，建议复核该生风险。', 'warn');
      }
    });

    /* 需关注的排在前面 */
    q.sort((x, y) => (x.sev === 'warn' ? 0 : 1) - (y.sev === 'warn' ? 0 : 1));

    $('#collectQuality').innerHTML = q.length ? q.map(x =>
      `<div class="act-item ${x.sev === 'warn' ? 'q-warn' : ''}"><div class="act-body">
        <div class="act-t">${esc(x.n)} · ${esc(x.t)}</div>
        <div class="act-m"><span>${esc(x.d)}</span></div>
      </div></div>`).join('') : empty('未发现明显的数据质量问题');

    $('#collectDetail').innerHTML = subs.length ? `
      <table class="tb"><thead><tr>
        <th>时间</th><th>姓名</th><th>类型</th><th>风险等级</th><th>风险类型</th>
      </tr></thead><tbody>${subs.map(s => `
        <tr><td>${ts(s.createdAt)}</td><td><b>${esc(s.name)}</b></td>
        <td>${s.type === 'questionnaire' ? '心理问卷' : '日常记录'}</td>
        <td>${levelCell(s)}</td><td>${esc(s.riskType || '—')}</td></tr>`).join('')}
      </tbody></table>` : empty('暂无提交明细');
  }

  /* ---------------- 行动台账 ---------------- */
  /* 优先级筛选：空字符串表示全部 */
  let priFilter = '';

  function renderActions() {
    const a = acts();
    const today = new Date(new Date().toDateString());

    /* 排序：先按优先级（P1→P3），同级按创建时间倒序，避免重要动作被淡在下面 */
    const sortActs = list => list.slice().sort((x, y) =>
      priRank(x) - priRank(y) || (y.createdAt || 0) - (x.createdAt || 0));

    const todo = sortActs(a.filter(x => !x.done && (!x.due || new Date(x.due) >= today)));
    const overdue = sortActs(a.filter(x => !x.done && x.due && new Date(x.due) < today));
    /* 已完成栏只显示未归档的；归档条目仍参与下方执行率统计 */
    const doneAll = a.filter(x => x.done);
    const done = sortActs(doneAll.filter(x => !x.cleared));
    const clearedN = doneAll.length - done.length;

    const cntP = { P1:0, P2:0, P3:0 };
    a.filter(x => !x.done).forEach(x => { const k = x.priority || 'P2'; if (cntP[k] != null) cntP[k]++; });

    $('#actTodoCnt').textContent = todo.length + ' 条待执行' +
      (cntP.P1 ? ` · ${cntP.P1} 条紧急` : '');
    $('#actOverCnt').textContent = overdue.length + ' 条已逾期';
    $('#actDoneCnt').textContent = done.length + ' 条已完成' +
      (clearedN ? ` · ${clearedN} 条已归档` : '');

    /* 清空/恢复按钮：没有可清空的就不显示清空，没有归档的就不显示恢复 */
    const clrBtn = $('#btnClearDone');
    if (clrBtn) clrBtn.style.display = done.length ? '' : 'none';
    const resBtn = $('#btnRestoreDone');
    if (resBtn) resBtn.style.display = clearedN ? '' : 'none';

    /* 筛选栏：三个优先级可切换，空 = 全部 */
    const chips = [
      { k:'',  txt:'全部', n:a.length },
      { k:'P1', txt:'P1 紧急', n:cntP.P1 },
      { k:'P2', txt:'P2 重要', n:cntP.P2 },
      { k:'P3', txt:'P3 常规', n:cntP.P3 }
    ].map(c => `<button class="pri-chip ${c.k || 'all'} ${priFilter === c.k ? 'on' : ''}"
        data-pri-filter="${c.k}">${esc(c.txt)} <b>${c.n}</b></button>`).join('');
    $('#actFilter').innerHTML = chips;

    /* ---- 今日建议：由当前班级数据实时推导，未入台账的才显示 ----
       去重只看「今天仍有意义」的台账：未完成的，或今天刚完成的。
       隔天如果学生仍未提交，建议应该重新出现。 */
    const sd = RB.state.data || {};
    const sS = sd.students || [];
    const sCnt = { green:0, yellow:0, red:0 };
    sS.forEach(s => { if (sCnt[s.level] != null) sCnt[s.level]++; });

    const today0 = new Date(new Date().toDateString()).getTime();
    const takenText = Object.create(null);
    a.forEach(x => {
      const alive = !x.done || (x.doneAt && x.doneAt >= today0);
      if (alive) takenText[String(x.text || '').trim()] = 1;
    });

    const sug = [];
    if (sCnt.red > 0) sug.push({ t:`红色学生 ${sCnt.red} 人需今日上报`, d:'第一时间告知心理教师与分管领导，不要自行判断严重程度。', dim:'个体', target:'红色学生' });
    const missing = Math.max(0, 5 - sS.length);
    if (missing > 0) sug.push({ t:`仍有 ${missing} 名学生未提交`, d:'课间或放学前提醒完成问卷，避免数据缺口影响研判。', dim:'个体', target:'未提交学生' });
    const sugFresh = sug.filter(x => !takenText[x.t.trim()]);

    $('#actSuggestCnt').textContent = sugFresh.length ? `${sugFresh.length} 条待处理` : '';
    $('#actSuggest').innerHTML = sugFresh.length
      ? sugFresh.map(x => `<div class="act-item sug-item"><div class="act-body">
          <div class="act-t">${esc(x.t)}</div>
          <div class="act-m"><span class="dim-tag ${esc(x.dim)}">${esc(x.dim)}</span>
            <span>${esc(x.d)}</span></div>
        </div><div class="act-ops"><button class="btn ghost sm" data-quick-add="${esc(x.t)}|${esc(x.dim)}|${esc(x.target)}">加入台账</button></div></div>`).join('')
      : empty('暂无建议 · 已全部加入台账或当前数据无异常');

    const applyFilter = list => priFilter ? list.filter(x => (x.priority || 'P2') === priFilter) : list;

    const bind = () => {
      $$('#view-actions [data-act-done]').forEach(b => b.onclick = () => {
        toggleAct(b.dataset.actDone);
        renderActions();
      });
      const clr = $('#btnClearDone');
      if (clr) clr.onclick = () => { clearDone(); renderActions(); };
      const res = $('#btnRestoreDone');
      if (res) res.onclick = () => { restoreDone(); renderActions(); };
      $$('#view-actions [data-pri-filter]').forEach(b => b.onclick = () => {
        priFilter = b.dataset.priFilter;
        renderActions();
      });
      /* 今日建议 → 加入台账：加入后建议区立即重新渲染，该条不再重复出现 */
      $$('#actSuggest [data-quick-add]').forEach(b => b.onclick = () => {
        const p = b.dataset.quickAdd.split('|');
        addAct(p[0], p[1], p[2], '', 'ai_dash');
        renderActions();
      });
    };

    $('#actTodo').innerHTML = applyFilter(todo).length
      ? applyFilter(todo).map(x => actItem(x, { checkable:true })).join('')
      : empty(priFilter ? '该优先级下暂无待执行' : '暂无待执行');
    $('#actOverdue').innerHTML = applyFilter(overdue).length
      ? applyFilter(overdue).map(x => actItem(x, { checkable:true })).join('')
      : empty(priFilter ? '该优先级下没有逾期动作' : '没有逾期动作');
    /* 三栏均固定高度可滚动，已完成不再截断为 10 条 */
    $('#actDone').innerHTML = applyFilter(done).length
      ? applyFilter(done).map(x => actItem(x, { checkable:true })).join('')
      : empty(priFilter
          ? '该优先级下暂无已完成'
          : (clearedN ? `暂无已完成 · ${clearedN} 条已归档，可点「恢复」找回` : '暂无已完成'));
    bind();

    /* 按优先级统计：看「重要的事有没有被拖下去」 */
    const pGroups = { P1:{ total:0, done:0, overdue:0 }, P2:{ total:0, done:0, overdue:0 }, P3:{ total:0, done:0, overdue:0 } };
    a.forEach(x => {
      const k = x.priority || 'P2';
      if (!pGroups[k]) pGroups[k] = { total:0, done:0, overdue:0 };
      pGroups[k].total++;
      if (x.done) pGroups[k].done++;
      else if (x.due && new Date(x.due) < today) pGroups[k].overdue++;
    });
    const pRows = ['P1', 'P2', 'P3'].filter(k => pGroups[k] && pGroups[k].total).map(k => {
      const g = pGroups[k], m = PRI[k];
      const rate = g.total ? Math.round(g.done / g.total * 100) : 0;
      return `<tr>
        <td><span class="pri-tag ${m.cls}">${esc(m.txt)}</span></td>
        <td>${g.total}</td>
        <td>${g.done}</td>
        <td>${g.overdue ? `<b style="color:var(--red)">${g.overdue}</b>` : '0'}</td>
        <td><b>${rate}%</b></td>
        <td><div class="rate-bar ${m.cls}"><i style="width:${rate}%"></i></div></td>
      </tr>`;
    });
    $('#actPriStat').innerHTML = pRows.length ? `
      <table class="tb"><thead><tr>
        <th>优先级</th><th>总数</th><th>已完成</th><th>已逾期</th><th>执行率</th><th></th>
      </tr></thead><tbody>${pRows.join('')}</tbody></table>`
      : empty('暂无动作记录，优先级统计将在录入后生成');

    /* 按来源统计执行率：这是「AI 建议是否真的被执行」的真实数据源 */
    const groups = {};
    a.forEach(x => {
      const k = x.source || 'manual';
      if (!groups[k]) groups[k] = { total:0, done:0 };
      groups[k].total++;
      if (x.done) groups[k].done++;
    });
    const order = ['ai_class', 'ai_student', 'ai_dash', 'collect', 'manual'];
    const rows = order.filter(k => groups[k]).map(k => {
      const g = groups[k], s = SRC[k];
      const rate = g.total ? Math.round(g.done / g.total * 100) : 0;
      return `<tr>
        <td><span class="src-tag ${s.cls}">${esc(s.txt)}</span></td>
        <td>${g.total}</td>
        <td>${g.done}</td>
        <td><b>${rate}%</b></td>
        <td><div class="rate-bar"><i style="width:${rate}%"></i></div></td>
      </tr>`;
    });
    $('#actSourceStat').innerHTML = rows.length ? `
      <table class="tb"><thead><tr>
        <th>来源</th><th>总数</th><th>已完成</th><th>执行率</th><th></th>
      </tr></thead><tbody>${rows.join('')}</tbody></table>`
      : empty('暂无动作记录，执行率统计将在录入后生成');

    /* 手工录入：入口在标题右侧，弹窗填写，不占页面空间 */
    bindActModal();
  }

  /* ---------------- 手工录入弹窗 ---------------- */
  function openActModal() {
    const m = $('#actModal');
    if (!m) return;
    m.classList.add('open');
    document.body.style.overflow = 'hidden';
    const t = $('#actText');
    if (t) setTimeout(() => t.focus(), 30);
  }

  function closeActModal() {
    const m = $('#actModal');
    if (!m) return;
    m.classList.remove('open');
    document.body.style.overflow = '';
  }

  let actModalBound = false;
  function bindActModal() {
    const open = $('#btnOpenAct');
    if (open && !open.dataset.bound) {
      open.dataset.bound = '1';
      open.onclick = openActModal;
    }
    if (actModalBound) return;
    actModalBound = true;

    const mask = $('#actModal');
    if (!mask) return;
    const close = $('#actModalClose');
    const cancel = $('#actModalCancel');
    if (close) close.onclick = closeActModal;
    if (cancel) cancel.onclick = closeActModal;
    /* 点遮罩关闭，点弹窗本体不关 */
    mask.onclick = e => { if (e.target === mask) closeActModal(); };
    /* Esc 关闭 */
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && mask.classList.contains('open')) closeActModal();
    });

    const submit = $('#btnAddAct');
    if (submit) {
      submit.onclick = async () => {
        const text = $('#actText').value.trim();
        if (!text) { alert('请填写动作内容'); $('#actText').focus(); return; }

        const dim = $('#actDim').value;
        const target = $('#actStu').value.trim() || '全班';
        const due = $('#actDue').value;

        /* 先让 AI 判级；服务不可达时自动回退本地规则，不阻断录入 */
        const oldLabel = submit.textContent;
        submit.disabled = true;
        submit.textContent = 'AI 判级中…';
        let pri = '';
        try {
          pri = await gradeByAI({ t: text, d: '', dim, target, due });
        } catch (e) { pri = ''; }
        submit.disabled = false;
        submit.textContent = oldLabel;

        const item = addAct(text, dim, target, due, 'manual', pri);
        $('#actText').value = ''; $('#actStu').value = ''; $('#actDue').value = '';
        closeActModal();
        renderActions();

        /* 告知老师 AI 给出了什么等级，避免“不知道为什么是 P1” */
        const m = PRI[item.priority];
        if (m) toast(`已加入台账 · AI 判定为 ${m.txt}（${m.hint}）`);
      };
    }
  }

  /* 调服务端 AI 判级；失败返回空字符串，由 addAct 走本地规则 */
  async function gradeByAI(act) {
    const d = RB.state.data || {};
    const st = d.stats || {};
    const all = acts();
    const today = new Date(new Date().toDateString());
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch('/api/ai/priority', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          actions: [act],
          context: {
            total: st.total || 0,
            red: st.red || 0,
            yellow: st.yellow || 0,
            green: st.green || 0,
            pendingActions: all.filter(x => !x.done).length,
            overdueActions: all.filter(x => !x.done && x.due && new Date(x.due) < today).length
          }
        })
      });
      clearTimeout(timer);
      const data = await res.json();
      if (!data || data.ok !== true || !data.items || !data.items.length) return '';
      const p = data.items[0].p;
      return PRI[p] ? p : '';
    } catch (e) {
      clearTimeout(timer);
      return '';
    }
  }

  /* 轻量提示：不阻断操作，2.6 秒后自动消失 */
  function toast(msg) {
    let el = $('#rbToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rbToast';
      el.className = 'rb-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  /* ---------------- 班级报告 ---------------- */
  /* 报告周期：week | month | all */
  let repPeriod = 'week';

  function renderReport() {
    const d = RB.state.data || { students:[], stats:{ red:0, yellow:0, green:0, submissions:0 } };
    const S = d.students || [];
    const R = RB.report;
    const p = R.periodOf(repPeriod);
    const cs = R.classSummary(p.days);
    const a = acts();

    /* 周期切换 */
    const periodBar = ['week', 'month', 'all'].map(k => {
      const it = R.periodOf(k);
      return `<button class="rep-period ${repPeriod === k ? 'on' : ''}" data-rep-period="${k}">${esc(it.label)}</button>`;
    }).join('');

    /* 变化概览：一行紧凑标签，不再占 4 个大格子 */
    const chgParts = [
      { n: cs.up,   t: '上升', cls: 'up' },
      { n: cs.down, t: '下降', cls: 'down' },
      { n: cs.flat, t: '持平', cls: 'flat' },
      { n: cs.insufficient, t: '样本不足', cls: 'na' }
    ].filter(c => c.n > 0 || c.cls === 'na')
     .map(c => `<span class="chg-chip ${c.cls}"><b>${c.n}</b>${esc(c.t)}</span>`).join('');

    /* 学生清单：全员，带个体报告入口 */
    const rows = S.map(s => {
      const list = R.subsOf(s.user, p.days);
      const tr = R.trendOf(list);
      const trHtml = tr
        ? `<span class="tr ${tr.dir}">${esc(tr.txt)}</span><span class="tr-d">${esc(LV[tr.from].short)}→${esc(LV[tr.to].short)}</span>`
        : `<span class="tr na">样本不足</span>`;
      return `<tr>
        <td><b>${esc(s.name)}</b><div class="stu-uid">${esc(s.user)}</div></td>
        <td>${levelCell(s)}</td>
        <td>${s.score}</td>
        <td>${(s.tags || []).map(t => '<span class="rule-tag">' + esc(t) + '</span>').join('') || '—'}</td>
        <td>${list.length} 次</td>
        <td>${trHtml}</td>
        <td class="acts">
          <button class="btn sm rep-open" data-rep-stu="${esc(s.user)}">查看报告</button>
        </td>
      </tr>`;
    }).join('');

    $('#classReport').innerHTML = `
      <div class="rep-head">
        <div>
          <div class="rep-title">${esc(R.klassName())} · 班级心理健康报告</div>
          <div class="sub" style="margin:2px 0 0">数据来源：学生真实提交 · 周期内 ${cs.subsCount} 条记录，覆盖 ${cs.activeCount}/${cs.total} 人（${cs.coverage}%）</div>
        </div>
        <div class="rep-periods">${periodBar}</div>
      </div>

      <div class="rep-strip">
        <span class="rs-item red"><b>${cs.red}</b>红色</span>
        <span class="rs-item yellow"><b>${cs.yellow}</b>黄色</span>
        <span class="rs-item green"><b>${cs.green}</b>绿色</span>
        <span class="rs-sep"></span>
        <span class="rs-item total"><b>${cs.total}</b>人已提交</span>
      </div>

      <div class="rep-chg-line">
        <span class="chg-lbl">${esc(p.label)}变化</span>
        ${chgParts || '<span class="chg-none">周期内提交均不足 2 次，暂无可对比的变化</span>'}
      </div>
      ${cs.insufficient ? `<div class="sub" style="margin:6px 0 0">「样本不足」指该学生在周期内提交少于 2 次，无法判断变化方向。</div>` : ''}

      <div class="section-title">学生个体情况
        <span class="sub" style="margin:0 0 0 6px;font-weight:400">点击「查看报告」进入单个学生的周报 / 月报与变化追踪</span>
      </div>
      <div class="card" style="padding:6px 0">
        <div class="tbl-scroll">
        <table class="tb"><thead><tr>
          <th>学生</th><th>风险</th><th>风险分</th><th>主要信号</th>
          <th>${esc(p.label)}提交</th><th>变化</th><th></th>
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="7">' + empty('暂无学生提交数据') + '</td></tr>'}</tbody></table>
        </div>
      </div>

      <div class="section-title">行动台账执行情况</div>
      <div class="grid g3">
        ${metric('', a.filter(x => !x.done).length, '待执行')}
        ${metric('', a.filter(x => x.done).length, '已完成')}
        ${metric('', a.length, '累计记录')}
      </div>

      <div class="section-title">导出</div>
      <div class="card rep-export">
        <div class="rep-exp-row">
          <button class="btn" id="expDoc">导出班级报告（Word）</button>
          <button class="btn ghost" id="expXlsx">导出学生明细（Excel）</button>
          <button class="btn ghost" id="expPdf">导出 PDF</button>
        </div>
        <div class="sub" style="margin:10px 0 0">
          Word / Excel 文件可直接用 Microsoft Office / WPS 打开并继续编辑；
          PDF 点击后直接下载文件（无需再走打印窗口），版式固定，适合发给家长或存档。
          导出的内容与当前所选周期（${esc(p.label)}）一致。
        </div>
      </div>

      <div class="section-title" style="color:var(--red)">测试工具</div>
      <div class="card" style="border-color:var(--red-bd)">
        <div class="sub" style="margin-top:0">清空全部学生提交数据（问卷 + 日常记录），用于反复测试。此操作不可恢复。</div>
        <div style="margin-top:12px"><button class="btn" id="btnReset" style="background:var(--red);color:#1a0d0d">重置学生数据</button></div>
      </div>`;

    $$('#classReport [data-rep-period]').forEach(b => b.onclick = () => {
      repPeriod = b.dataset.repPeriod;
      renderReport();
    });
    $$('#classReport [data-rep-stu]').forEach(b => b.onclick = () => openStudentReport(b.dataset.repStu));
    $('#expDoc').onclick = () => RB.report.exportClassDoc(repPeriod);
    $('#expXlsx').onclick = () => RB.report.exportStudentsXLSX(repPeriod);
    $('#expPdf').onclick = () => exportReportPDF();
    $('#btnReset').onclick = doReset;
  }

  /* 班级报告 PDF：直接生成文件下载，不走打印窗口 */
  async function exportReportPDF() {
    const btn = $('#expPdf');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '正在生成…'; }
    try {
      const r = await RB.pdfReport.exportClassPDF(repPeriod);
      RB.pdfReport.downloadPDF(r);
      if (r.missing && r.missing.length) {
        const list = r.missing.slice(0, 8).join(' ');
        alert('PDF 已导出，但有 ' + r.missing.length + ' 个字符不在内置字体中，' +
          '已用「?」代替：' + list + (r.missing.length > 8 ? ' …' : '') +
          '\n\n如需完整显示，请把该学生姓名中的生僻字改用常用字，或改用 Word 导出。');
      }
    } catch (e) {
      alert('PDF 导出失败：' + (e && e.message ? e.message : e));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old; }
    }
  }

  /* ---------------- 学生个体报告（独立入口） ---------------- */
  let stuRepPeriod = 'week';

  function openStudentReport(user) {
    const d = RB.state.data || {};
    const R = RB.report;
    const stu = (d.students || []).find(x => x.user === user);
    if (!stu) { alert('该学生暂无提交记录'); return; }

    const host = $('#stuReportHost');
    if (!host) return;

    const p = R.periodOf(stuRepPeriod);
    const list = R.subsOf(user, p.days);
    const all = R.subsOf(user, 0);
    const sm = R.summarize(list);
    /* 变化追踪必须与所选周期一致，否则会出现「本周 1 次提交、样本数 2 次」的矛盾 */
    const tr = R.trendOf(list);

    const periodBar = ['week', 'month', 'all'].map(k => {
      const it = R.periodOf(k);
      return `<button class="rep-period ${stuRepPeriod === k ? 'on' : ''}" data-stu-period="${k}">${esc(it.label)}</button>`;
    }).join('');

    /* 变化面板：样本不足时如实说明，不编趋势 */
    let trendHtml;
    if (!tr) {
      const hint = list.length < 2 && all.length >= 2
        ? `该学生在${esc(p.label)}内只有 ${list.length} 条记录，切到「月」或「全部」可看更早的记录并判断变化。`
        : `该学生累计只有 ${all.length} 条记录。至少需要 2 次提交才能对比等级与风险分的变化。`;
      trendHtml = `<div class="notice info"><div>
        <div class="ttl">${esc(p.label)}内提交不足 2 次，暂无法判断变化</div>
        <div>${hint}</div>
      </div></div>`;
    } else {
      const cls = tr.dir === 'up' ? 'red' : (tr.dir === 'down' ? 'green' : 'yellow');
      const arrow = tr.dir === 'up' ? '↗' : (tr.dir === 'down' ? '↘' : '→');
      trendHtml = `
        <div class="stu-trend ${tr.dir}">
          <div class="stu-trend-main">
            <div class="arrow">${arrow}</div>
            <div>
              <div class="ttl">${esc(tr.txt)}</div>
              <div class="sub" style="margin:2px 0 0">
                ${esc(LV[tr.from].short)}（${tr.scoreFrom} 分） → ${esc(LV[tr.to].short)}（${tr.scoreTo} 分）
                · 风险分${tr.scoreDelta > 0 ? '上升' : (tr.scoreDelta < 0 ? '下降' : '持平')} ${Math.abs(tr.scoreDelta)}
              </div>
            </div>
          </div>
          <div class="stu-trend-meta">
            <div><span>首次记录</span><b>${esc(R.fmtDate(tr.firstAt))}</b></div>
            <div><span>最近记录</span><b>${esc(R.fmtDate(tr.lastAt))}</b></div>
            <div><span>样本数</span><b>${tr.samples} 次</b></div>
          </div>
        </div>`;
    }

    /* 时间线：旧 → 新，直观看到变化 */
    const timeline = all.slice().reverse().map(s => `
      <div class="stu-tl-item ${s.level}">
        <div class="dot"></div>
        <div class="body">
          <div class="head">
            <span class="pill ${s.level}">${esc(LV[s.level].txt)}</span>
            <span class="type">${s.type === 'questionnaire' ? '心理问卷' : '日常记录'}</span>
            <span class="score">风险分 ${s.score}</span>
            <span class="when">${esc(R.fmtTime(s.createdAt))}</span>
          </div>
          <div class="sig">${esc(s.riskType || '—')}</div>
          ${(s.evidence || []).length
            ? `<ul class="evi">${s.evidence.slice(0, 4).map(e => '<li>' + esc(e) + '</li>').join('')}</ul>`
            : ''}
          ${s.text ? `<div class="raw">${esc(String(s.text).slice(0, 200))}</div>` : ''}
        </div>
      </div>`).join('');

    host.innerHTML = `
      <div class="stu-rep-mask" data-stu-close></div>
      <div class="stu-rep-panel">
        <div class="stu-rep-head">
          <div>
            <div class="stu-rep-name">${esc(stu.name)}<span class="sub">（${esc(stu.user)}）</span></div>
            <div class="sub" style="margin:2px 0 0">当前：${esc(LV[stu.level].txt)} · 风险分 ${stu.score} · 累计 ${all.length} 条记录</div>
          </div>
          <button class="modal-x" data-stu-close aria-label="关闭">×</button>
        </div>

        <div class="stu-rep-bar">
          <div class="rep-periods">${periodBar}</div>
          <button class="btn sm" id="expStuDoc">导出该生报告（Word）</button>
        </div>

        <div class="stu-rep-scroll">
          <div class="section-title" style="margin-top:14px">${esc(p.label)}汇总</div>
          <div class="grid g4">
            ${metric('', sm.count, '周期内提交')}
            ${metric('', sm.byType.questionnaire, '问卷次数')}
            ${metric('', sm.byType.record, '日常记录')}
            ${metric(sm.worst === 'red' ? 'red' : (sm.worst === 'yellow' ? 'yellow' : 'green'), sm.avgScore, '平均风险分')}
          </div>
          ${sm.count === 0 ? `<div class="notice info" style="margin-top:12px"><div>
            <div class="ttl">该周期内没有提交记录</div>
            <div>可切换到「月」或「全部」查看更早的记录。</div></div></div>` : ''}

          <div class="section-title">变化追踪</div>
          ${trendHtml}

          <div class="section-title">历史提交记录</div>
          ${timeline || empty('暂无提交记录')}
        </div>
      </div>`;

    host.classList.add('open');
    document.body.style.overflow = 'hidden';

    $$('#stuReportHost [data-stu-close]').forEach(el => el.onclick = closeStudentReport);
    $$('#stuReportHost [data-stu-period]').forEach(b => b.onclick = () => {
      stuRepPeriod = b.dataset.stuPeriod;
      openStudentReport(user);
    });
    $('#expStuDoc').onclick = () => RB.report.exportStudentDoc(user, stuRepPeriod);
  }

  function closeStudentReport() {
    const host = $('#stuReportHost');
    if (!host) return;
    host.classList.remove('open');
    host.innerHTML = '';
    document.body.style.overflow = '';
  }

  async function doReset() {
    if (!window.confirm('确定要清空全部学生数据吗？此操作不可恢复，将删除所有问卷与日常记录。')) return;
    if (!window.confirm('再次确认：重置后教师后台将回到「暂无数据」状态。继续？')) return;
    const btn = $('#btnReset');
    btn.disabled = true; btn.textContent = '正在重置…';
    try {
      const res = await fetch('/api/data/reset', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        body: JSON.stringify({ confirm:'RESET' })
      });
      const data = await res.json();
      if (!data || data.ok !== true) throw new Error((data && data.error) || ('HTTP ' + res.status));
      await RB.loadData(true);
      RB.route('dash');
      alert('已清空 ' + (data.deleted || 0) + ' 条学生数据。');
    } catch (e) {
      alert('重置失败：' + (e.message || e));
    } finally {
      btn.disabled = false; btn.textContent = '重置学生数据';
    }
  }

  function exportCSV() {
    const S = (RB.state.data && RB.state.data.students) || [];
    const rows = [['账号','姓名','风险等级','风险分','主要信号','最近更新']];
    S.forEach(s => rows.push([s.user, s.name, LV[s.level].txt, s.score, (s.tags || []).join(' / '), s.last]));
    const csv = '\ufeff' + rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
    const el = document.createElement('a');
    el.href = url;
    el.download = '乡育心桥_班级月度统计_' + new Date().toISOString().slice(0, 10) + '.csv';
    el.click();
    URL.revokeObjectURL(url);
  }

  /* ---------------- 注册 ---------------- */
  /* 供报告层读取台账（report.js 用） */
  RB.actions = { all: acts, save: saveActs, priority: priOf };

  RB.views['teacher:dash'] = renderDash;
  RB.views['teacher:classai'] = renderClassAI;
  RB.views['teacher:students'] = renderStudents;
  RB.views['teacher:collect'] = renderCollect;
  RB.views['teacher:actions'] = renderActions;
  RB.views['teacher:report'] = renderReport;
})();
