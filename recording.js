const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');

function startRecording({ ffmpeg, source, sourceArgs, sourceEnv, output, onProgress, onPreroll }) {
  const partial = output.replace(/\.mp4$/, '.recording.mp4');
  const input = spawn(source, sourceArgs, { env: sourceEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const muxer = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-n',
    '-progress', 'pipe:1', '-fflags', '+discardcorrupt',
    // A bare pipe input disables FFmpeg's stdin controls, even on descriptor 3.
    '-protocol_whitelist', 'async,pipe', '-i', 'async:pipe:3',
    '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy',
    '-movflags', '+hybrid_fragmented+frag_keyframe', partial
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });

  let stopping = false;
  let stopTimeout;
  let started = false;
  let sourceError = '';
  let muxerError = '';
  let progressBuffer = '';
  input.stderr.on('data', (data) => {
    sourceError = (sourceError + data).slice(-2000);
    if (!started && onPreroll && sourceError.includes('Waiting for pre-roll ads to finish')) {
      onPreroll();
      onPreroll = undefined;
    }
  });
  input.on('error', (error) => { sourceError = error.message; });
  muxer.stderr.on('data', (data) => { muxerError = (muxerError + data).slice(-2000); });
  muxer.on('error', (error) => { muxerError = error.message; });
  muxer.stdout.setEncoding('utf8');
  muxer.stdout.on('data', (data) => {
    if (started) return;
    progressBuffer += data;
    const lines = progressBuffer.split('\n');
    progressBuffer = lines.pop();
    if (lines.some((line) => /^frame=\s*[1-9]/.test(line))) {
      started = true;
      const quality = /Opening stream: ([\w+.-]+)/i.exec(sourceError)?.[1];
      onProgress(quality);
    }
  });
  muxer.stdin.on('error', () => {});
  muxer.stdio[3].on('error', () => input.kill());
  input.stdout.pipe(muxer.stdio[3]);

  const sourceClosed = new Promise((resolve) => input.once('close', resolve));
  const muxerClosed = new Promise((resolve) => muxer.once('close', (code) => {
    clearTimeout(stopTimeout);
    input.kill();
    resolve(code);
  }));
  const done = Promise.all([sourceClosed, muxerClosed]).then(async ([sourceCode, muxerCode]) => {
    const file = await fs.stat(partial).catch(() => null);
    if (started && muxerCode === 0 && file?.size) {
      try {
        await fs.rename(partial, output);
        return { path: output, interrupted: !stopping && sourceCode !== 0 };
      } catch {
        return { path: partial, recovery: true };
      }
    }
    if (!stopping) console.error(sourceError.replace(/https?:\/\/[^\s'"]+/g, '[URL]').trim(), muxerError.trim());
    if (file?.size) return { path: partial, recovery: true };
    if (file) await fs.unlink(partial).catch(() => {});
    if (stopping) return { error: 'Запись остановлена до получения видео' };
    if (/No playable streams/i.test(sourceError)) {
      return { error: 'Twitch сейчас не отдаёт эфир этого канала' };
    }
    return { error: 'Не удалось записать эфир Twitch. Проверь сеть и попробуй снова.' };
  });

  return {
    done,
    stop() {
      if (stopping) return;
      stopping = true;
      if (!started) {
        input.kill();
        return;
      }
      // FFmpeg finishes the current packet before closing the MP4.
      muxer.stdin.write('q');
      stopTimeout = setTimeout(() => input.kill(), 3000);
    }
  };
}

module.exports = { startRecording };
