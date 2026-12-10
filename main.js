const { app, BrowserWindow, WebContentsView, ipcMain, shell, dialog, powerSaveBlocker } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseChannel } = require('./channel');
const { servePlayer, findRecordingStream } = require('./player');
const { startRecording } = require('./recording');

const selfTest = process.argv.includes('--self-test');
const defaultFolder = path.join(app.getPath('videos'), 'Записи Twitch');
const stateFolder = selfTest ? path.join(__dirname, 'test-profile') : app.getPath('userData');
const ffmpeg = app.isPackaged
  ? path.join(process.resourcesPath, 'ffmpeg.exe')
  : path.join(__dirname, 'ffmpeg.exe');
const streamlink = path.join(app.isPackaged ? process.resourcesPath : __dirname,
  'streamlink', 'runtime', 'Python', 'python.exe');
const streamlinkEntry = "import os, pathlib, runpy, sys; sys.path.insert(0, str(pathlib.Path(sys.executable).parents[1] / 'pkgs')); url = os.environ.pop('TWITCH_RECORDER_PLAYLIST', None); sys.argv.insert(-1, 'hls://' + url) if url else None; runpy.run_module('streamlink', run_name='__main__')";
const controlFile = path.join(__dirname, 'index.html');
const playerFixture = pathToFileURL(path.join(__dirname, 'fixture.html')).href;
app.setPath('userData', stateFolder);
app.setPath('sessionData', path.join(stateFolder, 'session'));

let win;
let playerServer;
let player;
let currentChannel;
let previewLoading = false;
const channels = new Set();
const captures = new Map();
const playlists = new Map();
let closeDialog = false;
let closing = false;
let folder = defaultFolder;

function updatePlayback(state) {
  const notices = {
    online: 'Канал в эфире · подключаю плеер…',
    ready: 'Плеер Twitch открыт · жду видео…',
    playing: 'Эфир воспроизводится',
    offline: 'Канал сейчас не в эфире',
    paused: 'Плеер на паузе · нажми Play',
    blocked: 'Twitch ждёт нажатия Play в самом плеере',
    'sdk-unavailable': 'Плеер Twitch не подключился. Проверь сеть и снова нажми «Открыть».'
  };
  if (currentChannel && notices[state] && !captures.has(currentChannel)) {
    win.webContents.send('status', currentChannel, notices[state]);
  }
}

const options = { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false };

function layout() {
  const [width, height] = win.getContentSize();
  player.setBounds({ x: 16, y: 128, width: width - 32, height: height - 229 });
}

function syncPreview() {
  const contents = player.webContents;
  const locked = captures.has(currentChannel);
  contents.setAudioMuted(locked);
  if (!previewLoading) {
    return contents.executeJavaScript(
      `document.documentElement.classList.toggle('recording', ${locked})`
    ).catch(() => {});
  }
}

async function openChannel(value) {
  if (closing || previewLoading) throw new Error('Плеер ещё переключается');
  const channel = parseChannel(value);
  channels.add(channel);
  if (currentChannel === channel && player.getVisible()) return channel;
  currentChannel = channel;
  previewLoading = true;
  player.setVisible(false);
  syncPreview();
  try {
    const url = selfTest ? playerFixture + '?' + channel : playerServer.base + '/' + channel;
    await player.webContents.loadURL(url);
  } catch {
    updatePlayback('sdk-unavailable');
  } finally {
    previewLoading = false;
    await syncPreview();
    player.setVisible(true);
  }
  return channel;
}

function allowTwitch(url) {
  try {
    const target = new URL(url);
    return target.origin === playerServer?.base || (target.protocol === 'https:' && target.hostname === 'player.twitch.tv');
  } catch {
    return false;
  }
}

async function consentToClose() {
  closeDialog = true;
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Продолжить запись', 'Сохранить и выйти'],
    defaultId: 0,
    cancelId: 0,
    message: 'Записи ещё идут'
  });
  closeDialog = false;
  if (answer.response === 1 && !win.isDestroyed()) {
    closing = true;
    for (const capture of captures.values()) capture.stop();
    if (!captures.size) win.close();
  }
}

async function makeWindow() {
  win = new BrowserWindow({
    width: 1000, height: 730, minWidth: 660, minHeight: 560,
    backgroundColor: '#11131a', title: 'Twitch Recorder ' + app.getVersion(),
    webPreferences: { ...options, preload: path.join(__dirname, 'preload.js') }
  });
  win.removeMenu();
  player = new WebContentsView({ webPreferences: { ...options, partition: 'persist:twitch-player', autoplayPolicy: 'no-user-gesture-required' } });
  player.setBackgroundColor('#191c27');
  win.contentView.addChildView(player);
  player.setVisible(false);
  layout();
  win.on('resize', layout);
  win.on('close', (event) => {
    if (!captures.size) return;
    event.preventDefault();
    if (!closing && !closeDialog) void consentToClose();
  });
  win.on('closed', () => { if (!player.webContents.isDestroyed()) player.webContents.close(); });

  player.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  player.webContents.session.webRequest.onCompleted({ urls: ['https://usher.ttvnw.net/*'] }, (details) => {
    if (details.webContentsId !== player.webContents.id || details.statusCode !== 200) return;
    const url = new URL(details.url);
    const match = /^\/api\/(?:v2\/)?channel\/hls\/([a-z0-9_]+)\.m3u8$/.exec(url.pathname);
    if (match && channels.has(match[1])) playlists.set(match[1], url);
  });
  player.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  player.webContents.on('will-navigate', (event, url) => { if (!allowTwitch(url)) event.preventDefault(); });
  player.webContents.on('did-fail-load', (_event, code, _error, _url, isMain) => {
    if (isMain && code !== -3) updatePlayback('sdk-unavailable');
  });
  player.webContents.on('console-message', (details) => {
    if (details.frame !== player.webContents.mainFrame || details.sourceId !== playerServer?.base + '/bridge.js') return;
    const match = /^twitch-recorder:state:([a-z-]+)$/.exec(details.message);
    if (match) updatePlayback(match[1]);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  await win.loadFile(controlFile);
  if (selfTest) {
    await win.webContents.executeJavaScript('void startSelfTest(' + process.argv.includes('--quick-test') + ')', true);
  }
}

function handle(name, fn) {
  ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Недопустимый источник команды');
    }
    return fn(...args);
  });
}

