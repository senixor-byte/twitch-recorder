const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const api = window.recorder;
let ready = false;
let playing = false;
let latestPlayerStatus;
let busy = false;
let recording;
let beginTime = 0;
let timer;

function redraw() {
  ui.record.disabled = busy || (!recording && (!ready || !playing));
  ui.record.textContent = recording ? 'Стоп' : 'Запись';
  ui.record.dataset.active = Boolean(recording);
  ui.open.disabled = busy || Boolean(recording);
  ui.channel.disabled = ui.open.disabled;
  ui.folder.disabled = ui.open.disabled;
  ui['light-recording'].disabled = ui.open.disabled;
}

function status(value) { ui.status.textContent = value; ui.status.title = value; }
function path(value) { ui.path.textContent = value; ui.path.title = value; }
function errorText(error) { return error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }

async function start() {
  busy = true;
  redraw();
  let stream;
  try {
    await api.prepare();
    const lightRecording = ui['light-recording'].checked;
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: lightRecording ? 30 : 60 } },
      audio: true
    });
    const tracks = stream.getTracks();
    if (!stream.getVideoTracks().length || !stream.getAudioTracks().length || tracks.some((track) => track.readyState !== 'live')) {
      throw new Error('Плеер не передаёт видео и звук. Запусти эфир и повтори.');
    }
    if (lightRecording) {
      await stream.getVideoTracks()[0].applyConstraints({
        width: { max: 1280 },
        height: { max: 720 },
        frameRate: { max: 30 }
      });
    }
    const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus']
      .find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('Кодек записи недоступен');
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: lightRecording ? 3_500_000 : 7_000_000,
      audioBitsPerSecond: 128_000
    });
    await api.begin();
    const job = { recorder, stream, writes: Promise.resolve(), error: null };
    job.stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }));
    recorder.ondataavailable = ({ data }) => {
      if (!data.size || job.error) return;
      job.writes = job.writes.then(async () => {
        if (!job.error) await api.append(new Uint8Array(await data.arrayBuffer()));
      }).catch((error) => {
        job.error = errorText(error) + '. Сохраняю записанное.';
        if (!busy) void stop();
      });
    };
    recorder.onerror = () => {
      job.error = 'Захват прервался. Сохраняю записанное.';
      if (!busy) void stop();
    };
    for (const track of tracks) track.addEventListener('ended', () => {
      if (!recording || busy) return;
      job.error = 'Источник отключился. Сохраняю записанное.';
      void stop();
    });
    recorder.start(1000);
    recording = job;
    beginTime = Date.now();
    timer = setInterval(() => {
      ui.timer.textContent = new Date(Date.now() - beginTime).toISOString().slice(11, 19);
    }, 250);
    status('Идёт запись · звук только в файле');
    return true;
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    await api.abort();
    status(errorText(error));
    return false;
  } finally {
    busy = false;
    redraw();
  }
}

async function stop() {
  if (!recording || busy) return null;
  busy = true;
  const job = recording;
  clearInterval(timer);
  redraw();
  status(job.error || 'Сохраняю MP4…');
  try {
    if (job.recorder.state !== 'inactive') job.recorder.stop();
    await job.stopped;
    job.stream.getTracks().forEach((track) => track.stop());
    await job.writes;
    const result = await api.finish();
    if (!result) status('В запись не попали кадры');
    else {
      path(result.path);
      status(result.recovery ? 'Сохранён исходный WebM' : (job.error ? 'Сохранён доступный фрагмент' : 'Запись сохранена'));
    }
    return result;
  } catch (error) {
    status(errorText(error));
    return null;
  } finally {
    recording = null;
    busy = false;
    redraw();
  }
}

ui['channel-form'].onsubmit = async (event) => {
  event.preventDefault();
  busy = true;
  ready = false;
  playing = false;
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
api.onStatus((value, isPlaying) => {
  latestPlayerStatus = value;
  playing = isPlaying;
  if (!busy) {
    status(value);
    redraw();
  }
});
api.onStop(stop);

window.startSelfTest = async (quick) => {
  playing = true;
  ready = true;
  redraw();
  if (!await start()) return api.reportTest({ error: ui.status.textContent });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  await api.minimizeTest();
  await new Promise((resolve) => setTimeout(resolve, quick ? 5000 : 61000));
  await new Promise((resolve) => setTimeout(resolve, quick ? 10 : 535000));
  const result = await stop();
  await api.reportTest(result || { error: ui.status.textContent });
};
