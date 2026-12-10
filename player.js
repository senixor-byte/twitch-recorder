const { createServer } = require('node:http');
const { parseChannel } = require('./channel');

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' https://player.twitch.tv; frame-src https://player.twitch.tv; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'Referrer-Policy': 'origin',
  'Cache-Control': 'no-store'
};

const bridge = "const report = (state) => console.info('twitch-recorder:state:' + state);\ntry {\n  const host = document.getElementById('twitch');\n  const player = new Twitch.Player('twitch', {\n    width: '100%', height: '100%', channel: host.dataset.channel,\n    autoplay: true, muted: false, parent: [location.hostname]\n  });\n  const events = { READY: 'ready', ONLINE: 'online', OFFLINE: 'offline', PLAYING: 'playing',\n    PLAYBACK_BLOCKED: 'blocked', PAUSE: 'paused', ENDED: 'offline' };\n  for (const [event, state] of Object.entries(events)) {\n    if (typeof Twitch.Player[event] === 'string') player.addEventListener(Twitch.Player[event], () => report(state));\n  }\n} catch {\n  report('sdk-unavailable');\n}";

function servePlayer() {
  const server = createServer((request, response) => {
    const host = '127.0.0.1:' + server.address().port;
    if (request.method !== 'GET' || request.headers.host !== host) {
      response.writeHead(404).end();
      return;
    }
    if (request.url === '/bridge.js') {
      response.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }).end(bridge);
      return;
    }

    const match = /^\/([a-z0-9_]{1,25})$/.exec(request.url);
    let channel;
    try {
      if (match) channel = parseChannel(match[1]);
    } catch {}
    if (!channel) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, headers).end(
      '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Twitch</title>' +
      '<style>html,body,#twitch{margin:0;width:100%;height:100%;background:#000}iframe{display:block;width:100%;height:100%;border:0}.recording iframe{pointer-events:none}</style>' +
      '<script defer src="https://player.twitch.tv/js/embed/v1.js"></script><script defer src="/bridge.js"></script>' +
      '<main id="twitch" data-channel="' + channel + '"></main></html>'
    );

  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      base: 'http://127.0.0.1:' + server.address().port,
      close: () => server.close()
    }));
  });
}
async function findRecordingStream(session, master) {
  const headers = { Referer: 'https://player.twitch.tv/', Origin: 'https://player.twitch.tv' };
  const response = await session.fetch(master.href, {
    headers, redirect: 'error', signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) return null;

  const lines = (await response.text()).split(/\r?\n/);
  const variants = lines.flatMap((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return [];
    const height = Number(line.match(/\bRESOLUTION=\d+x(\d+)/)?.[1]);
    const fps = Number(line.match(/\bFRAME-RATE=([\d.]+)/)?.[1]) || 0;
    const bandwidth = Number(line.match(/\bBANDWIDTH=(\d+)/)?.[1]) || 0;
    const codecs = line.match(/\bCODECS="([^"]+)"/)?.[1] || '';
    const uri = lines[index + 1]?.trim();
    if (!(height >= 1080) || !codecs.includes('mp4a') || !uri || uri.startsWith('#')) return [];
    // Alternate audio groups may need a separate playlist.
    if (/(?:[:,])AUDIO=/.test(line)) return [];
    const url = new URL(uri, master);
    if (url.protocol !== 'https:' || url.username || url.password) return [];
    return [{ url: url.href, height, fps, bandwidth }];
  });
  const stream = variants.sort((a, b) => {
    const target = ({ height, fps }) => height === 1080 && Math.round(fps) === 60;
    return Number(target(b)) - Number(target(a)) || b.height - a.height || b.fps - a.fps ||
      b.bandwidth - a.bandwidth;
  })[0];
  if (!stream) return null;
  return { url: stream.url, quality: stream.height + 'p' };
}

module.exports = { servePlayer, findRecordingStream };
