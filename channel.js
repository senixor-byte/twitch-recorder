const reserved = new Set(['directory', 'downloads', 'settings', 'videos', 'search', 'subscriptions', 'turbo', 'wallet']);
function parseChannel(input) {
  const value = input.trim();
  let nick = value.replace(/^@/, '');
  if (value.includes('.') || value.includes('/')) {
    let url;
    try {
      url = new URL(value.includes('://') ? value : 'https://' + value);
    } catch {
      throw new Error('Проверь ссылку Twitch');
    }
    const match = url.pathname.match(/^\/([a-z0-9_]{1,25})\/?$/i);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(url.hostname) || !match) {
      throw new Error('Нужна ссылка на канал Twitch или его ник');
    }
    nick = match[1];
  }
  if (!/^[a-z0-9_]{1,25}$/i.test(nick) || reserved.has(nick.toLowerCase())) {
    throw new Error('Нужна ссылка на канал Twitch или его ник');
  }
  return nick.toLowerCase();
}
module.exports = { parseChannel };
