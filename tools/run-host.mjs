// 独立运行插件 host 半区（仅用于验证：正常运行时由 DSH 加载）。
// 直接执行 index.js 不会调用 apply()，必须由宿主提供 ctx。
import { apply } from '../index.js';

const ctx = {
  effect: (fn) => {
    const dispose = fn();
    return dispose;
  },
  logger: {
    info: (message) => console.log('[info]', message),
    warn: (message) => console.log('[warn]', message),
  },
};

apply(ctx);
console.log('[host] started; press Ctrl+C to stop');
