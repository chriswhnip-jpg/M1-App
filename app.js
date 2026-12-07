(function () {
  'use strict';

  const TOKEN_KEY = 'yckmc_m1_auth_token_v2';

  const ERROR_TAG_OPTIONS = [
    '概念未清（公式／定義混淆）',
    '審題／條件概率分母錯',
    '代數／微積分化簡失誤',
    '代換積分／藉考慮步驟斷層',
    '多階段概率分類漏計',
    '抽樣標準誤／置信區間未穩',
    '建模／文字轉算式錯誤',
    '格式／漏寫+C／四位小數扣分'
  ];

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderAll();
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const state = {
    staticMode: false,
    staticConfig: null,
    token: localStorage.getItem(TOKEN_KEY) || '',
    authUser: null,        // { userId, username, role, studentId, displayName }
    loginRoleHint: 'student',
    loginError: '',
    loading: true,
    db: null,
    accountsList: [],
    teacherViewMode: 'admin', // 'admin' | 'preview_student'
    teacherTab: 'overview',   // 'overview' | 'ai_review' | 'qbank_exam' | 'settings' | 'reports'
    studentTab: 'diag',       // 'diag' | 'plan' | 'bank' | 'feedback' | 'report'
    selectedStudentId: null,
    classFilterGroup: 'ALL',
    classFilterMedium: 'ALL',
    bankFilterTopic: 'ALL',
    bankFilterTier: 'ALL',
    bankFilterSource: 'ALL',
    bankWeakOnly: false,
    resFilterCat: 'ALL',
    resFilterTopic: 'ALL',
    resFilterPub: 'ALL',
    resWeakOnly: false,
    resSearch: '',
    expandedResId: null,
    expandedTopicId: null,
    batchPrintAll: false,
    activeModal: null, // null | { type: 'practice' | 'password' | 'install' | 'edit_question' | 'print_cards', ... }
    practiceModal: {
      questionId: null,
      taskId: null,
      answerText: '',
      studentSteps: '',
      selfEvalScore: '',
      images: [], // [{ name, dataUrl }]
      submitting: false,
      result: null,
      autoNextQ: null
    },
    markingDraft: {
      title: '',
      date: new Date().toISOString().slice(0, 10),
      scoreEarned: '',
      scoreMax: '20',
      topicIds: [],
      errorTags: [],
      diagnosticComment: '',
      actionAdvice: '',
      recommendedQIds: []
    }
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtMath(str) {
    return esc(str ?? '')
      .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1)/($2)')
      .replace(/\\sqrt\{([^}]+)\}/g, '√($1)')
      .replace(/\\bar\{([A-Za-z])\}/g, '$1̄')
      .replace(/\\mu/g, 'μ')
      .replace(/\\sigma/g, 'σ')
      .replace(/\\lambda/g, 'λ')
      .replace(/\\alpha/g, 'α')
      .replace(/\\beta/g, 'β')
      .replace(/\\Delta/g, 'Δ')
      .replace(/\\pm/g, '±')
      .replace(/\\le/g, '≤')
      .replace(/\\ge/g, '≥')
      .replace(/\\ne/g, '≠')
      .replace(/\\to/g, '→')
      .replace(/\\infty/g, '∞')
      .replace(/\\cdot/g, '·')
      .replace(/\\times/g, '×')
      .replace(/\\cap/g, '∩')
      .replace(/\\cup/g, '∪')
      .replace(/\\sum/g, '∑')
      .replace(/\\int/g, '∫')
      .replace(/\\ln/g, 'ln')
      .replace(/\\text\{([^}]+)\}/g, '$1')
      .replace(/\\left|\\right|\\,|\\!/g, '')
      .replace(/\^\{([^}]+)\}/g, '<sup>$1</sup>')
      .replace(/_\{([^}]+)\}/g, '<sub>$1</sub>');
  }

  function authHeaders(extra = {}) {
    const h = { ...extra };
    if (state.token) h['Authorization'] = `Bearer ${state.token}`;
    return h;
  }

  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      ...options,
      headers: authHeaders({
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      })
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) {
      logout(false);
      throw new Error(data.error || '登入已過期，請重新登入。');
    }
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `請求失敗 (${resp.status})`);
    }
    return data;
  }

  function getMasteryLevel(pct) {
    if (pct >= 75) return { key: 'green', label: '🟢 強項穩陣', badge: 'badge-green', fill: 'fill-green', heat: 'heat-green' };
    if (pct >= 50) return { key: 'amber', label: '🟡 中游提分區', badge: 'badge-amber', fill: 'fill-amber', heat: 'heat-amber' };
    return { key: 'red', label: '🔴 優先補底', badge: 'badge-red', fill: 'fill-red', heat: 'heat-red' };
  }

  function getCurrentStudent() {
    if (!state.db || !state.db.students?.length) return null;
    if (state.authUser?.role === 'student') return state.db.students[0];
    return state.db.students.find(s => s.id === state.selectedStudentId) || state.db.students[0];
  }

  function imgWithToken(url) {
    if (!url) return '';
    return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(state.token)}`;
  }

  // Compress mobile camera photo client-side to fast <350KB JPEG
  function compressImageFile(file, maxDim = 1400, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('無法讀取圖片'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('圖片格式不支援'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          resolve({
            name: file.name,
            dataUrl: canvas.toDataURL('image/jpeg', quality)
          });
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  // ================= STATIC ENCRYPTED VAULT (WEB CRYPTO AES-256-GCM) =================
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  async function sha256Hex(str) {
    const data = new TextEncoder().encode(str);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function decryptVaultJson(encObj, passphrase) {
    const keyMat = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: b64ToBytes(encObj.salt),
        iterations: encObj.iter || 200000,
        hash: 'SHA-256'
      },
      keyMat,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(encObj.iv) },
      aesKey,
      b64ToBytes(encObj.ct)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  function mergeLocalStudentProgress(db) {
    if (!db || !Array.isArray(db.students)) return;
    for (const stu of db.students) {
      try {
        const saved = JSON.parse(localStorage.getItem(`yckmc_m1_local_prog_${stu.id}`) || 'null');
        if (!saved) continue;
        if (Array.isArray(saved.practiceHistory) && saved.practiceHistory.length) {
          const existingIds = new Set((stu.practiceHistory || []).map(p => p.id));
          stu.practiceHistory = [
            ...(stu.practiceHistory || []),
            ...saved.practiceHistory.filter(p => !existingIds.has(p.id))
          ];
        }
        if (saved.taskStatusMap && Array.isArray(stu.followUpTasks)) {
          for (const t of stu.followUpTasks) {
            if (saved.taskStatusMap[t.id]) t.status = saved.taskStatusMap[t.id];
          }
        }
      } catch (_) {}
    }
  }

  function saveLocalStudentProgress(stu) {
    try {
      const taskStatusMap = {};
      for (const t of stu.followUpTasks || []) taskStatusMap[t.id] = t.status;
      localStorage.setItem(`yckmc_m1_local_prog_${stu.id}`, JSON.stringify({
        practiceHistory: stu.practiceHistory || [],
        taskStatusMap
      }));
    } catch (_) {}
  }

  async function staticVaultLogin(username, password) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const isTeacher = cleanUser === 'teacher';
    const vaultFile = isTeacher
      ? './vault/teacher.enc.json'
      : `./vault/stu_${(await sha256Hex(cleanUser)).slice(0, 16)}.enc.json`;
    const resp = await fetch(vaultFile, { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error('考試編號／帳號或密碼不正確，請重試。');
    }
    const encObj = await resp.json();
    let payload;
    try {
      payload = await decryptVaultJson(encObj, `${cleanUser}:${password}`);
    } catch (_) {
      throw new Error('考試編號／帳號或密碼不正確，請重試。');
    }
    mergeLocalStudentProgress(payload.db);
    state.authUser = payload.user;
    state.db = payload.db;
    state.token = 'static-vault-session';
    if (!state.selectedStudentId && state.db.students?.length) {
      state.selectedStudentId = state.db.students[0].id;
    }
    if (state.authUser?.role === 'student') {
      state.bankWeakOnly = true;
    }
    try {
      sessionStorage.setItem('yckmc_m1_static_sess', JSON.stringify({ user: state.authUser, db: state.db }));
    } catch (_) {}
  }

  function gradeSubmissionLocally(stu, pm) {
    const q = (state.db.questionBank || []).find(x => x.id === pm.questionId);
    const topic = (state.db.topics || []).find(t => t.id === q?.topicId);
    const maxMarks = q?.marks || 6;
    const ans = `${pm.answerText || ''} ${pm.studentSteps || ''}`.trim();
    const cp = String(q?.checkpoint || '');
    const nums = (cp.match(/-?\d+(?:\.\d+)?(?:\/\d+)?/g) || []).filter(n => n.length >= 1);
    let hits = 0;
    for (const n of nums.slice(0, 6)) {
      if (ans.includes(n)) hits++;
    }
    let scoreEarned;
    if (typeof pm.selfEvalScore === 'number' && !Number.isNaN(pm.selfEvalScore)) {
      scoreEarned = Math.max(0, Math.min(maxMarks, Math.round(pm.selfEvalScore)));
    } else if (nums.length > 0 && hits > 0) {
      const ratio = Math.min(1, 0.35 + 0.65 * (hits / Math.min(nums.length, 3)));
      scoreEarned = Math.max(1, Math.min(maxMarks, Math.round(maxMarks * ratio)));
    } else if (pm.images.length > 0 || ans.length >= 15) {
      scoreEarned = Math.round(maxMarks * 0.65);
    } else {
      scoreEarned = Math.round(maxMarks * 0.35);
    }
    const pct = Math.round((scoreEarned / maxMarks) * 100);
    const submission = {
      id: `sub_${Date.now()}`,
      date: new Date().toISOString().slice(0, 10),
      submittedAt: new Date().toISOString(),
      questionId: q.id,
      questionSource: q.source,
      topicId: q.topicId,
      topicName: topic?.nameZh || q.topicId,
      scoreEarned,
      maxMarks,
      percentage: pct,
      gradedBy: '瀏覽器離線智能評卷（加密版 GitHub Pages）',
      answerText: pm.answerText || '',
      studentSteps: pm.studentSteps || '',
      diagnosticComment: pct >= 75
        ? '關鍵數值與步驟方向正確！建議核對下方標準檢查點，確保 M 分與 A 分格式完整。'
        : '部分關鍵步驟或數值尚未對齊標準評卷點，請對照下方標準步驟修正後再試一次。',
      correctedSteps: q.checkpoint || '請參考試卷評卷參考之標準步驟。',
      errorTags: pct >= 75 ? [] : ['代數／微積分化簡失誤'],
      imageUrls: [],
      teacherReviewed: false
    };
    stu.practiceHistory = stu.practiceHistory || [];
    stu.practiceHistory.push(submission);
    if (pm.taskId && Array.isArray(stu.followUpTasks)) {
      const task = stu.followUpTasks.find(t => t.id === pm.taskId);
      if (task) task.status = pct >= 75 ? 'mastered' : 'retry';
    }
    saveLocalStudentProgress(stu);
    return { submission, autoRecommendedQuestion: null };
  }

  // ================= AUTHENTICATION FLOW =================
  async function initSession() {
    state.loading = true;
    renderAll();

    // Detect if hosted as Static Encrypted GitHub Pages App
    try {
      const cfgResp = await fetch('./vault/config.json', { cache: 'no-store' });
      if (cfgResp.ok) {
        const cfg = await cfgResp.json();
        if (cfg && cfg.mode === 'static_encrypted') {
          state.staticMode = true;
          state.staticConfig = cfg;
          try {
            const cached = JSON.parse(sessionStorage.getItem('yckmc_m1_static_sess') || 'null');
            if (cached && cached.user && cached.db) {
              mergeLocalStudentProgress(cached.db);
              state.authUser = cached.user;
              state.db = cached.db;
              state.token = 'static-vault-session';
              if (!state.selectedStudentId && state.db.students?.length) {
                state.selectedStudentId = state.db.students[0].id;
              }
            }
          } catch (_) {}
          state.loading = false;
          renderAll();
          return;
        }
      }
    } catch (_) {}

    if (!state.token) {
      state.loading = false;
      renderAll();
      return;
    }
    try {
      const me = await apiFetch('/api/auth/me');
      state.authUser = me.user;
      await refreshData();
    } catch (_) {
      state.token = '';
      state.authUser = null;
      localStorage.removeItem(TOKEN_KEY);
    }
    state.loading = false;
    renderAll();
  }

  async function refreshData() {
    if (state.staticMode) return;
    const data = await apiFetch('/api/data');
    state.db = data;
    if (!state.selectedStudentId && state.db.students?.length) {
      state.selectedStudentId = state.db.students[0].id;
    }
    if (state.authUser?.role === 'student') {
      state.bankWeakOnly = true;
    }
    if (state.authUser?.role === 'teacher' && state.teacherTab === 'settings') {
      const accRes = await apiFetch('/api/teacher/accounts').catch(() => ({ accounts: [] }));
      state.accountsList = accRes.accounts || [];
    }
  }

  function logout(rerender = true) {
    state.token = '';
    state.authUser = null;
    state.db = null;
    state.activeModal = null;
    localStorage.removeItem(TOKEN_KEY);
    try { sessionStorage.removeItem('yckmc_m1_static_sess'); } catch (_) {}
    if (rerender) renderAll();
  }

  // ================= SVG CHARTS =================
  function buildRadarSvg(stu) {
    const topics = state.db.topics;
    const size = 295, cx = 147.5, cy = 147.5, maxR = 95, n = topics.length;
    const angleAt = i => -Math.PI / 2 + (2 * Math.PI * i) / n;
    const pt = (i, pct) => {
      const r = (Math.max(0, Math.min(100, pct)) / 100) * maxR;
      const a = angleAt(i);
      return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
    };

    const rings = [25, 50, 75, 100].map(lv =>
      `<polygon points="${topics.map((_, i) => pt(i, lv)).join(' ')}" fill="none" stroke="${lv === 50 ? '#cbd5e1' : '#e2e8f0'}" stroke-width="1"/>`
    ).join('');

    const shortLabels = ['T1 展式線性化', 'T2 求導切線', 'T3 變率極值', 'T4 積分面積', 'T5 條件概率', 'T6 離散泊松', 'T7 正態分佈', 'T8 抽樣區間'];
    const axes = topics.map((_, i) => {
      const end = pt(i, 100).split(',');
      const a = angleAt(i);
      const lx = cx + (maxR + 26) * Math.cos(a);
      const ly = cy + (maxR + 21) * Math.sin(a);
      return `<line x1="${cx}" y1="${cy}" x2="${end[0]}" y2="${end[1]}" stroke="#e2e8f0"/><text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#334155">${shortLabels[i]}</text>`;
    }).join('');

    const basePts = topics.map((t, i) => pt(i, stu.topicStats[t.id]?.baselinePct ?? 0)).join(' ');
    const currPts = topics.map((t, i) => pt(i, stu.topicStats[t.id]?.currentPct ?? 0)).join(' ');
    return `
      <svg viewBox="0 0 ${size} ${size}" style="width:100%;max-width:310px;height:auto;display:block;margin:0 auto;">
        ${rings}${axes}
        <polygon points="${basePts}" fill="rgba(148,163,184,0.18)" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4,3"/>
        <polygon points="${currPts}" fill="rgba(29,78,216,0.22)" stroke="#1d4ed8" stroke-width="2.4"/>
      </svg>
      <div style="display:flex;justify-content:center;gap:14px;font-size:0.76rem;color:#475569;">
        <span><strong style="color:#94a3b8;">---</strong> Mock 1 基準</span>
        <span><strong style="color:#1d4ed8;">━━</strong> 目前最新掌握度（含 AI 練習）</span>
      </div>
    `;
  }

  function buildThreeMonthTrendSvg(stu) {
    const mp = stu.monthlyProgress || {};
    const avgCurr = Math.round(
      state.db.topics.reduce((a, t) => a + (stu.topicStats[t.id]?.currentPct || 0), 0) / state.db.topics.length
    );

    const stages = [
      { label: '10月 Mock1', sub: '基準試', pct: stu.mock1Total, real: true },
      {
        label: '第1月 (12月)',
        sub: mp['2026-12']?.practiceCount ? `已練 ${mp['2026-12'].practiceCount} 題` : '築底期',
        pct: mp['2026-12']?.avgScorePct ?? (stu.practiceHistory?.length ? avgCurr : Math.min(92, stu.mock1Total + 8)),
        real: mp['2026-12']?.avgScorePct !== null && mp['2026-12']?.avgScorePct !== undefined
      },
      {
        label: '第2月 (1月)',
        sub: mp['2027-01']?.practiceCount ? `已練 ${mp['2027-01'].practiceCount} 題` : '攻堅期目標',
        pct: mp['2027-01']?.avgScorePct ?? Math.min(94, Math.max(avgCurr + 6, stu.mock1Total + 15)),
        real: mp['2027-01']?.avgScorePct !== null && mp['2027-01']?.avgScorePct !== undefined
      },
      {
        label: '第3月 (2–3月)',
        sub: mp['2027-02']?.practiceCount ? `已練 ${mp['2027-02'].practiceCount} 題` : `衝 ${stu.targetLevel}`,
        pct: mp['2027-02']?.avgScorePct ?? (stu.mock1Total >= 75 ? 88 : stu.mock1Total >= 50 ? 74 : 56),
        real: mp['2027-02']?.avgScorePct !== null && mp['2027-02']?.avgScorePct !== undefined
      }
    ];

    const w = 500, h = 180, padL = 40, padR = 24, padT = 22, padB = 40;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const xAt = i => padL + (i / (stages.length - 1)) * plotW;
    const yAt = pct => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

    const grids = [0, 40, 60, 80, 100].map(v => {
      const y = yAt(v).toFixed(1);
      return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${v === 40 ? '#fca5a5' : '#e2e8f0'}" stroke-dasharray="${v === 40 ? '4,3' : ''}"/><text x="${padL - 6}" y="${Number(y) + 4}" text-anchor="end" font-size="9.5" fill="${v === 40 ? '#b91c1c' : '#64748b'}">${v}%</text>`;
    }).join('');

    let lines = '';
    for (let i = 0; i < stages.length - 1; i++) {
      const solid = stages[i + 1].real;
      lines += `<line x1="${xAt(i).toFixed(1)}" y1="${yAt(stages[i].pct).toFixed(1)}" x2="${xAt(i + 1).toFixed(1)}" y2="${yAt(stages[i + 1].pct).toFixed(1)}" stroke="${solid ? '#1d4ed8' : '#0f766e'}" stroke-width="2.6" stroke-dasharray="${solid ? '' : '5,4'}"/>`;
    }

    const nodes = stages.map((st, i) => {
      const x = xAt(i).toFixed(1), y = yAt(st.pct).toFixed(1);
      const col = st.real ? '#1d4ed8' : '#0f766e';
      return `
        <circle cx="${x}" cy="${y}" r="5" fill="${st.real ? col : '#fff'}" stroke="${col}" stroke-width="2.4"/>
        <text x="${x}" y="${Number(y) - 9}" text-anchor="middle" font-size="10.5" font-weight="800" fill="${col}">${st.pct}%</text>
        <text x="${x}" y="${h - 19}" text-anchor="middle" font-size="10" font-weight="700" fill="#1e293b">${esc(st.label)}</text>
        <text x="${x}" y="${h - 6}" text-anchor="middle" font-size="9" fill="#64748b">${esc(st.sub)}</text>
      `;
    }).join('');

    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;">${grids}${lines}${nodes}</svg>`;
  }

  // ================= LOGIN VIEW =================
  function renderLoginScreen() {
    const isStu = state.loginRoleHint === 'student';
    return `
      <div class="login-screen">
        <div class="login-card">
          <div class="login-logo">M1</div>
          <h1 style="margin:0;text-align:center;font-size:1.25rem;font-weight:800;">HKDSE M1 個人化學習 App</h1>
          <p style="margin:4px 0 0;text-align:center;font-size:0.82rem;color:#64748b;">余振強紀念中學・強弱診斷 × AI 判改 × 三個月追蹤</p>

          <div class="login-role-tabs">
            <button type="button" class="login-role-tab ${isStu ? 'active' : ''}" data-login-role="student">👨‍🎓 學生登入</button>
            <button type="button" class="login-role-tab ${!isStu ? 'active' : ''}" data-login-role="teacher">👨‍🏫 老師管理登入</button>
          </div>

          ${state.loginError ? `<div style="padding:10px 12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-size:0.84rem;font-weight:600;margin-bottom:12px;">⚠️ ${esc(state.loginError)}</div>` : ''}

          ${isStu ? `<div style="padding:9px 12px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;font-size:0.84rem;font-weight:700;text-align:center;margin-bottom:12px;">學生請以考試編號登入系統</div>` : ''}

          <form id="loginForm" style="display:flex;flex-direction:column;gap:12px;">
            <div>
              <label style="font-size:0.82rem;font-weight:700;display:block;margin-bottom:4px;">
                ${isStu ? '考試編號' : '教師登入帳號'}
              </label>
              <input type="text" id="loginUsername" class="text-input" style="width:100%;font-size:1rem;"
                placeholder="${isStu ? '請輸入考試編號' : '請輸入教師帳號'}" autocomplete="username" required />
            </div>
            <div>
              <label style="font-size:0.82rem;font-weight:700;display:block;margin-bottom:4px;">登入密碼</label>
              <input type="password" id="loginPassword" class="text-input" style="width:100%;font-size:1rem;"
                placeholder="請輸入登入密碼" autocomplete="current-password" required />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;padding:12px;font-size:0.98rem;margin-top:4px;">
              🔐 確認身份並登入系統
            </button>
          </form>

          <div style="margin-top:16px;padding-top:12px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;font-size:0.78rem;color:#64748b;">
            <span>支援 iPhone / iPad / Android</span>
            <button type="button" class="btn btn-soft btn-sm" id="btnShowInstallOnLogin">📲 如何安裝成手機 App？</button>
          </div>
        </div>
      </div>
    `;
  }

  // ================= MAIN AUTHENTICATED SHELL =================
  function renderAuthenticatedApp() {
    const isTeacherAccount = state.authUser.role === 'teacher';
    const isStudentView = !isTeacherAccount || state.teacherViewMode === 'preview_student';
    document.body.className = isStudentView ? 'view-student' : 'view-teacher';

    const stu = getCurrentStudent();
    const hasAiKey = state.db?.serverMeta?.hasGeminiKey;

    const headerHtml = `
      <header class="app-header no-print">
        <div class="header-inner">
          <div class="brand-block">
            <div class="brand-badge">M1</div>
            <div>
              <h1 class="brand-title">HKDSE M1 個人化學習及 AI 判改 App</h1>
              <p class="brand-sub">
                ${isTeacherAccount ? `👨‍🏫 教師模式（${esc(state.authUser.displayName)}）` : `👨‍🎓 ${esc(stu?.nameZh)}（考號 ${esc(stu?.examNo)}・${stu?.medium === 'ENG' ? '英文卷 M1' : '中文卷 數1'}）`}
                ｜${hasAiKey ? '🟢 Gemini 視覺 AI 已啟用' : '🟡 智能檢查點判改模式'}
              </p>
            </div>
          </div>
          <div class="header-controls">
            ${isTeacherAccount ? `
              <button type="button" class="header-pill" id="btnToggleTeacherPreview" style="background:${isStudentView ? '#ffffff' : 'rgba(255,255,255,0.16)'};color:${isStudentView ? '#0f172a' : '#fff'};">
                ${isStudentView ? '🔙 返回教師管理後台' : '📱 預覽學生手機端視角'}
              </button>
            ` : ''}
            <button type="button" class="header-pill" id="btnInstallApp">📲 裝入主畫面</button>
            <button type="button" class="header-pill" id="btnChangePwd">🔑 改密碼</button>
            <button type="button" class="header-pill" id="btnLogout">登出</button>
          </div>
        </div>
      </header>
    `;

    // Teacher student switcher bar
    const teacherStudentBar = isTeacherAccount ? `
      <section class="student-CommandBar no-print">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <label for="teacherStuSelect" style="font-weight:700;font-size:0.88rem;">👤 選擇檢視／操作學生：</label>
          <select id="teacherStuSelect" class="select-input">
            ${state.db.students.map(s => {
              const pCnt = (s.practiceHistory || []).length;
              return `<option value="${esc(s.id)}" ${s.id === stu?.id ? 'selected' : ''}>#${s.classOrder} [考號 ${esc(s.examNo)}] ${esc(s.nameZh)} (${s.medium === 'ENG' ? 'M1' : '數1'}) — Mock1: ${s.mock1Total}分｜AI練習: ${pCnt}次</option>`;
            }).join('')}
          </select>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-soft btn-sm" id="btnQuickTestAi">🤖 模擬此學生作答 & AI 判改</button>
          <button type="button" class="btn btn-sm" id="btnQuickJumpReport">🖨️ 個人追蹤報告</button>
        </div>
      </section>
    ` : '';

    const navHtml = isStudentView ? renderStudentNav() : renderTeacherNav();
    const bodyHtml = isStudentView ? renderStudentContent(stu) : renderTeacherContent(stu);

    const mobileBottomHtml = isStudentView ? `
      <nav class="mobile-bottom-nav no-print" id="mobileBottomNav">
        <button type="button" class="mobile-nav-btn ${state.studentTab === 'diag' ? 'active' : ''}" data-stutab="diag">
          <span class="m-icon">📊</span><span>成績追蹤</span>
        </button>
        <button type="button" class="mobile-nav-btn ${state.studentTab === 'plan' ? 'active' : ''}" data-stutab="plan">
          <span class="m-icon">✍️</span><span>弱項跟進</span>
        </button>
        <button type="button" class="mobile-nav-btn ${state.studentTab === 'bank' ? 'active' : ''}" data-stutab="bank">
          <span class="m-icon">📚</span><span>分類練習</span>
        </button>
        <button type="button" class="mobile-nav-btn ${state.studentTab === 'papers' ? 'active' : ''}" data-stutab="papers">
          <span class="m-icon">📑</span><span>試卷資源</span>
        </button>
        <button type="button" class="mobile-nav-btn ${state.studentTab === 'feedback' ? 'active' : ''}" data-stutab="feedback">
          <span class="m-icon">🗂️</span><span>批改紀錄</span>
        </button>
      </nav>
    ` : '';

    return `${headerHtml}<main class="main-container">${teacherStudentBar}${navHtml}${bodyHtml}</main>${mobileBottomHtml}`;
  }

  function renderStudentNav() {
    const resCount = (state.db?.resourceLibrary || []).length;
    const tabs = [
      { id: 'diag', label: '📊 個人強弱與三個月追蹤' },
      { id: 'plan', label: '✍️ 弱項跟進任務（AI 拍照判改）' },
      { id: 'bank', label: `📚 M1 分類練習題庫 (${state.db?.questionBank?.length || 0})` },
      { id: 'papers', label: `📑 試卷及分章練習資源庫 (${resCount})` },
      { id: 'feedback', label: '🗂️ AI 批改與錯題紀錄簿' },
      { id: 'report', label: '📄 個人報告 (A4/PDF)' }
    ];
    return `<nav class="nav-tabs no-print">${tabs.map(t => `<button type="button" class="nav-tab ${state.studentTab === t.id ? 'active' : ''}" data-stutab="${t.id}">${t.label}</button>`).join('')}</nav>`;
  }

  function renderTeacherNav() {
    const totalAiSubs = state.db.students.reduce((a, s) => a + (s.practiceHistory || []).filter(p => !p.teacherReviewed).length, 0);
    const resCount = (state.db?.resourceLibrary || []).length;
    const tabs = [
      { id: 'overview', label: '📊 全班強弱與三個月數據總覽' },
      { id: 'ai_review', label: `🤖 AI 批改相片覆核及手動派題${totalAiSubs > 0 ? ` (${totalAiSubs})` : ''}` },
      { id: 'qbank_exam', label: '📚 題庫新增管理 ＆ 批量入分' },
      { id: 'papers', label: `📑 試卷及分章資源庫 (${resCount})` },
      { id: 'settings', label: '🔐 師生帳號密碼 ＆ AI 金鑰／雲端設定' },
      { id: 'reports', label: '🖨️ A4 個人／全班報告列印' }
    ];
    return `<nav class="nav-tabs no-print">${tabs.map(t => `<button type="button" class="nav-tab ${state.teacherTab === t.id ? 'active' : ''}" data-tchtab="${t.id}">${t.label}</button>`).join('')}</nav>`;
  }

  // ================= STUDENT VIEWS =================
  function renderStudentContent(stu) {
    if (!stu) return '<div class="card">找不到學生記錄</div>';
    if (state.studentTab === 'report') return renderPrintableReportView(stu, false);

    const tasks = stu.followUpTasks || [];
    const doneCnt = tasks.filter(t => t.status === 'mastered').length;
    const practiceCnt = (stu.practiceHistory || []).length;

    const hero = `
      <div class="student-hero">
        <div class="hero-top">
          <div>
            <h2 class="hero-name">
              ${esc(stu.nameZh)} <span style="font-size:0.95rem;font-weight:500;color:#475569;">${esc(stu.nameEn)}</span>
              <span class="badge badge-blue">${esc(stu.className)}・考號 ${esc(stu.examNo)}</span>
              <span class="badge badge-purple">目標：${esc(stu.targetLevel)}</span>
            </h2>
            <div style="font-size:0.84rem;color:#475569;">
              卷別：<strong>${stu.medium === 'ENG' ? '英文卷 (M1)' : '中文卷 (數1)'}</strong> ｜ 組別：<strong>${esc(stu.tierGroup)}</strong>
            </div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <div style="text-align:center;background:#fff;padding:7px 12px;border-radius:10px;border:1px solid #cbd5e1;">
              <div style="font-size:0.72rem;color:#64748b;">Mock 1 基準</div>
              <div style="font-size:1.25rem;font-weight:800;color:#1d4ed8;">${stu.mock1Total}<span style="font-size:0.8rem;">/100</span></div>
              <div style="font-size:0.7rem;color:#475569;">甲${stu.secAScore}・乙${stu.secBScore}</div>
            </div>
            <div style="text-align:center;background:#fff;padding:7px 12px;border-radius:10px;border:1px solid #cbd5e1;">
              <div style="font-size:0.72rem;color:#64748b;">跟進已掌握</div>
              <div style="font-size:1.25rem;font-weight:800;color:#15803d;">${doneCnt}/${tasks.length}</div>
              <div style="font-size:0.7rem;color:#475569;">AI 累計批改 ${practiceCnt} 次</div>
            </div>
          </div>
        </div>
        <div class="strategy-banner"><strong>🎯 個人化提分主軸：</strong>${esc(stu.strategySummary)}</div>
      </div>
    `;

    if (state.studentTab === 'diag') return hero + renderStuDiag(stu);
    if (state.studentTab === 'plan') return hero + renderStuPlan(stu);
    if (state.studentTab === 'bank') return hero + renderStuBank(stu);
    if (state.studentTab === 'papers') return hero + renderResourceLibraryView(stu, true);
    if (state.studentTab === 'feedback') return hero + renderStuHistory(stu);
    return hero;
  }

  function renderStuDiag(stu) {
    const mp = stu.monthlyProgress || {};
    const monthCards = ['2026-10', '2026-12', '2027-01', '2027-02'].map(k => {
      const b = mp[k] || { label: k, practiceCount: 0, avgScorePct: null };
      return `
        <div class="kpi-card" style="padding:12px 14px;">
          <div class="kpi-label">${esc(b.label)}</div>
          <div class="kpi-value" style="font-size:1.35rem;color:${b.avgScorePct !== null ? '#1d4ed8' : '#94a3b8'};">
            ${b.avgScorePct !== null ? `${b.avgScorePct}%` : '待記錄'}
          </div>
          <div class="kpi-sub">${k === '2026-10' ? `Mock 1 實得 ${stu.mock1Total} 分` : `AI 判改練習 ${b.practiceCount} 次`}</div>
        </div>
      `;
    }).join('');

    const topicRows = state.db.topics.map(t => {
      const st = stu.topicStats[t.id] || { baselinePct: 0, currentPct: 0 };
      const lvl = getMasteryLevel(st.currentPct);
      const diff = st.currentPct - st.baselinePct;
      const expanded = state.expandedTopicId === t.id;
      return `
        <div class="topic-row" data-toggle-topic="${t.id}" style="cursor:pointer;">
          <div class="topic-row-header">
            <div>
              <strong style="font-size:0.9rem;">${esc(t.code)}｜${esc(t.nameZh)}</strong>
              ${st.flaggedByTeacher ? '<span class="badge badge-red" style="margin-left:5px;">重點跟進</span>' : ''}
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              ${diff !== 0 ? `<span class="badge ${diff > 0 ? 'badge-green' : 'badge-red'}">${diff > 0 ? `+${diff}%` : `${diff}%`}</span>` : ''}
              <span class="badge ${lvl.badge}">${st.currentPct}%</span>
            </div>
          </div>
          <div class="progress-track"><div class="progress-fill ${lvl.fill}" style="width:${st.currentPct}%;"></div></div>
          <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:#64748b;margin-top:4px;">
            <span>公開試佔分 ~${t.dseWeight}%（基準 ${st.baselinePct}%）</span>
            <span>${expanded ? '▲ 收起' : '▼ 查看公式陷阱 & 練習'}</span>
          </div>
          ${expanded ? `
            <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #cbd5e1;font-size:0.83rem;">
              <div style="margin-bottom:4px;"><strong>📐 必背公式：</strong>${fmtMath(t.keyFormulas)}</div>
              <div style="color:#991b1b;margin-bottom:8px;"><strong>⚠️ 常犯陷阱：</strong>${fmtMath(t.commonTraps)}</div>
              <button type="button" class="btn btn-primary btn-sm" data-goto-topic-practice="${t.id}">✍️ 立即做此課題分類練習 →</button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    const exam = state.db.exams[0];
    const pUrl = stu.medium === 'ENG' ? exam.paperEngPath : exam.paperChiPath;

    return `
      <div class="grid-4" style="margin-bottom:14px;">${monthCards}</div>
      <div class="grid-2">
        <div class="card">
          <h3 class="card-title">🕸️ 課題強弱雷達圖 ＆ 三個月追蹤曲線</h3>
          ${buildRadarSvg(stu)}
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
            ${buildThreeMonthTrendSvg(stu)}
          </div>
        </div>
        <div class="card">
          <h3 class="card-title">
            <span>🚦 八大課題掌握度紅綠燈</span>
            <span style="font-size:0.74rem;color:#64748b;">點擊展開公式及即時練習</span>
          </h3>
          ${topicRows}
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>📋 First Mock 逐題表現診斷</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a class="btn btn-soft btn-sm" href="${esc(pUrl)}" target="_blank" rel="noopener">📄 開啟原卷 PDF</a>
            <a class="btn btn-sm" href="${esc(exam.solutionPath)}" target="_blank" rel="noopener">✅ 參考答案</a>
          </div>
        </div>
        <div class="q-grid">
          ${exam.questions.map(q => {
            const raw = stu.scores[q.qId] ?? 0;
            const maxM = Math.max(q.fullMark, raw);
            const pct = Math.round((raw / maxM) * 100);
            const cls = pct >= 75 ? 'q-strong' : pct >= 50 ? 'q-mid' : 'q-weak';
            const bCls = pct >= 75 ? 'badge-green' : pct >= 50 ? 'badge-amber' : 'badge-red';
            return `
              <div class="q-card ${cls}">
                <div>
                  <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                    <strong>${q.section === 'A' ? '甲部' : '乙部'} ${esc(q.label)}</strong>
                    <span class="badge ${bCls}">${raw}/${maxM} (${pct}%)</span>
                  </div>
                  <div style="font-size:0.82rem;font-weight:700;color:#1e293b;">${esc(q.qType)}</div>
                  ${pct < 75 ? `<div style="margin-top:5px;font-size:0.76rem;color:#991b1b;background:#fef2f2;padding:5px 7px;border-radius:6px;">⚠️ ${esc(q.commonError)}</div>` : ''}
                </div>
                <button type="button" class="btn btn-soft btn-sm" data-goto-topic-practice="${q.topicId}">練習同類題 →</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function renderStuPlan(stu) {
    const phases = ['M1_DEC', 'M2_JAN', 'M3_FEB'];
    const tasks = stu.followUpTasks || [];

    return `
      <div class="card" style="background:linear-gradient(90deg,#eff6ff,#f0fdf4);border-color:#93c5fd;">
        <div style="font-size:0.88rem;color:#0f172a;">
          <strong>📸 AI 手寫拍照判改流程：</strong>在紙上完成下方弱項跟進題 → 點擊 <strong>「📷 拍照／作答交 AI 判改」</strong> → 用手機／iPad 影低算式上傳 → AI 即時批改步驟分 (M) 與答案分 (A)，並<strong>自動記錄到你的三個月學習檔案</strong>！
        </div>
      </div>
      ${phases.map(pKey => {
        const pTasks = tasks.filter(t => t.monthKey === pKey);
        if (!pTasks.length) return '';
        const first = pTasks[0];
        const doneCnt = pTasks.filter(t => t.status === 'mastered').length;
        return `
          <div class="phase-block">
            <div class="phase-header">
              <div>
                <h3 style="margin:0;font-size:1rem;">${esc(first.monthLabel)}</h3>
                <div style="font-size:0.8rem;color:#475569;">${esc(first.phaseGoal)}</div>
              </div>
              <span class="badge ${doneCnt === pTasks.length ? 'badge-green' : 'badge-blue'}">已達標 ${doneCnt}/${pTasks.length}</span>
            </div>
            <div class="task-list">
              ${pTasks.map(tk => {
                const qObj = state.db.questionBank.find(q => q.id === tk.questionId);
                const pUrl = qObj ? (stu.medium === 'ENG' ? qObj.paperEng : qObj.paperChi) : '';
                const sBadge =
                  tk.status === 'mastered' ? `<span class="badge badge-green">✓ 已達標 (${tk.scoreEarned ?? ''}/${tk.maxMarks})</span>` :
                  tk.status === 'retry' ? `<span class="badge badge-red">🔁 需訂正重試 (${tk.scoreEarned ?? 0}/${tk.maxMarks})</span>` :
                  '<span class="badge badge-amber">⏳ 待作答</span>';
                return `
                  <div class="task-card status-${esc(tk.status)}">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                      <div>
                        <span class="badge badge-blue">${esc(tk.topicName)}</span>
                        <span class="badge badge-gray">${esc(tk.tier)}</span>
                        <strong style="margin-left:4px;">${esc(tk.questionSource)}</strong>
                        <span style="font-size:0.78rem;color:#64748b;">（${tk.maxMarks} 分）</span>
                      </div>
                      ${sBadge}
                    </div>
                    <div style="font-size:0.8rem;color:#0f766e;font-weight:700;margin-top:5px;">🎯 ${esc(tk.reason)}</div>
                    ${qObj ? `<div class="task-prompt">${fmtMath(qObj.prompt)}</div>` : ''}
                    ${tk.teacherFeedback ? `<div style="padding:8px 11px;background:#eff6ff;border-left:3px solid #1d4ed8;border-radius:6px;font-size:0.83rem;margin-bottom:8px;"><strong>🤖 最新判改評語：</strong>${esc(tk.teacherFeedback)}</div>` : ''}
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                      <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        ${pUrl ? `<a class="btn btn-sm" href="${esc(pUrl)}" target="_blank" rel="noopener">📄 查看原卷 PDF</a>` : ''}
                      </div>
                      <button type="button" class="btn btn-primary btn-sm" data-open-practice="${esc(tk.questionId)}|${esc(tk.id)}">
                        📷 ${tk.status === 'mastered' ? '再次練習 / 查看判改' : '拍照／作答交 AI 判改'}
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}
    `;
  }

  function renderStuBank(stu) {
    const filtered = state.db.questionBank.filter(q => {
      if (state.bankFilterTopic !== 'ALL' && q.topicId !== state.bankFilterTopic) return false;
      if (state.bankFilterTier !== 'ALL' && !q.tier.startsWith(state.bankFilterTier)) return false;
      if (state.bankFilterSource === 'HKEP' && !/HKEP/i.test(q.source)) return false;
      if (state.bankFilterSource === 'DSE' && !/DSE|HKDSE/i.test(q.source)) return false;
      if (state.bankFilterSource === 'SCHOOL' && /HKEP|DSE|HKDSE/i.test(q.source)) return false;
      if (state.bankWeakOnly && (stu.topicStats[q.topicId]?.currentPct ?? 50) >= 75) return false;
      return true;
    });

    const attemptedMap = {};
    for (const sub of stu.practiceHistory || []) {
      attemptedMap[sub.questionId] = sub;
    }

    return `
      <div class="card">
        <div class="card-title">
          <span>📚 M1 分類練習中心（現有 ${state.db.questionBank.length} 題，揀題即做 → AI 即時判改）</span>
          <button type="button" class="btn btn-soft btn-sm" data-jump-res="${esc(state.bankFilterTopic)}">📑 前往完整試卷及分章工作紙庫</button>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <select class="select-input" id="bankTopicSel">
            <option value="ALL">全部八大課題 (T1–T8)</option>
            ${state.db.topics.map(t => `<option value="${t.id}" ${state.bankFilterTopic === t.id ? 'selected' : ''}>${esc(t.code)} ${esc(t.nameZh)} (掌握 ${stu.topicStats[t.id]?.currentPct ?? 0}%)</option>`).join('')}
          </select>
          <select class="select-input" id="bankTierSel">
            <option value="ALL" ${state.bankFilterTier === 'ALL' ? 'selected' : ''}>全部難度</option>
            <option value="基礎補底" ${state.bankFilterTier === '基礎補底' ? 'selected' : ''}>基礎補底 (Lv 2–3)</option>
            <option value="進階穩奪" ${state.bankFilterTier === '進階穩奪' ? 'selected' : ''}>進階穩奪 (Lv 4)</option>
            <option value="摘星挑戰" ${state.bankFilterTier === '摘星挑戰' ? 'selected' : ''}>摘星挑戰 (Lv 5–5**)</option>
          </select>
          <select class="select-input" id="bankSourceSel">
            <option value="ALL" ${state.bankFilterSource === 'ALL' ? 'selected' : ''}>全部試題出處</option>
            <option value="HKEP" ${state.bankFilterSource === 'HKEP' ? 'selected' : ''}>HKEP 模擬試卷 (2023–24 新增)</option>
            <option value="DSE" ${state.bankFilterSource === 'DSE' ? 'selected' : ''}>HKDSE 歷屆真題</option>
            <option value="SCHOOL" ${state.bankFilterSource === 'SCHOOL' ? 'selected' : ''}>校內測考及模擬試</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.85rem;font-weight:700;cursor:pointer;">
            <input type="checkbox" id="bankWeakChk" ${state.bankWeakOnly ? 'checked' : ''}/>
            🔥 只顯示我的紅／黃燈弱項課題 (&lt;75%)
          </label>
        </div>
      </div>

      ${filtered.map(q => {
        const tObj = state.db.topics.find(t => t.id === q.topicId);
        const pct = stu.topicStats[q.topicId]?.currentPct ?? 50;
        const lv = getMasteryLevel(pct);
        const prev = attemptedMap[q.id];
        const pUrl = stu.medium === 'ENG' ? q.paperEng : q.paperChi;
        return `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
              <div>
                <span class="badge ${lv.badge}">${esc(tObj?.code)} ${esc(tObj?.nameZh)} (${pct}%)</span>
                <span class="badge badge-gray">${esc(q.tier)}</span>
                <strong style="margin-left:5px;">${esc(q.source)}</strong>
                <span style="font-size:0.78rem;color:#64748b;">（${q.marks} 分）</span>
              </div>
              ${prev ? `<span class="badge ${prev.percentage >= 75 ? 'badge-green' : 'badge-red'}">上次 AI 判改：${prev.scoreEarned}/${prev.maxMarks} (${prev.percentage}%)</span>` : ''}
            </div>
            <div style="font-size:0.83rem;font-weight:700;color:#1d4ed8;margin-top:6px;">題型：${esc(q.qType)}</div>
            <div class="task-prompt">${fmtMath(q.prompt)}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${pUrl ? `<a class="btn btn-sm" href="${esc(pUrl)}" target="_blank" rel="noopener">📄 原卷 PDF</a>` : ''}
              </div>
              <button type="button" class="btn btn-primary btn-sm" data-open-practice="${esc(q.id)}|">✍️ 立即作答 & AI 判改</button>
            </div>
          </div>
        `;
      }).join('') || '<div class="card">此篩選下暫無題目，請調整篩選條件查看全部題庫。</div>'}
    `;
  }

  function renderResourceLibraryView(stu, isStudentContext) {
    const allRes = state.db.resourceLibrary || [];
    const totalFiles = allRes.reduce((acc, r) => acc + (r.files?.length || 0), 0);
    const mockCount = allRes.filter(r => r.category === 'mock_exam').length;
    const trainCount = allRes.filter(r => r.category === 'exam_training').length;
    const chCount = allRes.filter(r => r.category === 'chapter_ws').length;

    const CAT_LABELS = {
      mock_exam: { text: '模擬試卷', badge: 'badge-purple' },
      dse_past: { text: 'HKDSE 歷屆試題', badge: 'badge-red' },
      school_exam: { text: '校內／期終試卷', badge: 'badge-blue' },
      exam_training: { text: '文憑試應試特訓', badge: 'badge-amber' },
      chapter_ws: { text: '分章練習・工作紙・小測', badge: 'badge-green' }
    };

    const qStr = (state.resSearch || '').trim().toLowerCase();
    const filtered = allRes.filter(item => {
      if (state.resFilterCat !== 'ALL' && item.category !== state.resFilterCat) return false;
      if (state.resFilterPub !== 'ALL' && item.publisher !== state.resFilterPub) return false;
      if (state.resFilterTopic !== 'ALL' && !(item.topicIds || []).includes(state.resFilterTopic)) return false;
      if (isStudentContext && state.resWeakOnly && stu) {
        const hasWeak = (item.topicIds || []).some(tid => (stu.topicStats?.[tid]?.currentPct ?? 50) < 75);
        if (!hasWeak) return false;
      }
      if (qStr) {
        const hay = `${item.title} ${item.subtitle} ${item.publisher} ${item.yearOrChapter}`.toLowerCase();
        if (!hay.includes(qStr)) return false;
      }
      return true;
    });

    const prefMed = (isStudentContext && stu) ? stu.medium : null;

    return `
      <div class="grid-4" style="margin-bottom:14px;">
        <div class="kpi-card">
          <div class="kpi-label">收錄模擬試卷（校內・HKEP・中大）</div>
          <div class="kpi-value" style="color:#6d28d9;">${mockCount} 套</div>
          <div class="kpi-sub">涵蓋 2019–2026 歷年全卷連評卷參考</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">文憑試應試特訓及練習</div>
          <div class="kpi-value" style="color:#b45309;">${trainCount} 套</div>
          <div class="kpi-sub">中大出版社應試特訓 I–IV 及 EP 單元</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">分章工作紙・小測・題庫</div>
          <div class="kpi-value" style="color:#15803d;">${chCount} 章</div>
          <div class="kpi-sub">HKEP Ch.1–16 ＋ 中大 Ch.1–12</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">可即時下載／開啟檔案</div>
          <div class="kpi-value" style="color:#1d4ed8;">${totalFiles} 份</div>
          <div class="kpi-sub">PDF 直接瀏覽・Word (.doc/.docx) 一鍵下載</div>
        </div>
      </div>

      <div class="card">
        <h3 class="card-title">📑 M1 試卷、應試特訓及分章工作紙資源庫（顯示 ${filtered.length} / ${allRes.length} 項）</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <select class="select-input" id="resCatSel">
            <option value="ALL" ${state.resFilterCat === 'ALL' ? 'selected' : ''}>全部資源類別</option>
            <option value="mock_exam" ${state.resFilterCat === 'mock_exam' ? 'selected' : ''}>🎯 模擬試卷（校內・HKEP・中大）</option>
            <option value="dse_past" ${state.resFilterCat === 'dse_past' ? 'selected' : ''}>🏛️ HKDSE 歷屆試題及示例</option>
            <option value="school_exam" ${state.resFilterCat === 'school_exam' ? 'selected' : ''}>🏫 校內測考及期終試</option>
            <option value="exam_training" ${state.resFilterCat === 'exam_training' ? 'selected' : ''}>🚀 文憑試應試特訓 (ET / EP)</option>
            <option value="chapter_ws" ${state.resFilterCat === 'chapter_ws' ? 'selected' : ''}>📝 分章工作紙・小測・題庫</option>
          </select>
          <select class="select-input" id="resPubSel">
            <option value="ALL" ${state.resFilterPub === 'ALL' ? 'selected' : ''}>全部來源／出版社</option>
            <option value="HKEP 教圖" ${state.resFilterPub === 'HKEP 教圖' ? 'selected' : ''}>HKEP 教育出版社</option>
            <option value="中大出版社" ${state.resFilterPub === '中大出版社' ? 'selected' : ''}>中大出版社 (Chung Tai)</option>
            <option value="校內試卷" ${state.resFilterPub === '校內試卷' ? 'selected' : ''}>校內試卷</option>
            <option value="HKDSE 考評局" ${state.resFilterPub === 'HKDSE 考評局' ? 'selected' : ''}>HKDSE 考評局</option>
          </select>
          <select class="select-input" id="resTopicSel">
            <option value="ALL" ${state.resFilterTopic === 'ALL' ? 'selected' : ''}>全部課題 (T1–T8)</option>
            ${state.db.topics.map(t => `<option value="${t.id}" ${state.resFilterTopic === t.id ? 'selected' : ''}>${esc(t.code)} ${esc(t.nameZh)}</option>`).join('')}
          </select>
          <input type="text" class="text-input" id="resSearchInput" placeholder="搜尋年份、章節或關鍵字..." value="${esc(state.resSearch)}" style="min-width:190px;flex:1;" />
          ${isStudentContext ? `
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.84rem;font-weight:700;cursor:pointer;">
              <input type="checkbox" id="resWeakChk" ${state.resWeakOnly ? 'checked' : ''}/>
              🔥 只顯示我的弱項課題資源
            </label>
          ` : ''}
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:12px;">
        ${filtered.map(item => {
          const catInfo = CAT_LABELS[item.category] || { text: item.category, badge: 'badge-gray' };
          const files = item.files || [];
          const isMany = files.length > 6;
          const isExpanded = state.expandedResId === item.id;
          const shownFiles = (isMany && !isExpanded) ? files.slice(0, 6) : files;
          const topicBadges = (item.topicIds || []).length === 8
            ? '<span class="badge badge-gray">全課程 T1–T8</span>'
            : (item.topicIds || []).map(tid => {
                const t = state.db.topics.find(x => x.id === tid);
                return `<span class="badge badge-blue">${esc(t?.code || tid)}</span>`;
              }).join(' ');
          return `
            <div class="card" style="margin-bottom:0;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                <div>
                  <span class="badge ${catInfo.badge}">${esc(catInfo.text)}</span>
                  <span class="badge badge-gray">${esc(item.publisher)}</span>
                  ${topicBadges}
                </div>
                <span style="font-size:0.78rem;color:#64748b;font-weight:700;">共 ${files.length} 份檔案</span>
              </div>
              <div style="font-size:1rem;font-weight:800;color:#0f172a;">${esc(item.title)}</div>
              <div style="font-size:0.82rem;color:#475569;margin:2px 0 10px;">${esc(item.subtitle)}</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                ${shownFiles.map(f => {
                  const isSol = f.kind === 'solution';
                  const isPref = prefMed && f.lang === prefMed && !isSol;
                  const cls = isPref ? 'btn btn-primary btn-sm' : (isSol ? 'btn btn-soft btn-sm' : 'btn btn-sm');
                  const icon = f.url && f.url.includes('drive.google.com')
                    ? '☁️'
                    : (f.ext === '.pdf' ? (isSol ? '✅' : '📄') : (isSol ? '📝' : '📥'));
                  if (!f.url) {
                    return `<span class="badge badge-gray" title="請先在 gdrive_links.json 填入學校 Google Drive 連結">📂 ${esc(f.label)}（待連結 Drive）</span>`;
                  }
                  return `<a class="${cls}" href="${esc(f.url)}" target="_blank" rel="noopener" ${f.driveHint ? `title="請在學校 Google Drive 中開啟：${esc(f.driveHint)}"` : ''}>${icon} ${esc(f.label)}</a>`;
                }).join('')}
                ${isMany ? `
                  <button type="button" class="btn btn-sm" style="border-style:dashed;" data-toggle-res="${esc(item.id)}">
                    ${isExpanded ? '▲ 收起其餘檔案' : `▼ 展開全部 ${files.length} 份檔案`}
                  </button>
                ` : ''}
              </div>
            </div>
          `;
        }).join('') || '<div class="card">找不到符合條件的試卷或練習資源，請調整篩選條件。</div>'}
      </div>
    `;
  }

  function renderStuHistory(stu) {
    const subs = (stu.practiceHistory || []).slice().reverse();
    const logs = (stu.markingLogs || []).slice().reverse();

    return `
      <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div>
          <strong>🗂️ 三個月個人作答及 AI 判改檔案庫</strong>
          <div style="font-size:0.82rem;color:#64748b;">共記錄 ${subs.length} 次線上／手寫練習判改・${logs.length} 筆階段性評語</div>
        </div>
        <button type="button" class="btn btn-soft btn-sm" data-stutab="report" id="btnStuOpenReportFromHist">📄 查看 A4 個人追蹤報告</button>
      </div>

      ${subs.length > 0 ? `
        <div class="card">
          <h3 class="card-title">📸 我的手寫作答與 AI 逐題判改紀錄</h3>
          ${subs.map(sub => `
            <div style="border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:12px;background:#f8fafc;">
              <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
                <div>
                  <span class="badge badge-blue">${esc(sub.date)}</span>
                  <strong style="margin-left:6px;">${esc(sub.questionSource)}</strong>
                  <span style="font-size:0.8rem;color:#64748b;">（${esc(sub.topicName)}）</span>
                </div>
                <span class="badge ${sub.percentage >= 75 ? 'badge-green' : 'badge-red'}">得分：${sub.scoreEarned} / ${sub.maxMarks} (${sub.percentage}%)</span>
              </div>
              <div style="font-size:0.76rem;color:#64748b;margin-bottom:6px;">判改引擎：${esc(sub.gradedBy)} ${sub.teacherReviewed ? '｜✅ 老師已覆核' : ''}</div>
              ${(sub.errorTags || []).length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">${sub.errorTags.map(t => `<span class="badge badge-red">⚠️ ${esc(t)}</span>`).join('')}</div>` : ''}
              <div style="font-size:0.86rem;margin-bottom:6px;"><strong>🔍 批改診斷：</strong>${esc(sub.diagnosticComment)}</div>
              <div style="font-size:0.84rem;color:#1e3a8a;background:#eff6ff;padding:8px 10px;border-radius:8px;margin-bottom:6px;"><strong>✅ 標準步驟／關鍵點：</strong>${fmtMath(sub.correctedSteps)}</div>
              ${sub.teacherReviewComment ? `<div style="font-size:0.85rem;color:#0f766e;background:#f0fdfa;padding:8px 10px;border-radius:8px;margin-bottom:6px;"><strong>👨‍🏫 老師覆核評語：</strong>${esc(sub.teacherReviewComment)}</div>` : ''}
              ${(sub.imageUrls || []).length ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                  ${sub.imageUrls.map(u => `<a href="${esc(imgWithToken(u))}" target="_blank" rel="noopener"><img src="${esc(imgWithToken(u))}" alt="手寫答卷" style="height:82px;border-radius:8px;border:1px solid #cbd5e1;"/></a>`).join('')}
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div class="card">
        <h3 class="card-title">📜 測驗及階段性批改時間軸</h3>
        ${logs.map(lg => `
          <div style="border-left:3px solid #1d4ed8;padding:4px 0 12px 14px;margin-left:6px;">
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;">
              <strong>${esc(lg.date)}｜${esc(lg.assessmentTitle)}</strong>
              <span class="badge badge-purple">${esc(lg.scoreText)}</span>
            </div>
            <div style="font-size:0.86rem;color:#334155;margin-top:4px;">${esc(lg.diagnosticComment)}</div>
            <div style="font-size:0.83rem;color:#1d4ed8;margin-top:3px;">👉 ${esc(lg.actionAdvice)}</div>
          </div>
        `).join('')}
      </div>
    `;
  }

  // ================= TEACHER VIEWS =================
  function renderTeacherContent(stu) {
    if (state.teacherTab === 'overview') return renderTchOverview();
    if (state.teacherTab === 'ai_review') return renderTchAiReview(stu);
    if (state.teacherTab === 'qbank_exam') return renderTchQBankAndExam();
    if (state.teacherTab === 'papers') return renderResourceLibraryView(stu, false);
    if (state.teacherTab === 'settings') return renderTchSettings();
    if (state.teacherTab === 'reports') {
      if (state.batchPrintAll) {
        return `
          <div class="card no-print" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <strong>🖨️ 全班 19 份個人追蹤報告批量列印模式</strong>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn" id="btnExitBatch">返回單人預覽</button>
              <button type="button" class="btn btn-primary" onclick="window.print()">🖨️ 立即列印 / 存為 PDF</button>
            </div>
          </div>
          ${state.db.students.map((s, idx) => `<div class="${idx > 0 ? 'page-break' : ''}">${renderPrintableReportView(s, true)}</div>`).join('')}
        `;
      }
      return renderPrintableReportView(stu, false);
    }
    return '';
  }

  function renderTchOverview() {
    const students = state.db.students;
    const avg = (students.reduce((a, s) => a + s.mock1Total, 0) / students.length).toFixed(1);
    const totalAiSubs = students.reduce((a, s) => a + (s.practiceHistory || []).length, 0);
    const allTasks = students.flatMap(s => s.followUpTasks || []);
    const doneTasks = allTasks.filter(t => t.status === 'mastered').length;
    const lans = state.db.serverMeta?.lan || [];
    const port = state.db.serverMeta?.port || 3080;

    const filtered = students.filter(s => {
      if (state.classFilterGroup !== 'ALL' && !s.tierGroup.startsWith(state.classFilterGroup)) return false;
      if (state.classFilterMedium !== 'ALL' && s.medium !== state.classFilterMedium) return false;
      return true;
    });

    return `
      ${lans.length ? `
        <div class="card" style="background:linear-gradient(90deg,#eff6ff,#f0fdfa);border-color:#93c5fd;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div>
              <strong>📲 學生手機／iPad 登入及安裝網址（課室同 Wi-Fi）：</strong>
              ${lans.map(l => `<code style="background:#fff;padding:4px 9px;border-radius:6px;border:1px solid #bfdbfe;margin-left:6px;font-weight:700;">http://${esc(l.address)}:${port}</code>`).join('')}
              <div style="font-size:0.8rem;color:#475569;margin-top:4px;">學生預設登入帳號：<strong>考號（如 85）</strong>｜預設密碼：<strong>m1 + 考號（如 m185）</strong>（可於「師生帳號密碼」頁列印登入卡）</div>
            </div>
            ${!state.db.serverMeta?.hasGeminiKey ? `<button type="button" class="btn btn-primary btn-sm" data-tchtab="settings">⚙️ 前往設定 Gemini API Key 啟用手寫視覺批改</button>` : '<span class="badge badge-green">✓ Gemini 視覺批改運作中</span>'}
          </div>
        </div>
      ` : ''}

      <div class="grid-4" style="margin-bottom:14px;">
        <div class="kpi-card"><div class="kpi-label">Mock 1 全班平均</div><div class="kpi-value">${avg}<span style="font-size:0.9rem;color:#64748b;">/100</span></div><div class="kpi-sub">及格人數：${students.filter(s => s.mock1Total >= 40).length} / ${students.length}</div></div>
        <div class="kpi-card"><div class="kpi-label">全班 AI 累計判改次數</div><div class="kpi-value" style="color:#1d4ed8;">${totalAiSubs} <span style="font-size:0.9rem;">次</span></div><div class="kpi-sub">每次作答自動寫入三個月曲線</div></div>
        <div class="kpi-card"><div class="kpi-label">弱項跟進任務達成</div><div class="kpi-value" style="color:#15803d;">${doneTasks}<span style="font-size:0.9rem;color:#64748b;">/${allTasks.length}</span></div><div class="kpi-sub">未達標會自動加派同型跟進題</div></div>
        <div class="kpi-card"><div class="kpi-label">全班最弱課題</div><div class="kpi-value" style="font-size:1.12rem;color:#b91c1c;margin:8px 0;">T4 積分・T3 變率・T5 條件概率</div><div class="kpi-sub">題庫現有 ${state.db.questionBank.length} 道分層跟進題</div></div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>🔥 全班 19 人強弱掌握度及三個月 AI 練習追蹤表</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <select class="select-input" id="tchFilterGroup" style="padding:5px 10px;font-size:0.82rem;">
              <option value="ALL" ${state.classFilterGroup === 'ALL' ? 'selected' : ''}>全部組別</option>
              <option value="奪星衝刺組" ${state.classFilterGroup === '奪星衝刺組' ? 'selected' : ''}>奪星衝刺組 (65+)</option>
              <option value="穩三衝四組" ${state.classFilterGroup === '穩三衝四組' ? 'selected' : ''}>穩三衝四組 (40–64)</option>
              <option value="補底保合格組" ${state.classFilterGroup === '補底保合格組' ? 'selected' : ''}>補底保合格組 (&lt;40)</option>
            </select>
            <select class="select-input" id="tchFilterMed" style="padding:5px 10px;font-size:0.82rem;">
              <option value="ALL" ${state.classFilterMedium === 'ALL' ? 'selected' : ''}>中＋英文卷</option>
              <option value="CHI" ${state.classFilterMedium === 'CHI' ? 'selected' : ''}>中文卷 (數1)</option>
              <option value="ENG" ${state.classFilterMedium === 'ENG' ? 'selected' : ''}>英文卷 (M1)</option>
            </select>
            <button type="button" class="btn btn-soft btn-sm" id="btnDownloadCsv">📊 匯出 Excel (.csv)</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th><th>考號</th><th class="left">姓名</th><th>Mock1</th>
                <th>T1</th><th>T2</th><th>T3</th><th>T4</th><th>T5</th><th>T6</th><th>T7</th><th>T8</th>
                <th>AI練習</th><th>跟進完成</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.map(s => {
                const done = (s.followUpTasks || []).filter(t => t.status === 'mastered').length;
                const tot = (s.followUpTasks || []).length;
                return `
                  <tr>
                    <td>${s.classOrder}</td>
                    <td><strong>${esc(s.examNo)}</strong></td>
                    <td class="left"><strong>${esc(s.nameZh)}</strong> <span style="font-size:0.74rem;color:#64748b;">(${s.medium === 'ENG' ? 'M1' : '數1'})</span></td>
                    <td><strong>${s.mock1Total}</strong></td>
                    ${state.db.topics.map(t => {
                      const p = s.topicStats[t.id]?.currentPct ?? 0;
                      return `<td><span class="heat-cell ${getMasteryLevel(p).heat}">${p}%</span></td>`;
                    }).join('')}
                    <td><strong>${(s.practiceHistory || []).length} 次</strong></td>
                    <td>${done}/${tot}</td>
                    <td>
                      <button type="button" class="btn btn-soft btn-sm" data-preview-stu="${esc(s.id)}">查看學生端</button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderTchAiReview(stu) {
    const allSubs = [];
    for (const s of state.db.students) {
      for (const p of s.practiceHistory || []) {
        allSubs.push({ stu: s, sub: p });
      }
    }
    allSubs.sort((a, b) => String(b.sub.submittedAt).localeCompare(String(a.sub.submittedAt)));

    return `
      <div class="grid-2">
        <div class="card">
          <h3 class="card-title">🤖 全班最新 AI 判改及手寫答卷覆核箱（共 ${allSubs.length} 筆）</h3>
          ${allSubs.length === 0 ? `
            <div style="padding:18px;text-align:center;color:#64748b;background:#f8fafc;border-radius:10px;">
              暫時未有學生提交 AI 練習。你可以按上方 <strong>「🤖 模擬此學生作答 & AI 判改」</strong> 即時體驗手寫圖片上傳及自動記分流程！
            </div>
          ` : allSubs.slice(0, 20).map(({ stu: s, sub }) => `
            <div style="border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:10px;background:#fff;">
              <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <div>
                  <strong>[考號 ${esc(s.examNo)}] ${esc(s.nameZh)}</strong> — <strong>${esc(sub.questionSource)}</strong>
                  <div style="font-size:0.75rem;color:#64748b;">${esc(sub.date)}｜${esc(sub.gradedBy)}</div>
                </div>
                <span class="badge ${sub.percentage >= 75 ? 'badge-green' : 'badge-red'}">AI 給分：${sub.scoreEarned}/${sub.maxMarks} (${sub.percentage}%)</span>
              </div>
              ${sub.answerText ? `<div style="font-size:0.82rem;margin-top:5px;"><strong>學生輸入答案：</strong>${esc(sub.answerText)}</div>` : ''}
              <div style="font-size:0.82rem;color:#334155;margin-top:4px;"><strong>AI 診斷：</strong>${esc(sub.diagnosticComment)}</div>
              ${(sub.imageUrls || []).length ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
                  ${sub.imageUrls.map(u => `<a href="${esc(imgWithToken(u))}" target="_blank" rel="noopener"><img src="${esc(imgWithToken(u))}" style="height:74px;border-radius:8px;border:1px solid #cbd5e1;" alt="手寫圖"/></a>`).join('')}
                </div>
              ` : ''}
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed #e2e8f0;">
                <label style="font-size:0.78rem;font-weight:700;">老師覆核改分：</label>
                <input type="number" class="text-input" id="revScore_${esc(sub.id)}" value="${sub.scoreEarned}" min="0" max="${sub.maxMarks}" style="width:68px;padding:4px 8px;font-size:0.82rem;"/>
                <span style="font-size:0.78rem;">/ ${sub.maxMarks}</span>
                <input type="text" class="text-input" id="revCmt_${esc(sub.id)}" placeholder="補充老師評語（選填）" value="${esc(sub.teacherReviewComment || '')}" style="flex:1;min-width:150px;padding:4px 8px;font-size:0.82rem;"/>
                <button type="button" class="btn btn-primary btn-sm" data-save-review="${esc(s.id)}|${esc(sub.id)}">${sub.teacherReviewed ? '更新覆核' : '確認覆核'}</button>
              </div>
            </div>
          `).join('')}
        </div>

        <div class="card">
          <h3 class="card-title">✍️ 為【${esc(stu.nameZh)}】手動新增紙本測驗批改及派題</h3>
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="grid-2" style="gap:8px;">
              <input type="text" class="text-input" id="mkTitle" placeholder="測驗名稱（如：12月微積分小測）" value="${esc(state.markingDraft.title)}"/>
              <input type="date" class="text-input" id="mkDate" value="${esc(state.markingDraft.date)}"/>
            </div>
            <div class="grid-2" style="gap:8px;">
              <input type="number" class="text-input" id="mkEarned" placeholder="實得分數" value="${esc(state.markingDraft.scoreEarned)}"/>
              <input type="number" class="text-input" id="mkMax" placeholder="滿分" value="${esc(state.markingDraft.scoreMax)}"/>
            </div>
            <div>
              <div style="font-size:0.8rem;font-weight:700;margin-bottom:5px;">涉及弱項課題：</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${state.db.topics.map(t => {
                  const ck = state.markingDraft.topicIds.includes(t.id);
                  return `<label class="badge ${ck ? 'badge-blue' : 'badge-gray'}" style="cursor:pointer;padding:4px 9px;"><input type="checkbox" data-mk-topic="${t.id}" ${ck ? 'checked' : ''}/> ${esc(t.code)} ${esc(t.nameZh.slice(0, 6))}</label>`;
                }).join('')}
              </div>
            </div>
            <div>
              <div style="font-size:0.8rem;font-weight:700;margin-bottom:5px;">失分原因標籤：</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${ERROR_TAG_OPTIONS.map(tag => {
                  const ck = state.markingDraft.errorTags.includes(tag);
                  return `<label class="badge ${ck ? 'badge-red' : 'badge-gray'}" style="cursor:pointer;padding:4px 9px;"><input type="checkbox" data-mk-err="${esc(tag)}" ${ck ? 'checked' : ''}/> ${esc(tag.slice(0, 10))}</label>`;
                }).join('')}
              </div>
            </div>
            <textarea class="textarea-input" id="mkDiag" rows="3" placeholder="批改詳細診斷評語...">${esc(state.markingDraft.diagnosticComment)}</textarea>
            <textarea class="textarea-input" id="mkAdvice" rows="2" placeholder="下一步跟進建議...">${esc(state.markingDraft.actionAdvice)}</textarea>
            <button type="button" class="btn btn-primary" id="btnSaveManualMark">💾 儲存批改並寫入該生三個月紀錄</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderTchQBankAndExam() {
    const stu = getCurrentStudent();
    return `
      <div class="grid-2">
        <div class="card">
          <div class="card-title">
            <span>📚 題庫擴充管理（現有 ${state.db.questionBank.length} 題，隨時追加免重設）</span>
            <button type="button" class="btn btn-primary btn-sm" id="btnOpenAddQuestion">➕ 新增題目入題庫</button>
          </div>
          <div style="max-height:380px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;">
            ${state.db.questionBank.slice().reverse().map(q => `
              <div style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:#f8fafc;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <span class="badge badge-blue">${esc(q.topicId)}</span>
                  <span class="badge badge-gray">${esc(q.tier.slice(0, 4))}</span>
                  <strong style="font-size:0.88rem;margin-left:4px;">${esc(q.source)}</strong>（${q.marks}分）
                  <div style="font-size:0.78rem;color:#475569;">${esc(q.qType)}</div>
                </div>
                <button type="button" class="btn btn-sm" data-edit-question="${esc(q.id)}">編輯</button>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="card">
          <h3 class="card-title">👤 修改學生基本資料（當前：${esc(stu.nameZh)}）</h3>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div class="grid-2" style="gap:8px;">
              <div><label style="font-size:0.78rem;font-weight:700;">考號 (亦為登入帳號)</label><input type="text" class="text-input" id="edExamNo" style="width:100%;" value="${esc(stu.examNo)}"/></div>
              <div>
                <label style="font-size:0.78rem;font-weight:700;">卷別</label>
                <select class="select-input" id="edMed" style="width:100%;">
                  <option value="CHI" ${stu.medium === 'CHI' ? 'selected' : ''}>中文卷 (數1)</option>
                  <option value="ENG" ${stu.medium === 'ENG' ? 'selected' : ''}>英文卷 (M1)</option>
                </select>
              </div>
            </div>
            <div class="grid-2" style="gap:8px;">
              <div><label style="font-size:0.78rem;font-weight:700;">中文姓名</label><input type="text" class="text-input" id="edNameZh" style="width:100%;" value="${esc(stu.nameZh)}"/></div>
              <div><label style="font-size:0.78rem;font-weight:700;">英文姓名</label><input type="text" class="text-input" id="edNameEn" style="width:100%;" value="${esc(stu.nameEn)}"/></div>
            </div>
            <div><label style="font-size:0.78rem;font-weight:700;">目標等級</label><input type="text" class="text-input" id="edTarget" style="width:100%;" value="${esc(stu.targetLevel)}"/></div>
            <button type="button" class="btn btn-primary btn-sm" id="btnSaveStuInfo">💾 儲存學生資料（自動同步登入考號）</button>
          </div>
        </div>
      </div>

      <div class="card">
        <h3 class="card-title">➕ 批量錄入全班新一次測驗／模擬試成績（自動按月份歸入三個月追蹤曲線）</h3>
        <div class="grid-3" style="margin-bottom:10px;">
          <input type="text" class="text-input" id="bTitle" placeholder="例如：1月微積分測驗 / F.6 Mock 2"/>
          <input type="date" class="text-input" id="bDate" value="${new Date().toISOString().slice(0, 10)}"/>
          <input type="number" class="text-input" id="bFull" value="100" placeholder="滿分"/>
        </div>
        <div class="table-wrap" style="max-height:280px;overflow-y:auto;margin-bottom:10px;">
          <table class="data-table">
            <thead><tr><th>#</th><th>考號</th><th class="left">姓名</th><th>Mock 1</th><th>新測驗得分</th></tr></thead>
            <tbody>
              ${state.db.students.map(s => `
                <tr>
                  <td>${s.classOrder}</td><td>${esc(s.examNo)}</td><td class="left"><strong>${esc(s.nameZh)}</strong></td><td>${s.mock1Total}</td>
                  <td><input type="number" class="text-input" data-bscore="${esc(s.id)}" style="width:100px;padding:4px 8px;" placeholder="分數"/></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <button type="button" class="btn btn-primary" id="btnSaveBatchScores">📈 確認錄入全班成績</button>
      </div>
    `;
  }

  function renderTchSettings() {
    const sm = state.db.serverMeta || {};
    return `
      <div class="grid-2">
        <div class="card">
          <h3 class="card-title">⚙️ Google Gemini AI 手寫視覺判改設定</h3>
          <p style="font-size:0.84rem;color:#475569;margin-top:0;">
            填入免費或學校的 <strong>Gemini API Key</strong>（可於 Google AI Studio 取得）後，學生上傳的手寫微積分算式、樹狀圖及概率步驟相片將由 Gemini 視覺模型逐行批改 M 分與 A 分。金鑰只加密存於伺服器端，學生端絕不外洩。
          </p>
          <div style="margin-bottom:10px;">
            <span class="badge ${sm.hasGeminiKey ? 'badge-green' : 'badge-amber'}">
              ${sm.hasGeminiKey ? `✓ 已啟用金鑰 (${esc(sm.keyMasked)})` : '目前使用內置檢查點引擎（未填 API Key）'}
            </span>
          </div>
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div>
              <label style="font-size:0.8rem;font-weight:700;">Gemini API Key</label>
              <input type="password" class="text-input" id="cfgGeminiKey" style="width:100%;" placeholder="貼上 AIzaSy... 金鑰"/>
            </div>
            <div>
              <label style="font-size:0.8rem;font-weight:700;">判改模型</label>
              <select class="select-input" id="cfgGeminiModel" style="width:100%;">
                <option value="gemini-2.5-flash" ${sm.geminiModel === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash（推薦：速度快、精準辨識手寫數學）</option>
                <option value="gemini-2.5-pro" ${sm.geminiModel === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro（最高階深度推理）</option>
              </select>
            </div>
            <button type="button" class="btn btn-primary" id="btnSaveAiKey">💾 儲存並即時啟用 Gemini 視覺判改</button>
          </div>

          <div style="margin-top:16px;padding:12px;background:#f8fafc;border-radius:10px;border:1px solid var(--border);font-size:0.82rem;">
            <strong>☁️ 隨時放上雲端（讓學生在家 24 小時用手機登入）：</strong>
            <div style="color:#475569;margin-top:4px;">
              系統資料夾已內置 <code>package.json</code>、<code>Dockerfile</code> 及 <code>render.yaml</code>。當你想放上網時，只需上傳至 Render / Railway / Zeabur 並設定環境變數 <code>GEMINI_API_KEY</code>，全班學生在家即可用同一網址安裝手機 App 登入！
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <span>🔐 全班師生登入帳號與密碼管理</span>
            <button type="button" class="btn btn-soft btn-sm" id="btnPrintLoginCards">🖨️ 列印學生登入帳號派發單</button>
          </div>
          <div class="table-wrap" style="max-height:420px;overflow-y:auto;">
            <table class="data-table">
              <thead><tr><th>身份</th><th class="left">名稱</th><th>登入帳號</th><th>預設／重設密碼</th><th>操作</th></tr></thead>
              <tbody>
                ${(state.accountsList || []).map(acc => `
                  <tr>
                    <td><span class="badge ${acc.role === 'teacher' ? 'badge-purple' : 'badge-blue'}">${acc.role === 'teacher' ? '老師' : '學生'}</span></td>
                    <td class="left"><strong>${esc(acc.displayName)}</strong></td>
                    <td><code>${esc(acc.username)}</code></td>
                    <td><code>${esc(acc.defaultPasswordHint)}</code></td>
                    <td>
                      <button type="button" class="btn btn-sm" data-reset-pwd="${esc(acc.id)}|${esc(acc.displayName)}">重設密碼</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  // ================= PRINTABLE A4 REPORT =================
  function renderPrintableReportView(stu, isBatch) {
    const tasks = stu.followUpTasks || [];
    const doneCnt = tasks.filter(t => t.status === 'mastered').length;
    const subsCnt = (stu.practiceHistory || []).length;
    const latestLog = (stu.markingLogs || [])[stu.markingLogs.length - 1];

    return `
      ${isBatch ? '' : `
        <div class="card no-print" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <div><strong>📄 A4 個人化學習及三個月追蹤報告</strong>（可直接列印或另存為 PDF）</div>
          <div style="display:flex;gap:8px;">
            ${state.authUser?.role === 'teacher' ? `<button type="button" class="btn btn-soft" id="btnBatchAllReports">📚 全班 19 人批量列印</button>` : ''}
            <button type="button" class="btn btn-primary" onclick="window.print()">🖨️ 列印 / 儲存 PDF</button>
          </div>
        </div>
      `}
      <div class="print-report-wrapper">
        <div class="report-school-header">
          <div>
            <div style="font-size:0.82rem;color:#475569;font-weight:700;">${esc(state.db.meta.schoolName)}（${esc(state.db.meta.schoolNameEn)}）</div>
            <h2 style="margin:2px 0 0;font-size:1.3rem;">HKDSE 數學延伸部分 (M1) 個人化學習及三個月 AI 跟進報告</h2>
          </div>
          <div style="text-align:right;font-size:0.78rem;color:#475569;">
            <div>追蹤期：2026年12月 – 2027年3月</div>
            <div>科任老師：${esc(state.db.meta.teacher)}</div>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;background:#f8fafc;padding:10px 12px;border-radius:10px;border:1px solid #cbd5e1;margin-bottom:12px;font-size:0.83rem;">
          <div><strong>姓名：</strong>${esc(stu.nameZh)} (${esc(stu.nameEn)})</div>
          <div><strong>班別／考號：</strong>${esc(stu.className)} (考號 ${esc(stu.examNo)})</div>
          <div><strong>卷別：</strong>${stu.medium === 'ENG' ? '英文卷 (M1)' : '中文卷 (數1)'}</div>
          <div><strong>目標等級：</strong>${esc(stu.targetLevel)}</div>
          <div><strong>Mock 1 基準：</strong>${stu.mock1Total}/100 (甲${stu.secAScore}+乙${stu.secBScore})</div>
          <div><strong>AI 判改練習：</strong>累計 ${subsCnt} 次</div>
          <div><strong>跟進達成：</strong>${doneCnt} / ${tasks.length} 題已達標</div>
          <div><strong>更新日期：</strong>${esc(state.db.meta.lastUpdated)}</div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:14px;align-items:center;margin-bottom:12px;">
          <div style="border:1px solid #e2e8f0;border-radius:10px;padding:8px;">
            ${buildRadarSvg(stu)}
          </div>
          <div>
            <table class="data-table" style="font-size:0.78rem;">
              <thead><tr><th class="left">M1 課題</th><th>基準</th><th>目前掌握</th><th>狀態</th></tr></thead>
              <tbody>
                ${state.db.topics.map(t => {
                  const st = stu.topicStats[t.id] || { baselinePct: 0, currentPct: 0 };
                  const lv = getMasteryLevel(st.currentPct);
                  return `<tr><td class="left"><strong>${esc(t.code)}</strong> ${esc(t.nameZh)}</td><td>${st.baselinePct}%</td><td><strong>${st.currentPct}%</strong></td><td><span class="badge ${lv.badge}">${lv.label}</span></td></tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>

        ${latestLog ? `
          <div style="border:1px solid #93c5fd;background:#f8fbff;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:0.83rem;">
            <div style="font-weight:800;color:#1e3a8a;">📝 最新批改診斷（${esc(latestLog.assessmentTitle)}・${esc(latestLog.scoreText)}）</div>
            <div style="margin-top:3px;"><strong>診斷分析：</strong>${esc(latestLog.diagnosticComment)}</div>
            <div style="margin-top:2px;"><strong>跟進建議：</strong>${esc(latestLog.actionAdvice)}</div>
          </div>
        ` : ''}

        <div style="font-weight:800;font-size:0.9rem;margin-bottom:6px;">🗓️ 三個月個人化題型跟進清單</div>
        <table class="data-table" style="font-size:0.77rem;">
          <thead><tr><th>#</th><th class="left">階段</th><th class="left">課題</th><th class="left">推薦題目與題型</th><th>得分／狀態</th></tr></thead>
          <tbody>
            ${tasks.map((tk, i) => `
              <tr>
                <td>${i + 1}</td>
                <td class="left">${esc(tk.monthLabel.split('：')[0])}</td>
                <td class="left">${esc(tk.topicName.slice(0, 9))}</td>
                <td class="left"><strong>${esc(tk.questionSource)}</strong> — ${esc(tk.questionType)}</td>
                <td><strong>${tk.status === 'mastered' ? `☑ 已掌握 ${tk.scoreEarned !== null ? `(${tk.scoreEarned}/${tk.maxMarks})` : ''}` : tk.status === 'retry' ? `✗ 需重做 (${tk.scoreEarned ?? 0}/${tk.maxMarks})` : '☐ 待完成'}</strong></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div class="report-sign-grid">
          <div class="report-sign-box"><strong>學生自評及目標簽署：</strong></div>
          <div class="report-sign-box"><strong>科任老師簽署：</strong></div>
          <div class="report-sign-box"><strong>家長簽署：</strong></div>
        </div>
      </div>
    `;
  }

  // ================= MODALS (AI PRACTICE / INSTALL / PASSWORD / QUESTION EDITOR) =================
  function renderModals() {
    if (!state.activeModal) return '';

    if (state.activeModal.type === 'practice') {
      const stu = getCurrentStudent();
      const pm = state.practiceModal;
      const q = state.db.questionBank.find(x => x.id === pm.questionId);
      if (!q) return '';
      const pUrl = stu?.medium === 'ENG' ? q.paperEng : q.paperChi;
      const hasGemini = state.db?.serverMeta?.hasGeminiKey;

      return `
        <div class="modal-backdrop" id="modalBackdrop">
          <div class="modal-sheet">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px;">
              <div>
                <span class="badge badge-blue">${esc(q.topicId)}</span>
                <span class="badge badge-gray">${esc(q.tier)}</span>
                <h3 style="margin:4px 0 0;font-size:1.08rem;">✍️ ${esc(q.source)}（滿分 ${q.marks} 分）</h3>
              </div>
              <button type="button" class="btn btn-sm" id="btnCloseModal">✕ 關閉</button>
            </div>

            <div class="task-prompt">${fmtMath(q.prompt)}</div>
            ${pUrl ? `<div style="margin-bottom:10px;"><a class="btn btn-soft btn-sm" href="${esc(pUrl)}" target="_blank" rel="noopener">📄 點此打開原卷 PDF 查看完整圖表／排版</a></div>` : ''}

            ${pm.result ? `
              <div style="border:2px solid ${pm.result.percentage >= 75 ? '#22c55e' : '#f59e0b'};background:${pm.result.percentage >= 75 ? '#f0fdf4' : '#fffbeb'};border-radius:14px;padding:14px;margin-bottom:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
                  <strong style="font-size:1.05rem;">🤖 AI 判改完成！已自動寫入三個月追蹤紀錄</strong>
                  <span class="badge ${pm.result.percentage >= 75 ? 'badge-green' : 'badge-red'}" style="font-size:0.9rem;padding:5px 12px;">
                    得分：${pm.result.scoreEarned} / ${pm.result.maxMarks} (${pm.result.percentage}%)
                  </span>
                </div>
                <div style="font-size:0.76rem;color:#64748b;margin-bottom:8px;">引擎：${esc(pm.result.gradedBy)}</div>
                ${(pm.result.stepMarks || []).length ? `
                  <div style="background:#fff;border-radius:8px;padding:8px 10px;margin-bottom:8px;border:1px solid #e2e8f0;font-size:0.83rem;">
                    ${pm.result.stepMarks.map(sm => `<div style="margin-bottom:3px;">${sm.awarded ? '✅' : '❌'} <strong>${esc(sm.part)} [${esc(sm.markType)}]：</strong>${esc(sm.comment)}</div>`).join('')}
                  </div>
                ` : ''}
                ${(pm.result.errorTags || []).length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">${pm.result.errorTags.map(t => `<span class="badge badge-red">⚠️ ${esc(t)}</span>`).join('')}</div>` : ''}
                <div style="font-size:0.88rem;margin-bottom:6px;"><strong>✅ 優點：</strong>${esc(pm.result.strengthComment)}</div>
                <div style="font-size:0.88rem;margin-bottom:6px;"><strong>🔍 錯處與步驟診斷：</strong>${esc(pm.result.diagnosticComment)}</div>
                <div style="font-size:0.85rem;background:#fff;padding:9px 11px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:8px;">
                  <strong>📐 標準步驟／得分關鍵：</strong>${fmtMath(pm.result.correctedSteps)}
                </div>
                <div style="font-size:0.86rem;color:#1e3a8a;"><strong>🚀 下一步建議：</strong>${esc(pm.result.actionAdvice)}</div>
                ${pm.autoNextQ ? `
                  <div style="margin-top:10px;padding:10px;background:#eff6ff;border-radius:8px;border:1px solid #93c5fd;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                    <span style="font-size:0.83rem;">📌 因本題未達 75%，系統已自動為你加派同課題強化題：<strong>${esc(pm.autoNextQ.source)}</strong></span>
                    <button type="button" class="btn btn-primary btn-sm" data-open-practice="${esc(pm.autoNextQ.id)}|">立即挑戰下一題 →</button>
                  </div>
                ` : ''}
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button type="button" class="btn" id="btnRetrySameQuestion">🔄 重新上傳訂正</button>
                <button type="button" class="btn btn-primary" id="btnCloseModalDone">完成並返回</button>
              </div>
            ` : `
              <div style="display:flex;flex-direction:column;gap:12px;">
                <div>
                  <label style="font-size:0.84rem;font-weight:800;display:block;margin-bottom:6px;">1️⃣ 手寫解題步驟拍照／上傳相片（支援手機鏡頭直拍，最多 3 張）：</label>
                  <label class="camera-dropzone" for="cameraFileInput" style="display:block;">
                    <div style="font-size:1.5rem;">📷</div>
                    <div style="font-weight:700;color:#1d4ed8;font-size:0.92rem;">點此開啟相機拍照 或 從相簿選擇手寫算式圖</div>
                    <div style="font-size:0.76rem;color:#64748b;margin-top:2px;">請確保微積分符號、上下限及樹狀圖字跡清晰</div>
                    <input type="file" id="cameraFileInput" accept="image/*" multiple style="display:none;"/>
                  </label>
                  ${pm.images.length > 0 ? `
                    <div class="photo-preview-row">
                      ${pm.images.map((im, idx) => `
                        <div class="photo-thumb-wrap">
                          <img src="${im.dataUrl}" alt="預覽"/>
                          <button type="button" class="photo-remove-btn" data-rm-photo="${idx}">✕</button>
                        </div>
                      `).join('')}
                    </div>
                  ` : ''}
                </div>

                <div>
                  <label style="font-size:0.84rem;font-weight:800;display:block;margin-bottom:4px;">2️⃣ 輸入各分題最終數值答案（例如：(a) k=2, (b) 0.9104）：</label>
                  <input type="text" class="text-input" id="pmAnswerText" style="width:100%;" placeholder="輸入最終數值或代數答案..." value="${esc(pm.answerText)}"/>
                </div>

                <div>
                  <label style="font-size:0.84rem;font-weight:800;display:block;margin-bottom:4px;">3️⃣ 補充關鍵算式或卡關位（選填，如未影相可直接在此輸入算式）：</label>
                  <textarea class="textarea-input" id="pmStepsText" rows="3" style="width:100%;" placeholder="例如：設 u = 4^t + 1，du = 4^t ln 4 dt...">${esc(pm.studentSteps)}</textarea>
                </div>

                ${!hasGemini ? `
                  <div style="padding:8px 11px;background:#f8fafc;border-radius:8px;border:1px solid #cbd5e1;font-size:0.79rem;color:#475569;">
                    💡 提示：目前未填 Gemini API Key，系統會以內置檢查點對照你的數值答案並儲存手寫相片供老師覆核；你亦可選填自評預估得分（滿分 ${q.marks}）：
                    <input type="number" class="text-input" id="pmSelfScore" min="0" max="${q.marks}" style="width:72px;padding:3px 7px;margin-left:6px;" value="${esc(pm.selfEvalScore)}" placeholder="選填"/>
                  </div>
                ` : ''}

                <button type="button" class="btn btn-primary" id="btnSubmitAiGrade" style="padding:12px;font-size:0.96rem;" ${pm.submitting ? 'disabled' : ''}>
                  ${pm.submitting ? '⏳ AI 閱卷員正在批改你的步驟與算式...' : '🤖 提交交由 AI 即時判改並記錄進度'}
                </button>
              </div>
            `}
          </div>
        </div>
      `;
    }

    if (state.activeModal.type === 'install') {
      return `
        <div class="modal-backdrop" id="modalBackdrop">
          <div class="modal-sheet">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
              <h3 style="margin:0;">📲 將「DSE M1 學習」安裝成手機／平板 App</h3>
              <button type="button" class="btn btn-sm" id="btnCloseModal">✕</button>
            </div>
            ${deferredInstallPrompt ? `
              <div style="margin-bottom:14px;">
                <button type="button" class="btn btn-primary" id="btnTriggerNativeInstall" style="width:100%;padding:12px;">✨ 一鍵安裝 App 到桌面</button>
              </div>
            ` : ''}
            <div style="display:flex;flex-direction:column;gap:12px;font-size:0.88rem;">
              <div style="padding:12px;background:#f8fafc;border-radius:10px;border:1px solid var(--border);">
                <strong>🍎 iPhone / iPad (Safari 瀏覽器)：</strong>
                <ol style="margin:6px 0 0;padding-left:20px;">
                  <li>用 Safari 打開此網址，點擊畫面頂部或底部的 <strong>「分享」圖示（方框向上箭咀 ⬆️）</strong>。</li>
                  <li>向下滑動揀選 <strong>「加入主畫面 (Add to Home Screen)」</strong> → 按右上角「新增」。</li>
                  <li>主畫面即會出現 <strong>「DSE M1 學習」App 圖示</strong>，點擊即可全螢幕使用及拍照上傳！</li>
                </ol>
              </div>
              <div style="padding:12px;background:#f8fafc;border-radius:10px;border:1px solid var(--border);">
                <strong>🤖 Android 手機／平板 (Chrome 瀏覽器)：</strong>
                <ol style="margin:6px 0 0;padding-left:20px;">
                  <li>點擊 Chrome 右上角 <strong>「⋮」選單</strong>。</li>
                  <li>點選 <strong>「安裝應用程式 (Install app)」或「新增至主畫面」</strong> 即可。</li>
                </ol>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (state.activeModal.type === 'password') {
      return `
        <div class="modal-backdrop" id="modalBackdrop">
          <div class="modal-sheet" style="max-width:420px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
              <h3 style="margin:0;">🔑 修改個人登入密碼</h3>
              <button type="button" class="btn btn-sm" id="btnCloseModal">✕</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              <input type="password" class="text-input" id="pwdOld" placeholder="輸入現有密碼"/>
              <input type="password" class="text-input" id="pwdNew" placeholder="輸入新密碼（至少 4 位）"/>
              <button type="button" class="btn btn-primary" id="btnConfirmChangePwd">確認修改密碼</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.activeModal.type === 'edit_question') {
      const q = state.activeModal.question || {
        id: '', topicId: 'T1', tier: '進階穩奪 (Lv 4)', marks: 6,
        source: '', qType: '', prompt: '', focus: '', checkpoint: '', paperChi: '', paperEng: '', solutionUrl: ''
      };
      return `
        <div class="modal-backdrop" id="modalBackdrop">
          <div class="modal-sheet">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
              <h3 style="margin:0;">${q.id ? '✏️ 編輯題庫題目' : '➕ 新增題目至 M1 題庫'}</h3>
              <button type="button" class="btn btn-sm" id="btnCloseModal">✕</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:9px;font-size:0.84rem;">
              <div class="grid-3" style="gap:8px;">
                <div>
                  <label style="font-weight:700;">所屬課題</label>
                  <select class="select-input" id="eqTopic" style="width:100%;">
                    ${state.db.topics.map(t => `<option value="${t.id}" ${q.topicId === t.id ? 'selected' : ''}>${esc(t.code)} ${esc(t.nameZh.slice(0, 8))}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label style="font-weight:700;">難度層級</label>
                  <select class="select-input" id="eqTier" style="width:100%;">
                    <option value="基礎補底 (Lv 2-3)" ${q.tier.startsWith('基礎') ? 'selected' : ''}>基礎補底 (Lv 2-3)</option>
                    <option value="進階穩奪 (Lv 4)" ${q.tier.startsWith('進階') ? 'selected' : ''}>進階穩奪 (Lv 4)</option>
                    <option value="摘星挑戰 (Lv 5-5**)" ${q.tier.startsWith('摘星') ? 'selected' : ''}>摘星挑戰 (Lv 5-5**)</option>
                  </select>
                </div>
                <div>
                  <label style="font-weight:700;">滿分</label>
                  <input type="number" class="text-input" id="eqMarks" style="width:100%;" value="${q.marks || 6}"/>
                </div>
              </div>
              <input type="text" class="text-input" id="eqSource" placeholder="試卷出處（如：HKDSE 2025 M1 Q4 / 校內小測3 Q2）" value="${esc(q.source)}"/>
              <input type="text" class="text-input" id="eqType" placeholder="題型標籤（如：代換積分法求定積分面積）" value="${esc(q.qType)}"/>
              <textarea class="textarea-input" id="eqPrompt" rows="3" placeholder="題目內容摘要（供學生及 AI 閱卷參考）...">${esc(q.prompt)}</textarea>
              <input type="text" class="text-input" id="eqFocus" placeholder="針對痛點／訓練目標..." value="${esc(q.focus)}"/>
              <textarea class="textarea-input" id="eqCheck" rows="2" placeholder="標準答案與 M/A 得分檢查點（AI 判改核心依據）...">${esc(q.checkpoint)}</textarea>
              <input type="text" class="text-input" id="eqPaperChi" placeholder="中文卷 PDF 路徑（選填，如 /papers/past/xxx.pdf#page=3）" value="${esc(q.paperChi || '')}"/>
              <input type="text" class="text-input" id="eqPaperEng" placeholder="英文卷 PDF 路徑（選填）" value="${esc(q.paperEng || '')}"/>
              <div style="display:flex;justify-content:space-between;margin-top:6px;">
                ${q.id ? `<button type="button" class="btn" style="color:#b91c1c;border-color:#fca5a5;" id="btnDeleteQuestion" data-del-qid="${esc(q.id)}">刪除此題</button>` : '<span></span>'}
                <button type="button" class="btn btn-primary" id="btnSaveQuestion" data-save-qid="${esc(q.id || '')}">💾 儲存題目入庫</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return '';
  }

  // ================= RENDER ENTRY & EVENTS =================
  function renderAll() {
    const root = document.getElementById('rootApp');
    const modalRoot = document.getElementById('modalContainer');
    if (state.loading) {
      root.innerHTML = `<div class="login-screen"><div style="color:#fff;font-weight:700;">⏳ 正在載入系統...</div></div>`;
      modalRoot.innerHTML = '';
      return;
    }
    if (!state.authUser || !state.db) {
      root.innerHTML = renderLoginScreen();
      modalRoot.innerHTML = renderModals();
      bindLoginEvents();
      bindModalEvents();
      return;
    }
    root.innerHTML = renderAuthenticatedApp();
    modalRoot.innerHTML = renderModals();
    bindAppEvents();
    bindModalEvents();
  }

  function bindLoginEvents() {
    document.querySelectorAll('[data-login-role]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.loginRoleHint = btn.dataset.loginRole;
        state.loginError = '';
        renderAll();
      });
    });

    document.getElementById('btnShowInstallOnLogin')?.addEventListener('click', () => {
      state.activeModal = { type: 'install' };
      renderAll();
    });

    document.getElementById('loginForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const username = document.getElementById('loginUsername').value.trim();
      const password = document.getElementById('loginPassword').value;
      try {
        if (state.staticMode) {
          try {
            await staticVaultLogin(username, password);
            state.loginError = '';
            renderAll();
          } catch (err) {
            state.loginError = err.message || '考試編號／帳號或密碼不正確，請重試。';
            renderAll();
          }
          return;
        }
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          state.loginError = data.error || '登入失敗';
          renderAll();
          return;
        }
        state.token = data.token;
        state.authUser = data.user;
        state.loginError = '';
        localStorage.setItem(TOKEN_KEY, data.token);
        await refreshData();
        renderAll();
      } catch (err) {
        state.loginError = '無法連接伺服器，請確認伺服器已啟動。';
        renderAll();
      }
    });
  }

  function openPracticeModal(questionId, taskId) {
    state.practiceModal = {
      questionId,
      taskId: taskId || null,
      answerText: '',
      studentSteps: '',
      selfEvalScore: '',
      images: [],
      submitting: false,
      result: null,
      autoNextQ: null
    };
    state.activeModal = { type: 'practice' };
    renderAll();
  }

  function bindAppEvents() {
    const stu = getCurrentStudent();

    document.getElementById('btnLogout')?.addEventListener('click', () => logout(true));
    document.getElementById('btnInstallApp')?.addEventListener('click', () => {
      state.activeModal = { type: 'install' };
      renderAll();
    });
    document.getElementById('btnChangePwd')?.addEventListener('click', () => {
      state.activeModal = { type: 'password' };
      renderAll();
    });

    document.getElementById('btnToggleTeacherPreview')?.addEventListener('click', () => {
      state.teacherViewMode = state.teacherViewMode === 'preview_student' ? 'admin' : 'preview_student';
      renderAll();
    });

    document.getElementById('teacherStuSelect')?.addEventListener('change', e => {
      state.selectedStudentId = e.target.value;
      state.batchPrintAll = false;
      renderAll();
    });

    document.getElementById('btnQuickTestAi')?.addEventListener('click', () => {
      const firstPending = (stu?.followUpTasks || []).find(t => t.status !== 'mastered') || (stu?.followUpTasks || [])[0];
      const qId = firstPending?.questionId || state.db.questionBank[0]?.id;
      if (qId) openPracticeModal(qId, firstPending?.id || '');
    });

    document.getElementById('btnQuickJumpReport')?.addEventListener('click', () => {
      state.teacherViewMode = 'admin';
      state.teacherTab = 'reports';
      state.batchPrintAll = false;
      renderAll();
    });

    // Tab switches
    document.querySelectorAll('[data-stutab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.studentTab = btn.dataset.stutab;
        window.scrollTo({ top: 0, behavior: 'smooth' });
        renderAll();
      });
    });

    document.querySelectorAll('[data-tchtab]').forEach(btn => {
      btn.addEventListener('click', async () => {
        state.teacherTab = btn.dataset.tchtab;
        state.batchPrintAll = false;
        if (state.teacherTab === 'settings') {
          const accRes = await apiFetch('/api/teacher/accounts').catch(() => ({ accounts: [] }));
          state.accountsList = accRes.accounts || [];
        }
        renderAll();
      });
    });

    // Student diagnostic topic expand & practice jump
    document.querySelectorAll('[data-toggle-topic]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('button')) return;
        const tid = el.dataset.toggleTopic;
        state.expandedTopicId = state.expandedTopicId === tid ? null : tid;
        renderAll();
      });
    });

    document.querySelectorAll('[data-goto-topic-practice]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        state.bankFilterTopic = btn.dataset.gotoTopicPractice;
        state.bankWeakOnly = false;
        state.studentTab = 'bank';
        renderAll();
      });
    });

    // Open AI Practice Modal
    document.querySelectorAll('[data-open-practice]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [qId, tId] = btn.dataset.openPractice.split('|');
        openPracticeModal(qId, tId);
      });
    });

    // Bank filters
    document.getElementById('bankTopicSel')?.addEventListener('change', e => {
      state.bankFilterTopic = e.target.value;
      renderAll();
    });
    document.getElementById('bankTierSel')?.addEventListener('change', e => {
      state.bankFilterTier = e.target.value;
      renderAll();
    });
    document.getElementById('bankSourceSel')?.addEventListener('change', e => {
      state.bankFilterSource = e.target.value;
      renderAll();
    });
    document.getElementById('bankWeakChk')?.addEventListener('change', e => {
      state.bankWeakOnly = e.target.checked;
      renderAll();
    });
    document.querySelectorAll('[data-jump-res]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.resFilterTopic = btn.dataset.jumpRes || 'ALL';
        state.studentTab = 'papers';
        renderAll();
      });
    });

    // Resource library filters
    document.getElementById('resCatSel')?.addEventListener('change', e => {
      state.resFilterCat = e.target.value;
      renderAll();
    });
    document.getElementById('resPubSel')?.addEventListener('change', e => {
      state.resFilterPub = e.target.value;
      renderAll();
    });
    document.getElementById('resTopicSel')?.addEventListener('change', e => {
      state.resFilterTopic = e.target.value;
      renderAll();
    });
    document.getElementById('resWeakChk')?.addEventListener('change', e => {
      state.resWeakOnly = e.target.checked;
      renderAll();
    });
    document.getElementById('resSearchInput')?.addEventListener('input', e => {
      state.resSearch = e.target.value;
      renderAll();
      const inp = document.getElementById('resSearchInput');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    document.querySelectorAll('[data-toggle-res]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.toggleRes;
        state.expandedResId = state.expandedResId === id ? null : id;
        renderAll();
      });
    });

    // Teacher Overview filters & preview
    document.getElementById('tchFilterGroup')?.addEventListener('change', e => {
      state.classFilterGroup = e.target.value;
      renderAll();
    });
    document.getElementById('tchFilterMed')?.addEventListener('change', e => {
      state.classFilterMedium = e.target.value;
      renderAll();
    });
    document.querySelectorAll('[data-preview-stu]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedStudentId = btn.dataset.previewStu;
        state.teacherViewMode = 'preview_student';
        state.studentTab = 'diag';
        renderAll();
      });
    });

    document.getElementById('btnDownloadCsv')?.addEventListener('click', () => {
      const headers = ['班序', '考號', '姓名', '卷別', 'Mock1', ...state.db.topics.map(t => t.code), 'AI練習次數', '跟進完成數'];
      const rows = state.db.students.map(s => [
        s.classOrder, s.examNo, s.nameZh, s.medium === 'ENG' ? 'M1' : '數1', s.mock1Total,
        ...state.db.topics.map(t => `${s.topicStats[t.id]?.currentPct ?? 0}%`),
        (s.practiceHistory || []).length,
        (s.followUpTasks || []).filter(k => k.status === 'mastered').length
      ].map(v => `"${String(v ?? '')}"`).join(','));
      const blob = new Blob(['\uFEFF' + headers.join(',') + '\r\n' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `F6_M1_三個月追蹤總表_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    });

    // Teacher AI Review Save
    document.querySelectorAll('[data-save-review]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const [studentId, submissionId] = btn.dataset.saveReview.split('|');
        const newScore = Number(document.getElementById(`revScore_${submissionId}`)?.value || 0);
        const teacherComment = document.getElementById(`revCmt_${submissionId}`)?.value || '';
        try {
          await apiFetch('/api/teacher/review-submission', {
            method: 'POST',
            body: JSON.stringify({ studentId, submissionId, newScore, teacherComment })
          });
          await refreshData();
          renderAll();
          alert('已更新覆核分數及評語，學生端三個月數據已同步更新！');
        } catch (err) {
          alert(err.message);
        }
      });
    });

    // Teacher Manual Marking Save
    document.querySelectorAll('[data-mk-topic]').forEach(chk => {
      chk.addEventListener('change', () => {
        const tid = chk.dataset.mkTopic;
        if (chk.checked) state.markingDraft.topicIds.push(tid);
        else state.markingDraft.topicIds = state.markingDraft.topicIds.filter(x => x !== tid);
        renderAll();
      });
    });
    document.querySelectorAll('[data-mk-err]').forEach(chk => {
      chk.addEventListener('change', () => {
        const tag = chk.dataset.mkErr;
        if (chk.checked) state.markingDraft.errorTags.push(tag);
        else state.markingDraft.errorTags = state.markingDraft.errorTags.filter(x => x !== tag);
        renderAll();
      });
    });
    document.getElementById('btnSaveManualMark')?.addEventListener('click', async () => {
      const title = document.getElementById('mkTitle').value.trim() || '紙本專項測驗';
      const date = document.getElementById('mkDate').value;
      const earned = Number(document.getElementById('mkEarned').value || 0);
      const maxM = Number(document.getElementById('mkMax').value || 20);
      const pct = maxM > 0 ? Math.round((earned / maxM) * 100) : 0;
      const diag = document.getElementById('mkDiag').value.trim() || '已完成批改檢視。';
      const adv = document.getElementById('mkAdvice').value.trim() || '請完成弱項跟進題目。';

      stu.markingLogs = stu.markingLogs || [];
      stu.markingLogs.push({
        id: `mk-${Date.now()}`, date, assessmentTitle: title,
        scoreText: `${earned}/${maxM} (${pct}%)`, percentage: pct,
        errorTags: [...state.markingDraft.errorTags], strengthComment: '',
        diagnosticComment: diag, actionAdvice: adv
      });
      stu.assessments = stu.assessments || [];
      stu.assessments.push({ examId: `ex-${Date.now()}`, title, date, total: earned, fullMark: maxM, percentage: pct });
      for (const tid of state.markingDraft.topicIds) {
        if (stu.topicStats[tid]) stu.topicStats[tid].manualDelta = (stu.topicStats[tid].manualDelta || 0) + (pct >= 70 ? 6 : -3);
      }
      await apiFetch('/api/teacher/save-db', { method: 'POST', body: JSON.stringify(state.db) });
      state.markingDraft.title = '';
      state.markingDraft.scoreEarned = '';
      state.markingDraft.diagnosticComment = '';
      state.markingDraft.actionAdvice = '';
      await refreshData();
      renderAll();
      alert('已儲存批改記錄並同步至該生三個月追蹤檔案！');
    });

    // Question Bank Editor buttons
    document.getElementById('btnOpenAddQuestion')?.addEventListener('click', () => {
      state.activeModal = { type: 'edit_question', question: null };
      renderAll();
    });
    document.querySelectorAll('[data-edit-question]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = state.db.questionBank.find(x => x.id === btn.dataset.editQuestion);
        if (q) {
          state.activeModal = { type: 'edit_question', question: { ...q } };
          renderAll();
        }
      });
    });

    // Save Student Info & Batch Scores
    document.getElementById('btnSaveStuInfo')?.addEventListener('click', async () => {
      stu.examNo = document.getElementById('edExamNo').value.trim() || stu.examNo;
      stu.medium = document.getElementById('edMed').value;
      stu.nameZh = document.getElementById('edNameZh').value.trim() || stu.nameZh;
      stu.nameEn = document.getElementById('edNameEn').value.trim() || stu.nameEn;
      stu.targetLevel = document.getElementById('edTarget').value.trim() || stu.targetLevel;
      await apiFetch('/api/teacher/save-db', { method: 'POST', body: JSON.stringify(state.db) });
      await refreshData();
      renderAll();
      alert('已更新學生資料及同步登入考號！');
    });

    document.getElementById('btnSaveBatchScores')?.addEventListener('click', async () => {
      const title = document.getElementById('bTitle').value.trim();
      const date = document.getElementById('bDate').value;
      const full = Number(document.getElementById('bFull').value || 100);
      if (!title) return alert('請輸入新測驗名稱');
      let cnt = 0;
      document.querySelectorAll('[data-bscore]').forEach(inp => {
        if (inp.value === '') return;
        const val = Number(inp.value);
        const s = state.db.students.find(x => x.id === inp.dataset.bscore);
        if (s && !Number.isNaN(val)) {
          s.assessments = s.assessments || [];
          s.assessments.push({ examId: `b-${Date.now()}`, title, date, total: val, fullMark: full, percentage: Math.round((val / full) * 100) });
          cnt++;
        }
      });
      if (!cnt) return alert('請至少輸入一位學生的分數');
      await apiFetch('/api/teacher/save-db', { method: 'POST', body: JSON.stringify(state.db) });
      await refreshData();
      renderAll();
      alert(`成功錄入 ${cnt} 位學生成績！三個月追蹤數據已更新。`);
    });

    // Teacher AI Key & Account Password Management
    document.getElementById('btnSaveAiKey')?.addEventListener('click', async () => {
      const geminiApiKey = document.getElementById('cfgGeminiKey').value.trim();
      const geminiModel = document.getElementById('cfgGeminiModel').value;
      await apiFetch('/api/teacher/ai-config', {
        method: 'POST',
        body: JSON.stringify({ geminiApiKey, geminiModel })
      });
      await refreshData();
      renderAll();
      alert(geminiApiKey ? '✅ 已成功儲存並啟用 Gemini 視覺判改金鑰！' : '已清除金鑰，切換回內置檢查點模式。');
    });

    document.querySelectorAll('[data-reset-pwd]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const [userId, name] = btn.dataset.resetPwd.split('|');
        const newPassword = prompt(`請輸入【${name}】的新登入密碼（至少 4 位）：`);
        if (!newPassword || newPassword.length < 4) return;
        await apiFetch('/api/teacher/reset-password', {
          method: 'POST',
          body: JSON.stringify({ userId, newPassword })
        });
        const accRes = await apiFetch('/api/teacher/accounts');
        state.accountsList = accRes.accounts || [];
        renderAll();
        alert(`已重設 ${name} 的密碼為：${newPassword}`);
      });
    });

    document.getElementById('btnPrintLoginCards')?.addEventListener('click', () => {
      const lans = state.db.serverMeta?.lan || [];
      const appUrl = lans[0] ? `http://${lans[0].address}:${state.db.serverMeta?.port || 3080}` : location.origin;
      const win = window.open('', '_blank');
      const cards = (state.accountsList || []).filter(a => a.role === 'student').map(a => `
        <div style="border:1px dashed #334155;border-radius:10px;padding:12px;margin-bottom:10px;break-inside:avoid;font-family:sans-serif;">
          <div style="font-weight:800;font-size:14px;">HKDSE M1 個人化學習及 AI 判改 App 登入卡</div>
          <div style="margin-top:4px;font-size:13px;">學生：<strong>${esc(a.displayName)}</strong></div>
          <div style="font-size:13px;">手機／iPad 網址：<code>${esc(appUrl)}</code>（打開後按「加入主畫面」）</div>
          <div style="font-size:13px;">登入帳號（考號）：<strong>${esc(a.username)}</strong> ｜ 初始密碼：<strong>${esc(a.defaultPasswordHint)}</strong></div>
        </div>
      `).join('');
      win.document.write(`<html><head><title>學生登入卡</title></head><body onload="window.print()"><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">${cards}</div></body></html>`);
      win.document.close();
    });

    document.getElementById('btnBatchAllReports')?.addEventListener('click', () => {
      state.batchPrintAll = true;
      renderAll();
    });
    document.getElementById('btnExitBatch')?.addEventListener('click', () => {
      state.batchPrintAll = false;
      renderAll();
    });
  }

  function bindModalEvents() {
    document.getElementById('btnCloseModal')?.addEventListener('click', () => {
      state.activeModal = null;
      renderAll();
    });
    document.getElementById('btnCloseModalDone')?.addEventListener('click', () => {
      state.activeModal = null;
      renderAll();
    });
    document.getElementById('modalBackdrop')?.addEventListener('click', e => {
      if (e.target.id === 'modalBackdrop' && !state.practiceModal.submitting) {
        state.activeModal = null;
        renderAll();
      }
    });

    document.getElementById('btnTriggerNativeInstall')?.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(() => {});
        deferredInstallPrompt = null;
        state.activeModal = null;
        renderAll();
      }
    });

    document.getElementById('btnConfirmChangePwd')?.addEventListener('click', async () => {
      const oldPassword = document.getElementById('pwdOld').value;
      const newPassword = document.getElementById('pwdNew').value;
      try {
        await apiFetch('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({ oldPassword, newPassword })
        });
        state.activeModal = null;
        renderAll();
        alert('✅ 密碼已成功更新！');
      } catch (err) {
        alert(err.message);
      }
    });

    // Camera / Photo Upload inside AI Practice Modal
    document.getElementById('cameraFileInput')?.addEventListener('change', async e => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      state.practiceModal.answerText = document.getElementById('pmAnswerText')?.value || '';
      state.practiceModal.studentSteps = document.getElementById('pmStepsText')?.value || '';
      for (const f of files) {
        if (state.practiceModal.images.length >= 3) break;
        try {
          const compressed = await compressImageFile(f);
          state.practiceModal.images.push(compressed);
        } catch (err) {
          alert(err.message);
        }
      }
      renderAll();
    });

    document.querySelectorAll('[data-rm-photo]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rmPhoto);
        state.practiceModal.images.splice(idx, 1);
        renderAll();
      });
    });

    document.getElementById('btnRetrySameQuestion')?.addEventListener('click', () => {
      state.practiceModal.result = null;
      state.practiceModal.autoNextQ = null;
      renderAll();
    });

    document.getElementById('btnSubmitAiGrade')?.addEventListener('click', async () => {
      const pm = state.practiceModal;
      pm.answerText = document.getElementById('pmAnswerText')?.value.trim() || '';
      pm.studentSteps = document.getElementById('pmStepsText')?.value.trim() || '';
      const selfVal = document.getElementById('pmSelfScore')?.value;
      pm.selfEvalScore = selfVal !== undefined && selfVal !== '' ? Number(selfVal) : undefined;

      if (!pm.images.length && !pm.answerText && !pm.studentSteps) {
        alert('請先拍照上傳手寫解題步驟，或輸入你的數值答案／算式！');
        return;
      }

      pm.submitting = true;
      renderAll();

      try {
        const stu = getCurrentStudent();
        let res;
        if (state.staticMode) {
          res = gradeSubmissionLocally(stu, pm);
        } else {
          res = await apiFetch('/api/ai/grade-submission', {
            method: 'POST',
            body: JSON.stringify({
              studentId: stu.id,
              questionId: pm.questionId,
              taskId: pm.taskId,
              answerText: pm.answerText,
              studentSteps: pm.studentSteps,
              selfEvalScore: pm.selfEvalScore,
              images: pm.images
            })
          });
        }
        pm.submitting = false;
        pm.result = res.submission;
        pm.autoNextQ = res.autoRecommendedQuestion || null;
        await refreshData();
        renderAll();
      } catch (err) {
        pm.submitting = false;
        renderAll();
        alert('批改失敗：' + err.message);
      }
    });

    // Question Editor Save / Delete
    document.getElementById('btnSaveQuestion')?.addEventListener('click', async e => {
      const id = e.currentTarget.dataset.saveQid || '';
      const question = {
        id: id || undefined,
        topicId: document.getElementById('eqTopic').value,
        tier: document.getElementById('eqTier').value,
        marks: Number(document.getElementById('eqMarks').value || 6),
        source: document.getElementById('eqSource').value.trim(),
        qType: document.getElementById('eqType').value.trim(),
        prompt: document.getElementById('eqPrompt').value.trim(),
        focus: document.getElementById('eqFocus').value.trim(),
        checkpoint: document.getElementById('eqCheck').value.trim(),
        paperChi: document.getElementById('eqPaperChi').value.trim(),
        paperEng: document.getElementById('eqPaperEng').value.trim()
      };
      if (!question.source || !question.prompt) {
        return alert('請填寫試卷出處及題目內容摘要。');
      }
      await apiFetch('/api/teacher/question', {
        method: 'POST',
        body: JSON.stringify({ action: 'save', question })
      });
      state.activeModal = null;
      await refreshData();
      renderAll();
      alert('✅ 題目已成功儲存至題庫！');
    });

    document.getElementById('btnDeleteQuestion')?.addEventListener('click', async e => {
      const id = e.currentTarget.dataset.delQid;
      if (!confirm('確定要從題庫刪除此題目嗎？（學生過往紀錄不會受影響）')) return;
      await apiFetch('/api/teacher/question', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', question: { id } })
      });
      state.activeModal = null;
      await refreshData();
      renderAll();
    });
  }

  initSession();
})();
