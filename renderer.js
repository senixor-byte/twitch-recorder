const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const api = window.recorder;
let ready = false;
let latestPlayerStatus;
let busy = false;
let recording = false;
let stopPending = false;
let recordingError = false;
let timer;

function redraw() {
  ui.record.disabled = busy || stopPending || (!recording && !ready);
  ui.record.textContent = recording ? 'Стоп' : 'Запись';
  ui.record.dataset.active = recording;
  ui.open.disabled = busy || recording;
  ui.channel.disabled = ui.open.disabled;
  ui.folder.disabled = ui.open.disabled;
}

function status(value) { ui.status.textContent = value; ui.status.title = value; }
function path(value) { ui.path.textContent = value; ui.path.title = value; }
function errorText(error) { return error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }

async function start() {
  busy = true;
  recording = true;
  recordingError = false;
  ui.quality.textContent = 'MP4';
  ui.timer.textContent = '00:00:00';
  status('Подключаю поток Twitch…');
  redraw();
  try {
    await api.begin();
    return true;
  } catch (error) {
    recording = false;
    recordingError = true;
    status(errorText(error));
    return false;
  } finally {
    busy = false;
    redraw();
  }
}

async function stop() {
  if (!recording || stopPending) return;
  stopPending = true;
  status('Сохраняю MP4…');
  redraw();
  try {
    await api.finish();
  } catch (error) {
    stopPending = false;
    status(errorText(error));
    redraw();
  }
}

api.onRecordingStarted((quality) => {
  if (stopPending) return;
  if (quality) ui.quality.textContent = 'MP4 · ' + quality;
  status('Идёт запись');
  const beginTime = Date.now();
  timer = setInterval(() => {
    ui.timer.textContent = new Date(Date.now() - beginTime).toISOString().slice(11, 19);
  }, 250);
});

let reportTestResult;
api.onRecordingFinished((result) => {
  clearInterval(timer);
  recording = false;
  stopPending = false;
  recordingError = Boolean(result.error || result.recovery || result.interrupted);
  if (result.path) path(result.path);
  status(result.error || (result.recovery ? 'Сохранён промежуточный MP4' :
    (result.interrupted ? 'Поток прервался · доступный фрагмент сохранён' : 'Запись сохранена')));
  redraw();
  reportTestResult?.(result);
});

ui['channel-form'].onsubmit = async (event) => {
  event.preventDefault();
  busy = true;
  ready = false;
  recordingError = false;
  ui.quality.textContent = 'MP4';
  latestPlayerStatus = undefined;
  redraw();
  try {
    const channel = await api.open(ui.channel.value);
    ui.channel.value = channel;
    ready = true;
    status(latestPlayerStatus || 'Подключаю плеер Twitch…');
  } catch (error) { status(errorText(error)); }
  finally { busy = false; redraw(); }
};
ui.record.onclick = () => recording ? stop() : start();
ui.folder.onclick = async () => { try { path(await api.folder()); } catch (error) { status(errorText(error)); } };
ui.reveal.onclick = async () => { try { await api.reveal(); } catch (error) { status(errorText(error)); } };
api.settings().then(path);
api.onStatus((value) => {
  latestPlayerStatus = value;
  if (!busy && !recording && !recordingError) {
    status(value);
    redraw();
  }
});
api.onStop(stop);

window.startSelfTest = async (quick) => {
  ready = true;
  redraw();
  const finished = new Promise((resolve) => { reportTestResult = resolve; });
  if (!await start()) return api.reportTest({ error: ui.status.textContent });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const previewLocked = await api.minimizeTest();
  await new Promise((resolve) => setTimeout(resolve, quick ? 5000 : 61000));
  await new Promise((resolve) => setTimeout(resolve, quick ? 10 : 535000));
  await stop();
  const result = await finished;
  await api.reportTest(previewLocked ? result : { error: 'Превью прервалось, реагирует на мышь или воспроизводит звук' });
};
