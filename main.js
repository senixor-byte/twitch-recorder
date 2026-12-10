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
let playerPlaylist;
let currentChannel;
let playing = false;
let playerTimer;
let twitchState = null;
let capture;
let starting = false;
let closeDialog = false;
let closing = false;
let testPreviewStart;
let folder = defaultFolder;
const message = (value) => {
  if (win && !win.isDestroyed()) win.webContents.send('status', value, playing);
};

function updatePlayback(state) {
  twitchState = state;
  if (['playing', 'offline', 'blocked', 'sdk-unavailable'].includes(state)) clearTimeout(playerTimer);
  const notices = {
    online: 'Канал в эфире · подключаю плеер…',
    ready: 'Плеер Twitch открыт · жду видео…',
    playing: capture ? 'Идёт запись · звук только в файле' : 'Эфир воспроизводится',
    offline: capture ? 'Эфир закончился · нажми «Стоп», чтобы сохранить' : 'Канал сейчас не в эфире',
    paused: capture ? 'Плеер на паузе · запись продолжается' : 'Плеер на паузе · нажми Play',
    blocked: 'Twitch ждёт нажатия Play в самом плеере',
    'sdk-unavailable': 'Плеер Twitch не подключился. Проверь сеть и снова нажми «Открыть».'
  };
  if (notices[state]) {
    playing = state === 'playing';
    if (!capture) message(notices[state]);
  }
}

const options = { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false };

