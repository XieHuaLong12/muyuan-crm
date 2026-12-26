/**
 * Extra transport guard for the offline review server. Load with "node --import" only.
 * This is deliberately separate from the app bundle. Keep outbound firewall rules in place.
 */
import net from 'node:net';
const url = new URL(process.env.DATABASE_URL || 'mysql://invalid/invalid');
if (
  process.env.CRM_ISOLATED !== '1' ||
  process.env.CRM_BLOCK_EXTERNAL !== '1' ||
  url.protocol !== 'mysql:' ||
  url.hostname !== '127.0.0.1' ||
  !/^\/crm41_[a-z0-9]+_test$/.test(url.pathname) ||
  url.search ||
  url.hash
) {
  throw Error('仅供本机专用、禁用外发的隔离体验库');
}
const local = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1', '[::1]']);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const items = Array.isArray(args[0]) ? args[0] : args;
  const opts = items[0];
  const host = typeof opts === 'object' ? opts?.host : typeof items[1] === 'string' ? items[1] : undefined;
  if (host && !local.has(host)) throw Error('隔离体验未连接外部服务');
  return connect.apply(this, args);
};
const request = globalThis.fetch;
if (request)
  globalThis.fetch = async function (input, ...rest) {
    const address = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['http:', 'https:'].includes(address.protocol) || !local.has(address.hostname)) {
      throw Error('隔离体验禁止外部请求');
    }
    return request.call(this, input, ...rest);
  };
