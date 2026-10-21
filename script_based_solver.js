// ==UserScript==
// @name         Slider Captcha 极速三选一助手 (双模切换 + 0ms纯前端几何算法 + 修复判错Bug)
// @namespace    http://localhost/
// @version      4.0
// @description  支持【纯前端几何算法(免后端)】与【PyTorch神经网络】一键切换，彻底修复自动滑动后点Next判错问题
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
  const MODE_KEY = 't_captcha_solve_mode'; // 'js_fast' | 'py_fast' | 'nn'

  let currentChallenge = '';
  let cachedThreeB64 = null;
  let isExtracting = false;

  function getMode() {
    return localStorage.getItem(MODE_KEY) || 'js_fast';
  }

  // 1. 严格限定第一个 txt 的表单结构 (#qrCaptchaContainer 且 max=3)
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

  // 4. 【纯前端零延迟几何算法】通过洪水填充提取前景 + 旋转/缩放不变矩 (Hu Moments + 紧凑度)
  async function solveByFrontendGeometry(b64List) {
    const W = 80, H = 80;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const features = [];

    for (let i = 0; i < 3; i++) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64List[i];
      await new Promise(r => { img.onload = r; img.onerror = r; });

      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(img, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;

      // 取四角像素判断背景亮度
      const corners = [0, (W - 1) * 4, (H - 1) * W * 4, ((H - 1) * W + (W - 1)) * 4];
      const bgVal = corners.map(idx => data[idx]).sort((a, b) => a - b)[1];

      // Flood-fill 从四周边界向内标记背景连通域（完美兼容实心色块与灰底描边空心图形）
      const isBg = new Uint8Array(W * H);
      const queue = [];
      for (let x = 0; x < W; x++) {
        queue.push(x, (H - 1) * W + x);
        isBg[x] = 1;
        isBg[(H - 1) * W + x] = 1;
      }
      for (let y = 0; y < H; y++) {
        queue.push(y * W, y * W + (W - 1));
        isBg[y * W] = 1;
        isBg[y * W + (W - 1)] = 1;
      }

      let head = 0;
      while (head < queue.length) {
        const curr = queue[head++];
        const cx = curr % W, cy = (curr / W) | 0;
        const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
        for (const [dx, dy] of dirs) {
          const nx = cx + dx, ny = cy + dy;
          if (nx >= 0 && nx < W && ny >= 0 && ny < H) {
            const nIdx = ny * W + nx;
            if (!isBg[nIdx] && Math.abs(data[nIdx * 4] - bgVal) < 25) {
              isBg[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }

      // 计算前景区域的几何矩 (平移、缩放、旋转不变量)
      let m00 = 0, m10 = 0, m01 = 0, perim = 0;
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const idx = y * W + x;
          if (!isBg[idx]) {
            m00++;
            m10 += x;
            m01 += y;
            if (isBg[idx - 1] || isBg[idx + 1] || isBg[idx - W] || isBg[idx + W]) {
              perim++;
            }
          }
        }
      }

      if (m00 < 10) {
        features.push([0, 0, 0]);
        continue;
      }

      const cx = m10 / m00, cy = m01 / m00;
      let mu20 = 0, mu02 = 0, mu11 = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!isBg[y * W + x]) {
            const dx = x - cx, dy = y - cy;
            mu20 += dx * dx;
            mu02 += dy * dy;
            mu11 += dx * dy;
          }
        }
      }

      const norm = Math.pow(m00, 2);
      const eta20 = mu20 / norm;
      const eta02 = mu02 / norm;
      const eta11 = mu11 / norm;

      // Hu 第一不变量 (类似转动惯量，对旋转和缩放完全不变)
      const hu1 = eta20 + eta02;
      // Hu 第二不变量 (衡量图形拉伸/各向异性)
      const hu2 = Math.sqrt(Math.pow(eta20 - eta02, 2) + 4 * eta11 * eta11);
      // 紧凑度 (周长^2 / 面积，区分平滑圆弧、矩形与多角星)
      const compactness = (perim * perim) / (m00 * 4 * Math.PI);

      features.push([hu1 * 100, hu2 * 100, compactness]);
    }

    // 计算两两欧氏距离，与其他两张距离之和最大的即为异类
    function dist(a, b) {
      return Math.hypot(
        (a[0] - b[0]) * 2.5,
        (a[1] - b[1]) * 2.0,
        (a[2] - b[2]) * 1.0
      );
    }

    const d01 = dist(features[0], features[1]);
    const d02 = dist(features[0], features[2]);
    const d12 = dist(features[1], features[2]);

    // 如果 1 和 2 最像 (d12 最小)，则 0 (第1格) 是异类；以此类推
    if (d12 <= d01 && d12 <= d02) return 1;
    if (d02 <= d01 && d02 <= d12) return 2;
    return 3;
  }

  // 5. 根据当前开关模式触发预测
  async function tryAutoPredict() {
    if (isExtracting) return;
    const els = getValidElements();
    if (!els) return;

    const challenge = els.challengeEl ? els.challengeEl.value : '';
    if (!challenge || challenge === currentChallenge) return;

    const imgs = extractThreeImagesInstantly(els);
    if (!imgs) return;

    const mode = getMode();

    // 模式 1：纯前端零延迟几何算法（无需启动 server.pyw）
    if (mode === 'js_fast') {
      const t0 = performance.now();
      const step = await solveByFrontendGeometry(imgs);
      const cost = (performance.now() - t0).toFixed(1);
      setSliderStep(els, step, `几何:第${step}格(${cost}ms)`);
      return;
    }

    // 模式 2 & 3：调用后端（py_fast 简易特征对比 或 nn 神经网络）
    updateBadge('识别中...');
    GM_xmlhttpRequest({
      method: 'POST',
      url: `${API_BASE}/predict`,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ images_b64: imgs, challenge, mode }),
      onload: function (res) {
        try {
          const data = JSON.parse(res.responseText);
          if (data.ok && data.step >= 1 && data.step <= 3) {
            const tag = mode === 'nn' ? 'NN' : 'Py几何';
            setSliderStep(els, data.step, `${tag}:第${data.step}格(${Math.round((data.confidence || 1) * 100)}%)`);
          } else {
            updateBadge(data.msg || '待训练');
          }
        } catch (e) {
          updateBadge('解析异常');
        }
      },
      onerror: function () {
        updateBadge('后端未启动');
      }
    });
  }

  // 6. 点击 Next 时采集样本到后端（无论处于哪种模式，只要后端开着就会顺手收集样本）
  function collectOnNext() {
    const els = getValidElements();
    if (!els) return;
    if (els.nextBtn && els.nextBtn.disabled) return;
    if (els.taskNode.textContent && els.taskNode.textContent.includes('not required')) return;

    const stepVal = Number(els.slider.value);
    if (stepVal < 1 || stepVal > 3) return;

    const imgs = extractThreeImagesInstantly(els);
    if (!imgs || imgs.length !== 3) return;

    GM_xmlhttpRequest({
      method: 'POST',
      url: `${API_BASE}/collect`,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify({
        challenge: els.challengeEl ? els.challengeEl.value : '',
        answer_step: stepVal,
        slider_max: Number(els.slider.max),
        images_b64: imgs
      }),
      onload: function (res) {
        try {
          const data = JSON.parse(res.responseText);
          if (data.ok) updateBadge(`已存第${stepVal}格(共${data.count}条)`);
        } catch (e) {}
      }
    });
  }

  function updateBadge(text) {
    const badge = document.querySelector('#t-ai-status');
    if (badge) badge.textContent = text;
  }

  // 7. 注入带【模式切换开关】的控制栏
  function injectUI() {
    const container = document.querySelector('#qrCaptchaContainer');
    if (!container) return;
    const ctrl = container.querySelector('#t-ctrl');
    if (!ctrl || ctrl.querySelector('#t-ai-bar')) return;

    const bar = document.createElement('span');
    bar.id = 't-ai-bar';
    bar.style.cssText = 'display:inline-flex;align-items:center;gap:3px;margin-left:4px;font-size:11px;';

    // 模式切换下拉菜单
    const modeSelect = document.createElement('select');
    modeSelect.id = 't-ai-mode';
    modeSelect.title = '切换识别引擎（纯前端几何算法无需启动后端与训练）';
    modeSelect.style.cssText = 'font-size:10px;height:18px;padding:0 2px;cursor:pointer;';
    modeSelect.innerHTML = `
      <option value="js_fast">⚡前端几何(免训练)</option>
      <option value="nn">🧠神经网络(NN)</option>
      <option value="py_fast">🐍后端几何</option>
    `;
    modeSelect.value = getMode();
    modeSelect.onchange = function () {
      localStorage.setItem(MODE_KEY, modeSelect.value);
      // 切换模式后立即对当前题目重新触发一次预测
      currentChallenge = '';
      tryAutoPredict();
    };

    const trainBtn = document.createElement('button');
    trainBtn.type = 'button';
    trainBtn.textContent = '训练';
    trainBtn.style.cssText = 'font-size:11px;height:18px;padding:0 3px;cursor:pointer;';
    trainBtn.onclick = function () {
      updateBadge('训练中...');
      GM_xmlhttpRequest({
        method: 'POST',
        url: `${API_BASE}/train`,
        onload: function (res) {
          const data = JSON.parse(res.responseText || '{}');
          updateBadge(data.ok ? `完成(${data.val_acc}%)` : (data.msg || '失败'));
        }
      });
    };

    const status = document.createElement('span');
    status.id = 't-ai-status';
    status.style.cssText = 'color:#2563eb;font-weight:bold;white-space:nowrap;';
    status.textContent = '就绪';

    bar.appendChild(modeSelect);
    bar.appendChild(trainBtn);
    bar.appendChild(status);
    ctrl.appendChild(bar);
  }

  window.addEventListener('click', function (e) {
    if (e.target && e.target.id === 't-next' && e.target.closest('#qrCaptchaContainer')) {
      collectOnNext();
    }
  }, true);

  window.addEventListener('keydown', function (e) {
    if (e.code === 'Space') {
      const tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag !== 'TEXTAREA' && tag !== 'INPUT') {
        collectOnNext();
      }
    }
  }, true);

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
})();
