// Each checkpoint belongs to one material, channel, model and time range in this workbench.
export function readyToGenerate(run) {
  return Boolean(run.notes?.length && run.notes.length === run.total);
}

export function videoTime(seconds) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const secs = String(whole % 60).padStart(2,'0');
  return hours ? hours + ':' + String(minutes).padStart(2,'0') + ':' + secs : minutes + ':' + secs;
}

export function videoPageRange(plan, pageIndex, batchIndex) {
  if (pageIndex != null && (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= plan.pageCount)) {
    throw new RangeError('分镜页码无效。');
  }
  const firstPage = pageIndex ?? 0;
  const endPage = pageIndex == null ? plan.pageCount : firstPage + 1;
  const batchCount = Math.ceil((endPage - firstPage) / plan.pagesPerBatch);
  if (batchIndex == null) return {firstPage,endPage,batchCount};
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= batchCount) throw new RangeError('分析批次无效。');
  const start = firstPage + batchIndex * plan.pagesPerBatch;
  return {firstPage:start,endPage:Math.min(start + plan.pagesPerBatch,endPage),batchCount};
}

const transcriptLimit = 20000;

// Pages of one material share the transcript, so selecting another page does not pay for it again.
async function videoTranscript(speech, adapter, key, signal) {
  if (speech.transcript) return speech.transcript;
  let result;
  try {
    const audio = await speech.extract(signal);
    const reply = await adapter.transcribe({key, file:audio.file, signal});
    const text = typeof reply?.text === 'string' ? reply.text.trim() : '';
    result = text ? {status:'ok', text:text.length > transcriptLimit ? text.slice(0,transcriptLimit) + '…' : text,
      segments:reply.segments, until:audio.seconds, duration:speech.duration} : {status:'empty'};
  } catch (error) {
    signal.throwIfAborted();
    // The frames still carry the analysis, and a later full rerun may retry the transcript.
    return {status:'failed', message:error.message || '语音转录失败。'};
  }
  speech.transcript = result;
  return result;
}

export function transcriptNote(transcript, start, end) {
  if (transcript?.status !== 'ok' || start >= transcript.until) return '';
  if (transcript.segments) {
    const lines = transcript.segments.filter(part => part.end > start && part.start < end)
      .map(part => '[' + videoTime(part.start) + '–' + videoTime(part.end) + '] ' + part.text);
    return '\n本段语音转录（自动识别，可能有误）：' + (lines.length ? '\n' + lines.join('\n') : '本段没有识别到语音。');
  }
  const covered = transcript.until < transcript.duration ? '，只含 0:00–' + videoTime(transcript.until) : '';
  return '\n全片语音转录（自动识别，没有时间戳，可能有误' + covered + '）：\n' + transcript.text;
}