function begin(channel) {
  if (closing || !channels.has(channel)) throw new Error('Сначала открой канал Twitch');
  if (captures.has(channel)) throw new Error('Этот канал уже записывается');
  const capture = {
    stopping: false,
    job: null,
    stop() {
      capture.stopping = true;
      capture.job?.stop();
    }
  };
  captures.set(channel, capture);
  if (channel === currentChannel) syncPreview();
  void recordChannel(channel, capture, folder);
}

async function recordChannel(channel, capture, outputFolder) {
  const stopped = { error: 'Запись остановлена до получения видео' };
  let power;
  let result;
  try {
    await fs.mkdir(outputFolder, { recursive: true });
    const disk = await fs.statfs(outputFolder);
    if (disk.bavail * disk.bsize < 256 * 1024 * 1024) throw new Error('Для начала нужны 256 МБ свободного места');
    if (!selfTest) await fs.access(streamlink).catch(() => { throw new Error('В сборке отсутствует Streamlink'); });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const output = path.join(outputFolder, channel + '_' + stamp + '.mp4');
    const twitchArgs = ['-c', streamlinkEntry, '--no-config', '--loglevel', 'info', '--stdout',
      '--ffmpeg-ffmpeg', ffmpeg, '--http-timeout', '15', '--stream-timeout', '30',
      '--retry-open', '3'];
    const args = selfTest
      ? ['-nostdin', '-loglevel', 'error', '-stream_loop', '-1', '-re', '-i', path.join(__dirname, 'fixture.mp4'),
        '-c', 'copy', '-f', 'mpegts', 'pipe:1']
      : [...twitchArgs, '--twitch-supported-codecs', 'h264,h265,av1',
        'https://www.twitch.tv/' + channel, '1080p60,best'];
    const playlist = playlists.get(channel);
    const playbackStream = playlist && !capture.stopping
      ? await findRecordingStream(player.webContents.session, playlist).catch(() => null)
      : null;
    if (capture.stopping) {
      result = stopped;
      return;
    }
    power = powerSaveBlocker.start('prevent-app-suspension');
    const record = (sourceArgs, sourceEnv, expectedQuality) => {
      capture.job = startRecording({
        ffmpeg, source: selfTest ? ffmpeg : streamlink, sourceArgs, sourceEnv, output,
        onProgress: (quality) => win.webContents.send('recording-started', channel, expectedQuality || quality)
      });
      return capture.job.done;
    };
    result = playbackStream
      ? await record([...twitchArgs, '--http-header', 'Referer=https://player.twitch.tv/',
        '--http-header', 'Origin=https://player.twitch.tv', 'best'],
      { ...process.env, TWITCH_RECORDER_PLAYLIST: playbackStream.url }, playbackStream.quality)
      : await record(args);
    if (playbackStream && result.error && !capture.stopping) result = await record(args);
  } catch (error) {
    result = capture.stopping ? stopped : { error: error.message };
  } finally {
    captures.delete(channel);
    if (power !== undefined) powerSaveBlocker.stop(power);
    if (channel === currentChannel) syncPreview();
    win.webContents.send('recording-finished', channel, result);
    if (closing && !captures.size) win.close();
  }
}

app.whenReady().then(async () => {
  if (!selfTest) playerServer = await servePlayer();
  try {
    const saved = JSON.parse(await fs.readFile(path.join(stateFolder, 'settings.json'), 'utf8'));
    if (typeof saved.folder === 'string' && path.isAbsolute(saved.folder)) folder = saved.folder;
  } catch {}
  if (selfTest) folder = path.join(__dirname, 'test-output');
  handle('settings', () => folder);
  handle('open-channel', openChannel);
  handle('folder', async () => {
    if (captures.size || closing) return folder;
    const result = await dialog.showOpenDialog(win, { defaultPath: folder, properties: ['openDirectory', 'createDirectory'] });
    if (!result.canceled) {
      const selected = await fs.realpath(result.filePaths[0]);
      folder = selected;
      await fs.writeFile(path.join(stateFolder, 'settings.json'), JSON.stringify({ folder }));
    }
    return folder;
  });
  handle('reveal', async () => {
    await fs.mkdir(folder, { recursive: true });
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });
  handle('begin', begin);
  handle('finish', (channel) => captures.get(channel)?.stop());
  handle('test-preview', async (channel, locked) => {
    if (!selfTest || currentChannel !== channel || !player.getVisible()) return false;
    const classApplied = await player.webContents.executeJavaScript(
      "document.documentElement.classList.contains('recording')");
    return player.webContents.isAudioMuted() === locked && classApplied === locked;
  });
  handle('test-result', async (result) => {
    if (!selfTest) return;
    await fs.writeFile(path.join(folder, 'result.json'), JSON.stringify(result));
    app.exit(result.error ? 1 : 0);
  });
  await makeWindow();
}).catch((error) => { console.error(error); app.exit(1); });

app.on('window-all-closed', () => { playerServer?.close(); app.quit(); });
