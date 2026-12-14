const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const api = window.recorder;
const channels = new Map();
let selected;
let opening = false;
let outputFolder = '';

function getChannel(name) {
  if (!channels.has(name)) {
    const group = document.createElement('div');
    group.className = 'channel-tab';
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.textContent = name;
    tab.onclick = () => openChannel(name);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Закрыть вкладку ' + name);
    close.onclick = () => closeChannel(name);
    group.append(tab, close);
    ui.channels.insertBefore(group, ui['blank-tab']);
    channels.set(name, { name, group, tab, close, state: 'idle', status: 'Подключаю плеер Twitch…' });
  }
  return channels.get(name);
}

function showText(element, value) {
  element.textContent = value;
  element.title = value;
}

function errorText(error) {
  return error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function showTimer() {
  const started = selected?.started;
  const seconds = started ? Math.floor((Date.now() - started) / 1000) : 0;
  ui.timer.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':');
}

function redraw() {
  const active = selected && selected.state !== 'idle';
  ui.record.disabled = opening || !selected || selected.state === 'stopping';
  ui.record.textContent = active ? 'Стоп' : 'Запись';
  ui.record.dataset.active = Boolean(active);
  ui.open.disabled = opening;
  ui.channel.disabled = opening;
  ui['new-tab'].disabled = opening;
  ui['blank-tab'].hidden = Boolean(selected);
  ui.folder.disabled = [...channels.values()].some(({ state }) => state !== 'idle');
  ui.quality.textContent = selected?.quality ? 'MP4 · ' + selected.quality : 'MP4';
  showText(ui.status, selected?.status || 'Ждём канал');
  showText(ui.path, selected?.result?.path || outputFolder);
  for (const channel of channels.values()) {
    channel.tab.disabled = opening;
    channel.close.disabled = opening || channel.state !== 'idle';
    channel.close.title = channel.state === 'idle' ? 'Закрыть вкладку' : 'Сначала останови запись';
    channel.group.dataset.selected = channel === selected;
    channel.tab.setAttribute('aria-current', channel === selected ? 'true' : 'false');
    channel.tab.dataset.recording = channel.state !== 'idle';
    channel.tab.title = channel.status;
  }
  showTimer();
}

async function openChannel(value) {
  if (opening) return;
  opening = true;
  redraw();
  try {
    selected = getChannel(await api.open(value));
    ui.channel.value = selected.name;
    selected.group.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return selected;
  } catch (error) {
    showText(ui.preview, errorText(error));
    if (selected) {
      selected.status = errorText(error);
      selected.keepStatus = true;
    }
  } finally {
    opening = false;
    redraw();
  }
}

async function newTab() {
  if (opening) return;
  await api.newTab();
  selected = undefined;
  ui.channel.value = '';
  showText(ui.preview, 'Введи ник или ссылку Twitch');
  redraw();
  ui['blank-tab'].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  ui.channel.focus();
}

async function closeChannel(name) {
  if (opening) return;
  opening = true;
  redraw();
  try {
    const active = await api.close(name);
    channels.get(name).group.remove();
    channels.delete(name);
    selected = channels.get(active);
    ui.channel.value = selected?.name || '';
  } catch (error) {
    if (selected) {
      selected.status = errorText(error);
      selected.keepStatus = true;
    }
  } finally {
    opening = false;
    redraw();
  }
}

async function start(channel) {
  if (channel.state !== 'idle') return;
  channel.state = 'starting';
  channel.result = undefined;
  channel.quality = undefined;
  channel.started = undefined;
  channel.status = 'Подключаю поток Twitch…';
  redraw();
  try {
    await api.begin(channel.name);
  } catch (error) {
    finish(channel, { error: errorText(error) });
  }
}

async function stop(channel) {
  const previous = channel.state;
  if (previous === 'idle' || previous === 'stopping') return;
  channel.state = 'stopping';
  channel.status = 'Сохраняю MP4…';
  redraw();
  try {
    await api.finish(channel.name);
  } catch (error) {
    channel.state = previous;
    channel.status = errorText(error);
    redraw();
  }
}

function finish(channel, result) {
  channel.state = 'idle';
  channel.result = result;
  channel.keepStatus = true;
  channel.status = result.error || (result.recovery ? 'Сохранён промежуточный MP4' :
    (result.interrupted ? 'Поток прервался · доступный фрагмент сохранён' : 'Запись сохранена'));
  redraw();
}

