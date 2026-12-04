import {pinyinForChar} from './pinyin-data.js';

const SENTENCE_BREAK = /[。！？!?\n]/;

// VSync-quantized single-character Pinyin-to-Hanzi typewriter:
// - Measures the display's real VSync frame interval (16.67ms on 60Hz, 8.33ms on 120Hz)
//   and snaps every step to an exact integer multiple of frames to eliminate 1-2-1-2 frame beating.
// - Types 1 Hanzi continuously letter-by-letter (e.g. g -> gu -> gua -> guan -> guang -> 光)
//   with a gentle ~1.35x commit beat (no harsh 6-8x freeze, no 110px pill-width snapback).
// - Crystallizes each newly committed Hanzi via a brief luminous fade-settle span.
export function createPinyinTypewriter(container) {
  let target = '';
  let committed = '';
  let freshChar = '';
  let streamDone = false;
  let rafId = 0;
  let lastTime = 0;
  let accMs = 0;
  let frameMs = 1000 / 60;
  let frameSamples = [];
  let charIndex = 0;       // code-point index into targetCp
  let targetCp = [];       // Array.from(target)
  let letterIndex = 0;     // 0 = not started current char, 1..len = letters shown
  let currentChar = '';
  let currentPy = '';
  let justEndedSentence = false;
  let doneResolvers = [];
  let pinnedToBottom = true;
  let programmaticScroll = false;

  function syncFadeMask() {
    if (!container) return;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxScroll <= 2) {
      delete container.dataset.fade;
      return;
    }
    const topHidden = container.scrollTop > 3;
    const botHidden = maxScroll - container.scrollTop > 3;
    if (topHidden && botHidden) container.dataset.fade = 'both';
    else if (topHidden) container.dataset.fade = 'top';
    else if (botHidden) container.dataset.fade = 'bottom';
    else delete container.dataset.fade;
  }

  function scrollToBottom(smoothStepDt = 0) {
    if (!container || !pinnedToBottom) {
      syncFadeMask();
      return;
    }
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxScroll <= 0) {
      delete container.dataset.fade;
      return;
    }
    let nextTop = maxScroll;
    if (smoothStepDt > 0) {
      const gap = maxScroll - container.scrollTop;
      if (gap > 0.6) {
        const k = 1 - Math.pow(0.5, smoothStepDt / 48);
        nextTop = container.scrollTop + Math.max(0.8, gap * k);
      }
    }
    programmaticScroll = true;
    container.scrollTop = Math.min(maxScroll, nextTop);
    programmaticScroll = false;
    syncFadeMask();
  }

  container?.addEventListener('scroll', () => {
    if (!programmaticScroll) {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      pinnedToBottom = (maxScroll - container.scrollTop) <= 28;
    }
    syncFadeMask();
  }, {passive: true});

  const textNode = document.createElement('span');
  textNode.className = 'typed-committed';
  const freshNode = document.createElement('span');
  freshNode.className = 'typed-fresh';
  const pinyinNode = document.createElement('span');
  pinyinNode.className = 'typed-pinyin';
  pinyinNode.setAttribute('aria-hidden', 'true');
  const caretNode = document.createElement('span');
  caretNode.className = 'typed-caret';
  caretNode.setAttribute('aria-hidden', 'true');

  function reducedMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function flushResolvers() {
    const list = doneResolvers;
    doneResolvers = [];
    for (const resolve of list) resolve();
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTime = 0;
    accMs = 0;
  }

  function clearFresh() {
    if (!freshChar) return;
    committed += freshChar;
    freshChar = '';
    textNode.textContent = committed;
    freshNode.textContent = '';
  }

  function settleFinal(finalText) {
    stopLoop();
    target = committed = finalText;
    freshChar = '';
    targetCp = Array.from(finalText);
    charIndex = targetCp.length;
    letterIndex = 0;
    currentChar = currentPy = '';
    justEndedSentence = false;
    container.textContent = finalText;
    scrollToBottom(0);
    flushResolvers();
  }

  function ensureMounted() {
    if (!textNode.isConnected) {
      container.replaceChildren(textNode, freshNode, pinyinNode, caretNode);
    }
  }

  function updateFrameEstimate(dt) {
    if (dt < 4 || dt > 40) return;
    frameSamples.push(dt);
    if (frameSamples.length > 9) frameSamples.shift();
    if (frameSamples.length >= 3) {
      const sorted = [...frameSamples].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      // Snap to clean standard refresh intervals (120Hz / 90Hz / 60Hz) to prevent drift
      frameMs = med < 10 ? 1000 / 120 : med < 13.5 ? 1000 / 90 : 1000 / 60;
    }
  }

  function quantizeToVSync(targetMs) {
    const frames = Math.max(1, Math.round(targetMs / frameMs));
    // Tiny 1.5ms tolerance avoids missing a VSync boundary due to sub-ms rAF jitter
    return frames * frameMs - 1.5;
  }

  function stepInterval(remainingChars, onFullSyllable) {
    if (justEndedSentence) {
      return quantizeToVSync(67);
    }
    // Goldilocks 30Hz VSync-locked cadence (exact 2 frames @ 60Hz / 4 frames @ 120Hz):
    // Above the ~24Hz motion-fusion threshold so keystrokes feel continuously fluid with zero stutter,
    // while keeping every Pinyin syllable clearly legible for 100ms-190ms before crystallizing into Hanzi.
    if (onFullSyllable) {
      if (remainingChars > 350) return quantizeToVSync(33);
      // Short 1-2 letter syllables (yi/de/ge) get 1 extra frame so they stay cleanly visible (~100ms)
      return quantizeToVSync(currentPy.length <= 2 ? 67 : 50);
    }
    return quantizeToVSync(33);
  }

  function commitCharWithGlow(ch) {
    if (freshChar) {
      committed += freshChar;
      textNode.textContent = committed;
    }
    freshChar = ch;
    freshNode.textContent = ch;
    freshNode.getAnimations?.().forEach(a => a.cancel());
    freshNode.animate?.([
      {color: '#bae6fd', textShadow: '0 0 12px rgba(56, 189, 248, 0.55)'},
      {color: '#e2e8f0', textShadow: '0 0 0 rgba(56, 189, 248, 0)'}
    ], {duration: 180, easing: 'ease-out'});
  }

  function advanceOneKeystroke() {
    justEndedSentence = false;
    if (!currentChar) {
      if (charIndex >= targetCp.length) return false;
      currentChar = targetCp[charIndex];
      currentPy = pinyinForChar(currentChar);
      letterIndex = 0;
    }

    // Non-CJK character (punctuation, digits, spaces, English): commit cleanly
    if (!currentPy) {
      const ch = currentChar;
      charIndex++;
      currentChar = currentPy = '';
      letterIndex = 0;
      pinyinNode.textContent = '';
      if (SENTENCE_BREAK.test(ch)) {
        clearFresh();
        committed += ch;
        textNode.textContent = committed;
        justEndedSentence = true;
      } else {
        commitCharWithGlow(ch);
      }
      caretNode.dataset.typing = 'true';
      return true;
    }

    // CJK character: type Pinyin 1 letter at a time at exact VSync cadence
    if (letterIndex < currentPy.length) {
      letterIndex++;
      pinyinNode.textContent = currentPy.slice(0, letterIndex);
      caretNode.dataset.typing = 'true';
      return true;
    }

    // Completed syllable -> crystallize cleanly into the Chinese character
    const ch = currentChar;
    charIndex++;
    currentChar = currentPy = '';
    letterIndex = 0;
    pinyinNode.textContent = '';
    commitCharWithGlow(ch);
    caretNode.dataset.typing = 'true';
    return true;
  }

  function frame(now) {
    rafId = 0;
    if (reducedMotion()) {
      ensureMounted();
      if (streamDone) settleFinal(target);
      else {
        committed = target;
        freshChar = '';
        charIndex = targetCp.length;
        currentChar = currentPy = '';
        letterIndex = 0;
        textNode.textContent = committed;
        freshNode.textContent = '';
        pinyinNode.textContent = '';
        scrollToBottom(0);
      }
      return;
    }

    ensureMounted();
    if (!lastTime) {
      lastTime = now;
      accMs = 0;
      advanceOneKeystroke();
      scrollToBottom(16);
      if (charIndex < targetCp.length || currentChar) {
        rafId = requestAnimationFrame(frame);
        return;
      }
      pinyinNode.textContent = '';
      delete caretNode.dataset.typing;
      if (streamDone) settleFinal(target);
      else lastTime = 0;
      return;
    }
    const rawDt = Math.max(0, now - lastTime);
    updateFrameEstimate(rawDt);
    const dt = Math.min(50, rawDt);
    lastTime = now;
    accMs += dt;

    const remaining = targetCp.length - charIndex;
    const onFullSyllable = Boolean(currentPy && letterIndex >= currentPy.length);
    const stepMs = stepInterval(remaining, onFullSyllable);
    if (accMs >= stepMs) {
      // Reset accumulator smoothly (keeping at most half a frame) so VSync phase stays locked with zero double-jumps
      accMs = Math.min(accMs - stepMs, frameMs * 0.5);
      advanceOneKeystroke();
    }
    scrollToBottom(dt);

    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const stillScrolling = pinnedToBottom && (maxScroll - container.scrollTop) > 1;
    if (charIndex < targetCp.length || currentChar || (!streamDone && stillScrolling)) {
      rafId = requestAnimationFrame(frame);
      return;
    }

    // Caught up with all received characters so far
    pinyinNode.textContent = '';
    delete caretNode.dataset.typing;
    if (streamDone) {
      settleFinal(target);
    } else {
      lastTime = 0;
      accMs = 0;
    }
  }

  function startLoop() {
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function allTyped() {
    return committed + freshChar;
  }

  return {
    reset() {
      stopLoop();
      target = committed = freshChar = currentChar = currentPy = '';
      targetCp = [];
      charIndex = letterIndex = 0;
      justEndedSentence = false;
      streamDone = false;
      pinnedToBottom = true;
      container.textContent = '';
      if (container) {
        programmaticScroll = true;
        container.scrollTop = 0;
        programmaticScroll = false;
        delete container.dataset.fade;
      }
      flushResolvers();
    },
    push(partialText) {
      if (typeof partialText !== 'string' || !partialText) return;
      if (!partialText.startsWith(allTyped())) {
        committed = freshChar = currentChar = currentPy = '';
        charIndex = letterIndex = 0;
        justEndedSentence = false;
      }
      target = partialText;
      targetCp = Array.from(target);
      if (reducedMotion()) {
        committed = target;
        freshChar = '';
        charIndex = targetCp.length;
        container.textContent = target;
        scrollToBottom(0);
        return;
      }
      if (charIndex < targetCp.length || currentChar) startLoop();
    },
    finish(finalText) {
      if (typeof finalText === 'string') {
        if (!finalText.startsWith(allTyped())) {
          committed = freshChar = currentChar = currentPy = '';
          charIndex = letterIndex = 0;
          justEndedSentence = false;
        }
        target = finalText;
        targetCp = Array.from(target);
      }
      streamDone = true;
      if (reducedMotion() || (charIndex >= targetCp.length && !currentChar)) {
        settleFinal(target);
        return Promise.resolve();
      }
      startLoop();
      return new Promise(resolve => doneResolvers.push(resolve));
    },
    syncScroll(toBottom = false) {
      if (toBottom) {
        pinnedToBottom = true;
        scrollToBottom(0);
      } else {
        syncFadeMask();
      }
    }
  };
}