function layout() {
  const [width, height] = win.getContentSize();
  player.setBounds({ x: 16, y: 80, width: width - 32, height: height - 181 });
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
    message: 'Запись ещё идёт'
  });
  closeDialog = false;
  if (answer.response === 1 && !win.isDestroyed()) {
    closing = true;
    if (capture) win.webContents.send('stop');
    else win.close();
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
    if (!capture && !starting) return;
    event.preventDefault();
    if (capture && !closing && !closeDialog) void consentToClose();
  });
  win.on('closed', () => { if (!player.webContents.isDestroyed()) player.webContents.close(); });

  player.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  player.webContents.session.webRequest.onCompleted({ urls: ['https://usher.ttvnw.net/*'] }, (details) => {
    if (details.webContentsId !== player.webContents.id || details.statusCode !== 200) return;
    const url = new URL(details.url);
    if (/^\/api\/(?:v2\/)?channel\/hls\/[a-z0-9_]+\.m3u8$/.test(url.pathname)) playerPlaylist = url;
  });
  player.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  player.webContents.on('will-navigate', (event, url) => { if (!allowTwitch(url)) event.preventDefault(); });
  player.webContents.on('did-fail-load', (_event, code, _error, _url, isMain) => {
    if (!capture && isMain && code !== -3) message('Не удалось открыть плеер Twitch. Проверь подключение.');
  });
  player.webContents.on('console-message', (details) => {
    if (details.frame !== player.webContents.mainFrame || details.sourceId !== playerServer?.base + '/bridge.js') return;
    const match = /^twitch-recorder:state:([a-z-]+)$/.exec(details.message);
    if (match) updatePlayback(match[1]);
  });
  player.webContents.on('media-started-playing', () => {
    if (selfTest || !['playing', 'offline'].includes(twitchState)) updatePlayback('playing');
  });
  player.webContents.on('media-paused', () => {
    if (playing) updatePlayback('paused');
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  await win.loadFile(controlFile);
  if (selfTest) {
    currentChannel = 'self-test';
    player.setVisible(true);
    await player.webContents.loadURL(playerFixture);
    await player.webContents.executeJavaScript('document.querySelector("video").play().then(() => true)', true);
    testPreviewStart = await player.webContents.executeJavaScript('performance.timeOrigin');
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

async function begin() {
  if (starting || capture || !currentChannel) throw new Error('Сначала открой канал Twitch');
  starting = true;
  const preview = player.webContents;
  const wasMuted = preview.isAudioMuted();
  let pointerLock;
  async function restorePreview() {
    if (pointerLock) await preview.removeInsertedCSS(pointerLock).catch(() => {});
    if (!preview.isDestroyed()) preview.setAudioMuted(wasMuted);
  }
  try {
    preview.setAudioMuted(true);
    pointerLock = await preview.insertCSS('iframe, video { pointer-events: none !important }');
    await fs.mkdir(folder, { recursive: true });
    const disk = await fs.statfs(folder);
    if (disk.bavail * disk.bsize < 256 * 1024 * 1024) throw new Error('Для начала нужны 256 МБ свободного места');
    if (!selfTest) await fs.access(streamlink).catch(() => { throw new Error('В сборке отсутствует Streamlink'); });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const output = path.join(folder, currentChannel + '_' + stamp + '.mp4');
    const twitchArgs = ['-c', streamlinkEntry, '--no-config', '--loglevel', 'info', '--stdout',
      '--ffmpeg-ffmpeg', ffmpeg, '--http-timeout', '15', '--stream-timeout', '30',
      '--retry-open', '3'];
    const args = selfTest
      ? ['-nostdin', '-loglevel', 'error', '-stream_loop', '-1', '-re', '-i', path.join(__dirname, 'fixture.mp4'),
        '-c', 'copy', '-f', 'mpegts', 'pipe:1']
      : [...twitchArgs, '--twitch-supported-codecs', 'h264,h265,av1',
        'https://www.twitch.tv/' + currentChannel, '1080p60,best'];
    const playbackStream = !selfTest && playerPlaylist?.pathname.endsWith('/' + currentChannel + '.m3u8')
      ? await findRecordingStream(preview.session, playerPlaylist).catch(() => null)
      : null;
    const power = powerSaveBlocker.start('prevent-app-suspension');
    const record = (sourceArgs, sourceEnv, expectedQuality) => startRecording({
      ffmpeg, source: selfTest ? ffmpeg : streamlink, sourceArgs, sourceEnv, output,
      onProgress: (quality) => win.webContents.send('recording-started', expectedQuality || quality)
    });
    let activeJob = playbackStream
      ? record([...twitchArgs, '--http-header', 'Referer=https://player.twitch.tv/',
        '--http-header', 'Origin=https://player.twitch.tv', 'best'],
      { ...process.env, TWITCH_RECORDER_PLAYLIST: playbackStream.url }, playbackStream.quality)
      : record(args);
    let stopRequested = false;
    capture = {
      stop() {
        stopRequested = true;
        activeJob.stop();
      }
    };
    void activeJob.done.then(async (result) => {
      if (playbackStream && result.error && !stopRequested) {
        activeJob = record(args);
        result = await activeJob.done;
      }
      await restorePreview();
      capture = null;
      powerSaveBlocker.stop(power);
      if (closing) {
        win.close();
        return;
      }
      win.webContents.send('recording-finished', result);
    });
  } catch (error) {
    await restorePreview();
    throw error;
  } finally {
    starting = false;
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
  handle('open-channel', async (value) => {
    if (capture || starting) throw new Error('Сначала останови запись');
    const channel = parseChannel(value);
    playing = false;
    playerPlaylist = undefined;
    player.setVisible(true);
    await player.webContents.loadURL(playerServer.base + '/' + channel);
    currentChannel = channel;
    return channel;
  });
  handle('folder', async () => {
    if (capture || starting) return folder;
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
  handle('finish', () => capture?.stop());
  handle('test-minimize', async () => {
    if (!selfTest) return;
    const previewLocked = player.getVisible() && player.webContents.isAudioMuted() && await player.webContents.executeJavaScript(
      `performance.timeOrigin === ${testPreviewStart} &&
       !document.querySelector('video').paused &&
       document.elementFromPoint(10, 10)?.tagName !== 'VIDEO'`);
    win.minimize();
    return previewLocked;
  });
  handle('test-result', async (result) => {
    if (!selfTest) return;
    if (result.path && !(player.getVisible() && !player.webContents.isAudioMuted() && await player.webContents.executeJavaScript(
      `performance.timeOrigin === ${testPreviewStart} &&
       document.elementFromPoint(10, 10)?.tagName === 'VIDEO'`))) {
      result = { error: 'Плеер не восстановился после записи' };
    }
    await fs.writeFile(path.join(folder, 'result.json'), JSON.stringify(result));
    app.exit(result.path && !result.recovery ? 0 : 1);
  });
  await makeWindow();
}).catch((error) => { console.error(error); app.exit(1); });

app.on('window-all-closed', () => { playerServer?.close(); app.quit(); });