api.onRecordingPreroll((name) => {
  const channel = channels.get(name);
  if (channel?.state !== 'starting') return;
  channel.status = 'Ждём окончания рекламы…';
  redraw();
});

api.onRecordingStarted((name, quality) => {
  const channel = getChannel(name);
  if (channel.state !== 'starting') return;
  channel.state = 'recording';
  channel.quality = quality;
  channel.started = Date.now();
  channel.status = 'Идёт запись';
  redraw();
});
api.onRecordingFinished((name, result) => finish(getChannel(name), result));
api.onStatus((name, status) => {
  const channel = getChannel(name);
  if (channel.state !== 'idle' || channel.keepStatus) return;
  channel.status = status;
  redraw();
});

ui['channel-form'].onsubmit = (event) => {
  event.preventDefault();
  void openChannel(ui.channel.value);
};
ui['new-tab'].onclick = newTab;
ui.record.onclick = () => {
  if (!selected) return;
  if (selected.state === 'idle') void start(selected);
  else void stop(selected);
};
ui.folder.onclick = async () => {
  try {
    outputFolder = await api.folder();
    if (selected) selected.result = undefined;
    redraw();
  } catch (error) { showText(ui.status, errorText(error)); }
};
ui.reveal.onclick = async () => {
  try { await api.reveal(); } catch (error) { showText(ui.status, errorText(error)); }
};
api.settings().then((folder) => {
  outputFolder = folder;
  redraw();
});
setInterval(() => {
  if (selected?.state === 'recording') showTimer();
}, 250);

window.startSelfTest = async (quick) => {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(condition) {
    const deadline = Date.now() + 20000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error('Истекло время проверки записи');
      await delay(100);
    }
  }

  try {
    const first = await openChannel('self_test_a');
    const original = await api.previewTest(first.name);
    await start(first);
    await newTab();
    if ((await api.previewTest(first.name)).visible) throw new Error('В новой вкладке остался старый плеер');
    const second = await openChannel('self_test_b');
    const secondOriginal = await api.previewTest(second.name);
    await start(second);
    await waitFor(() => first.state === 'recording' && second.state === 'recording');
    const secondRecording = await api.previewTest(second.name);
    if (!secondRecording.visible || !secondRecording.locked || !secondRecording.muted || !second.close.disabled) {
      throw new Error('Вкладка активной записи не защищена');
    }
    await openChannel(first.name);
    const firstRecording = await api.previewTest(first.name);
    if (!firstRecording.visible || !firstRecording.locked || firstRecording.startedAt !== original.startedAt) {
      throw new Error('Плеер первой вкладки перезагрузился или потерял блокировку');
    }
    const secondHidden = await api.previewTest(second.name);
    if (secondHidden.visible || !secondHidden.muted || secondHidden.startedAt !== secondOriginal.startedAt) {
      throw new Error('Вторая вкладка перезагрузилась или не скрылась');
    }
    await stop(first);
    await waitFor(() => first.result);
    if (second.state !== 'recording') throw new Error('Остановка первого канала прервала второй');
    const firstFinished = await api.previewTest(first.name);
    if (firstFinished.muted || firstFinished.locked) throw new Error('Управление первым плеером не вернулось');
    await closeChannel(first.name);
    const secondRestored = await api.previewTest(second.name);
    if (!secondRestored.visible || !secondRestored.locked || secondRestored.startedAt !== secondOriginal.startedAt) {
      throw new Error('После закрытия вкладки второй плеер перезагрузился');
    }
    await delay(quick ? 1500 : 61000);
    await stop(second);
    await waitFor(() => second.result);
    const paths = [first.result, second.result].filter((result) => result.path && !result.recovery)
      .map((result) => result.path);
    if (paths.length !== 2 || paths[0] === paths[1]) throw new Error('Не сохранились два отдельных MP4');
    await api.reportTest({ paths });
  } catch (error) {
    await Promise.all([...channels.values()].map(stop));
    await waitFor(() => [...channels.values()].every(({ state }) => state === 'idle')).catch(() => {});
    await api.reportTest({ error: error.message });
  }
};
