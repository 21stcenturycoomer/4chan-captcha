// ==UserScript==
// @name         Slider Captcha 极速三选一助手 (双模切换 + 0ms纯前端几何算法 + 修复判错Bug)
// @namespace    http://localhost/
// @version      4.8
// @description  点 Post 自动 Get Captcha；旧三选一自动选档/Next/提交；新 post form 取码后手动选形状并采集样本
// @match        http://localhost:*/*
// @match        https://boards.4chan.org/*
// @match        https://boards.4channel.org/*
// @match        https://your-test-domain.example/*
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @connect      127.0.0.1
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  const API_BASE = 'http://127.0.0.1:8000';

  let currentChallenge = '';
  let cachedThreeB64 = null;
  let isExtracting = false;

  // 1. 严格限定旧三选一表单结构 (#qrCaptchaContainer 且 max=3)
  function getValidElements() {
    const container = document.querySelector('#qrCaptchaContainer');
    if (!container) return null;

    const slider = container.querySelector('#t-slider');
    const taskNode = container.querySelector('#t-task');
    const nextBtn = container.querySelector('#t-next');
    const challengeEl = container.querySelector('input[name="t-challenge"], #t-challenge');

    if (!slider || !taskNode || Number(slider.max) !== 3) return null;
    return { container, slider, taskNode, nextBtn, challengeEl };
  }

  function extractB64FromStyle(taskNode) {
    const bg = taskNode && taskNode.style && taskNode.style.backgroundImage;
    if (bg && bg.includes('data:image')) {
      const m = bg.match(/data:image\/[^;]+;base64,([^")]+)/);
      if (m) return m[1];
    }
    return null;
  }

  // 2. 0ms 同步提取 3 个档位的 Base64 图像
  function extractThreeImagesInstantly(els) {
    const { slider, taskNode, challengeEl } = els;
    const challenge = challengeEl ? challengeEl.value : '';

    if (!challenge || (taskNode.textContent && taskNode.textContent.includes('not required'))) {
      return null;
    }
    if (challenge === currentChallenge && cachedThreeB64 && cachedThreeB64.length === 3) {
      return cachedThreeB64;
    }

    isExtracting = true;
    const origValue = slider.value;
    const imgs = [];

    try {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      for (let step = 1; step <= 3; step++) {
        nativeSetter.call(slider, String(step));
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const b64 = extractB64FromStyle(taskNode);
        if (!b64) {
          isExtracting = false;
          return null;
        }
        imgs.push(b64);
      }
      nativeSetter.call(slider, origValue === '0' ? '1' : origValue);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      isExtracting = false;
    }

    if (imgs.length === 3) {
      currentChallenge = challenge;
      cachedThreeB64 = imgs;
      return imgs;
    }
    return null;
  }

  // 3. 【核心修复】只设置 #t-slider 并触发原生事件，绝不手动覆盖 #t-resp，避免破坏网页内部校验状态
  function setSliderStep(els, step, labelText) {
    const { slider } = els;
    isExtracting = true;
    try {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      nativeSetter.call(slider, String(step));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    } finally {
      isExtracting = false;
    }
    updateBadge(labelText);
  }

  // 4. 【终极版前端几何算法】360° 极坐标外包络线扫描 + 旋转对齐匹配（彻底免疫破口、空心与触边）
  async function solveByFrontendGeometry(b64List) {
    const W = 80, H = 80, N_BINS = 36;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const shapes = [];

    for (let i = 0; i < 3; i++) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64List[i];
      await new Promise(r => { img.onload = r; img.onerror = r; });

      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(img, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;

      // 1. 采样四周边缘像素中位数确定背景灰度
      const borderVals = [];
      for (let x = 0; x < W; x += 4) {
        borderVals.push(data[x * 4], data[((H - 1) * W + x) * 4]);
      }
      for (let y = 0; y < H; y += 4) {
        borderVals.push(data[(y * W) * 4], data[(y * W + W - 1) * 4]);
      }
      borderVals.sort((a, b) => a - b);
      const bgVal = borderVals[borderVals.length >> 1];

      // 2. 提取所有非背景像素点 (无论实心、空心描边还是触边)
      const pts = [];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const idx = (y * W + x) * 4;
          if (Math.abs(data[idx] - bgVal) > 22) {
            pts.push([x, y]);
          }
        }
      }

      if (pts.length < 15) {
        // 兜底形状必须带上 std / minMaxRatio，否则下面算距离会得到 NaN
        shapes.push({ r: new Float32Array(N_BINS), std: 0, peaks: 0, minMaxRatio: 1 });
        continue;
      }

      // 3. 用外接包围盒中心与均值中心结合，稳定定位图形中心
      let minX = W, maxX = 0, minY = H, maxY = 0, sumX = 0, sumY = 0;
      for (const [x, y] of pts) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        sumY += y;
      }
      const cx = (sumX / pts.length) * 0.5 + ((minX + maxX) / 2) * 0.5;
      const cy = (sumY / pts.length) * 0.5 + ((minY + maxY) / 2) * 0.5;

      // 4. 360° 极坐标扫描：分为 36 个扇区 (每 10° 一格)，取每个方向上的最大外轮廓半径
      const maxR = new Float32Array(N_BINS);
      for (const [x, y] of pts) {
        const dx = x - cx, dy = y - cy;
        const dist = Math.hypot(dx, dy);
        let ang = Math.atan2(dy, dx); // -PI ~ PI
        if (ang < 0) ang += Math.PI * 2;
        const bin = Math.min(N_BINS - 1, Math.floor((ang / (Math.PI * 2)) * N_BINS));
        if (dist > maxR[bin]) maxR[bin] = dist;
      }

      // 5. 自动修补破口/缺口扇区（如果某个扇区因圆环缺口为 0，用左右相邻扇区均值平滑修补）
      const repaired = new Float32Array(N_BINS);
      for (let b = 0; b < N_BINS; b++) {
        if (maxR[b] > 2) {
          repaired[b] = maxR[b];
        } else {
          const prev = maxR[(b - 1 + N_BINS) % N_BINS];
          const next = maxR[(b + 1) % N_BINS];
          repaired[b] = Math.max(prev, next);
        }
      }

      // 6. 对外轮廓做圆周平滑并归一化（消除缩放尺寸影响）
      const smooth = new Float32Array(N_BINS);
      let mean = 0;
      for (let b = 0; b < N_BINS; b++) {
        const p = repaired[(b - 1 + N_BINS) % N_BINS];
        const c = repaired[b];
        const n = repaired[(b + 1) % N_BINS];
        smooth[b] = p * 0.25 + c * 0.5 + n * 0.25;
        mean += smooth[b];
      }
      mean = (mean / N_BINS) || 1;

      let minNorm = 999, maxNorm = 0;
      for (let b = 0; b < N_BINS; b++) {
        smooth[b] /= mean;
        if (smooth[b] < minNorm) minNorm = smooth[b];
        if (smooth[b] > maxNorm) maxNorm = smooth[b];
      }

      // 7. 统计轮廓局部波峰数（圆=0峰，三角形/缺口三角=3峰，矩形/方块=4峰，四角星=4尖峰且深谷）
      let std = 0;
      for (let b = 0; b < N_BINS; b++) std += Math.pow(smooth[b] - 1.0, 2);
      std = Math.sqrt(std / N_BINS);

      let peaks = 0;
      if (std > 0.045) { // 排除正圆的微小像素锯齿
        for (let b = 0; b < N_BINS; b++) {
          const p2 = smooth[(b - 2 + N_BINS) % N_BINS];
          const p1 = smooth[(b - 1 + N_BINS) % N_BINS];
          const c  = smooth[b];
          const n1 = smooth[(b + 1) % N_BINS];
          const n2 = smooth[(b + 2) % N_BINS];
          if (c > 1.02 && c >= p1 && c >= n1 && c > p2 && c > n2) {
            peaks++;
            b += 2; // 跳过同一角点附近的相邻扇区
          }
        }
      }

      shapes.push({
        r: smooth,
        std: std,
        peaks: peaks,
        minMaxRatio: minNorm / (maxNorm || 1) // 正圆接近 0.95，方块约 0.70，星形/缺口图形 < 0.50
      });
    }

    // 计算两个图形在全角度旋转对齐下的最小形态距离
    function shapeDistance(sA, sB) {
      let minRotDiff = Infinity;
      for (let shift = 0; shift < N_BINS; shift++) {
        let diff = 0;
        for (let b = 0; b < N_BINS; b++) {
          const d = sA.r[b] - sB.r[(b + shift) % N_BINS];
          diff += d * d;
        }
        if (diff < minRotDiff) minRotDiff = diff;
      }
      const rotScore = Math.sqrt(minRotDiff / N_BINS);
      const stdDiff = Math.abs(sA.std - sB.std);
      const ratioDiff = Math.abs(sA.minMaxRatio - sB.minMaxRatio);
      const peakDiff = Math.abs(sA.peaks - sB.peaks) * 0.15;

      return rotScore * 2.0 + stdDiff * 2.5 + ratioDiff * 1.5 + peakDiff;
    }

    const d01 = shapeDistance(shapes[0], shapes[1]);
    const d02 = shapeDistance(shapes[0], shapes[2]);
    const d12 = shapeDistance(shapes[1], shapes[2]);

    if (d12 <= d01 && d12 <= d02) return 1;
    if (d02 <= d01 && d02 <= d12) return 2;
    return 3;
  }

  // 5. 旧三选一：始终使用纯前端 0ms 几何算法，不调用任何后端
  async function tryAutoPredict() {
    if (isExtracting) return;
    const els = getValidElements();
    if (!els) return;

    const challenge = els.challengeEl ? els.challengeEl.value : '';
    if (!challenge || challenge === currentChallenge) return;

    const imgs = extractThreeImagesInstantly(els);
    if (!imgs) return;

    const t0 = performance.now();
    const step = await solveByFrontendGeometry(imgs);
    const cost = (performance.now() - t0).toFixed(1);
    setSliderStep(els, step, `几何:第${step}格(${cost}ms)`);
  }

  function updateBadge(text) {
    const badge = document.querySelector('#t-ai-status');
    if (badge) badge.textContent = text;
  }

  // 6. 注入旧三选一状态栏（只显示纯前端几何识别结果）
  function injectUI() {
    const container = document.querySelector('#qrCaptchaContainer');
    if (!container) return;
    const ctrl = container.querySelector('#t-ctrl');
    if (!ctrl || ctrl.querySelector('#t-ai-status')) return;

    const status = document.createElement('span');
    status.id = 't-ai-status';
    status.style.cssText = 'color:#2563eb;font-weight:bold;white-space:nowrap;font-size:11px;margin-left:4px;';
    status.textContent = '就绪';
    ctrl.appendChild(status);
  }

  const observer = new MutationObserver(() => {
    if (isExtracting) return;
    injectUI();
    tryAutoPredict();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['value', 'disabled']
  });

  injectUI();

  // ======================================================================
  // v4.1 新 post form（4chan TCaptcha 形状匹配）样本采集模块
  //
  // 与上面的旧三选一模块完全隔离：
  //   - DOM 作用域：#t-root（旧模块：#qrCaptchaContainer）
  //   - 状态/缓存/防抖：全部使用 shape* 前缀，互不共享
  //   - 后端接口：/shape/collect（旧三选一完全不调用后端）
  //   - UI id：#t-shape-status（旧模块：#t-ai-status）
  //
  // 新版验证码一题有 N 张候选图（t-slider.max = N），滑块 0 时显示目标图，
  // 滑块 1..N 时 #t-task 的 backgroundImage 依次变为候选图。用户手动找到
  // 正确候选图并点 Next 时，本模块在页面自身 click 处理器之前（window
  // capture 阶段）把「目标图 + 全部候选图 + 当前滑块值」同步抓下来上传。
  // 注意：新版只采集、不自动作答，避免在训练数据里写入错误标签。
  // ======================================================================
  const SHAPE_COLLECT_KEY = 't_shape_collect_enabled';
  let shapeExtracting = false;
  let shapeLastCollectKey = '';
  let shapeLastCollectTs = 0;
  let shapeSessionCount = 0;

  function getShapeRoot() {
    const roots = document.querySelectorAll('#t-root');
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (root.closest('#qrCaptchaContainer')) continue;
      const slider = root.querySelector('#t-slider');
      if (slider && Number(slider.max) >= 2) return root;
    }
    for (let i = 0; i < roots.length; i++) {
      if (!roots[i].closest('#qrCaptchaContainer')) return roots[i];
    }
    return null;
  }

  function getShapeElements(root) {
    root = root || getShapeRoot();
    if (!root) return null;
    if (root.closest('#qrCaptchaContainer')) return null;

    const slider = root.querySelector('#t-slider');
    const taskNode = root.querySelector('#t-task');
    const nextBtn = root.querySelector('#t-next');
    const challengeEl = root.querySelector('input[name="t-challenge"]');
    if (!slider || !taskNode || !nextBtn || !challengeEl) return null;

    const max = Number(slider.max);
    // 形状匹配题是 1..N 个候选；旧三选一 max=3 但走 #qrCaptchaContainer，不会到这里
    if (!Number.isFinite(max) || max < 2 || max > 20) return null;
    return { root, slider, taskNode, nextBtn, challengeEl, max };
  }

  function shapeCollectEnabled() {
    const v = localStorage.getItem(SHAPE_COLLECT_KEY);
    return v === null ? true : v === '1';
  }

  function shapeStatusText() {
    if (!shapeCollectEnabled()) return shapeSessionCount > 0 ? `存:${shapeSessionCount}·关` : '存:关';
    return shapeSessionCount > 0 ? `存:${shapeSessionCount}` : '存:开';
  }

  function updateShapeStatus(text, title) {
    const root = getShapeRoot();
    const el = root && root.querySelector('#t-shape-status');
    if (!el) return;
    el.textContent = text || shapeStatusText();
    el.title = title || `自动保存新验证码样本：${shapeCollectEnabled() ? '开' : '关'}（点击切换）`;
    el.style.color = shapeCollectEnabled() ? '#2563eb' : '#94a3b8';
  }

  function setShapeCollectEnabled(on) {
    localStorage.setItem(SHAPE_COLLECT_KEY, on ? '1' : '0');
    updateShapeStatus(shapeStatusText(), `自动保存新验证码样本：${on ? '开' : '关'}（点击切换）`);
  }

  function extractShapeB64FromBackground(node) {
    const bg = node && node.style && node.style.backgroundImage;
    if (!bg) return null;
    const m = bg.match(/data:image\/[^;]+;base64,([A-Za-z0-9+/=]+)/);
    return m ? m[1] : null;
  }

  function extractShapeTargetB64(taskNode) {
    const img = taskNode.querySelector('img');
    if (img && img.src && /^data:image\//.test(img.src)) {
      const m = img.src.match(/^data:image\/[^;]+;base64,(.+)$/);
      if (m && m[1]) return m[1];
    }
    // 某些题目的目标图是 #t-task 的 background-image（没有 str 文本时）
    return extractShapeB64FromBackground(taskNode);
  }

  function setShapeSlider(slider, value) {
    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(slider, String(value));
    else slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function parseShapeNextLabel(text) {
    const m = /Next\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)/i.exec(text || '');
    if (!m) return null;
    const taskNo = Number(m[1]);
    const total = Number(m[2]);
    if (!(taskNo >= 1 && total >= 1 && taskNo <= total)) return null;
    return { taskNo: taskNo, total: total };
  }

  function extractShapeSample(els) {
    if (shapeExtracting || !els) return null;
    const slider = els.slider;
    const taskNode = els.taskNode;
    const challengeEl = els.challengeEl;
    const nextBtn = els.nextBtn;
    const max = els.max;

    if (slider.disabled || nextBtn.disabled) return null;

    const challenge = (challengeEl.value || '').trim();
    if (!challenge) return null;

    // 必须在页面 onNextClick 之前解析，否则会变成下一题的 (n/N)
    const label = parseShapeNextLabel(nextBtn.textContent);
    if (!label) return null;

    const answer = Number(slider.value);
    if (!(answer >= 1 && answer <= max)) return null;

    shapeExtracting = true;
    const original = slider.value;
    try {
      // 1) 滑块归零：DOM 从候选图切回题目文本 + 目标图
      setShapeSlider(slider, 0);
      const targetB64 = extractShapeTargetB64(taskNode);
      if (!targetB64) return null;
      const promptText = (taskNode.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);

      // 2) 依次访问 1..N，读取每张候选图的 base64
      const items = [];
      for (let step = 1; step <= max; step++) {
        setShapeSlider(slider, step);
        const b64 = extractShapeB64FromBackground(taskNode);
        if (!b64) return null;
        items.push(b64);
      }

      return {
        challenge: challenge,
        answer: answer,
        max: max,
        taskNo: label.taskNo,
        taskTotal: label.total,
        targetB64: targetB64,
        items: items,
        promptText: promptText
      };
    } catch (e) {
      return null;
    } finally {
      // 3) 恢复用户原本选中的档位，保证页面自己的 onNextClick 读到正确答案
      try { setShapeSlider(slider, Number(original) || answer); } catch (e) {}
      shapeExtracting = false;
    }
  }

  function collectShapeOnNext(els) {
    if (shapeExtracting || !shapeCollectEnabled()) return;
    const sample = extractShapeSample(els);
    if (!sample) return;

    // 同一次点击可能同时触发 click + 空格快捷键，1.2 秒内同一题只上传一次
    const key = sample.challenge + '|' + sample.taskNo;
    const now = Date.now();
    if (key === shapeLastCollectKey && now - shapeLastCollectTs < 1200) return;
    shapeLastCollectKey = key;
    shapeLastCollectTs = now;

    updateShapeStatus('存:…', '正在保存新验证码样本…');
    GM_xmlhttpRequest({
      method: 'POST',
      url: `${API_BASE}/shape/collect`,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({
        challenge: sample.challenge,
        task_no: sample.taskNo,
        task_total: sample.taskTotal,
        answer_step: sample.answer,
        slider_max: sample.max,
        target_b64: sample.targetB64,
        items_b64: sample.items,
        task_prompt: sample.promptText,
        page_url: location.href,
        captured_at: new Date().toISOString()
      }),
      onload: function (res) {
        try {
          const data = JSON.parse(res.responseText || '{}');
          if (data.ok) {
            shapeSessionCount = Number(data.count) || (shapeSessionCount + 1);
            updateShapeStatus(
              `存:${shapeSessionCount}`,
              `已保存：任务 ${sample.taskNo}/${sample.taskTotal}，答案第 ${sample.answer} 张（共 ${sample.max} 张）。点击切换自动保存。`
            );
          } else {
            updateShapeStatus('存:错', data.msg || '后端拒绝样本');
          }
        } catch (e) {
          updateShapeStatus('存:错', '后端返回数据解析失败');
        }
      },
      onerror: function () {
        updateShapeStatus('存:错', '后端未启动或无法连接 127.0.0.1:8000');
      }
    });
  }

  function injectShapeUI() {
    const root = getShapeRoot();
    if (!root) return;
    const ctrl = root.querySelector('#t-ctrl');
    if (!ctrl || ctrl.querySelector('#t-shape-status')) return;

    const next = ctrl.querySelector('#t-next');
    const el = document.createElement('span');
    el.id = 't-shape-status';
    el.style.cssText = 'font-size:10px;font-weight:bold;white-space:nowrap;cursor:pointer;user-select:none;padding:0 3px;line-height:18px;max-width:70px;overflow:hidden;text-overflow:ellipsis;';
    el.textContent = shapeStatusText();
    el.title = `自动保存新验证码样本：${shapeCollectEnabled() ? '开' : '关'}（点击切换）`;
    el.style.color = shapeCollectEnabled() ? '#2563eb' : '#94a3b8';
    el.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      setShapeCollectEnabled(!shapeCollectEnabled());
      return false;
    }, true);

    if (next && next.parentNode === ctrl) ctrl.insertBefore(el, next);
    else ctrl.appendChild(el);
  }

  // 新版 Next：window capture 阶段先于 TCaptcha 自己的 onNextClick 执行
  window.addEventListener('click', function (e) {
    const t = e.target;
    if (!t || t.id !== 't-next') return;
    const root = t.closest ? t.closest('#t-root') : null;
    if (!root) return;
    const els = getShapeElements(root);
    if (els) collectShapeOnNext(els);
  }, true);

  // TCaptcha 支持在滑块上按空格触发 Next（keyup），这里在 keydown 时提前采集
  window.addEventListener('keydown', function (e) {
    if (e.code !== 'Space' && e.keyCode !== 32) return;
    const active = document.activeElement;
    if (!active || active.id !== 't-slider') return;
    const root = active.closest ? active.closest('#t-root') : null;
    if (!root) return;
    const els = getShapeElements(root);
    if (els) collectShapeOnNext(els);
  }, true);

  // ======================================================================
  // v4.6 Post 整合：点 Post → 自动 Get Captcha → 自动选档 → 自动 Next → 提交
  //
  // TCaptcha 有三个坑：
  //   1. init() 不会自动取码，必须点一次 #t-load（"Get Captcha"）才会有题目；
  //   2. 取码是 iframe + postMessage 异步返回，点完要等 #t-next 变成 "Next (n/N)"；
  //   3. t-response 只在点 Next 时才追加一位（value += 档位-1），没点就提交必判错。
  // 所以点 Post 时：没题目就先点 Get Captcha。旧三选一等题目到位、等识别把滑块
  // 选好，再点 Next，最后把这次 Post 重新触发一遍；OP 主表单/新形状匹配没有自动
  // 识别器，只负责取码，取到后停下让用户自己选形状再点 Post，绝不自动提交。
  // 已经点过 Next / 已经答完的验证码必须原样放行（见 isCaptchaFinished）。
  // ======================================================================
  function findCaptchaWidget(from) {
    let el = from;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el.querySelector) {
        const next = el.querySelector('#t-next');
        const slider = el.querySelector('#t-slider');
        if (next && slider) return { root: el, next: next, slider: slider };
      }
      el = el.parentElement;
    }

    // Some 4chan X layouts move the captcha widget outside the form that owns
    // the Post button. If there is exactly one visible widget on the page,
    // use it instead of silently doing nothing.
    const roots = document.querySelectorAll('#t-root');
    let found = null;
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (!root.getClientRects().length) continue;
      const next = root.querySelector('#t-next');
      const slider = root.querySelector('#t-slider');
      if (!next || !slider) continue;
      if (found) return null; // ambiguous, don't guess
      found = { root: root, next: next, slider: slider };
    }
    return found;
  }

  function postHint(text, title) {
    const el = document.querySelector('#t-shape-status') || document.querySelector('#t-ai-status');
    if (!el) return;
    el.textContent = text;
    if (title) el.title = title;
  }

  // TCaptcha 最后一题点 Next 后只做三件事：禁用 #t-next、把 #t-task 写成 "Done."、
  // 关掉滑块 —— 按钮文字仍然是 "Next (n/N)"。所以不能拿「按钮禁用」当「没选图」，
  // 否则答完题（或不小心点过 Next）再点 Post 会被当成没答，直接变成点了没反应。
  function isCaptchaFinished(root, label, resp) {
    const task = root.querySelector('#t-task');
    if (task && /^done\.?$/i.test((task.textContent || '').trim())) return true;
    return !!(resp && resp.value.length >= label.total);
  }

  // 只有旧三选一有脚本自动选档；OP 主表单的 #t-root 形状匹配不在其中
  function isAutoSolveWidget(widget) {
    return !!widget.root.querySelector('#qrCaptchaContainer') && Number(widget.slider.max) === 3;
  }

  function captchaNotRequired(widget) {
    const task = widget.root.querySelector('#t-task');
    if (task && /not required/i.test(task.textContent || '')) return true;
    const challenge = widget.root.querySelector('input[name="t-challenge"]');
    return !!(challenge && String(challenge.value || '').trim().toLowerCase() === 'noop');
  }

  function waitFor(pred, timeoutMs) {
    return new Promise(function (resolve) {
      const t0 = Date.now();
      (function tick() {
        let ok = false;
        try { ok = !!pred(); } catch (err) { ok = false; }
        if (ok) return resolve(true);
        if (Date.now() - t0 >= timeoutMs) return resolve(false);
        setTimeout(tick, 50);
      })();
    });
  }

  function refirePost(target, isSubmit) {
    if (!target) return;
    if (document.contains && !document.contains(target)) return;
    if (isSubmit) {
      if (target.requestSubmit) target.requestSubmit();
      else if (target.submit) target.submit();
    } else {
      target.click();
    }
  }

  let postChainBusy = false;

  async function runPostChain(widget, target, isSubmit) {
    const submitWithoutCaptcha = function () {
      postHint('无需验证', '验证码无需填写，正在提交…');
      postChainBusy = false;
      // 跳出当前 click/submit 事件后再触发，避免递归。
      setTimeout(function () { refirePost(target, isSubmit); }, 0);
    };

    try {
      // 1) 还没有题目：点 Get Captcha，等 iframe 把 challenge 送回来。
      // 4chan 有时会直接返回 "Verification not required."，这时必须放行提交。
      if (!parseShapeNextLabel(widget.next.textContent)) {
        const hasChallenge = function () {
          return !!parseShapeNextLabel(widget.next.textContent);
        };
        const ready = function () {
          return captchaNotRequired(widget) || hasChallenge();
        };
        const load = widget.root.querySelector('#t-load');

        if (load && !load.disabled) {
          postHint('取码中', '正在自动点 Get Captcha 获取题目…');
          load.click();
          if (!await waitFor(ready, 15000)) {
            postHint('取码超时', '15 秒没拿到题目：请手动点 Get Captcha 后再点 Post');
            return;
          }
        } else {
          const cd = load ? /\((\d+)\)/.exec(load.textContent || '') : null;
          if (cd) {
            // 冷却期间 4chan 也可能直接判定无需验证；给它几秒时间落定。
            if (!await waitFor(ready, 3000)) {
              postHint('取码冷却', `Get Captcha 还要等 ${cd[1]} 秒，稍后再点 Post`);
              return;
            }
          } else if (!await waitFor(ready, 8000)) {
            // 页面自己正在 Loading：先等一会儿，别急着重复点
            postHint('取码失败', '没等到题目：请手动点 Get Captcha 后再点 Post');
            return;
          }
        }

        if (captchaNotRequired(widget)) {
          submitWithoutCaptcha();
          return;
        }
      }

      // 2) 等脚本的三选一识别把滑块选好
      if (!isAutoSolveWidget(widget)) {
        // 新 post form 的形状匹配没有自动识别器：这里只负责把验证码取回来，
        // 然后停下让用户自己选形状，不能直接重发 Post。
        if (captchaNotRequired(widget)) {
          submitWithoutCaptcha();
          return;
        }
        postHint('验证码已加载', '请选择正确的形状，然后再次点击 Post');
        return;
      }

      if (!(Number(widget.slider.value) >= 1)) {
        postHint('识别中', '题目已到，正在自动识别并选档…');
        if (!await waitFor(() => captchaNotRequired(widget) || Number(widget.slider.value) >= 1, 6000)) {
          postHint('识别失败', '没识别出答案：请手动拖动滑块后再点 Post');
          return;
        }
        if (captchaNotRequired(widget)) {
          submitWithoutCaptcha();
          return;
        }
      }

      // 3) 补点 Next，把档位写进 t-response
      const label = parseShapeNextLabel(widget.next.textContent);
      const resp = widget.root.querySelector('input[name="t-response"]');
      if (label && !isCaptchaFinished(widget.root, label, resp)) {
        if (widget.next.disabled) {
          postHint('待选图', '请手动拖动滑块后再点 Post');
          return;
        }
        widget.next.click();
      }

      // 4) 重新触发这次 Post（此时验证码已经补全，会走正常的提交路径）
      postHint('提交中', '验证码已补齐，正在提交…');
      postChainBusy = false;
      refirePost(target, isSubmit);
    } finally {
      postChainBusy = false;
    }
  }

  function autoNextBeforePost(e) {
    const target = e.target;
    if (!target) return;

    let from = null;
    if (e.type === 'submit') {
      if (target.tagName !== 'FORM') return;
      from = target;
    } else {
      if (target.tagName !== 'INPUT') return;
      if (String(target.type || '').toLowerCase() !== 'submit') return;
      from = target;
    }

    const widget = findCaptchaWidget(from);
    if (!widget) return;

    // 4chan 会直接返回 "Verification not required."：这时绝不能拦截 Post，
    // 也不需要点 Get Captcha。
    if (captchaNotRequired(widget)) {
      postHint('无需验证', '验证码无需填写，直接提交');
      return;
    }

    const resp = widget.root.querySelector('input[name="t-response"]');
    const label = parseShapeNextLabel(widget.next.textContent);

    // 已经点过 Next 把 t-response 填满了 → 直接放行（OP 帖和快捷回复都会走到这里）
    if (label && isCaptchaFinished(widget.root, label, resp)) return;

    // 还没有题目：任何表单都先帮用户点一次 Get Captcha。
    // 旧三选一后面会继续自动选档/Next；新 shape form 只取码，不自动作答。
    if (!label && !captchaNotRequired(widget)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (postChainBusy) return;
      postChainBusy = true;
      runPostChain(widget, target, e.type === 'submit').catch(function () {});
      return;
    }

    // 旧三选一：还没取码，或取了码但识别还没选上档 → 走异步链
    if (isAutoSolveWidget(widget) && !captchaNotRequired(widget) &&
        (!label || !(Number(widget.slider.value) >= 1))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (postChainBusy) return;
      postChainBusy = true;
      runPostChain(widget, target, e.type === 'submit').catch(function () {});
      return;
    }

    if (!label) return;                  // 没加载 / 已完成 / 不需要验证码：不干预

    // 这一题还没选图（Next 处于禁用状态）：提交必然判错，拦住并提示，别让 4chan 错误页吃掉内容
    if (widget.next.disabled) {
      e.preventDefault();
      e.stopImmediatePropagation();
      postHint(`待选图 ${label.taskNo}/${label.total}`,
        `第 ${label.taskNo}/${label.total} 题还没选图：拖动滑块选出答案后再点 Post`);
      return;
    }

    const before = resp ? resp.value.length : 0;

    // 同步点一次 Next：TCaptcha 会把当前档位追加进 t-response
    widget.next.click();

    const after = resp ? resp.value.length : 0;
    if (after <= before) return;          // 没写进去（例如滑块为 0）：不拦，交给页面
    if (label.taskNo >= label.total) return;  // 补的就是最后一位 → 正常提交

    // 还有题没答完，t-response 位数不够，交上去也是判错，先拦住这次提交
    e.preventDefault();
    e.stopImmediatePropagation();
    postHint(`答第 ${label.taskNo + 1} 题`,
      `已自动点 Next 进入第 ${label.taskNo + 1}/${label.total} 题；答完最后一题再点 Post`);
  }

  // 鼠标点 Post（click）和回车提交（submit）都覆盖
  window.addEventListener('click', autoNextBeforePost, true);
  window.addEventListener('submit', autoNextBeforePost, true);

  const shapeObserver = new MutationObserver(function () {
    if (shapeExtracting) return;
    injectShapeUI();
  });
  shapeObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['value', 'disabled', 'max']
  });

  injectShapeUI();
})();
