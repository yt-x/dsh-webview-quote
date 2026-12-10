/**
 * 路由解析：把一个请求目标映射到「本站点的哪个上游主机 + 哪条路径」。
 *
 * 两种形态：
 *   /__host/<host>/...   多子域站点的其它子域（host 必须在本站点的允许集合里）
 *   <任何以 / 开头的路径>  本站点主域
 *
 * 绝对形式（`GET http://host/path`）由调用方在更外层拒绝——这里只做映射。
 */

/** 子域转发前缀。与注入脚本里的 PREFIX 必须一致。 */
export const HOST_PREFIX = '/__host/';

/** 某个主机是否属于这个站点：精确宿主或后缀通配，二选一。 */
export function hostAllowed(site, host) {
  if (site.extraHosts && site.extraHosts.includes(host)) return true;
  if (!site.hostSuffix) return false;
  const suffix = site.hostSuffix;
  return host === suffix.slice(1) || host.endsWith(suffix);
}

/**
 * 解析请求目标。返回 `{ site, host, url, origin }` 或 `{ rejected }`。
 *
 * 每个监听端口只服务一个站点，所以裸路径就属于该站点的原始路径——
 * 浏览器地址栏保持 `http://127.0.0.1:<port>/`，站点前端读到的 `location.pathname`
 * 是 `/`，客户端路由按原生语义工作。
 */
export function resolveTarget(site, rawUrl) {
  if (rawUrl.startsWith(HOST_PREFIX)) {
    const rest = rawUrl.slice(HOST_PREFIX.length);
    const slash = rest.indexOf('/');
    const host = slash === -1 ? rest : rest.slice(0, slash);
    const pathPart = slash === -1 ? '/' : rest.slice(slash);
    // 只有本端口所属站点声明的域名后缀可以走这条前缀，避免跨站点转发。
    if (!hostAllowed(site, host)) return { rejected: host };
    return { site, host, url: new URL(pathPart, `https://${host}`), origin: `https://${host}` };
  }
  const base = new URL(site.origin);
  return { site, host: base.hostname, url: new URL(rawUrl, base), origin: base.origin };
}
