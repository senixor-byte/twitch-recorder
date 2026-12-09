const { app, BrowserWindow, WebContentsView, ipcMain, shell, dialog, powerSaveBlocker } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { constants, setPriority } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseChannel } = require('./channel');
const { servePlayer } = require('./player');

const selfTest = process.argv.includes('--self-test');
const defaultFolder = path.join(app.getPath('videos'), 'Twitch Recorder');
const stateFolder = path.join(app.getPath('appData'), 'Twitch Recorder', selfTest ? 'test-profile' : 'profile');
const ffmpeg = [
  process.resourcesPath,
  __dirname,
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'WinGet', 'Links')
].filter(Boolean).map((folder) => path.join(folder, 'ffmpeg.exe')).find(existsSync) || 'ffmpeg.exe';
const controlFile = path.join(__dirname, 'index.html');
const playerFixture = pathToFileURL(path.join(__dirname, 'fixture.html')).href;
app.setPath('userData', stateFolder);
app.setPath('sessionData', path.join(stateFolder, 'session'));

let win;
let playerServer;
let player;
let currentChannel;
let playing = false;
let playerTimer;
let twitchState = null;
let capture;
let pendingCapture = false;
let closing = false;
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
    message(notices[state]);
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
  const answer = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Продолжить запись', 'Сохранить и выйти'],
    defaultId: 0,
    cancelId: 0,
    message: 'Запись ещё идёт'
  });
  if (answer.response === 1) {
    closing = true;
    win.webContents.send('stop');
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
    if (!capture) return;
    event.preventDefault();
    if (!closing) void consentToClose();
  });
  win.on('closed', () => { if (!player.webContents.isDestroyed()) player.webContents.close(); });

  player.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  player.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  player.webContents.on('will-navigate', (event, url) => { if (!allowTwitch(url)) event.preventDefault(); });
  player.webContents.on('did-fail-load', (_event, code, _error, _url, isMain) => {
    if (isMain && code !== -3) message('Не удалось открыть плеер Twitch. Проверь подключение.');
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
  win.webContents.session.setDisplayMediaRequestHandler((request, offer) => {
    const frame = player.webContents.mainFrame;
    if (!pendingCapture || !request.userGesture || request.frame !== win.webContents.mainFrame || !frame) {
      offer(null);
      return;
    }
    pendingCapture = false;
    offer({ video: frame, audio: frame, enableLocalEcho: false });
  });
  await win.loadFile(controlFile);
  if (selfTest) {
    currentChannel = 'self-test';
    player.setVisible(true);
    await player.webContents.loadURL(playerFixture);
    await player.webContents.executeJavaScript('document.querySelector("video").play().then(() => true)', true);
    await win.webContents.executeJavaScript('startSelfTest(' + process.argv.includes('--quick-test') + ')', true);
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

function convert(input, output) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '2', '-i', input,
      '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-filter_threads', '2', '-threads:v', '2', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart', output], { windowsHide: true });
    child.once('spawn', () => {
      try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    });
    let error = '';
    child.stderr.on('data', (data) => { error = (error + data).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(error || String(code))));
  });
}

async function prepare() {
  if (capture || !currentChannel) throw new Error('Сначала открой эфир Twitch');
  if (!playing && !selfTest) throw new Error('Эфир не воспроизводится. Канал может быть не в сети.');
  await fs.mkdir(folder, { recursive: true });
  const disk = await fs.statfs(folder);
  if (disk.bavail * disk.bsize < 256 * 1024 * 1024) throw new Error('Для начала нужны 256 МБ свободного места');
  pendingCapture = true;
  return folder;
}

async function stop() {
  pendingCapture = false;
  const job = capture;
  if (!job) return null;
  let result;
  try {
    await job.file.close();
    if (!job.bytes) return null;
    await convert(job.raw, job.partial);
    await fs.rename(job.partial, job.output);
    await fs.unlink(job.raw).catch(() => {});
    result = { path: job.output };
  } catch {
    result = { path: job.raw, recovery: true };
  } finally {
    capture = null;
    if (powerSaveBlocker.isStarted(job.power)) powerSaveBlocker.stop(job.power);
    if (closing) win.close();
  }
  return result;
}

app.whenReady().then(async () => {
  await fs.mkdir(stateFolder, { recursive: true });
  if (!selfTest) playerServer = await servePlayer();
  try {
    const saved = JSON.parse(await fs.readFile(path.join(stateFolder, 'settings.json'), 'utf8'));
    if (typeof saved.folder === 'string' && path.isAbsolute(saved.folder)) folder = saved.folder;
  } catch {}
  if (selfTest) {
    folder = path.join(stateFolder, 'test-output');
    await fs.mkdir(folder, { recursive: true });
  }
  handle('settings', () => folder);
  handle('open-channel', async (value) => {
    if (capture || pendingCapture) throw new Error('Сначала останови запись');
    const channel = parseChannel(value);
    playing = false;
    player.setVisible(true);
    await player.webContents.loadURL(playerServer.base + '/' + channel);
    currentChannel = channel;
    return channel;
  });
  handle('folder', async () => {
    if (capture || pendingCapture) return folder;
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
  handle('prepare', prepare);
  handle('begin', async () => {
    if (capture || pendingCapture || !currentChannel) throw new Error('Захват не готов');
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const base = path.join(folder, currentChannel + '_' + stamp);
    const raw = base + '.recording.webm';
    const file = await fs.open(raw, 'wx');
    capture = { raw, file, bytes: 0, writes: 0, output: base + '.mp4', partial: base + '.partial.mp4',
      power: powerSaveBlocker.start('prevent-app-suspension') };
  });
  handle('append', async (data) => {
    if (!capture || !(data instanceof Uint8Array) || data.byteLength > 32 * 1024 * 1024) {
      throw new Error('Не удалось записать очередной фрагмент');
    }
    capture.writes += 1;
    if (capture.writes % 10 === 0) {
      const disk = await fs.statfs(folder);
      if (disk.bavail * disk.bsize < 96 * 1024 * 1024) throw new Error('На диске заканчивается место');
    }
    await capture.file.writeFile(data);
    capture.bytes += data.byteLength;
  });
  handle('finish', stop);
  handle('abort', async () => {
    pendingCapture = false;
    if (capture) return stop();
  });
  handle('test-minimize', () => {
    if (selfTest) win.minimize();
  });
  handle('test-result', async (result) => {
    if (!selfTest) return;
    await fs.writeFile(path.join(folder, 'result.json'), JSON.stringify(result));
    app.exit(result.path && !result.recovery ? 0 : 1);
  });
  await makeWindow();
}).catch((error) => { console.error(error); app.exit(1); });

app.on('window-all-closed', () => { playerServer?.close(); app.quit(); });