export async function createRemixPrompt({material, pageIndex, run, adapter, key, model, target, signal, onStage, onText, onSection}) {
  const plan = material.videoPlan;
  const total = plan ? videoPageRange(plan,pageIndex).batchCount : 1;
  run.total = total;
  run.notes ??= [];
  run.sections ??= [];
  // Only an adapter that can transcribe receives the voice track. The others analyse frames only.
  if (plan && material.speech && typeof adapter.transcribe === 'function' && !run.transcript && run.notes.length < total) {
    signal.throwIfAborted();
    onStage('transcribe', 0, total);
    run.transcript = await videoTranscript(material.speech,adapter,key,signal);
  }
  for (let i = run.notes.length; i < total; i++) {
    signal.throwIfAborted();
    onStage('analyze', i, total);
    let input = material, timeRange = '';
    if (plan && plan.pageCount > 1) {
      const {firstPage,endPage} = videoPageRange(plan,pageIndex,i);
      const pages = [];
      for (let page = firstPage; page < endPage; page++) {
        pages.push(await plan.readPage(page,signal));
      }
      signal.throwIfAborted();
      timeRange = videoTime(pages[0].start) + '–' + videoTime(pages.at(-1).end);
      input = {kind:'video', files:pages.map(p=>p.file),
        description:'全片时长 ' + videoTime(plan.duration) + '，本段 ' + timeRange + '。按下面的图片顺序分析。\n' +
          pages.map(p=>p.description).join('\n') + transcriptNote(run.transcript,pages[0].start,pages.at(-1).end)};
    } else if (plan) {
      const speech = transcriptNote(run.transcript,0,plan.duration);
      if (speech) input = {...material, description:material.description + speech};
    }
    const result = await adapter.analyze({key,model,material:input,signal});
    signal.throwIfAborted();
    if (typeof result?.analysis !== 'string' || !result.analysis.trim()) throw Error('该段没有返回有效的分析内容，请重试。');
    run.notes.push({text:result.analysis,model:result.model,reportedModel:result.reportedModel,timeRange});
  }

  for (let i = run.sections.length; i < total; i++) {
    signal.throwIfAborted();
    onStage('generate', i, total);
    const note = run.notes[i];
    const timed = Boolean(note.timeRange && (total > 1 || pageIndex != null));
    let analysis = note.text;
    if (timed) {
      const heading = '请为全片的 ' + note.timeRange + ' 时段写可执行的分镜指令，使用视频的绝对时间。\n';
      // The account connector accepts at most 32,000 characters of notes, including context.
      if (heading.length + note.text.length <= 32000) {
        analysis = heading + note.text;
        const context = i ? '\n上一时段的衔接参考：' + run.notes[i-1].text.slice(-450) : '';
        if (analysis.length + context.length <= 32000) analysis += context;
      }
    }
    const heading = timed ? '【' + note.timeRange + '】\n' : '';
    // A long timeline is rendered as completed sections, without replaying its whole text on each delta.
    const onDelta = total === 1 ? partial=>onText(heading+partial) : undefined;
    const prompt = await adapter.generate({key,model:note.model,kind:material.kind,analysis,target,signal,onDelta});
    signal.throwIfAborted();
    if (typeof prompt !== 'string' || !prompt.trim()) throw Error('该段没有返回完整提示词，请重试。');
    run.sections.push(heading + prompt);
    if (total > 1) onSection();
  }
  return run.sections.join('\n\n');
}

export const historyKey = 'remixHistory';
export const historyLimit = 50;
export const historyTextLimit = 20000;

// Workbench tabs share one lock, so two saves in a row cannot drop each other's entry.
function withHistoryLock(task) {
  return globalThis.navigator?.locks ? navigator.locks.request(historyKey,task) : task();
}

export function historyEntries(value) {
  return Array.isArray(value) ? value.filter(entry =>
    typeof entry?.id === 'string' && typeof entry.prompt === 'string' && Number.isFinite(entry.time)) : [];
}

export async function readHistory(storage = chrome.storage.local) {
  return historyEntries((await storage.get(historyKey))[historyKey]);
}

export async function saveHistory(fields, storage = chrome.storage.local) {
  const prompt = typeof fields.prompt === 'string' ? fields.prompt.trim() : '';
  if (!prompt) throw new Error('没有可保存的提示词。');
  const text = (value, limit = 200) => typeof value === 'string' ? value.slice(0,limit) : '';
  const entry = {id:crypto.randomUUID(), time:Date.now(), source:text(fields.source), kind:text(fields.kind,20),
    provider:text(fields.provider), channel:text(fields.channel,10), model:text(fields.model), target:text(fields.target,40),
    prompt:prompt.slice(0,historyTextLimit), ...(prompt.length > historyTextLimit && {truncated:true})};
  return withHistoryLock(async () => {
    const entries = [entry, ...await readHistory(storage)].slice(0,historyLimit);
    await storage.set({[historyKey]:entries});
    return entries;
  });
}

export function removeHistory(id, storage = chrome.storage.local) {
  return withHistoryLock(async () => {
    const entries = (await readHistory(storage)).filter(entry => entry.id !== id);
    await storage.set({[historyKey]:entries});
    return entries;
  });
}

export function clearHistory(storage = chrome.storage.local) {
  return withHistoryLock(() => storage.remove(historyKey));
}
